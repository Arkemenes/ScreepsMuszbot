// ARK-289 block B: the per-call setup of moveToRoom and the cross-room step parse are done once,
// not once per caller, with the same costs, keys and steps as before.
module.exports = function (project, assert) {
    const path = require("path");
    const routing = require(path.join(project, "src/utils/routing"));
    const transitSafety = require(path.join(project, "src/utils/transitSafety"));
    const traffic = require(path.join(project, "src/utils/traffic"));
    const nativePath = require(path.join(project, "src/utils/nativePath"));
    const saved = { game: global.Game, memory: global.Memory };
    try {
        const base = 198200000;
        const useGame = (time) => {
            global.Game = Object.assign({}, saved.game, { time, rooms: {}, creeps: {},
                cpu: { bucket: 10000, limit: 20, tickLimit: 500, getUsed: () => 0 },
                map: Object.assign({}, saved.game.map, { findRoute: () => [{ room: "E0N45", exit: LEFT }],
                    getRoomTerrain: () => ({ get: () => 0 }), getRoomLinearDistance: () => 1 }) });
        };
        global.Memory = { rooms: { E1N45: { my: true }, E0N45: {} }, settings: {} };
        useGame(base);

        // --- item 2a: body travel costs are computed once per (creep, hits, load bucket)
        let filterCalls = 0;
        const body = [MOVE, MOVE, CARRY, CARRY, WORK, WORK].map((type) => ({ type, hits: 100 }));
        body.filter = function () { filterCalls++; return Array.prototype.filter.apply(this, arguments); };
        let used = 100;
        const seen = [];
        const creep = { id: "rs1", name: "rs1", body, hits: 600, fatigue: 0, memory: {},
            room: { name: "E1N45", lookForAt: () => [] }, pos: new RoomPosition(25, 25, "E1N45"),
            store: { getUsedCapacity: () => used },
            move: () => OK,
            moveTo: (target, opts) => { seen.push(opts); return OK; } };
        const travel = () => routing.travelToRoom(creep, "E5N41", { blockHostiles: false });
        for (let i = 0; i < 3; i++) { useGame(base + i); assert(travel() === OK, "ARK-289: a cached-path hop still moves"); }
        // unloaded costs for the hop callback + loaded costs for the move options: 2 keys x 3 filters
        assert(filterCalls === 6,
            "ARK-289: three moveToRoom ticks cost two body-cost computations, not six (" + filterCalls + " body scans)");
        const loaded = routing.bodyTravelCosts(body, 100);
        assert(seen.every((o) => o.plainCost === loaded.plainCost && o.swampCost === loaded.swampCost),
            "ARK-289: the move options keep the creep's loaded plain/swamp costs");
        assert(seen.length === 3 && typeof seen[0].costCallback === "function",
            "ARK-289: every tick still hands moveTo a fresh costCallback");

        // the callback's own (unloaded) key is already known; only the new load bucket is computed
        filterCalls = 0; used = 50; useGame(base + 3); travel();
        assert(filterCalls === 3, "ARK-289: a new load bucket computes only the unseen key (" + filterCalls + " body scans)");
        assert(seen[3].plainCost === routing.bodyTravelCosts(body, 50).plainCost &&
            seen[3].swampCost === routing.bodyTravelCosts(body, 50).swampCost,
            "ARK-289: ...and the move options carry exactly what bodyTravelCosts says for that load");

        filterCalls = 0; used = 100;
        body[0].hits = 0; creep.hits = 500; // a MOVE part is gone
        useGame(base + 4); travel();
        assert(filterCalls === 6, "ARK-289: damage recomputes both keys (" + filterCalls + " body scans)");
        const damaged = routing.bodyTravelCosts(body, 100);
        assert(damaged.plainCost > loaded.plainCost && seen[4].plainCost === damaged.plainCost,
            "ARK-289: the damaged creep gets the slower cost, not the memoized healthy one");

        // a fixture without id/hits is computed every time, never memoized
        const bare = Object.assign({}, creep, { id: undefined, hits: undefined, memory: {} });
        filterCalls = 0; useGame(base + 5); routing.travelToRoom(bare, "E5N41", { blockHostiles: false });
        const first = filterCalls;
        useGame(base + 6); routing.travelToRoom(bare, "E5N41", { blockHostiles: false });
        assert(first === 6 && filterCalls === 12, "ARK-289: a creep without id/hits is never memoized");

        // --- item 2b: the avoid set is derived once per tick
        const rival = "RivalPlayer";
        global.Memory = { rooms: { RivalRoom: { owner: rival }, FreeRoom: {} }, settings: { routing: { avoidPlayers: [rival] } } };
        useGame(base + 100);
        const origSort = Array.prototype.sort;
        let sorts = 0;
        Array.prototype.sort = function () {
            if (Array.isArray(this) && this.indexOf(rival) !== -1) sorts++;
            return origSort.apply(this, arguments);
        };
        let key, blockedList;
        try {
            for (let i = 0; i < 5; i++) {
                key = transitSafety.restrictionKey();
                blockedList = transitSafety.blockedPlayers();
                transitSafety.isBlockedRoom("RivalRoom");
            }
            assert(sorts === 1, "ARK-289: five restrictionKey/blockedPlayers/isBlockedRoom rounds in a tick build the set once (" + sorts + ")");
            useGame(base + 101);
            transitSafety.restrictionKey();
            assert(sorts === 2, "ARK-289: the next tick derives the set again");
            // boundary: a change inside the tick is seen at once, not after the tick
            Memory.settings.routing.avoidPlayers = [rival, "Other"];
            const widened = transitSafety.restrictionKey();
            assert(widened !== key && widened.indexOf("Other") !== -1,
                "ARK-289: a new manual entry changes the key inside the same tick");
            Memory.settings.routing.avoidPlayers.push("Third");
            assert(transitSafety.restrictionKey().indexOf("Third") !== -1,
                "ARK-289: an in-place push to the manual list is seen inside the same tick");
        } finally { Array.prototype.sort = origSort; }
        assert(JSON.stringify(blockedList) === JSON.stringify([rival]) && transitSafety.isBlockedRoom("RivalRoom") === true,
            "ARK-289: the shared blocked list is the manual entries and a room of an avoided player stays blocked");
        assert(transitSafety.isBlockedRoom("FreeRoom") === false, "ARK-289: an unowned room is never blocked");
        Memory.settings.routing.avoidPlayers = [];
        assert(transitSafety.isBlockedRoom("RivalRoom") === false, "ARK-289: emptying the list unblocks the room inside the tick");

        // --- item 4a: the scout-trace intent does not resolve a step while the trace is off
        useGame(base + 200);
        global.Memory = { rooms: {}, settings: {} };
        const pathCreep = { id: "np1", name: "np1", room: { name: "E1N45" }, pos: new RoomPosition(25, 37, "E1N45"),
            memory: { role: "hauler", _move: { path: "243777777776666555566778777788888", room: "E1N45" } } };
        const realNext = nativePath.nextStep;
        let resolved = 0;
        nativePath.nextStep = (c) => { resolved++; return realNext(c); };
        try {
            traffic.recordMoveToIntent(pathCreep);
            assert(resolved === 0, "ARK-289: recordMoveToIntent resolves no step while scoutTrace is off (" + resolved + ")");
            Memory.settings.debug = { scoutTrace: true };
            traffic.recordMoveToIntent(pathCreep);
            assert(resolved === 1, "ARK-289: ...and still resolves it once when scoutTrace is on (" + resolved + ")");
        } finally { nativePath.nextStep = realNext; }

        // --- item 4b: one parse per creep, tick, position and path string
        let reads = 0;
        const counted = { id: "np2", name: "np2", room: { name: "E1N45" }, memory: pathCreep.memory,
            pos: { get x() { reads++; return 25; }, y: 37, roomName: "E1N45" } };
        const step = nativePath.nextStep(counted);
        const firstReads = reads;
        reads = 0;
        const again = nativePath.nextStep(counted);
        const third = nativePath.nextStep(counted);
        assert(step && again === step && third === step && reads <= 2 * 2,
            "ARK-289: repeated nextStep calls in a tick share one parse (" + reads + " position reads after " + firstReads + ")");
        assert(step.x === 24 && step.y === 37 && step.direction === LEFT, "ARK-289: the shared step is the same live claim-path step");
        counted.memory = { _move: { path: "2437777", room: "E1N45" } };
        const rewritten = nativePath.nextStep(counted);
        assert(rewritten !== step && rewritten.x === 24 && rewritten.direction === LEFT,
            "ARK-289: a path rewritten mid-tick is parsed again");
        counted.pos = new RoomPosition(24, 37, "E1N45");
        const moved = nativePath.nextStep(counted);
        assert(moved.x === 23 && moved !== rewritten, "ARK-289: a creep that moved gets the step for its new tile");
        useGame(base + 201);
        const nextTick = nativePath.nextStep(counted);
        assert(nextTick !== moved && nextTick.x === moved.x && nextTick.y === moved.y,
            "ARK-289: a new tick parses again and yields the same step");
    } finally { global.Game = saved.game; global.Memory = saved.memory; }
};
