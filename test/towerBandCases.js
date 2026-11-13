"use strict";
// ROADMAP 0200: in the critical/low CPU bands a tower repairs only critical-tier damage.
module.exports = function (project, assert) {
    const path = require("path");
    const src = (n) => require(path.join(project, "src", n));
    const tower = src("structures/tower"), damaged = src("utils/damagedStructures");
    const rampartRepair = src("utils/rampartRepair"), cpuTier = src("utils/cpuTier");
    const saved = { game: global.Game, memory: global.Memory, sorted: damaged.sorted,
        rr: Object.assign({}, rampartRepair) };
    try {
        const road = { id: "tbRoad", hits: 100, hitsMax: 5000, tierName: "satisfactory" };
        const wall = { id: "tbWall", hits: 1, hitsMax: 1000, tierName: "critical" };
        const room = { name: "TowerBandRoom", find: () => [] };
        let list = [road];
        damaged.sorted = () => list;
        Object.assign(rampartRepair, {
            tier: (s) => s.tierName, isDefensive: () => false, towerMayHarden: () => false,
            towerMayRepairNonCritical: () => true, towerMayRepair: () => true,
        });
        const repaired = [];
        const mk = () => ({ id: "tbTower", room, pos: new RoomPosition(25, 25, room.name),
            store: { energy: 1000, getCapacity: () => 1000 }, repair: (t) => { repaired.push(t.id); return OK; } });
        const runAt = (bucket) => {
            global.Game = Object.assign({}, saved.game, { time: (global.Game.time || 0) + 1,
                cpu: Object.assign({}, saved.game.cpu, { bucket }), rooms: { [room.name]: room } });
            global.Memory = Object.assign({}, saved.memory, { rooms: { [room.name]: {} } });
            cpuTier.reset();
            repaired.length = 0;
            tower.resetRepairScan(); // 0226: an idle tower would sleep through the next band
            tower.run(mk());
            return repaired.join();
        };
        const low = runAt(500), full = runAt(10000);
        list = [wall, road];
        const lowCritical = runAt(500);
        assert(low === "" && full === "tbRoad" && lowCritical === "tbWall",
            "0200: with the bucket low a tower repairs only critical-tier damage; in the full band it repairs the rest too (" +
            [low, full, lowCritical].join("|") + ")");
    } finally {
        damaged.sorted = saved.sorted;
        Object.assign(rampartRepair, saved.rr);
        global.Game = saved.game;
        global.Memory = saved.memory;
        cpuTier.reset();
    }
};
