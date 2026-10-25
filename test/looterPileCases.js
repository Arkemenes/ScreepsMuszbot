"use strict";

// ARK-289 B2: looters choose adjacent same-tier piles and memoize dry path searches.
module.exports = function (project, assert) {
    const path = require("path");
    const looter = require(path.join(project, "src/roles/looter"));
    const looting = require(path.join(project, "src/rooms/looting"));
    const lootRelay = require(path.join(project, "src/rooms/lootRelay"));
    const remotes = require(path.join(project, "src/rooms/remotes"));
    const saved = { game: global.Game, memory: global.Memory, piles: looting.lootablePiles,
        distance: remotes.roomDistance };
    try {
        let tick = Math.max(saved.game.time || 0, 160000);
        const drop = (id, roomName, x, y) => ({ id, resourceType: RESOURCE_ENERGY, amount: 100,
            pos: new RoomPosition(x, y, roomName) });
        const room = { name: "LooterPileRoom" };
        const creep = (name, pos) => ({ name, room, pos,
            store: { getUsedCapacity: () => 0 }, ticksToLive: 200,
            memory: { targetRoom: "Remote", home: "Home" } });
        global.Memory = Object.assign({}, saved.memory, { settings: {}, lootTargets: {} });
        global.Game = Object.assign({}, saved.game, { time: tick, creeps: {} });

        const farDrop = drop("looter-far-drop", room.name, 10, 10);
        const adjacentDrop = drop("looter-adjacent-drop", room.name, 6, 5);
        looting.lootablePiles = () => [farDrop, adjacentDrop];
        let pathCalls = 0;
        const nearCreep = creep("LooterAdjacent", new RoomPosition(5, 5, room.name));
        nearCreep.pos.findClosestByPath = () => { pathCalls++; return farDrop; };
        assert(looter.pickPile(nearCreep) === adjacentDrop && pathCalls === 0,
            "ARK-289 B2: looter takes an adjacent pile in the best decay tier without pathfinding");

        const staticPile = { id: "looter-static", structureType: STRUCTURE_CONTAINER, store: { energy: 100 },
            pos: new RoomPosition(6, 5, room.name) };
        looting.lootablePiles = () => [staticPile, farDrop];
        const priorityCreep = creep("LooterPriority", new RoomPosition(5, 5, room.name));
        priorityCreep.pos.findClosestByPath = (list) => { pathCalls++; return list[0] || null; };
        pathCalls = 0;
        assert(looter.pickPile(priorityCreep) === farDrop && pathCalls === 1,
            "ARK-289 B2: a better decay tier stays ahead of an adjacent less-perishable pile");

        const unreachable = drop("looter-unreachable", room.name, 20, 20);
        looting.lootablePiles = () => [unreachable];
        const blockedCreep = creep("LooterBlocked", new RoomPosition(5, 5, room.name));
        blockedCreep.pos.findClosestByPath = () => { pathCalls++; return null; };
        pathCalls = 0;
        tick++;
        global.Game = Object.assign({}, saved.game, { time: tick, creeps: { [blockedCreep.name]: blockedCreep } });
        looter.pickPile(blockedCreep);
        looter.pickPile(blockedCreep);
        assert(pathCalls === 1 && looter.hasPendingUnreachable(blockedCreep),
            "ARK-289 B2: unreachable pile is memoized and kept pending without repeating its path search");
        tick += 50;
        global.Game = Object.assign({}, saved.game, { time: tick, creeps: { [blockedCreep.name]: blockedCreep } });
        looter.pickPile(blockedCreep);
        assert(pathCalls === 2,
            "ARK-289 B2: unreachable pile is retried after its 50-tick memo expires");

        let loaded = 0;
        const mission = { id: "relay-members-case" };
        tick++;
        global.Game = Object.assign({}, saved.game, { time: tick });
        const loadMembers = () => { loaded++; return [{ name: "RelayA" }, { name: "RelayB" }]; };
        const first = lootRelay.members(mission, loadMembers);
        const sameTick = lootRelay.members(mission, loadMembers);
        assert(first === sameTick && loaded === 1 && sameTick.names === "RelayA,RelayB",
            "ARK-289 B2: relay member list and sorted names are reused within the tick");

        remotes.roomDistance = () => 1;
        const lifeCreep = creep("LooterHeadroom", new RoomPosition(5, 5, room.name));
        lifeCreep.memory.targetRoom = "Remote";
        global.Game.creeps[lifeCreep.name] = lifeCreep;
        tick++;
        global.Game = Object.assign({}, saved.game, { time: tick, creeps: { [lifeCreep.name]: lifeCreep } });
        lifeCreep.ticksToLive = 153;
        const initialLife = looter.headroom(lifeCreep);
        tick++;
        global.Game = Object.assign({}, saved.game, { time: tick, creeps: { [lifeCreep.name]: lifeCreep } });
        lifeCreep.ticksToLive = 152;
        const memoLife = looter.headroom(lifeCreep);
        tick += 4;
        global.Game = Object.assign({}, saved.game, { time: tick, creeps: { [lifeCreep.name]: lifeCreep } });
        lifeCreep.ticksToLive = 148;
        const refreshedLife = looter.headroom(lifeCreep);
        assert(!initialLife.tripTooLong && !memoLife.tripTooLong && refreshedLife.tripTooLong,
            "ARK-289 B2: route-life decisions are reused for four ticks, then refreshed on tick five");
    } finally {
        looting.lootablePiles = saved.piles;
        remotes.roomDistance = saved.distance;
        global.Game = saved.game;
        global.Memory = saved.memory;
    }
};
