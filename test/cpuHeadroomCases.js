"use strict";

module.exports = function (project, assert) {
    const path = require("path");
    const mod = (rel) => require(path.join(project, rel));
    const config = mod("src/utils/config");
    const energy = mod("src/utils/energy");
    const roomCache = mod("src/utils/roomCache");
    const combat = mod("src/utils/combat");
    const reservations = mod("src/utils/reservations");
    const hauler = mod("src/roles/hauler");
    const saved = {
        game: global.Game,
        memory: global.Memory,
        myStructures: roomCache.myStructures,
        excludeDangerZone: combat.excludeDangerZone,
        available: reservations.available,
    };

    try {
        global.Memory = { settings: {}, rooms: {} };
        assert(config.get("planner.visualizeEveryByBand.normal", null) === 3,
            "0205: normal planner preview defaults to once every three ticks");
        global.Memory.settings.planner = { visualizeEveryByBand: { normal: 1 } };
        assert(config.get("planner.visualizeEveryByBand.normal", null) === 1,
            "0205: explicit normal preview interval override is honored");
        global.Memory.settings.planner.visualizeEveryByBand.normal = 0;
        assert(config.get("planner.visualizeEveryByBand.normal", null) === 0,
            "0205: zero disables normal planner previews");

        // Link lists are classified once for all link callers in one room/tick.
        {
            let tick = (saved.game.time || 100000) + 100;
            let structureTypeReads = 0;
            let collectorReads = 0;
            const roomName = "CpuHeadroomLinks";
            const position = (x, y) => ({ x, y, getRangeTo(target) {
                const other = target.pos || target;
                return Math.max(Math.abs(x - other.x), Math.abs(y - other.y));
            } });
            const collector = { id: "collector", pos: position(10, 10), isCollector() { collectorReads++; return true; } };
            const controllerLink = { id: "controllerLink", pos: position(20, 20), isCollector() { collectorReads++; return false; } };
            const remoteLink = { id: "remoteLink", pos: position(40, 40), isCollector() { collectorReads++; return false; } };
            const structures = [collector, controllerLink, remoteLink];
            for (let i = structures.length; i < 300; i++) {
                structures.push({ id: "other" + i, isCollector() { throw new Error("non-link classified as collector"); } });
            }
            structures.forEach((structure, index) => Object.defineProperty(structure, "structureType", {
                configurable: true,
                get() { structureTypeReads++; return index < 3 ? STRUCTURE_LINK : STRUCTURE_EXTENSION; },
            }));
            const room = { name: roomName, controller: { pos: position(20, 22) } };
            const queryPos = { findClosestByRange(links) {
                return links.slice().sort((a, b) => this.getRangeTo(a) - this.getRangeTo(b))[0] || null;
            }, getRangeTo(target) { return position(19, 20).getRangeTo(target); } };
            roomCache.myStructures = () => structures;
            combat.excludeDangerZone = (links) => links;
            global.Game = Object.assign({}, saved.game, { time: tick });
            global.Memory = { settings: {}, rooms: { [roomName]: {} } };

            assert(energy.hasLinkNetwork(room) === true, "0205: collector and receiving links form a network");
            assert(energy.receivingLink(room, queryPos).id === "controllerLink",
                "0205: nearest receiving link is unchanged");
            assert(energy.receivingLink(room, queryPos, { awayFromController: true }).id === "remoteLink",
                "0205: awayFromController prefers a receiver outside controller range two");
            energy.hasLinkNetwork(room);
            energy.receivingLink(room, queryPos);
            assert(structureTypeReads === 300 && collectorReads === 3,
                "0205: repeated link queries classify each of 300 structures and each link once per tick (" +
                    structureTypeReads + " type reads, " + collectorReads + " collector checks)");

            tick++;
            global.Game.time = tick;
            energy.receivingLink(room, queryPos);
            assert(structureTypeReads === 600 && collectorReads === 6,
                "0205: link classification is rebuilt on the next tick");

            combat.excludeDangerZone = (links) => links.filter((link) => link.id !== "controllerLink");
            assert(energy.receivingLink(room, queryPos).id === "remoteLink",
                "0205: danger-zone filtering remains per query after cached classification");
        }

        // The only eligible adjacent source container bypasses pathfinding;
        // multiple candidates and a single distant candidate keep the path query.
        {
            roomCache.myStructures = saved.myStructures;
            let tick = (global.Game.time || saved.game.time || 100000) + 1;
            const roomName = "CpuHeadroomHauler";
            const position = (x, y) => ({ x, y, roomName });
            const sources = [{ pos: position(10, 10) }, { pos: position(20, 20) }];
            const container = (id, x, y, amount) => ({ id, my: true, structureType: STRUCTURE_CONTAINER,
                pos: position(x, y), store: { [RESOURCE_ENERGY]: amount } });
            const adjacent = container("adjacent", 11, 10, 1500);
            const far = container("far", 20, 20, 1600);
            const makeRoom = (containers) => ({ name: roomName, controller: undefined, terminal: undefined,
                energyAvailable: 300, energyCapacityAvailable: 300,
                find(type) {
                    if (type === FIND_STRUCTURES || type === FIND_MY_STRUCTURES) return containers;
                    if (type === FIND_SOURCES) return sources;
                    if (type === FIND_DROPPED_RESOURCES || type === FIND_TOMBSTONES || type === FIND_RUINS) return [];
                    return [];
                } });
            const run = (containers, creepPos) => {
                global.Game = Object.assign({}, saved.game, { time: tick++, creeps: {}, cpu: Object.assign({}, saved.game.cpu, { getUsed: () => 0 }) });
                global.Memory = { settings: { hauler: { minContainerLoad: 1000, containerBackedUpThreshold: 2000 } }, rooms: { [roomName]: {} } };
                const room = makeRoom(containers);
                let pathCalls = 0;
                const creep = { room, name: "CpuHeadroomHauler1", memory: {}, pos: Object.assign(creepPos, {
                    inRangeTo(target, range) { return this.getRangeTo(target) <= range; },
                    getRangeTo(target) { return Math.max(Math.abs(this.x - target.pos.x), Math.abs(this.y - target.pos.y)); },
                    findClosestByPath(candidates) { pathCalls++; return candidates[0] || null; },
                    findClosestByRange(candidates) { return candidates[0] || null; },
                }), store: { getFreeCapacity: () => 100, getUsedCapacity: () => 0 } };
                const result = hauler.pickLoadNow(creep);
                return { result, pathCalls };
            };
            reservations.available = (creep, target) => target.id === "reserved" ? 0 : 100;

            const belowThreshold = container("belowThreshold", 9, 10, 1000);
            const reserved = container("reserved", 12, 10, 1500);
            const direct = run([adjacent, belowThreshold, reserved], position(10, 11));
            assert(direct.result && direct.result.id === "adjacent" && direct.pathCalls === 0,
                "0205: the sole eligible adjacent source container is selected without pathfinding");

            const multiple = run([adjacent, far], position(10, 11));
            assert(multiple.result && multiple.pathCalls === 1,
                "0205: multiple eligible source containers keep the path query");

            const distant = run([far], position(10, 11));
            assert(distant.result && distant.pathCalls === 1,
                "0205: a sole eligible but distant container keeps the path query");
        }
    } finally {
        roomCache.myStructures = saved.myStructures;
        combat.excludeDangerZone = saved.excludeDangerZone;
        reservations.available = saved.available;
        global.Game = saved.game;
        global.Memory = saved.memory;
    }
};
