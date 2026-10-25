// ARK-289 block A: the main loop's own metering overhead. One clock read per creep/structure
// (lap timer), a heap index instead of a walk over every owned structure, a per-tick cache of the
// tier answer - all with the same meter keys, the same decisions, only fewer calls.
module.exports = function (project, assert) {
    const path = require("path");
    const cpuMeter = require(path.join(project, "src/utils/cpuMeter"));
    const cpuTier = require(path.join(project, "src/utils/cpuTier"));
    const structureIndex = require(path.join(project, "src/utils/structureIndex"));
    const structureLogic = require(path.join(project, "src/structures"));
    const logicTypes = Object.keys(structureLogic).filter((t) => t !== STRUCTURE_RAMPART);
    const saved = { game: global.Game, memory: global.Memory, time: global.Game.time };
    const quietLog = console.log;

    try {
        // --- cpuMeter.batch(): the same window as one record() per item ------------------------
        {
            const items = [["roles", "hauler", 2], ["roles", "hauler", 4], ["roles", "miner", 1],
                ["modules", "creep", 2], ["modules", "creep", 4], ["modules", "creep", 1], ["creepRooms", "W1N1", 3]];
            const settings = global.Memory.settings;
            global.Memory.settings = Object.assign({}, settings, { stats: { cpuWindowTicks: 1000 } });
            cpuMeter.reset();
            items.forEach((i) => cpuMeter.record(i[0], i[1], i[2]));
            const expected = JSON.stringify([cpuMeter.live().roles, cpuMeter.live().modules, cpuMeter.live().creepRooms]);
            cpuMeter.reset();
            const batch = cpuMeter.batch();
            items.forEach((i) => batch.hit(i[0], i[1], i[2]));
            assert(Object.keys(cpuMeter.live().roles).length === 0, "ARK-289: batch.hit() touches nothing until flush()");
            batch.flush();
            const got = JSON.stringify([cpuMeter.live().roles, cpuMeter.live().modules, cpuMeter.live().creepRooms]);
            assert(got === expected, "ARK-289: a flushed batch leaves the same avg/max/calls as one record() per item (" + got + " vs " + expected + ")");
            batch.flush();
            assert(JSON.stringify([cpuMeter.live().roles, cpuMeter.live().modules, cpuMeter.live().creepRooms]) === expected,
                "ARK-289: flushing twice does not count an item twice");
            cpuMeter.reset();
            cpuMeter.add("intents", "x", 0.6, 3);
            cpuMeter.add("roles", "y", 5, 2, 3);
            assert(cpuMeter.live().intents.x.max === 0.6 && cpuMeter.live().roles.y.max === 3,
                "ARK-289: add() without max keeps the sum as max (intents), with max keeps the heaviest single event");
            cpuMeter.reset();
            global.Memory.settings = settings;
        }

        // --- cpuTier.allows(): one lookup per label per tick -----------------------------------
        {
            const settings = global.Memory.settings;
            const savedBucket = global.Game.cpu.bucket;
            let reads = 0;
            const base = Object.assign({}, settings, { cpu: { tiers: { lapProbe: 3 } } });
            let current = base;
            Object.defineProperty(global.Memory, "settings", { get: () => { reads++; return current; }, set: (v) => { current = v; }, configurable: true, enumerable: true });
            global.Game.time += 1;
            cpuTier.reset();
            const first = cpuTier.allows("lapProbe");
            const afterFirst = reads;
            let same = true;
            for (let i = 0; i < 50; i++) same = same && cpuTier.allows("lapProbe") === first;
            // a cached answer costs one identity read of Memory.settings (a swapped object drops the
            // cache), never the full tier lookup (afterFirst reads)
            assert(same && afterFirst > 1 && reads - afterFirst <= 50,
                "ARK-289: allows() answers a repeated label from the tick cache (settings reads " + afterFirst + " -> " + reads + ")");
            cpuTier.allows("lapOther");
            assert(reads > afterFirst, "ARK-289: a different label is still looked up");
            global.Game.cpu.bucket = 2000; // low band: tier 3 does not run
            cpuTier.reset();
            const lowAnswer = cpuTier.allows("lapProbe");
            global.Game.cpu.bucket = 10000;
            cpuTier.reset();
            const fullAnswer = cpuTier.allows("lapProbe");
            global.Game.time += 1;
            const nextTick = cpuTier.allows("lapProbe");
            assert(lowAnswer === false && fullAnswer === true && nextTick === true,
                "ARK-289: the cached answer is the same one runs(tierOf()) gives, and reset() / a new tick drop it");
            delete global.Memory.settings;
            global.Memory.settings = settings;
            global.Game.cpu.bucket = savedBucket;
            cpuTier.reset();
        }

        // --- structureIndex: ids on the heap instead of a walk over Game.structures ------------
        {
            global.Memory = { settings: {}, rooms: {} };
            const registry = {};
            let walks = 0;
            const owned = {};
            const mk = (id, type, extra) => { const s = Object.assign({ id, structureType: type, my: true }, extra); registry[id] = s; owned[id] = s; return s; };
            const base = Object.assign({}, saved.game, { time: 5000, rooms: {}, getObjectById: (id) => registry[id] || null });
            Object.defineProperty(base, "structures", { get: () => { walks++; return owned; }, configurable: true, enumerable: true });
            global.Game = base;
            const tick = (t) => { base.time = t; };

            mk("sp1", STRUCTURE_SPAWN); mk("tw1", STRUCTURE_TOWER); mk("ex1", STRUCTURE_EXTENSION); mk("lk1", STRUCTURE_LINK);
            structureIndex.track(logicTypes);
            let out = structureIndex.resolve();
            assert(out.map((s) => s.id).join() === "tw1,lk1", "ARK-289: the index keeps only the types with logic, in Game.structures order (" + out.map((s) => s.id).join() + ")");
            assert(walks === 1 && structureIndex.rebuildCount() >= 1, "ARK-289: the first call walks Game.structures once");
            const afterBuild = walks;
            for (let t = 5001; t <= 5024; t++) {
                tick(t);
                out = structureIndex.resolve();
            }
            assert(walks === afterBuild && out.map((s) => s.id).join() === "tw1,lk1",
                "ARK-289: 24 following ticks do not touch Game.structures and return the same structures (walks " + walks + ")");

            mk("tw2", STRUCTURE_TOWER);
            let appearedAt = null;
            for (let t = 5025; t <= 5025 + 25 && appearedAt === null; t++) {
                tick(t);
                if (structureIndex.resolve().some((s) => s.id === "tw2")) appearedAt = t;
            }
            assert(appearedAt !== null && appearedAt - 5000 <= 25,
                "ARK-289: a tower built after the last rebuild is dispatched within 25 ticks (tick " + appearedAt + ")");
            assert(structureIndex.resolve().map((s) => s.id).join() === "tw1,lk1,tw2", "ARK-289: ...in Game.structures order");

            // a cached id that no longer resolves: rebuilt at once, not after 25 ticks
            const built = appearedAt;
            tick(built + 1);
            delete owned.lk1; delete registry.lk1;
            const walksBefore = walks;
            out = structureIndex.resolve();
            assert(walks === walksBefore + 1 && out.map((s) => s.id).join() === "tw1,tw2",
                "ARK-289: a destroyed structure rebuilds the index at once and is not dispatched");
            // not ours any more (a lost room): same
            tick(built + 2);
            registry.tw2.my = false; delete owned.tw2;
            out = structureIndex.resolve();
            assert(out.map((s) => s.id).join() === "tw1", "ARK-289: a structure that stopped being ours is dropped at once");

            // a rewound clock (not a real tick order) rebuilds
            const walksRewind = walks;
            tick(built - 100);
            structureIndex.resolve();
            assert(walks === walksRewind + 1, "ARK-289: a clock earlier than the last rebuild rebuilds");

            // defenseActive in a visible room: every tick walks, so a tower finished mid-fight runs next tick
            base.rooms = { W1N1: {} };
            global.Memory.rooms.W1N1 = { defenseActive: true };
            tick(built + 10);
            structureIndex.resolve();
            const walksFight = walks;
            mk("tw3", STRUCTURE_TOWER);
            tick(built + 11);
            out = structureIndex.resolve();
            assert(walks === walksFight + 1 && out.some((s) => s.id === "tw3"),
                "ARK-289: while a room has defenseActive the index is rebuilt every tick (the new tower runs on the next tick)");
            global.Memory.rooms.W1N1.defenseActive = false;
            tick(built + 12);
            const walksCalm = walks;
            tick(built + 13);
            structureIndex.resolve();
            assert(walks === walksCalm, "ARK-289: ...and back on the heap once the fight is over");

            // observers or any other single type
            mk("ob1", STRUCTURE_OBSERVER);
            tick(built + 40);
            assert(structureIndex.resolve(STRUCTURE_OBSERVER).map((s) => s.id).join() === "ob1" && structureIndex.resolve("link").length === 0,
                "ARK-289: resolve(type) filters the index");

            // every type main dispatches is tracked: a structure of each logic type is found, ramparts and spawns are not
            Object.keys(owned).forEach((k) => { delete owned[k]; delete registry[k]; });
            logicTypes.forEach((type) => mk("t_" + type, type));
            mk("rp", STRUCTURE_RAMPART); mk("sp", STRUCTURE_SPAWN);
            structureIndex.reset();
            tick(9000);
            assert(structureIndex.resolve().map((s) => s.structureType).sort().join() === logicTypes.slice().sort().join(),
                "ARK-289: the tracked set is exactly structureLogic minus rampart (" + logicTypes.join() + ")");
            structureIndex.reset();
            global.Game = saved.game;
            global.Memory = saved.memory;
        }

        // --- main.loop(): lap timer + index, same meter keys, fewer clock reads and walks ------
        {
            global.Game = saved.game;
            global.Game.time = 97654300;
            const main = require(path.join(project, "src/main"));
            const creepLogic = require(path.join(project, "src/roles"));
            const utils = require(path.join(project, "src/utils"));
            const G = global.Game;
            const savedState = { creeps: G.creeps, rooms: G.rooms, myRooms: G.myRooms, getUsed: G.cpu.getUsed, bucket: G.cpu.bucket,
                structuresDesc: Object.getOwnPropertyDescriptor(G, "structures"), getObjectById: G.getObjectById,
                memCreeps: global.Memory.creeps, memStructures: global.Memory.structures, memRooms: global.Memory.rooms,
                memSettings: global.Memory.settings, record: utils.traffic.record, tower: structureLogic.tower, lab: structureLogic.lab,
                lapRole: creepLogic.lapRole, lapThrow: creepLogic.lapThrow };

            let reads = 0;
            const seenRun = [];
            const seenStruct = [];
            const regIds = {};
            const trafficSeen = [];
            const owned = {};
            let walks = 0;
            Object.defineProperty(G, "structures", { get: () => { walks++; return owned; }, configurable: true, enumerable: true });
            G.getObjectById = (id) => regIds[id] || savedState.getObjectById(id);
            G.cpu.getUsed = () => { reads++; return reads * 0.01; };
            G.cpu.bucket = 10000;
            G.rooms = {};
            global.Memory.creeps = {};
            global.Memory.structures = {};
            global.Memory.rooms = {};
            global.Memory.settings = Object.assign({}, savedState.memSettings, { stats: { cpuWindowTicks: 1000 } });
            const mkCreep = (name, role, x, y) => ({ name, memory: { role, home: "W9N9" }, pos: { x, y }, room: { name: "W9N9" } });
            G.creeps = {
                LapA: mkCreep("LapA", "lapRole", 10, 10), LapB: mkCreep("LapB", "lapRole", 11, 10),
                LapC: mkCreep("LapC", "lapRole", 12, 10), LapT: mkCreep("LapT", "lapThrow", 13, 10),
                LapN: mkCreep("LapN", "noLogicRole", 14, 10),
            };
            creepLogic.lapRole = { run: (creep) => { seenRun.push(reads); } };
            creepLogic.lapThrow = { run: () => { throw new Error("lap boom"); } };
            utils.traffic.record = (creep) => { trafficSeen.push(creep.name); };
            const towers = (n) => { for (let i = 1; i <= n; i++) { const t = { id: "lapTower" + i, structureType: STRUCTURE_TOWER, my: true }; owned[t.id] = t; regIds[t.id] = t; } };
            towers(2);
            structureLogic.tower = { run: (s) => { seenStruct.push({ id: s.id, reads, time: G.time }); } };
            structureLogic.lab = { run: () => {} };

            const logged = [];
            const runTick = () => {
                G.time++;
                console.log = (...a) => { logged.push(a.join(" ")); };
                try { main.loop(); } finally { console.log = quietLog; }
            };
            structureIndex.reset();
            cpuMeter.reset();
            runTick();
            const live = cpuMeter.live();
            const approx = (a, b) => Math.abs(a - b) < 1e-9;

            assert(seenRun.length === 3 && seenRun[1] - seenRun[0] === 1 && seenRun[2] - seenRun[1] === 1,
                "ARK-289: creeps cost one Game.cpu.getUsed() each (a guard() took two): reads between runs " + JSON.stringify(seenRun));
            assert(live.roles.lapRole && live.roles.lapRole.calls === 3 && approx(live.roles.lapRole.avg, 0.03) && approx(live.roles.lapRole.max, 0.01),
                "ARK-289: roles.<role> still gets one call per creep with the per-creep max (" + JSON.stringify(live.roles.lapRole) + ")");
            assert(live.roles.lapThrow && live.roles.lapThrow.calls === 1 && live.creepRooms.W9N9 && live.creepRooms.W9N9.calls === 4,
                "ARK-289: a throwing role is still metered, and creepRooms.<room> counts every role creep (" + JSON.stringify(live.creepRooms.W9N9) + ")");
            assert(live.modules.creep && live.modules.creep.calls === 4 && approx(live.modules.creep.avg, 0.04),
                "ARK-289: modules.creep is the sum over the role creeps (" + JSON.stringify(live.modules.creep) + ")");
            assert(logged.some((l) => l.indexOf("[creep:LapT] ") === 0 && l.indexOf("lap boom") !== -1),
                "ARK-289: a role exception is logged as [creep:<name>] like guard() did, and the loop goes on");
            assert(trafficSeen.length === 5 && trafficSeen.indexOf("LapN") !== -1 && live.modules.traffic.calls >= 1,
                "ARK-289: traffic.record still runs for every creep, a creep without role logic only gets it (traffic calls " + live.modules.traffic.calls + ")");
            assert(seenStruct.length === 2 && seenStruct[1].reads - seenStruct[0].reads === 1,
                "ARK-289: structures cost one getUsed() each too (reads " + JSON.stringify(seenStruct.map((s) => s.reads)) + ")");
            assert(live.structures.tower && live.structures.tower.calls === 2 && live.modules.structure.calls === 2 && approx(live.structures.tower.avg, 0.02),
                "ARK-289: structures.<type> and modules.structure keep their keys and call counts (" + JSON.stringify(live.structures.tower) + ")");
            assert(walks === 1, "ARK-289: the first tick walks Game.structures once (" + walks + ")");

            // 24 more ticks: no walk, the towers keep running; a new tower runs within 25 ticks
            const walksStart = walks;
            const firstTime = G.time;
            for (let i = 0; i < 10; i++) runTick();
            towers(3);
            const newTowerFrom = G.time;
            let newRan = null;
            for (let i = 0; i < 26 && newRan === null; i++) {
                runTick();
                if (seenStruct.some((s) => s.id === "lapTower3")) newRan = G.time;
            }
            const ranEveryTick = [1, 2].every((n) => {
                const ticks = seenStruct.filter((s) => s.id === "lapTower" + n).map((s) => s.time);
                return ticks.length === G.time - firstTime + 1;
            });
            assert(newRan !== null && newRan - newTowerFrom <= 25,
                "ARK-289: a tower built mid-run is dispatched within 25 ticks (after " + (newRan === null ? "never" : newRan - newTowerFrom) + ")");
            assert(ranEveryTick, "ARK-289: the towers already indexed run every single tick");
            assert(walks - walksStart <= 2, "ARK-289: " + (G.time - firstTime) + " ticks walked Game.structures " + (walks - walksStart) + " time(s), not once per tick");

            // the room-edge rule of cpu.throttle (ROADMAP 0195) is untouched
            seenRun.length = 0;
            G.creeps = {
                LapA: mkCreep("LapA", "lapRole", 10, 10), LapB: mkCreep("LapB", "lapRole", 11, 10),
                LapEdge: mkCreep("LapEdge", "lapRole", 0, 25), LapEdge2: mkCreep("LapEdge2", "lapRole", 25, 49),
            };
            global.Memory.settings = Object.assign({}, global.Memory.settings, { cpu: { throttle: { roles: ["lapRole"], every: 2, maxBand: "full" } } });
            cpuMeter.reset();
            runTick();
            assert(seenRun.length === 3, "ARK-289: cpu.throttle still skips every other non-edge creep and never an edge one (ran " + seenRun.length + " of 4)");
            assert(cpuMeter.live().roles.lapRole.calls === 3 && cpuTier.skippedNow()["role:lapRole"] === 1,
                "ARK-289: ...and a throttled creep is counted as skipped, not metered (" + JSON.stringify(cpuMeter.live().roles.lapRole) + ")");

            G.creeps = savedState.creeps; G.rooms = savedState.rooms; G.myRooms = savedState.myRooms;
            G.cpu.getUsed = savedState.getUsed; G.cpu.bucket = savedState.bucket; G.getObjectById = savedState.getObjectById;
            if (savedState.structuresDesc) Object.defineProperty(G, "structures", savedState.structuresDesc); else delete G.structures;
            global.Memory.creeps = savedState.memCreeps; global.Memory.structures = savedState.memStructures;
            global.Memory.rooms = savedState.memRooms; global.Memory.settings = savedState.memSettings;
            utils.traffic.record = savedState.record; structureLogic.tower = savedState.tower; structureLogic.lab = savedState.lab;
            if (savedState.lapRole === undefined) delete creepLogic.lapRole; else creepLogic.lapRole = savedState.lapRole;
            if (savedState.lapThrow === undefined) delete creepLogic.lapThrow; else creepLogic.lapThrow = savedState.lapThrow;
            structureIndex.reset();
            cpuMeter.reset();
            cpuTier.reset();
        }
    } finally {
        console.log = quietLog;
        global.Game = saved.game;
        global.Game.time = saved.time;
        global.Memory = saved.memory;
        structureIndex.track(logicTypes);
    }
};
