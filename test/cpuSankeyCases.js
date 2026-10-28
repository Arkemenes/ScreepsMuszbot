"use strict";
// ROADMAP 0213 A (specs/features/0213-grafana-flows-roi, A1-A10): the CPU Sankey - one exclusive
// partition of the CPU, closed over a paired window, published as Memory.stats.cpu.sankey.
module.exports = function (project, assert) {
    const path = require("path");
    const load = (name) => require(path.join(project, "src/utils", name));
    const fresh = (name) => { delete require.cache[require.resolve(path.join(project, "src/utils", name))]; return load(name); };
    const saved = { game: global.Game, memory: global.Memory };
    const modules = ["cpuAccounting", "cpuMeter", "intentMeter", "cpuSankey"].map((name) => {
        const file = require.resolve(path.join(project, "src/utils", name)); return { file, entry: require.cache[file] };
    });
    const approx = (a, b) => Math.abs(a - b) < 1e-6;
    const group = (snap, name) => snap.groups.find((g) => g[0] === name);
    const sum = (snap) => snap.groups.reduce((n, g) => n + g[1], 0);

    // The fresh meter/sankey pair under a stubbed Game: the bucket follows limit - charged like the engine.
    function rig(flow) {
        global.Memory = { settings: { stats: { flows: { cpu: flow } } }, squads: { s1: { room: "W5N5" } } };
        const state = { used: 0, bucket: 5000 };
        global.Game = { time: 1000, shard: { name: "sankey-test" }, cpu: { limit: 20, bucket: 5000, getUsed: () => state.used } };
        fresh("cpuAccounting");
        const meter = fresh("cpuMeter");
        const intent = fresh("intentMeter");
        const sankey = fresh("cpuSankey");
        return { state, meter, intent, sankey };
    }
    // One game tick in main.js order: sankey guard first, creeps, modules, then endTick.
    function tick(r, time, spec) {
        const { meter, sankey, state } = r;
        Game.time = time; Game.cpu.bucket = state.bucket; state.used = 0;
        meter.beginTick();
        sankey.tick(spec.prelude || 0);
        if (sankey.enabled()) meter.record("modules", "stats.cpuSankey", 0.01); // what guard() adds after the call
        const on = sankey.active();
        (spec.creeps || []).forEach((c) => {
            const op = on ? sankey.enter(c.role, c.mem) : null;
            if (on && c.run !== false) {
                sankey.creepStart(c.role, op);
                if (c.intents) {
                    for (const act in c.intents) sankey.recordIntent(op !== null ? "operations" : c.role + "s", act, c.intents[act]);
                }
                const workRoom = c.room || (c.mem && c.mem.home) || "home";
                sankey.creepDone(c.role, op, c.cpu, workRoom);
            }
        });
        (spec.modules || []).forEach((m) => meter.record("modules", m[0], m[1]));
        (spec.structures || []).forEach((s) => meter.record("structures", s[0], s[1]));
        if (spec.intents) {
            for (const grp in spec.intents) {
                for (const act in spec.intents[grp]) sankey.recordIntent(grp, act, spec.intents[grp][act]);
            }
        }
        state.used = spec.script;
        meter.endTick();
        state.bucket += Game.cpu.limit - spec.charged;
    }
    const times = (n, creep) => { const out = []; for (let i = 0; i < n; i++) out.push(creep); return out; };

    try {
        // --- stats.js: the last closed window hangs on cpu.sankey and bridges a global reset ------
        {
            const savedStats = global.Memory.stats, savedSettings = global.Memory.settings;
            const statsFn = require(path.join(project, "src/utils/stats"));
            const liveSankey = load("cpuSankey");
            const realSnapshot = liveSankey.snapshot;
            const closed = { at: 1, ticks: 100, from: 1, to: 100, head: {}, groups: [], ops: [], mgrs: [] };
            try {
                liveSankey.snapshot = () => null; // a fresh heap: nothing closed yet
                global.Memory.stats = { cpu: { sankey: closed } };
                global.Memory.settings = savedSettings || {};
                statsFn();
                assert(global.Memory.stats.cpu.sankey === closed,
                    "0213A persist: a heap reset keeps the last closed window available to the exporter (Memory.stats.cpu.sankey survives the stats rebuild)");
                const next = { at: 2, ticks: 100, from: 101, to: 200, head: {}, groups: [], ops: [], mgrs: [] };
                liveSankey.snapshot = () => next;
                statsFn();
                assert(global.Memory.stats.cpu.sankey === next, "0213A persist: a newly closed window replaces the carried one at once");
                global.Memory.settings = Object.assign({}, savedSettings, { stats: Object.assign({}, savedSettings && savedSettings.stats, { flows: { cpu: { enabled: false } } }) });
                statsFn();
                assert(global.Memory.stats.cpu.sankey === undefined, "0213A disabled: stats.flows.cpu.enabled = false publishes nothing");
            } catch (e) {
                assert(false, "0213A stats carry-over threw: " + (e && e.stack ? e.stack : e));
            } finally {
                liveSankey.snapshot = realSnapshot;
                global.Memory.stats = savedStats; global.Memory.settings = savedSettings;
            }
        }

        // --- A1-A6, A8, A9: one window over a mixed tick -------------------------------------
        {
            const r = rig({ windowTicks: 5 });
            const memoryBefore = JSON.stringify(global.Memory);
            const spec = {
                prelude: 0.5, script: 23, charged: 25,
                creeps: [].concat(
                    times(4, { role: "hauler", mem: { home: "W1N1" }, cpu: 1 }),
                    times(2, { role: "looter", mem: { targetRoom: "W16N40" }, cpu: 0.5 }),
                    [{ role: "looter", mem: {}, cpu: 0.3 }],
                    times(3, { role: "remoteMiner", mem: { targetRoom: "W7N42" }, cpu: 0.6 }),
                    [{ role: "scout", mem: { targetRoom: "W9N9" }, cpu: 0.2 }],
                    [{ role: "defenderStriker", mem: { squadId: "s1" }, cpu: 0.4 }],
                    [{ role: "reserver", mem: { targetRoom: "W7N42", mission: "reserve" }, cpu: 0.25 }],
                    [{ role: "builder", mem: { home: "W1N1" }, cpu: 0, run: false }]
                ),
                modules: [["creep", 9.75], ["structure", 1.1], ["spawn", 1.5], ["market", 0.8], ["stats", 0.7], ["intentMeter", 0.1], ["energyReport", 0.2], ["rampart", 0.2]],
                structures: [["tower", 0.6], ["link", 0.3], ["rampart", 0.2]],
            };
            for (let t = 1000; t <= 1004; t++) tick(r, t, spec);
            assert(r.sankey.snapshot() === null, "0213A paired window: nothing is published before the window holds windowTicks observed ticks");
            tick(r, 1005, spec);
            const snap = r.sankey.snapshot();
            assert(snap && snap.ticks === 5 && snap.from === 1000 && snap.to === 1004 && snap.at === 1005,
                "0213A paired window: the published snapshot comes from one closed 5-tick window (" + JSON.stringify(snap && [snap.at, snap.ticks, snap.from, snap.to]) + ")");
            assert(snap && approx(sum(snap), snap.head.spent) && group(snap, "other")[1] >= 0 && approx(snap.head.spent, 25),
                "0213A exclusive attribution: every CPU unit lands in exactly one leaf, leaves sum to the measured total (" + (snap && sum(snap) + " vs " + snap.head.spent) + ")");
            assert(snap && approx(group(snap, "other")[1], 10.14),
                "0213A exclusive attribution: 'other' is what nothing measured (25 - 14.86 = 10.14, got " + (snap && group(snap, "other")[1]) + ")");
            const names = snap.groups.map((g) => g[0]);
            assert(names.includes("creeps") && ["remoteMiners", "reservers", "defenderStrikers", "haulers", "looters", "scouts", "builders"].every((n) => names.indexOf(n) === -1) &&
                approx(group(snap, "creeps")[1], 4.5) && approx(group(snap, "creeps")[2], 7),
                "0213A operations: loot/remote/squad/reserve creeps go to operations; all creeps without an operation are unified into one group 'creeps' (" + names.join(",") + ")");
            const opRows = JSON.stringify(snap.ops);
            assert(snap.ops.length === 4 && snap.ops[0][0] === "remote" && snap.ops[0][1] === "W7N42" && approx(snap.ops[0][2], 1.8) &&
                snap.ops[1][0] === "loot" && snap.ops[1][1] === "W16N40" && approx(snap.ops[1][2], 1) &&
                snap.ops[2][0] === "squad" && snap.ops[2][1] === "W5N5" && approx(snap.ops[2][2], 0.4) &&
                snap.ops[3][0] === "reserve" && snap.ops[3][1] === "W7N42" && approx(snap.ops[3][2], 0.25),
                "0213A operations: loot/remote helper creeps are attributed to 'operation <kind> <room>' by target room (squad: the squad's room, reserver: its mission), heaviest first (" + opRows + ")");
            assert(approx(group(snap, "operations")[1], 3.45) && approx(group(snap, "operations")[1], snap.ops.reduce((n, o) => n + o[2], 0)),
                "0213A operations: the operations group is the sum of its published rows");
            const creepsGrp = group(snap, "creeps");
            assert(approx(creepsGrp[1], 4.5) && approx(creepsGrp[2], 7) && approx(creepsGrp[1] / creepsGrp[2], 4.5 / 7) && approx(group(snap, "operations")[2], 7),
                "0213A creeps per group: count and cpu per creep are published for unified creeps group (creeps " + JSON.stringify(creepsGrp) + ")");
            assert(approx(snap.head.limit, 20) && approx(snap.head.over, 5) && snap.head.bucket === 4975 && approx(snap.head.spent, 25),
                "0213A header: spent, limit, over-limit and bucket are published; over-limit = max(0, spent - limit) (" + JSON.stringify(snap.head) + ")");
            assert(approx(snap.head.memEst, 2) && approx(group(snap, "memory+instrumentation")[1], 3.51),
                "0213A memory write: shown as estimated post-script residual (charged 25 - script 23 = 2), flagged by the memEst field; memory+instrumentation = prelude 0.5 + stats modules 1.01 + 2");
            const mgrNames = snap.mgrs.map((m) => m[0]);
            assert(mgrNames.join(",") === "spawn,market,tower,link,rampart" && approx(snap.mgrs[4][1], 0.2) && approx(group(snap, "managers")[1], 3.4),
                "0213A exclusive attribution: managers are guard modules + structure types, without creep/structure totals, instrumentation modules, or rampart counted twice (" + mgrNames.join(",") + ")");
            assert(JSON.stringify(global.Memory) === memoryBefore, "0213A persist: the accumulators stay in the heap, only the closed window is ever published");
            assert(JSON.stringify(snap).length < 1500, "0213A cost: the published window stays under the 1.5 KB budget (" + JSON.stringify(snap).length + " bytes)");
            const span = r.meter.live().spans["stats.cpuSankey"];
            assert(span && approx(span.calls, 1), "0213A cost: instrumentation span 'stats.cpuSankey' is recorded once per tick");
            // a heap reset forgets the heap window (stats.js carries the Memory copy over)
            assert(fresh("cpuSankey").snapshot() === null, "0213A persist: a fresh heap has no closed window of its own");
        }

        // --- A2: resolved before the role runs, from the fields the roles already carry ---------
        {
            const r = rig({});
            const op = (role, mem) => r.sankey.operationOf(role, mem);
            assert(op("looter", { targetRoom: "W1N1" }) === "loot W1N1" && op("remoteHauler", { targetRoom: "W2N2" }) === "remote W2N2" &&
                op("reserver", { targetRoom: "W3N3", mission: "claim" }) === "claim W3N3" && op("reserver", { targetRoom: "W3N3" }) === "reserve W3N3" &&
                op("raider", { targetRoom: "W4N4", mission: "defend" }) === "raid W4N4" && op("defenderMedic", { squadId: "s1" }) === "squad W5N5",
                "0213A operations: kind and room come from memory.targetRoom (reserver: mission, squad roles: Memory.squads[squadId].room)");
            assert(op("scout", { targetRoom: "W9N9" }) === null && op("hauler", { home: "W1N1" }) === null && op("looter", {}) === null &&
                op("squadDismantler", { squadId: "gone" }) === null && op("constructor", { targetRoom: "W1N1" }) === null,
                "0213A operations: no operation for exploration waypoints, plain roles, a missing target or a dead squad");
            tick(r, 1000, { script: 10, charged: 12 });
            Game.time = 1001; Game.cpu.bucket = r.state.bucket;
            r.sankey.tick(0);
            const mem = { targetRoom: "W8N8" };
            const resolved = r.sankey.enter("looter", mem);
            delete mem.targetRoom; // the role clears its own target while it runs
            assert(resolved === "loot W8N8" && r.sankey.operationOf("looter", mem) === null,
                "0213A operations: enter() hands back the operation resolved before the role ran, even when the role then clears its target");
        }

        // --- A4/A5: a tick without an observable bucket debit is dropped whole; over-limit is per tick ----
        {
            const r = rig({ windowTicks: 5 });
            const spec = { script: 10, charged: 12, creeps: [{ role: "hauler", mem: {}, cpu: 5 }] };
            [3000, 3001, 3002, 3004, 3005, 3006, 3007].forEach((t) => tick(r, t, spec));
            const snap = r.sankey.snapshot();
            assert(snap && snap.ticks === 5 && snap.from === 3000 && snap.to === 3006 && snap.to - snap.from + 1 === 7,
                "0213A paired window: the tick before a gap (3002) is dropped, never averaged in - 5 observed ticks span 7 game ticks (" + JSON.stringify(snap && [snap.ticks, snap.from, snap.to]) + ")");
            assert(approx(snap.head.spent, 12) && approx(sum(snap), snap.head.spent),
                "0213A paired window: header and edges are averages of the same ticks");

            const full = rig({ windowTicks: 5 });
            full.state.bucket = 10000;
            for (let t = 100; t < 112; t++) tick(full, t, { script: 10, charged: 20 });
            const sat = full.sankey.snapshot();
            assert(sat && sat.ticks === 5 && approx(sat.head.spent, 10) && sat.head.memEst === null && sat.head.memTicks === 0,
                "0213A paired window: a saturated bucket still closes windows on script CPU; only memEst is unknown (" + JSON.stringify(sat && sat.head) + ")");

            const mixed = rig({ windowTicks: 4 });
            for (let t = 200; t <= 204; t++) tick(mixed, t, t % 2 === 0 ? { script: 25, charged: 30 } : { script: 8, charged: 10 });
            const ms = mixed.sankey.snapshot();
            assert(ms && approx(ms.head.spent, 20) && approx(ms.head.over, 5) && approx(ms.head.memEst, 3.5) && approx(sum(ms), ms.head.spent),
                "0213A header: over-limit is the per-tick draw (avg spent 20 = limit, yet over 5), not max(0, avg - limit) (" + JSON.stringify(ms && ms.head) + ")");

            const under = rig({ windowTicks: 3 });
            for (let t = 300; t <= 304; t++) tick(under, t, { script: 16, charged: 15, modules: [["spawn", 1]] });
            const us = under.sankey.snapshot();
            assert(us && us.head.over === 0 && us.head.memEst === 0 && approx(us.head.spent, 16) && approx(sum(us), 16),
                "0213A memory write: the estimate is never negative (charged 15 < script 16 -> 0), nor is over-limit");
        }

        // --- A7: cardinality ---------------------------------------------------------------------
        {
            const r = rig({ windowTicks: 3, topOps: 3, topManagers: 2 });
            const rooms = [["W1N1", 0.9], ["W3N1", 0.5], ["W2N1", 0.5], ["W4N1", 0.2], ["W5N1", 0.1], ["W6N1", 0.05]];
            const spec = {
                script: 20, charged: 21,
                creeps: rooms.map((x) => ({ role: "looter", mem: { targetRoom: x[0] }, cpu: x[1] })),
                modules: [["a", 0.5], ["b", 0.4], ["c", 0.3], ["d", 0.2]],
            };
            for (let t = 400; t <= 403; t++) tick(r, t, spec);
            const first = r.sankey.snapshot();
            for (let t = 404; t <= 406; t++) tick(r, t, spec);
            const second = r.sankey.snapshot();
            const labels = (s) => JSON.stringify(s.ops.map((o) => o[0] + " " + o[1]).concat(s.mgrs.map((m) => m[0])));
            assert(first && second && first !== second && first.ops.length === 4 && first.mgrs.length === 3,
                "0213A cardinality: at most N operations (stats.flows.cpu.topOps) + 'other operations', same for managers");
            assert(JSON.stringify(first.ops[3]) === '["other","",0.35]' && JSON.stringify(first.mgrs[2]) === '["other",0.5]',
                "0213A cardinality: the rest folds into other (ops 0.2+0.1+0.05, managers c+d) (" + JSON.stringify([first.ops[3], first.mgrs[2]]) + ")");
            assert(labels(first) === '["loot W1N1","loot W2N1","loot W3N1","other ","a","b","other"]' && labels(first) === labels(second),
                "0213A cardinality: slot labels are stable across windows - heaviest first, ties by name (" + labels(first) + ")");
            assert(approx(sum(first), first.head.spent) && approx(sum(second), second.head.spent),
                "0213A exclusive attribution: the leaves still sum to the total when operations and managers are folded into other");
        }

        // --- A10: the flag turns everything off ---------------------------------------------------
        {
            const r = rig({ enabled: false, windowTicks: 2 });
            for (let t = 500; t <= 508; t++) tick(r, t, { script: 10, charged: 12, creeps: [{ role: "looter", mem: { targetRoom: "W1N1" }, cpu: 1 }], modules: [["spawn", 1]] });
            assert(r.sankey.enabled() === false && r.sankey.snapshot() === null && !r.sankey.active(),
                "0213A disabled: stats.flows.cpu.enabled = false publishes nothing");
            assert(!r.meter.live().spans["stats.cpuSankey"] && !r.meter.live().modules["stats.cpuSankey"],
                "0213A disabled: stats.flows.cpu.enabled = false adds no span (and main.js never makes the guard call)");
        }

        // --- A1-A6 intent vs script: per-group intent attribution and invariant ------------------
        {
            const r = rig({ windowTicks: 3 });
            const spec = {
                script: 15, charged: 15,
                creeps: [
                    { role: "hauler", mem: { home: "W1N1" }, cpu: 3, intents: { "creep.move": 5, "creep.transfer": 2 } },
                    { role: "remoteMiner", mem: { targetRoom: "W7N42" }, cpu: 2, intents: { "creep.harvest": 3, "creep.move": 1 } },
                ],
                modules: [["spawn", 1.5], ["tower", 0.8]],
                intents: {
                    managers: { "spawn.spawnCreep": 1, "tower.repair": 2 }
                }
            };
            for (let t = 600; t <= 603; t++) tick(r, t, spec);
            const snap = r.sankey.snapshot();
            assert(snap && snap.intents, "0213A intents: snap.intents is published in Memory.stats.cpu.sankey");
            const creepIntents = snap.intents.creeps;
            assert(creepIntents && approx(creepIntents["creep.move"], 1) && approx(creepIntents["creep.transfer"], 0.4),
                "0213A intents: group creeps has per-action intent CPU published (5*0.2/1=1, 2*0.2=0.4) (" + JSON.stringify(creepIntents) + ")");
            const opIntents = snap.intents.operations;
            assert(opIntents && approx(opIntents["creep.harvest"], 0.6) && approx(opIntents["creep.move"], 0.2),
                "0213A intents: operations group has per-action intent CPU published (" + JSON.stringify(opIntents) + ")");
            const mgrIntents = snap.intents.managers;
            assert(mgrIntents && approx(mgrIntents["spawn.spawnCreep"], 0.2) && approx(mgrIntents["tower.repair"], 0.4),
                "0213A intents: managers group has per-action intent CPU published (" + JSON.stringify(mgrIntents) + ")");

            // Invariant test: per group, intent + script == group CPU; totals sum to head.spent
            snap.groups.forEach((g) => {
                const gName = g[0], gCpu = g[1];
                const gIntents = (snap.intents && snap.intents[gName]) || {};
                const intentSum = Object.keys(gIntents).reduce((s, k) => s + gIntents[k], 0);
                assert(intentSum <= gCpu + 1e-6, "0213A invariant: group " + gName + " intent (" + intentSum + ") <= group CPU (" + gCpu + ")");
                const script = Math.max(0, gCpu - intentSum);
                assert(approx(intentSum + script, gCpu), "0213A invariant: group " + gName + " intent + script == group CPU");
            });
            assert(approx(sum(snap), snap.head.spent), "0213A invariant: sum of groups equals head.spent");

            // Over-intent clamp test: if intent > group CPU, intent is capped and script is 0
            const r2 = rig({ windowTicks: 2 });
            const overSpec = {
                script: 5, charged: 5,
                creeps: [{ role: "hauler", mem: {}, cpu: 0.3, intents: { "creep.move": 10 } }] // 10*0.2 = 2.0 intent vs 0.3 cpu
            };
            for (let t = 700; t <= 702; t++) tick(r2, t, overSpec);
            const s2 = r2.sankey.snapshot();
            const h2 = s2 && s2.intents && s2.intents.creeps;
            assert(h2 && approx(h2["creep.move"], 0.3), "0213A invariant: intent exceeding group CPU is clamped to group CPU (" + JSON.stringify(h2) + ")");
        }


        // --- A4 14-tick window: closes at 14 observed ticks, rates are per-tick independent of length ---
        {
            const r = rig(); // default windowTicks is 14
            const spec = { script: 12, charged: 12, creeps: [{ role: "hauler", mem: {}, cpu: 4 }] };
            for (let t = 800; t <= 813; t++) {
                tick(r, t, spec);
                assert(r.sankey.snapshot() === null, "0213A 14-tick window: stays open before 14 observed ticks");
            }
            tick(r, 814, spec); // 15th call folds 14th tick (813)
            const snap = r.sankey.snapshot();
            assert(snap && snap.ticks === 14 && snap.from === 800 && snap.to === 813,
                "0213A 14-tick window: closes at 14 observed ticks (" + JSON.stringify(snap && [snap.ticks, snap.from, snap.to]) + ")");
            assert(approx(snap.head.spent, 12), "0213A 14-tick window: results are per-tick averages independent of window length");
            const creepsGrp = group(snap, "creeps");
            assert(creepsGrp && approx(creepsGrp[1], 4) && approx(creepsGrp[2], 1), "0213A 14-tick window: group creeps published with per-tick CPU and population");
        }

        // --- Tranche D parity tests -----------------------------------------------------------
        // C1: CPU header parity: bucketMax is published (10000)
        {
            const r = rig({ windowTicks: 3 });
            const spec = { script: 10, charged: 10, creeps: [{ role: "hauler", mem: { home: "W1N1" }, cpu: 4 }] };
            for (let t = 800; t <= 803; t++) tick(r, t, spec);
            const snap = r.sankey.snapshot();
            assert(snap && snap.head && snap.head.bucketMax === 10000,
                "0213D CPU header parity: bucketMax is published (10000)");
        }

        // C2: CPU per-role view: roles separate with count and cpu/creep, sum of roles equals creeps group CPU
        {
            const r = rig({ windowTicks: 3 });
            const spec = {
                script: 15, charged: 15,
                creeps: [
                    { role: "hauler", mem: { home: "W1N1" }, cpu: 6 },
                    { role: "upgrader", mem: { home: "W1N1" }, cpu: 3 },
                    { role: "miner", mem: { home: "W1N1" }, cpu: 2 },
                ]
            };
            for (let t = 810; t <= 813; t++) tick(r, t, spec);
            const snap = r.sankey.snapshot();
            assert(snap && Array.isArray(snap.roles), "0213D CPU per-role view: snap.roles exists");
            const hauler = snap.roles.find((r) => r[0] === "hauler");
            const upgrader = snap.roles.find((r) => r[0] === "upgrader");
            const miner = snap.roles.find((r) => r[0] === "miner");
            const creepsGroup = snap.groups.find((g) => g[0] === "creeps");
            const rolesSum = snap.roles.reduce((s, r) => s + r[1], 0);

            assert(
                hauler && approx(hauler[1], 6) && hauler[2] === 1 &&
                upgrader && approx(upgrader[1], 3) && upgrader[2] === 1 &&
                miner && approx(miner[1], 2) && miner[2] === 1 &&
                creepsGroup && approx(rolesSum, creepsGroup[1]),
                "0213D CPU per-role view: roles separate with count and cpu/creep, sum of roles equals creeps group CPU"
            );
        }

        // C3: CPU per-room view: roomPaths published by room, attribution sum equals head.spent
        {
            const r = rig({ windowTicks: 3 });
            const spec = {
                script: 20, charged: 20,
                creeps: [
                    { role: "hauler", mem: { home: "W1N1" }, cpu: 4 },
                    { role: "upgrader", mem: { home: "W2N2" }, cpu: 3 },
                    { role: "looter", mem: { targetRoom: "W16N40" }, cpu: 5 },
                ],
                modules: [["spawn", 2], ["defense", 1]],
            };
            for (let t = 820; t <= 823; t++) tick(r, t, spec);
            const snap = r.sankey.snapshot();
            assert(snap && Array.isArray(snap.roomPaths), "0213D CPU per-room view: snap.roomPaths exists");
            const w1 = snap.roomPaths.find((p) => p[0] === "W1N1" && p[1] === "creeps" && p[2] === "hauler");
            const w2 = snap.roomPaths.find((p) => p[0] === "W2N2" && p[1] === "creeps" && p[2] === "upgrader");
            const loot = snap.roomPaths.find((p) => p[0] === "W16N40" && p[1] === "operations" && p[2] === "loot");
            const mgr = snap.roomPaths.find((p) => p[0] === "managers" && p[1] === "managers" && p[2] === "spawn");
            const pathsSum = snap.roomPaths.reduce((s, p) => s + p[3], 0);

            assert(
                w1 && approx(w1[3], 4) &&
                w2 && approx(w2[3], 3) &&
                loot && approx(loot[3], 5) &&
                mgr && approx(mgr[3], 2) &&
                approx(pathsSum, snap.head.spent),
                "0213D CPU per-room view: roomPaths published by room, attribution sum equals head.spent"
            );
        }

        // C3: Cardinality cap on roomPaths
        {
            const r = rig({ windowTicks: 2, topRoomPaths: 3 });
            const creepsList = [];
            for (let i = 1; i <= 6; i++) {
                creepsList.push({ role: "hauler" + i, mem: { home: "R" + i }, cpu: 10 - i });
            }
            const spec = { script: 40, charged: 40, creeps: creepsList };
            for (let t = 830; t <= 832; t++) tick(r, t, spec);
            const snap = r.sankey.snapshot();
            const rest = snap.roomPaths.find((p) => p[2] === "other (rest)");
            const pathsSum = snap.roomPaths.reduce((s, p) => s + p[3], 0);

            assert(
                snap.roomPaths.length <= 4 &&
                rest && rest[3] > 0 &&
                approx(pathsSum, snap.head.spent),
                "0213D CPU roomPaths cardinality: capped at topRoomPaths with other remainder"
            );
        }
    } finally {
        global.Game = saved.game; global.Memory = saved.memory;
        for (const { file, entry } of modules) { if (entry) require.cache[file] = entry; else delete require.cache[file]; }
    }
};
