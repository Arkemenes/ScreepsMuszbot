"use strict";

// ARK-289 B2: an empty upgrader rechecks after five ticks and resets when it changes rooms.
module.exports = function (project, assert) {
    const path = require("path");
    const rolePath = require.resolve(path.join(project, "src/roles/upgrader"));
    const oldRoleModule = require.cache[rolePath];
    const combat = require(path.join(project, "src/utils/combat"));
    const energy = require(path.join(project, "src/utils/energy"));
    const roomCache = require(path.join(project, "src/utils/roomCache"));
    const reservations = require(path.join(project, "src/utils/reservations"));
    const census = require(path.join(project, "src/utils/census"));
    const resourceTiers = require(path.join(project, "src/utils/resourceTiers"));
    const cpuTier = require(path.join(project, "src/utils/cpuTier"));
    const saved = { game: global.Game, memory: global.Memory, takeCover: combat.takeCover,
        findNearbyFullSource: energy.findNearbyFullSource, receivingLink: energy.receivingLink,
        myStructures: roomCache.myStructures, structuresByType: roomCache.structuresByType,
        economyStable: reservations.economyStable, available: reservations.available, release: reservations.release,
        creepsByRole: census.creepsByRole, controllerCritical: resourceTiers.controllerCritical };
    try {
        let tick = Math.max(saved.game.time || 0, 150000);
        global.Memory = Object.assign({}, saved.memory, { settings: {} });
        const room = { name: "DryRoom", controller: { level: 6 } };
        let pathSearches = 0, moves = 0;
        const waitLink = { id: "DryWaitLink", pos: new RoomPosition(10, 10, room.name) };
        const creep = { name: "DryUpgrader", room, memory: {},
            store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 100 },
            pos: { findClosestByRange: () => null, findClosestByPath: () => { pathSearches++; return null; },
                inRangeTo: () => false },
            getState: () => null, invokeState: () => false, clearState: () => {}, moveTo: () => { moves++; } };
        const at = () => {
            global.Game = Object.assign({}, saved.game, { time: tick, creeps: { DryUpgrader: creep },
                rooms: { DryRoom: room }, cpu: Object.assign({}, saved.game.cpu, { bucket: 10000 }) });
        };
        global.Memory = Object.assign({}, saved.memory, { settings: {}, rooms: {} });
        at();
        combat.takeCover = () => false;
        energy.findNearbyFullSource = () => null;
        energy.receivingLink = () => waitLink;
        roomCache.myStructures = () => [];
        roomCache.structuresByType = () => [];
        reservations.economyStable = () => true;
        reservations.available = () => 0;
        reservations.release = () => {};
        census.creepsByRole = () => [creep];
        resourceTiers.controllerCritical = () => false;
        delete require.cache[rolePath];
        const upgrader = require(rolePath);
        upgrader.wanted = () => 1;

        assert(upgrader.idleSkip(creep) === false,
            "ARK-289 B2: an upgrader without a previous dry search searches immediately");
        upgrader.run(creep);
        const firstSearches = pathSearches;
        for (let i = 1; i <= 4; i++) { tick++; at(); upgrader.run(creep); }
        assert(firstSearches === 2 && pathSearches === firstSearches && moves === 5,
            "ARK-289 B2: a dry upgrader skips repeated pile/store searches but still waits by its receiving link");
        tick++; at(); upgrader.run(creep);
        assert(pathSearches === firstSearches * 2 && moves === 6,
            "ARK-289 B2: the upgrader rechecks its dropped and static sources on tick five");
        assert(upgrader.idleSkip({ name: creep.name, room: { name: "OtherDryRoom" } }) === false,
            "ARK-289 B2: changing rooms triggers an immediate dry-search recheck");
    } finally {
        combat.takeCover = saved.takeCover;
        energy.findNearbyFullSource = saved.findNearbyFullSource;
        energy.receivingLink = saved.receivingLink;
        roomCache.myStructures = saved.myStructures;
        roomCache.structuresByType = saved.structuresByType;
        reservations.economyStable = saved.economyStable;
        reservations.available = saved.available;
        reservations.release = saved.release;
        census.creepsByRole = saved.creepsByRole;
        resourceTiers.controllerCritical = saved.controllerCritical;
        if (oldRoleModule) require.cache[rolePath] = oldRoleModule;
        else delete require.cache[rolePath];
        cpuTier.reset();
        global.Game = saved.game;
        global.Memory = saved.memory;
    }
};
