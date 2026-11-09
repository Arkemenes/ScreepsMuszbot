// Tower drain mission policy and opponent memory (ROADMAP 0216).
const config = require("../utils/config");
const census = require("../utils/census");
const roomCache = require("../utils/roomCache");
const { isAlly } = require("../utils/hostiles");
const remotes = require("./remotes");

const damageSeen = new Map();
const lootVisits = new Map(); // creep name -> { owner, room } after taking loot under active towers
const activeCache = new Map();

function opponents() { return Memory.opponents || (Memory.opponents = {}); }
function state(name) { return name && opponents()[name] ? opponents()[name].state : null; }

function setOpponent(name, value, room) {
    if (!name) return null;
    const all = opponents();
    if (value == null) { delete all[name]; return null; }
    if (value !== "passive" && value !== "aggressive") return null;
    return (all[name] = { state: value, tick: Game.time, room: room || null });
}

function markAggressive(name, room) {
    setOpponent(name, "aggressive", room);
    for (const loot of Object.values(Memory.lootTargets || {})) {
        const owner = Memory.rooms[loot.room] && Memory.rooms[loot.room].owner;
        if (owner === name && loot.drain && loot.drain.phase === "clear") delete loot.drain;
    }
}

function ownerOf(room) {
    const controller = room && room.controller;
    return controller && controller.owner && controller.owner.username ||
        Memory.rooms[room && room.name] && Memory.rooms[room.name].owner || null;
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

function required(loot) {
    if (!loot || loot.noDrain || !config.get("drain.enabled", true)) return false;
    const room = Game.rooms[loot.room];
    const owner = ownerOf(room || { name: loot.room });
    if (!owner || isMine(room, loot.room) || isAlly(owner) || state(owner) === "passive") return false;
    if (room) return activeTowers(room).length > 0;
    const mem = Memory.rooms[loot.room] || {};
    return !!(mem.owner === owner && mem.controllerLevel >= 3 && mem.numberOfTowers > 0);
}

function begin(loot) {
    if (!loot.drain) loot.drain = { phase: "probe", since: Game.time, started: Game.time, spawned: 0 };
    return loot.drain;
}

function missionFor(creep) {
    const loot = creep.memory.lootId && Memory.lootTargets && Memory.lootTargets[creep.memory.lootId];
    return loot && loot.room === creep.memory.targetRoom ? loot : null;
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
    if (!loot || !loot.drain) return { phase: required(loot) ? "pending" : "clear", tick: null, towerEnergy: [] };
    const room = Game.rooms[loot.room];
    return { phase: loot.drain.phase, tick: loot.drain.since,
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

module.exports = { activeTowers, required, begin, missionFor, trackDamage, noteLootTaken, spawnRoom, bodyCost, status, abort, transition, state, setOpponent, markAggressive };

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
