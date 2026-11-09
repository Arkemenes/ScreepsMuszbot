// Tower drain mission policy and opponent memory (ROADMAP 0216).
const config = require("../utils/config");
const census = require("../utils/census");
const roomCache = require("../utils/roomCache");
const { isAlly } = require("../utils/hostiles");
const remotes = require("./remotes");

const damageSeen = new Map();
const lootVisits = new Map(); // creep name -> { owner, room } after taking loot under active towers
const activeCache = new Map();
const transitPlans = new Map();
let opponentKeyCache;

function opponents() { return Memory.opponents || (Memory.opponents = {}); }
function state(name) { return name && opponents()[name] ? opponents()[name].state : null; }

function setOpponent(name, value, room) {
    if (!name) return null;
    const all = opponents();
    opponentKeyCache = null;
    if (value == null) { delete all[name]; return null; }
    if (value !== "passive" && value !== "aggressive") return null;
    return (all[name] = { state: value, tick: Game.time, room: room || null });
}

function markAggressive(name, room) {
    setOpponent(name, "aggressive", room);
    for (const loot of Object.values(Memory.lootTargets || {})) {
        if (loot.drain && loot.drain.drainedRooms) delete loot.drain.drainedRooms[room];
        const owner = Memory.rooms[loot.room] && Memory.rooms[loot.room].owner;
        if (owner === name && loot.drain && loot.drain.phase === "clear") delete loot.drain;
    }
    for (const creep of census.all("looter")) {
        const transit = creep.memory.lootReturnTransit;
        if (transit && transit.drain) delete transit.drain.drainedRooms[room];
    }
}

function ownerOf(room) {
    const controller = room && room.controller;
    const owner = controller && controller.owner && controller.owner.username ||
        Memory.rooms[room && room.name] && Memory.rooms[room.name].owner || null;
    return owner && typeof owner === "object" ? owner.username : owner;
}

function opponentKey() {
    const all = opponents();
    if (!opponentKeyCache || opponentKeyCache.tick !== Game.time || opponentKeyCache.source !== all) {
        opponentKeyCache = { tick: Game.time, source: all,
            key: JSON.stringify(Object.keys(all).sort().map((name) => [name, all[name] && all[name].state])) };
    }
    return opponentKeyCache.key;
}

function transitKey(drainedRooms) {
    const ttl = config.get("drain.transitDrainedTicks", 1500);
    return opponentKey() + "|" + JSON.stringify(Object.entries(drainedRooms || {}).map(([room, tick]) =>
        [room, Game.time >= tick && Game.time - tick < ttl]));
}

function trustedRoom(roomName, drainedRooms) {
    const room = Game.rooms[roomName];
    const mem = Memory.rooms[roomName] || {};
    const level = room && room.controller ? room.controller.level : mem.controllerLevel;
    if (Number.isFinite(level) && level < 3) return true;
    if (state(ownerOf(room || { name: roomName })) === "passive") return true;
    const tick = drainedRooms && drainedRooms[roomName];
    return Number.isFinite(tick) && Game.time >= tick &&
        Game.time - tick < config.get("drain.transitDrainedTicks", 1500);
}

// Only the queue planner ignores owners; moving creeps must prove each transit room safe.
function transitRooms(loot, mother) {
    const routing = require("../utils/routing");
    const route = routing.findRoute(typeof mother === "string" ? mother : mother.name, loot.room,
        { trustPassiveOwners: true, probeTransit: true });
    if (!Array.isArray(route)) return [];
    return route.map((step) => step.room).filter((name) => {
        if (name === loot.room) return false;
        const room = Game.rooms[name];
        const owner = ownerOf(room || { name });
        if (!owner || isMine(room, name) || isAlly(owner) || trustedRoom(name, loot.drain && loot.drain.drainedRooms)) return false;
        if (room) return activeTowers(room).length > 0;
        const mem = Memory.rooms[name] || {};
        return mem.controllerLevel >= 3 && mem.numberOfTowers > 0;
    });
}

function isMine(room, roomName) {
    if (room && room.controller) return !!room.controller.my;
    return !!(Memory.rooms[roomName] && Memory.rooms[roomName].my);
}

function activeTowers(room) {
    if (!room) return [];
    const cached = activeCache.get(room.name);
    if (cached && cached.tick === Game.time) return cached.towers;
    const controller = room.controller;
    const level = controller && controller.level || (Memory.rooms[room.name] || {}).controllerLevel || 0;
    const limits = global.CONTROLLER_STRUCTURES && CONTROLLER_STRUCTURES[STRUCTURE_TOWER];
    const allowed = limits && limits[level];
    // isActive() first: the engine picks which towers the RCL keeps running, not list order
    const towers = allowed > 0 ? roomCache.structuresByType(room, STRUCTURE_TOWER)
        .filter((tower) => typeof tower.isActive !== "function" || tower.isActive())
        .slice(0, allowed)
        .filter((tower) => tower.store && tower.store.energy >= config.get("drain.minTowerEnergy", 10)) : [];
    activeCache.set(room.name, { tick: Game.time, towers });
    return towers;
}

// Danger is independent of whether the drain executor is enabled.
function targetDangerous(loot) {
    if (!loot) return false;
    const room = Game.rooms[loot.room];
    const owner = ownerOf(room || { name: loot.room });
    if (!owner || isMine(room, loot.room) || isAlly(owner) || state(owner) === "passive") return false;
    if (room) return activeTowers(room).length > 0;
    const mem = Memory.rooms[loot.room] || {};
    return !!(mem.owner === owner && mem.controllerLevel >= 3 && mem.numberOfTowers > 0);
}

function targetRequired(loot) {
    return !!(loot && !loot.noDrain && config.get("drain.enabled", true) && targetDangerous(loot));
}

function prepareTransit(loot) {
    if (!loot || loot.noDrain || !config.get("drain.enabled", true)) return;
    const key = transitKey(loot.drain && loot.drain.drainedRooms);
    const memo = transitPlans.get(loot.id);
    if (memo && memo.loot === loot && memo.from === loot.from && memo.key === key) return;
    const rooms = transitRooms(loot, loot.from);
    if (rooms.length || loot.drain) {
        const d = begin(loot);
        d.rooms = rooms;
        const next = rooms[0] || loot.room;
        if (d.room && d.room !== next) resetRoom(loot, next);
        else d.room = next;
        // A clear target does not prevent a later transit incident from being resolved.
        if (rooms.length && d.phase === "clear") resetRoom(loot, next);
    }
    const cap = Math.max(1, config.get("drain.transitCacheMissions", 100));
    if (transitPlans.size >= cap) {
        for (const [id, entry] of transitPlans) {
            if (!Memory.lootTargets || Memory.lootTargets[id] !== entry.loot) transitPlans.delete(id);
        }
        if (transitPlans.size >= cap) transitPlans.delete(transitPlans.keys().next().value);
    }
    transitPlans.set(loot.id, { loot, from: loot.from, key });
}

function required(loot) {
    prepareTransit(loot);
    return targetRequired(loot) || !!(loot && !loot.noDrain && config.get("drain.enabled", true) &&
        loot.drain && loot.drain.rooms && loot.drain.rooms.length);
}

function blocksLooters(loot) {
    if (!targetRequired(loot)) return false;
    const d = loot.drain;
    return !d || d.phase !== "clear";
}

function resetRoom(loot, roomName) {
    const d = loot.drain;
    d.room = roomName;
    for (const field of ["edgeTicks", "centerTicks", "energyBaseline", "towerEnergy", "drained"]) delete d[field];
    transition(loot, "probe");
}

function advanceTransit(loot, drained) {
    const d = loot.drain;
    if (drained) {
        const cleared = d.drainedRooms || (d.drainedRooms = {});
        for (const name of Object.keys(cleared)) {
            if (Game.time - cleared[name] >= config.get("drain.transitDrainedTicks", 1500)) delete cleared[name];
        }
        cleared[d.room] = Game.time;
    }
    d.rooms.shift();
    resetRoom(loot, d.rooms[0] || loot.room);
    if (!d.rooms.length && !targetRequired(loot)) transition(loot, "clear");
    transitPlans.delete(loot.id);
}

function travelOptions(loot) {
    return { trustPassiveOwners: true, drainedRooms: loot && loot.drain && loot.drain.drainedRooms };
}

function begin(loot) {
    if (!loot.drain) loot.drain = { phase: "probe", since: Game.time, started: Game.time, spawned: 0 };
    return loot.drain;
}

function missionFor(creep) {
    const loot = creep.memory.lootId && Memory.lootTargets && Memory.lootTargets[creep.memory.lootId];
    return loot && loot.room === creep.memory.targetRoom ? loot : null;
}

// Keep only the original, unexpired grants for cargo already on its final trip.
function preserveTransit(loot, members) {
    const grants = loot.drain && loot.drain.drainedRooms;
    const ttl = config.get("drain.transitDrainedTicks", 1500);
    const valid = Object.fromEntries(Object.entries(grants || {}).filter(([, tick]) =>
        Number.isFinite(tick) && Game.time >= tick && Game.time - tick < ttl));
    if (!Object.keys(valid).length) return;
    for (const creep of members) {
        if (creep.store.getUsedCapacity() <= 0) continue;
        creep.memory.lootReturnTransit = { id: loot.id, room: loot.room, from: loot.from,
            drain: { drainedRooms: Object.assign({}, valid) } };
    }
}

// A return authorization supplies routing policy only; it never revives a mission.
function travelMissionFor(creep) {
    const active = missionFor(creep);
    const transit = creep.memory.lootReturnTransit;
    if (transit && (transit.id !== creep.memory.lootId || transit.room !== creep.memory.targetRoom ||
        transit.from !== creep.memory.home || creep.store.getUsedCapacity() <= 0)) {
        delete creep.memory.lootReturnTransit;
    }
    return active || creep.memory.lootReturnTransit || null;
}

// A looter that took loot under active towers and left unhurt is proof of a passive owner.
function noteLootTaken(creep) {
    const room = creep.room;
    const owner = ownerOf(room);
    if (!owner || isMine(room, room.name) || isAlly(owner) || state(owner) || !activeTowers(room).length) return;
    if (lootVisits.size > 100) lootVisits.clear();
    lootVisits.set(creep.name, { owner, room: room.name });
}

function trackDamage(creep) {
    const visit = lootVisits.get(creep.name);
    if (visit && visit.room !== creep.room.name) {
        lootVisits.delete(creep.name);
        if (creep.hits >= creep.hitsMax && !state(visit.owner)) setOpponent(visit.owner, "passive", visit.room);
    }
    const owner = ownerOf(creep.room);
    const previous = damageSeen.get(creep.name);
    let damaged = false;
    if (previous && previous.room === creep.room.name && previous.tick === Game.time - 1 &&
        creep.hits < previous.hits && owner && !isMine(creep.room, creep.room.name) && !isAlly(owner)) {
        const hostiles = roomCache.foreignCreeps(creep.room);
        const armedSystemHostile = hostiles.some((hostile) => {
            const username = hostile.owner && hostile.owner.username;
            if (username !== "Invader" && username !== "Source Keeper") return false;
            return hostile.body && hostile.body.some((part) => part.hits > 0 &&
                (part.type === ATTACK || part.type === RANGED_ATTACK));
        });
        if (!armedSystemHostile) { markAggressive(owner, creep.room.name); damaged = true; }
    }
    damageSeen.set(creep.name, { hits: creep.hits, room: creep.room.name, tick: Game.time });
    if (damageSeen.size > 100) {
        for (const [name, value] of damageSeen) if (Game.time - value.tick > 2) damageSeen.delete(name);
    }
    return damaged;
}

function spawnRoom(loot) {
    let best = null;
    const maxHops = config.get("loot.maxHops", 10);
    for (const room of Object.values(Game.rooms)) {
        if (!room.controller || !room.controller.my || !roomCache.mySpawns(room).length ||
            room.energyCapacityAvailable < bodyCost() || remotes.roomDistance(room.name, loot.room) > maxHops) continue;
        const mem = Memory.rooms[room.name] || {};
        if (mem.defenseActive || config.get("cpu.pauseLootersInCritical", true) &&
            require("../utils/cpuTier").band() === "critical") continue;
        if (require("../utils/resourceTiers").getEconomySnapshot(room).state === "critical") continue;
        if (!best || room.energyCapacityAvailable > best.energyCapacityAvailable) best = room;
    }
    return best;
}

function bodyCost() {
    const tough = config.get("drain.body.tough", 12);
    const heal = config.get("drain.body.heal", 12);
    const move = config.get("drain.body.move", 25);
    const attack = config.get("drain.body.attack", 1);
    return tough * BODYPART_COST[TOUGH] + heal * BODYPART_COST[HEAL] +
        move * BODYPART_COST[MOVE] + attack * BODYPART_COST[ATTACK];
}

function status(loot) {
    const needed = required(loot);
    if (!loot || !loot.drain) return { phase: needed ? "pending" : "clear", tick: null, towerEnergy: [], rooms: [], currentRoom: loot && loot.room };
    const currentRoom = loot.drain.room || loot.room;
    const room = Game.rooms[currentRoom];
    return { phase: loot.drain.phase, tick: loot.drain.since,
        rooms: (loot.drain.rooms || []).slice(), currentRoom,
        towerEnergy: room ? activeTowers(room).map((tower) => tower.store.energy) : loot.drain.towerEnergy || [] };
}

function abort(loot, reason) {
    loot.drain.phase = "aborted";
    loot.drain.reason = reason;
    require("./looting").finish(loot, "drain aborted: " + reason);
}

function transition(loot, phase) {
    loot.drain.phase = phase;
    loot.drain.since = Game.time;
}

module.exports = { activeTowers, targetDangerous, required, blocksLooters, prepareTransit, transitRooms, advanceTransit,
    travelOptions, trustedRoom, transitKey, begin, missionFor, trackDamage, noteLootTaken,
    preserveTransit, travelMissionFor,
    spawnRoom, bodyCost, status, abort, transition, state, setOpponent, markAggressive };

global.opponentStatus = function (name) {
    const all = opponents();
    const result = name ? all[name] || null : Object.assign({}, all);
    console.log("[opponents] " + JSON.stringify(result));
    return result;
};
global.setOpponent = function (name, value) {
    const result = setOpponent(name, value);
    console.log("[opponents] " + (result ? `${name}: ${value}` : `${name}: cleared`));
    return result;
};
