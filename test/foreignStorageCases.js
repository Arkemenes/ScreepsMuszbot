module.exports = function foreignStorageCases(PROJECT, assert) {
    const haul = require(require("path").join(PROJECT, "src/roles/hauler"));
    const reservations = require(require("path").join(PROJECT, "src/utils/reservations"));
    const roomCache = require(require("path").join(PROJECT, "src/utils/roomCache"));
    const saved = { time: Game.time, creeps: Game.creeps, rooms: Game.rooms, get: Game.getObjectById };
    const name = "ForeignStorageTest";
    const objects = {};
    const pos = (x, y) => new RoomPosition(x, y, name);
    const makeStore = (energy, capacity) => ({
        energy,
        getFreeCapacity: () => capacity - energy,
        getUsedCapacity: () => energy,
        getCapacity: () => capacity,
    });
    const spawn = {
        id: "foreign-test-spawn", structureType: STRUCTURE_SPAWN, my: true,
        pos: pos(20, 20), store: makeStore(0, 300),
    };
    const storage = {
        id: "foreign-test-storage", structureType: STRUCTURE_STORAGE, my: false,
        owner: { username: "OldOwner" }, pos: pos(22, 20), store: makeStore(1000000, 2000000),
    };
    let ramparts = [];
    const room = {
        name, storage, terminal: null, controller: { my: true, level: 1 },
        energyAvailable: 0, energyCapacityAvailable: 300,
        find(type) {
            if (type === FIND_STRUCTURES) return [spawn, storage].concat(ramparts);
            if (type === FIND_MY_STRUCTURES) return [spawn];
            if (type === FIND_DROPPED_RESOURCES || type === FIND_SOURCES || type === FIND_MINERALS) return [];
            return [];
        },
    };
    const creep = {
        name: "foreign-test-hauler", room, memory: { role: "hauler" },
        pos: pos(10, 10), store: makeStore(0, 1000),
    };
    objects[spawn.id] = spawn;
    objects[storage.id] = storage;

    try {
        Game.time += 1000;
        Game.creeps = { [creep.name]: creep };
        Game.rooms = { [name]: room };
        Game.getObjectById = id => objects[id] || null;
        const noStorageEconomy = require(require("path").join(PROJECT, "src/rooms/noStorageEconomy"));
        const resourceTiers = require(require("path").join(PROJECT, "src/utils/resourceTiers"));
        const resourcePolicy = require(require("path").join(PROJECT, "src/utils/resourcePolicy"));
        const roomStorage = require(require("path").join(PROJECT, "src/utils/roomStorage"));
        assert(!noStorageEconomy.applies(room),
            "0203: a room.storage is official even when its owner is foreign");
        assert(resourceTiers.reserveFloor(room) === 20000 && resourcePolicy.stock(room, RESOURCE_ENERGY) === 1000000 &&
            resourcePolicy.destination(room, "Z") === storage && roomStorage(room) === storage,
            "0203: foreign room.storage participates in reserves, stock, and destinations");
        let picked = haul.pickLoad(creep);
        assert(picked && picked.id === storage.id && picked.act === "withdraw",
            "0203: hauler withdraws energy from an accessible foreign storage for a hungry room consumer");
        assert(room.storage === storage && room.storage.my === false,
            "0203: supply withdrawal treats the foreign room.storage as official");

        Game.time += 1000;
        ramparts = [{ id: "foreign-test-rampart", structureType: STRUCTURE_RAMPART, my: false, owner: { username: "OldOwner" }, pos: storage.pos }];
        picked = haul.pickLoad(creep);
        assert(!picked || picked.id !== storage.id,
            "0203: hauler skips foreign storage protected by a hostile rampart");

        Game.time += 1000;
        ramparts = [{ id: "foreign-test-public-rampart", structureType: STRUCTURE_RAMPART, my: false,
            owner: { username: "OldOwner" }, isPublic: () => true, pos: storage.pos }];
        picked = haul.pickLoad(creep);
        assert(picked && picked.id === storage.id,
            "0203: room.storage remains usable through a public foreign rampart");

        Game.time += 1000;
        ramparts = [];
        const oldAvailableDeliver = reservations.availableDeliver;
        reservations.availableDeliver = () => 0;
        try {
            picked = haul.pickLoad(creep);
            assert(!picked || picked.id !== storage.id,
                "0203: foreign storage load respects remaining consumer demand");
        } finally {
            reservations.availableDeliver = oldAvailableDeliver;
        }

        Game.time++;
        room.storage = {
            id: "foreign-test-own-storage", structureType: STRUCTURE_STORAGE, my: true,
            pos: pos(19, 20), store: makeStore(1000, 1000000),
        };
        objects[room.storage.id] = room.storage;
        picked = haul.pickLoad(creep);
        assert(roomStorage(room) === room.storage && resourcePolicy.destination(room, "Z") === room.storage,
            "0203: room.storage remains the canonical official store");
    } finally {
        roomCache.reset && roomCache.reset();
        Game.time = saved.time;
        Game.creeps = saved.creeps;
        Game.rooms = saved.rooms;
        Game.getObjectById = saved.get;
    }
};
