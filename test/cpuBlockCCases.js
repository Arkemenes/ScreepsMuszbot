"use strict";

// ARK-289 C: keep upgrader WORK throughput while reducing creep count, and stagger quiet remote intel.
module.exports = function (project, assert) {
    const path = require("path");
    const upgrader = require(path.join(project, "src/roles/upgrader"));
    const intel = require(path.join(project, "src/rooms/intel"));
    const saved = { game: global.Game, memory: global.Memory };
    try {
        let tick = Math.max(saved.game.time || 0, 170000);
        global.Memory = Object.assign({}, saved.memory, { rooms: {}, settings: {} });

        const lowRoom = { name: "CBlockLowRcl", controller: { level: 7, my: false },
            energyAvailable: 0, energyCapacityAvailable: 12900, find: () => [] };
        const stableCreeps = {};
        for (let i = 0; i < 2; i++) stableCreeps["CBlockMiner" + i] = {
            name: "CBlockMiner" + i, memory: { role: "miner" }, room: lowRoom,
        };
        global.Game = Object.assign({}, saved.game, { time: tick, rooms: { [lowRoom.name]: lowRoom }, creeps: stableCreeps });
        const lowBody = upgrader.spawnData(lowRoom).body;
        assert(lowBody.filter((part) => part === WORK).length === 24,
            "ARK-289 C: below RCL8 a 12900-capacity upgrader body carries 24 WORK parts (got " +
            lowBody.filter((part) => part === WORK).length + ")");

        const maxRoom = { name: "CBlockMaxRcl", controller: { level: 8, my: false },
            energyAvailable: 0, energyCapacityAvailable: 12900, find: () => [] };
        Object.values(stableCreeps).forEach((creep) => { creep.room = maxRoom; });
        global.Game.creeps = stableCreeps;
        global.Game.rooms = { [maxRoom.name]: maxRoom };
        const maxBody = upgrader.spawnData(maxRoom).body;
        assert(maxBody.filter((part) => part === WORK).length === 16,
            "ARK-289 C: RCL8 keeps the existing 16-WORK body");

        const remote = { name: "CBlockRemote", controller: null };
        global.Memory.rooms[remote.name] = {};
        const cadence = [];
        for (tick = 300; tick < 306; tick++) {
            global.Game = Object.assign({}, saved.game, { time: tick });
            cadence.push(intel.shouldRun(remote));
        }
        assert(JSON.stringify(cadence) === JSON.stringify([true, false, false, true, false, false]),
            "ARK-289 C: quiet remote intel runs once every three ticks (" + JSON.stringify(cadence) + ")");

        global.Memory.rooms[remote.name].enemies = 1;
        global.Game = Object.assign({}, saved.game, { time: 307 });
        assert(intel.shouldRun(remote),
            "ARK-289 C: a remote with known hostiles gets intel on the next tick even off cadence");
        const owned = { name: "CBlockOwned", controller: { my: true } };
        global.Game.time = 308;
        assert(intel.shouldRun(owned),
            "ARK-289 C: owned-room intel remains due every tick");
    } finally {
        global.Game = saved.game;
        global.Memory = saved.memory;
    }
};
