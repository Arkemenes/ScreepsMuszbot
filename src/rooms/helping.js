// Big helpers for small rooms (ROADMAP 0191). A room of mine whose energy
// capacity only buys tiny bodies (helpers.maxTargetCapacity) gets
// helpers.perRoom full-size WORK/CARRY/MOVE workers from its nearest strong
// mother (RCL >= helpers.minMotherRcl, storage >= helpers.minMotherStorage,
// bucket out of the critical band). One 48-part helper does the work of 6-8
// local 6-part creeps, so the small room's own builder/upgrader demand is cut
// by the helpers' WORK parts (rooms/needs.js). Near a mother the replacement
// is spawned ahead of time - travel + spawn time before the current helper
// dies - so the room never goes without one. Far from it (renew mode, below)
// one helper walks there once and is renewed at the target's spawn for good.
// This module decides; roles/helper.js only executes. Nothing is stored in Memory beyond the creeps' own memory.
//   helpStatus()  -> console: each target, its mother and its helpers

const config = require("../utils/config");
const census = require("../utils/census");
const roomCache = require("../utils/roomCache");
const roomStorage = require("../utils/roomStorage");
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
    const storage = roomStorage(room);
    if (!storage || (storage.store[RESOURCE_ENERGY] || 0) < config.get("helpers.minMotherStorage", 50000)) {
        return false;
    }
    if (!roomCache.mySpawns(room).length || !quiet(room.name)) return false;
    return require("../utils/cpuTier").band() !== "critical";
}

// Loaded WORK/CARRY/MOVE body: 2 ticks a plain tile, ~50 tiles a room; empty
// (a renew-mode helper does not load at the mother) half that.
function travelTicks(fromRoomName, toRoomName, empty) {
    const hops = remotes.roomDistance(fromRoomName, toRoomName);
    if (hops === Infinity) return Infinity;
    return hops * (empty ? config.get("helpers.ticksPerHopEmpty", 50) : config.get("helpers.ticksPerHop", 100));
}

// Renew mode (helpers.renew): "far" (default) when a loaded trip would take more
// than helpers.renewTravelTicks - a new helper per lifetime would then spend a
// quarter to half of it walking, while a renew costs ~100 ticks at the spawn
// per 1200 ticks of life; true = always, false = never.
function renewMode(motherName, targetName) {
    const setting = config.get("helpers.renew", "far");
    if (setting === true) return true;
    if (setting !== "far") return false;
    return travelTicks(motherName, targetName) > config.get("helpers.renewTravelTicks", 250);
}

function inReach(motherName, targetName) {
    const lifetime = typeof CREEP_LIFE_TIME === "number" ? CREEP_LIFE_TIME : 1500;
    const renew = renewMode(motherName, targetName);
    const maxHops = renew ? config.get("helpers.maxHopsRenew", 10) : config.get("helpers.maxHops", 4);
    return remotes.roomDistance(motherName, targetName) <= maxHops &&
        travelTicks(motherName, targetName, renew) <= lifetime - config.get("helpers.minWorkTicks", 500);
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
// that dies before then needs its replacement spawned now. A renew-mode helper
// keeps itself alive, so it covers until its renew has plainly failed
// (helpers.renewGiveUpTicks of life left).
function deficit(motherRoom, targetName) {
    const renew = renewMode(motherRoom.name, targetName);
    const lead = travelTicks(motherRoom.name, targetName, renew) +
        body(motherRoom).length * (typeof CREEP_SPAWN_TIME === "number" ? CREEP_SPAWN_TIME : 3);
    const giveUp = config.get("helpers.renewGiveUpTicks", 150);
    const covering = helpersFor(targetName).filter((c) =>
        c.spawning || c.ticksToLive === undefined ||
        c.ticksToLive > (c.memory.renew ? giveUp : lead)).length;
    return Math.max(0, config.get("helpers.perRoom", 1) - covering);
}

function wanted(motherRoom) {
    return targetsOf(motherRoom).reduce((n, t) => n + deficit(motherRoom, t), 0);
}

function nextTarget(motherRoom) {
    return targetsOf(motherRoom).find((t) => deficit(motherRoom, t) > 0) || null;
}

// WORK parts of helpers physically working in `targetName`. A helper in transit
// does not cover local worker slots yet; otherwise a long trip leaves the target
// room with no builder/upgrader.
function helperWork(targetName) {
    let work = 0;
    for (const c of helpersFor(targetName)) {
        if (!c.room || c.room.name !== targetName || c.spawning) continue;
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
    renewMode,
    targetsOf,
    helpersFor,
    body,
    wanted,
    nextTarget,
    helperWork,
};
