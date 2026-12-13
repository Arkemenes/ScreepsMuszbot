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
        creeps = {};
        const transitHelper = mkHelper("hlpTransitCover", "HlpNear", 1400, {
            body: Array.from({ length: 16 }, () => ({ type: WORK })),
        });
        tick();
        const transitCoverage = { upgrader: 3, builder: 1 };
        needs.coverWithHelpers(rooms.HlpSmall, transitCoverage);
        assert(transitCoverage.upgrader === 3 && transitCoverage.builder === 1,
            "0191: a helper in transit does not cover local worker slots");
        delete creeps[transitHelper.c.name];

        mkHelper("hlpSmallFull", "HlpSmall", 1400, {
            body: Array.from({ length: 16 }, () => ({ type: WORK })),
        });
        tick();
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

        creeps = {};
        const helperBody = Array.from({ length: 16 }, () => ({ type: WORK }));
        mkHelper("hlpLargerUpgrader", "HlpFar", 1400, { body: helperBody,
            memory: { role: "helper", home: "HlpFar", mother: "HlpNear" } });
        tick();
        const largerUpgraderSlots = { upgrader: 1, builder: 1 };
        needs.coverWithHelpers(rooms.HlpFar, largerUpgraderSlots);
        assert(largerUpgraderSlots.upgrader === 1 && largerUpgraderSlots.builder === 0,
            "ARK-289 C: 16 helper WORK covers a builder, but not a 24-WORK upgrader below RCL8 (" +
            JSON.stringify(largerUpgraderSlots) + ")");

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

        // --- no miner in the room: mine when there is nothing to pick up, feed the spawn, then build
        creeps = {};
        const roomCache = require(path.join(project, "src/utils/roomCache"));
        const source = { id: "srcHlp", energy: 3000, pos: new RoomPosition(20, 20, "HlpSmall") };
        const spawnSink = { id: "sinkHlp", pos: new RoomPosition(25, 25, "HlpSmall"),
            store: { getFreeCapacity: () => 100 } };
        tick(); // rebuilds Game: stub after it
        const savedCache = { sources: roomCache.sources, mySpawns: roomCache.mySpawns, get: Game.getObjectById };
        roomCache.sources = () => [source];
        roomCache.mySpawns = () => [spawnSink];
        Game.getObjectById = (id) => (id === source.id ? source : null);
        let load = 0, mined = 0, fed = 0, idleBuilt = 0;
        builder.run = () => { idleBuilt++; };
        const dry = mkHelper("hlpDry", "HlpSmall", 1200, {
            harvest: () => { mined++; return OK; },
            transfer: () => { fed++; return OK; },
            clearState: () => {},
            store: { getFreeCapacity: () => 800 - load, getUsedCapacity: () => load,
                get [RESOURCE_ENERGY]() { return load; } },
        });
        dry.c.pos.findClosestByRange = (list) => list[0] || null;
        helperRole.run(dry.c);
        load = 400;
        helperRole.run(dry.c); // keeps mining until full
        load = 800;
        helperRole.run(dry.c);
        spawnSink.store.getFreeCapacity = () => 0;
        helperRole.run(dry.c);
        assert(mined === 2 && fed === 1 && idleBuilt === 1 && !dry.c.memory.mining,
            "0191: without a miner a helper mines, feeds the spawn, then builds (" +
            [mined, fed, idleBuilt].join() + ")");
        roomCache.sources = savedCache.sources;
        roomCache.mySpawns = savedCache.mySpawns;
        Game.getObjectById = savedCache.get;
        builder.run = savedRun;

        // --- controller about to downgrade: a loaded worker upgrades before anything else
        const rescue = require(path.join(project, "src/utils/downgradeRescue"));
        let upgrades = 0;
        const saver = mkHelper("hlpSave", "HlpSmall", 1200, {
            upgradeController: () => { upgrades++; return OK; },
            store: { getFreeCapacity: () => 0, getUsedCapacity: () => 50, [RESOURCE_ENERGY]: 50 },
        });
        const ctrl = rooms.HlpSmall.controller;
        ctrl.ticksToDowngrade = 9000;
        const calm = rescue.rescueController(saver.c);
        ctrl.ticksToDowngrade = 300;
        const rescued = rescue.rescueController(saver.c);
        delete ctrl.ticksToDowngrade;
        delete creeps.hlpSave;
        assert(calm === false && rescued === true && upgrades === 1,
            "0191: a loaded worker upgrades a controller about to downgrade (" + [calm, rescued, upgrades].join() + ")");

        // --- renew at the spawn: "far" (default) only renew-mode helpers, false none
        creeps = {};
        const renewed = [];
        const spawnPos = new RoomPosition(25, 26, "HlpSmall"); // next to the spawn at 25,25
        rooms.HlpSmall.spawn.renewCreep = (c) => { renewed.push(c.name); return OK; };
        const low = mkHelper("hlpRenew", "HlpSmall", 250);
        const renewOnce = () => { tick(); return spawning.renewIdleSpawns(rooms.HlpSmall, [rooms.HlpSmall.spawn], 1).length; };
        const nearMode = renewOnce();
        low.c.memory.renew = true;
        const noHauler = renewOnce();
        mkHelper("hlpHauler", "HlpSmall", 1400, { memory: { role: "hauler", home: "HlpSmall" } });
        const minerRole = require(path.join(project, "src/roles")).miner;
        const savedMinerSpawn = minerRole.spawn;
        minerRole.spawn = () => true;
        const minerDue = renewOnce();
        minerRole.spawn = () => false;
        assert(noHauler === 1 && minerDue === 1 && !renewed.length,
            "0191: no helper renew while the room's own miner or hauler waits on the spawn");
        const renewMode = renewOnce();
        low.c.pos = new RoomPosition(10, 10, "HlpSmall");
        const apart = renewOnce();
        low.c.pos = spawnPos;
        Memory.settings.helpers = { renew: false };
        const off = renewOnce();
        Memory.settings.helpers = {};
        minerRole.spawn = savedMinerSpawn;
        assert(nearMode === 1 && renewMode === 0 && apart === 1 && off === 1 && renewed.join() === "hlpRenew",
            "0191: only a renew-mode helper next to its room's spawn is renewed (" + renewed.join() + ")");

        // --- the renew trip: walk to the spawn, wait there, back to work when renewed or stuck
        creeps = {};
        let worked = 0;
        builder.run = () => { worked++; };
        mkHelper("hlpMiner", "HlpSmall", 1400, { memory: { role: "miner", home: "HlpSmall" } });
        const trip = mkHelper("hlpTrip", "HlpSmall", 250);
        trip.c.memory.renew = true;
        trip.c.pos = new RoomPosition(10, 10, "HlpSmall");
        tick();
        helperRole.run(trip.c);
        const walked = trip.actions.join() === "moveTo" && worked === 0 && trip.c.memory.renewing === true;
        trip.c.pos = spawnPos;
        trip.actions.length = 0;
        tick();
        helperRole.run(trip.c);
        const waited = trip.actions.length === 0 && worked === 0;
        trip.c.ticksToLive = 1400;
        tick();
        helperRole.run(trip.c);
        const backToWork = worked === 1 && !trip.c.memory.renewing;
        trip.c.ticksToLive = 250;
        tick();
        helperRole.run(trip.c); // a new trip starts
        now += 101; // no life gained since
        tick();
        helperRole.run(trip.c);
        const gaveUp = worked === 2 && !trip.c.memory.renewing && trip.c.memory.renewPauseUntil > Game.time;
        builder.run = savedRun;
        assert(walked && waited && backToWork && gaveUp,
            "0191: a renew-mode helper walks to its spawn, waits, and works again once renewed or stuck (" +
            [walked, waited, backToWork, gaveUp].join() + ")");

        // --- far targets: renew mode reaches them, and a renewing helper is not replaced early
        creeps = {};
        hops["HlpNear>HlpRemote"] = 6;
        hops["HlpFar>HlpRemote"] = 7;
        rooms.HlpRemote = mkRoom("HlpRemote", 2, 500, undefined);
        tick();
        const farMother = helping.motherFor("HlpRemote");
        const farData = helperRole.spawnData(rooms.HlpNear);
        const nearData = helperRole.spawnData(rooms.HlpNear) && helping.renewMode("HlpNear", "HlpSmall");
        mkHelper("hlpRemote", "HlpRemote", 200, { memory: { role: "helper", home: "HlpRemote", mother: "HlpNear", renew: true } });
        tick();
        const coveredAt200 = helperRole.spawnData(rooms.HlpNear).memory.home; // HlpRemote covered -> HlpSmall next
        creeps.hlpRemote.ticksToLive = 100;
        tick();
        const replacedAt100 = helperRole.spawnData(rooms.HlpNear).memory.home;
        Memory.settings.helpers = { renew: false };
        tick();
        const withoutRenew = helping.motherFor("HlpRemote");
        Memory.settings.helpers = {};
        delete rooms.HlpRemote;
        assert(farMother === "HlpNear" && farData.memory.home === "HlpRemote" && farData.memory.renew === true &&
            nearData === false && coveredAt200 === "HlpSmall" && replacedAt100 === "HlpRemote" && withoutRenew === null,
            "0191: a far room is helped in renew mode only, and its renewing helper is replaced only once renew fails (" +
            [farMother, coveredAt200, replacedAt100, withoutRenew].join() + ")");
    } finally {
        builder.run = savedRun;
        routing.travelToRoom = savedTravel;
        global.Game = saved.game;
        global.Memory = saved.memory;
        cpuTier.reset();
        remotes.resetRoomDistances();
    }
};
