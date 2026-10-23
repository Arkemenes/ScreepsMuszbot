// A full-size worker a strong mother room lends to a small room of mine
// (ROADMAP 0191; rooms/helping.js decides who helps whom and when). It fills
// up from the mother's storage, travels to memory.home and works there as a
// builder: construction, then repairs, then the controller. Its role stays
// "helper" so rooms/needs.js can count its WORK parts against the room's own
// builder/upgrader demand. A renew-mode helper (memory.renew, far targets)
// travels empty and, low on life, walks to its room's spawn to be renewed
// (rooms/spawning.js renewHelpers does the renewCreep) instead of being replaced.

const config = require("../utils/config");
const roomCache = require("../utils/roomCache");
const routing = require("../utils/routing");
const names = require("../utils/names");
const helping = require("../rooms/helping");
const builder = require("./builder");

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

const helper = {
    run(creep) {
        const target = creep.memory.home;
        if (!target) return;
        if (creep.room.name !== target) {
            if (!creep.memory.renew && creep.room.name === creep.memory.mother && loadAtMother(creep)) return;
            routing.travelToRoom(creep, target, { range: 20 });
            return;
        }
        if (creep.memory.renew && renewTrip(creep)) return;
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
