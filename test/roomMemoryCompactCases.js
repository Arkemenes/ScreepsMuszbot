"use strict";
// ROADMAP 0197: Memory.rooms keeps no scan cadence and no my:false / controllerLevel:0,
// and the readers answer the same without them.
module.exports = function (project, assert) {
    const path = require("path");
    const src = (n) => path.join(project, "src", n);
    const fresh = (n) => { delete require.cache[require.resolve(src(n))]; return require(src(n)); };
    const saved = { game: global.Game, memory: global.Memory };
    try {
        global.Game = Object.assign({}, saved.game, { time: 200000 });
        const legacy = () => ({
            Plain: { lastVisit: 5, hasController: true, my: false, controllerLevel: 0, enemyScanTick: 199990, sourceNumber: 2 },
            Foe: { lastVisit: 5, hasController: true, my: false, controllerLevel: 3, owner: "Foe", enemyScanTick: 199995 },
            Mine: { lastVisit: 5, hasController: true, my: true, controllerLevel: 8 },
        });
        global.Memory = { rooms: legacy(), settings: { targetEnemies: ["Foe"] } };
        const cleanup = fresh("utils/memoryCleanup");
        cleanup.run();
        const r = Memory.rooms;
        assert(r.Plain.my === undefined && r.Plain.controllerLevel === undefined && r.Plain.enemyScanTick === undefined &&
            r.Foe.enemyScanTick === undefined && r.Foe.controllerLevel === 3 && r.Foe.my === undefined &&
            r.Mine.my === true && r.Mine.controllerLevel === 8 && r.Plain.sourceNumber === 2,
            "0197: cleanup drops enemyScanTick, my false and controllerLevel 0, keeps real values (" + JSON.stringify(r) + ")");

        const remotes = require(src("rooms/remotes")), raiding = require(src("rooms/raiding"));
        const answers = (rooms) => {
            global.Memory = { rooms: JSON.parse(JSON.stringify(rooms)), settings: { targetEnemies: ["Foe"] } };
            return ["Plain", "Foe", "Mine"].map((n) => [remotes.isMine ? remotes.isMine(n) : null,
                raiding.isWeakEnemyRoom(n), raiding.contestRefusalReason(n)]);
        };
        const compacted = JSON.parse(JSON.stringify(r));
        assert(JSON.stringify(answers(legacy())) === JSON.stringify(answers(compacted)),
            "0197: room readers answer the same without my false / controllerLevel 0");

        // intel: an unowned level-0 controller writes neither field, and the hostile
        // structure scan keeps its 10-tick cadence on the heap
        const getIntel = fresh("rooms/intel");
        let scans = 0;
        const room = {
            name: "IntelRoom", controller: { my: false, level: 0 },
            find: (type) => { if (type === FIND_HOSTILE_STRUCTURES) scans++; return []; },
            lookForAt: () => [], getTerrain: () => ({ get: () => 0 }),
        };
        global.Memory = { rooms: { IntelRoom: { lastVisit: 1 } }, settings: {} };
        global.Game = Object.assign({}, saved.game, { time: 200000, rooms: Object.assign({}, saved.game.rooms, { IntelRoom: room }) });
        getIntel(room);
        Game.time = 200005; getIntel(room);
        Game.time = 200010; getIntel(room);
        const mem = Memory.rooms.IntelRoom;
        assert(mem.my === undefined && mem.controllerLevel === undefined && mem.enemyScanTick === undefined && scans === 2,
            "0197: intel stores no my false / controllerLevel 0 / enemyScanTick and still scans hostile structures every 10 ticks (" +
            scans + " scans, " + JSON.stringify(mem) + ")");
    } finally {
        global.Game = saved.game;
        global.Memory = saved.memory;
    }
};
