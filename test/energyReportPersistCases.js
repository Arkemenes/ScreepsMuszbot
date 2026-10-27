// ROADMAP 0211: the energyReport block rings survive a global reset (every deploy) through one
// RawMemory segment - round trip, gap accounting, coverage after a short reset, corrupt payloads,
// the size bound and the shared active-segment set.
module.exports = function (project, assert) {
    const path = require("path");
    const src = (n) => path.join(project, "src/utils", n);
    const SEG = 77;
    const UK = ["actions", "unknown", "zeroEffect", "energy", "effect", "energyLower", "energyUpper", "upperUnavailable"];
    const saved = { game: global.Game, memory: global.Memory, raw: global.RawMemory };
    const ledger = require(src("energyLedger"));
    const originalLedger = { actedIds: ledger.actedIds, tickCategories: ledger.tickCategories, tickUpgradeRoles: ledger.tickUpgradeRoles };
    const energyReport = require(src("energyReport"));
    const store = require(src("energyReportStore"));
    const marketHistory = require(src("marketHistoryStore"));
    const originalMarketIds = marketHistory.activeSegmentIds;
    // a fresh planStore, bound to the marketHistoryStore instance stubbed below
    const planPath = require.resolve(src("planStore"));
    const planSaved = require.cache[planPath];
    delete require.cache[planPath];
    const planStore = require(planPath);
    const bbPath = require.resolve(src("boostBreakeven"));
    const bbSaved = require.cache[bbPath];
    const canon = (v) => JSON.stringify(v);

    // a complete block with every field energyReport.observe() writes
    function block(t, n, i, over) {
        return Object.assign({ t, n, last: t + n - 1,
            spend: { build: 20 + i, upgrade: 30 + (i % 7), repairNormal: 4 + (i % 3) },
            roles: { builder: [4, 2 + (i % 3)], upgrader: [3, 3] },
            workers: 7, workersActing: 5 + (i % 3), stored: 100000 + i * 37 - (i % 5) * 91,
            level: 6, progress: 1000 + i * 53, progressTotal: 900000,
            upgrade: { ok: n, off: 0, fault: 0,
                roles: { upgrader: { actions: 3, unknown: 0, zeroEffect: i % 2, energy: 30 + i, effect: 28.5 + i, energyLower: 28,
                    energyUpper: 31.25, upperUnavailable: 0 } },
                reasons: i % 4 === 0 ? { cap: 1 } : {} } }, over || {});
    }
    const encodeOpts = (now, maxBytes) => ({ now, size: 10, maxBytes: maxBytes || 95000, upgradeKeys: UK });

    try {
        // --- 1. round trip: gaps, a short block, a room without controller, the open tail left out ---
        const ringA = [], ringB = [];
        let cursor = 1000;
        for (let i = 0; i < 20; i++) {
            if (i === 8) cursor += 25;
            const n = i === 12 ? 4 : 10;
            ringA.push(block(cursor, n, i));
            ringB.push(block(cursor, n, i + 3, { level: undefined, progress: undefined, progressTotal: undefined }));
            cursor += n;
        }
        const completeA = ringA.slice();
        ringA.push(block(cursor, 3, 99));
        const encoded = store.encode({ A: ringA, B: ringB }, encodeOpts(cursor + 3));
        const decoded = store.decode(encoded.raw);
        assert(decoded.ok && canon(decoded.blocks.A) === canon(completeA) && canon(decoded.blocks.B) === canon(ringB),
            "0211 round trip: complete blocks come back identical (gaps, short block, missing controller), the open tail is not persisted");
        assert(!encoded.truncated && encoded.level === 0 && typeof encoded.raw === "string",
            "0211 round trip: a small ring is stored at full resolution");

        const broken = JSON.parse(encoded.raw);
        broken.rooms.A.w = [];
        const partial = store.decode(JSON.stringify(broken));
        assert(partial.ok && partial.blocks.A === undefined && partial.blocks.B.length === ringB.length,
            "0211 corrupt column: one inconsistent room is skipped, the others still load");

        // --- shared simulation: one room with a builder pair and an upgrader --------------------
        let stored = 5000, progress = 0;
        const room = { name: "PersistRoom",
            controller: { level: 6, my: true, get progress() { return progress; }, progressTotal: 1000000 },
            get storage() { return { store: { energy: stored } }; }, terminal: null, find: () => [] };
        const body = (n) => Array.from({ length: n }, () => ({ type: WORK })).concat([{ type: CARRY }, { type: MOVE }]);
        const creep = (id, role, work) => ({ id, name: id, room, memory: { role }, body: body(work) });
        global.Memory = { settings: { energyReport: { autoTicks: 0, sampleTicks: 10, windowTicks: 100, persist: { saveTicks: 10 } } },
            rooms: {} };
        global.RawMemory = { segments: { [SEG]: "" }, setActiveSegments() {} };
        global.Game = Object.assign({}, saved.game, { time: 1000, myRooms: [room],
            creeps: { b1: creep("b1", "builder", 2), b2: creep("b2", "builder", 2), u1: creep("u1", "upgrader", 3) } });
        ledger.actedIds = () => new Set(["b1", "u1"]);
        ledger.tickCategories = () => ({ build: 2, upgrade: 3 });
        ledger.tickUpgradeRoles = () => ({ status: "ok", roles: { upgrader: { actions: 1, unknown: 0, zeroEffect: 0, energy: 3, effect: 3,
            energyLower: 3, energyUpper: 3.5, upperUnavailable: 0, reasons: { cap: 1 } } } });
        const run = (from, to) => {
            for (let t = from; t <= to; t++) { Game.time = t; stored += 5; progress += 3; energyReport.observe(); }
        };

        // --- 2. a reset in the middle of a window keeps the earlier blocks and counts the gap ---
        store.bindSegment(SEG);
        energyReport.reset();
        run(1000, 1064);
        const persisted = RawMemory.segments[SEG];
        const saves = store.status().saves;
        assert(typeof persisted === "string" && persisted.length > 2 && store.decode(persisted).ok && saves >= 5,
            "0211 save: complete blocks are written to the segment when a block closes (got " + saves + " saves)");
        energyReport.resetHeap(); // the deploy: the heap goes, the segment stays
        store.bindSegment(SEG);
        run(1070, 1099);
        const r = energyReport.report("PersistRoom", 100);
        assert(r.observedTicks === 90 && r.fromTick === 1000 && r.toTick === 1099 && r.coverage === 0.9,
            "0211 reset mid-window: prior blocks are restored, only the unobserved ticks are missing (got " +
            JSON.stringify({ o: r.observedTicks, f: r.fromTick, t: r.toTick }) + ")");
        assert(r.upgrade.gapTicks === 10 && store.status().outcome === "restored" && store.status().restoredBlocks === 6,
            "0211 reset mid-window: the ticks between the last persisted block and the first live one show as gapTicks (got " +
            r.upgrade.gapTicks + ")");
        assert(r.spend.build === 180 && r.spend.upgrade === 270 && r.utilization.builder.ratio === 0.5 &&
            r.upgrade.complete && r.upgrade.attributedTicks === 90 && Math.abs(r.upgrade.roles.upgrader.energyUpperPerTick - 3.5) < 1e-9 &&
            r.upgrade.reasons.cap === 90,
            "0211 reset mid-window: spend, utilization and upgrade attribution of restored blocks count like live ones, no zero activity in the gap");
        const subs = energyReport.subwindowRates("PersistRoom", 100, 50);
        assert(subs.length === 2 && subs[0].coverage === 1 && subs[0].rate === 5 && subs[1].coverage === 0.8,
            "0211 readiness: subwindow coverage shows the gap, rates of restored subwindows are kept (got " + JSON.stringify(subs) + ")");

        // --- late restore: the segment becomes readable a few ticks after the reset -------------
        energyReport.resetHeap();
        delete RawMemory.segments[SEG];
        store.bindSegment(SEG);
        run(1070, 1074);
        assert(RawMemory.segments[SEG] === undefined && !store.resolved(),
            "0211 late restore: nothing is saved over a segment that has not been read yet");
        RawMemory.segments[SEG] = persisted;
        run(1075, 1099);
        const late = energyReport.report("PersistRoom", 100);
        assert(late.observedTicks === 90 && late.fromTick === 1000 && store.status().outcome === "restored",
            "0211 late restore: blocks arriving after live ones are merged without double counting (got " + late.observedTicks + ")");

        // --- dedupe: a persisted block overlapping the first live block is the same observation ---
        energyReport.resetHeap();
        RawMemory.segments[SEG] = store.encode({ PersistRoom: [block(1000, 10, 0), block(1060, 10, 1)] }, encodeOpts(1064)).raw;
        store.bindSegment(SEG);
        run(1065, 1099);
        const dup = energyReport.report("PersistRoom", 100);
        assert(dup.observedTicks === 45 && store.status().restoredBlocks === 1,
            "0211 dedupe: a restored block that overlaps the live ring is dropped, not counted twice (got " + dup.observedTicks + ")");

        // --- 3. a short reset keeps coverage >= 0.9, so the boost evidence is not lost -----------
        global.Memory.settings.energyReport = { autoTicks: 0, sampleTicks: 10, persist: { saveTicks: 30 } };
        store.bindSegment(SEG);
        energyReport.reset();
        run(2000, 3615);
        const cadence = store.status().saves;
        assert(cadence >= 50 && cadence <= 58,
            "0211 save cadence: one serialization per saveTicks, not per tick (got " + cadence + " saves in 1616 ticks)");
        energyReport.resetHeap();
        store.bindSegment(SEG);
        run(3625, 3664);
        const ctx = energyReport.context("PersistRoom");
        assert(ctx && ctx.coverage >= 0.9 && ctx.coverage <= 1 && ctx.observedTicks > 1400,
            "0211 coverage: after a short reset the full window still answers context() (got " + energyReport.report("PersistRoom").coverage + ")");
        delete require.cache[bbPath]; // bind boostBreakeven to the energyReport instance under test
        const breakeven = require(src("boostBreakeven"));
        const constants = { workType: WORK, buildPower: 5, repairPower: 100, repairCost: 0.01 };
        const evidence = breakeven.actionEvidence("PersistRoom", body(4), 1500, constants);
        assert(evidence && evidence.actions.some((a) => a.action === "build"),
            "0211 boost: actionEvidence keeps its builder evidence across the reset (no no-action-evidence for ~1350 ticks)");
        // control: without persistence the window restarts and the evidence is lost
        global.Memory.settings.energyReport.persist.enabled = false;
        energyReport.reset();
        run(3700, 3739);
        assert(energyReport.context("PersistRoom") === null && breakeven.actionEvidence("PersistRoom", body(4), 1500, constants) === null,
            "0211 control: persist.enabled = false restarts the window as before");

        // --- 4. corrupt, old-version and foreign payloads are ignored and overwritten ------------
        global.Memory.settings.energyReport = { autoTicks: 0, sampleTicks: 10, windowTicks: 100, persist: { saveTicks: 10 } };
        const payloads = [["corrupt", "{not json"], ["version", JSON.stringify({ v: 0, k: "energyReport", rooms: {} })],
            ["foreign", JSON.stringify({ room: "W1N1", buildings: [] })]];
        for (const [reason, payload] of payloads) {
            energyReport.resetHeap();
            RawMemory.segments[SEG] = payload;
            store.bindSegment(SEG);
            run(1000, 1015);
            const rr = energyReport.report("PersistRoom", 100);
            const status = store.status();
            assert(status.outcome === "ignored" && status.error === reason && rr.observedTicks === 16 &&
                typeof RawMemory.segments[SEG] === "string" && store.decode(RawMemory.segments[SEG]).ok,
                "0211 fail soft: a " + reason + " segment is ignored and overwritten by the next save (got " + status.outcome + "/" + status.error + ")");
        }
        energyReport.resetHeap();
        global.Memory.settings.energyReport.persist.restoreWaitTicks = 5;
        delete RawMemory.segments[SEG];
        store.bindSegment(SEG);
        run(1000, 1015);
        assert(store.status().outcome === "unreadable" && typeof RawMemory.segments[SEG] === "string",
            "0211 fail soft: a segment that never becomes readable stops blocking saves after restoreWaitTicks");

        // --- 5. size bound with realistic data: 8 rooms x 151 blocks of 10 ticks ----------------
        let seed = 12345;
        const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
        const big = {};
        const bigNow = 5000 + 1510 + 5;
        for (let k = 0; k < 8; k++) {
            const ring = [];
            let progressNow = 100000, storedNow = 300000;
            for (let i = 0; i < 151; i++) {
                progressNow += Math.floor(rnd() * 1500);
                storedNow += Math.floor(rnd() * 6000) - 3000;
                ring.push({ t: 5000 + i * 10, n: 10, last: 5009 + i * 10,
                    spend: { build: 1 + Math.floor(rnd() * 800), upgrade: 1 + Math.floor(rnd() * 1500), repairNormal: 1 + Math.floor(rnd() * 90),
                        repairRampart: 1 + Math.floor(rnd() * 300), spawn: 1 + Math.floor(rnd() * 300), towerRepair: 1 + Math.floor(rnd() * 150) },
                    roles: { miner: [10, 8], builder: [8, Math.floor(rnd() * 9)], upgrader: [15, Math.floor(rnd() * 16)], hauler: [2, 1] },
                    workers: 23, workersActing: Math.floor(rnd() * 24), stored: storedNow, level: 7, progress: progressNow,
                    progressTotal: 2700000 + k,
                    upgrade: { ok: 10, off: 0, fault: 0,
                        roles: { upgrader: { actions: 10, unknown: 0, zeroEffect: Math.floor(rnd() * 3), energy: Math.round(rnd() * 20000) / 100,
                                effect: Math.round(rnd() * 30000) / 100, energyLower: Math.round(rnd() * 18000) / 100,
                                energyUpper: Math.round(rnd() * 21000) / 100, upperUnavailable: 0 },
                            builder: { actions: 6, unknown: 0, zeroEffect: 0, energy: Math.round(rnd() * 9000) / 100, effect: Math.round(rnd() * 9000) / 100,
                                energyLower: Math.round(rnd() * 8000) / 100, energyUpper: Math.round(rnd() * 9500) / 100, upperUnavailable: 0 } },
                        reasons: rnd() < 0.1 ? { cap: 1 } : {} } });
            }
            big["Room" + k] = ring;
        }
        const sumOf = (blocks, pick) => blocks.reduce((s, b) => s + pick(b), 0);
        const wrote = store.encode(big, encodeOpts(bigNow));
        console.log("[0211] realistic 8 rooms x 151 blocks: " + wrote.raw.length + " chars, ladder level " + wrote.level +
            ", truncated " + wrote.truncated + ", blocks " + wrote.blocks);
        const read = store.decode(wrote.raw);
        let exact = read.ok && !wrote.truncated;
        for (const name of Object.keys(big)) {
            const got = read.blocks[name] || [];
            exact = exact && got.length > 0 && got[got.length - 1].last === big[name][150].last &&
                sumOf(got, (b) => b.n) === 1510 && sumOf(got, (b) => b.spend.build) === sumOf(big[name], (b) => b.spend.build) &&
                Math.abs(sumOf(got, (b) => b.upgrade.roles.upgrader.energy) - sumOf(big[name], (b) => b.upgrade.roles.upgrader.energy)) < 1e-6;
        }
        assert(wrote.raw.length <= 95000 && wrote.raw.length < 100 * 1024 && exact,
            "0211 size: 8 rooms x 151 blocks fit one segment (" + wrote.raw.length + " chars) with the whole window covered and every total exact");

        // over a tight bound the history gets coarser first, then the oldest blocks go; the newest always stay
        const tight = store.encode(big, encodeOpts(bigNow, 30000));
        const tightRead = store.decode(tight.raw);
        const newestKept = Object.keys(big).every((name) => {
            const got = tightRead.blocks[name] || [];
            return got.length > 0 && got[got.length - 1].last === big[name][150].last;
        });
        assert(tight.raw.length <= 30000 && newestKept && (tight.level > 0 || tight.truncated),
            "0211 size: over the bound the oldest history is coarsened or dropped, never the newest (" + tight.raw.length +
            " chars, level " + tight.level + ", truncated " + tight.truncated + ")");
        const tiny = store.encode(big, encodeOpts(bigNow, 8000));
        const tinyRead = store.decode(tiny.raw);
        const tinyKept = Object.keys(tinyRead.blocks).every((name) => {
            const got = tinyRead.blocks[name];
            return got[got.length - 1].last === big[name][150].last;
        });
        assert(tiny.raw.length <= 8000 && tiny.truncated && tinyRead.ok && tinyKept,
            "0211 size: when nothing else fits, the newest blocks that fit are kept and the payload says so (truncated)");

        // --- 6. the active segment set keeps every existing user ---------------------------------
        global.Memory.settings.energyReport = { persist: {} };
        let active = [];
        RawMemory.setActiveSegments = (ids) => { active = ids.slice(); };
        Memory.planSegments = {};
        Game.myRooms = ["A1", "A2", "A3"].map((name) => ({ name }));
        const planIds = Game.myRooms.map((rm) => planStore.segmentId(rm.name));
        marketHistory.activeSegmentIds = () => [9];
        RawMemory.segments = {};
        store.reset(); // a fresh reset: the restore is pending
        planStore.activate();
        const reportId = Memory.planSegments._energyReport;
        assert(Number.isInteger(reportId) && reportId >= 10 && planIds.indexOf(reportId) === -1 && store.status().segment === reportId,
            "0211 segments: the report takes a free planStore id, distinct from every plan (got " + reportId + ")");
        assert(active.indexOf(9) !== -1 && planIds.every((id) => active.indexOf(id) !== -1) && active.indexOf(reportId) !== -1 &&
            new Set(active).size === active.length,
            "0211 segments: while the restore is pending the active set holds market history's root and every city plan, plus the report (got " + active + ")");
        // once the restore resolved the report gives its slot back (it is only written from then on)
        RawMemory.segments = { [reportId]: "" };
        assert(store.poll(5000) !== null && store.resolved(), "0211 segments (setup): an empty readable segment resolves the restore");
        planStore.activate();
        assert(active.indexOf(reportId) === -1 && active.indexOf(9) !== -1 && planIds.every((id) => active.indexOf(id) !== -1) && active.length === 4,
            "0211 segments: after the restore the report no longer holds an active slot (got " + active + ")");
        // eight owned rooms while market history hydrates a page: 2 + 8 fills the ten slots, no plan is displaced
        Memory.planSegments = {};
        Game.myRooms = Array.from({ length: 8 }, (_, i) => ({ name: "H" + i }));
        const eightIds = Game.myRooms.map((rm) => planStore.segmentId(rm.name));
        marketHistory.activeSegmentIds = () => [9, 0];
        RawMemory.segments = {};
        planStore.activate();
        assert(active.length <= 10 && active.indexOf(9) !== -1 && active.indexOf(0) !== -1 && eightIds.every((id) => active.indexOf(id) !== -1),
            "0211 segments: the report never displaces an owned room's plan or the market history pages (got " + active + ")");

        // review 7: eight plans + the market root used to leave the tenth slot to the report forever, so a
        // plan of a room we do not own (preview) was never read again after a reset
        marketHistory.activeSegmentIds = () => [9];
        const slotA = planStore.segmentId("PreviewA");
        planStore.activate();
        const lateReportId = Memory.planSegments._energyReport;
        assert(lateReportId === undefined || active.indexOf(lateReportId) === -1,
            "0211 segments: after hydration the report is not kept active (got " + active + ")");
        assert(active.length === 10 && active.indexOf(slotA) !== -1 && eightIds.every((id) => active.indexOf(id) !== -1) && active.indexOf(9) !== -1,
            "0211 segments: eight owned plans + root leave the tenth slot to a preview plan, not to the report (got " + active + ")");
        // a segment read this tick without content holds no plan: the next preview gets the single free slot first
        const slotB = planStore.segmentId("PreviewB");
        RawMemory.segments = { [slotA]: "" };
        planStore.activate();
        assert(active.length === 10 && active.indexOf(slotB) !== -1 && active.indexOf(slotA) === -1,
            "0211 segments: a preview segment known to be empty does not starve the next plan (got " + active + ")");
        // a plan parsed in the heap needs no slot any more: the other preview is served
        RawMemory.segments = { [slotA]: JSON.stringify({ room: "PreviewA", buildings: [], mincutBoundries: [] }) };
        assert(planStore.getPlan("PreviewA") !== null, "0211 segments (setup): the preview plan parses from its segment");
        planStore.activate();
        assert(active.length === 10 && active.indexOf(slotB) !== -1 && active.indexOf(slotA) === -1,
            "0211 segments: a preview plan already in the heap releases its slot to the next one (got " + active + ")");
        delete Memory.planSegments.PreviewA; delete Memory.planSegments.PreviewB;

        // review 4: root + a history page + eight plans already fill ten segments, and the report segment is
        // not among them. A save used to add it as an eleventh key (also after the restore timed out).
        Memory.planSegments = {};
        Game.myRooms = Array.from({ length: 8 }, (_, i) => ({ name: "K" + i }));
        const kIds = Game.myRooms.map((rm) => planStore.segmentId(rm.name));
        marketHistory.activeSegmentIds = () => [9, 0];
        store.reset();
        RawMemory.segments = {};
        planStore.activate();
        const rid = Memory.planSegments._energyReport;
        assert(active.length === 10 && active.indexOf(rid) !== -1 && active.indexOf(9) !== -1 && active.indexOf(0) === -1 && kIds.every((id) => active.indexOf(id) !== -1),
            "0211 segments: a pending restore takes the slot of the hydrating history page, never an owned plan's (got " + active + ")");
        RawMemory.segments = {};
        [9, 0].concat(kIds).forEach((id) => { RawMemory.segments[id] = "{}"; });
        store.poll(7000);
        assert(store.poll(7030) !== null && store.status().outcome === "unreadable", "0211 segments (setup): the restore timed out unread");
        const ring = { PersistRoom: [block(1000, 10, 0)] };
        const saveOpts = { now: 7031, size: 10, upgradeKeys: UK };
        assert(store.save(ring, saveOpts) === false && Object.keys(RawMemory.segments).length === 10 && RawMemory.segments[rid] === undefined &&
            store.status().deferred === true && store.writePending() && store.due(7032, false, 10),
            "0211 segments: with ten segments already present a save is deferred and never writes an eleventh key");
        planStore.activate();
        assert(active.length === 9 && active.indexOf(0) === -1 && active.indexOf(9) !== -1 && kIds.every((id) => active.indexOf(id) !== -1),
            "0211 segments: a deferred save frees one slot (the history page first), no owned plan is dropped (got " + active + ")");
        RawMemory.segments = {};
        active.forEach((id) => { RawMemory.segments[id] = "{}"; });
        assert(store.save(ring, { now: 7033, size: 10, upgradeKeys: UK }) === true && Object.keys(RawMemory.segments).length === 10 &&
            store.decode(RawMemory.segments[rid]).ok && store.status().deferred === false && !store.writePending(),
            "0211 segments: the deferred save lands on the next tick as the tenth key");
        planStore.activate();
        planStore.activate();
        assert(active.length === 10 && active.indexOf(0) !== -1 && active.indexOf(rid) === -1,
            "0211 segments: once written, the activation returns to the full set (history page back, report released) (got " + active + ")");
        // a new room allocated after the report cannot collide with it
        const later = planStore.segmentId("Hlater");
        assert(later !== Memory.planSegments._energyReport && eightIds.indexOf(later) === -1,
            "0211 segments: rooms allocated after the report get distinct ids");
        // disabled: no id is requested or bound
        Memory.planSegments = {};
        global.Memory.settings.energyReport = { persist: { enabled: false } };
        marketHistory.activeSegmentIds = () => [9];
        planStore.activate();
        assert(Memory.planSegments._energyReport === undefined && store.status().segment === null,
            "0211 segments: energyReport.persist.enabled = false requests no segment");

        // second review 4: eight owned plans + the market root leave ONE free slot; two empty previews used to
        // take turns on it (a segment is known empty only while it is active) and a third, wanted one never ran
        Memory.planSegments = {};
        Game.myRooms = Array.from({ length: 8 }, (_, i) => ({ name: "G" + i }));
        const gIds = Game.myRooms.map((rm) => planStore.segmentId(rm.name));
        const emptyA = planStore.segmentId("EmptyA"), emptyB = planStore.segmentId("EmptyB"), wanted = planStore.segmentId("WantedP");
        marketHistory.activeSegmentIds = () => [9];
        const wantedPlan = JSON.stringify({ room: "WantedP", buildings: [], mincutBoundries: [] });
        const served = [];
        active = [];
        for (let t = 0; t < 12; t++) {
            // the server makes last tick's active segments readable now
            RawMemory.segments = {};
            active.forEach((id) => { RawMemory.segments[id] = id === wanted ? wantedPlan : ""; });
            planStore.activate();
            served.push(active.filter((id) => gIds.indexOf(id) === -1 && id !== 9)[0]);
        }
        assert(served.indexOf(wanted) !== -1 && served.indexOf(wanted) <= 3 && gIds.every((id) => active.indexOf(id) !== -1) && active.length <= 10,
            "0211 segments: two known-empty previews cannot keep a third, wanted one out of the free slot (slot per tick " + served + ")");
        assert(served.indexOf(emptyA) !== -1 && served.indexOf(emptyB) !== -1 && served.slice(served.indexOf(wanted) + 1).every((id) => id === wanted || id === emptyA || id === emptyB),
            "0211 segments: every preview is probed once, the empty ones are remembered and only revisited after the wanted one");
        assert(planStore.getPlan("WantedP") !== null, "0211 segments (setup): the wanted preview plan parses once its slot was served");
    } finally {
        ledger.actedIds = originalLedger.actedIds;
        ledger.tickCategories = originalLedger.tickCategories;
        ledger.tickUpgradeRoles = originalLedger.tickUpgradeRoles;
        marketHistory.activeSegmentIds = originalMarketIds;
        if (bbSaved) require.cache[bbPath] = bbSaved; else delete require.cache[bbPath];
        if (planSaved) require.cache[planPath] = planSaved; else delete require.cache[planPath];
        store.bindSegment(null);
        energyReport.reset();
        global.Game = saved.game;
        global.Memory = saved.memory;
        global.RawMemory = saved.raw;
    }
};
