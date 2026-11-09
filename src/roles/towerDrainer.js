// Draws tower fire away from looters until the towers are dry (ROADMAP 0216).
// rooms/towerDrain.js decides; this only executes.
const config = require("../utils/config");
const census = require("../utils/census");
const roomCache = require("../utils/roomCache");
const routing = require("../utils/routing");
const combat = require("../utils/combat");
const names = require("../utils/names");
const towerDrain = require("../rooms/towerDrain");
const looting = require("../rooms/looting");

const TRAVEL = { range: 20, blockHostiles: false, trustPassiveOwners: true };
const safeTiles = new Map();

function body() {
    const parts = {
        tough: config.get("drain.body.tough", 12),
        heal: config.get("drain.body.heal", 12),
        move: config.get("drain.body.move", 25),
        attack: config.get("drain.body.attack", 1),
    };
    return Array(parts.tough).fill(TOUGH).concat(Array(parts.move).fill(MOVE),
        Array(parts.attack).fill(ATTACK), Array(parts.heal).fill(HEAL));
}

function target(loot) {
    const room = Game.rooms[loot.room];
    if (!room) return null;
    if (room.storage) return room.storage;
    const piles = looting.lootablePiles(room).slice();
    return piles.sort((a, b) => (b.amount || b.store && b.store.getUsedCapacity() || 0) -
        (a.amount || a.store && a.store.getUsedCapacity() || 0))[0] || room.controller;
}

function towerEnergy(towers) { return towers.reduce((sum, t) => sum + t.store.energy, 0); }

function armedHostile(room) {
    return roomCache.foreignCreeps(room).some((hostile) => hostile.body && hostile.body.some((p) =>
        p.hits > 0 && (p.type === ATTACK || p.type === RANGED_ATTACK)));
}

function activeSafeMode(room) {
    const c = room.controller;
    return !!(c && c.safeMode && c.safeMode > 0);
}

function targetCovered(room, loot) {
    const object = target(loot);
    if (!object || !object.pos) return false;
    return roomCache.structuresByType(room, STRUCTURE_RAMPART).some((rampart) => !rampart.my &&
        rampart.pos.x === object.pos.x && rampart.pos.y === object.pos.y);
}

function ownerName(room) {
    return room.controller && room.controller.owner && room.controller.owner.username ||
        (Memory.rooms[room.name] || {}).owner;
}

function holdPosition(creep, loot, towers) {
    const minRange = config.get("drain.holdRange", 20);
    if (towers.every((tower) => creep.pos.getRangeTo(tower) >= minRange)) return;
    const signature = towers.map((tower) => tower.id + ":" + tower.pos.x + "," + tower.pos.y).join("|");
    let candidates = safeTiles.get(creep.room.name);
    if (!candidates || candidates.signature !== signature) {
        candidates = { signature, tiles: [] };
        const terrain = Game.map.getRoomTerrain(creep.room.name);
        for (let x = 1; x < 49; x++) for (let y = 1; y < 49; y++) {
            if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
            const tile = new RoomPosition(x, y, creep.room.name);
            if (towers.every((tower) => tile.getRangeTo(tower) >= minRange)) candidates.tiles.push(tile);
        }
        safeTiles.set(creep.room.name, candidates);
    }
    let best = null;
    let bestDistance = Infinity;
    for (const candidate of candidates.tiles) {
        const distance = creep.pos.getRangeTo(candidate);
        if (distance < bestDistance) { best = candidate; bestDistance = distance; }
    }
    if (best) creep.moveTo(best, { range: 0, reusePath: 5 });
    else towerDrain.abort(loot, "no safe holding tile");
}

function retire(creep) {
    if (creep.room.name !== creep.memory.home) {
        travel(creep, creep.memory.home, towerDrain.missionFor(creep));
        return;
    }
    const spawn = creep.pos.findClosestByRange(FIND_MY_SPAWNS);
    if (!spawn) creep.suicide();
    else if (spawn.recycleCreep(creep) === ERR_NOT_IN_RANGE) creep.moveTo(spawn, { range: 1 });
}

// The mission this room should spawn a drainer for: one per mission, from the best room only.
function pendingMission(room) {
    return Object.values(Memory.lootTargets || {}).find((loot) => {
        if (!towerDrain.required(loot)) return false;
        const best = towerDrain.spawnRoom(loot);
        if (!best || best.name !== room.name) return false;
        const d = towerDrain.begin(loot);
        return d.phase !== "clear" && d.phase !== "aborted" &&
            !census.all("towerDrainer").some((creep) => creep.memory.lootId === loot.id);
    });
}

function travel(creep, room, loot) {
    return routing.travelToRoom(creep, room, Object.assign({}, TRAVEL, towerDrain.travelOptions(loot)));
}

function runOutside(creep, loot) {
    const ready = creep.hits >= creep.hitsMax * config.get("drain.returnRatio", 0.95);
    if (ready) delete creep.memory.retreating;
    if (!creep.memory.retreating) creep.memory.fromRoom = creep.room.name;
    if (ready) travel(creep, loot.drain.room || loot.room, loot);
    else routing.nudgeAwayFromBorder(creep); // heal here, never resting on an exit tile
}

function runProbe(creep, loot, damaged, nudged) {
    const d = loot.drain;
    if (damaged) {
        towerDrain.transition(loot, "drain");
        const owner = ownerName(creep.room);
        if (owner) towerDrain.markAggressive(owner, creep.room.name);
        return;
    }
    if (nudged) return;
    if (d.room && d.room !== loot.room) {
        const center = new RoomPosition(25, 25, d.room);
        if (creep.pos.getRangeTo(center) > config.get("drain.probeArrivalRange", 3)) {
            d.centerTicks = 0;
            creep.moveTo(center, { range: config.get("drain.probeArrivalRange", 3), reusePath: 5 });
            return;
        }
        d.centerTicks = (d.centerTicks || 0) + 1;
        if (d.centerTicks >= config.get("drain.probeTransitTicks", 30)) {
            const owner = ownerName(creep.room);
            if (owner) towerDrain.setOpponent(owner, "passive", creep.room.name);
            towerDrain.advanceTransit(loot, false);
        }
        return;
    }
    d.edgeTicks = d.edgeTicks || 0;
    if (d.edgeTicks < config.get("drain.probeTicks", 10)) {
        d.edgeTicks++;
        return;
    }
    const goal = target(loot);
    if (!goal) return;
    const arrival = config.get("drain.probeArrivalRange", 3);
    if (creep.pos.getRangeTo(goal) <= arrival) {
        const owner = ownerName(creep.room);
        if (owner) towerDrain.setOpponent(owner, "passive", creep.room.name);
        towerDrain.transition(loot, "clear");
        return;
    }
    creep.moveTo(goal, { range: arrival, reusePath: 5 });
}

const role = {
    run(creep) {
        combat.silenceAttackAlerts(creep);
        if (creep.hits < creep.hitsMax) creep.heal(creep);
        const damaged = towerDrain.trackDamage(creep);
        const loot = towerDrain.missionFor(creep);
        if (!loot) { retire(creep); return; }
        towerDrain.prepareTransit(loot);
        const d = towerDrain.begin(loot);
        // counted here, not in spawnData: a queued request may never be executed
        if (!creep.memory.counted) { d.spawned = (d.spawned || 0) + 1; creep.memory.counted = true; }
        if (d.phase === "clear") { retire(creep); return; }
        if (Game.time - (d.started || d.since) > config.get("drain.maxTicks", 5000)) {
            towerDrain.abort(loot, "maximum mission ticks exceeded");
            return;
        }
        const currentRoom = d.room || loot.room;
        if (creep.room.name !== currentRoom) { runOutside(creep, loot); return; }

        const room = creep.room;
        const towers = towerDrain.activeTowers(room);
        d.towerEnergy = towers.map((tower) => tower.store.energy);
        if (!towers.length) {
            if (currentRoom !== loot.room) towerDrain.advanceTransit(loot, true);
            else { towerDrain.transition(loot, "clear"); d.drained = true; }
            return;
        }
        if (currentRoom === loot.room && targetCovered(room, loot)) { towerDrain.abort(loot, "loot target covered by hostile rampart"); return; }
        if (activeSafeMode(room)) { towerDrain.abort(loot, "controller safe mode active"); return; }
        if (armedHostile(room)) { towerDrain.abort(loot, "armed hostile creep present"); return; }
        // the lowest level seen, so a refill of towers already drained is caught too
        const sum = towerEnergy(towers);
        if (Number.isFinite(d.energyBaseline) && sum > d.energyBaseline + config.get("drain.towerRefillMargin", 100)) {
            towerDrain.abort(loot, "tower energy increased");
            return;
        }
        d.energyBaseline = Number.isFinite(d.energyBaseline) ? Math.min(d.energyBaseline, sum) : sum;

        if (d.phase === "drain" && creep.hits < creep.hitsMax * config.get("drain.retreatRatio", 0.5)) {
            creep.memory.retreating = true;
        }
        if (creep.memory.retreating) {
            travel(creep, creep.memory.fromRoom || creep.memory.home, loot);
            return;
        }
        // the engine bounces a creep resting on an exit tile back to the other room
        const nudged = routing.nudgeAwayFromBorder(creep);
        if (d.phase === "probe") runProbe(creep, loot, damaged, nudged);
        else if (d.phase === "drain" && !nudged) holdPosition(creep, loot, towers);
    },
    wanted(room) {
        return pendingMission(room) ? 1 : 0;
    },
    spawn(room) {
        const mission = pendingMission(room);
        if (!mission) return false;
        if (mission.drain.spawned >= config.get("drain.maxDrainers", 2)) {
            towerDrain.abort(mission, "maximum drainers exceeded");
            return false;
        }
        return room.energyAvailable >= towerDrain.bodyCost();
    },
    spawnData(room) {
        const mission = pendingMission(room);
        if (!mission) return null;
        return {
            name: names.generate("towerDrainer"),
            body: body(),
            memory: { role: "towerDrainer", lootId: mission.id, targetRoom: mission.room, home: room.name, fromRoom: room.name },
        };
    },
};

module.exports = role;
