// ARK-289 block A (small): sampled labReport, due-gated boostExecutor.tick, quiet-room rampart pass.
// Each case proves the saving mechanism (fewer scans / calls) and that the results are unchanged.
module.exports = function (project, assert) {
    const path = require("path");
    const src = (n) => path.join(project, "src", n);
    const saved = { game: global.Game, memory: global.Memory };

    // --- labReport: classify one tick in sampleTicks, weighted by the elapsed ticks
    {
        const cache = require(src("utils/roomCache"));
        const originalByType = cache.structuresByType;
        try {
            const lab = (id, extra) => Object.assign({ id, cooldown: 0, mineralType: null, store: {}, isActive: () => true }, extra);
            const labs = {
                in1: lab("in1", { mineralType: "H", store: { H: 100 } }),
                in2: lab("in2", { mineralType: "O", store: { O: 100 } }),
                out: lab("out", { mineralType: "OH", store: { OH: 0 } }),
                spare: lab("spare"),
            };
            const room = { name: "SampleRoom" };
            const plan = { a: "H", b: "O", product: "OH", input1: "in1", input2: "in2", output: "out" };
            let scans = 0;
            cache.structuresByType = (r, type) => { scans++; return type === STRUCTURE_LAB ? Object.values(labs) : []; };
            const run = (sampleTicks, ticks) => {
                global.Memory = { settings: { labReport: { sampleTicks } }, rooms: { SampleRoom: { labReaction: plan } } };
                global.Game = Object.assign({}, saved.game, { time: 50000, myRooms: [room], getObjectById: (id) => labs[id] || null });
                delete require.cache[require.resolve(src("utils/labReport"))];
                const report = require(src("utils/labReport"));
                scans = 0;
                for (let i = 0; i < ticks; i++) {
                    Game.time++;
                    // the lab reacts on 3 ticks out of 4 and is cooling down on the 4th
                    labs.out.cooldown = i % 4 === 3 ? 5 : 0;
                    if (i % 4 !== 3) report.recordRun(labs.out, 5, "OH");
                    report.observe();
                }
                return { c: Memory.labReport.SampleRoom, report, scans };
            };
            const exact = run(1, 200), sampled = run(5, 200);
            assert(exact.scans === 200 && sampled.scans === 40,
                "ARK-289 labReport: sampling classifies 40 of 200 ticks instead of 200 (scans " + sampled.scans + " vs " + exact.scans + ")");
            // the ticks after the last sample are counted by the next one, so up to sampleTicks-1
            // trail; every counter stays in the same proportion as the exact run
            const t = sampled.c.ticks;
            assert(t > 200 - 5 && t <= 200 && exact.c.ticks === 200 && sampled.c.labTicks === 4 * t && sampled.c.outputTicks === t &&
                sampled.c.inputTicks === 2 * t && sampled.c.unassigned === t,
                "ARK-289 labReport: sample weights keep ticks / labTicks / outputTicks in real ticks (got " + JSON.stringify(sampled.c) + ")");
            const sum = Object.values(sampled.c.states).reduce((s, v) => s + v, 0);
            assert(sum === sampled.c.outputTicks, "ARK-289 labReport: weighted states still add up to the output lab-ticks");
            const a = exact.report.summary("SampleRoom"), b = sampled.report.summary("SampleRoom");
            assert(a.busy === 1 && b.busy === 1 && a.outputLabs === b.outputLabs && a.assignedShare === b.assignedShare && b.evidence === a.evidence,
                "ARK-289 labReport: busy / outputLabs / assignedShare read the same sampled or exact (" + JSON.stringify(b) + ")");
            assert(Math.abs(b.amountPerTick - a.amountPerTick) < 2.5 && b.amountPerTick > 0,
                "ARK-289 labReport: amount per tick stays within sampling error (" + b.amountPerTick + " vs " + a.amountPerTick + ")");

            // confirm() stays exact: a claim made on a non-sample tick is confirmed the next tick
            global.Memory = { settings: { labReport: { sampleTicks: 5 } }, rooms: { SampleRoom: { labReaction: plan } } };
            global.Game = Object.assign({}, saved.game, { time: 60000, myRooms: [room], getObjectById: (id) => labs[id] || null });
            delete require.cache[require.resolve(src("utils/labReport"))];
            const rep = require(src("utils/labReport"));
            labs.out.room = room;
            rep.observe(); // sample tick
            Game.time++; labs.out.cooldown = 0; rep.recordRun(labs.out, 5, "OH"); rep.observe(); // not a sample tick
            Game.time++; labs.out.cooldown = 10; rep.observe(); // confirm tick, still not a sample
            assert(Memory.labReport.SampleRoom.confirmed === 1 && Memory.labReport.SampleRoom.confirmedAmount === 5 && Memory.labReport.SampleRoom.ticks === 1,
                "ARK-289 labReport: a pending claim is confirmed on the very next tick even between samples (got " + JSON.stringify(Memory.labReport.SampleRoom) + ")");
        } finally {
            cache.structuresByType = originalByType;
            global.Game = saved.game; global.Memory = saved.memory;
        }
    }

    // --- boostExecutor.tick: nothing runs unless a record exists or a plan is due
    {
        const census = require(src("utils/census")), logistics = require(src("utils/boostLogistics"));
        const labReservations = require(src("utils/labReservations"));
        const original = { byRole: census.creepsByRole, enabled: logistics.enabled, all: labReservations.all };
        try {
            global.Memory = { settings: { boost: { planInterval: 50 } }, rooms: { BX1: {}, BX2: {}, BX3: {} } };
            global.Game = Object.assign({}, saved.game, { time: 70000, creeps: {} });
            let enabledCalls = 0, roleScans = 0, builders = [];
            logistics.enabled = () => { enabledCalls++; return true; };
            census.creepsByRole = () => { roleScans++; return builders; };
            const recs = {};
            labReservations.all = (name) => recs[name] || {};
            delete require.cache[require.resolve(src("utils/boostExecutor"))];
            const ex = require(src("utils/boostExecutor"));
            const names = ["BX1", "BX2", "BX3", "W12N34", "E5S6", "W1N1", "E10S10"];
            const roomOf = (name) => ({ name });
            const planTicks = {};
            names.forEach((n) => { planTicks[n] = []; });
            for (let i = 0; i < 400; i++) {
                Game.time = 70000 + i;
                names.forEach((n) => { const before = roleScans; ex.tick(roomOf(n)); if (roleScans > before) planTicks[n].push(Game.time); });
            }
            const total = names.reduce((s, n) => s + planTicks[n].length, 0);
            assert(enabledCalls === total, "ARK-289 boostExecutor: an idle room (no record, no plan due) returns before any other work (" + enabledCalls + " enabled checks for " + total + " plans)");
            assert(total <= names.length * 4 && total >= names.length * 3, "ARK-289 boostExecutor: no-candidate-builder backs off to 2x the plan interval (" + total + " plans in 400 ticks over " + names.length + " rooms)");
            assert(planTicks.BX1.every((t, i, a) => i === 0 || t - a[i - 1] === 100), "ARK-289 boostExecutor: the back-off gap is exactly 2 x boost.planInterval");
            const firsts = new Set(names.map((n) => planTicks[n][0]));
            assert(firsts.size > 1 && names.every((n) => planTicks[n][0] - 70000 < 50), "ARK-289 boostExecutor: first plans are staggered inside one interval (" + [...firsts].join(",") + ")");

            // a record keeps confirm() running every tick, without waiting for the plan
            const room = roomOf("BX1");
            const reset = () => { delete require.cache[require.resolve(src("utils/boostExecutor"))]; return require(src("utils/boostExecutor")); };
            const ex2 = reset();
            Game.time = 80000;
            ex2.tick(room); // first sight schedules the plan, nothing else
            const nextAt = ex2.nextPlan.BX1;
            let confirms = 0;
            recs.BX1 = { lab1: { managedBy: "boostLogistics", state: "applying", appliedTick: Game.time - 5, ownerCreepId: "gone" } };
            const labObjects = Game.getObjectById;
            Game.getObjectById = () => null;
            Memory.rooms.BX1.labBoostReservations = recs.BX1;
            const cancel = logistics.cancel;
            logistics.cancel = () => { confirms++; return true; };
            Game.time = 80001;
            ex2.tick(room);
            logistics.cancel = cancel; Game.getObjectById = labObjects;
            assert(Game.time < nextAt && confirms === 1 && roleScans >= 0,
                "ARK-289 boostExecutor: a room with a record still confirms every tick although no plan is due");
        } finally {
            census.creepsByRole = original.byRole; logistics.enabled = original.enabled; labReservations.all = original.all;
            global.Game = saved.game; global.Memory = saved.memory;
        }
    }

    // --- rampart.runRoom: a quiet room re-verifies its gates every 5 ticks, any ally / threat the same tick
    {
        const roomCache = require(src("utils/roomCache")), gates = require(src("utils/rampartGates"));
        const rampart = require(src("structures/rampart"));
        const original = { foreign: roomCache.foreignCreeps, ensure: gates.ensure };
        try {
            global.Memory = { settings: { allies: ["Friend"] }, rooms: {} };
            global.Game = Object.assign({}, saved.game, { time: 90000 });
            let foreign = [], ensures = 0, publicNow = false, setCalls = 0;
            const gate = { id: "g1", get isPublic() { return publicNow; }, setPublic(v) { publicNow = v; setCalls++; } };
            const info = { ids: ["g1"], dirty: false };
            roomCache.foreignCreeps = () => foreign;
            gates.ensure = () => { ensures++; return info; };
            global.Game.getObjectById = (id) => (id === "g1" ? gate : null);
            const room = { name: "RampQuiet", controller: { my: true }, find: () => [] };
            rampart.resetSweep();
            const step = (list) => { foreign = list; Game.time++; rampart.runRoom(room); };
            for (let i = 0; i < 10; i++) step([]);
            assert(ensures === 2 && !publicNow && setCalls === 0, "ARK-289 rampart: a quiet room runs ensure() on 2 of 10 ticks, not 10 (" + ensures + ")");
            const friend = { owner: { username: "Friend" }, body: [] };
            step([friend]);
            assert(publicNow && setCalls === 1, "ARK-289 rampart: an ally opens the gate on the very tick it appears, mid-quiet-window");
            step([friend]);
            const withAlly = ensures;
            step([friend]);
            assert(ensures === withAlly + 1 && publicNow && setCalls === 1, "ARK-289 rampart: while an ally is present every tick takes the full pass");
            const claimer = { owner: { username: "Bad" }, body: [{ type: CLAIM, hits: 100 }] };
            step([friend, claimer]);
            assert(!publicNow && setCalls === 2, "ARK-289 rampart: a threat closes the gate on the same tick");
            step([]); // first quiet tick: the closing pass was a threat tick, so verify again
            const before = ensures;
            for (let i = 0; i < 4; i++) step([]);
            assert(ensures - before <= 1 && !publicNow, "ARK-289 rampart: after the threat leaves, verification is back to the 5-tick cadence");
            publicNow = true; // someone else left the gate public: the next 5-tick pass closes it
            for (let i = 0; i < 5; i++) step([]);
            assert(!publicNow, "ARK-289 rampart: a stray public gate is still closed by the periodic verification");
        } finally {
            roomCache.foreignCreeps = original.foreign; gates.ensure = original.ensure;
            global.Game = saved.game; global.Memory = saved.memory;
        }
    }
};
