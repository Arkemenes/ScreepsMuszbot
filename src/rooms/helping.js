// Big helpers for small rooms (ROADMAP 0191). A room of mine whose energy
// capacity only buys tiny bodies (helpers.maxTargetCapacity) gets
// helpers.perRoom full-size WORK/CARRY/MOVE workers from its nearest strong
// mother (RCL >= helpers.minMotherRcl, storage >= helpers.minMotherStorage,
// bucket out of the critical band). One 48-part helper does the work of 6-8
// local 6-part creeps, so the small room's own builder/upgrader demand is cut
// by the helpers' WORK parts (rooms/needs.js). The replacement is spawned
// ahead of time - travel + spawn time before the current helper dies - so
// the room never goes without one. This module decides; roles/helper.js
// only executes. Nothing is stored in Memory beyond the creeps' own memory.
//   helpStatus()  -> console: each target, its mother and its helpers

const config = require("../utils/config");
const census = require("../utils/census");
const roomCache = require("../utils/roomCache");
const remotes = require("./remotes");

const HELPER_UNIT = [WORK, CARRY, MOVE];

function enabled() {
    return config.get("helpers.enabled", true) !== false;
}

function quiet(name) {
    const mem = Memory.rooms[name];
    return !(mem && (mem.defenseActive || mem.enemies > 0));
}

function isTarget(room) {
    return !!(room && room.controller && room.controller.my &&
        roomCache.mySpawns(room).length &&
        room.energyCapacityAvailable < config.get("helpers.maxTargetCapacity", 1800) &&
        quiet(room.name));
}

function canHelp(room) {
    if (!room || !room.controller || !room.controller.my) return false;
    if (room.controller.level < config.get("helpers.minMotherRcl", 7)) return false;
    if (!room.storage || (room.storage.store[RESOURCE_ENERGY] || 0) < config.get("helpers.minMotherStorage", 50000)) {
        return false;
    }
    if (!roomCache.mySpawns(room).length || !quiet(room.name)) return false;
    return require("../utils/cpuTier").band() !== "critical";
}

// Loaded WORK/CARRY/MOVE body: 2 ticks a plain tile, ~50 tiles a room.
function travelTicks(fromRoomName, toRoomName) {
    const hops = remotes.roomDistance(fromRoomName, toRoomName);
    return hops === Infinity ? Infinity : hops * config.get("helpers.ticksPerHop", 100);
}

function inReach(motherName, targetName) {
    const lifetime = typeof CREEP_LIFE_TIME === "number" ? CREEP_LIFE_TIME : 1500;
    return remotes.roomDistance(motherName, targetName) <= config.get("helpers.maxHops", 4) &&
        travelTicks(motherName, targetName) <= lifetime - config.get("helpers.minWorkTicks", 500);
}

// target room name -> mother room name (or null), one pass per tick
let assignTick = -1;
let assignment = {};
function assignments() {
    if (assignTick === Game.time) return assignment;
    assignTick = Game.time;
    assignment = {};
    if (!enabled()) return assignment;
    const mothers = Object.keys(Game.rooms).filter((n) => canHelp(Game.rooms[n])).sort();
    if (!mothers.length) return assignment;
    for (const name of Object.keys(Game.rooms).sort()) {
        if (!isTarget(Game.rooms[name])) continue;
        let best = null;
        let bestHops = Infinity;
        for (const mother of mothers) {
            if (mother === name || !inReach(mother, name)) continue;
            const hops = remotes.roomDistance(mother, name);
            if (hops < bestHops) { best = mother; bestHops = hops; }
        }
        if (best) assignment[name] = best;
    }
    return assignment;
}

function motherFor(targetName) {
    return assignments()[targetName] || null;
}

function targetsOf(motherRoom) {
    const all = assignments();
    return Object.keys(all).filter((t) => all[t] === motherRoom.name);
}

function helpersFor(targetName) {
    return census.all("helper").filter((c) => c.memory.home === targetName);
}

// Always the full body the mother can pay (canHelp already vouched for it) - never
// population.scaledBody's minimal body for an unstable room.
function body(motherRoom) {
    const unitCost = _.sum(HELPER_UNIT, (part) => BODYPART_COST[part]);
    const times = Math.max(1, Math.min(Math.floor(motherRoom.energyCapacityAvailable / unitCost),
        Math.floor(50 / HELPER_UNIT.length)));
    let parts = [];
    for (let i = 0; i < times; i++) parts = parts.concat(HELPER_UNIT);
    return parts;
}

// Helpers still covering the target once a fresh one would arrive: a helper
// that dies before then needs its replacement spawned now.
function deficit(motherRoom, targetName) {
    const lead = travelTicks(motherRoom.name, targetName) +
        body(motherRoom).length * (typeof CREEP_SPAWN_TIME === "number" ? CREEP_SPAWN_TIME : 3);
    const covering = helpersFor(targetName).filter((c) =>
        c.spawning || c.ticksToLive === undefined || c.ticksToLive > lead).length;
    return Math.max(0, config.get("helpers.perRoom", 1) - covering);
}

function wanted(motherRoom) {
    return targetsOf(motherRoom).reduce((n, t) => n + deficit(motherRoom, t), 0);
}

function nextTarget(motherRoom) {
    return targetsOf(motherRoom).find((t) => deficit(motherRoom, t) > 0) || null;
}

// WORK parts of the helpers working for (or on their way to) `targetName` -
// what rooms/needs.js takes off that room's own builder/upgrader demand.
function helperWork(targetName) {
    let work = 0;
    for (const c of helpersFor(targetName)) {
        for (const part of c.body) if (part.type === WORK) work++;
    }
    return work;
}

global.helpStatus = function () {
    const all = assignments();
    const targets = Object.keys(all);
    if (!targets.length) {
        console.log("[helpers] no small room has a mother in reach" + (enabled() ? "" : " (helpers.enabled is false)"));
        return [];
    }
    return targets.map((t) => {
        const list = helpersFor(t).map((c) => c.name + "(" + (c.spawning ? "spawning" : c.ticksToLive) + ")");
        console.log(`[helpers] ${t} <- ${all[t]}: ${list.join(" ") || "none yet"}, ${helperWork(t)} WORK`);
        return { target: t, mother: all[t], helpers: list, work: helperWork(t) };
    });
};

module.exports = {
    HELPER_UNIT,
    isTarget,
    canHelp,
    motherFor,
    targetsOf,
    helpersFor,
    body,
    wanted,
    nextTarget,
    helperWork,
};
