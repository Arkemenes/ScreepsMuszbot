"use strict";

// ARK-289 B2: a quiet room gets one repair intent per tick; defense bypasses the cap.
module.exports = function (project, assert) {
    const path = require("path");
    const tower = require(path.join(project, "src/structures/tower"));
    const damaged = require(path.join(project, "src/utils/damagedStructures"));
    const rampartRepair = require(path.join(project, "src/utils/rampartRepair"));
    const saved = { game: global.Game, memory: global.Memory, sorted: damaged.sorted,
        repair: Object.assign({}, rampartRepair) };
    try {
        const room = { name: "PeaceTowerRoom", find: () => [] };
        const target = { id: "peace-repair-target", hits: 100, hitsMax: 1000, tierName: "critical" };
        damaged.sorted = () => [target];
        Object.assign(rampartRepair, {
            tier: (s) => s.tierName,
            isDefensive: () => false,
            towerMayHarden: () => false,
            towerMayRepairNonCritical: () => true,
            towerMayRepair: () => true,
        });
        let tick = saved.game.time || 0;
        const runRoom = (defenseActive) => {
            tick++;
            global.Game = Object.assign({}, saved.game, { time: tick, rooms: { [room.name]: room } });
            global.Memory = Object.assign({}, saved.memory, { rooms: { [room.name]: { defenseActive } } });
            const repairs = [];
            for (let i = 0; i < 3; i++) {
                tower.run({ id: "peace-tower-" + i, room, pos: new RoomPosition(20 + i, 20, room.name),
                    store: { energy: 1000, getCapacity: () => 1000 },
                    repair: (object) => { repairs.push(object.id); return OK; } });
            }
            return repairs.length;
        };
        const peacefulRepairs = runRoom(false);
        const defendedRepairs = runRoom(true);
        assert(peacefulRepairs === 1,
            "ARK-289 B2: peaceful room caps tower repair intents at one per tick (" + peacefulRepairs + ")");
        assert(defendedRepairs === 3,
            "ARK-289 B2: defenseActive disables the peaceful repair cap (" + defendedRepairs + ")");
    } finally {
        damaged.sorted = saved.sorted;
        Object.assign(rampartRepair, saved.repair);
        global.Game = saved.game;
        global.Memory = saved.memory;
        tower.resetRepairScan();
    }
};
