// ROADMAP 0206: exercise the real block producer and readiness adapter together.
module.exports = function (project, assert) {
    const path = require("path");
    const src = (name) => path.join(project, "src/utils", name);
    const report = require(src("energyReport")), readiness = require(src("readinessContext"));
    const ledger = require(src("energyLedger")), census = require(src("census"));
    const claims = require(src("terminalClaims")), tiers = require(src("resourceTiers"));
    const saved = { game: global.Game, memory: global.Memory, acted: ledger.actedIds, categories: ledger.tickCategories,
        roles: census.rolesInRoom, pool: claims.physicalPool, floor: tiers.reserveFloor };
    try {
        global.Memory = { settings: { energyReport: { autoTicks: 0 } }, rooms: {} };
        let pool = 1000000, reads = 0;
        const room = { name: "ReadinessTime", controller: { my: true, level: 7 }, find: () => [],
            get storage() { reads++; return { store: { energy: pool } }; } };
        global.Game = Object.assign({}, saved.game, { time: 70000, myRooms: [room], creeps: {} });
        ledger.actedIds = () => new Set();
        ledger.tickCategories = () => ({ repairNormal: 10 });
        census.rolesInRoom = () => ({});
        claims.physicalPool = () => pool;
        tiers.reserveFloor = () => 0;
        report.reset();
        const phases = [];
        for (let i = 0; i < 1620; i++) {
            Game.time = 70000 + i;
            if (i >= 1610) phases.push(["before", i % 10, ...[1200, 1400, 1500].map((h) =>
                readiness.evaluate(room, "boost:time", [{ commitmentId: "boost:time", at: 0, amount: 100 }], h).status)]);
            report.observe();
            if (i >= 1610) phases.push(["after", i % 10, ...[1200, 1400, 1500].map((h) =>
                readiness.evaluate(room, "boost:time", [{ commitmentId: "boost:time", at: 0, amount: 100 }], h).status)]);
        }
        assert(phases.every((p) => p.slice(2).every((s) => s === "ready")),
            "0206 block phases: real producer/readiness approve all ten phases before/after observation at TTL1200/1400/1500 (" + JSON.stringify(phases) + ")");
        assert(report.report(room.name).toTick === Game.time,
            "0206 actual freshness: report ends at the last successful observation, not the block start");
        assert(reads === 162, "0206 collection budget: stock is read once per ten-tick block (" + reads + ")");
        const observed = report.evidence(room.name, 1500);
        assert(observed.observedTicks === 1500 && observed.coverage === 1 && observed.fromTick === Game.time - 1499,
            "0206 exact coverage: the boundary block contributes only its real intersection");
        const unchanged = report.report(room.name);
        assert(unchanged.observedTicks === 1500 && unchanged.spend.repairNormal === 15000,
            "0206 action aggregates: retaining a boundary block does not add its spend to the report");
        Game.time++;
        const before = report.evidence(room.name, 1500);
        report.observe();
        const after = report.evidence(room.name, 1500);
        assert(before.observedTick === Game.time - 1 && after.observedTick === Game.time &&
            before.observedTicks === 1500 && after.observedTicks === 1500,
            "0206 same tick: collecting after a read advances evidence without losing the oldest boundary");
        pool = 0;
        assert(readiness.evaluate(room, "boost:time", [{ commitmentId: "boost:time", at: 0, amount: 100 }], 1200).status === "blocked",
            "0206 low funds: corrected evidence does not approve an unfunded spend");
        pool = 1000000;
        Game.time += 3;
        assert(readiness.evaluate(room, "boost:time", [], 1200).status === "unknown",
            "0206 stale data: without new observation the evidence expires");
        Game.time += 60;
        report.observe();
        assert(readiness.evaluate(room, "boost:time", [], 1200).status === "unknown",
            "0206 gaps: one fresh observation cannot fill a missing subwindow");
        report.reset();
        report.observe();
        assert(readiness.evaluate(room, "boost:time", [], 1200).status === "unknown",
            "0206 reset: a reset cannot recover evidence from persistent stats");
        report.reset();
        Game.time = 80000;
        report.observe();
        Game.time = 80002;
        report.observe();
        const gap = report.evidence(room.name, 3);
        assert(gap.observedTicks === 2 && gap.coverage === 2 / 3 && gap.fromTick === 80000,
            "0206 internal gap: observations either side of a missing tick are not a contiguous block");
        assert(report.evidence(room.name, 1).observedTicks === 1 && report.evidence(room.name, 2).observedTicks === 1,
            "0206 edge gaps: neither boundary duplicates or fills an unobserved tick");
        Memory.settings.energyReport.sampleTicks = 1000;
        report.reset();
        for (let i = 0; i < 110; i++) { Game.time = 81000 + i; report.observe(); }
        const single = report.subwindowRates(room.name, 100, 100)[0];
        assert(single.coverage === 1 && single.rate === null,
            "0206 unknown rate: exact coverage does not invent stock snapshots within a large block");
    } finally {
        report.reset();
        ledger.actedIds = saved.acted; ledger.tickCategories = saved.categories;
        census.rolesInRoom = saved.roles; claims.physicalPool = saved.pool; tiers.reserveFloor = saved.floor;
        global.Game = saved.game; global.Memory = saved.memory;
    }
};
