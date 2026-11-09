"use strict";
// ROADMAP 0219: bounded evidence in Memory; valuations and decisions stay in heap.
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

function setting(key, fallback) {
    const n = Number(config.get("autoLoot." + key, fallback));
    return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function sampleTicks() { return Math.max(60, setting("sampleTicks", 60)); }

function candidates() {
    const state = Memory.autoLoot || (Memory.autoLoot = { candidates: {} });
    const roster = state.candidates || (state.candidates = {});
    if (rosterSource !== roster) {
        rosterSource = roster;
        discoveryTick = -Infinity;
        decisions.clear(); requested.clear(); lastDecision = null;
    }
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
        roster[name] = [null, Game.time - sampleTicks(), owner];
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

function estimate(room, motherName) {
    const mother = Game.rooms[motherName];
    const entry = { id: "auto:" + room.name, room: room.name, from: motherName };
    const refusal = looting.refusalReason(room.name, motherName);
    if (refusal) return { reason: "no-mother", roi: null };
    if (!(config.get("loot.maxHaulers", 3) > 0)) return { reason: "no-looters", roi: null };
    if (Memory.rooms[motherName] && Memory.rooms[motherName].defenseActive) return { reason: "mother-defense", roi: null };
    // tripHops deliberately falls back to map distance on route failure; ROI cannot.
    const routing = require("../utils/routing");
    const opts = { trustPassiveOwners: true, allowUnplannedHop: true, incrementalRoute: true };
    if (!Array.isArray(routing.findRoute(motherName, room.name, opts)) ||
        !Array.isArray(routing.findRoute(room.name, motherName, opts))) return { reason: "no-route", roi: null };
    if (!looting.freshTripFits(entry)) return { reason: "trip-too-long", roi: null };
    const hops = looting.tripHops(motherName, room.name, entry) + looting.tripHops(room.name, motherName, entry);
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
    if (!amount) return { reason: "empty", roi: null };
    const body = require("../utils/population").scaledBody(mother, [CARRY, MOVE]);
    const capacity = body.filter((part) => part === CARRY).length *
        (typeof CARRY_CAPACITY === "number" ? CARRY_CAPACITY : 50);
    if (!(capacity > 0)) return { reason: "no-capacity", roi: null };
    const bodyEnergy = body.reduce((sum, part) => sum + BODYPART_COST[part], 0);
    const looters = Math.max(Math.ceil(config.get("loot.maxHaulers", 3)), Math.ceil(amount / (capacity * tripsPerLife)));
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
    const roi = value - energyCost * energyPrice - cpuCost;
    return { reason: roi > 0 ? "profitable" : "nonpositive-roi", roi, value, energyCost, energyPrice,
        cpuCost, looters, capacity, tripsPerLife, tripTicks, looterTicks, drainers, byResource };
}

function sample(name, row, room, owner) {
    const interval = sampleTicks();
    if (row[1] <= Game.time && Game.time - row[1] < interval) return;
    const gap = Game.time - row[1];
    if (row[2] !== owner || gap > Math.max(interval, setting("maxSampleGap", 120)) || gap < 0) row[0] = null;
    row[1] = Game.time; row[2] = owner;
    const active = roomCache.foreignCreeps(room).some((creep) => creep.owner && creep.owner.username === owner) ||
        roomCache.structuresByType(room, STRUCTURE_SPAWN).some((spawn) =>
            spawn.owner && spawn.owner.username === owner && spawn.spawning);
    if (active) {
        row[0] = null;
        cancel(name, "owner activity resumed");
        decide(name, "active"); return;
    }
    if (!Number.isFinite(row[0])) row[0] = Game.time;
    if (looting.findMission(name)) {
        row[0] = Game.time;
        decide(name, "mission-exists"); return;
    }
    if (Game.time - row[0] <= setting("idleTicks", 3600)) { decide(name, "waiting-idle"); return; }
    const band = cpuTier.band();
    if (band !== "normal" && band !== "full") { decide(name, "cpu-band"); return; }
    if (automaticMissions().length >= setting("maxMissions", 2)) { decide(name, "mission-cap"); return; }
    const mother = looting.nearestMother(name);
    const valuation = estimate(room, mother);
    if (!(Number.isFinite(valuation.roi) && valuation.roi > 0)) { decide(name, valuation.reason, valuation); return; }
    const id = looting.startMission(name, mother);
    if (id) {
        Memory.lootTargets[id].automatic = true;
        Memory.lootTargets[id].autoOwner = owner;
        row[0] = Game.time;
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
    if (Game.time < discoveryTick || Game.time - discoveryTick >= sampleTicks()) {
        discover(roster); discoveryTick = Game.time;
    }
    for (const name in roster) {
        const owner = ownerOf(name);
        if (!owner) {
            cancel(name, "target is own, allied or unowned");
            delete roster[name]; decisions.delete(name); requested.delete(name);
            continue;
        }
        const room = Game.rooms[name];
        if (room) sample(name, roster[name], room, owner);
    }
}

function observe(observers) {
    if (!config.get("autoLoot.enabled", true)) return false;
    const roster = candidates();
    const names = Object.keys(roster).sort((a, b) => roster[a][1] - roster[b][1]);
    for (const name of names) {
        if (!ownerOf(name) || Game.rooms[name] || Game.time - roster[name][1] < sampleTicks() - 1 ||
            Game.time - (requested.get(name) || -Infinity) < sampleTicks()) continue;
        for (const obs of observers) {
            if (Game.map.getRoomLinearDistance(obs.room.name, name) > OBSERVER_RANGE) continue;
            if (obs.observeRoom(name) !== OK) continue;
            requested.set(name, Game.time);
            return true;
        }
    }
    return false;
}

function status(name) {
    const roster = Memory.autoLoot && Memory.autoLoot.candidates || {};
    return Object.keys(roster).filter((room) => !name || name === room).map((room) =>
        Object.assign({ room, idleSince: roster[room][0], sampledAt: roster[room][1], owner: roster[room][2] },
            decisions.get(room) || { decision: "awaiting-sample", roi: null }));
}

function publishStats() {
    if (!Memory.stats) return;
    Memory.stats.autoLoot = { enabled: config.get("autoLoot.enabled", true), tick: Game.time,
        candidates: Object.keys(Memory.autoLoot && Memory.autoLoot.candidates || {}).length,
        active: automaticMissions().length, last: lastDecision };
}

global.autoLootStatus = function (name) {
    const result = status(name);
    console.log(JSON.stringify(result));
    return result;
};

module.exports = { tick, observe, estimate, status, publishStats };
