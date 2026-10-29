"use strict";
// Integration test: coordination of planStore.activate(), energyFlow.tick(), and activity.tick()
// under realistic Screeps RawMemory segment limits (max 10 active segments, max 10 keys committed per tick).
//
// Regression coverage for:
// 1. Both energyFlow and activity closing windows on the SAME tick:
//    When all 10 slots are occupied by plans/history, both stores defer on window close.
//    planStore.activate() allocates free slots for pending writes.
//    energyFlow.tick() and activity.tick() retry deferred saves until completed.
// 2. Segment 22 (_activityRoi) receiving data after deferral.
// 3. Global reset (deploy) in the middle restoring activities with original openedAt and cost,
//    even when creep activity runs during tick 1 before the restore poll resolves on tick 2.

module.exports = function (project, assert) {
    const path = require("path");
    const src = (n) => path.join(project, "src/utils", n);

    const saved = {
        game: global.Game,
        memory: global.Memory,
        rawMemory: global.RawMemory,
    };

    const moduleNames = [
        "planStore",
        "activityStore",
        "activity",
        "energyFlowStore",
        "energyFlow",
        "energyReportStore",
        "marketHistoryStore",
        "config",
        "cpuMeter",
        "market",
    ];

    const modulesToRestore = moduleNames.map((m) => {
        const file = require.resolve(src(m));
        return { file, entry: require.cache[file] };
    });

    function purgeModules() {
        for (const m of moduleNames) {
            delete require.cache[require.resolve(src(m))];
        }
    }

    function createFakeRawMemory() {
        const storage = Object.create(null);
        let activeIds = [];
        let requestedIds = [];
        let writesThisTick = 0;

        return {
            segments: {},
            setActiveSegments(ids) {
                if (Array.isArray(ids)) {
                    requestedIds = ids.slice(0, 10);
                }
            },
            tickStart() {
                activeIds = requestedIds.slice(0, 10);
                this.segments = {};
                for (const id of activeIds) {
                    this.segments[id] = storage[id] !== undefined ? storage[id] : "";
                }
                writesThisTick = 0;
            },
            tickEnd() {
                const keys = Object.keys(this.segments);
                if (keys.length > 10) {
                    throw new Error("RawMemory limit exceeded: " + keys.length + " segments > 10");
                }
                for (const k of keys) {
                    const id = Number(k);
                    const val = this.segments[k];
                    if (typeof val === "string") {
                        storage[id] = val;
                        writesThisTick++;
                    }
                }
                if (writesThisTick > 10) {
                    throw new Error("Too many segment writes this tick: " + writesThisTick + " > 10");
                }
            },
            getStorage(id) {
                return storage[id];
            },
            setStorage(id, val) {
                storage[id] = val;
            },
            getActiveIds() {
                return activeIds.slice();
            },
            getRequestedIds() {
                return requestedIds.slice();
            },
        };
    }

    try {
        const fakeRaw = createFakeRawMemory();
        global.RawMemory = fakeRaw;

        // Realistic Memory.planSegments setup:
        // report: 20, flow: 21, roi: 22
        // 8 owned rooms (10..17), 1 preview room (18), market history root (9) -> 10 competing slots
        const ownedRoomNames = ["Room0", "Room1", "Room2", "Room3", "Room4", "Room5", "Room6", "Room7"];
        const planSegmentsMap = {
            _energyReport: 20,
            _energyFlow: 21,
            _activityRoi: 22,
            Preview0: 18,
        };
        ownedRoomNames.forEach((name, i) => {
            planSegmentsMap[name] = 10 + i;
        });

        // Initialize persistent storage for rooms and market history
        ownedRoomNames.forEach((name, i) => {
            fakeRaw.setStorage(10 + i, JSON.stringify({
                room: name,
                buildings: [{ x: 25, y: 25, structureType: "spawn" }],
                mincutBoundries: [],
            }));
        });
        fakeRaw.setStorage(18, ""); // preview segment
        fakeRaw.setStorage(9, JSON.stringify({ version: 1, samples: [] })); // market history
        fakeRaw.setStorage(20, ""); // _energyReport empty
        fakeRaw.setStorage(21, ""); // _energyFlow empty
        fakeRaw.setStorage(22, ""); // _activityRoi empty

        global.Memory = {
            planSegments: planSegmentsMap,
            settings: {
                stats: {
                    flows: {
                        energy: {
                            enabled: true,
                            windowTicks: 14,
                            persist: { enabled: true, segmentKey: "_energyFlow", maxBytes: 95000 },
                        },
                        roi: {
                            enabled: true,
                            windowTicks: 14,
                            persist: { enabled: true, segmentKey: "_activityRoi", maxBytes: 95000 },
                        },
                    },
                },
            },
            stats: {},
        };

        const myRoomsList = ownedRoomNames.map((name) => ({
            name,
            controller: { level: 6, my: true },
            storage: { store: { energy: 50000, getFreeCapacity: () => 100000 } },
            terminal: null,
            find: () => [],
        }));

        global.Game = {
            time: 1000,
            myRooms: myRoomsList,
            rooms: Object.fromEntries(myRoomsList.map((r) => [r.name, r])),
            creeps: {},
            cpu: { limit: 20, bucket: 5000, getUsed: () => 0.5 },
            shard: { name: "integration-test" },
        };

        // Purge all modules before requiring so fresh singletons are instantiated together
        purgeModules();
        require(src("config"));
        require(src("cpuMeter"));
        const market = require(src("market"));
        market.snapshot = () => ({ resources: { energy: 1 } });
        const marketHistory = require(src("marketHistoryStore"));
        marketHistory.activeSegmentIds = () => [9];
        const planStore = require(src("planStore"));
        const energyFlowStore = require(src("energyFlowStore"));
        const energyFlow = require(src("energyFlow"));
        const activityStore = require(src("activityStore"));
        const activity = require(src("activity"));

        function stepTick() {
            fakeRaw.tickStart();
            Game.time++;
            planStore.activate();
            energyFlow.tick();
            activity.tick();
            fakeRaw.tickEnd();
        }

        // --- Phase 1: Cold start and hydration of persistent stores (ticks 1..4) ---
        // Tick 1 (Game.time 1001):
        stepTick();
        const req1 = fakeRaw.getRequestedIds();
        assert(req1.includes(21), "integration: flowId (21) requested on cold start (got " + req1 + ")");
        assert(req1.includes(22), "integration: roiId (22) requested on cold start (got " + req1 + ")");

        // Tick 2 (Game.time 1002):
        // RawMemory.segments now exposes empty segments 21 and 22; poll() resolves both as "empty"
        stepTick();
        assert(energyFlowStore.resolved(), "integration: energyFlowStore resolved after tick 2");
        assert(activityStore.resolved(), "integration: activityStore resolved after tick 2");

        // Tick 3 (Game.time 1003):
        // planStore.activate() sees resolved stores; requests slots for plans without 21/22 for next tick
        stepTick();

        // Tick 4 (Game.time 1004):
        // Stores are resolved and not restoring. All 10 active slots are taken by market + 8 rooms + preview
        stepTick();
        const active4 = fakeRaw.getActiveIds();
        assert(active4.length === 10, "integration: 10 active slots fully occupied by competing plans/history (got " + active4.length + ")");
        assert(!active4.includes(21) && !active4.includes(22), "integration: stores give up active slots once resolved (got " + active4 + ")");

        // --- Phase 2: Running activities and cost accumulation (ticks 4..13) ---
        const actId = "loot:W1N1";
        const openedTick = Game.time;
        activity.open(actId, { home: "Room0", room: "W1N1", kind: "loot" });
        activity.recordSpawn(actId, 300, { activityId: actId, home: "Room0" });
        activity.recordDelivery(actId, "energy", 500, "Room0");

        for (let t = 0; t < 10; t++) {
            activity.recordCpu(actId, 0.5);
            stepTick();
        }

        // Verify that before window close, segment 22 is still empty
        assert(fakeRaw.getStorage(22) === "", "integration: segment 22 empty before window close");

        // --- Phase 3: Simultaneous window close on the SAME tick (tick 14 of window) ---
        // Window close tick:
        stepTick();

        // Advance 2 more ticks to allow planStore.activate() to free slots and stores to retry
        stepTick();
        stepTick();

        // Verify that segment 22 (_activityRoi) received data!
        const roiRaw = fakeRaw.getStorage(22);
        assert(typeof roiRaw === "string" && roiRaw.length > 0, "integration: _activityRoi segment (22) holds data");
        const roiPayload = JSON.parse(roiRaw);
        assert(roiPayload.magic === "activityRoi" && roiPayload.v === 1, "integration: segment 22 has valid magic and version");
        assert(roiPayload.data && roiPayload.data.running && roiPayload.data.running[actId], "integration: segment 22 saved activity loot:W1N1");
        assert(roiPayload.data.running[actId].openedAt === openedTick, "integration: saved activity openedAt matches " + openedTick);
        assert(roiPayload.data.running[actId].cost.spawn === 300, "integration: saved activity spawn cost is 300");

        // Also verify segment 21 (_energyFlow) holds data
        const flowRaw = fakeRaw.getStorage(21);
        assert(typeof flowRaw === "string" && flowRaw.length > 0, "integration: _energyFlow segment (21) holds data");
        const flowPayload = JSON.parse(flowRaw);
        assert(flowPayload.magic === "energyFlow" && flowPayload.v === 1, "integration: segment 21 has valid magic and version");

        // --- Phase 4: Global reset (deploy) in the middle ---
        // Simulates module reload: heap is cleared, but fakeRaw storage preserves segment payloads
        const deployTick = Game.time + 10;
        Game.time = deployTick;

        purgeModules();
        require(src("config"));
        require(src("cpuMeter"));
        const market2 = require(src("market"));
        market2.snapshot = () => ({ resources: { energy: 1 } });
        const marketHistory2 = require(src("marketHistoryStore"));
        marketHistory2.activeSegmentIds = () => [9];
        const planStore2 = require(src("planStore"));
        const energyFlowStore2 = require(src("energyFlowStore"));
        const energyFlow2 = require(src("energyFlow"));
        const activityStore2 = require(src("activityStore"));
        const activity2 = require(src("activity"));

        // Tick 1 of new global:
        // planStore2.activate() runs, requests segment 22 (because !resolved)
        // Creeps run on tick 1 and call recordCpu BEFORE restore poll resolves
        fakeRaw.tickStart();
        Game.time++;
        planStore2.activate();
        activity2.recordCpu(actId, 0.2); // Creep runs, tentatively opens actId
        energyFlow2.tick();
        activity2.tick();
        fakeRaw.tickEnd();

        // At end of tick 1, poll could not read segment 22 yet
        assert(!activityStore2.resolved(), "integration: activityStore not yet resolved on tick 1 of deploy");

        // Tick 2 of new global:
        // Segment 22 is now active and populated from storage; poll(onRestore) runs!
        fakeRaw.tickStart();
        Game.time++;
        planStore2.activate();
        activity2.recordCpu(actId, 0.3);
        energyFlow2.tick();
        activity2.tick();
        fakeRaw.tickEnd();

        // Verify restoration after deploy
        assert(activityStore2.resolved(), "integration: activityStore resolved on tick 2 of deploy");
        assert(activityStore2.status().outcome === "restored", "integration: activityStore outcome is 'restored'");

        const restoredAct = activity2.get(actId);
        assert(restoredAct !== null, "integration: activity loot:W1N1 is present in heap after deploy restore");
        assert(restoredAct.openedAt === openedTick, "integration: restored activity openedAt preserved from before deploy (got " +
            restoredAct.openedAt + ", expected " + openedTick + ")");
        assert(restoredAct.cost.spawn === 300, "integration: restored activity spawn cost preserved from before deploy (got " +
            restoredAct.cost.spawn + ", expected 300)");
        assert(restoredAct.value === 500, "integration: restored activity value preserved from before deploy (got " +
            restoredAct.value + ", expected 500)");
        assert(restoredAct.life.cost >= 300, "integration: restored activity life cost includes spawn cost");
        assert(restoredAct.life.roi !== null && restoredAct.life.roi > 0, "integration: restored activity life ROI is positive");

    } finally {
        for (const mod of modulesToRestore) {
            if (mod.entry) require.cache[mod.file] = mod.entry;
            else delete require.cache[mod.file];
        }
        global.Game = saved.game;
        global.Memory = saved.memory;
        global.RawMemory = saved.rawMemory;
    }
};
