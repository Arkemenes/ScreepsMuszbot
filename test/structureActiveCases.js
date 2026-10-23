"use strict";
// ROADMAP 0199: isActive() is asked once per structure until the controller level,
// the count of that structure type or the method itself changes.
module.exports = function (project, assert) {
    const path = require("path");
    const structureActive = require(path.join(project, "src/utils/structureActive"));
    const roomCache = require(path.join(project, "src/utils/roomCache"));
    const saved = { game: global.Game, byType: roomCache.structuresByType };
    try {
        let labs = 3, calls = 0;
        roomCache.structuresByType = () => new Array(labs);
        const room = { name: "ActRoom", controller: { my: true, level: 8 } };
        const method = function () { calls++; return true; };
        const lab = { id: "actLab", structureType: STRUCTURE_LAB, room, isActive: method };
        structureActive.reset();
        global.Game = Object.assign({}, saved.game, { time: 700000 });
        structureActive.isActive(lab); structureActive.isActive(lab);
        Game.time += 50; structureActive.isActive(lab);
        const cached = calls;
        room.controller.level = 7; structureActive.isActive(lab);
        const afterLevel = calls;
        labs = 4; structureActive.isActive(lab);
        const afterCount = calls;
        lab.isActive = function () { calls++; return false; };
        const swapped = structureActive.isActive(lab);
        assert(cached === 1 && afterLevel === 2 && afterCount === 3 && calls === 4 && swapped === false,
            "0199: isActive is asked once per structure until the RCL, the type count or the method changes (" +
            [cached, afterLevel, afterCount, calls].join(",") + ")");
    } finally {
        roomCache.structuresByType = saved.byType;
        global.Game = saved.game;
        structureActive.reset();
    }
};
