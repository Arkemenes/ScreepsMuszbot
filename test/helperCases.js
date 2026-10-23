// ROADMAP 0191: big helpers from a strong mother for a small room of mine, and
// creep CPU metered by the room a creep works for.
module.exports = function (project, assert) {
    const path = require("path");
    const helping = require(path.join(project, "src/rooms/helping"));
    const helperRole = require(path.join(project, "src/roles/helper"));
    const builder = require(path.join(project, "src/roles/builder"));
    const routing = require(path.join(project, "src/utils/routing"));
    const needs = require(path.join(project, "src/rooms/needs"));
    const spawning = require(path.join(project, "src/rooms/spawning"));
    const cpuTier = require(path.join(project, "src/utils/cpuTier"));
    const remotes = require(path.join(project, "src/rooms/remotes"));
    const saved = { game: global.Game, memory: global.Memory };
    const savedRun = builder.run;
    const savedTravel = routing.travelToRoom;
    try {
        const hops = { "HlpNear>HlpSmall": 2, "HlpFar>HlpSmall": 3, "HlpWeak>HlpSmall": 1 };
        const findRoute = (from, to) => {
            if (from === to) return [];
            const n = hops[from + ">" + to] || hops[to + ">" + from] || 9;
            return Array.from({ length: n }, () => ({ exit: 1, room: to }));
        };
        const spawnAt = (roomName) => ({ id: "spawn" + roomName, pos: new RoomPosition(25, 25, roomName), spawning: null });
        const mkRoom = (name, level, capacity, storageEnergy) => {
            const spawn = spawnAt(name);
            return {
                name, controller: { my: true, level }, energyCapacityAvailable: capacity, energyAvailable: capacity,
                storage: storageEnergy === undefined ? undefined
                    : { id: "st" + name, pos: new RoomPosition(20, 20, name), store: { [RESOURCE_ENERGY]: storageEnergy } },
                find: (type) => (type === FIND_MY_SPAWNS ? [spawn] : []),
                spawn,
            };
        };
        const rooms = {
            HlpNear: mkRoom("HlpNear", 8, 12900, 100000),
            HlpFar: mkRoom("HlpFar", 7, 5600, 100000),
            HlpWeak: mkRoom("HlpWeak", 7, 5600, 1000),
            HlpSmall: mkRoom("HlpSmall", 2, 500, undefined),
        };
        let creeps = {};
        let now = 400000;
        const tick = (bucket) => {
            now++;
            global.Game = Object.assign({}, saved.game, {
                time: now, rooms, creeps,
                cpu: Object.assign({}, saved.game.cpu, { bucket: bucket || 10000 }),
                map: Object.assign({}, saved.game.map, { findRoute }),
            });
            cpuTier.reset();
        };
        global.Memory = { settings: {}, rooms: {}, creeps: {} };
        remotes.resetRoomDistances();
        tick();

        // --- who helps whom
        assert(helping.motherFor("HlpSmall") === "HlpNear" && helping.isTarget(rooms.HlpSmall) &&
            !helping.canHelp(rooms.HlpWeak),
            "0191: a small room gets the nearest strong mother (a weak storage never helps)");
        tick(500);
        const critical = helping.motherFor("HlpSmall");
        tick();
        Memory.rooms.HlpSmall = { enemies: 1 };
        const attacked = helping.motherFor("HlpSmall");
        delete Memory.rooms.HlpSmall;
        tick();
        assert(critical === null && attacked === null && helping.motherFor("HlpSmall") === "HlpNear",
            "0191: no helper while the bucket is critical or the small room has hostiles");

        // --- spawning one, and its replacement ahead of time
        const data = helperRole.spawnData(rooms.HlpNear);
        assert(helperRole.wanted(rooms.HlpNear) === 1 && helperRole.wanted(rooms.HlpFar) === 0 && data &&
            data.memory.role === "helper" && data.memory.home === "HlpSmall" && data.memory.mother === "HlpNear" &&
            data.body.length === 48 && data.body.filter((p) => p === WORK).length === 16,
            "0191: the mother spawns one 48-part helper for the small room");
        const mkHelper = (name, roomName, ttl, extra) => {
            const actions = [];
            const c = Object.assign(Object.create(Creep.prototype), {
                name, ticksToLive: ttl, spawning: false,
                room: rooms[roomName] || { name: roomName, find: () => [] },
                pos: new RoomPosition(25, 26, roomName),
                body: data.body.map((type) => ({ type, hits: 100 })),
                memory: { role: "helper", home: "HlpSmall", mother: "HlpNear" },
                store: { getFreeCapacity: () => 800, getUsedCapacity: () => 0, [RESOURCE_ENERGY]: 0 },
                withdraw: (t) => { actions.push("withdraw:" + t.id); return OK; },
                moveTo: (t) => { actions.push("moveTo"); return OK; },
            }, extra || {});
            creeps[name] = c;
            return { c, actions };
        };
        mkHelper("hlpOld", "HlpSmall", 1400);
        tick();
        const fresh = helperRole.wanted(rooms.HlpNear);
        creeps.hlpOld.ticksToLive = 300; // dies before travel (200) + spawn (144) of a new one
        tick();
        const dying = helperRole.wanted(rooms.HlpNear);
        assert(fresh === 0 && dying === 1,
            "0191: the replacement is spawned before the current helper dies (" + fresh + ", " + dying + ")");

        // --- the small room's own worker slots
        const wanted = { upgrader: 3, builder: 1 };
        needs.coverWithHelpers(rooms.HlpSmall, wanted); // 16 WORK vs 2 WORK per local worker
        creeps = {};
        tick();
        const partial = { upgrader: 3, builder: 1 };
        mkHelper("hlpSmallOne", "HlpSmall", 1400, { body: [{ type: WORK }, { type: WORK }, { type: WORK }, { type: WORK }] });
        tick();
        needs.coverWithHelpers(rooms.HlpSmall, partial); // 4 WORK -> 2 local upgraders
        assert(wanted.upgrader === 0 && wanted.builder === 0 && partial.upgrader === 1 && partial.builder === 1,
            "0191: helper WORK covers the small room's upgrader slots first, then the builder (" +
            JSON.stringify([wanted, partial]) + ")");

        // --- the helper itself: load at the mother, travel, then work as a builder
        creeps = {};
        let built = 0, travelled = null;
        builder.run = () => { built++; };
        routing.travelToRoom = (c, roomName) => { travelled = roomName; return OK; };
        const atMother = mkHelper("hlpRun", "HlpNear", 1400);
        tick();
        helperRole.run(atMother.c);
        helperRole.run(atMother.c);
        const loaded = atMother.actions.join() + "|" + travelled;
        const onTheWay = mkHelper("hlpRun2", "HlpTransit", 1300);
        travelled = null;
        helperRole.run(onTheWay.c);
        const working = mkHelper("hlpRun3", "HlpSmall", 1200);
        helperRole.run(working.c);
        assert(loaded === "withdraw:stHlpNear|HlpSmall" && travelled === "HlpSmall" && built === 1,
            "0191: a helper loads at the mother, travels, then works as a builder (" + loaded + ", built " + built + ")");
        builder.run = savedRun;
        routing.travelToRoom = savedTravel;

        // --- renew only next to its own room's spawn, only with helpers.renew
        creeps = {};
        const renewed = [];
        rooms.HlpSmall.spawn.renewCreep = (c) => { renewed.push(c.name); return OK; };
        const old = mkHelper("hlpRenew", "HlpSmall", 600); // pos 25,26 is next to the spawn at 25,25
        tick();
        const offResult = spawning.renewIdleSpawns(rooms.HlpSmall, [rooms.HlpSmall.spawn], 1).length;
        Memory.settings.helpers = { renew: true };
        tick();
        const onResult = spawning.renewIdleSpawns(rooms.HlpSmall, [rooms.HlpSmall.spawn], 1).length;
        old.c.pos = new RoomPosition(10, 10, "HlpSmall");
        tick();
        const farResult = spawning.renewIdleSpawns(rooms.HlpSmall, [rooms.HlpSmall.spawn], 1).length;
        assert(offResult === 1 && onResult === 0 && farResult === 1 && renewed.join() === "hlpRenew",
            "0191: a helper next to its room's spawn is renewed only with helpers.renew (" + renewed.join() + ")");
    } finally {
        builder.run = savedRun;
        routing.travelToRoom = savedTravel;
        global.Game = saved.game;
        global.Memory = saved.memory;
        cpuTier.reset();
        remotes.resetRoomDistances();
    }
};
