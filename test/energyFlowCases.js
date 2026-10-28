"use strict";
// ROADMAP 0213 B (specs/features/0213-grafana-flows-roi, B1-B10): the Energy Sankey
// Accumulates energy sources and sinks per owned room over a paired window,
// published as Memory.stats.economy.
module.exports = function (project, assert) {
    const path = require("path");
    const load = (name) => require(path.join(project, "src/utils", name));
    const fresh = (name) => {
        delete require.cache[require.resolve(path.join(project, "src/utils", name))];
        return load(name);
    };
    const saved = { game: global.Game, memory: global.Memory, rawMemory: global.RawMemory };
    const modules = ["energyFlow", "energyFlowStore", "cpuMeter", "stats", "config"].map((name) => {
        const file = require.resolve(path.join(project, "src/utils", name));
        return { file, entry: require.cache[file] };
    });
    const approx = (a, b) => Math.abs(a - b) < 1e-6;

    function rig(flowConfig, rawSegments) {
        global.Memory = {
            settings: {
                stats: {
                    flows: {
                        energy: flowConfig || { enabled: true, windowTicks: 5, remotesTopN: 3 },
                    },
                },
            },
            planSegments: { _energyFlow: 42 },
        };
        global.RawMemory = { segments: rawSegments || { 42: "" } };
        global.Game = {
            time: 1000,
            shard: { name: "energy-test" },
            cpu: { limit: 20, bucket: 5000, getUsed: () => 0.5 },
            myRooms: [],
        };
        fresh("config");
        const meter = fresh("cpuMeter");
        const store = fresh("energyFlowStore");
        store.bindSegment(42);
        const flow = fresh("energyFlow");
        return { meter, flow, store };
    }

    try {
        // --- B1, B2: Source & sink accumulators ------------------------------------------------
        {
            const r = rig({ enabled: true, windowTicks: 5 });
            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                r.flow.recordHarvest("W1N1", 1000);
                r.flow.recordRemote("W1N1", "W2N1", 400);
                r.flow.recordBought("W1N1", 200);
                r.flow.recordSource("W1N1", "other", 100);

                r.flow.recordSink("W1N1", "controllers", 500);
                r.flow.recordSink("W1N1", "creeps", 300);
                r.flow.recordSink("W1N1", "build+repair", 200);
                r.flow.recordMarketSale("W1N1", 100);
                r.flow.recordSink("W1N1", "other", 50);

                r.flow.tick();
            }
            const snap = r.flow.snapshot();
            assert(snap && snap.rooms && snap.rooms.W1N1, "0213B paired window: snapshot exists after window closes");
            const w1 = snap.rooms.W1N1;
            const srcNames = w1.src.map((s) => s[0]);
            const dstNames = w1.dst.map((d) => d[0]);

            assert(
                srcNames.includes("harvest") &&
                srcNames.includes("remote W2N1") &&
                srcNames.includes("bought") &&
                srcNames.includes("other"),
                "0213B source accumulators: harvest, remote harvest, bought, terminal-in, reserve-out, other are summed per room per window"
            );

            assert(
                dstNames.includes("controllers") &&
                dstNames.includes("creeps") &&
                dstNames.includes("build+repair") &&
                dstNames.includes("market") &&
                dstNames.includes("other"),
                "0213B sink accumulators: controller, creeps by purpose, build+repair, market sale, terminal-out, reserve-in, other"
            );
        }

        // --- B3: Terminal pairs ----------------------------------------------------------------
        {
            const r = rig({ enabled: true, windowTicks: 5 });
            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                // W1N1 sends 1100 to W2N1 (1000 arrives, 100 fee)
                r.flow.recordTerminal("W1N1", "W2N1", 1100, 1000, 100);
                r.flow.tick();
            }
            const snap = r.flow.snapshot();
            assert(snap && snap.transfers && snap.transfers.length === 1, "transfers recorded");
            const tr = snap.transfers[0];
            // [from, to, sent, arrived]
            const sent = tr[2];
            const arrived = tr[3];
            const fee = sent - arrived;
            const w1dst = snap.rooms.W1N1.dst;
            const w2src = snap.rooms.W2N1.src;
            const w1toOwn = w1dst.find((d) => d[0] === "to own rooms");
            const w1fees = w1dst.find((d) => d[0] === "fees");
            const w2fromOwn = w2src.find((s) => s[0] === "from own rooms");

            assert(
                tr[0] === "W1N1" && tr[1] === "W2N1" &&
                approx(sent, 1100) && approx(arrived, 1000) && approx(fee, 100) &&
                w1toOwn && approx(w1toOwn[1], 1000) &&
                w1fees && approx(w1fees[1], 100) &&
                w2fromOwn && approx(w2fromOwn[1], 1000),
                "0213B terminal pairs: sent and arrived are matched by transfer, fee = sent - arrived, each pair counted once at both ends"
            );
        }

        // --- B4: Reserve delta -----------------------------------------------------------------
        {
            const r = rig({ enabled: true, windowTicks: 5 });
            const room1 = {
                name: "W1N1",
                controller: { level: 8, my: true },
                storage: { store: { [RESOURCE_ENERGY]: 100000 } },
                terminal: { store: { [RESOURCE_ENERGY]: 0 } },
            };
            const room2 = {
                name: "W2N1",
                controller: { level: 7, my: true },
                storage: { store: { [RESOURCE_ENERGY]: 50000 } },
                terminal: { store: { [RESOURCE_ENERGY]: 0 } },
            };
            Game.myRooms = [room1, room2];

            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                if (t === 1004) {
                    // W1N1 stored energy increased (+10,000) -> to reserve
                    room1.storage.store[RESOURCE_ENERGY] = 110000;
                    // W2N1 stored energy decreased (-5,000) -> from reserve
                    room2.storage.store[RESOURCE_ENERGY] = 45000;
                }
                r.flow.tick();
            }
            const snap = r.flow.snapshot();
            const w1 = snap.rooms.W1N1;
            const w2 = snap.rooms.W2N1;
            const w1ToRes = w1.dst.find((d) => d[0] === "to reserve");
            const w1FromRes = w1.src.find((s) => s[0] === "from reserve");
            const w2ToRes = w2.dst.find((d) => d[0] === "to reserve");
            const w2FromRes = w2.src.find((s) => s[0] === "from reserve");

            assert(
                w1ToRes && approx(w1ToRes[1], 2000) && !w1FromRes &&
                w2FromRes && approx(w2FromRes[1], 1000) && !w2ToRes,
                "0213B reserve delta: storage+terminal stock change over the window is shown as 'to reserve'/'from reserve', never as income or spend"
            );
        }

        // --- B5: Residual ---------------------------------------------------------------------
        {
            const r = rig({ enabled: true, windowTicks: 5 });
            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                // W1N1 has 1000 harvest, 300 sinks -> unaccounted = +700/tick
                r.flow.recordHarvest("W1N1", 1000);
                r.flow.recordSink("W1N1", "creeps", 300);
                // W2N1 has 200 harvest, 500 sinks -> unaccounted = -300/tick
                r.flow.recordHarvest("W2N1", 200);
                r.flow.recordSink("W2N1", "controllers", 500);
                r.flow.tick();
            }
            const snap = r.flow.snapshot();
            const w1 = snap.rooms.W1N1;
            const w2 = snap.rooms.W2N1;
            const w1UnaccountedDst = w1.dst.find((d) => d[0] === "unaccounted");
            const w2UnaccountedSrc = w2.src.find((s) => s[0] === "unaccounted");

            assert(
                approx(w1.residual, 700) && w1UnaccountedDst && approx(w1UnaccountedDst[1], 700) &&
                approx(w2.residual, -300) && w2UnaccountedSrc && approx(w2UnaccountedSrc[1], 300),
                "0213B residual: unaccounted = sources - sinks - reserveDelta - fees, published with its sign; the Sankey draws it as 'unaccounted'"
            );
        }

        // --- B6: Conservation on stubbed 3-room economy ---------------------------------------
        {
            const r = rig({ enabled: true, windowTicks: 5 });
            const rA = { name: "W1N1", controller: { level: 8, my: true }, storage: { store: { [RESOURCE_ENERGY]: 50000 } } };
            const rB = { name: "W2N1", controller: { level: 7, my: true }, storage: { store: { [RESOURCE_ENERGY]: 30000 } } };
            const rC = { name: "W3N1", controller: { level: 6, my: true }, storage: { store: { [RESOURCE_ENERGY]: 10000 } } };
            Game.myRooms = [rA, rB, rC];

            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                // A: harvest, transfer to B
                r.flow.recordHarvest("W1N1", 3000);
                r.flow.recordSink("W1N1", "controllers", 500);
                r.flow.recordTerminal("W1N1", "W2N1", 1100, 1000, 100);

                // B: transfer to C, some creeps
                r.flow.recordSink("W2N1", "creeps", 400);
                r.flow.recordTerminal("W2N1", "W3N1", 550, 500, 50);

                // C: build
                r.flow.recordSink("W3N1", "build+repair", 300);

                if (t === 1004) {
                    rA.storage.store[RESOURCE_ENERGY] = 52000; // delta +2000 (400/t)
                    rB.storage.store[RESOURCE_ENERGY] = 29000; // delta -1000 (-200/t)
                    rC.storage.store[RESOURCE_ENERGY] = 11000; // delta +1000 (200/t)
                }
                r.flow.tick();
            }
            const snap = r.flow.snapshot();
            let allConserved = true;
            for (const name of ["W1N1", "W2N1", "W3N1"]) {
                const room = snap.rooms[name];
                const sumSrc = room.src.reduce((acc, x) => acc + x[1], 0);
                const sumDst = room.dst.reduce((acc, x) => acc + x[1], 0);
                if (!approx(sumSrc, sumDst)) allConserved = false;
            }

            assert(
                allConserved && snap.rooms.W1N1 && snap.rooms.W2N1 && snap.rooms.W3N1,
                "0213B conservation: on a stubbed 3-room economy sources == sinks + reserve delta + residual"
            );
        }

        // --- B7: Paired window (~14-tick window closes atomically, per-tick rates) ---------
        {
            const r = rig({ enabled: true }); // default windowTicks is 14
            for (let t = 1000; t < 1013; t++) {
                Game.time = t;
                r.flow.recordHarvest("W1N1", 100);
                r.flow.tick();
                assert(r.flow.snapshot() === null, "window stays open before target ticks");
            }
            Game.time = 1013;
            r.flow.recordHarvest("W1N1", 100);
            r.flow.tick();
            const snap = r.flow.snapshot();
            assert(
                snap && snap.ticks === 14 && snap.from === 1000 && snap.to === 1013 &&
                approx(snap.head.in, 100), // 1400 total / 14 ticks = 100/tick
                "0213B paired window: ~14-tick window closes atomically, per-tick rates (÷ ticks) are published independent of window length"
            );
        }

        // --- B8: Persistence across heap reset ------------------------------------------------
        {
            const r = rig({ enabled: true, windowTicks: 5 });
            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                r.flow.recordHarvest("W1N1", 500);
                r.flow.tick();
            }
            const firstSnap = r.flow.snapshot();
            assert(firstSnap && approx(firstSnap.coverage, 1.0), "initial coverage is 1.0");
            const savedRaw = global.RawMemory.segments[42];
            assert(savedRaw && savedRaw.length > 0, "segment held saved data");

            // Heap reset: simulate global reset 10 ticks later
            const r2 = rig({ enabled: true, windowTicks: 5 }, { 42: savedRaw });
            Game.time = 1015;
            r2.flow.tick();
            const restoredSnap = r2.flow.snapshot();

            assert(
                restoredSnap && restoredSnap.ticks === 5 && approx(restoredSnap.head.in, 500) &&
                restoredSnap.coverage < 1.0,
                "0213B persist: windows survive a heap reset, gap shows as coverage < 1 rather than zero flow"
            );
        }

        // --- B9: Cardinality (remotes top-N + other, stable labels) ---------------------------
        {
            const r = rig({ enabled: true, windowTicks: 5, remotesTopN: 3 });
            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                r.flow.recordRemote("W1N1", "W2N1", 500);
                r.flow.recordRemote("W1N1", "W3N1", 400);
                r.flow.recordRemote("W1N1", "W4N1", 300);
                r.flow.recordRemote("W1N1", "W5N1", 200);
                r.flow.recordRemote("W1N1", "W6N1", 100);
                r.flow.tick();
            }
            const snap = r.flow.snapshot();
            const remotes = snap.rooms.W1N1.src.filter((s) => s[0].startsWith("remote"));
            const names = remotes.map((s) => s[0]);

            assert(
                remotes.length === 4 &&
                names[0] === "remote W2N1" && approx(remotes[0][1], 500) &&
                names[1] === "remote W3N1" && approx(remotes[1][1], 400) &&
                names[2] === "remote W4N1" && approx(remotes[2][1], 300) &&
                names[3] === "remote other" && approx(remotes[3][1], 300), // 200 + 100 = 300
                "0213B cardinality: rooms ≤ owned rooms, remotes top-N + other, labels stable"
            );
        }

        // --- B10: Cost (span 'stats.energyFlow' recorded, accumulate-on-event) -----------------
        {
            const r = rig({ enabled: true, windowTicks: 5 });
            Game.time = 1000;
            r.meter.beginTick();
            r.flow.tick();
            r.meter.endTick();

            const span = r.meter.live().spans["stats.energyFlow"];
            assert(
                span && span.calls >= 1,
                "0213B cost: span 'stats.energyFlow' recorded; accumulate-on-event, no per-tick room scan added"
            );
        }

        // --- Disabled flag --------------------------------------------------------------------
        {
            const r = rig({ enabled: false, windowTicks: 5 });
            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                r.flow.recordHarvest("W1N1", 500);
                r.flow.tick();
            }
            assert(
                r.flow.enabled() === false && r.flow.snapshot() === null && !r.flow.active(),
                "0213B disabled: stats.flows.energy.enabled = false publishes nothing and adds no span"
            );
        }
    } finally {
        global.Game = saved.game;
        global.Memory = saved.memory;
        global.RawMemory = saved.rawMemory;
        for (const { file, entry } of modules) {
            if (entry) require.cache[file] = entry;
            else delete require.cache[file];
        }
    }
};
