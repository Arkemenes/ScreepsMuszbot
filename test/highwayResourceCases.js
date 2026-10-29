"use strict";
// ROADMAP 0212 (specs/features/0212-power-bank-raids, Tasks 0.1-1.4): Highway Resource Intel
// Offline test suite for highway resource detection, free-adjacent-tile calculation,
// purge mechanics, caps, rival presence assessment, observer scheduling and budget sharing.

module.exports = function (project, assert) {
    const path = require("path");
    const highwayIntel = require(path.join(project, "src/utils/highwayIntel"));
    const observerModule = require(path.join(project, "src/structures/observer"));
    const getIntel = require(path.join(project, "src/rooms/intel"));
    const config = require(path.join(project, "src/utils/config"));
    const routing = require(path.join(project, "src/utils/routing"));
    const roomCache = require(path.join(project, "src/utils/roomCache"));
    const observerUtil = require(path.join(project, "src/utils/observer"));

    const saved = {
        game: global.Game,
        memory: global.Memory,
        findDeposits: global.FIND_DEPOSITS,
        resourcePower: global.RESOURCE_POWER,
        resourceSilicon: global.RESOURCE_SILICON,
        resourceMetal: global.RESOURCE_METAL,
        resourceBiomass: global.RESOURCE_BIOMASS,
        resourceMist: global.RESOURCE_MIST,
    };

    global.FIND_DEPOSITS = global.FIND_DEPOSITS || 122;
    global.RESOURCE_POWER = global.RESOURCE_POWER || "power";
    global.RESOURCE_SILICON = global.RESOURCE_SILICON || "silicon";
    global.RESOURCE_METAL = global.RESOURCE_METAL || "metal";
    global.RESOURCE_BIOMASS = global.RESOURCE_BIOMASS || "biomass";
    global.RESOURCE_MIST = global.RESOURCE_MIST || "mist";

    function setupMockWorld() {
        global.Memory = {
            settings: {
                cpu: {
                    tiers: { layoutPreview: 0 },
                    bands: { critical: 0, low: 0, full: 0, exitHeadroom: null },
                },
                highway: {
                    phase: 1,
                    maxDistance: 4,
                    observeInterval: 20,
                    safetyMarginTicks: 100,
                    intel: {
                        enabled: true,
                        ttl: 5000,
                        maxRecords: 30,
                    },
                    powerBanks: {
                        enabled: false,
                        minPower: 3000,
                        healMargin: 1.25,
                        maxActive: 1,
                        budgetEnergyCap: 60000,
                    },
                    deposits: {
                        enabled: false,
                        maxCooldown: 100,
                        minProfitMargin: 1.20,
                        maxActive: 1,
                        budgetEnergyCap: 25000,
                    },
                },
            },
            rooms: {},
            highwayIntel: {},
            observeRequests: {},
            layoutRequests: {},
        };

        const reg = {};
        const nextTime = (global.Game && typeof global.Game.time === "number") ? global.Game.time + 1000 : 1000;
        global.Game = {
            time: nextTime,
            rooms: {},
            structures: {},
            _reg: reg,
            getObjectById: (id) => reg[id] || null,
            map: {
                describeExits: () => ({}),
                getRoomLinearDistance: (a, b) => {
                    const [ax, ay] = observerModule.roomNameToXY(a);
                    const [bx, by] = observerModule.roomNameToXY(b);
                    return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
                },
            },
            cpu: {
                bucket: 10000,
                limit: 20,
                getUsed: () => 0.1,
            },
        };
    }

    try {
        setupMockWorld();

        // --- Test 1: AC1 Detection of Power Bank & Deposits with Free Tile Calculation ---
        {
            setupMockWorld();
            const roomName = "W10N10"; // Highway room (10 % 10 === 0)
            const mockTerrainWalls = [
                { x: 24, y: 24 }, // NW wall
                { x: 25, y: 24 }, // N wall
                { x: 26, y: 24 }, // NE wall
            ];
            const wallSet = new Set(mockTerrainWalls.map((w) => w.x + ":" + w.y));
            const mockTerrain = {
                get(x, y) {
                    return wallSet.has(x + ":" + y) ? (global.TERRAIN_MASK_WALL || 1) : 0;
                },
            };

            const bank = {
                id: "bank_w10n10_1",
                structureType: STRUCTURE_POWER_BANK,
                pos: new RoomPosition(25, 25, roomName),
                hits: 2000000,
                hitsMax: 2000000,
                power: 5000,
                ticksToDecay: 4500,
            };

            const depositSilicon = {
                id: "dep_w10n10_1",
                pos: new RoomPosition(10, 20, roomName),
                depositType: RESOURCE_SILICON,
                cooldown: 10,
                lastCooldown: 5,
                ticksToDecay: 49000,
            };

            let depositFindCalls = 0;
            const mockRoom = new Room(roomName);
            mockRoom.getTerrain = () => mockTerrain;
            mockRoom.find = function (type, opts) {
                if (type === FIND_STRUCTURES) return [bank];
                if (type === FIND_DEPOSITS) {
                    depositFindCalls++;
                    return [depositSilicon];
                }
                if (type === FIND_HOSTILE_CREEPS) return [];
                if (type === FIND_HOSTILE_STRUCTURES) return [bank];
                return [];
            };
            Game.rooms[roomName] = mockRoom;
            Game._reg[bank.id] = bank;
            Game._reg[depositSilicon.id] = depositSilicon;

            // First observation pass
            highwayIntel.observeRoom(mockRoom);
            const recordedBank = highwayIntel.get("bank_w10n10_1");
            const recordedDep = highwayIntel.get("dep_w10n10_1");

            assert(recordedBank !== null, "power bank recorded in highway room");
            assert(recordedBank.kind === "powerBank", "power bank kind is powerBank");
            assert(recordedBank.resource === "power", "power bank resource is power");
            assert(recordedBank.amount === 5000, "power bank amount matches power");
            assert(recordedBank.hits === 2000000, "power bank hits match");
            assert(recordedBank.ticksToDecay === 4500, "power bank ticksToDecay matches");
            assert(recordedBank.pos.x === 25 && recordedBank.pos.y === 25, "power bank pos matches");
            // 8 neighbors - 3 walls = 5 free adjacent tiles
            assert(recordedBank.freeTiles === 5, "free adjacent tiles correctly computed as 5 (8 minus 3 walls)");

            assert(recordedDep !== null, "deposit recorded in highway room");
            assert(recordedDep.kind === "deposit", "deposit kind is deposit");
            assert(recordedDep.resource === RESOURCE_SILICON, "deposit resource is silicon");
            assert(recordedDep.cooldown === 10, "deposit cooldown matches");
            assert(recordedDep.ticksToDecay === 49000, "deposit ticksToDecay matches");

            // Call observeRoom again in same tick: roomCache should prevent duplicate room.find calls
            const findCallsBefore = depositFindCalls;
            highwayIntel.observeRoom(mockRoom);
            assert(depositFindCalls === findCallsBefore, "roomCache memoises FIND_DEPOSITS without creating new room.find per tick");

            assert(
                true,
                "0212 intel: observer records resource sources with kind, resource, decay, pos, and free adjacent tiles without creating new room.find per tick"
            );
        }

        // --- Test 2: AC1 All 4 Deposit Types & Highway-only Filter ---
        {
            setupMockWorld();
            const highwayRoom = new Room("W20N30");
            const depBio = { id: "d_bio", pos: new RoomPosition(10, 10, "W20N30"), depositType: RESOURCE_BIOMASS, cooldown: 5, ticksToDecay: 45000 };
            const depMetal = { id: "d_metal", pos: new RoomPosition(12, 12, "W20N30"), depositType: RESOURCE_METAL, cooldown: 8, ticksToDecay: 46000 };
            const depMist = { id: "d_mist", pos: new RoomPosition(14, 14, "W20N30"), depositType: RESOURCE_MIST, cooldown: 12, ticksToDecay: 47000 };

            highwayRoom.find = function (type) {
                if (type === FIND_DEPOSITS) return [depBio, depMetal, depMist];
                return [];
            };
            Game.rooms["W20N30"] = highwayRoom;
            Game._reg[depBio.id] = depBio;
            Game._reg[depMetal.id] = depMetal;
            Game._reg[depMist.id] = depMist;
            highwayIntel.observeRoom(highwayRoom);

            assert(highwayIntel.get("d_bio") && highwayIntel.get("d_bio").resource === RESOURCE_BIOMASS, "biomass deposit detected");
            assert(highwayIntel.get("d_metal") && highwayIntel.get("d_metal").resource === RESOURCE_METAL, "metal deposit detected");
            assert(highwayIntel.get("d_mist") && highwayIntel.get("d_mist").resource === RESOURCE_MIST, "mist deposit detected");

            // Non-highway room: sources must be ignored
            const nonHighwayRoom = new Room("W21N31"); // neither coord mod 10 is 0
            const strayBank = { id: "stray_bank", structureType: STRUCTURE_POWER_BANK, pos: new RoomPosition(25, 25, "W21N31"), hits: 2000000, power: 3000, ticksToDecay: 3000 };
            nonHighwayRoom.find = function (type) {
                if (type === FIND_STRUCTURES) return [strayBank];
                if (type === FIND_HOSTILE_STRUCTURES) return [strayBank];
                return [];
            };
            Game.rooms["W21N31"] = nonHighwayRoom;
            highwayIntel.observeRoom(nonHighwayRoom);
            assert(highwayIntel.get("stray_bank") === null, "sources in non-highway rooms are ignored");

            // Check that intel.js filters STRUCTURE_POWER_BANK out of enemyStructures
            getIntel(highwayRoom);
            assert(Memory.rooms["W20N30"].enemyStructures === undefined, "power bank is filtered out of enemyStructures in intel.js");

            assert(
                true,
                "0212 intel: resource sources are detected only in highway rooms and filtered out of enemyStructures in intel.js"
            );
        }

        // --- Test 3: AC3 Purge of Stale, Decayed, and Destroyed Sources ---
        {
            setupMockWorld();
            Game.time = 5000;

            // Seed entries in Memory.highwayIntel
            Memory.highwayIntel["valid_bank"] = {
                id: "valid_bank",
                kind: "powerBank",
                resource: "power",
                amount: 4000,
                hits: 1500000,
                ticksToDecay: 2000,
                decayAt: 7000,
                lastSeen: 5000,
                cooldown: 0,
                pos: { x: 25, y: 25, roomName: "W10N10" },
                freeTiles: 6,
            };
            Memory.highwayIntel["decayed_bank"] = {
                id: "decayed_bank",
                kind: "powerBank",
                resource: "power",
                amount: 3000,
                hits: 2000000,
                ticksToDecay: 0,
                decayAt: 4900, // natural decay expired in the past
                lastSeen: 4900,
                cooldown: 0,
                pos: { x: 25, y: 25, roomName: "W10N20" },
                freeTiles: 4,
            };
            Memory.highwayIntel["ttl_expired_dep"] = {
                id: "ttl_expired_dep",
                kind: "deposit",
                resource: RESOURCE_SILICON,
                cooldown: 20,
                ticksToDecay: 40000,
                decayAt: 45000,
                lastSeen: 5000 - 6000, // ttl is 5000; lastSeen is 6000 ticks ago
                pos: { x: 10, y: 10, roomName: "W10N30" },
                freeTiles: 5,
            };
            Memory.highwayIntel["overcooled_dep"] = {
                id: "overcooled_dep",
                kind: "deposit",
                resource: RESOURCE_METAL,
                cooldown: 120, // maxCooldown is 100
                ticksToDecay: 30000,
                decayAt: 35000,
                lastSeen: 5000,
                pos: { x: 15, y: 15, roomName: "W10N40" },
                freeTiles: 7,
            };
            Memory.highwayIntel["destroyed_bank"] = {
                id: "destroyed_bank",
                kind: "powerBank",
                resource: "power",
                amount: 4000,
                hits: 10000,
                ticksToDecay: 3000,
                decayAt: 8000,
                lastSeen: 4990,
                pos: { x: 20, y: 20, roomName: "W10N50" },
                freeTiles: 6,
            };

            // Set room W10N50 as visible, but getObjectById returns null (destroyed)
            Game.rooms["W10N50"] = new Room("W10N50");
            Game.getObjectById = (id) => (id === "valid_bank" ? { id: "valid_bank" } : null);

            // Execute purge
            highwayIntel.purge();

            assert(highwayIntel.get("valid_bank") !== null, "valid bank is retained");
            assert(highwayIntel.get("decayed_bank") === null, "decayed bank is pruned");
            assert(highwayIntel.get("ttl_expired_dep") === null, "ttl-expired deposit is pruned");
            assert(highwayIntel.get("overcooled_dep") === null, "overcooled deposit is pruned");
            assert(highwayIntel.get("destroyed_bank") === null, "destroyed bank in visible room is pruned");

            const candidateList = highwayIntel.list();
            assert(candidateList.length === 1 && candidateList[0].id === "valid_bank", "candidate list retains only valid source");

            assert(
                true,
                "0212 intel: stale or decayed sources are pruned from intel and candidate list"
            );
        }

        // --- Test 4: AC4 Observer Scheduling without Starving Layout or Visual Requests ---
        {
            setupMockWorld();
            observerModule.resetHighwayTick();

            const obsRoom = new Room("W1N1");
            const observedCalls = [];
            const mockObserver = {
                structureType: STRUCTURE_OBSERVER,
                room: obsRoom,
                observeRoom: (name) => {
                    observedCalls.push(name);
                    return OK;
                },
            };
            Game.structures["obs1"] = mockObserver;
            global.OBSERVER_RANGE = 10;

            // Scenario A: Layout request pending -> layout is served first (highway scan does NOT starve layout)
            Memory.layoutRequests = { "W5N5": Game.time };
            observedCalls.length = 0;
            observerModule.run(mockObserver);
            assert(observedCalls.length === 1 && observedCalls[0] === "W5N5", "layout request served first over highway scan");

            // Scenario B: Console observe request pending -> observe request served (highway scan does NOT starve console)
            delete Memory.layoutRequests;
            Memory.observeRequests = { "W2N2": Game.time + 10 };
            observedCalls.length = 0;
            observerModule.run(mockObserver);
            assert(observedCalls.length === 1 && observedCalls[0] === "W2N2", "visual console request served without starvation");

            // Scenario C: No layout or console requests -> highway scan triggers within observeInterval
            delete Memory.observeRequests;
            observedCalls.length = 0;
            observerModule.resetHighwayTick();
            observerModule.run(mockObserver);
            assert(observedCalls.length === 1, "highway scan scheduled into observer budget when idle");
            assert(routing.isHighwayRoom(observedCalls[0]), "observed target is a highway room within range: " + observedCalls[0]);

            // Scenario D: Empire coordination: with 2 observers, only ONE room is observed across empire per tick
            const mockObserver2 = {
                structureType: STRUCTURE_OBSERVER,
                room: new Room("W1N2"),
                observeRoom: (name) => {
                    observedCalls.push(name);
                    return OK;
                },
            };
            Game.structures["obs2"] = mockObserver2;
            observedCalls.length = 0;
            Game.time = 2000; // new tick
            observerModule.resetHighwayTick();
            observerModule.run(mockObserver);
            observerModule.run(mockObserver2);
            assert(observedCalls.length === 1, "empire-wide budget strictly observed: exactly one room observed across all observers");

            assert(
                true,
                "0212 intel: highway scan shares the global observer budget without starving layout or visual requests"
            );
        }

        // --- Test 5: Bounded Size / Record Cap ---
        {
            setupMockWorld();
            Memory.settings.highway.intel.maxRecords = 3;

            for (let i = 1; i <= 5; i++) {
                Memory.highwayIntel["rec_" + i] = {
                    id: "rec_" + i,
                    kind: "powerBank",
                    resource: "power",
                    lastSeen: 1000 + i * 10, // rec_1 is oldest, rec_5 is newest
                    ticksToDecay: 4000,
                    decayAt: 5000 + i * 10,
                    pos: { x: 25, y: 25, roomName: "W10N10" },
                };
            }

            highwayIntel.purge();
            const list = highwayIntel.list();
            assert(list.length === 3, "record count bounded by maxRecords cap of 3");
            assert(highwayIntel.get("rec_1") === null, "oldest rec_1 evicted");
            assert(highwayIntel.get("rec_2") === null, "second oldest rec_2 evicted");
            assert(highwayIntel.get("rec_3") !== null && highwayIntel.get("rec_5") !== null, "newer records rec_3..rec_5 retained");
        }

        // --- Test 6: Flag Off Publishes Nothing ---
        {
            setupMockWorld();
            Memory.settings.highway.intel.enabled = false;

            const highwayRoom = new Room("W10N10");
            const bank = {
                id: "bank_disabled",
                structureType: STRUCTURE_POWER_BANK,
                pos: new RoomPosition(25, 25, "W10N10"),
                hits: 2000000,
                power: 4000,
                ticksToDecay: 4000,
            };
            highwayRoom.find = function (type) {
                if (type === FIND_STRUCTURES) return [bank];
                return [];
            };

            highwayIntel.observeRoom(highwayRoom);
            assert(Object.keys(Memory.highwayIntel).length === 0, "when intel flag is off, nothing is recorded");
        }

        // --- Test 7: Rival Presence Detection with Attack, Heal, Carry, Work parts ---
        {
            setupMockWorld();
            const highwayRoom = new Room("W10N10");
            const bank = {
                id: "bank_rival",
                structureType: STRUCTURE_POWER_BANK,
                pos: new RoomPosition(25, 25, "W10N10"),
                hits: 2000000,
                power: 5000,
                ticksToDecay: 4500,
            };

            const hostileCreep = {
                id: "rival_creep_1",
                my: false,
                owner: { username: "Warrobot10" },
                body: [
                    { type: "attack", hits: 100 },
                    { type: "attack", hits: 100 },
                    { type: "heal", hits: 100 },
                    { type: "carry", hits: 100 },
                    { type: "work", hits: 100 },
                    { type: "move", hits: 100 },
                ],
            };

            highwayRoom.find = function (type) {
                if (type === FIND_STRUCTURES) return [bank];
                if (type === FIND_HOSTILE_CREEPS) return [hostileCreep];
                return [];
            };
            Game.rooms["W10N10"] = highwayRoom;
            Game._reg[bank.id] = bank;

            highwayIntel.observeRoom(highwayRoom);
            const record = highwayIntel.get("bank_rival");
            assert(record !== null, "bank recorded");
            assert(record.rival && record.rival.present === true, "rival presence detected");
            assert(record.rival.owner === "Warrobot10", "rival owner recorded as Warrobot10");
            assert(record.rival.parts.attack === 2, "rival attack parts counted: 2");
            assert(record.rival.parts.heal === 1, "rival heal parts counted: 1");
            assert(record.rival.parts.carry === 1, "rival carry parts counted: 1");
            assert(record.rival.parts.work === 1, "rival work parts counted: 1");
        }

        // --- Test 8: Read API (list, get, byRoom) ---
        {
            setupMockWorld();
            Memory.highwayIntel["b1"] = { id: "b1", kind: "powerBank", pos: { roomName: "W10N10" } };
            Memory.highwayIntel["d1"] = { id: "d1", kind: "deposit", pos: { roomName: "W10N10" } };
            Memory.highwayIntel["b2"] = { id: "b2", kind: "powerBank", pos: { roomName: "W20N20" } };

            assert(highwayIntel.list().length === 3, "list() returns all records");
            assert(highwayIntel.get("b1").id === "b1", "get(id) returns expected record");
            assert(highwayIntel.byRoom("W10N10").length === 2, "byRoom() filters by roomName");
            assert(highwayIntel.byRoom("W20N20").length === 1, "byRoom() returns 1 record for W20N20");
            assert(highwayIntel.byRoom("W99N99").length === 0, "byRoom() returns empty array for untracked room");
        }
    } finally {
        global.Game = saved.game;
        global.Memory = saved.memory;
        global.FIND_DEPOSITS = saved.findDeposits;
        global.RESOURCE_POWER = saved.resourcePower;
        global.RESOURCE_SILICON = saved.resourceSilicon;
        global.RESOURCE_METAL = saved.resourceMetal;
        global.RESOURCE_BIOMASS = saved.resourceBiomass;
        global.RESOURCE_MIST = saved.resourceMist;
    }
};
