// A full-size worker a strong mother room lends to a small room of mine
// (ROADMAP 0191; rooms/helping.js decides who helps whom and when). It fills
// up from the mother's storage, travels to memory.home and works there as a
// builder: construction, then repairs, then the controller. Its role stays
// "helper" so rooms/needs.js can count its WORK parts against the room's own
// builder/upgrader demand. A renew-mode helper (memory.renew, far targets)
// travels empty and, low on life, walks to its room's spawn to be renewed
// (rooms/spawning.js renewHelpers does the renewCreep) instead of being replaced.
// In a room with no miner alive it mines for itself when there is nothing to pick
// up and feeds spawn/extensions first - nothing else would bring energy in.

const config = require("../utils/config");
const roomCache = require("../utils/roomCache");
const routing = require("../utils/routing");
const names = require("../utils/names");
const helping = require("../rooms/helping");
const builder = require("./builder");
const census = require("../utils/census");
const reservations = require("../utils/reservations");
const { energyPiles } = require("../utils/energy");
const { isDangerous } = require("../utils/combat");
const { rescueController } = require("../utils/downgradeRescue");

// Before leaving, top up from the mother's storage: the trip's first loads
// are free work for a room that is short of energy.
function loadAtMother(creep) {
    const storage = creep.room.storage;
    if (!storage || creep.memory.loaded || !creep.store.getFreeCapacity(RESOURCE_ENERGY) ||
        (storage.store[RESOURCE_ENERGY] || 0) < creep.store.getFreeCapacity(RESOURCE_ENERGY)) {
        creep.memory.loaded = true;
        return false;
    }
    if (creep.withdraw(storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        creep.moveTo(storage, { range: 1, reusePath: 10 });
    } else {
        creep.memory.loaded = true;
    }
    return true;
}

function stopRenew(creep) {
    delete creep.memory.renewing;
    delete creep.memory.renewWait;
    delete creep.memory.renewTtl;
}

// Renew trip: below helpers.renewBelowTicks, stand next to the closest spawn of
// the room until helpers.renewUntilTicks. No life gained for helpers.renewWaitTicks
// (a busy or dry spawn) gives up for 100 ticks and goes back to work. True while
// the trip owns this tick.
function renewTrip(creep) {
    const ttl = creep.ticksToLive || 0;
    const m = creep.memory;
    if (!m.renewing) {
        if (ttl >= config.get("helpers.renewBelowTicks", 300) || Game.time < (m.renewPauseUntil || 0)) return false;
        m.renewing = true;
        m.renewWait = Game.time;
        m.renewTtl = ttl;
        delete m.renewPauseUntil;
    }
    if (ttl >= config.get("helpers.renewUntilTicks", 1400)) {
        stopRenew(creep);
        return false;
    }
    if (ttl > m.renewTtl) m.renewWait = Game.time; // a renew landed
    m.renewTtl = ttl;
    const spawn = creep.pos.findClosestByRange(roomCache.mySpawns(creep.room));
    if (!spawn || Game.time - m.renewWait > config.get("helpers.renewWaitTicks", 100)) {
        stopRenew(creep);
        m.renewPauseUntil = Game.time + 100;
        return false;
    }
    if (!creep.pos.isNearTo(spawn)) creep.moveTo(spawn, { range: 1, reusePath: 10 });
    return true;
}

// Source to mine (memory.mining, kept until full): only for an empty helper with no
// pile worth taking.
function miningSource(creep) {
    const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
    let source = creep.memory.mining && Game.getObjectById(creep.memory.mining);
    if (source && source.energy > 0 && free > 0 && !isDangerous(source.pos, creep.room)) return source;
    delete creep.memory.mining;
    if (creep.store[RESOURCE_ENERGY] > 0 ||
        energyPiles(creep.room).some((pile) => reservations.available(creep, pile) >= 50)) return null;
    source = creep.pos.findClosestByRange(roomCache.sources(creep.room)
        .filter((s) => s.energy > 0 && !isDangerous(s.pos, creep.room)));
    if (!source) return null;
    creep.memory.mining = source.id;
    creep.clearState();
    reservations.release(creep);
    return source;
}

// The tick of a helper in a room with no miner. False = let the builder have it.
function workWithoutMiner(creep) {
    const source = miningSource(creep);
    if (source) {
        if (creep.harvest(source) === ERR_NOT_IN_RANGE) creep.moveTo(source, { range: 1, reusePath: 10 });
        return true;
    }
    if (!(creep.store[RESOURCE_ENERGY] > 0)) return false;
    const target = creep.pos.findClosestByRange(roomCache.mySpawns(creep.room)
        .concat(roomCache.structuresByType(creep.room, STRUCTURE_EXTENSION))
        .filter((s) => s.store.getFreeCapacity(RESOURCE_ENERGY) > 0));
    if (!target) return false;
    if (creep.transfer(target, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        creep.moveTo(target, { range: 1, reusePath: 10 });
    }
    return true;
}

const helper = {
    run(creep) {
        const target = creep.memory.home;
        if (!target) return;
        if (creep.room.name !== target) {
            if (!creep.memory.renew && creep.room.name === creep.memory.mother && loadAtMother(creep)) return;
            routing.travelToRoom(creep, target, { range: 20 });
            return;
        }
        if (rescueController(creep)) return;
        if (census.count(target, "miner", 0) === 0) {
            // the spawn holds every renew until a miner exists (rooms/spawning.js)
            stopRenew(creep);
            if (workWithoutMiner(creep)) return;
        } else {
            delete creep.memory.mining;
            if (creep.memory.renew && renewTrip(creep)) return;
        }
        builder.run(creep);
    },

    wanted(room) {
        return helping.wanted(room);
    },

    spawn(room) {
        return helping.wanted(room) > 0;
    },

    spawnData(room) {
        const target = helping.nextTarget(room);
        if (!target) return null;
        return {
            name: names.generate("helper"),
            body: helping.body(room),
            memory: helping.renewMode(room.name, target)
                ? { role: "helper", home: target, mother: room.name, renew: true }
                : { role: "helper", home: target, mother: room.name },
        };
    },
};

module.exports = helper;
