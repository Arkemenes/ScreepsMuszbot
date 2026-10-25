// ARK-289 block A: the stats export costs less CPU for the same published numbers.
module.exports = function (project, assert) {
    const path = require("path");
    const saved = { game: global.Game, memory: global.Memory };
    try {
        let now = 880000;
        const at = (time, extra) => {
            now = time;
            global.Game = Object.assign({}, saved.game, { time, creeps: {}, powerCreeps: {}, rooms: {}, resources: undefined }, extra || {});
        };
        global.Memory = { settings: {}, rooms: {} };

        // --- resourceAssets: output pinned with roads/walls/ramparts present (the walk itself was
        // left as is - it runs once per publish and the 0133 cases pin its FIND_STRUCTURES source)
        let touches = 0;
        const mute = (id, structureType, my) => ({ id, structureType, my, get store() { touches++; return undefined; } });
        const held = (id, structureType, my, store) => ({ id, structureType, my, store });
        const storage = held("sa1", STRUCTURE_STORAGE, true, { energy: 1000, H: 50 });
        const structures = [
            storage,
            held("sa2", STRUCTURE_TERMINAL, true, { energy: 200, H: 25, O: 7 }),
            held("sa3", STRUCTURE_CONTAINER, undefined, { energy: 300 }),
            held("sa4", STRUCTURE_TOWER, true, { energy: 400 }),
            held("sa5", STRUCTURE_LAB, false, { energy: 99 }), // foreign: never counted
            mute("sa6", STRUCTURE_ROAD, undefined), mute("sa7", STRUCTURE_ROAD, undefined),
            mute("sa8", STRUCTURE_WALL, undefined), mute("sa9", STRUCTURE_RAMPART, true),
        ];
        const room = {
            name: "AssetRoom", controller: { my: true }, storage, terminal: structures[1],
            find: (type) => (type === FIND_MY_STRUCTURES ? structures.filter((s) => s.my === true) : structures),
        };
        // the previous algorithm: every structure of the room, with the same filters
        const reference = () => {
            const resources = {}, seen = new Set();
            for (const s of structures.concat([room.storage, room.terminal])) {
                if (!s || s.my === false || seen.has(s.id)) continue;
                seen.add(s.id);
                const store = s.store;
                if (!store) continue;
                for (const type of Object.keys(store)) if (store[type] > 0) resources[type] = (resources[type] || 0) + store[type];
            }
            return { resources };
        };
        at(now, { rooms: { AssetRoom: room } });
        const expected = reference();
        touches = 0;
        const stats = require(path.join(project, "src/utils/stats"));
        const assets = stats.resourceAssets();
        assert(JSON.stringify(assets) === JSON.stringify(expected),
            "ARK-289: resourceAssets output is unchanged with roads/walls/ramparts present (" + JSON.stringify(assets) + ")");
        assert(assets.resources.energy === 1900 && assets.resources.H === 75 && assets.resources.O === 7,
            "ARK-289: resourceAssets sums owned stores and containers once, skipping foreign structures");

        // --- energyReport.report is computed once per (room, window) per tick
        const energyReport = require(path.join(project, "src/utils/energyReport"));
        energyReport.reset();
        at(now + 1);
        const first = energyReport.report("MemoRoom", 10);
        const again = energyReport.report("MemoRoom", 10);
        assert(first === again, "ARK-289: energyReport.report reuses one result for the same room and window within a tick");
        assert(energyReport.report("MemoRoom", 20) !== first && energyReport.report("OtherRoom", 10) !== first,
            "ARK-289: energyReport.report keeps separate results per window and per room");
        const cached = JSON.stringify(first);
        energyReport.reset();
        assert(JSON.stringify(energyReport.report("MemoRoom", 10)) === cached,
            "ARK-289: the memoized energyReport.report equals a fresh computation");
        at(now + 1);
        assert(energyReport.report("MemoRoom", 10) !== first, "ARK-289: energyReport.report recomputes on a new tick");

        // --- boostBreakeven.summary: one context per room per call, shared by its compounds
        // (worth() only reads it); evaluate()/buildContext() on their own stay uncached
        const breakeven = require(path.join(project, "src/utils/boostBreakeven"));
        const census = require(path.join(project, "src/utils/census"));
        const bRoom = { name: "BreakRoom", controller: { my: true, level: 6 } };
        at(now + 1);
        const realByRole = census.creepsByRole;
        let lookups = 0;
        census.creepsByRole = function () { lookups++; return realByRole.apply(this, arguments); };
        let summary;
        try {
            summary = breakeven.summary(bRoom);
        } finally {
            census.creepsByRole = realByRole;
        }
        const compounds = Object.keys(summary).length;
        const perCompound = {};
        for (const c of Object.keys(summary)) perCompound[c] = { reason: breakeven.evaluate(bRoom, c).reason };
        assert(compounds > 1 && lookups === 1 && JSON.stringify(summary) === JSON.stringify(perCompound),
            "ARK-289: boostBreakeven.summary builds one context for all " + compounds + " compounds (" + lookups + " builder lookups) with unchanged results");
    } finally {
        global.Game = saved.game;
        global.Memory = saved.memory;
    }
};
