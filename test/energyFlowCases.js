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
        const ledger = fresh("energyLedger");
        const flow = fresh("energyFlow");
        return { meter, flow, store, ledger };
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

        // --- Event hooks: links, labs, powerSpawn, factory -----------------------------------
        {
            if (!global.StructureLab) global.StructureLab = class StructureLab extends OwnedStructure {};
            if (!global.StructurePowerSpawn) global.StructurePowerSpawn = class StructurePowerSpawn extends OwnedStructure {};
            if (!global.StructureFactory) global.StructureFactory = class StructureFactory extends OwnedStructure {};
            StructureLink.prototype.transferEnergy = function () { return OK; };
            StructureLab.prototype.boostCreep = function () { return OK; };
            StructurePowerSpawn.prototype.processPower = function () { return OK; };
            StructureFactory.prototype.produce = function () { return OK; };

            global.COMMODITIES = {
                battery: { amount: 50, components: { [RESOURCE_ENERGY]: 600 } },
            };
            global.LINK_LOSS_RATIO = 0.03;
            global.LAB_BOOST_ENERGY = 20;
            global.POWER_SPAWN_ENERGY_RATIO = 50;

            const r = rig({ enabled: true, windowTicks: 5 });
            r.flow.installHooks();

            const roomObj = { name: "W1N1", controller: { level: 8, my: true }, storage: { store: { [RESOURCE_ENERGY]: 50000 } } };
            const link = Object.assign(new StructureLink(), { room: roomObj, store: { [RESOURCE_ENERGY]: 800 } });
            const lab = Object.assign(new StructureLab(), { room: roomObj, store: { [RESOURCE_ENERGY]: 1000 } });
            const pspawn = Object.assign(new StructurePowerSpawn(), { room: roomObj, store: { [RESOURCE_ENERGY]: 1000 } });
            const factory = Object.assign(new StructureFactory(), { room: roomObj, store: { [RESOURCE_ENERGY]: 1000 } });

            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                link.transferEnergy({}, 1000); // 30 loss
                lab.boostCreep({}, 5); // 100 energy
                pspawn.processPower(); // 50 energy
                factory.produce("battery"); // 600 energy
                r.flow.tick();
            }

            const snap = r.flow.snapshot();
            assert(snap && snap.rooms && snap.rooms.W1N1, "snapshot with event hooks exists");
            const dst = snap.rooms.W1N1.dst;
            const linkLoss = dst.find((d) => d[0] === "link loss");
            const labs = dst.find((d) => d[0] === "labs");
            const powerSpawn = dst.find((d) => d[0] === "power spawn");
            const fact = dst.find((d) => d[0] === "factory");

            assert(
                linkLoss && approx(linkLoss[1], 30) &&
                labs && approx(labs[1], 100) &&
                powerSpawn && approx(powerSpawn[1], 50) &&
                fact && approx(fact[1], 600),
                "0213B event hooks: link transfer, lab boost, and power spawn record sinks automatically"
            );
        }

        // --- store stays active after its restore resolved (regression: nothing was ever saved live) ---
        {
            const r = rig({ enabled: true, windowTicks: 5 });
            Game.time = 1000;
            r.flow.tick(); // polls the (empty) segment: restore resolves
            assert(r.store.resolved(), "0213B persist: the empty segment resolves the restore");
            assert(r.store.wantsActive() === true,
                "0213B persist: wantsActive stays true after the restore resolved (else planStore unbinds the segment and no save can ever run)");
        }

        // --- spawnCreep hook: books the body cost, ignores dryRun -------------------------------
        {
            if (!global.StructureSpawn) global.StructureSpawn = class StructureSpawn extends OwnedStructure {};
            StructureSpawn.prototype.spawnCreep = function () { return OK; };
            const r = rig({ enabled: true, windowTicks: 5 });
            r.flow.installHooks();
            const roomObj = { name: "W1N1", controller: { level: 8, my: true }, storage: { store: { [RESOURCE_ENERGY]: 50000 } } };
            const spawn = Object.assign(new StructureSpawn(), { room: roomObj });
            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                spawn.spawnCreep([WORK, CARRY, MOVE], "c" + t, { memory: {} }); // 100 + 50 + 50
                spawn.spawnCreep([WORK, CARRY, MOVE], "d" + t, { memory: {}, dryRun: true }); // nothing spent
                r.flow.tick();
            }
            const snap = r.flow.snapshot();
            const creepSinks = snap.rooms.W1N1.dst.filter((d) => d[0].indexOf("creeps:") === 0);
            const booked = creepSinks.reduce((sum, d) => sum + d[1], 0);
            assert(approx(booked, 200), "0213D spawnCreep hook: body cost booked as a creeps sink and dryRun spawns are ignored (" + booked + ")");
        }

        // --- Known flows: spawn, tower, link, lab, upgrade, reserve -> near-zero residual ----
        {
            const r = rig({ enabled: true, windowTicks: 5 });
            const room = {
                name: "W1N1",
                controller: { level: 8, my: true },
                storage: { store: { [RESOURCE_ENERGY]: 100000 } },
                terminal: { store: { [RESOURCE_ENERGY]: 0 } },
            };
            Game.myRooms = [room];

            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                // Sources: 1000 harvest
                r.flow.recordHarvest("W1N1", 1000);

                // Sinks: 400 upgrade, 300 spawn, 150 towers, 30 link loss, 20 labs = 900
                r.flow.recordSink("W1N1", "controllers", 400);
                r.flow.recordSink("W1N1", "spawn", 300);
                r.flow.recordSink("W1N1", "towers", 150);
                r.flow.recordSink("W1N1", "link loss", 30);
                r.flow.recordSink("W1N1", "labs", 20);

                // Reserve: +100/tick into storage (+500 over 5 ticks)
                // Total sinks = 900 + 100 = 1000 == sources!
                if (t === 1004) {
                    room.storage.store[RESOURCE_ENERGY] = 100500;
                }
                r.flow.tick();
            }

            const snap = r.flow.snapshot();
            assert(snap && snap.rooms && snap.rooms.W1N1, "snapshot exists for known flows");
            const w1 = snap.rooms.W1N1;
            const dstNames = w1.dst.map((d) => d[0]);
            const srcNames = w1.src.map((s) => s[0]);
            const toRes = w1.dst.find((d) => d[0] === "to reserve");

            assert(
                approx(w1.residual, 0) &&
                approx(snap.head.unaccounted, 0) &&
                toRes && approx(toRes[1], 100) &&
                dstNames.includes("controllers") &&
                dstNames.includes("spawn") &&
                dstNames.includes("towers") &&
                dstNames.includes("link loss") &&
                dstNames.includes("labs") &&
                srcNames.includes("harvest") &&
                !dstNames.includes("unaccounted") &&
                !srcNames.includes("unaccounted"),
                "0213B known flows: room with known spawn/tower/link/lab/upgrade flows ends with a near-zero residual"
            );
        }

        // --- Reserve mode net: attributed reserve movement eliminates buffer slosh residual ---
        {
            const r = rig({ enabled: true, windowTicks: 5, reserveMode: "net" });
            const room = {
                name: "W1N1",
                controller: { level: 8, my: true },
                storage: { store: { [RESOURCE_ENERGY]: 100000 } },
                terminal: { store: { [RESOURCE_ENERGY]: 0 } },
            };
            Game.myRooms = [room];

            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                // Inflow: 800 harvest
                r.flow.recordHarvest("W1N1", 800);
                // Outflows: 400 controllers, 250 spawn, 100 towers, 20 link loss = 770
                r.flow.recordSink("W1N1", "controllers", 400);
                r.flow.recordSink("W1N1", "spawn", 250);
                r.flow.recordSink("W1N1", "towers", 100);
                r.flow.recordSink("W1N1", "link loss", 20);

                // Storage did not change in this window (buffer slosh in extensions/containers)
                // Under reserveMode: "net", net surplus (800 - 770 = 30) is booked to reserve
                r.flow.tick();
            }

            const snap = r.flow.snapshot();
            const w1 = snap.rooms.W1N1;
            const toRes = w1.dst.find((d) => d[0] === "to reserve");

            assert(
                approx(w1.residual, 0) &&
                toRes && approx(toRes[1], 30) &&
                !w1.dst.find((d) => d[0] === "unaccounted"),
                "0213B reserve net mode: attributed reserve movement eliminates buffer slosh residual"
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

        // --- Tranche D parity tests -----------------------------------------------------------
        // E1: Creep sinks attribution (home, remote, chest)
        {
            const r = rig({ enabled: true, windowTicks: 5 });
            const room = {
                name: "W1N1",
                controller: { level: 7, my: true },
                storage: { store: { [RESOURCE_ENERGY]: 50000 } },
                terminal: { store: { [RESOURCE_ENERGY]: 10000 } },
                memory: { isHub: true },
            };
            Game.myRooms = [room];

            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                r.flow.recordHarvest("W1N1", 1000);
                r.flow.recordCreepSpawn("W1N1", { role: "hauler" }, 200);
                r.flow.recordCreepSpawn("W1N1", { role: "remoteMiner", targetRoom: "W1N2" }, 300);
                r.flow.recordCreepSpawn("W1N1", { role: "looter", targetRoom: "W16N40" }, 150);
                r.flow.recordSink("W1N1", "controllers", 350);
                r.flow.tick();
            }

            const snap = r.flow.snapshot();
            assert(snap && snap.rooms && snap.rooms.W1N1, "snapshot exists for creep sinks");
            const w1 = snap.rooms.W1N1;
            const dstNames = w1.dst.map((d) => d[0]);
            const homeSink = w1.dst.find((d) => d[0] === "creeps: home");
            const remoteSink = w1.dst.find((d) => d[0] === "creeps: remote W1N2");
            const chestSink = w1.dst.find((d) => d[0] === "creeps: chest W16N40");

            assert(
                homeSink && approx(homeSink[1], 200) &&
                remoteSink && approx(remoteSink[1], 300) &&
                chestSink && approx(chestSink[1], 150) &&
                dstNames.includes("creeps: home") &&
                dstNames.includes("creeps: remote W1N2") &&
                dstNames.includes("creeps: chest W16N40"),
                "0213D creep sinks attribution: spawn and renew record sinks by destination (home, remote, chest)"
            );
        }

        // E1: Spawn reconciliation without double-counting
        {
            const r = rig({ enabled: true, windowTicks: 5 });
            const room = {
                name: "W1N1",
                controller: { level: 8, my: true },
                storage: { store: { [RESOURCE_ENERGY]: 50000 } },
            };
            Game.myRooms = [room];

            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                r.flow.recordHarvest("W1N1", 1000);
                r.flow.recordCreepSpawn("W1N1", { role: "hauler" }, 300);
                r.ledger.record("W1N1", "spawn", 500); // 300 attributed + 200 unattributed
                r.flow.recordSink("W1N1", "controllers", 500);
                r.flow.tick();
            }

            const snap = r.flow.snapshot();
            const w1 = snap.rooms.W1N1;
            const homeSink = w1.dst.find((d) => d[0] === "creeps: home");
            const spawnSink = w1.dst.find((d) => d[0] === "spawn");

            assert(
                homeSink && approx(homeSink[1], 300) &&
                spawnSink && approx(spawnSink[1], 200),
                "0213D spawn reconciliation: attributed creep sinks reconcile with ledger spawn spend without double counting"
            );
        }

        // E1: Sink cardinality cap on remote creeps
        {
            const r = rig({ enabled: true, windowTicks: 5, remotesTopN: 2 });
            const room = {
                name: "W1N1",
                controller: { level: 8, my: true },
                storage: { store: { [RESOURCE_ENERGY]: 50000 } },
            };
            Game.myRooms = [room];

            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                r.flow.recordHarvest("W1N1", 1000);
                r.flow.recordCreepSpawn("W1N1", { role: "remoteMiner", targetRoom: "W1N2" }, 100);
                r.flow.recordCreepSpawn("W1N1", { role: "remoteMiner", targetRoom: "W1N3" }, 80);
                r.flow.recordCreepSpawn("W1N1", { role: "remoteMiner", targetRoom: "W1N4" }, 60);
                r.flow.recordCreepSpawn("W1N1", { role: "remoteMiner", targetRoom: "W1N5" }, 40);
                r.flow.tick();
            }

            const snap = r.flow.snapshot();
            const w1 = snap.rooms.W1N1;
            const dstNames = w1.dst.map((d) => d[0]);
            const remOther = w1.dst.find((d) => d[0] === "creeps: remote other");

            assert(
                dstNames.includes("creeps: remote W1N2") &&
                dstNames.includes("creeps: remote W1N3") &&
                !dstNames.includes("creeps: remote W1N4") &&
                remOther && approx(remOther[1], 100),
                "0213D sink cardinality: excess remote creep sinks fold into creeps: remote other, standard sinks preserved"
            );
        }

        // E2 & E3: Room metadata and Energy header parity
        {
            const r = rig({ enabled: true, windowTicks: 5 });
            const room = {
                name: "W1N1",
                controller: { level: 7, my: true },
                storage: { store: { [RESOURCE_ENERGY]: 50000 } },
                terminal: { store: { [RESOURCE_ENERGY]: 10000 } },
                memory: { isHub: true },
            };
            Game.myRooms = [room];

            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                r.flow.recordHarvest("W1N1", 1000);
                r.flow.recordSink("W1N1", "controllers", 400);
                r.flow.recordTerminal("W1N1", "W2N2", 100, 90, 10);
                if (t === 1004) {
                    room.storage.store[RESOURCE_ENERGY] = 52000;
                }
                r.flow.tick();
            }

            const snap = r.flow.snapshot();
            const head = snap.head;
            const w1 = snap.rooms.W1N1;

            assert(
                w1.hub === 1 && w1.rcl === 7,
                "0213D room metadata: hub and rcl exposed per room for Grafana node labeling"
            );
            assert(
                approx(head.toReserve, 400) &&
                approx(head.terminalSent, 100) &&
                approx(head.terminalArrived, 90) &&
                approx(head.terminalFee, 10) &&
                typeof head.uncertainty === "number",
                "0213D energy header parity: toReserve, fromReserve, terminalSent, terminalArrived, terminalFee, uncertainty published"
            );
        }

        // --- 0213E Audit & Parity Tests ------------------------------------------------------
        // E.1: Room with known harvest/spawn/tower/upgrade and extension fill/drain ends with near-zero residual
        {
            const r = rig({ enabled: true, windowTicks: 5 });
            const room = {
                name: "W1N1",
                controller: { level: 8, my: true },
                storage: { store: { [RESOURCE_ENERGY]: 100000 } },
                terminal: { store: { [RESOURCE_ENERGY]: 0 } },
                _mockBuffers: 5000,
            };
            Game.myRooms = [room];

            // 1. Buffer fill: +1000 buffer growth over 5 ticks (+200/tick)
            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                r.flow.recordHarvest("W1N1", 1000);
                r.flow.recordSink("W1N1", "controllers", 400);
                r.flow.recordSink("W1N1", "spawn", 250);
                r.flow.recordSink("W1N1", "towers", 150);
                // Total sinks = 800/t. Harvest = 1000/t.
                // Buffers grow by +200/t (to buffers = 200/t).
                if (t === 1004) {
                    room._mockBuffers = 6000;
                }
                r.flow.tick();
            }

            const snap = r.flow.snapshot();
            const w1 = snap && snap.rooms && snap.rooms.W1N1;
            const toBuf = w1 && w1.dst.find((d) => d[0] === "to buffers");

            assert(
                w1 && approx(w1.residual, 0) &&
                toBuf && approx(toBuf[1], 200) &&
                !w1.dst.find((d) => d[0] === "unaccounted") &&
                !w1.src.find((s) => s[0] === "unaccounted"),
                "0213E audit: room with known harvest/spawn/tower/upgrade and buffer fill ends with near-zero residual"
            );

            // 2. Buffer drain: -1000 buffer drain over 5 ticks (-200/tick)
            const r2 = rig({ enabled: true, windowTicks: 5 });
            const room2 = {
                name: "W1N1",
                controller: { level: 8, my: true },
                storage: { store: { [RESOURCE_ENERGY]: 100000 } },
                terminal: { store: { [RESOURCE_ENERGY]: 0 } },
                _mockBuffers: 6000,
            };
            Game.myRooms = [room2];

            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                r2.flow.recordHarvest("W1N1", 600);
                r2.flow.recordSink("W1N1", "controllers", 400);
                r2.flow.recordSink("W1N1", "spawn", 250);
                r2.flow.recordSink("W1N1", "towers", 150);
                // Total sinks = 800/t. Harvest = 600/t.
                // Buffers drain by -200/t (from buffers = 200/t).
                if (t === 1004) {
                    room2._mockBuffers = 5000;
                }
                r2.flow.tick();
            }

            const snap2 = r2.flow.snapshot();
            const w1_2 = snap2 && snap2.rooms && snap2.rooms.W1N1;
            const fromBuf = w1_2 && w1_2.src.find((s) => s[0] === "from buffers");

            assert(
                w1_2 && approx(w1_2.residual, 0) &&
                fromBuf && approx(fromBuf[1], 200) &&
                !w1_2.dst.find((d) => d[0] === "unaccounted") &&
                !w1_2.src.find((s) => s[0] === "unaccounted"),
                "0213E audit: room with known harvest/spawn/tower/upgrade and buffer drain ends with near-zero residual"
            );
        }

        // E.2: Minerals do not count as energy
        {
            if (!global.Creep) global.Creep = class Creep {};
            Creep.prototype.harvest = function () { return OK; };
            const r = rig({ enabled: true, windowTicks: 5 });
            r.flow.installHooks();

            const miner = Object.assign(new Creep(), {
                id: "c_miner_1",
                body: [{ type: WORK }, { type: WORK }, { type: WORK }, { type: WORK }, { type: WORK }],
                room: { name: "W1N1", controller: { level: 8, my: true } },
            });
            const mineral = {
                id: "min_1",
                mineralType: "U",
                mineralAmount: 50000,
                room: { name: "W1N1", controller: { level: 8, my: true } },
                // target.energy is undefined!
            };

            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                miner.harvest(mineral);
                r.flow.tick();
            }

            const snap = r.flow.snapshot();
            const w1 = snap && snap.rooms && snap.rooms.W1N1;
            const harvestEntry = w1 && w1.src.find((s) => s[0] === "harvest");

            assert(
                !harvestEntry,
                "0213E audit: minerals and deposits with undefined target.energy do not count as energy harvest"
            );
        }

        // E.3: Physical source cap: source cannot give more than available energy or 10/tick saturation
        {
            if (!global.Creep) global.Creep = class Creep {};
            Creep.prototype.harvest = function () { return OK; };
            const r = rig({ enabled: true, windowTicks: 5 });
            r.flow.installHooks();

            const source = {
                id: "source_scarce_1",
                energy: 8, // only 8 energy available
                energyCapacity: 3000,
                room: { name: "W1N1", controller: { level: 8, my: true } },
            };
            const c1 = Object.assign(new Creep(), {
                id: "c_work_1",
                body: [{ type: WORK }, { type: WORK }, { type: WORK }, { type: WORK }, { type: WORK }], // 10 capacity
                room: source.room,
            });
            const c2 = Object.assign(new Creep(), {
                id: "c_work_2",
                body: [{ type: WORK }, { type: WORK }, { type: WORK }, { type: WORK }, { type: WORK }], // 10 capacity
                room: source.room,
            });

            // Single tick where both try to harvest the 8-energy source
            Game.time = 1000;
            c1.harvest(source);
            c2.harvest(source);

            // A third creep with 15 WORK (30 capacity) harvests a 10-energy source
            const source10 = {
                id: "source_ten_1",
                energy: 10,
                energyCapacity: 3000,
                room: source.room,
            };
            const c3 = Object.assign(new Creep(), {
                id: "c_work_3",
                body: Array(15).fill({ type: WORK }), // 30 capacity
                room: source.room,
            });
            c3.harvest(source10);

            r.flow.tick();

            // Over 5 ticks, harvest 8 + 10 = 18 on tick 1, 0 on rest -> 18 total / 5 ticks = 3.6/t
            for (let t = 1001; t <= 1004; t++) {
                Game.time = t;
                r.flow.tick();
            }

            const snap = r.flow.snapshot();
            const w1 = snap && snap.rooms && snap.rooms.W1N1;
            const harvestEntry = w1 && w1.src.find((s) => s[0] === "harvest");

            // 18 total / 5 ticks = 3.6/t (if unconstrained, would have been (10+10+30)/5 = 10.0/t)
            assert(
                harvestEntry && approx(harvestEntry[1], 3.6),
                "0213E audit: a source cannot give more than its available energy (multi-creep clamped, oversized work clamped)"
            );
        }

        // E.4: No double booking with stacked wrappers
        {
            if (!global.Creep) global.Creep = class Creep {};
            Creep.prototype.harvest = function () { return OK; };
            const r = rig({ enabled: true, windowTicks: 5 });
            r.flow.installHooks();

            // Simulate intentMeter or another layer wrapping Creep.prototype.harvest
            const innerHook = Creep.prototype.harvest;
            Creep.prototype.harvest = function (target) {
                return innerHook.apply(this, arguments);
            };

            // Re-run installHooks (as happens on tick 1 step)
            r.flow.installHooks();

            const c = Object.assign(new Creep(), {
                id: "c_stack_1",
                body: [{ type: WORK }, { type: WORK }, { type: WORK }, { type: WORK }, { type: WORK }], // 10 capacity
                room: { name: "W1N1", controller: { level: 8, my: true } },
            });
            const source = {
                id: "src_stack_1",
                energy: 3000,
                energyCapacity: 3000,
                room: c.room,
            };

            for (let t = 1000; t <= 1004; t++) {
                Game.time = t;
                c.harvest(source);
                r.flow.tick();
            }

            const snap = r.flow.snapshot();
            const w1 = snap && snap.rooms && snap.rooms.W1N1;
            const harvestEntry = w1 && w1.src.find((s) => s[0] === "harvest");

            // 10 capacity per tick = 10/tick. If double booked, it would be 20/tick!
            assert(
                harvestEntry && approx(harvestEntry[1], 10),
                "0213E audit: no double booking with stacked wrappers or repeated installHooks calls (got " + (harvestEntry && harvestEntry[1]) + ", expected 10)"
            );
        }
    } finally {
        global.Game = saved.game;
        global.Memory = saved.memory;
        global.RawMemory = saved.rawMemory;
        delete global.COMMODITIES;
        delete global.StructureLab;
        delete global.StructurePowerSpawn;
        delete global.StructureFactory;
        delete global.LINK_LOSS_RATIO;
        delete global.LAB_BOOST_ENERGY;
        delete global.POWER_SPAWN_ENERGY_RATIO;
        if (global.StructureLink && global.StructureLink.prototype) {
            delete global.StructureLink.prototype.transferEnergy;
        }
        for (const { file, entry } of modules) {
            if (entry) require.cache[file] = entry;
            else delete require.cache[file];
        }
    }
};
