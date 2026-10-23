// ROADMAP 0192: a room bordering one of mine is never a shared route dead end -
// live 2026-10-23 both exits of W7N49 were marked and nothing born there could leave.
module.exports = function (project, assert) {
    const path = require("path");
    const routing = require(path.join(project, "src/utils/routing"));
    const saved = { game: global.Game, memory: global.Memory };
    try {
        const exits = {
            DeHub: { 7: "DeGate" },
            DeGate: { 3: "DeHub", 7: "DeBeyond" },
            DeBeyond: { 3: "DeGate", 7: "DeFar" },
            DeFar: { 3: "DeBeyond" },
            DeEntry: { 5: "DeCul" },
            DeCul: { 1: "DeEntry", 5: "DeOther" },
        };
        const time = 500000;
        global.Game = Object.assign({}, saved.game, {
            time,
            rooms: { DeHub: { name: "DeHub", controller: { my: true, level: 8 } } },
            creeps: {},
            map: Object.assign({}, saved.game.map, {
                describeExits: (name) => exits[name] || null,
                findRoute: (from, to, opts) => {
                    const cb = (opts && opts.routeCallback) || (() => 1);
                    return cb("DeGate") === Infinity ? ERR_NO_PATH : [{ exit: 7, room: "DeGate" }, { exit: 7, room: to }];
                },
            }),
        });
        global.Memory = {
            settings: {},
            creeps: {},
            rooms: {
                DeHub: { my: true },
                DeGate: { routeDeadEndUntil: time + 5000 },
                DeBeyond: { routeDeadEndUntil: time + 5000 },
            },
        };
        const gate = routing.isKnownDeadEnd("DeGate");
        const beyond = routing.isKnownDeadEnd("DeBeyond");
        const route = routing.findRoute("DeHub", "DeFar", {});
        assert(!gate && !Memory.rooms.DeGate.routeDeadEndUntil && beyond && Array.isArray(route) && route[0].room === "DeGate",
            "0192: a room's only exit marked as a dead end no longer isolates it (gate " + gate + ", beyond " + beyond + ")");
        routing.markDeadEnd("DeGate");
        delete Memory.rooms.DeBeyond.routeDeadEndUntil;
        routing.markDeadEnd("DeBeyond");
        assert(!Memory.rooms.DeGate.routeDeadEndUntil && Memory.rooms.DeBeyond.routeDeadEndUntil > time,
            "0192: a room next to one of mine is never marked a dead end; one further out still is");

        // a creep whose destination flips across a border is not bouncing off a dead end
        delete Memory.rooms.DeBeyond.routeDeadEndUntil;
        Game.map.findRoute = (from, to) => [{ exit: 3, room: to }];
        const flipper = Object.assign(Object.create(Creep.prototype), {
            name: "deFlipper", id: "deFlipper", fatigue: 0, body: [{ type: MOVE }],
            room: { name: "DeFar" }, pos: new RoomPosition(1, 25, "DeFar"),
            store: { getUsedCapacity: () => 0 },
            memory: { _routeStackDest: "DeFar", _routeTrail: ["DeBeyond", "DeFar", "DeBeyond"] },
            moveTo: () => OK,
        });
        routing.moveToRoom(flipper, "DeBeyond", { realRoute: false });
        // ROADMAP 0193: a creep standing in a marked room can still walk out of it
        Memory.rooms.DeStuck = { routeDeadEndUntil: time + 5000 };
        const walled = (m) => m instanceof PathFinder.CostMatrix &&
            [[0, 0], [25, 25], [49, 1]].every(([x, y]) => m.get(x, y) === 255);
        const retreat = routing.avoidCostCallback([], { currentRoomName: "DeStuck" });
        const hop = routing.hopCostCallback("DeStuck", "DeBeyond", {});
        const blank = () => new PathFinder.CostMatrix();
        assert(!walled(retreat("DeStuck", blank())) && !walled(hop("DeStuck", blank())) &&
            walled(routing.avoidCostCallback([], { currentRoomName: "DeFar" })("DeStuck", blank())),
            "0193: the room a creep stands in is never walled off for its own way out (a marked room still is for others)");
        delete Memory.rooms.DeStuck;

        // a real cul-de-sac: the only exit the creep can reach leads back where it came from
        const savedTerrain = Game.map.getRoomTerrain;
        Game.map.getRoomTerrain = (name) => name === "DeCul"
            ? { get: (x, y) => (x === 25 && y <= 25 ? 0 : TERRAIN_MASK_WALL) } : savedTerrain(name);
        const culCreep = Object.assign(Object.create(Creep.prototype), {
            name: "deCul", id: "deCul", fatigue: 0, body: [{ type: MOVE }],
            room: { name: "DeCul" }, pos: new RoomPosition(25, 25, "DeCul"),
            store: { getUsedCapacity: () => 0 },
            memory: { _routeStackDest: "DeOther", _routeStack: ["DeEntry", "DeCul"] },
            moveTo: () => ERR_NO_PATH,
        });
        Game.map.findRoute = (from, to) => [{ exit: 5, room: to }];
        routing.moveToRoom(culCreep, "DeOther", { realRoute: false });
        routing.moveToRoom(culCreep, "DeOther", { realRoute: false });
        Game.map.getRoomTerrain = savedTerrain;
        assert(routing.isKnownDeadEnd("DeCul"),
            "0193: a real cul-de-sac (its only reachable exit leads back) is still shared as a dead end");
        const log = console.log;
        console.log = () => {};
        const cleared = global.clearRouteDeadEnds();
        console.log = log;
        assert(cleared.indexOf("DeCul") !== -1 && !routing.isKnownDeadEnd("DeCul"),
            "0193: clearRouteDeadEnds() drops every shared mark at once");
        assert(!Memory.rooms.DeFar || !Memory.rooms.DeFar.routeDeadEndUntil,
            "0192: a creep flipping between two destinations across a border marks no dead end (trail " +
            JSON.stringify(flipper.memory._routeTrail) + ")");
    } finally {
        global.Game = saved.game;
        global.Memory = saved.memory;
    }
};
