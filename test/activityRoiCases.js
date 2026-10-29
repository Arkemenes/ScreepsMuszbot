"use strict";
// ROADMAP 0213 C (specs/features/0213-grafana-flows-roi, C1-C10): Activity ROI
// Tracks loot/remote/helper/home activity costs, delivery returns, market valuation,
// window & lifetime ROI, closed activity bounding, cardinality slots, and segment persistence.
module.exports = function (project, assert) {
    const path = require("path");
    const load = (name) => require(path.join(project, "src/utils", name));
    const fresh = (name) => {
        delete require.cache[require.resolve(path.join(project, "src/utils", name))];
        return load(name);
    };
    const saved = { game: global.Game, memory: global.Memory, rawMemory: global.RawMemory };
    const modules = ["activity", "activityStore", "energyFlow", "cpuMeter", "stats", "config", "market"].map((name) => {
        const file = require.resolve(path.join(project, "src/utils", name));
        return { file, entry: require.cache[file] };
    });
    const approx = (a, b) => Math.abs(a - b) < 1e-4;

    function rig(roiConfig, rawSegments) {
        global.Memory = {
            settings: {
                stats: {
                    flows: {
                        roi: roiConfig || {
                            enabled: true,
                            windowTicks: 5,
                            topRunning: 2,
                            topClosed: 2,
                            closedMax: 3,
                            closeIdleTicks: 100,
                            cpuCredits: null,
                            persist: { enabled: true, segmentKey: "_activityRoi", maxBytes: 95000 },
                        },
                    },
                },
            },
            planSegments: { _activityRoi: 43 },
            stats: {},
            squads: { s1: { room: "W5N5" } },
        };
        global.RawMemory = { segments: rawSegments || { 43: "" } };
        global.Game = {
            time: 1000,
            shard: { name: "roi-test" },
            cpu: { limit: 20, bucket: 5000, getUsed: () => 0.5 },
            creeps: {},
            myRooms: [],
        };
        fresh("config");
        const meter = fresh("cpuMeter");
        const store = fresh("activityStore");
        store.bindSegment(43);
        const market = fresh("market");
        const flow = fresh("energyFlow");
        const act = fresh("activity");
        return { meter, store, market, flow, act };
    }

    try {
        // --- C1: activityId on spawned creeps ------------------------------------------------
        {
            const r = rig();
            const idLoot = r.act.idForCreep({ role: "looter", targetRoom: "W16N40", lootId: "loot42" }, "W1N1");
            const idRemote = r.act.idForCreep({ role: "remoteMiner", targetRoom: "W7N42" }, "W1N1");
            const idHelper = r.act.idForCreep({ role: "helper", home: "W2N2", mother: "W1N1" }, "W1N1");
            const idHome = r.act.idForCreep({ role: "miner" }, "W1N1");
            const idExisting = r.act.idForCreep({ role: "looter", activityId: "custom:act1" }, "W1N1");

            assert(
                idLoot === "loot:W16N40" &&
                idRemote === "remote:W1N1:W7N42" &&
                idHelper === "helper:W1N1:W2N2" &&
                idHome === "home:W1N1:miner" &&
                idExisting === "custom:act1",
                "0213C activityId: creeps spawned for loot/remote/helper/home purpose get memory.activityId, stable for the activity's life"
            );
        }

        // --- C2: Costs accrual: spawn, renew and boost -----------------------------------------
        {
            const r = rig();
            r.market.snapshot = () => ({
                tick: 1000,
                resources: {
                    [RESOURCE_ENERGY]: { sellPrice: 0.05 },
                    [RESOURCE_CATALYZED_GHODIUM_ALKALIDE]: { sellPrice: 10.0 },
                },
            });

            const actId = "loot:W16N40";
            // 1. Spawn body cost: [WORK, CARRY, MOVE] = 100 + 50 + 50 = 200 energy. At 0.05 = 10 credits
            r.act.recordSpawn(actId, [WORK, CARRY, MOVE]);
            // 2. Renew cost: 50 energy. At 0.05 = 2.5 credits
            r.act.recordRenew(actId, 50);
            // 3. Boost cost: 2 parts boosted with XGH2O (2*20 energy + 2*30 minerals = 40*0.05 + 60*10 = 2 + 600 = 602 credits)
            r.act.recordBoost(actId, RESOURCE_CATALYZED_GHODIUM_ALKALIDE, 2, 40);

            const a = r.act.get(actId);
            assert(a, "activity exists after costs recorded");
            const expectedSpawn = 200 * 0.05;
            const expectedRenew = 50 * 0.05;
            const expectedBoost = (40 * 0.05) + (60 * 10);
            assert(
                approx(a.cost.spawn, expectedSpawn) &&
                approx(a.cost.renew, expectedRenew) &&
                approx(a.cost.boost, expectedBoost),
                "0213C costs: spawn, renew and boost cost accrue to the activity of the creep"
            );
        }

        // --- C3: Deliveries credit at home room once, never at pickup and drop -----------------
        {
            const r = rig();
            r.market.snapshot = () => ({
                tick: 1000,
                resources: {
                    [RESOURCE_ENERGY]: { sellPrice: 0.05 },
                },
            });

            if (!global.Creep) global.Creep = class Creep {};
            Creep.prototype.transfer = function () { return OK; };
            r.act.installHooks();

            const actId = "loot:W16N40";
            r.act.open(actId, { kind: "loot", room: "W16N40", home: "W1N1" });

            const targetStorageHome = {
                structureType: STRUCTURE_STORAGE,
                room: { name: "W1N1" },
                store: { getFreeCapacity: () => 5000 },
            };
            const targetStorageRemote = {
                structureType: STRUCTURE_STORAGE,
                room: { name: "W16N40" },
                store: { getFreeCapacity: () => 5000 },
            };
            const targetExtensionHome = {
                structureType: STRUCTURE_EXTENSION,
                room: { name: "W1N1" },
                store: { getFreeCapacity: () => 50 },
            };

            const creep = Object.assign(new Creep(), {
                id: "c1",
                memory: { activityId: actId, home: "W1N1" },
                store: { [RESOURCE_ENERGY]: 200 },
            });

            // 1. Delivery at remote room: NOT credited
            creep.transfer(targetStorageRemote, RESOURCE_ENERGY, 100);
            let a = r.act.get(actId);
            assert((a.gain[RESOURCE_ENERGY] || 0) === 0, "delivery outside home room is not credited");

            // 1b. Refilling an extension in the home room is not a deposit: NOT credited
            creep.transfer(targetExtensionHome, RESOURCE_ENERGY, 50);
            a = r.act.get(actId);
            assert((a.gain[RESOURCE_ENERGY] || 0) === 0, "0213C deliveries: refilling a home extension is not credited (only storage/terminal deposits)");

            // 2. Delivery at home room: credited once
            creep.transfer(targetStorageHome, RESOURCE_ENERGY, 100);
            a = r.act.get(actId);
            assert(a.gain[RESOURCE_ENERGY] === 100, "delivery at home room credited 100 energy");

            // 3. Repeated transfer in the same tick: must be idempotent, NOT credited twice
            creep.transfer(targetStorageHome, RESOURCE_ENERGY, 100);
            a = r.act.get(actId);
            assert(a.gain[RESOURCE_ENERGY] === 100, "repeated delivery in same tick is idempotent (credited only once)");

            // 4. Advance tick: new delivery credits properly
            Game.time = 1001;
            creep.transfer(targetStorageHome, RESOURCE_ENERGY, 100);
            a = r.act.get(actId);
            assert(a.gain[RESOURCE_ENERGY] === 200, "delivery on next tick credited");

            assert(
                a.gain[RESOURCE_ENERGY] === 200,
                "0213C deliveries: a delivery event credits the activity once, at the home room, never at pickup and drop"
            );

            // 5. Home-role creeps have no memory.home: the home room comes from the activity id
            const hActId = "home:W1N1:hauler";
            r.act.open(hActId, { kind: "home:hauler", room: "W1N1", home: "W1N1" });
            const hauler = Object.assign(new Creep(), { id: "h1", memory: { activityId: hActId }, store: { [RESOURCE_ENERGY]: 100 } });
            Game.time = 1002;
            hauler.transfer(targetStorageHome, RESOURCE_ENERGY, 100);
            assert(r.act.get(hActId).gain[RESOURCE_ENERGY] === 100, "0213C deliveries: a home-role creep without memory.home is credited through its activity id");
        }

        // --- C4: Valuation and unpriced resources flagged and excluded from net ---------------
        {
            const r = rig();
            r.market.snapshot = () => ({
                tick: 1000,
                resources: {
                    [RESOURCE_ENERGY]: { sellPrice: 0.05 },
                    // "unobtanium" has no price in snapshot
                },
            });

            const actId = "loot:W16N40";
            r.act.open(actId, { kind: "loot", room: "W16N40", home: "W1N1" });
            r.act.recordCost(actId, "spawn", 50); // cost = 50 credits

            // Deliver 1000 energy @ 0.05 = 50 credits
            r.act.recordDelivery(actId, RESOURCE_ENERGY, 1000, "W1N1");
            // Deliver 50 unobtanium (unpriced)
            r.act.recordDelivery(actId, "unobtanium", 50, "W1N1");

            const a = r.act.get(actId);
            assert(approx(a.value, 50), "priced energy adds 50 credits to value");
            assert(a.unpriced.includes("unobtanium"), "unpriced resource is flagged in unpriced list");

            // Net is value - cost = 50 - 50 = 0. Unobtanium is excluded from net (not valued at 0 silently as revenue)
            const metrics = r.act.computeMetrics(a.cost, a.value, a.unpriced);
            assert(approx(metrics.net, 0), "net value excludes unpriced resources");
            assert(
                a.unpriced.includes("unobtanium") && approx(metrics.value, 50) && approx(metrics.net, 0),
                "0213C valuation: resources are valued by the market snapshot, unpriced resources are flagged and excluded from net, not valued at 0 silently"
            );
        }

        // --- C5: Raw CPU per activity and optional credits conversion -------------------------
        {
            // First without cpuCredits (default: null)
            const r1 = rig();
            const actId = "remote:W1N1:W7N42";
            r1.act.open(actId, { kind: "remote", room: "W7N42", home: "W1N1" });
            r1.act.recordCost(actId, "spawn", 100);
            r1.act.recordCpu(actId, 2.5); // 2.5 raw CPU

            let a = r1.act.get(actId);
            let m = r1.act.computeMetrics(a.cost, 150, a.unpriced);
            assert(approx(m.cpu, 2.5), "raw cpu is recorded as 2.5");
            assert(approx(m.cost, 100), "without cpuCredits, cost remains 100 credits");
            assert(approx(m.roi, 0.5), "roi is (150 - 100) / 100 = 0.5");

            // Now with cpuCredits = 10 (10 credits per CPU)
            const r2 = rig({ enabled: true, cpuCredits: 10, windowTicks: 5 });
            r2.act.open(actId, { kind: "remote", room: "W7N42", home: "W1N1" });
            r2.act.recordCost(actId, "spawn", 100);
            r2.act.recordCpu(actId, 2.5); // 2.5 raw CPU * 10 = 25 credits

            a = r2.act.get(actId);
            m = r2.act.computeMetrics(a.cost, 150, a.unpriced);
            assert(approx(m.cpu, 2.5), "raw cpu is still 2.5");
            assert(approx(m.cost, 125), "with cpuCredits=10, cost is 100 + 25 = 125 credits");
            assert(approx(m.roi, (150 - 125) / 125), "roi is (150 - 125) / 125 = 0.2");

            assert(
                approx(m.cost, 125),
                "0213C cpu: raw CPU is attributed per activity; credits conversion only when stats.flows.roi.cpuCredits is set"
            );
        }

        // --- C6: Window and lifetime ROI, null when cost is 0 ----------------------------------
        {
            const r = rig({ enabled: true, windowTicks: 3 });
            r.market.snapshot = () => ({
                tick: 1000,
                resources: { [RESOURCE_ENERGY]: { sellPrice: 1.0 } },
            });

            const actId = "loot:W16N40";
            r.act.open(actId, { kind: "loot", room: "W16N40", home: "W1N1" });

            // Zero cost: roi must be null
            r.act.recordDelivery(actId, RESOURCE_ENERGY, 100, "W1N1"); // value = 100, cost = 0
            let a = r.act.get(actId);
            let m0 = r.act.computeMetrics(a.cost, a.value, a.unpriced);
            assert(m0.roi === null, "roi is null when cost is 0");

            // Now add cost = 50 -> roi = (100 - 50) / 50 = 1.0 (+100%)
            r.act.recordCost(actId, "spawn", 50);
            Game.time = 1000; r.act.tick();
            Game.time = 1001; r.act.tick();
            Game.time = 1002; r.act.tick(); // window closes at 3 ticks

            a = r.act.get(actId);
            assert(approx(a.win.roi, 1.0), "window roi is 1.0");
            assert(approx(a.life.roi, 1.0), "lifetime roi is 1.0");

            // In second window: deliver 50 more (value delta 50, cost delta 0)
            Game.time = 1003;
            r.act.recordDelivery(actId, RESOURCE_ENERGY, 50, "W1N1");
            r.act.tick();
            Game.time = 1004; r.act.tick();
            Game.time = 1005; r.act.tick(); // second window closes

            a = r.act.get(actId);
            // Window 2: cost delta was 0, so win.roi is null
            assert(a.win.roi === null, "window 2 roi is null with 0 cost in window");
            // Lifetime: total value 150, total cost 50 -> roi = (150 - 50) / 50 = 2.0
            assert(approx(a.life.roi, 2.0), "lifetime roi accumulated to 2.0");

            assert(
                approx(a.life.roi, 2.0) && a.win.roi === null && m0.roi === null,
                "0213C window and lifetime: both published; roi = (value - cost) / cost, null when cost is 0"
            );
        }

        // --- C7: Closed activities: bounded segment, oldest dropped, never running -------------
        {
            const r = rig({ enabled: true, closedMax: 3 });
            // Create 2 running activities
            r.act.open("run:1", { kind: "loot" });
            r.act.open("run:2", { kind: "remote" });

            // Create and close 5 activities
            for (let i = 1; i <= 5; i++) {
                const id = "close:" + i;
                r.act.open(id, { kind: "loot" });
                r.act.close(id);
            }

            const closed = r.act.closed();
            const running = r.act.running();

            assert(closed.length === 3, "closed activities bounded at closedMax = 3");
            assert(closed[0].id === "close:3" && closed[1].id === "close:4" && closed[2].id === "close:5", "oldest closed (close:1, close:2) dropped first");
            assert(running["run:1"] && running["run:2"], "running activities are NEVER dropped");

            assert(
                closed.length === 3 && running["run:1"] && running["run:2"],
                "0213C closed activities: kept in a bounded segment, oldest dropped first, never the running ones"
            );
        }

        // --- C8: Cardinality slots: top-N running + top-N closed + other -----------------------
        {
            const r = rig({ enabled: true, topRunning: 2, topClosed: 2, closedMax: 10 });
            // Create 3 running activities with varying values
            r.act.open("r:1", { kind: "loot", room: "W1" });
            r.act.recordCost("r:1", "spawn", 100);
            r.act.open("r:2", { kind: "loot", room: "W2" });
            r.act.recordCost("r:2", "spawn", 300);
            r.act.open("r:3", { kind: "loot", room: "W3" });
            r.act.recordCost("r:3", "spawn", 200);

            // Create 3 closed activities
            r.act.open("c:1", { kind: "remote", room: "W4" });
            r.act.recordCost("c:1", "spawn", 50);
            r.act.close("c:1");
            r.act.open("c:2", { kind: "remote", room: "W5" });
            r.act.recordCost("c:2", "spawn", 250);
            r.act.close("c:2");
            r.act.open("c:3", { kind: "remote", room: "W6" });
            r.act.recordCost("c:3", "spawn", 150);
            r.act.close("c:3");

            r.act.publish();
            const snap = r.act.snapshot();
            assert(snap, "published snapshot exists");
            assert(snap.running.length === 2, "topRunning is capped at 2");
            assert(snap.running[0].slot === 1 && snap.running[0].id === "r:2", "top running 1 is r:2 (cost 300)");
            assert(snap.running[1].slot === 2 && snap.running[1].id === "r:3", "top running 2 is r:3 (cost 200)");

            assert(snap.closed.length === 2, "topClosed is capped at 2");
            assert(snap.closed[0].slot === 1 && snap.closed[0].id === "c:2", "top closed 1 is c:2 (cost 250)");
            assert(snap.closed[1].slot === 2 && snap.closed[1].id === "c:3", "top closed 2 is c:3 (cost 150)");

            assert(snap.other, "other remainder slot exists");
            // excess running: r:1 (cost 100); excess closed: c:1 (cost 50) -> other.life.cost = 150
            assert(approx(snap.other.life.cost, 150), "other life cost aggregates excess activities (100 + 50 = 150)");

            assert(
                snap.running.length === 2 && snap.closed.length === 2 && approx(snap.other.life.cost, 150),
                "0213C cardinality: top-N running + top-N closed + other, slot ids stable; no label churn per activityId"
            );
        }

        // --- C9b: the store stays active after its restore resolved (planStore keeps the segment bound) ---
        {
            const r = rig();
            Game.time = 1000;
            r.act.tick(); // polls the (empty) segment: restore resolves
            assert(r.store.resolved(), "0213C persist: the empty segment resolves the restore");
            assert(r.store.wantsActive() === true,
                "0213C persist: wantsActive stays true after the restore resolved (else planStore unbinds the segment and no save can ever run)");
        }

        // --- C9: Persist across heap reset and global reset ------------------------------------
        {
            const r = rig({ enabled: true, windowTicks: 2, closedMax: 5 });
            r.act.open("run:p1", { kind: "loot", room: "W16N40", home: "W1N1" });
            r.act.recordCost("run:p1", "spawn", 250);
            r.act.open("close:p2", { kind: "remote", room: "W7N42", home: "W1N1" });
            r.act.recordCost("close:p2", "spawn", 150);
            r.act.close("close:p2");

            // Tick to trigger window close and persist save
            Game.time = 1000; r.act.tick();
            Game.time = 1001; r.act.tick();

            const segRaw = global.RawMemory.segments[43];
            assert(typeof segRaw === "string" && segRaw.length > 0, "segment held saved activity data");

            // Heap reset: simulate global reset with newly hydrated modules and preserved segment
            const r2 = rig({ enabled: true, windowTicks: 2, closedMax: 5 }, { 43: segRaw });
            Game.time = 1010;
            r2.act.tick();

            const restoredRunning = r2.act.running();
            const restoredClosed = r2.act.closed();
            assert(restoredRunning["run:p1"], "run:p1 restored from segment");
            assert(approx(restoredRunning["run:p1"].cost.spawn, 250), "run:p1 cost preserved");
            assert(restoredClosed.some((c) => c.id === "close:p2"), "close:p2 restored from segment");

            assert(
                restoredRunning["run:p1"] && restoredClosed.some((c) => c.id === "close:p2"),
                "0213C persist: activities survive heap reset and global reset"
            );
        }

        // --- C10: Cost span stats.activityRoi recorded & disabled flag -------------------------
        {
            // 1. With enabled: true, running under span records stats.activityRoi
            const r = rig({ enabled: true, windowTicks: 5 });
            r.meter.beginTick();
            r.meter.span("stats.activityRoi", () => r.act.tick());
            r.meter.endTick();

            const span = r.meter.live().spans["stats.activityRoi"];
            assert(
                span && span.calls >= 1,
                "0213C cost: span 'stats.activityRoi' recorded"
            );

            // 2. Disabled flag: publishes nothing and cleans Memory.stats.activities
            const rDisabled = rig({ enabled: false });
            rDisabled.act.tick();
            assert(rDisabled.act.snapshot() === null, "disabled activity module produces null snapshot");
            assert(global.Memory.stats.activities === undefined, "disabled activity module removes Memory.stats.activities");
        }
    } finally {
        global.Game = saved.game;
        global.Memory = saved.memory;
        global.RawMemory = saved.rawMemory;
        modules.forEach(({ file, entry }) => {
            if (entry) require.cache[file] = entry;
            else delete require.cache[file];
        });
    }
};
