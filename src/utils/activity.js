"use strict";
// ROADMAP 0213 C: Activity ROI (Memory.stats.activities).
// Tracks activities (loot, remote, helper, home) over their lifecycle:
// - memory.activityId assigned at spawn, stable for creep's life
// - Costs accrued: spawn body, renewal, boost, raw CPU
// - Deliveries credited once, at the home room, never at pickup or drop
// - Valuation from market snapshot; unpriced resources flagged and excluded from net
// - Window and lifetime ROI: roi = (value - cost) / cost (null when cost == 0)
// - Bounded closed activities in segment (activityStore), oldest dropped first
// - Cardinality: top-N running + top-N closed + other, stable slot IDs
const config = require("./config");
const activityStore = require("./activityStore");

const CFG = "stats.flows.roi.";
const ACTIVITY_HOOKED = Symbol("activityHook");

const DEFAULT_BODYPART_COST = {
    move: 50,
    work: 100,
    carry: 50,
    attack: 80,
    ranged_attack: 150,
    heal: 250,
    claim: 600,
    tough: 10,
};

let market = null;
try {
    market = require("./market");
} catch (_) {}

let runningActivities = Object.create(null);
let closedActivities = [];
let curTickCount = 0;
let published = null;

let curTickHooks = -1;
const curTickTransfers = new Set();

function enabled() {
    return config.get(CFG + "enabled", true) !== false;
}

function ensureHookTick() {
    const now = typeof Game !== "undefined" ? Game.time : 0;
    if (now !== curTickHooks) {
        curTickHooks = now;
        curTickTransfers.clear();
    }
    return now;
}

function idFor(kind, room, home, purpose) {
    const k = kind || "other";
    const r = room || "";
    if (k === "loot") {
        return "loot:" + r;
    }
    if (k === "remote") {
        return home ? "remote:" + home + ":" + r : "remote:" + r;
    }
    if (k === "helper") {
        return home ? "helper:" + home + ":" + r : "helper:" + r;
    }
    if (k.indexOf("home") === 0) {
        const p = purpose ? ":" + purpose : (k.length > 4 ? ":" + k.slice(5) : "");
        return "home:" + (home || r) + p;
    }
    return k + ":" + r;
}

function idForCreep(mem, homeRoom) {
    if (!mem) return idFor("home", homeRoom, homeRoom);
    if (mem.activityId) return mem.activityId;
    const role = mem.role;
    if (role === "looter" || mem.lootId || mem.mission === "loot") {
        const target = mem.targetRoom || mem.lootRoom || mem.lootId || homeRoom;
        return idFor("loot", target, homeRoom);
    }
    if (role === "remoteMiner" || role === "remoteHauler" || role === "reserver") {
        const target = mem.targetRoom || homeRoom;
        return idFor("remote", target, homeRoom);
    }
    if (role === "helper") {
        const target = mem.home || mem.targetRoom || homeRoom;
        const mother = mem.mother || homeRoom;
        return idFor("helper", target, mother);
    }
    if (mem.squadId) {
        const squad = typeof Memory !== "undefined" && Memory.squads && Memory.squads[mem.squadId];
        const target = squad && squad.room ? squad.room : homeRoom;
        return idFor("squad", target, homeRoom);
    }
    return idFor("home", homeRoom, homeRoom, role);
}

function parseId(id) {
    if (typeof id !== "string") return { kind: "other", room: "", home: "" };
    const parts = id.split(":");
    const kind = parts[0] || "other";
    if (kind === "loot") {
        return { kind, room: parts[1] || "", home: "" };
    }
    if (kind === "remote" || kind === "helper") {
        if (parts.length >= 3) {
            return { kind, home: parts[1] || "", room: parts[2] || "" };
        }
        return { kind, room: parts[1] || "", home: "" };
    }
    if (kind === "home") {
        return { kind: parts[2] ? "home:" + parts[2] : "home", home: parts[1] || "", room: parts[1] || "" };
    }
    return { kind, room: parts[1] || "", home: "" };
}

function createActivity(id, details) {
    const parsed = parseId(id);
    const d = details || {};
    return {
        id,
        kind: d.kind || parsed.kind,
        room: d.room || parsed.room,
        home: d.home || parsed.home,
        openedAt: typeof Game !== "undefined" ? Game.time : 0,
        closedAt: null,
        lastActiveTick: typeof Game !== "undefined" ? Game.time : 0,
        // Lifetime cumulative
        cost: { spawn: 0, renew: 0, boost: 0, cpu: 0 },
        gain: Object.create(null),
        value: 0,
        unpriced: [],
        // Current window accumulators
        winCost: { spawn: 0, renew: 0, boost: 0, cpu: 0 },
        winGain: Object.create(null),
        winValue: 0,
        winUnpriced: [],
        // Published snapshots
        win: { cost: 0, costs: { spawn: 0, renew: 0, boost: 0, cpu: 0 }, value: 0, net: 0, roi: null, cpu: 0, unpriced: [] },
        life: { cost: 0, costs: { spawn: 0, renew: 0, boost: 0, cpu: 0 }, value: 0, net: 0, roi: null, cpu: 0, unpriced: [] },
    };
}

function open(id, details) {
    if (!id) return null;
    let act = runningActivities[id];
    if (act) return act;
    // Check closed activities - if found, reopen
    const closedIndex = closedActivities.findIndex((a) => a.id === id);
    if (closedIndex !== -1) {
        act = closedActivities.splice(closedIndex, 1)[0];
        act.closedAt = null;
        act.lastActiveTick = typeof Game !== "undefined" ? Game.time : 0;
        runningActivities[id] = act;
        return act;
    }
    act = createActivity(id, details);
    runningActivities[id] = act;
    return act;
}

function get(id) {
    if (!id) return null;
    return runningActivities[id] || closedActivities.find((a) => a.id === id) || null;
}

function getOrOpen(id, details) {
    return runningActivities[id] || open(id, details);
}

function close(id) {
    const act = runningActivities[id];
    if (!act) return;
    act.closedAt = typeof Game !== "undefined" ? Game.time : 0;
    act.life = computeMetrics(act.cost, act.value, act.unpriced);
    act.win = computeMetrics(act.winCost, act.winValue, act.winUnpriced);
    delete runningActivities[id];
    closedActivities.push(act);
    const maxClosed = Number(config.get(CFG + "closedMax", 40)) || 40;
    while (closedActivities.length > maxClosed) {
        closedActivities.shift(); // drop oldest closed first
    }
}

function resourcePrice(resourceType) {
    if (!market) {
        try { market = require("./market"); } catch (_) {}
    }
    const snap = market && market.snapshot ? market.snapshot() : null;
    if (!snap || !snap.resources) return null;
    const r = snap.resources[resourceType];
    if (r === undefined || r === null) return null;
    if (typeof r === "number") return r > 0 ? r : null;
    if (typeof r === "object") {
        if (typeof r.sellPrice === "number" && r.sellPrice > 0) return r.sellPrice;
        if (typeof r.currentSell === "number" && r.currentSell > 0) return r.currentSell;
        if (typeof r.fairPrice === "number" && r.fairPrice > 0) return r.fairPrice;
        if (typeof r.buyPrice === "number" && r.buyPrice > 0) return r.buyPrice;
        if (typeof r.currentBuy === "number" && r.currentBuy > 0) return r.currentBuy;
        if (typeof r.price === "number" && r.price > 0) return r.price;
    }
    return null;
}

function computeMetrics(costObj, val, unpricedList) {
    const spawn = costObj.spawn || 0;
    const renew = costObj.renew || 0;
    const boost = costObj.boost || 0;
    const cpu = costObj.cpu || 0;
    const cpuCredits = config.get(CFG + "cpuCredits", null);
    const cpuCostCredits = (typeof cpuCredits === "number" && cpuCredits > 0) ? cpu * cpuCredits : 0;
    const totalCost = spawn + renew + boost + cpuCostCredits;
    const net = val - totalCost;
    const roi = totalCost > 0 ? (val - totalCost) / totalCost : null;
    return {
        cost: Math.round(totalCost * 1000) / 1000,
        costs: {
            spawn: Math.round(spawn * 1000) / 1000,
            renew: Math.round(renew * 1000) / 1000,
            boost: Math.round(boost * 1000) / 1000,
            cpu: Math.round(cpu * 1000) / 1000,
        },
        value: Math.round(val * 1000) / 1000,
        net: Math.round(net * 1000) / 1000,
        roi: roi !== null ? Math.round(roi * 1000) / 1000 : null,
        cpu: Math.round(cpu * 1000) / 1000,
        unpriced: unpricedList ? unpricedList.slice() : [],
    };
}

function recordSpawn(activityId, bodyOrCost, mem) {
    if (!activityId) return;
    const act = getOrOpen(activityId, mem);
    if (!act) return;
    act.lastActiveTick = typeof Game !== "undefined" ? Game.time : 0;

    let cost = 0;
    if (typeof bodyOrCost === "number") {
        cost = bodyOrCost;
    } else if (Array.isArray(bodyOrCost)) {
        for (let i = 0; i < bodyOrCost.length; i++) {
            const part = bodyOrCost[i];
            const type = (part && part.type) || part;
            const partCost = (typeof BODYPART_COST !== "undefined" && BODYPART_COST[type]) || DEFAULT_BODYPART_COST[type] || 0;
            cost += partCost;
        }
    }
    const energyPrice = resourcePrice(typeof RESOURCE_ENERGY !== "undefined" ? RESOURCE_ENERGY : "energy");
    const creditsCost = (typeof energyPrice === "number" && energyPrice > 0) ? cost * energyPrice : cost;

    act.cost.spawn += creditsCost;
    act.winCost.spawn += creditsCost;
}

function recordRenew(activityId, cost) {
    if (!activityId || !(cost > 0)) return;
    const act = getOrOpen(activityId);
    if (!act) return;
    act.lastActiveTick = typeof Game !== "undefined" ? Game.time : 0;

    const energyPrice = resourcePrice(typeof RESOURCE_ENERGY !== "undefined" ? RESOURCE_ENERGY : "energy");
    const creditsCost = (typeof energyPrice === "number" && energyPrice > 0) ? cost * energyPrice : cost;

    act.cost.renew += creditsCost;
    act.winCost.renew += creditsCost;
}

function recordBoost(activityId, compound, parts, energyCost) {
    if (!activityId || !(parts > 0)) return;
    const act = getOrOpen(activityId);
    if (!act) return;
    act.lastActiveTick = typeof Game !== "undefined" ? Game.time : 0;

    const energyPrice = resourcePrice(typeof RESOURCE_ENERGY !== "undefined" ? RESOURCE_ENERGY : "energy");
    const energyPart = energyCost !== undefined ? energyCost : parts * 20;
    const energyCredits = (typeof energyPrice === "number" && energyPrice > 0) ? energyPart * energyPrice : energyPart;

    let mineralCredits = 0;
    if (compound) {
        const mp = resourcePrice(compound);
        const mineralQty = parts * 30;
        mineralCredits = (typeof mp === "number" && mp > 0) ? mineralQty * mp : mineralQty;
    }
    const totalBoost = energyCredits + mineralCredits;
    act.cost.boost += totalBoost;
    act.winCost.boost += totalBoost;
}

function recordCost(activityId, type, amount) {
    if (!activityId || !(amount > 0)) return;
    const act = getOrOpen(activityId);
    if (!act) return;
    act.lastActiveTick = typeof Game !== "undefined" ? Game.time : 0;
    if (act.cost[type] !== undefined) {
        act.cost[type] += amount;
    }
    if (act.winCost[type] !== undefined) {
        act.winCost[type] += amount;
    }
}

function recordCpu(activityId, used) {
    if (!activityId || !(used > 0)) return;
    const act = getOrOpen(activityId);
    if (!act) return;
    act.lastActiveTick = typeof Game !== "undefined" ? Game.time : 0;
    act.cost.cpu += used;
    act.winCost.cpu += used;
}

function recordDelivery(activityId, resourceType, amount, room) {
    if (!activityId || !resourceType || !(amount > 0)) return;
    const act = getOrOpen(activityId);
    if (!act) return;
    // Check home room: if act.home is set and room is provided, delivery must be at act.home
    if (act.home && room && act.home !== room) return;
    if (!act.home && room) act.home = room;

    act.lastActiveTick = typeof Game !== "undefined" ? Game.time : 0;
    act.gain[resourceType] = (act.gain[resourceType] || 0) + amount;
    act.winGain[resourceType] = (act.winGain[resourceType] || 0) + amount;

    const unitPrice = resourcePrice(resourceType);
    if (typeof unitPrice === "number" && unitPrice > 0) {
        const creditVal = amount * unitPrice;
        act.value += creditVal;
        act.winValue += creditVal;
    } else {
        if (!act.unpriced.includes(resourceType)) act.unpriced.push(resourceType);
        if (!act.winUnpriced.includes(resourceType)) act.winUnpriced.push(resourceType);
    }
}

function installTransferHook() {
    if (typeof Creep === "undefined" || !Creep.prototype) return;
    const orig = Creep.prototype.transfer;
    if (typeof orig !== "function" || orig[ACTIVITY_HOOKED]) return;
    const wrapped = function (target, resourceType, amount) {
        const res = orig.apply(this, arguments);
        if (res === OK && enabled() && target && resourceType) {
            try {
                ensureHookTick();
                // home-role creeps (hauler, upgrader, ...) carry no memory.home: their activity id names the home room
                const homeOf = () => (this.memory && this.memory.home) || (this.memory && this.memory.activityId && parseId(this.memory.activityId).home) || null;
                const home = homeOf();
                const targetRoom = target.room ? target.room.name : (target.pos ? target.pos.roomName : null);
                // a delivery is the deposit into the home storage/terminal, not refilling extensions, spawns or towers
                const depot = target.structureType === (typeof STRUCTURE_STORAGE !== "undefined" ? STRUCTURE_STORAGE : "storage") ||
                    target.structureType === (typeof STRUCTURE_TERMINAL !== "undefined" ? STRUCTURE_TERMINAL : "terminal");
                if (home && targetRoom === home && depot) {
                    const creepKey = (this.id || this.name || this) + ":" + resourceType;
                    if (!curTickTransfers.has(creepKey)) {
                        curTickTransfers.add(creepKey);
                        const actId = this.memory && this.memory.activityId;
                        if (actId) {
                            let qty = amount;
                            if (typeof qty !== "number" || qty <= 0) {
                                const creepStore = this.store ? (typeof this.store[resourceType] === "number" ? this.store[resourceType] : 0) : 0;
                                const targetFree = target.store ? (typeof target.store.getFreeCapacity === "function" ? target.store.getFreeCapacity(resourceType) : Infinity) : Infinity;
                                qty = Math.min(creepStore, Number.isFinite(targetFree) && targetFree > 0 ? targetFree : creepStore);
                            }
                            if (qty > 0) {
                                recordDelivery(actId, resourceType, qty, home);
                            }
                        }
                    }
                }
            } catch (_) {}
        }
        return res;
    };
    wrapped[ACTIVITY_HOOKED] = true;
    Creep.prototype.transfer = wrapped;
}

function installHooks() {
    try {
        const energyFlow = require("./energyFlow");
        if (typeof energyFlow.setSpawnListener === "function") {
            energyFlow.setSpawnListener((spawn, body, name, opts, cost) => {
                const mem = (opts && opts.memory) || {};
                const actId = mem.activityId || (opts && opts.activityId);
                if (actId) {
                    recordSpawn(actId, cost, mem);
                }
            });
            energyFlow.setRenewListener((spawn, target, cost) => {
                const mem = target && target.memory;
                const actId = mem && mem.activityId;
                if (actId) {
                    recordRenew(actId, cost);
                }
            });
            energyFlow.setBoostListener((lab, creep, parts, energyCost) => {
                const mem = creep && creep.memory;
                const actId = mem && mem.activityId;
                if (actId) {
                    const compound = lab.mineralType || (lab.store && Object.keys(lab.store).find((r) => r !== "energy" && lab.store[r] > 0));
                    recordBoost(actId, compound, parts, energyCost);
                }
            });
        }
        if (typeof energyFlow.installHooks === "function") {
            energyFlow.installHooks();
        }
    } catch (_) {}

    installTransferHook();
}

function onRestore(payload) {
    if (!payload || !payload.data) return;
    const data = payload.data;
    if (data.running && typeof data.running === "object") {
        for (const id in data.running) {
            const persisted = data.running[id];
            if (!runningActivities[id]) {
                persisted.life = computeMetrics(persisted.cost, persisted.value, persisted.unpriced);
                persisted.win = computeMetrics(persisted.winCost, persisted.winValue, persisted.winUnpriced);
                runningActivities[id] = persisted;
            } else {
                // If the activity was tentatively opened during un-hydrated ticks before restore resolved,
                // merge ephemeral post-reset increments into the real persisted activity.
                const cur = runningActivities[id];
                persisted.cost.spawn = ((persisted.cost && persisted.cost.spawn) || 0) + ((cur.cost && cur.cost.spawn) || 0);
                persisted.cost.renew = ((persisted.cost && persisted.cost.renew) || 0) + ((cur.cost && cur.cost.renew) || 0);
                persisted.cost.boost = ((persisted.cost && persisted.cost.boost) || 0) + ((cur.cost && cur.cost.boost) || 0);
                persisted.cost.cpu = ((persisted.cost && persisted.cost.cpu) || 0) + ((cur.cost && cur.cost.cpu) || 0);

                persisted.winCost.spawn = ((persisted.winCost && persisted.winCost.spawn) || 0) + ((cur.winCost && cur.winCost.spawn) || 0);
                persisted.winCost.renew = ((persisted.winCost && persisted.winCost.renew) || 0) + ((cur.winCost && cur.winCost.renew) || 0);
                persisted.winCost.boost = ((persisted.winCost && persisted.winCost.boost) || 0) + ((cur.winCost && cur.winCost.boost) || 0);
                persisted.winCost.cpu = ((persisted.winCost && persisted.winCost.cpu) || 0) + ((cur.winCost && cur.winCost.cpu) || 0);

                if (cur.gain) {
                    if (!persisted.gain) persisted.gain = Object.create(null);
                    for (const r in cur.gain) {
                        persisted.gain[r] = (persisted.gain[r] || 0) + cur.gain[r];
                    }
                }
                if (cur.winGain) {
                    if (!persisted.winGain) persisted.winGain = Object.create(null);
                    for (const r in cur.winGain) {
                        persisted.winGain[r] = (persisted.winGain[r] || 0) + cur.winGain[r];
                    }
                }
                persisted.value = (persisted.value || 0) + (cur.value || 0);
                persisted.winValue = (persisted.winValue || 0) + (cur.winValue || 0);
                if (Array.isArray(cur.unpriced)) {
                    if (!Array.isArray(persisted.unpriced)) persisted.unpriced = [];
                    for (const u of cur.unpriced) {
                        if (!persisted.unpriced.includes(u)) persisted.unpriced.push(u);
                    }
                }
                if (Array.isArray(cur.winUnpriced)) {
                    if (!Array.isArray(persisted.winUnpriced)) persisted.winUnpriced = [];
                    for (const u of cur.winUnpriced) {
                        if (!persisted.winUnpriced.includes(u)) persisted.winUnpriced.push(u);
                    }
                }
                persisted.lastActiveTick = Math.max(persisted.lastActiveTick || 0, cur.lastActiveTick || 0);
                persisted.life = computeMetrics(persisted.cost, persisted.value, persisted.unpriced);
                persisted.win = computeMetrics(persisted.winCost, persisted.winValue, persisted.winUnpriced);
                runningActivities[id] = persisted;
            }
        }
    }
    if (Array.isArray(data.closed)) {
        for (const act of data.closed) {
            if (!closedActivities.some((c) => c.id === act.id)) {
                act.life = computeMetrics(act.cost, act.value, act.unpriced);
                closedActivities.push(act);
            }
        }
        const maxClosed = Number(config.get(CFG + "closedMax", 40)) || 40;
        while (closedActivities.length > maxClosed) {
            closedActivities.shift();
        }
    }
}

function buildSavePayload() {
    return {
        running: runningActivities,
        closed: closedActivities,
        tick: typeof Game !== "undefined" ? Game.time : 0,
    };
}

function closeWindow() {
    for (const id in runningActivities) {
        const act = runningActivities[id];
        act.win = computeMetrics(act.winCost, act.winValue, act.winUnpriced);
        act.life = computeMetrics(act.cost, act.value, act.unpriced);
        act.winCost = { spawn: 0, renew: 0, boost: 0, cpu: 0 };
        act.winGain = Object.create(null);
        act.winValue = 0;
        act.winUnpriced = [];
    }
    for (const act of closedActivities) {
        act.life = computeMetrics(act.cost, act.value, act.unpriced);
    }
}

function publish() {
    if (!enabled()) {
        published = null;
        if (typeof Memory !== "undefined" && Memory.stats) {
            delete Memory.stats.activities;
        }
        return null;
    }

    for (const id in runningActivities) {
        const act = runningActivities[id];
        act.life = computeMetrics(act.cost, act.value, act.unpriced);
    }
    for (const act of closedActivities) {
        act.life = computeMetrics(act.cost, act.value, act.unpriced);
    }

    const topRunningLimit = Number(config.get(CFG + "topRunning", 8)) || 8;
    const topClosedLimit = Number(config.get(CFG + "topClosed", 8)) || 8;

    const runningList = Object.values(runningActivities);
    runningList.sort((a, b) => (b.life.cost + b.life.value) - (a.life.cost + a.life.value) || (a.id < b.id ? -1 : 1));

    const closedList = closedActivities.slice();
    closedList.sort((a, b) => (b.life.cost + b.life.value) - (a.life.cost + a.life.value) || (a.id < b.id ? -1 : 1));

    const topRunning = runningList.slice(0, topRunningLimit);
    const excessRunning = runningList.slice(topRunningLimit);

    const topClosed = closedList.slice(0, topClosedLimit);
    const excessClosed = closedList.slice(topClosedLimit);

    const runningEntries = topRunning.map((act, i) => ({
        slot: i + 1,
        slotKey: "run_" + (i + 1),
        status: "running",
        id: act.id,
        kind: act.kind,
        room: act.room,
        home: act.home,
        openedAt: act.openedAt,
        closedAt: null,
        win: act.win,
        life: act.life,
        unpriced: act.unpriced,
    }));

    const closedEntries = topClosed.map((act, i) => ({
        slot: i + 1,
        slotKey: "close_" + (i + 1),
        status: "closed",
        id: act.id,
        kind: act.kind,
        room: act.room,
        home: act.home,
        openedAt: act.openedAt,
        closedAt: act.closedAt,
        win: act.win,
        life: act.life,
        unpriced: act.unpriced,
    }));

    // Aggregate other
    let otherWinCost = 0, otherWinVal = 0, otherWinCpu = 0;
    let otherLifeCost = 0, otherLifeVal = 0, otherLifeCpu = 0;
    const otherUnpricedSet = new Set();

    const sumOther = (act) => {
        if (act.win) {
            otherWinCost += act.win.cost || 0;
            otherWinVal += act.win.value || 0;
            otherWinCpu += act.win.cpu || 0;
        }
        if (act.life) {
            otherLifeCost += act.life.cost || 0;
            otherLifeVal += act.life.value || 0;
            otherLifeCpu += act.life.cpu || 0;
            (act.unpriced || []).forEach((u) => otherUnpricedSet.add(u));
        }
    };
    excessRunning.forEach(sumOther);
    excessClosed.forEach(sumOther);

    const otherWinRoi = otherWinCost > 0 ? (otherWinVal - otherWinCost) / otherWinCost : null;
    const otherLifeRoi = otherLifeCost > 0 ? (otherLifeVal - otherLifeCost) / otherLifeCost : null;

    const otherEntry = {
        slot: 0,
        slotKey: "other",
        status: "other",
        id: "other",
        kind: "other",
        room: "",
        home: "",
        openedAt: null,
        closedAt: null,
        win: {
            cost: Math.round(otherWinCost * 1000) / 1000,
            value: Math.round(otherWinVal * 1000) / 1000,
            net: Math.round((otherWinVal - otherWinCost) * 1000) / 1000,
            roi: otherWinRoi !== null ? Math.round(otherWinRoi * 1000) / 1000 : null,
            cpu: Math.round(otherWinCpu * 1000) / 1000,
            unpriced: Array.from(otherUnpricedSet),
        },
        life: {
            cost: Math.round(otherLifeCost * 1000) / 1000,
            value: Math.round(otherLifeVal * 1000) / 1000,
            net: Math.round((otherLifeVal - otherLifeCost) * 1000) / 1000,
            roi: otherLifeRoi !== null ? Math.round(otherLifeRoi * 1000) / 1000 : null,
            cpu: Math.round(otherLifeCpu * 1000) / 1000,
            unpriced: Array.from(otherUnpricedSet),
        },
        unpriced: Array.from(otherUnpricedSet),
    };

    const publishedList = [...runningEntries, ...closedEntries, otherEntry];
    publishedList.running = runningEntries;
    publishedList.closed = closedEntries;
    publishedList.other = otherEntry;
    publishedList.at = typeof Game !== "undefined" ? Game.time : 0;

    published = publishedList;
    if (typeof Memory !== "undefined" && Memory.stats) {
        Memory.stats.activities = publishedList;
    }
    return published;
}

function tick() {
    if (!enabled()) return;
    installHooks();
    ensureHookTick();

    activityStore.poll(onRestore);

    curTickCount++;
    const windowTicks = Math.max(1, config.get(CFG + "windowTicks", 14));
    const closeIdle = Number(config.get(CFG + "closeIdleTicks", 300)) || 300;
    const now = typeof Game !== "undefined" ? Game.time : 0;

    // Check for idle activities to auto-close
    for (const id in runningActivities) {
        const act = runningActivities[id];
        if (now - act.lastActiveTick >= closeIdle) {
            close(id);
        }
    }

    if (curTickCount >= windowTicks) {
        closeWindow();
        curTickCount = 0;
        activityStore.save(buildSavePayload());
    } else if (activityStore.writePending()) {
        activityStore.save(buildSavePayload());
    }

    publish();
}

function snapshot() {
    return published;
}

function reset() {
    runningActivities = Object.create(null);
    closedActivities = [];
    curTickCount = 0;
    curTickHooks = -1;
    curTickTransfers.clear();
    published = null;
    activityStore.reset();
}

module.exports = {
    enabled,
    idFor,
    idForCreep,
    open,
    get,
    close,
    recordSpawn,
    recordRenew,
    recordBoost,
    recordCost,
    recordCpu,
    recordDelivery,
    resourcePrice,
    computeMetrics,
    closeWindow,
    publish,
    snapshot,
    tick,
    reset,
    installHooks,
    installTransferHook,
    ACTIVITY_HOOKED,
    running: () => runningActivities,
    closed: () => closedActivities,
};

try {
    installHooks();
} catch (_) {}
