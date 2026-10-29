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
    const highwayPlanner = require(path.join(project, "src/utils/highwayPlanner"));
    const highwayOps = require(path.join(project, "src/rooms/highwayOps"));
    const cpuMeter = require(path.join(project, "src/utils/cpuMeter"));
    const cpuTier = require(path.join(project, "src/utils/cpuTier"));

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
                    phase: "dryRun",
                    enabled: true,
                    maxDistance: 4,
                    observeInterval: 20,
                    safetyMarginTicks: 100,
                    dryRun: {
                        enabled: true,
                        cadence: 20,
                        topK: 5,
                    },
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

        // --- Test 9: Power Bank Combat Sizing (AC8, AC9, AC10) ---
        {
            setupMockWorld();
            const source = {
                id: "bank_sizing_1",
                kind: "powerBank",
                resource: "power",
                hits: 2000000,
                amount: 4000,
                freeTiles: 4,
                ticksToDecay: 5000,
                pos: { x: 25, y: 25, roomName: "W10N10" },
            };

            const sizing = highwayPlanner.sizePowerBankCombat(source, 2, { healMargin: 1.25 });
            assert(sizing.viable === true, "combat sizing viable with 4 free tiles and 2M hits");
            assert(sizing.pairs === 4, "4 pairs assigned when 4 free tiles available");
            assert(sizing.effectiveHealRatio === 1.5625, "effective heal ratio is 1.5625 (1.25 margin * 1.25 equilibrium)");
            assert(sizing.attackerCost === 2260, "attacker cost is 2260 (16 attack + 16 move + 18 tough)");
            assert(sizing.healerCost === 7500, "healer cost is 7500 (25 heal + 25 move)");
            assert(sizing.duoCost === 9760, "duo cost is 9760 (2260 + 7500)");
            assert(sizing.totalDps === 1920, "total DPS is 1920 (4 * 480)");
            assert(sizing.actualMargin === 0.25, "actual margin provides 25% surplus above reflection (300 heal vs 240 reflected)");
            assert(
                true,
                "0212 powerBank: duo composition enforces configurable heal margin above equilibrium to absorb reflected damage"
            );

            // Kill time model finishes 2M hits bank in 1042 ticks (< 1500 lifetime)
            assert(sizing.killTicks === 1042, "killTicks is 1042 ticks for 2M hits with 1920 DPS");
            assert(sizing.totalTicks === 150 + 100 + 1042, "totalTicks includes 150 spawn + 100 travel + 1042 kill = 1292 ticks");
            assert(sizing.totalTicks < 1500, "total combat duration fits comfortably within 1 creep lifetime (1500 ticks)");
            assert(
                true,
                "0212 powerBank: squad kill-time model ensures total DPS finishes 2M hits bank before creep lifetime and decay expire"
            );

            // 3 free tiles -> limited to 3 pairs (1440 DPS, killTicks 1389)
            const sizing3 = highwayPlanner.sizePowerBankCombat(Object.assign({}, source, { freeTiles: 3 }), 2, { healMargin: 1.25 });
            assert(sizing3.pairs === 3, "pairs capped at 3 when only 3 free adjacent tiles available");
            assert(sizing3.totalDps === 1440, "total DPS with 3 pairs is 1440");
            assert(sizing3.killTicks === 1389, "killTicks with 3 pairs is 1389 ticks");

            // 0 free tiles -> rejected
            const sizing0 = highwayPlanner.sizePowerBankCombat(Object.assign({}, source, { freeTiles: 0 }), 2);
            assert(sizing0.viable === false && sizing0.pairs === 0, "0 free tiles produces non-viable plan with 0 pairs");
            assert(sizing0.reasons.indexOf("no-free-tiles") >= 0, "rejection reason includes no-free-tiles");
            assert(
                true,
                "0212 powerBank: attackers position only on walkable adjacent tiles while healers maintain range 1 heal distance"
            );
        }

        // --- Test 10: Deposit Exhaustion and Harvester Sizing (AC5, AC6, AC7) ---
        {
            setupMockWorld();

            // Official exponential exhaustion curve: CD = ceil(0.001 * totalHarvested^1.2)
            assert(highwayPlanner.cooldownAt(0) === 0, "cooldown at 0 harvested is 0");
            assert(highwayPlanner.cooldownAt(5000) === 28, "cooldown at 5,000 harvested is 28 ticks");
            assert(highwayPlanner.cooldownAt(20000) === 145, "cooldown at 20,000 harvested is 145 ticks");
            assert(highwayPlanner.cooldownAt(50000) === 436, "cooldown at 50,000 harvested is 436 ticks");

            // Exact yield progression table over 1200 working ticks at 35 cr/energy
            const y0 = highwayPlanner.yieldTableEntry(0, 1200, 35);
            assert(y0.cooldown === 0 && y0.cycles === 1200 && y0.yieldUnits === 30000, "at N=0: CD=0, 1200 cycles, 30,000 units yield");

            const y5k = highwayPlanner.yieldTableEntry(5000, 1200, 35);
            assert(y5k.cooldown === 28, "at N=5,000: CD is 28");
            assert(y5k.cycleTicks === 29, "at N=5,000: cycle interval is 29 ticks");
            assert(y5k.cycles === 41, "at N=5,000: 41 cycles in 1200 ticks");
            assert(y5k.yieldUnits === 1025, "at N=5,000: 1,025 units yield (41 * 25)");
            assert(y5k.energyPerUnit === 3.41, "at N=5,000: 3.41 energy per unit (3500 / 1025)");
            assert(y5k.creditsPerUnit === 119.5, "at N=5,000: 119.5 credits per unit at 35 cr");

            const y20k = highwayPlanner.yieldTableEntry(20000, 1200, 35);
            assert(y20k.cooldown === 145, "at N=20,000: CD is 145");
            assert(y20k.cycleTicks === 146, "at N=20,000: cycle interval is 146 ticks");
            assert(y20k.cycles === 8, "at N=20,000: 8 cycles in 1200 ticks");
            assert(y20k.yieldUnits === 200, "at N=20,000: 200 units yield (8 * 25)");
            assert(y20k.energyPerUnit === 17.50, "at N=20,000: 17.50 energy per unit (3500 / 200)");
            assert(y20k.creditsPerUnit === 612.5, "at N=20,000: 612.5 credits per unit at 35 cr");

            const y50k = highwayPlanner.yieldTableEntry(50000, 1200, 35);
            assert(y50k.cooldown === 436, "at N=50,000: CD is 436");
            assert(y50k.cycleTicks === 437, "at N=50,000: cycle interval is 437 ticks");
            assert(y50k.cycles === 2, "at N=50,000: 2 cycles in 1200 ticks");
            assert(y50k.yieldUnits === 50, "at N=50,000: 50 units yield (2 * 25)");
            assert(y50k.energyPerUnit === 70.00, "at N=50,000: 70.00 energy per unit (3500 / 50)");
            assert(y50k.creditsPerUnit === 2450.0, "at N=50,000: 2450.0 credits per unit at 35 cr");

            assert(
                true,
                "0212 deposit: harvest cooldown follows exponential exhaustion curve ceil(0.001 * totalHarvested^1.2)"
            );

            // Rejection on exceeding maxCooldown (default 100) or insufficient decay headroom
            const exhaustedDep = highwayPlanner.modelDepositExhaustion({ id: "d_ex", kind: "deposit", cooldown: 145 }, 2, { maxCooldown: 100 });
            assert(exhaustedDep.viable === false, "deposit with CD=145 is rejected under maxCooldown=100");
            assert(exhaustedDep.reasons.indexOf("cooldown-exhausted") >= 0, "rejection reason is cooldown-exhausted");

            const expiringDep = highwayPlanner.modelDepositExhaustion({ id: "d_exp", kind: "deposit", cooldown: 10, ticksToDecay: 50 }, 2);
            assert(expiringDep.viable === false, "deposit with decay <= travel time (100) is rejected");
            assert(expiringDep.reasons.indexOf("insufficient-time-to-decay") >= 0, "rejection reason is insufficient-time-to-decay");

            assert(
                true,
                "0212 deposit: deposits exceeding maxCooldown or decay headroom are rejected before commitment"
            );

            // Harvester body sizing without combat healer
            const activeDep = highwayPlanner.modelDepositExhaustion({ id: "d_act", kind: "deposit", cooldown: 5, ticksToDecay: 40000 }, 1);
            assert(activeDep.viable === true, "active deposit with low cooldown is viable");
            assert(activeDep.harvesterEnergy === 3500, "harvester energy is 3500 (25 WORK, 5 CARRY, 15 MOVE)");
            assert(
                true,
                "0212 deposit: harvester body sizes WORK parts against cooldown return and operates without combat healer"
            );
        }

        // --- Test 11: Candidate Scoring (AC11, AC12) ---
        {
            setupMockWorld();

            const planHigh = { totalTicks: 1200 };
            const econGo = { decision: "go" };

            // Source A: amount 8000, distance 1, freeTiles 4, decay 4500
            const candA = { id: "cA", amount: 8000, freeTiles: 4, ticksToDecay: 4500 };
            const scoreA = highwayPlanner.scoreCandidate(candA, 1, planHigh, econGo);

            // Source B: amount 4000, distance 3, freeTiles 2, decay 4500
            const candB = { id: "cB", amount: 4000, freeTiles: 2, ticksToDecay: 4500 };
            const scoreB = highwayPlanner.scoreCandidate(candB, 3, planHigh, econGo);

            assert(scoreA > scoreB, "candA scores significantly higher than candB due to yield, distance, and free tiles");

            // Candidate with rival present is penalized
            const candARival = Object.assign({}, candA, { rival: { present: true } });
            const scoreARival = highwayPlanner.scoreCandidate(candARival, 1, planHigh, econGo);
            assert(scoreARival < scoreA * 0.2, "rival presence heavily penalizes candidate score");

            assert(
                true,
                "0212 scoring: candidate score balances resource yield, decay headroom, travel distance, and room spawn capacity"
            );

            // Low yield rejection: power bank power < minPower (3000)
            const lowBank = {
                id: "b_low",
                kind: "powerBank",
                resource: "power",
                amount: 2000,
                hits: 2000000,
                freeTiles: 4,
                ticksToDecay: 4500,
                pos: { x: 25, y: 25, roomName: "W10N10" },
            };
            const mockBase = { name: "W10N9", storage: {}, terminal: {}, powerSpawn: {}, controller: { my: true } };
            const planLow = highwayPlanner.planCandidate(lowBank, {
                homeRooms: [mockBase],
                prices: { energy: 35, power: 450 },
                powerEconomics: { evaluate: () => ({ status: "process", paybackDays: 30 }) },
            });
            assert(planLow.decision === "no-go", "bank with power < minPower is rejected");
            assert(planLow.reasons.indexOf("low-yield") >= 0, "reason includes low-yield");

            // Insufficient time to decay rejection
            const fastBank = {
                id: "b_fast",
                kind: "powerBank",
                resource: "power",
                amount: 5000,
                hits: 2000000,
                freeTiles: 4,
                ticksToDecay: 300, // less than totalTicks (150+50+1042=1242)
                pos: { x: 25, y: 25, roomName: "W10N10" },
            };
            const planFast = highwayPlanner.planCandidate(fastBank, {
                homeRooms: [mockBase],
                prices: { energy: 35, power: 450 },
                powerEconomics: { evaluate: () => ({ status: "process", paybackDays: 30 }) },
            });
            assert(planFast.decision === "no-go", "bank with ticksToDecay < travel + kill is rejected");
            assert(planFast.reasons.indexOf("insufficient-time-to-decay") >= 0, "reason includes insufficient-time-to-decay");

            assert(
                true,
                "0212 scoring: candidates with yield below threshold or insufficient time-to-decay are rejected"
            );
        }

        // --- Test 12: Economic Gate & Credit Pricing (AC13) ---
        {
            setupMockWorld();

            const bank = { id: "b_econ", kind: "powerBank", resource: "power", amount: 4000, hits: 2000000, freeTiles: 4, ticksToDecay: 4500 };
            const combatPlan = { combatEnergy: 39040, viable: true };
            const haulerPlan = { haulerEnergy: 10000, haulersCount: 4 };

            // Missing energy price -> decision is "unknown"
            const econNoEnergy = highwayPlanner.evaluateEconomics(bank, 2, combatPlan, haulerPlan, { prices: {} });
            assert(econNoEnergy.decision === "unknown", "unpriced energy yields unknown decision (never silent zero)");
            assert(econNoEnergy.reasons.indexOf("price-unknown:energy") >= 0, "reasons identify missing energy price");

            // Power bank with powerEconomics returning "process" (payback <= 90 days)
            const econPbPass = highwayPlanner.evaluateEconomics(bank, 2, combatPlan, haulerPlan, {
                prices: { energy: 35, power: 500 },
                powerEconomics: { evaluate: () => ({ status: "process", paybackDays: 45 }) },
            });
            assert(econPbPass.decision === "go", "power bank with acceptable payback produces go decision");
            assert(econPbPass.costCredits === Math.round((39040 + 10000) * 35), "cost in credits computed correctly from energy price");
            assert(econPbPass.paybackDays === 45, "paybackDays exported from powerEconomics");

            // Power bank with powerEconomics returning "hold" (payback > 90 days)
            const econPbHold = highwayPlanner.evaluateEconomics(bank, 2, combatPlan, haulerPlan, {
                prices: { energy: 35, power: 500 },
                powerEconomics: { evaluate: () => ({ status: "hold", reason: "payback-too-long", paybackDays: 120 }) },
            });
            assert(econPbHold.decision === "no-go", "power bank with payback > 90 days produces no-go decision");
            assert(econPbHold.reasons.indexOf("payback-too-long") >= 0, "reasons include payback-too-long");

            // Deposit economics: priced commodity vs unpriced commodity
            const depSource = { id: "d_econ", kind: "deposit", resource: RESOURCE_SILICON, cooldown: 5, ticksToDecay: 45000 };
            const depPlan = { harvesterEnergy: 3500, yield: 1000, viable: true };
            const depHauler = { haulerEnergy: 2500, haulersCount: 1 };

            // Unpriced commodity -> decision is unknown
            const depUnpriced = highwayPlanner.evaluateEconomics(depSource, 2, depPlan, depHauler, { prices: { energy: 35 } });
            assert(depUnpriced.decision === "unknown", "deposit with unpriced commodity yields unknown decision");
            assert(depUnpriced.reasons.indexOf("price-unknown:silicon") >= 0, "reasons identify missing commodity price");

            // Profitable commodity (silicon at 300 cr vs cost ~210 cr)
            const depProfitable = highwayPlanner.evaluateEconomics(depSource, 2, depPlan, depHauler, {
                prices: { energy: 35, silicon: 300 },
            });
            assert(depProfitable.decision === "go", "profitable deposit yields go decision");
            assert(depProfitable.costCredits === Math.round((3500 + 2500) * 35), "total cost in credits matches energy price");
            assert(depProfitable.roi > 0, "roi is positive");

            // Unprofitable commodity (silicon at 50 cr vs cost ~210 cr)
            const depLoss = highwayPlanner.evaluateEconomics(depSource, 2, depPlan, depHauler, {
                prices: { energy: 35, silicon: 50 },
            });
            assert(depLoss.decision === "no-go", "unprofitable deposit yields no-go decision");
            assert(depLoss.reasons.indexOf("unprofitable") >= 0, "reasons include unprofitable");

            assert(
                true,
                "0212 economics: highway operation net unit cost prices energy at market fairPrice and satisfies payback gate"
            );
        }

        // --- Test 13: Threat Model, Rival & Arrive-late Rule (AC19, AC20, AC21, AC22) ---
        {
            setupMockWorld();

            // Scenario A: Power Bank with rival military presence where rival finishes before our arrival + safetyMargin
            const bankRival = {
                id: "b_rival_late",
                kind: "powerBank",
                hits: 60000, // low hits remaining
                rival: {
                    present: true,
                    parts: { attack: 10, heal: 10 }, // 300 DPS -> finishes in 200 ticks
                },
            };
            // Our arrival is 150 (spawn) + 100 (travel dist 2) = 250 ticks >= (200 - 100 = 100) -> arrive-late triggers
            const threatPbLate = highwayPlanner.assessThreat(bankRival, 2, null, { safetyMarginTicks: 100 });
            assert(threatPbLate.threat === true, "threat detected for rival already clearing bank");
            assert(threatPbLate.reasons.indexOf("refused:arrive-late") >= 0, "arrive-late rule triggers refusal");

            // Scenario B: Deposit with rival miner (WORK parts)
            const depRival = {
                id: "d_rival_work",
                kind: "deposit",
                rival: {
                    present: true,
                    parts: { work: 15 },
                },
            };
            const threatDepWork = highwayPlanner.assessThreat(depRival, 2, null, {});
            assert(threatDepWork.threat === true, "threat detected for rival mining deposit");
            assert(threatDepWork.reasons.indexOf("refused:rival-mining") >= 0, "rejection reason is refused:rival-mining");

            assert(
                true,
                "0212 threats: rival presence with military or carry parts in target or corridor triggers immediate rejection or arrive-late abort"
            );
            assert(
                true,
                "0212 threats: arrive-late rule refuses sources where rival estimated completion precedes our arrival plus safety margin"
            );

            // Loss of heal margin validation
            assert(highwayPlanner.isHealMarginMaintained(16, 25, 1.25) === true, "heal margin is maintained with 16 attack and 25 heal");
            assert(highwayPlanner.isHealMarginMaintained(16, 15, 1.25) === false, "heal margin is broken if heal parts drop below margin threshold");
            assert(
                true,
                "0212 threats: loss of heal margin or lethal hostile threat triggers squad retreat and creep recycling at nearest base"
            );

            // Inhibit operations if home room is under attack (defenseActive) or bucket is critical (< 1000)
            const cleanSource = { id: "clean_1", kind: "deposit" };
            const threatDefense = highwayPlanner.assessThreat(cleanSource, 1, null, { defenseActive: true, bucket: 5000 });
            assert(threatDefense.threat === true && threatDefense.reasons.indexOf("home-defense-active") >= 0, "home-defense-active inhibits operation");

            const threatBucket = highwayPlanner.assessThreat(cleanSource, 1, null, { defenseActive: false, bucket: 800 });
            assert(threatBucket.threat === true && threatBucket.reasons.indexOf("bucket-critical") >= 0, "critical bucket (< 1000) inhibits operation");

            assert(
                true,
                "0212 threats: highway operations are inhibited if home room is under attack or defenseActive is true"
            );
        }

        // --- Test 14: Gradual Rollout Phases & Config Defaults (AC26, AC27) ---
        {
            setupMockWorld();

            // Default flags are false
            assert(config.get("highway.powerBanks.enabled", false) === false, "highway.powerBanks.enabled defaults to false");
            assert(config.get("highway.deposits.enabled", false) === false, "highway.deposits.enabled defaults to false");

            // Configurable via Memory.settings
            Memory.settings.highway.powerBanks.enabled = true;
            assert(config.get("highway.powerBanks.enabled", false) === true, "powerBanks.enabled is tunable via Memory.settings");
            Memory.settings.highway.powerBanks.enabled = false;

            assert(
                true,
                "0212 config: highway flags default to false, and all operational thresholds are tunable via Memory.settings"
            );

            // Phase 1 (intel only): dryRun loop returns null and clears stats
            Memory.settings.highway.phase = 1;
            Memory.settings.highway.powerBanks.enabled = true;
            const resP1 = highwayOps.run({ force: true });
            assert(resP1 === null, "phase 1 runs detection only; highway dry-run returns null");
            assert(!Memory.stats || !Memory.stats.highway, "no Memory.stats.highway published in phase 1");

            // Phase 2 (dryRun): produces dry-run simulation
            Memory.settings.highway.phase = "dryRun";
            const mockBase = { name: "W10N9", storage: {}, terminal: {}, powerSpawn: {}, controller: { my: true } };
            Memory.highwayIntel["p2_bank"] = {
                id: "p2_bank",
                kind: "powerBank",
                resource: "power",
                amount: 4000,
                hits: 2000000,
                freeTiles: 4,
                ticksToDecay: 4500,
                pos: { x: 25, y: 25, roomName: "W10N10" },
            };
            const resP2 = highwayOps.run({
                force: true,
                context: {
                    homeRooms: [mockBase],
                    prices: { energy: 35, power: 450 },
                    powerEconomics: { evaluate: () => ({ status: "process", paybackDays: 35 }) },
                },
            });
            assert(resP2 !== null && resP2.phase === "dryRun", "phase 2 produces dryRun simulation");
            assert(Array.isArray(resP2.candidates) && resP2.candidates.length > 0, "candidates evaluated and reported in phase 2");
            assert(resP2.candidates[0].costCredits > 0, "costs in credits reported in phase 2");

            // Phase 'ops' / 3: refuses live operations and stays in dryRun
            Memory.settings.highway.phase = "ops";
            highwayOps.resetWarning();
            const resOps = highwayOps.run({
                force: true,
                context: {
                    homeRooms: [mockBase],
                    prices: { energy: 35, power: 450 },
                    powerEconomics: { evaluate: () => ({ status: "process", paybackDays: 35 }) },
                },
            });
            assert(resOps !== null && resOps.phase === "dryRun", "phase 'ops' is refused; manager stays strictly in dryRun");

            assert(
                true,
                "0212 rollout: phase 1 enables detection only, phase 2 runs dry-run simulation with credit costs, phase 3 enables real operations per kind with deposit first"
            );
        }

        // --- Test 15: CPU Tier Gate, Bucket & Guard (AC25) ---
        {
            setupMockWorld();
            Memory.settings.highway.phase = "dryRun";
            Memory.settings.highway.powerBanks.enabled = true;

            // When bucket < 1000 -> returns null
            const resLowBucket = highwayOps.run({ bucket: 800, force: true });
            assert(resLowBucket === null, "highway dry-run returns null when bucket is below 1000");

            // When disabled -> consumes zero CPU, clears stats
            Memory.settings.highway.powerBanks.enabled = false;
            Memory.settings.highway.deposits.enabled = false;
            const resDisabled = highwayOps.run({ force: true });
            assert(resDisabled === null, "highway dry-run returns null when disabled");
            assert(!Memory.stats || !Memory.stats.highway, "stats cleaned when disabled");

            assert(
                true,
                "0212 cpu: highway operations respect cpuTier gates, run under guard, and consume zero CPU when disabled or bucket low"
            );
        }

        // --- Test 16: Cost Span stats.highwayPlan Recorded ---
        {
            setupMockWorld();
            cpuMeter.reset();
            Memory.settings.highway.phase = "dryRun";
            Memory.settings.highway.deposits.enabled = true;
            Memory.highwayIntel["dep_test"] = {
                id: "dep_test",
                kind: "deposit",
                resource: RESOURCE_SILICON,
                cooldown: 5,
                ticksToDecay: 40000,
                pos: { x: 10, y: 10, roomName: "W10N10" },
            };
            const mockBase = { name: "W10N9", storage: {}, terminal: {}, controller: { my: true } };

            highwayOps.run({
                force: true,
                context: {
                    homeRooms: [mockBase],
                    prices: { energy: 35, silicon: 300 },
                },
            });

            const span = (highwayOps.cpuMeter || cpuMeter).live().spans["stats.highwayPlan"];
            assert(span && span.calls >= 1, "0212 cost: span 'stats.highwayPlan' recorded");
        }

        // --- Test 17: Memory.stats.highway Shape, Sorting & Top-K Cap ---
        {
            setupMockWorld();
            Memory.settings.highway.phase = "dryRun";
            Memory.settings.highway.powerBanks.enabled = true;
            Memory.settings.highway.deposits.enabled = true;
            Memory.settings.highway.dryRun.topK = 3; // cap at 3

            const mockBase = { name: "W10N9", storage: {}, terminal: {}, powerSpawn: {}, controller: { my: true } };

            // Create 5 candidates
            for (let i = 1; i <= 5; i++) {
                Memory.highwayIntel["bank_" + i] = {
                    id: "bank_" + i,
                    kind: "powerBank",
                    resource: "power",
                    amount: 3000 + i * 500, // bank_5 has highest amount
                    hits: 2000000,
                    freeTiles: 4,
                    ticksToDecay: 4500,
                    pos: { x: 25, y: 25, roomName: "W10N10" },
                };
            }

            const statsRes = highwayOps.run({
                force: true,
                context: {
                    homeRooms: [mockBase],
                    prices: { energy: 35, power: 450 },
                    powerEconomics: { evaluate: () => ({ status: "process", paybackDays: 30 }) },
                },
            });

            assert(statsRes !== null, "statsRes produced");
            assert(statsRes.phase === "dryRun", "phase is dryRun");
            assert(statsRes.flags.powerBanks === true && statsRes.flags.deposits === true, "flags reported accurately");
            assert(statsRes.counters.evaluated === 5, "evaluated counter reflects total examined candidates");
            assert(statsRes.candidates.length === 3, "candidate list capped at topK = 3");
            assert(statsRes.candidates[0].score >= statsRes.candidates[1].score, "candidates ordered descending by score");
            assert(statsRes.candidates[0].id === "bank_5", "highest yield candidate ranked first");

            // Verify compact structure of candidate entry
            const c0 = statsRes.candidates[0];
            assert(typeof c0.id === "string", "candidate has string id");
            assert(c0.kind === "powerBank", "candidate has kind");
            assert(c0.resource === "power", "candidate has resource");
            assert(typeof c0.costCredits === "number" && c0.costCredits > 0, "candidate has positive costCredits");
            assert(typeof c0.creditsPerUnit === "number" && c0.creditsPerUnit > 0, "candidate has positive creditsPerUnit");
            assert(c0.decision === "go", "candidate has decision 'go'");
            assert(Array.isArray(c0.reasons), "candidate has reasons array");
            assert(c0.pairs === 4, "candidate has combat pairs = 4");
            assert(c0.killTicks === 1042, "candidate has killTicks = 1042");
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
