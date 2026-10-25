// CPU block A (ARK-289): per-type structure buckets, the heap-kept plan index, and takeCover's cheap-first order.
module.exports = function (project, assert) {
    const path = require("path");
    const saved = { game: global.Game, memory: global.Memory };
    try {
        global.Memory = { settings: {}, rooms: {} };
        const at = (time) => { global.Game = Object.assign({}, saved.game, { time }); };
        at(900000);

        // --- roomCache.structuresByType: one pass buckets every type
        const roomCache = require(path.join(project, "src/utils/roomCache"));
        const types = [STRUCTURE_SPAWN, STRUCTURE_EXTENSION, STRUCTURE_TOWER, STRUCTURE_CONTAINER, STRUCTURE_ROAD];
        let typeReads = 0;
        const make = (type, i) => ({ id: type + i, pos: { x: i, y: i },
            get structureType() { typeReads++; return type; } });
        const list = [];
        for (let i = 0; i < 40; i++) list.push(make(types[i % 4], i)); // roads: none
        let finds = 0;
        const room = { name: "BucketRoom", find: () => { finds++; return list; } };
        const expected = (type) => list.filter((s) => s.id.indexOf(type) === 0);
        typeReads = 0;
        const out = types.map((type) => roomCache.structuresByType(room, type));
        assert(finds === 1, "ARK-289: structuresByType runs one room.find for every type (" + finds + ")");
        assert(typeReads === list.length,
            "ARK-289: structuresByType reads each structure's type once, not once per type asked (" + typeReads + " for " + list.length + " structures x " + types.length + " types)");
        assert(types.every((type, i) => out[i].length === expected(type).length && out[i].every((s, k) => s === expected(type)[k])),
            "ARK-289: structuresByType returns the same members in find() order as a per-type filter");
        assert(out[4].length === 0 && Array.isArray(out[4]) && roomCache.structuresByType(room, STRUCTURE_LAB).length === 0,
            "ARK-289: a type the room lacks gives an empty array");
        typeReads = 0;
        roomCache.structuresByType(room, STRUCTURE_SPAWN);
        roomCache.structuresNear(room, { x: 4, y: 4 }, STRUCTURE_SPAWN, 5);
        assert(typeReads === 0, "ARK-289: a repeat call in the same tick reads no structure at all");
        assert(roomCache.structuresNear(room, { x: 4, y: 4 }, STRUCTURE_SPAWN, 5).length === 3,
            "ARK-289: structuresNear still sees the bucket (spawns at 0, 4 and 8)");
        // callers concat/filter: the shared bucket must come through untouched
        const spawnsBefore = roomCache.structuresByType(room, STRUCTURE_SPAWN).length;
        const merged = roomCache.structuresByType(room, STRUCTURE_SPAWN).concat(roomCache.structuresByType(room, STRUCTURE_TOWER));
        merged.push({}); merged.sort();
        roomCache.structuresByType(room, STRUCTURE_SPAWN).filter(() => true).pop();
        const missing = roomCache.structuresByType(room, STRUCTURE_ROAD);
        missing.push({ id: "stray" });
        assert(roomCache.structuresByType(room, STRUCTURE_SPAWN).length === spawnsBefore && roomCache.structuresByType(room, STRUCTURE_ROAD).length === 0,
            "ARK-289: concat/filter results can be edited without corrupting the cache, nor a stray push into a miss");
        at(900001);
        typeReads = 0;
        roomCache.structuresByType(room, STRUCTURE_TOWER);
        assert(finds === 2 && typeReads === list.length, "ARK-289: the buckets are rebuilt on the next tick");

        // --- plan index survives ticks, invalidated by identity/length, dropped with the plan
        const planStore = require(path.join(project, "src/utils/planStore"));
        const plan = require(path.join(project, "src/utils/plan"));
        const realGet = planStore.getPlan;
        try {
            const plans = {};
            let builds = 0;
            const planOf = (buildings) => {
                buildings[Symbol.iterator] = function () { builds++; return Array.prototype[Symbol.iterator].call(this); };
                return { buildings, mincutBoundries: [] };
            };
            planStore.getPlan = (name) => plans[name] || null;
            plans.IdxRoom = planOf([
                { x: 1, y: 1, structureType: STRUCTURE_SPAWN, minimalRCL: 1 },
                { x: 1, y: 1, structureType: STRUCTURE_ROAD, minimalRCL: 1 },
                { x: 2, y: 3, structureType: STRUCTURE_TOWER, minimalRCL: 3 },
            ]);
            const here = (t) => { at(t); return plan.planEntriesAt("IdxRoom", 1, 1).map((b) => b.structureType).join(","); };
            const first = here(910000);
            const onTile = plan.planEntriesAt("IdxRoom", 1, 1);
            const later = [here(910001), here(910002), here(910050)];
            assert(builds === 1 && later.every((v) => v === first) && first === STRUCTURE_SPAWN + "," + STRUCTURE_ROAD,
                "ARK-289: the plan index is built once and kept across ticks (" + builds + " builds), same answers");
            assert(plan.planEntriesAt("IdxRoom", 1, 1) === onTile, "ARK-289: the kept index hands back the same entry list");
            assert(plan.planEntriesAt("IdxRoom", 9, 9).length === 0 && plan.planEntriesAt("NoPlanRoom", 1, 1) === null,
                "ARK-289: a free tile is [] and a room without a plan is null");
            const struct = (type, x, y) => ({ structureType: type, room: { name: "IdxRoom" }, pos: { x, y } });
            assert(plan.isPlanned(struct(STRUCTURE_TOWER, 2, 3)) === true && plan.isPlanned(struct(STRUCTURE_LINK, 2, 3)) === false
                && plan.isPlanned(struct(STRUCTURE_ROAD, 1, 1)) === true && plan.isPlanned(struct(STRUCTURE_LINK, 1, 1)) === false
                && plan.isPlanned({ structureType: STRUCTURE_LINK, room: { name: "NoPlanRoom" }, pos: { x: 1, y: 1 } }) === true,
                "ARK-289: isPlanned keeps its answers");
            // growth in place (architect pushes) -> rebuilt
            plans.IdxRoom.buildings.push({ x: 7, y: 7, structureType: STRUCTURE_LAB, minimalRCL: 6 });
            at(910060);
            assert(plan.planEntriesAt("IdxRoom", 7, 7).length === 1 && builds === 2, "ARK-289: a push to the plan rebuilds the index (" + builds + ")");
            // replaced array (architect concat) -> rebuilt
            plans.IdxRoom.buildings = planOf(plans.IdxRoom.buildings.concat([{ x: 8, y: 8, structureType: STRUCTURE_LINK, minimalRCL: 5 }])).buildings;
            at(910061);
            assert(plan.planEntriesAt("IdxRoom", 8, 8).length === 1 && builds === 3, "ARK-289: a replaced plan array rebuilds the index (" + builds + ")");
            // plan gone -> null, entry dropped; a returning plan is indexed afresh
            delete plans.IdxRoom;
            at(910062);
            assert(plan.planEntriesAt("IdxRoom", 1, 1) === null, "ARK-289: a room whose plan is gone reads as no plan");
            plans.IdxRoom = planOf([{ x: 1, y: 1, structureType: STRUCTURE_STORAGE, minimalRCL: 4 }]);
            at(910063);
            assert(plan.planEntriesAt("IdxRoom", 1, 1)[0].structureType === STRUCTURE_STORAGE && builds === 4,
                "ARK-289: the dropped index is not resurrected for a new plan (" + builds + ")");
        } finally {
            planStore.getPlan = realGet;
        }

        // --- combat.takeCover: the cheap danger test runs before the body scan
        const combat = require(path.join(project, "src/utils/combat"));
        let bodyReads = 0;
        const body = (parts) => { const a = parts.map((type) => ({ type })); return a; };
        const mkCreep = (parts, roomName, cover) => ({ name: "Cov", id: "cov", room: { name: roomName, controller: { my: true }, find: () => cover },
            pos: { x: 25, y: 25, roomName, getRangeTo: () => 2, findClosestByRange: (l) => l[0], lookFor: () => [] },
            get body() { bodyReads++; return body(parts); } });
        at(920000);
        global.Memory.rooms.CoverRoom = {};
        const peace = mkCreep([WORK, CARRY, MOVE], "CoverRoom", []);
        assert(combat.takeCover(peace) === false && bodyReads === 0,
            "ARK-289: takeCover in peacetime (no defenseActive) reads no creep body (" + bodyReads + ")");
        global.Memory.rooms.CoverRoom = { defenseActive: true };
        at(920001);
        assert(combat.takeCover(mkCreep([WORK, CARRY, MOVE], "CoverRoom", [])) === false,
            "ARK-289: under defenseActive with no threat an unarmed creep keeps working");
        const enemy = { id: "e1", owner: { username: "Invader" }, body: body([ATTACK, MOVE]), pos: { x: 26, y: 25 } };
        at(920002);
        bodyReads = 0;
        assert(combat.takeCover(mkCreep([ATTACK, MOVE], "CoverRoom", [enemy])) === false && bodyReads > 0,
            "ARK-289: an armed creep next to a threat still does not take cover");
        bodyReads = 0;
        global.Memory.rooms.CoverRoom = { defenseActive: false };
        at(920003);
        assert(combat.takeCover(mkCreep([ATTACK, MOVE], "CoverRoom", [enemy])) === false && bodyReads === 0,
            "ARK-289: ...and with the alarm off, armed or not, nothing reads the body");
    } finally {
        global.Game = saved.game;
        global.Memory = saved.memory;
    }
};
