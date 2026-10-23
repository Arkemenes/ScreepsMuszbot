// A full-size worker a strong mother room lends to a small room of mine
// (ROADMAP 0191; rooms/helping.js decides who helps whom and when). It fills
// up from the mother's storage, travels to memory.home and works there as a
// builder: construction, then repairs, then the controller. Its role stays
// "helper" so rooms/needs.js can count its WORK parts against the room's own
// builder/upgrader demand.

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

const helper = {
    run(creep) {
        const target = creep.memory.home;
        if (!target) return;
        if (creep.room.name !== target) {
            if (creep.room.name === creep.memory.mother && loadAtMother(creep)) return;
            routing.travelToRoom(creep, target, { range: 20 });
            return;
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
            memory: { role: "helper", home: target, mother: room.name },
        };
    },
};

module.exports = helper;
