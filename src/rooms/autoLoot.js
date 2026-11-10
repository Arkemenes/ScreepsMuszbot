"use strict";
// ROADMAP 0220: hourly surveys and bounded minute watches; decisions stay in heap.
const config = require("../utils/config");
const roomCache = require("../utils/roomCache");
const { isAlly } = require("../utils/hostiles");
const looting = require("./looting");
const market = require("../utils/market");
const cpuTier = require("../utils/cpuTier");

let discoveryTick = -Infinity;
let rosterSource;
const decisions = new Map();
const requested = new Map();
let lastDecision = null;
let observedAt = -Infinity;

function setting(key, fallback) {
    const n = Number(config.get("autoLoot." + key, fallback));
    return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function surveyTicks() { return Math.max(1, setting("surveyTicks", 800)); }
function watchTicks() { return Math.max(1, setting("watchTicks", 15)); }
function due(at, interval, lead = 0) {
    return !Number.isFinite(at) || at > Game.time || Game.time - at >= interval - lead;
}

function candidates() {
    const state = Memory.autoLoot || (Memory.autoLoot = { candidates: {} });
    const roster = state.candidates || (state.candidates = {});
    if (!Array.isArray(state.watch)) state.watch = [];
    if (rosterSource !== roster) {
        rosterSource = roster;
        discoveryTick = -Infinity;
        decisions.clear(); requested.clear(); lastDecision = null;
        observedAt = -Infinity;
    }
    const watched = state.watch.filter((name, index, all) => Array.isArray(roster[name]) && all.indexOf(name) === index);
    const max = Math.floor(setting("maxWatched", 3));
    for (const name of watched.slice(max)) roster[name][0] = null;
    state.watch = watched.slice(0, max);
    return roster;
}

function ownerOf(name) {
    const room = Game.rooms[name];
    const mem = Memory.rooms && Memory.rooms[name];
    const ctrl = room && room.controller;
    if (ctrl && ctrl.my || mem && mem.my) return null;
    const owner = ctrl ? ctrl.owner && ctrl.owner.username : mem && mem.owner;
    return typeof owner === "string" && !isAlly(owner) ? owner : null;
}

function decide(name, reason, valuation) {
    const value = Object.assign({}, decisions.get(name), { room: name, tick: Game.time, decision: reason }, valuation);
    decisions.set(name, value);
    lastDecision = { room: name, tick: Game.time, decision: reason,
        roi: value.roi === undefined ? null : value.roi };
    return value;
}

function discover(roster) {
    const max = Math.max(1, Math.floor(setting("maxCandidates", 50)));
    const ttl = setting("candidateTtl", 7200);
    for (const name of Object.keys(roster)) {
        const row = roster[name];
        // 0219 rows carry no survey data: their idle evidence does not count.
        if (Array.isArray(row) && row.length < 6) {
            row[0] = null;
            row[3] = null; row[4] = null; row[5] = null;
        }
        const mem = Memory.rooms && Memory.rooms[name];
        if (!Array.isArray(row) || !Number.isFinite(row[1]) || row[1] > Game.time ||
            Game.time - row[1] > ttl || !mem || !ownerOf(name)) {
            delete roster[name];
        }
    }
    const names = Object.keys(roster);
    // A lowered cap takes effect without waiting for old entries to expire.
    for (const name of names.slice(max)) delete roster[name];
    let count = Object.keys(roster).length;
    for (const name in Memory.rooms || {}) {
        if (count >= max) break;
        const mem = Memory.rooms[name];
        const owner = ownerOf(name);
        if (roster[name] || !owner || !Number.isFinite(mem.lastVisit) || Game.time - mem.lastVisit > ttl) continue;
        roster[name] = [null, Game.time - surveyTicks(), owner, null, null, null];
        count++;
    }
    for (const name of decisions.keys()) if (!roster[name]) decisions.delete(name);
    for (const name of requested.keys()) if (!roster[name]) requested.delete(name);
}

function automaticMissions() {
    return Object.values(Memory.lootTargets || {}).filter((entry) => entry.automatic);
}

function cancel(name, reason) {
    for (const entry of automaticMissions()) if (entry.room === name) looting.finish(entry, reason);
}

function price(row, cost) {
    if (!row) return null;
    const fair = Number.isFinite(row.fairPrice) && row.fairPrice > 0 ? row.fairPrice : null;
    const current = cost ? row.currentSell : row.currentBuy;
    if (!(Number.isFinite(current) && current > 0)) return null;
    return fair === null ? current : cost ? Math.max(fair, current) : Math.min(fair, current);
}

function costModel(name, motherName) {
    const mother = Game.rooms[motherName];
    const entry = { id: "auto:" + name, room: name, from: motherName };
    const refusal = looting.refusalReason(name, motherName);
    if (refusal) return { reason: "no-mother", roi: null };
    if (!(config.get("loot.maxHaulers", 3) > 0)) return { reason: "no-looters", roi: null };
    if (Memory.rooms[motherName] && Memory.rooms[motherName].defenseActive) return { reason: "mother-defense", roi: null };
    // tripHops deliberately falls back to map distance on route failure; ROI cannot.
    const routing = require("../utils/routing");
    const opts = { trustPassiveOwners: true, allowUnplannedHop: true, incrementalRoute: true };
    if (!Array.isArray(routing.findRoute(motherName, name, opts)) ||
        !Array.isArray(routing.findRoute(name, motherName, opts))) return { reason: "no-route", roi: null };
    if (!looting.freshTripFits(entry)) return { reason: "trip-too-long", roi: null };
    const hops = looting.tripHops(motherName, name, entry) + looting.tripHops(name, motherName, entry);
    const tripTicks = (hops + 1) * config.get("loot.ticksPerHop", 50) +
        config.get("loot.returnMargin", 50) + setting("handlingTicks", 20);
    const tripsPerLife = Math.floor(CREEP_LIFE_TIME / tripTicks);
    if (!(tripsPerLife >= 1)) return { reason: "trip-too-long", roi: null };
    const snap = market.snapshot();
    if (!snap || !Number.isFinite(snap.tick) || snap.tick > Game.time ||
        Game.time - snap.tick > setting("priceMaxAge", 3600)) return { reason: "no-prices", roi: null };
    const resources = snap.resources || {};
    const energyPrice = price(resources[RESOURCE_ENERGY], true);
    if (!(energyPrice > 0)) return { reason: "no-energy-price", roi: null };
    const body = require("../utils/population").scaledBody(mother, [CARRY, MOVE]);
    const capacity = body.filter((part) => part === CARRY).length *
        (typeof CARRY_CAPACITY === "number" ? CARRY_CAPACITY : 50);
    if (!(capacity > 0)) return { reason: "no-capacity", roi: null };
    const bodyEnergy = body.reduce((sum, part) => sum + BODYPART_COST[part], 0);
    const looters = Math.ceil(config.get("loot.maxHaulers", 3));
    const looterTicks = looters * CREEP_LIFE_TIME;
    const drain = require("./towerDrain");
    // Price a full bounded drain window, including transit probes, without initializing a mission.
    const drainRooms = drain.transitRooms(entry, motherName).length + (drain.targetDangerous(entry) ? 1 : 0);
    if (drainRooms && (!config.get("drain.enabled", true) ||
        !(config.get("drain.maxDrainers", 2) > 0) || !drain.spawnRoom(entry))) {
        return { reason: "no-drainer", roi: null };
    }
    const drainers = config.get("drain.enabled", true) && drainRooms
        ? Math.ceil(config.get("drain.maxTicks", 5000) / CREEP_LIFE_TIME) * config.get("drain.maxDrainers", 2) * drainRooms : 0;
    const drainBody = [TOUGH, HEAL, MOVE, ATTACK].reduce((sum, part) =>
        sum + config.get("drain.body." + part, part === TOUGH || part === HEAL ? 12 : part === MOVE ? 25 : 1) * BODYPART_COST[part], 0);
    // An unstable mother can recover before replacement spawns; reserve its full
    // complement at maximum body size as well as transport for the small body.
    const fullBodyEnergy = Math.min(25, Math.max(1, Math.floor(mother.energyCapacityAvailable /
        (BODYPART_COST[CARRY] + BODYPART_COST[MOVE])))) * (BODYPART_COST[CARRY] + BODYPART_COST[MOVE]);
    const complement = Math.ceil(config.get("loot.maxHaulers", 3));
    const energyCost = Math.max(looters * bodyEnergy,
        complement * fullBodyEnergy + Math.max(0, looters - complement) * bodyEnergy) + drainers * drainBody;
    const cpuCost = (looterTicks + drainers * CREEP_LIFE_TIME) * setting("cpuCostPerLooterTick", 0.001);
    return { energyCost, energyPrice, cpuCost, looters, capacity, tripsPerLife, tripTicks,
        looterTicks, drainers, bodyEnergy, fullBodyEnergy, complement, drainBody, resources };
}

function lootValue(room, resources) {
    const amounts = {};
    for (const pile of looting.lootablePiles(room)) {
        const store = pile.resourceType === undefined ? pile.store : { [pile.resourceType]: pile.amount };
        for (const resource in store) {
            const amount = store[resource];
            if (!(Number.isFinite(amount) && amount > 0) ||
                resource === RESOURCE_ENERGY && amount < config.get("loot.minEnergyAmount", 30)) continue;
            amounts[resource] = (amounts[resource] || 0) + amount;
        }
    }
    let value = 0, amount = 0;
    const byResource = {};
    for (const resource in amounts) {
        const unitPrice = price(resources[resource], false) || 0;
        byResource[resource] = { amount: amounts[resource], price: unitPrice, value: amounts[resource] * unitPrice };
        value += byResource[resource].value;
        amount += amounts[resource];
    }
    return { value, amount, byResource };
}

function energyEquivalent(room) {
    const snap = market.snapshot();
    if (!snap || !Number.isFinite(snap.tick) || snap.tick > Game.time ||
        Game.time - snap.tick > setting("priceMaxAge", 3600)) return null;
    const resources = snap.resources || {};
    const energyPrice = price(resources[RESOURCE_ENERGY], false);
    return energyPrice > 0 ? lootValue(room, resources).value / energyPrice : null;
}

function breakEven(name, motherName, model = costModel(name, motherName)) {
    if (model.reason) return null;
    const sell = price(model.resources[RESOURCE_ENERGY], false);
    if (!(sell > 0)) return null;
    const lifeCpu = CREEP_LIFE_TIME * setting("cpuCostPerLooterTick", 0.001);
    const fixed = (model.complement * Math.max(0, model.fullBodyEnergy - model.bodyEnergy) +
        model.drainers * model.drainBody) * model.energyPrice + model.drainers * lifeCpu;
    const perLooter = model.bodyEnergy * model.energyPrice + lifeCpu;
    const load = model.capacity * model.tripsPerLife;
    let looters = model.complement;
    // Solve the fixed point directly: n lives must carry the energy that pays for n lives.
    if (Math.ceil((fixed + looters * perLooter) / sell) > looters * load) {
        const margin = load * sell - perLooter;
        if (!(margin > 0)) return null;
        looters = Math.max(looters, Math.ceil(fixed / margin));
    }
    const required = Math.ceil((fixed + looters * perLooter) / sell);
    return Number.isFinite(required) && required <= looters * load ? required : null;
}

function estimate(room, motherName) {
    const model = costModel(room.name, motherName);
    if (model.reason) return model;
    const loot = lootValue(room, model.resources);
    if (!loot.amount) return { reason: "empty", roi: null };
    const looters = Math.max(model.complement, Math.ceil(loot.amount / (model.capacity * model.tripsPerLife)));
    const extra = looters - model.looters;
    const energyCost = model.energyCost + extra * model.bodyEnergy;
    const looterTicks = looters * CREEP_LIFE_TIME;
    const cpuCost = model.cpuCost + extra * CREEP_LIFE_TIME * setting("cpuCostPerLooterTick", 0.001);
    const roi = loot.value - energyCost * model.energyPrice - cpuCost;
    // The price table stays out of the result: decisions keep it in heap and the status prints it.
    return Object.assign({}, model, loot, { reason: roi > 0 ? "profitable" : "nonpositive-roi",
        roi, energyCost, cpuCost, looters, looterTicks, resources: undefined });
}

function leaveWatch(name, row) {
    Memory.autoLoot.watch = Memory.autoLoot.watch.filter((room) => room !== name);
    row[0] = null;
}

function ownerActive(room, owner) {
    return roomCache.foreignCreeps(room).some((creep) => creep.owner && creep.owner.username === owner) ||
        roomCache.structuresByType(room, STRUCTURE_SPAWN).some((spawn) =>
            spawn.owner && spawn.owner.username === owner && spawn.spawning);
}

function survey(name, row, room, owner) {
    row[5] = Game.time;
    const mother = looting.nearestMother(name);
    const model = costModel(name, mother);
    const threshold = breakEven(name, mother, model);
    // A missing price snapshot must not erase a previously surveyed threshold.
    const modelReason = threshold === null ? model.reason ||
        (!(price(model.resources[RESOURCE_ENERGY], false) > 0) ? "no-energy-price" : "no-break-even") : null;
    if (threshold !== null) { row[3] = threshold; row[4] = mother; }
    else if (modelReason !== "no-prices" && modelReason !== "no-energy-price") {
        row[3] = null; row[4] = null;
    }
    const equivalent = energyEquivalent(room);
    if (ownerActive(room, owner)) {
        leaveWatch(name, row); cancel(name, "owner activity resumed"); decide(name, "active");
        row[1] = Game.time; row[2] = owner;
        return;
    }
    row[2] = owner;
    if (looting.findMission(name)) { leaveWatch(name, row); decide(name, "mission-exists"); return; }
    if (!(Number.isFinite(row[3]) && Number.isFinite(equivalent) && equivalent >= row[3])) {
        leaveWatch(name, row);
        row[1] = Game.time;
        decide(name, modelReason || "below-break-even", { energyEquivalent: equivalent });
        return;
    }
    decide(name, "waiting-idle", { energyEquivalent: equivalent });
    const names = Memory.autoLoot.watch.filter((candidate) => candidate !== name).concat(name);
    names.sort((a, b) => {
        const surplus = (candidate) => {
            const value = decisions.get(candidate);
            // An incumbent with no heap decision (global reset) keeps its idle evidence.
            return value && Number.isFinite(value.energyEquivalent)
                ? value.energyEquivalent - Memory.autoLoot.candidates[candidate][3] : Infinity;
        };
        return surplus(b) - surplus(a) || a.localeCompare(b);
    });
    Memory.autoLoot.watch = names.slice(0, Math.floor(setting("maxWatched", 3)));
    for (const dropped of names.slice(Memory.autoLoot.watch.length)) {
        Memory.autoLoot.candidates[dropped][0] = null;
        decide(dropped, "watch-cap");
    }
    if (Memory.autoLoot.watch.includes(name)) {
        if (!Number.isFinite(row[0])) { row[0] = Game.time; row[1] = Game.time; }
    } else row[1] = Game.time;
}

function watch(name, row, room, owner) {
    const interval = watchTicks();
    if (!due(row[1], interval)) return;
    const gap = Game.time - row[1];
    if (row[2] !== owner) {
        leaveWatch(name, row); row[2] = owner; row[3] = null; row[4] = null; row[5] = Game.time;
        row[1] = Game.time; decide(name, "owner-changed"); return;
    }
    if (gap > Math.max(2 * interval, setting("maxSampleGap", 120)) || gap < 0) row[0] = null;
    row[1] = Game.time; row[2] = owner;
    if (ownerActive(room, owner)) {
        leaveWatch(name, row);
        cancel(name, "owner activity resumed");
        decide(name, "active"); return;
    }
    if (!Number.isFinite(row[0])) row[0] = Game.time;
    if (looting.findMission(name)) {
        leaveWatch(name, row);
        decide(name, "mission-exists"); return;
    }
    const equivalent = energyEquivalent(room);
    // Stale prices say nothing about the room: keep the watch and its idle evidence.
    if (equivalent === null) { decide(name, "no-prices"); return; }
    if (!(Number.isFinite(equivalent) && Number.isFinite(row[3]) && equivalent >= row[3])) {
        leaveWatch(name, row); decide(name, "below-break-even", { energyEquivalent: equivalent }); return;
    }
    decide(name, "waiting-idle", { energyEquivalent: equivalent });
    if (Game.time - row[0] <= setting("idleTicks", 3600)) { decide(name, "waiting-idle"); return; }
    const band = cpuTier.band();
    if (band !== "normal" && band !== "full") { decide(name, "cpu-band"); return; }
    if (automaticMissions().length >= setting("maxMissions", 2)) { decide(name, "mission-cap"); return; }
    const mother = row[4];
    const valuation = module.exports.estimate(room, mother);
    if (!(Number.isFinite(valuation.roi) && valuation.roi > 0)) {
        leaveWatch(name, row); decide(name, valuation.reason, valuation); return;
    }
    const id = looting.startMission(name, mother);
    if (id) {
        Memory.lootTargets[id].automatic = true;
        Memory.lootTargets[id].autoOwner = owner;
        leaveWatch(name, row);
    }
    decide(name, id ? "started" : "refused", valuation);
}

function tick() {
    if (!config.get("autoLoot.enabled", true)) {
        for (const entry of automaticMissions()) looting.finish(entry, "autoLoot disabled");
        return;
    }
    const roster = candidates();
    // Pruning must not remove the evidence before an existing mission is revoked.
    for (const entry of automaticMissions()) {
        const owner = ownerOf(entry.room);
        if (!owner || entry.autoOwner && entry.autoOwner !== owner) looting.finish(entry, "automatic owner authorization changed");
    }
    // A watched room that stopped qualifying must free its slot now: without vision it
    // would hold it until the next discovery.
    for (const name of Memory.autoLoot.watch.slice()) {
        if (!ownerOf(name)) { cancel(name, "target is own, allied or unowned"); leaveWatch(name, roster[name]); }
    }
    // Walks every known room: it belongs to the slow layer, like the survey.
    if (Game.time < discoveryTick || Game.time - discoveryTick >= surveyTicks()) {
        discover(roster); discoveryTick = Game.time;
    }
    for (const name in roster) {
        // Only a visible room can change; discover() prunes the rest on its own cadence.
        const room = Game.rooms[name];
        if (!room) continue;
        const owner = ownerOf(name);
        if (!owner) {
            cancel(name, "target is own, allied or unowned");
            delete roster[name]; decisions.delete(name); requested.delete(name);
            continue;
        }
        const row = roster[name];
        if (looting.findMission(name) && due(row[1], watchTicks())) {
            row[1] = Game.time; leaveWatch(name, row);
            if (ownerActive(room, owner)) { cancel(name, "owner activity resumed"); decide(name, "active"); }
            else decide(name, "mission-exists");
            continue;
        }
        if (row[2] !== owner) {
            leaveWatch(name, row); row[2] = owner; row[3] = null; row[4] = null;
            row[5] = Game.time; decide(name, "owner-changed"); continue;
        }
        if (due(row[5], surveyTicks())) survey(name, row, room, owner);
        if (Memory.autoLoot.watch.includes(name)) watch(name, row, room, owner);
    }
    Memory.autoLoot.watch = Memory.autoLoot.watch.filter((name) => roster[name]);
}

function observe(observers) {
    if (!config.get("autoLoot.enabled", true)) return false;
    const roster = candidates();
    const band = cpuTier.band();
    if (band === "low" || band === "critical" || !due(observedAt, Math.max(1, setting("observeEvery", 4)))) return false;
    const watched = Memory.autoLoot.watch;
    // Filter before sorting: on most passes nothing is due.
    const isDue = (name) => {
        const interval = watched.includes(name) ? watchTicks() : surveyTicks();
        const at = watched.includes(name) ? roster[name][1] : roster[name][5];
        return due(at, interval, 1) && due(requested.get(name), interval);
    };
    const names = Object.keys(roster).filter(isDue).sort((a, b) =>
        Number(watched.includes(b)) - Number(watched.includes(a)) ||
        (watched.includes(a) ? roster[a][1] - roster[b][1] : (roster[a][5] ?? -Infinity) - (roster[b][5] ?? -Infinity)));
    for (const name of names) {
        if (!ownerOf(name) || Game.rooms[name]) continue;
        let inRange = false;
        for (const obs of observers) {
            if (Game.map.getRoomLinearDistance(obs.room.name, name) > OBSERVER_RANGE) continue;
            inRange = true;
            if (obs.observeRoom(name) !== OK) continue;
            requested.set(name, Game.time);
            observedAt = Game.time;
            return true;
        }
        // Out of every observer's range: do not reconsider it until its next interval.
        if (!inRange) requested.set(name, Game.time);
    }
    return false;
}

function status(name) {
    const roster = Memory.autoLoot && Memory.autoLoot.candidates || {};
    return Object.keys(roster).filter((room) => !name || name === room).map((room) =>
        Object.assign({ room, idleSince: roster[room][0], sampledAt: roster[room][1], owner: roster[room][2],
            breakEven: roster[room][3], mother: roster[room][4], surveyedAt: roster[room][5],
            watched: (Memory.autoLoot.watch || []).includes(room) },
            decisions.get(room) || { decision: "awaiting-sample", roi: null }));
}

function publishStats() {
    if (!Memory.stats) return;
    Memory.stats.autoLoot = { enabled: config.get("autoLoot.enabled", true), tick: Game.time,
        candidates: Object.keys(Memory.autoLoot && Memory.autoLoot.candidates || {}).length,
        watched: (Memory.autoLoot && Memory.autoLoot.watch || []).length,
        // Watched rooms only: this object is serialized with Memory on every tick.
        breakEven: Object.fromEntries((Memory.autoLoot && Memory.autoLoot.watch || []).map((name) =>
            [name, Memory.autoLoot.candidates[name] && Memory.autoLoot.candidates[name][3]])),
        active: automaticMissions().length, last: lastDecision,
        routes: require("./lootRelay").routeDiagnostics() };
}

global.autoLootStatus = function (name) {
    const result = status(name);
    console.log(JSON.stringify(result));
    return result;
};

module.exports = { tick, observe, estimate, breakEven, energyEquivalent, status, publishStats };
