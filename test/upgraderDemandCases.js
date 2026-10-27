// ROADMAP 0209 T1-T4 (ARK-204): observation tranche of the on-demand upgrader. Role-attributed
// upgrade estimates in the WORK resolver, the ledger's read-only view, energyReport blocks with a
// separate controller delta, and an observe-only diagnostic that never changes the target.
module.exports = function (project, assert) {
    const path = require("path");
    const src = (n) => path.join(project, "src", n);
    const workModel = require(src("utils/energyWork"));
    const ledger = require(src("utils/energyLedger"));
    const saved = { time: Game.time, game: global.Game, memory: global.Memory, settings: Memory.settings,
        power: global.UPGRADE_CONTROLLER_POWER, buildPower: global.BUILD_POWER, create: workModel.create,
        acted: ledger.actedIds, categories: ledger.tickCategories, roles: ledger.tickUpgradeRoles };
    const worker = (id, role, work, energy, room = "UpgRoomA") => ({ id, name: id, room: { name: room },
        memory: role === undefined ? {} : { role },
        body: Array.from({ length: work }, () => ({ type: WORK, hits: 100 })),
        store: { energy, getCapacity: () => 100, getFreeCapacity: () => 100 - energy } });
    const sum = (roles, key) => Object.values(roles || {}).reduce((s, r) => s + r[key], 0);
    try {
        // --- T1: the resolver attributes upgrade energy/effect per role in the same pass ---
        const tick = 900000;
        let model = workModel.create(tick);
        const shared = { id: "ctl-shared", level: 7 };
        const up = model.stateFor(worker("u1", "upgrader", 3, 100));
        const bd = model.stateFor(worker("b1", "builder", 2, 50));
        const hp = model.stateFor(worker("h1", "helper", 4, 100));
        const anon = model.stateFor(worker("x1", undefined, 1, 100));
        for (const s of [up, bd, hp, anon]) model.accept(s, "upgradeController", [shared]);
        model.accept(bd, "build", [{ id: "site", progress: 0, progressTotal: 1000 }]);
        const first = model.resolve(false);
        const roles = first.rooms.UpgRoomA && first.rooms.UpgRoomA.upgradeRoles;
        assert(roles && roles.upgrader && roles.builder && roles.helper && roles._unknown,
            "0209 role attribution: upgrader, builder, helper and a role-less creep keep separate buckets (got " +
            JSON.stringify(roles && Object.keys(roles)) + ")");
        assert(roles && !roles.undefined && roles._unknown.actions === 1,
            "0209 role attribution: a missing role lands in its own _unknown bucket, never 'undefined' or another role");
        assert(roles && roles.upgrader.energy === 3 && roles.builder.energy === 2 && roles.helper.energy === 4 &&
            roles.upgrader.effect === 3 && first.rooms.UpgRoomA.categories.build === 10,
            "0209 mixed contributors: estimated upgrade energy/effect per role; build stays out of the upgrade buckets");
        assert(roles && sum(roles, "unknown") === 4 && sum(roles, "energyLower") === 0 &&
            roles.upgrader.energyUpper === 3 && roles.helper.energyUpper === 4 && roles.upgrader.reasons["shared-target-order"] === 1,
            "0209 mixed contributors: concurrent upgraders on one controller stay unknown (lower 0, finite upper, reason kept)");
        const frozen = JSON.stringify(roles);
        const withEvents = model.resolve(true);
        assert(JSON.stringify(withEvents.rooms.UpgRoomA.upgradeRoles) === frozen,
            "0209 role attribution: resolve(false) then resolve(true) yields the same role totals (no duplication)");
        const events = withEvents.events.filter((e) => e.action === "upgrade");
        assert(events.length === 4 && events.reduce((s, e) => s + e.energyUpper, 0) === sum(roles, "energyUpper") &&
            events.reduce((s, e) => s + e.energyEstimate, 0) === sum(roles, "energy"),
            "0209 role attribution: role bounds/estimates match the per-event bounds exactly");
        assert(model.resolve(false) === withEvents && JSON.stringify(model.resolve(false).rooms.UpgRoomA.upgradeRoles) === frozen,
            "0209 role attribution: a later resolve(false) reuses the cache and keeps the totals");

        // isolated creeps: a known zero effect is estimated, not unknown; a known amount has lower = upper
        model = workModel.create(tick + 1);
        const dry = model.stateFor(worker("u2", "upgrader", 5, 0, "UpgRoomB"));
        const full = model.stateFor(worker("u3", "upgrader", 5, 100, "UpgRoomC"));
        model.accept(dry, "upgradeController", [{ id: "ctl-b", level: 6 }]);
        model.accept(full, "upgradeController", [{ id: "ctl-c", level: 6 }]);
        const iso = model.resolve(false).rooms;
        const zero = iso.UpgRoomB.upgradeRoles.upgrader, five = iso.UpgRoomC.upgradeRoles.upgrader;
        assert(zero.actions === 1 && zero.unknown === 0 && zero.zeroEffect === 1 && zero.energy === 0 && zero.energyUpper === 0,
            "0209 mixed contributors: an isolated zero effect is a known zero (counted), not unknown and not idleness proof");
        assert(five.energyLower === 5 && five.energyUpper === 5 && five.effect === 5 && five.upperUnavailable === 0,
            "0209 role attribution: an estimated action has energyLower <= estimate <= energyUpper with finite bounds");

        // an upper bound that cannot be shown stays an explicit flag, never Infinity/null in the totals
        global.UPGRADE_CONTROLLER_POWER = Infinity;
        model = workModel.create(tick + 2);
        const loose = worker("u4", "upgrader", 2, 10, "UpgRoomD");
        loose.store = { energy: 10 };
        const ls = model.stateFor(loose);
        model.accept(ls, "upgradeController", [{ id: "ctl-d", level: 6 }]);
        model.accept(model.stateFor(worker("u5", "upgrader", 2, 10, "UpgRoomD")), "upgradeController", [{ id: "ctl-d", level: 6 }]);
        const unbounded = model.resolve(false).rooms.UpgRoomD.upgradeRoles.upgrader;
        global.UPGRADE_CONTROLLER_POWER = saved.power;
        assert(unbounded.upperUnavailable === 1 && Number.isFinite(unbounded.energyUpper) && unbounded.energyLower === 0,
            "0209 bounds: an unbounded upper is flagged (upperUnavailable) and kept out of the finite upper sum (got " +
            JSON.stringify(unbounded) + ")");

        // --- T1: the ledger's shared read-only view: no events, no copies, off/fault are not zero ---
        const make = require("./fixtures/deferredWorkCreep");
        const room = "UpgLedgerRoom";
        const resolveArgs = [];
        workModel.create = function (t) {
            const m = saved.create(t);
            const resolve = m.resolve;
            m.resolve = (includeEvents) => { resolveArgs.push(!!includeEvents); return resolve(includeEvents); };
            return m;
        };
        Game.time = saved.time + 5000;
        const c = make(room, 3, 100, 100);
        c.memory.role = "upgrader";
        ledger.installHooks(Object.getPrototypeOf(c));
        ledger.invoke(c, "upgradeController", { id: "ctl-ledger", level: 5 });
        const view = ledger.tickUpgradeRoles(room);
        assert(view.status === "ok" && view.roles.upgrader.energy === 3 && resolveArgs.every((a) => a === false),
            "0209 role attribution: tickUpgradeRoles reads the resolver without asking for events (got " +
            JSON.stringify({ status: view.status, args: resolveArgs }) + ")");
        assert(ledger.tickUpgradeRoles(room).roles === view.roles,
            "0209 role attribution: the accessor shares the cached view instead of copying it");
        const emptyRoom = ledger.tickUpgradeRoles("UpgNoActions");
        assert(emptyRoom.status === "ok" && Object.keys(emptyRoom.roles).length === 0,
            "0209 role attribution: an observed room with no upgrade reads an empty (observed zero) view");
        ledger.events();
        assert(ledger.tickUpgradeRoles(room).roles.upgrader.energy === 3,
            "0209 role attribution: a later events() resolution does not duplicate the role totals");
        workModel.create = saved.create;

        Game.time++;
        Memory.settings = Object.assign({}, saved.settings, { energyLedger: { observeWork: false } });
        ledger.invoke(make(room, 3, 100, 100), "upgradeController", { id: "ctl-ledger", level: 5 });
        const off = ledger.tickUpgradeRoles(room);
        assert(off.status === "off" && off.roles === null, "0209 role attribution: ledger off reads status off, never an empty zero view");
        Memory.settings = saved.settings;

        Game.time++;
        const broken = make(room, 3, 100, 100);
        ledger.invoke(broken, "build", { id: "s", progress: 0, progressTotal: 100 });
        ledger.invoke(broken, "upgradeController", { id: "ctl-ledger", level: 5 });
        delete global.BUILD_POWER;
        let fault;
        try { fault = ledger.tickUpgradeRoles(room); } finally { global.BUILD_POWER = saved.buildPower; }
        assert(fault.status === "fault" && fault.roles === null,
            "0209 role attribution: a resolver failure reads status fault, never an observed zero");

        // --- T2: energyReport folds role attribution into its blocks; controller delta stays apart ---
        Game.time++;
        let progress = 0, level = 5, progressTotal = 10000;
        const rroom = { name: "UpgReportRoom", get controller() { return { level, progress, progressTotal, my: true }; },
            storage: null, terminal: null, find: () => [] };
        global.Game = Object.assign({}, saved.game, { time: 700000, myRooms: [rroom], creeps: {} });
        global.Memory = Object.assign({}, saved.memory, { settings: { energyReport: { autoTicks: 0, sampleTicks: 5 } } });
        ledger.actedIds = () => new Set();
        ledger.tickCategories = () => ({ upgrade: 4 });
        let feed = () => ({ status: "ok", roles: { upgrader: { actions: 1, unknown: 0, zeroEffect: 0, energy: 3, effect: 3,
            energyLower: 3, energyUpper: 3, upperUnavailable: 0, reasons: {} }, helper: { actions: 1, unknown: 1, zeroEffect: 0,
            energy: 1, effect: 1, energyLower: 0, energyUpper: 2, upperUnavailable: 0, reasons: { "shared-target-order": 1 } } } });
        ledger.tickUpgradeRoles = (name) => feed(name);
        const energyReport = require(src("utils/energyReport"));
        energyReport.reset();
        const run = (from, n) => { for (let i = 0; i < n; i++) { Game.time = from + i; progress = 50 * (Game.time - 700000); energyReport.observe(); } };
        run(700000, 10);
        let r = energyReport.report("UpgReportRoom", 10);
        assert(r.upgrade && r.upgrade.attributedTicks === 10 && r.upgrade.roles.upgrader.energyPerTick === 3 &&
            r.upgrade.roles.helper.energyLowerPerTick === 0 && r.upgrade.roles.helper.energyUpperPerTick === 2 &&
            r.upgrade.roles.helper.unknownActions === 10 && r.upgrade.reasons["shared-target-order"] === 10 && r.upgrade.complete === false,
            "0209 report evidence: per-role estimates/bounds/unknowns aggregate over the blocks (got " + JSON.stringify(r.upgrade) + ")");
        assert(r.spend.upgrade === 40 && r.upgrade.kind === "estimated",
            "0209 report evidence: the legacy spend aggregate is unchanged and role data stays labelled estimated");
        assert(r.controller && r.controller.available && r.controller.delta === 250 && r.controller.ticks === 5 &&
            r.controller.fromTick === 700000 && r.controller.toTick === 700005 && r.controller.perTick === 50 && !r.controller.roles,
            "0209 report evidence: the controller delta uses the real snapshot interval and is not attributed to roles (got " +
            JSON.stringify(r.controller) + ")");

        // off / fault ticks and a gap: not zero, coverage and attribution completeness differ
        feed = () => ({ status: "off", roles: null });
        run(700010, 2);
        feed = () => ({ status: "fault", roles: null });
        run(700012, 1);
        feed = () => ({ status: "ok", roles: {} });
        run(700015, 5); // ticks 700013-700014 never observed
        r = energyReport.report("UpgReportRoom", 20);
        assert(r.upgrade.offTicks === 2 && r.upgrade.faultTicks === 1 && r.upgrade.attributedTicks === 15 &&
            r.upgrade.gapTicks === 2 && r.observedTicks === 18 && r.upgrade.roles.upgrader.energyPerTick === 2,
            "0209 report evidence: off/fault/gap ticks are counted apart and averages use attributed ticks only (got " +
            JSON.stringify({ off: r.upgrade.offTicks, fault: r.upgrade.faultTicks, att: r.upgrade.attributedTicks, gap: r.upgrade.gapTicks,
                obs: r.observedTicks, e: r.upgrade.roles.upgrader.energyPerTick }) + ")");
        const clean = energyReport.report("UpgReportRoom", 5);
        assert(clean.upgrade.complete === true && clean.upgrade.attributedTicks === 5 && Object.keys(clean.upgrade.roles).length === 0,
            "0209 report evidence: an observed window without upgrades is complete with no role (an observed zero)");

        // review job-13: _unknown with tight bounds and an unclassified (throwing) tick block completeness
        feed = () => ({ status: "ok", roles: { _unknown: { actions: 1, unknown: 0, zeroEffect: 0, energy: 2, effect: 2,
            energyLower: 2, energyUpper: 2, upperUnavailable: 0, reasons: {} } } });
        run(700100, 5);
        const unknownRole = energyReport.report("UpgReportRoom", 5);
        assert(unknownRole.upgrade.attributedTicks === 5 && unknownRole.upgrade.complete === false,
            "0209 report evidence: an _unknown role with tight bounds never makes the window complete (got " +
            JSON.stringify(unknownRole.upgrade) + ")");
        feed = () => { throw new Error("accessor down"); };
        run(700200, 1);
        feed = () => ({ status: "ok", roles: {} });
        run(700201, 4);
        const thrown = energyReport.report("UpgReportRoom", 5);
        assert(thrown.upgrade.faultTicks === 1 && thrown.upgrade.attributedTicks === 4 && thrown.upgrade.gapTicks === 0 &&
            thrown.upgrade.complete === false,
            "0209 report evidence: a throwing accessor tick is classified fault, keeps gapTicks exact and blocks completeness (got " +
            JSON.stringify(thrown.upgrade) + ")");

        // controller delta unavailable: RCL change, incompatible snapshots, RCL8, too few snapshots / reset
        // (a backwards Game.time clears the rings as a global reset, so the RCL change is observed going forward)
        level = 6;
        run(700210, 5);
        assert(energyReport.report("UpgReportRoom", 30).controller.available === false &&
            energyReport.report("UpgReportRoom", 30).controller.reason === "rcl-change",
            "0209 report evidence: an RCL change makes the controller delta unavailable");
        energyReport.reset();
        Game.time = 710000; progress = 9000; level = 6; energyReport.observe();
        Game.time = 710005; progress = 10; energyReport.observe();
        assert(energyReport.report("UpgReportRoom", 10).controller.reason === "incompatible-snapshots",
            "0209 report evidence: progress going backwards without an RCL change is incompatible, not negative progress");
        energyReport.reset();
        level = 8; progressTotal = undefined;
        run(720000, 10);
        assert(energyReport.report("UpgReportRoom", 10).controller.reason === "rcl8",
            "0209 report evidence: RCL8 has no progress delta");
        level = 5; progressTotal = 10000;
        Game.time = 600000; energyReport.observe();
        const afterReset = energyReport.report("UpgReportRoom", 10);
        assert(afterReset.controller.available === false && afterReset.controller.reason === "insufficient-snapshots",
            "0209 report evidence: after a reset the controller delta waits for two snapshots");
        const compact = energyReport.summary("UpgReportRoom", 10);
        assert(compact.upgrade && "complete" in compact.upgrade && "controllerPerTick" in compact.upgrade &&
            !JSON.stringify(compact).includes("Infinity"),
            "0209 report evidence: summary() carries a compact upgrade block without Infinity");

        // --- T3: observe-only diagnostic after every needs deduction ---
        global.Game = saved.game;
        global.Memory = saved.memory;
        const needs = require(src("rooms/needs"));
        const wired = require(src("utils/upgraderDemand"));
        const owned = Object.values(Game.rooms || {}).find((x) => x.controller && x.controller.my);
        if (owned) {
            Game.time++;
            needs.invalidate(owned.name);
            const w = needs.roomNeeds(owned);
            const s = wired.status(owned.name);
            assert(s && s.tick === Game.time && s.legacyTarget === w.upgrader && s.spawnTarget === w.upgrader,
                "0209 observe only: needs records the diagnostic after its deductions with spawnTarget === final wanted.upgrader (got " +
                JSON.stringify({ s, upgrader: w.upgrader }) + ")");
        } else assert(false, "0209 observe only: the smoke world has an owned room for the needs wiring check");
        global.Game = Object.assign({}, saved.game, { time: 700000, myRooms: [rroom], creeps: {} });
        global.Memory = Object.assign({}, saved.memory, { settings: { energyReport: { autoTicks: 0, sampleTicks: 5 } } });
        // a fresh instance binds to the energyReport instance currently cached (other cases re-require it)
        delete require.cache[require.resolve(src("utils/upgraderDemand"))];
        const upgraderDemand = require(src("utils/upgraderDemand"));
        const tiers = require(src("utils/resourceTiers"));
        const savedShortfall = tiers.supplyShortfall;
        const savedReport = energyReport.report;
        try {
            tiers.supplyShortfall = () => null;
            const droom = { name: "UpgDiagRoom", controller: { my: true, level: 6 } };
            const wanted = Object.freeze({ upgrader: 3, builder: 1, hauler: 2 });
            const before = JSON.stringify(wanted);
            Game.time = 800000;
            upgraderDemand.observe(droom, wanted, {});
            let d = upgraderDemand.status("UpgDiagRoom");
            assert(d && d.mode === "observe" && d.legacyTarget === 3 && d.spawnTarget === 3 && JSON.stringify(wanted) === before &&
                d.reasons.includes("energyReport-coverage") && d.reasons.includes("marginal-capacity-unproven"),
                "0209 observe only: no evidence keeps spawnTarget === legacyTarget with explicit reasons (got " + JSON.stringify(d) + ")");
            energyReport.report = () => ({ coverage: 1, upgrade: { complete: true, attributedTicks: 1500 },
                controller: { available: true, perTick: 10 } });
            const open = Object.freeze({ upgrader: 2 });
            upgraderDemand.observe(droom, open, {});
            d = upgraderDemand.status("UpgDiagRoom");
            assert(d.spawnTarget === 2 && d.legacyTarget === 2 && open.upgrader === 2 && !d.reasons.includes("energyReport-coverage") &&
                d.reasons.includes("marginal-capacity-unproven") && d.reasons.includes("execution-unproven"),
                "0209 observe only: even with complete evidence the target is unchanged and the cap stays blocked");
            upgraderDemand.observe(droom, open, { defenseActive: true, wantedOverride: { upgrader: 2 } });
            d = upgraderDemand.status("UpgDiagRoom");
            assert(d.reasons.includes("threat") && d.reasons.includes("manual-override") && d.spawnTarget === 2,
                "0209 observe only: threat and override are explicit reasons");
            tiers.supplyShortfall = () => "reserve";
            upgraderDemand.observe({ name: "UpgDiagRoom", controller: { my: true, level: 8 } }, open, {});
            d = upgraderDemand.status("UpgDiagRoom");
            assert(d.reasons.includes("reserve") && d.reasons.includes("rcl8") && d.spawnTarget === d.legacyTarget,
                "0209 observe only: shortfall and RCL8 are explicit reasons");
            tiers.supplyShortfall = () => { throw new Error("boom"); };
            upgraderDemand.observe(droom, open, {});
            d = upgraderDemand.status("UpgDiagRoom");
            assert(d.mode === "fault" && d.spawnTarget === 2 && d.legacyTarget === 2,
                "0209 observe only: a diagnostic fault is recorded and never touches the target");
            Memory.settings = { population: { onDemand: { upgrader: { enabled: false } } } };
            upgraderDemand.observe(droom, open, {});
            d = upgraderDemand.status("UpgDiagRoom");
            assert(d.mode === "off" && d.reasons[0] === "flag-off" && d.spawnTarget === 2,
                "0209 observe only: population.onDemand.upgrader.enabled=false reads off with its reason");
            const config = require(src("utils/config"));
            assert(config.defaults.population.onDemand.upgrader.enabled === true,
                "0209 observe only: the diagnostic is on by default (population.onDemand.upgrader.enabled)");
        } finally {
            tiers.supplyShortfall = savedShortfall;
            energyReport.report = savedReport;
        }
    } finally {
        workModel.create = saved.create;
        ledger.actedIds = saved.acted;
        ledger.tickCategories = saved.categories;
        if (saved.roles) ledger.tickUpgradeRoles = saved.roles;
        global.UPGRADE_CONTROLLER_POWER = saved.power;
        global.BUILD_POWER = saved.buildPower;
        global.Game = saved.game;
        global.Memory = saved.memory;
        Memory.settings = saved.settings;
        Game.time = saved.time;
        require(src("utils/energyReport")).reset();
    }
};
