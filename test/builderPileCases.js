"use strict";

// ARK-289 B2: builders avoid tiny piles and range-pick static stores unless pathfinding is needed.
module.exports = function (project, assert) {
    const path = require("path");
    const builder = require(path.join(project, "src/roles/builder"));
    const reservations = require(path.join(project, "src/utils/reservations"));
    const saved = { game: global.Game, memory: global.Memory, available: reservations.available };
    try {
        global.Memory = Object.assign({}, saved.memory, { settings: {} });
        let tick = saved.game.time || 0;
        const mkCreep = (name, capacity) => ({ name, room: { name: "BuilderPileRoom" },
            store: { getFreeCapacity: () => capacity },
            pos: {
                pathCalls: 0,
                rangeCalls: 0,
                findClosestByPath(list) { this.pathCalls++; return list[0] || null; },
                findClosestByRange(list) { this.rangeCalls++; return list[0] || null; },
            } });
        const pile = (id, amount, extra) => Object.assign({ id, amount, resourceType: RESOURCE_ENERGY,
            pos: new RoomPosition(10, 10, "BuilderPileRoom") }, extra || {});
        reservations.available = (_creep, item) => item.amount;

        const small = pile("builder-small", 40);
        const usable = pile("builder-usable", 80);
        const thresholdCreep = mkCreep("BuilderThreshold", 200);
        const thresholdPick = builder.pickEnergyPile(thresholdCreep, [small, usable], true).pile;
        assert(thresholdPick === usable,
            "ARK-289 B2: builder skips piles below half its free capacity, capped to the largest usable pile");

        const staticNear = pile("builder-static-near", 500, { resourceType: undefined, structureType: STRUCTURE_CONTAINER,
            store: { energy: 500 } });
        const staticFar = pile("builder-static-far", 600, { resourceType: undefined, structureType: STRUCTURE_STORAGE,
            store: { energy: 600 } });
        const rangeCreep = mkCreep("BuilderRange", 100);
        const staticPick = builder.pickEnergyPile(rangeCreep, [staticNear, staticFar], true).pile;
        assert(staticPick === staticNear && rangeCreep.pos.rangeCalls === 1 && rangeCreep.pos.pathCalls === 0,
            "ARK-289 B2: static stores use one range pick without a path search");

        tick++;
        global.Game = Object.assign({}, saved.game, { time: tick });
        const fallbackCreep = mkCreep("BuilderFallback", 100);
        builder.markPathFallback(fallbackCreep);
        const fallbackPick = builder.pickEnergyPile(fallbackCreep, [staticNear, staticFar], true).pile;
        assert(fallbackPick === staticNear && fallbackCreep.pos.pathCalls === 1 && fallbackCreep.pos.rangeCalls === 0,
            "ARK-289 B2: a range-picked store can switch to path search for that creep");

        const drop = pile("builder-drop", 70);
        const mixedCreep = mkCreep("BuilderMixed", 100);
        const mixedPick = builder.pickEnergyPile(mixedCreep, [staticNear, drop], true).pile;
        assert(mixedPick === drop && mixedCreep.pos.pathCalls === 1 && mixedCreep.pos.rangeCalls === 0,
            "ARK-289 B2: a usable perishable pile keeps priority over static stores");
    } finally {
        reservations.available = saved.available;
        global.Game = saved.game;
        global.Memory = saved.memory;
    }
};
