// Room-LEVEL route planning: which chain of rooms to cross to reach ONE
// specific destination - the scout's sign/layout tasks, the reserver's
// reserve/claim missions - never the scout's exploratory wandering, which
// has no fixed destination to route around. Complements utils/move.js's
// travel(), which handles tile-level movement/caching once inside a room;
// this module only decides which rooms a cross-room moveTo() is allowed to
// cross through.

const remotes = require("../rooms/remotes");
const config = require("./config");
const mapExits = require("./mapExits");
const roomCache = require("./roomCache");
const traffic = require("./traffic");
const excuseMe = require("./excuseMe");
const transitSafety = require("./transitSafety");
const keeperTransit = require("./keeperTransit");
const nativePath = require("./nativePath");
const cpuMeter = require("./cpuMeter");
const { allies } = require("./hostiles");
const scoutTraceHistory = {};
// Derived crossing positions belong in the heap, never in serialized Memory.
const realRouteEntries = new WeakMap();
const checkedRouteEntries = new WeakSet();
const planningAttempts = new Map();
const planningReasons = new WeakMap();
const graphRoutes = new Map();
const passiveTravelPolicies = new Map(); // stable creep id -> policy last used for native movement
let passiveCleanupTick = -1;
let planningTick = -1;
let planningCleanupTick = -1;

function planningId(creep) {
    // Game objects are reconstructed each tick; identify live creeps by ID.
    return creep.id || creep.name || creep;
}

function planningGate(creep, toRoomName, opts) {
    if (Game.time < planningCleanupTick || Game.time - planningCleanupTick >= 50) {
        const keepTicks = config.get("routing.realRouteCacheTicks", 1500);
        for (const [id, entry] of planningAttempts) {
            if (Game.time < entry.tick || Game.time - entry.tick > keepTicks) planningAttempts.delete(id);
        }
        planningCleanupTick = Game.time;
    }
    const key = JSON.stringify([creep.room.name, toRoomName, creep.memory._routeAvoid || [],
        !!opts.blockHostiles, !!opts.allowSourceKeepers, transitSafety.restrictionKey(),
        opts.allowSourceKeepers ? keeperTransit.policyKey() : "off", passivePolicyKey(opts)]);
    const attempt = planningAttempts.get(planningId(creep));
    const cpu = Game.cpu;
    if (cpu && cpu.bucket < config.get("routing.realRouteMinBucket", 1000)) return { key, reason: "bucket" };
    if (attempt && attempt.key === key && attempt.allowRoom === opts.allowRoom &&
        Game.time >= attempt.tick && Game.time < attempt.nextRetryTick) {
        return { key, cached: true, attempt, reason: "retry_backoff" };
    }
    if (cpu && Number.isFinite(cpu.tickLimit) && planningTick === Game.time) {
        return { key, reason: "tick_search_limit" };
    }
    let maxOps = config.get("routing.realRouteMaxOps", 20000);
    if (cpu && Number.isFinite(cpu.tickLimit) && typeof cpu.getUsed === "function") {
        const planningLimit = opts.allowUnplannedHop === true && Number.isFinite(cpu.limit)
            ? Math.min(cpu.tickLimit, cpu.limit) : cpu.tickLimit;
        const spare = planningLimit - cpu.getUsed() - config.get("routing.realRouteCpuReserve", 5);
        if (spare < config.get("routing.realRouteMinCpu", 5)) return { key, reason: "tick_cpu" };
        const budget = Math.min(spare, config.get("routing.realRouteCpuBudget", 10));
        maxOps = Math.min(maxOps, Math.max(1, Math.floor(budget * config.get("routing.realRouteOpsPerCpu", 1000))));
    }
    return { key, maxOps };
}

function planningStatus(creep) {
    const attempt = planningAttempts.get(planningId(creep));
    return { reason: planningReasons.get(creep), lastSearchTick: attempt && attempt.tick,
        maxOps: attempt && attempt.maxOps, cpu: attempt && attempt.cpu,
        nextRetryTick: attempt && attempt.nextRetryTick };
}

let blockedRoomMatrix;
function nativeBlockedRoomMatrix() {
    // moveTo's costCallback ignores false; only roomCallback accepts it.
    // Keep the template in heap and isolate it from caller/engine mutations.
    if (!blockedRoomMatrix) {
        blockedRoomMatrix = new PathFinder.CostMatrix();
        for (let x = 0; x < 50; x++) {
            for (let y = 0; y < 50; y++) blockedRoomMatrix.set(x, y, 255);
        }
    }
    return blockedRoomMatrix.clone();
}

function requestCrossRoomClearance(creep) {
    return cpuMeter.span("routing.clearance", () => requestCrossRoomClearanceNow(creep));
}

function requestCrossRoomClearanceNow(creep) {
    if (!creep.room || typeof creep.room.lookForAt !== "function") return false;
    const step = nativePath.nextStep(creep);
    if (!step) return false;
    const { x, y, direction } = step;
    const blocker = creep.room
        .lookForAt(LOOK_CREEPS, x, y)
        .find((other) => other.my && other.id !== creep.id);
    if (!blocker || !excuseMe.ask(creep, x, y)) return false;
    creep.move(direction);
    return true;
}

function followCachedStep(creep) {
    const step = nativePath.nextStep(creep);
    if (!step) return false;
    const direction = step.direction;
    const result = creep.move(direction);
    traceScoutMove(creep, "cached-step", null, result, { direction });
    return true;
}

function scoutTraceNextStep(creep) {
    const step = nativePath.nextStep(creep);
    if (!step) return null;
    const { x, y, direction } = step;
    return {
        pos: creep.room.name + ":" + x + "," + y,
        direction,
        creeps: creep.room.lookForAt(LOOK_CREEPS, x, y).map((other) => ({
            name: other.name,
            role: other.memory && other.memory.role,
            fatigue: other.fatigue,
        })),
        terrain: creep.room.getTerrain().get(x, y),
        structures: creep.room.lookForAt(LOOK_STRUCTURES, x, y).map((structure) =>
            structure.structureType
        ),
        sites: creep.room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y).map((site) =>
            site.structureType
        ),
    };
}

function traceScoutMove(creep, action, targetPos, status, detail) {
    if (
        creep.memory.role !== "scout" ||
        !Memory.settings ||
        !Memory.settings.debug ||
        !Memory.settings.debug.scoutTrace
    ) return;
    const traceKey = creep.id || creep.name;
    const previous = scoutTraceHistory[traceKey];
    const previousTick = previous && previous.tick === Game.time - 1 ? previous : null;
    const position = {
        room: creep.room.name,
        x: creep.pos.x,
        y: creep.pos.y,
    };
    console.log("[scoutTrace] " + JSON.stringify({
        tick: Game.time,
        action,
        status,
        detail,
        progressKey: creep.memory._routeProgressKey,
        progressPos: creep.memory._routeProgressPos,
        pos: creep.room.name + ":" + creep.pos.x + "," + creep.pos.y,
        target: targetPos && targetPos.roomName + ":" + targetPos.x + "," + targetPos.y,
        fatigue: creep.fatigue,
        spawning: creep.spawning,
        activeMove: creep.body.filter((part) => part.type === MOVE && part.hits > 0).length,
        moveDest: creep.memory._move && creep.memory._move.dest,
        nextStep: scoutTraceNextStep(creep),
        realRoute: creep.memory._realRoute,
        routeDest: creep.memory._realRouteDest,
        avoid: creep.memory._routeAvoid,
        retreatTo: creep.memory._routeRetreatTo,
        noPath: creep.memory._routeNoPathTicks,
        previousTick: previousTick && previousTick.position,
        movedSincePreviousTick: previousTick &&
            (previousTick.position.room !== position.room ||
                previousTick.position.x !== position.x ||
                previousTick.position.y !== position.y),
    }));
    if (action === "native-after" || action === "route-after") {
        traffic.watchScoutMove(creep);
        scoutTraceHistory[traceKey] = { tick: Game.time, position };
    }
}

// Highway rooms sit on the map's coordinate grid (either axis a multiple of
// 10) - open, sourceless, usually ownerless space that forms natural travel
// corridors between the clusters of owned/claimed rooms. Preferred whenever
// a creep has one specific room to reach.
function isHighwayRoom(roomName) {
    const m = /^[EW](\d+)[NS](\d+)$/.exec(roomName);
    if (!m) return false;
    return Number(m[1]) % 10 === 0 || Number(m[2]) % 10 === 0;
}

// A creep that walks OUT of a room and back IN, over and over, on the way
// to one fixed destination - room-name trail [A,B,A,B]. Confirmed live
// (ROADMAP 0062 same-day fix): unlike the frozen-in-place cases below, the
// creep here genuinely MOVES every cycle (out the door, pause, back in,
// pause, back out) - its position never repeats for consecutive ticks, so
// isStuck()'s position-freeze check can't see this pattern at all, only a
// room-NAME trail can. Pure detection only - moveToRoom() below feeds
// whichever room the pattern closes on (creep.room.name at that moment,
// always the far side the creep keeps failing to get past - ROADMAP 0063)
// through the exact same retreatFrom() as a frozen stall.
function isBouncing(creep) {
    const trail = creep.memory._routeTrail || [];
    if (trail[trail.length - 1] !== creep.room.name) {
        trail.push(creep.room.name);
        if (trail.length > 4) trail.shift();
        creep.memory._routeTrail = trail;
    }
    return (
        trail.length === 4 &&
        trail[0] === trail[2] &&
        trail[1] === trail[3] &&
        trail[0] !== trail[1]
    );
}

// Is this creep sitting on one of the room's edge coordinates (x/y 0 or
// 49)? Only used now to gate the last-resort exit-tile nudge below (ROADMAP
// 0060) - which room a border stall was heading into no longer matters
// (ROADMAP 0063 - see retreatFrom()).
function isOnBorder(creep) {
    return (
        creep.pos.x === 0 || creep.pos.x === 49 ||
        creep.pos.y === 0 || creep.pos.y === 49
    );
}

// --- stall detection: a creep sitting still, several ticks running,
// anywhere in a room - not just a border tile. Confirmed live (ROADMAP
// 0060): the engine won't let a creep rest on an exit tile - one that stops
// there without a fresh move queued gets shoved back off it, which can
// happen before the next tick's script even reads its position. A creep
// stuck wandering (or truly frozen) somewhere in a room's interior (a maze
// of natural walls, a pocket with no way through) is the same blind spot,
// just never on a border tile at all. Generalized (ROADMAP 0061, researched
// from screeps-cartographer's creepIsStuck): same position/tick bookkeeping,
// anywhere in the room, and a tick with creep.fatigue > 0 never counts
// toward the counter - ordinary terrain/body fatigue isn't "stuck", only a
// creep that COULD move but hasn't. keyPrefix keeps independent callers
// (this module's own moveToRoom, roles/scout.js's free-roam exploration)
// from clobbering each other's tracking on a creep that does both jobs at
// different times.
function isStuck(creep, keyPrefix) {
    const posField = keyPrefix + "Pos";
    const ticksField = keyPrefix + "Ticks";
    if (creep.fatigue > 0) {
        creep.memory[posField] = undefined;
        creep.memory[ticksField] = 0;
        return false;
    }
    const posKey = creep.pos.x + ":" + creep.pos.y + ":" + creep.room.name;
    if (creep.memory[posField] === posKey) {
        creep.memory[ticksField] = (creep.memory[ticksField] || 0) + 1;
    } else {
        creep.memory[posField] = posKey;
        creep.memory[ticksField] = 0;
    }
    return creep.memory[ticksField] >= config.get("routing.stuckTicks", 4) - 1;
}

// Step 1 tile in from whichever edge(s) the creep is sitting on, away from
// the border - queues an actual move intent for this tick directly (not
// moveTo()) so the engine's exit-tile snapback (ROADMAP 0060) never applies
// mid-tick. Returns false only if the creep isn't on an edge at all
// (nothing to nudge away from).
function nudgeAwayFromBorder(creep) {
    const x = creep.pos.x === 0 ? 1 : creep.pos.x === 49 ? 48 : creep.pos.x;
    const y = creep.pos.y === 0 ? 1 : creep.pos.y === 49 ? 48 : creep.pos.y;
    if (x === creep.pos.x && y === creep.pos.y) return false;
    creep.move(creep.pos.getDirectionTo(new RoomPosition(x, y, creep.room.name)));
    return true;
}

// A room worth treating as dangerous to route through under
// opts.blockHostiles - either an actual hostile creep has been seen there
// (rooms/remotes.hasHostiles), or the room is owned outright by someone
// else's empire (rooms/remotes.isForeignOwned). ROADMAP 0064 live
// follow-up: a claimer walked straight into an enemy-owned room with zero
// hostile creeps currently visible, and got blocked anyway by walls/
// ramparts the owner had already built - creep presence was never the only
// way a room can be a threat to route through. An ally's room is exempt
// from the ownership half (same call isForeignOwned already makes) - their
// own interior obstacles are the separate, narrower problem ROADMAP 0061's
// terrain-slack handles.
function isDangerousRoom(roomName, opts) {
    if (remotes.isForeignOwned(roomName) && !(opts && opts.trustPassiveOwners &&
        (opts.probeTransit || require("../rooms/towerDrain").trustedRoom(roomName, opts.drainedRooms)))) return true;
    if (opts && opts.allowSourceKeepers && keeperTransit.isKeeperRoom(roomName)) {
        return !keeperTransit.canTransit(roomName);
    }
    return remotes.hasHostiles(roomName);
}

function passivePolicyKey(opts) {
    return opts && opts.trustPassiveOwners
        ? "trusted:" + !!opts.probeTransit + ":" + require("../rooms/towerDrain").transitKey(opts.drainedRooms) : "off";
}

function blockedPassiveTransit(roomName, opts) {
    return opts && opts.trustPassiveOwners && !opts.probeTransit && isDangerousRoom(roomName, opts);
}

// ROADMAP 0077/0083 - multi-room routing needs a narrower structure policy
// than movement within one room: walls and private ramparts block a route,
// while public ramparts owned by another player remain valid tiles. Keep this
// matrix separate from utils/move.js's intra-room matrix so the two policies
// cannot change each other. The result is cached on the heap and uses the
// roomCache slot already shared by the rest of the tick.
const knownRoutingMatrices = {};

function routingStructureMatrix(room, roadCost) {
    const structures = roomCache.structures(room);
    const version = structures.map((structure) =>
        [structure.id, structure.structureType, structure.my ? 1 : 0, structure.isPublic ? 1 : 0].join(":"))
        .join("|");
    const cacheKey = version + "|road:" + roadCost;
    const cached = knownRoutingMatrices[room.name];
    if (cached && cached.version === cacheKey) return cached.matrix;

    const matrix = new PathFinder.CostMatrix();
    for (const structure of structures) {
        // A matrix returned from costCallback REPLACES the engine's own, so
        // every non-walkable structure (extension, spawn, tower, ...) has
        // to be blocked here too - not only walls. Leaving them at 0 sent a
        // claimer's cached path straight through its home's extensions and
        // parked it in a dead-end pocket.
        const type = structure.structureType;
        if (type === STRUCTURE_ROAD) {
            matrix.set(structure.pos.x, structure.pos.y, roadCost);
        } else if (type === STRUCTURE_RAMPART) {
            if (!structure.my && !structure.isPublic) matrix.set(structure.pos.x, structure.pos.y, 255);
        } else if (type !== STRUCTURE_CONTAINER && type !== STRUCTURE_PORTAL) {
            matrix.set(structure.pos.x, structure.pos.y, 255);
        }
    }
    knownRoutingMatrices[room.name] = { version: cacheKey, matrix };
    return matrix;
}

function carryPartCapacity() {
    return typeof CREEP_PART_MAX_ENERGY === "number" ? CREEP_PART_MAX_ENERGY : 50;
}

// ARK-289: a creep's costs only change with its active parts (its hits) and the number of
// loaded carry parts, yet moveToRoom asked for them on every call, twice. Kept in the heap per
// creep id, keyed by body length + hits, then by the load bucket; the unit tests pin the result
// to bodyTravelCosts. A creep without id/hits (a fixture) is computed directly.
const creepCosts = new Map();
let creepCostsCleanupTick = -1;

function creepTravelCosts(creep, carriedAmount) {
    if (!creep.id || !Array.isArray(creep.body) || !Number.isFinite(creep.hits)) {
        return bodyTravelCosts(creep.body, carriedAmount);
    }
    if (Game.time < creepCostsCleanupTick || Game.time - creepCostsCleanupTick >= 100) {
        for (const [id, entry] of creepCosts) {
            if (Game.time < entry.tick || Game.time - entry.tick > 1500) creepCosts.delete(id);
        }
        creepCostsCleanupTick = Game.time;
    }
    const sig = creep.body.length + ":" + creep.hits;
    let entry = creepCosts.get(creep.id);
    if (!entry || entry.sig !== sig) {
        entry = { sig, tick: Game.time, byLoad: new Map() };
        creepCosts.set(creep.id, entry);
    }
    entry.tick = Game.time;
    const load = Math.ceil(Math.max(0, Number(carriedAmount) || 0) / carryPartCapacity());
    if (!entry.byLoad.has(load)) entry.byLoad.set(load, bodyTravelCosts(creep.body, carriedAmount));
    return entry.byLoad.get(load);
}

function usedCapacity(creep) {
    return creep.store && creep.store.getUsedCapacity ? creep.store.getUsedCapacity() : 0;
}

// Costs for a callback: the ones moveToRoom already resolved (opts.bodyCosts, possibly null
// for a body with no MOVE), else computed from opts.body.
function callbackCosts(opts) {
    const costs = opts.bodyCosts !== undefined ? opts.bodyCosts : bodyTravelCosts(opts.body, opts.carriedAmount);
    return costs || { roadCost: 1 };
}

function bodyTravelCosts(body, carriedAmount) {
    if (!Array.isArray(body) || !body.length) return null;
    const isActive = (part) =>
        !part || typeof part !== "object" || part.hits === undefined || part.hits > 0;
    const typeOf = (part) =>
        part && typeof part === "object" ? part.type : part;
    const moveParts = body.filter((part) =>
        isActive(part) && typeOf(part) === MOVE
    ).length;
    if (!moveParts) return null;
    const activeParts = body.filter(isActive).length;
    const carryParts = body.filter((part) =>
        isActive(part) && typeOf(part) === CARRY
    ).length;
    const amount = Math.max(0, Number(carriedAmount) || 0);
    const carryCapacity = carryPartCapacity();
    const loadedCarryParts = Math.min(carryParts, Math.ceil(amount / carryCapacity));
    const otherParts = activeParts - moveParts - carryParts + loadedCarryParts;
    const ticksPerTile = (fatiguePerPart) =>
        Math.max(1, Math.ceil((fatiguePerPart * otherParts) / (2 * moveParts)));
    return {
        roadCost: ticksPerTile(1),
        plainCost: ticksPerTile(2),
        swampCost: ticksPerTile(10),
    };
}

function knownStructureMatrix(roomName, roadCost) {
    const room = Game.rooms[roomName];
    return room ? routingStructureMatrix(room, roadCost === undefined ? 1 : roadCost) : null;
}

function travelMatrix(roomName, roadCost, opts, fallback) {
    const base = knownStructureMatrix(roomName, roadCost) || fallback;
    if (opts && opts.allowSourceKeepers && keeperTransit.isKeeperRoom(roomName)) {
        return keeperTransit.matrix(roomName, base) || nativeBlockedRoomMatrix();
    }
    return base;
}

// ROADMAP 0076 - a room retreatFrom() below CONFIRMS as a genuine dead end
// (a creep was physically standing there and native moveTo() returned
// ERR_NO_PATH repeatedly - ROADMAP 0063 made this blame reliable, no
// longer a guess) is a fact about the ROOM, not just that one creep's
// trip. Sharing it lets every OTHER creep - a second pioneer sent moments
// later, say - skip discovering the exact same thing the hard way instead
// of each walking in and backing out independently. Confirmed live: an
// ally's interior rampart/wall (ROADMAP 0064's own terrain-only gap,
// still open in ROADMAP.md's "Later" section) blocked a pioneer's route
// through a room neither computeRealRoute (terrain-only) nor findRoute
// (room-graph only, ally exempt from isDangerousRoom on purpose) could
// see coming - but once ONE creep confirms it the hard way, there's no
// reason for a sibling pioneer sent right after to repeat the exact same
// wasted trip.
//
// This revives the spirit of the global blacklist ROADMAP 0058 had and
// ROADMAP 0062 deliberately killed - but 0062's reason for killing it
// (guessing WRONG which of two candidate rooms was the actual trap, a
// coin-flip between the room the creep was in and the one it came from)
// was fixed by 0063, which this only ever runs AFTER: creep.room.name at
// the moment retreatFrom() fires is ground truth now, never a guess.
// TTL'd (routing.deadEndTicks) since the obstruction can change - an ally
// might open a rampart or tear down a wall; console clearRouteDeadEnd()
// resets one early without waiting it out.
function isKnownDeadEnd(roomName) {
    const mem = Memory.rooms[roomName];
    if (remotes.isAllyOwned(roomName) || (mem && mem.routeDeadEndUntil && bordersMine(roomName))) {
        if (mem && mem.routeDeadEndUntil) delete mem.routeDeadEndUntil;
        return false;
    }
    return !!(mem && mem.routeDeadEndUntil && mem.routeDeadEndUntil > Game.time);
}

// ROADMAP 0192: a room next to one of mine is that room's way in and out, never a
// shared dead end. Live 2026-10-23: W8N49 and W6N49, the only exits of W7N49 (walls
// north and south), were both marked, so the room graph had no way out of W7N49 and
// every creep born there - looters, helpers - stood at home for thousands of ticks.
// A real trap there is still left to each creep's own _routeAvoid / retreat.
function bordersMine(roomName) {
    const exits = mapExits.exits(roomName);
    if (!exits) return false;
    for (const dir in exits) {
        const room = Game.rooms[exits[dir]];
        if (remotes.isMine(exits[dir]) || (room && room.controller && room.controller.my)) return true;
    }
    return false;
}

// ROADMAP 0193: flood-fill the room the creep stands in (it has vision there) over
// terrain and blocking structures from the creep's tile. A dead end is a room whose
// only reachable exits lead back to the room the creep came from; any exit toward
// another room means the failure was the router's, not the room's.
const OBSTACLES = typeof OBSTACLE_OBJECT_TYPES !== "undefined" ? OBSTACLE_OBJECT_TYPES
    : ["spawn", "creep", "powerCreep", "source", "mineral", "controller", "constructedWall", "extension", "link",
        "storage", "tower", "observer", "powerSpawn", "powerBank", "lab", "terminal", "nuker", "factory", "invaderCore"];
const EXIT_SIDES = [[1, (x, y) => y === 0], [3, (x, y) => x === 49], [5, (x, y) => y === 49], [7, (x, y) => x === 0]];

function confirmsDeadEnd(creep) {
    const room = creep.room;
    const exits = mapExits.exits(room.name);
    if (!exits || !Game.map.getRoomTerrain) return false;
    const stack = creep.memory._routeStack || [];
    let cameFrom = null;
    for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i] !== room.name) { cameFrom = stack[i]; break; }
    }
    const terrain = Game.map.getRoomTerrain(room.name);
    const blocked = new Set();
    const structures = typeof room.find === "function" ? roomCache.structures(room) : [];
    for (const s of structures) {
        const passable = s.structureType === STRUCTURE_RAMPART ? (s.my || s.isPublic)
            : OBSTACLES.indexOf(s.structureType) === -1;
        if (!passable) blocked.add(s.pos.x * 50 + s.pos.y);
    }
    const seen = new Uint8Array(2500);
    const queue = [creep.pos.x * 50 + creep.pos.y];
    seen[queue[0]] = 1;
    for (let head = 0; head < queue.length; head++) {
        const x = Math.floor(queue[head] / 50), y = queue[head] % 50;
        for (const [dir, onSide] of EXIT_SIDES) {
            if (onSide(x, y) && exits[dir] && exits[dir] !== cameFrom) return false;
        }
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                const nx = x + dx, ny = y + dy, key = nx * 50 + ny;
                if (nx < 0 || ny < 0 || nx > 49 || ny > 49 || seen[key]) continue;
                seen[key] = 1;
                if (terrain.get(nx, ny) & TERRAIN_MASK_WALL || blocked.has(key)) continue;
                queue.push(key);
            }
        }
    }
    return true;
}

function markDeadEnd(roomName) {
    // ROADMAP 0078 - see retreatFrom()'s own comment: never share a room I
    // own as a confirmed dead end. architect.js plans roads to every exit
    // by design, so a failure to route through/out of an owned room is
    // never a genuine, permanent fact about the room - always something
    // transient (search-space constraints, a build in progress) that a
    // shared, TTL'd mark would otherwise block every creep's routing on
    // for no reason. Confirmed live: exactly this happened.
    if (remotes.isMine(roomName) || remotes.isAllyOwned(roomName) || bordersMine(roomName)) return;

    const alreadyKnown = isKnownDeadEnd(roomName);
    const ticks = config.get("routing.deadEndTicks", 10000);
    const mem = Memory.rooms[roomName] || (Memory.rooms[roomName] = {});
    mem.routeDeadEndUntil = Game.time + ticks;
    if (!alreadyKnown) {
        console.log(
            `[routing] ${roomName} confirmed a route dead end - every creep avoids it for ` +
                `${ticks} ticks (clearRouteDeadEnd("${roomName}") to reset early)`
        );
    }
}

// ROADMAP 0193: drop every shared dead-end mark at once - the ones made before marks
// needed the room's own confirmation can be wrong; real dead ends get re-marked.
global.clearRouteDeadEnds = function () {
    const cleared = Object.keys(Memory.rooms || {}).filter((name) => Memory.rooms[name].routeDeadEndUntil);
    for (const name of cleared) delete Memory.rooms[name].routeDeadEndUntil;
    console.log(`[routing] cleared ${cleared.length} route dead-end mark(s)` + (cleared.length ? ": " + cleared.join(" ") : ""));
    return cleared;
};

global.clearRouteDeadEnd = function (roomName) {
    if (!Memory.rooms[roomName] || !Memory.rooms[roomName].routeDeadEndUntil) {
        console.log(`[routing] ${roomName} wasn't marked as a route dead end`);
        return;
    }
    delete Memory.rooms[roomName].routeDeadEndUntil;
    console.log(`[routing] ${roomName} route dead-end mark cleared`);
};

// Room-level route to `toRoomName`: opts.avoid (array of room names, ROADMAP
// 0062 - see moveToRoom() below) is excluded outright; highway rooms are
// cheapened so the search prefers them; a dangerous room (isDangerousRoom
// above) is heavily penalized, or - with opts.blockHostiles - excluded
// outright too. opts.allowRoom (ROADMAP 0075, (roomName) => boolean) is an
// extra, optional restriction ON TOP of avoid/hostile - a room this rejects
// is excluded outright regardless of everything else, same treatment as
// avoid. Lets a caller confine the whole trip to a subset of rooms it
// decides (remoteHauler/remoteMiner: only mine/reserved-by-me + the trip's
// own destination - the same rule remotes.roomCallback used to enforce on
// its own, narrower costCallback) without routing.js needing to know
// anything about what that subset means. Returns null when
// Game.map.findRoute finds nothing under those constraints.
function findRoute(fromRoomName, toRoomName, opts) {
    return cpuMeter.span("routing.graphRoute", () => selectGraphRoute(fromRoomName, toRoomName, opts));
}

// Scalar inputs of the ordinary room policy; keeper observation stays live.
// Visibility enters only through the transit owner it resolves to: a creep
// entering or leaving a route room must not invalidate everyone's route.
function graphRoomState(roomName) {
    const mem = Memory.rooms && Memory.rooms[roomName];
    const owner = mem && mem.owner;
    return [owner && typeof owner === "object" ? owner.username : owner,
        !!(mem && mem.my), mem && mem.reservation && mem.reservation.username,
        !!(mem && mem.enemies > 0), !!(mem && mem.routeDeadEndUntil > Game.time),
        transitSafety.roomPlayer(roomName)];
}

function selectGraphRoute(fromRoomName, toRoomName, opts) {
    opts = opts || {};
    if (toRoomName !== fromRoomName && transitSafety.isBlockedRoom(toRoomName)) return null;
    const avoid = opts.avoid || [];
    const hostilePenalty = config.get("routing.hostilePenalty", 10);
    const nonHighwayPenalty = config.get("routing.nonHighwayPenalty", 2);
    const blocked = transitSafety.blockedPlayers();
    const roomCost = (roomName) => {
            if (roomName !== fromRoomName && transitSafety.isBlockedRoom(roomName, blocked)) return Infinity;
            if (avoid.indexOf(roomName) !== -1) return Infinity;
            if (isKnownDeadEnd(roomName)) return Infinity;
            if (opts.allowRoom && !opts.allowRoom(roomName)) return Infinity;
            if (roomName === toRoomName) return 1;
            const dangerous = isDangerousRoom(roomName, opts);
            if (blockedPassiveTransit(roomName, opts)) return Infinity;
            if (dangerous && opts.blockHostiles) return Infinity;
            let cost = 1;
            if (dangerous) cost += hostilePenalty;
            if (!isHighwayRoom(roomName)) cost += nonHighwayPenalty;
            return cost;
    };
    // Cache only opted-in trips with stable room policies, never a dynamic predicate.
    const ttl = config.get("routing.graphRouteCacheTicks", 50);
    const cacheKey = opts.allowUnplannedHop === true && !opts.allowRoom && ttl > 0
        ? JSON.stringify([fromRoomName, toRoomName, avoid, !!opts.blockHostiles,
            !!opts.allowSourceKeepers, hostilePenalty, nonHighwayPenalty, passivePolicyKey(opts),
            transitSafety.restrictionKey(), opts.allowSourceKeepers ? keeperTransit.policyKey() : "off",
            allies(), remotes.myUsername(), !!opts.incrementalRoute])
        : null;
    const cached = cacheKey && graphRoutes.get(cacheKey);
    if (cached && Game.time >= cached.tick && Game.time - cached.tick < ttl &&
        (cached.states ? cached.states.every(([roomName, state]) => {
            const current = graphRoomState(roomName);
            return state.every((value, i) => value === current[i]);
        }) : Array.from(cached.costs).every(([roomName, cost]) => roomCost(roomName) === cost))) {
        return cached.route.map((step) => Object.assign({}, step));
    }
    if (cacheKey) graphRoutes.delete(cacheKey);
    const observed = new Map();
    const route = cpuMeter.span("routing.graphSearch", () => Game.map.findRoute(fromRoomName, toRoomName, {
        routeCallback: (roomName) => {
            const cost = roomCost(roomName);
            if (cacheKey) observed.set(roomName, cost);
            return cost;
        },
    }));
    if (cacheKey && Array.isArray(route) && route.length) {
        // Include returned rooms even if a stub or engine did not query their cost.
        for (const step of route) observed.set(step.room, roomCost(step.room));
        // Incremental trips need a safe chosen itinerary, not optimality across
        // every discarded alternative. TTL still refreshes route preferences.
        const tracked = opts.incrementalRoute
            ? new Map(route.map((step) => [step.room, observed.get(step.room)])) : observed;
        const cap = Math.max(1, config.get("routing.graphRouteCacheEntries", 128));
        while (graphRoutes.size >= cap) graphRoutes.delete(graphRoutes.keys().next().value);
        graphRoutes.set(cacheKey, { tick: Game.time, costs: tracked,
            states: opts.allowSourceKeepers || opts.trustPassiveOwners ? null : Array.from(tracked.keys(), (roomName) => [roomName, graphRoomState(roomName)]),
            route: route.map((step) => Object.assign({}, step)) });
    }
    return route === ERR_NO_PATH ? null : route;
}

// Incremental travel consumes only the next crossing, so the graph decision
// is reused for the rest of the creep's stay in the room (heap, keyed by
// creep id). The chosen hop and the destination are re-checked every tick;
// rooms further along are re-evaluated on entering the next room or at TTL.
const incrementalHops = new Map();
let incrementalHopsCleanupTick = -1;

function incrementalRoute(creep, toRoomName, routeOpts) {
    if (routeOpts.allowRoom) return findRoute(creep.room.name, toRoomName, routeOpts);
    const ttl = config.get("routing.graphRouteCacheTicks", 50);
    if (Game.time < incrementalHopsCleanupTick || Game.time - incrementalHopsCleanupTick >= ttl) {
        for (const [id, memo] of incrementalHops) {
            if (Game.time < memo.tick || Game.time - memo.tick >= ttl) incrementalHops.delete(id);
        }
        incrementalHopsCleanupTick = Game.time;
    }
    const id = planningId(creep);
    const key = [creep.room.name, toRoomName, routeOpts.avoid.join(","), !!routeOpts.blockHostiles,
        !!routeOpts.allowSourceKeepers, creep.memory._routeTransitKey, creep.memory._routeKeeperKey,
        passivePolicyKey(routeOpts)].join("|");
    const memo = incrementalHops.get(id);
    if (memo && memo.key === key && Game.time >= memo.tick && Game.time - memo.tick < ttl &&
        [memo.route[0].room, toRoomName].every((roomName) => !isKnownDeadEnd(roomName) &&
            !transitSafety.isBlockedRoom(roomName) &&
            !(routeOpts.blockHostiles && isDangerousRoom(roomName, routeOpts)) &&
            (roomName === toRoomName || !blockedPassiveTransit(roomName, routeOpts)))) {
        return memo.route.map((step) => Object.assign({}, step));
    }
    const route = findRoute(creep.room.name, toRoomName, routeOpts);
    if (Array.isArray(route) && route.length) {
        incrementalHops.set(id, { key, tick: Game.time, route: route.map((step) => Object.assign({}, step)) });
    } else {
        incrementalHops.delete(id);
    }
    return route;
}

// costCallback for Creep.moveTo(): the creep's current room, the
// destination, whatever rooms findRoute() picked, AND (ROADMAP 0061,
// researched from screeps-cartographer's findRoute enhancement) each of
// those rooms' known neighbors (utils/mapExits.known) are passable - every
// other room is excluded from the search. Game.map.findRoute only reasons
// about room-graph adjacency, never terrain inside a room, so the exact
// minimal hop sequence can leave the PathFinder with zero slack to route
// around an internal obstacle it can't see coming (a natural-wall maze, a
// pocket). The extra neighbors only ever ADD slack inside the general
// direction findRoute already chose; they never override its preference
// (hostile-avoidance, highway routing, opts.avoid). Fail-soft fallback: no
// exits intel for a hop yet (room never visited) just means no slack added
// for it.
function routeCostCallback(route, currentRoomName, toRoomName, opts) {
    opts = opts || {};
    const avoid = opts.avoid || [];
    const costs = callbackCosts(opts);
    const allowed = new Set([currentRoomName, toRoomName]);
    if (route) {
        for (const step of route) {
            if (opts.allowRoom && !opts.allowRoom(step.room)) continue;
            // ROADMAP 0076 - see isKnownDeadEnd()'s own comment.
            if (isKnownDeadEnd(step.room)) continue;
            allowed.add(step.room);
            const exits = mapExits.known(step.room);
            if (!exits) continue;
            for (const neighbor of Object.values(exits)) {
                if (avoid.indexOf(neighbor) !== -1) continue;
                if (opts.blockHostiles && isDangerousRoom(neighbor, opts) || blockedPassiveTransit(neighbor, opts)) continue;
                // ROADMAP 0075 - see findRoute()'s own allowRoom comment.
                if (opts.allowRoom && !opts.allowRoom(neighbor)) continue;
                if (isKnownDeadEnd(neighbor)) continue;
                allowed.add(neighbor);
            }
        }
    }
    // ROADMAP 0077 - see knownStructureMatrix()'s own comment: a room this
    // allowlist already accepted gets known-structure obstacles layered in
    // when it's currently in vision, instead of the bare terrain-only
    // matrix the engine handed in.
    return (roomName, matrix) => {
        if (roomName !== currentRoomName && transitSafety.isBlockedRoom(roomName)) return nativeBlockedRoomMatrix();
        if (roomName !== currentRoomName && roomName !== toRoomName && blockedPassiveTransit(roomName, opts)) return nativeBlockedRoomMatrix();
        return allowed.has(roomName) ? travelMatrix(roomName, costs.roadCost, opts, matrix) : nativeBlockedRoomMatrix();
    };
}

// ROADMAP 0064 live follow-up - the actual root cause, found with a raw
// PathFinder.search from the console (no code of ours in the way): a
// creep's real route kept getting blamed for dead ends in rooms later
// proven, room by room, to be completely clean. The smoking gun: a raw
// search from the creep's own live position, excluding only the ONE
// genuinely closed room, found a complete path in ~1300 ops straight
// through every room routeCostCallback() above had been blaming - the
// EXACT rooms a validated _realRoute already said were fine.
//
// routeCostCallback() above is an ALLOWLIST: only the exact rooms
// computeRealRoute()'s room-sequence names, plus one layer of each of
// THEIR known neighbors, are traversable - everything else is
// unconditionally blocked (ROADMAP 0061's own design, "no slack to route
// around an internal obstacle"). computeRealRoute() itself is the
// opposite - a BLOCKLIST (only opts.avoid/hostile excluded, every other
// room fully open, see its own roomCallback above). So a room sequence
// computeRealRoute() validates as walkable can still be unreachable
// through the allowlist if the REAL tile-level path needs to wiggle
// through so much as one room that isn't the exact sequence or a direct
// neighbor of it - which real terrain, full of natural-wall mazes, does
// often enough to explain every failure traced today. The one layer of
// neighbor slack (ROADMAP 0061) was a hedge against exactly this, and it
// wasn't enough.
//
// So: once a route has actually been validated against real terrain
// (opts.realRoute, an active _realRoute), TRUST that validation and give
// the native search the SAME freedom computeRealRoute() itself used -
// blocklist, not allowlist. moveToRoom() below only reaches for this
// while a validated _realRoute is driving the route; the findRoute()-only
// fallback (a room-graph guess, never terrain-checked) keeps using
// routeCostCallback()'s narrower allowlist - that guess has never been
// walked before, so keeping it roughly on the path findRoute() chose is
// still the safer default there.
function avoidCostCallback(avoid, opts) {
    opts = opts || {};
    avoid = avoid || [];
    const costs = callbackCosts(opts);
    return (roomName, matrix) => {
        // ROADMAP 0193: the room the creep stands in is never walled off - every mark
        // below means "do not enter", and blocking the start tile left a retreating
        // creep with an empty path on its own border for good (live: W10N48)
        if (roomName === opts.currentRoomName) return travelMatrix(roomName, costs.roadCost, opts, matrix);
        if (transitSafety.isBlockedRoom(roomName)) return nativeBlockedRoomMatrix();
        if (roomName !== opts.targetRoomName && blockedPassiveTransit(roomName, opts)) return nativeBlockedRoomMatrix();
        if (avoid.indexOf(roomName) !== -1) return nativeBlockedRoomMatrix();
        if (opts.blockHostiles && isDangerousRoom(roomName, opts)) return nativeBlockedRoomMatrix();
        // ROADMAP 0075 - see findRoute()'s own allowRoom comment.
        if (opts.allowRoom && !opts.allowRoom(roomName)) return nativeBlockedRoomMatrix();
        // ROADMAP 0076 - see isKnownDeadEnd()'s own comment.
        if (isKnownDeadEnd(roomName)) return nativeBlockedRoomMatrix();
        // ROADMAP 0077 - see knownStructureMatrix()'s own comment.
        return travelMatrix(roomName, costs.roadCost, opts, matrix);
    };
}

function hopCostCallback(currentRoomName, targetRoomName, opts) {
    opts = opts || {};
    const costs = callbackCosts(opts);
    return (roomName, matrix) => {
        // ROADMAP 0193: never wall off the room the creep stands in (see avoidCostCallback)
        if (roomName === currentRoomName) return travelMatrix(roomName, costs.roadCost, opts, matrix);
        if (transitSafety.isBlockedRoom(roomName)) return nativeBlockedRoomMatrix();
        if (roomName !== targetRoomName) return nativeBlockedRoomMatrix();
        if (opts.blockHostiles && isDangerousRoom(roomName, opts) && roomName !== targetRoomName) {
            return nativeBlockedRoomMatrix();
        }
        if (opts.allowRoom && !opts.allowRoom(roomName)) return nativeBlockedRoomMatrix();
        if (isKnownDeadEnd(roomName)) return nativeBlockedRoomMatrix();
        return travelMatrix(roomName, costs.roadCost, opts, matrix);
    };
}

// ROADMAP 0064: one-time, cached-per-trip validation that a room sequence
// is actually WALKABLE (real terrain, Game.map.getRoomTerrain - available
// even without vision, unlike structures), not just adjacent on the map
// graph. Game.map.findRoute() can never see the kind of dead end ROADMAP
// 0063 backtracks away from - it only knows room-graph adjacency, never
// terrain - so this validates the whole trip upfront instead, for the one
// caller (the claimer) that can least afford to burn travel ticks
// discovering a dead end the hard way (CREEP_CLAIM_LIFE_TIME is a fixed
// 600 ticks total, ROADMAP 0033, not the usual 1500). Runs PathFinder.
// search ONCE per trip (opt-in via moveToRoom()'s opts.realRoute below) -
// a completely different cost profile than the reachability pre-check
// that was tried and reverted before (that ran once per room ENTERED, for
// a scout cycling through many candidate rooms in a row - several fresh
// uncached searches in quick succession was what drained the bucket, not
// the idea of pre-checking itself).
//
// roomCallback only ever excludes (opts.avoid, and - opts.blockHostiles - a
// dangerous room per isDangerousRoom() below: known-hostile creep OR
// foreign-owned outright); every other room is left at plain terrain cost,
// no structures - most of a long trip is unvisited territory anyway, the
// same blind spot Game.map.findRoute already had (an ally's own room is
// exempt from the ownership half and still just plain terrain here - their
// interior obstacles, if any, are the reactive backtrack's job, not this
// precheck's - ROADMAP 0061's live incident). Returns the resulting
// path collapsed to a deduped room-name sequence (the origin room itself
// excluded, same convention Game.map.findRoute's own hop list already
// uses), or null if PathFinder.search came back incomplete/empty - never
// the only source of truth, always safe to ignore and fall back to
// findRoute()/the reactive backtrack (ROADMAP 0063).
function computeRealRoute(fromPos, toRoomName, opts) {
    return cpuMeter.span("routing.realSearch", () => searchRealRoute(fromPos, toRoomName, opts));
}

function searchRealRoute(fromPos, toRoomName, opts) {
    opts = opts || {};
    if (toRoomName !== fromPos.roomName && transitSafety.isBlockedRoom(toRoomName)) return null;
    const avoid = opts.avoid || [];
    const costs = bodyTravelCosts(opts.body, opts.carriedAmount) || {
        roadCost: 1,
        plainCost: 1,
        swampCost: 5,
    };
    // Reach the room through any connected entrance, rather than demanding
    // one arbitrarily selected border tile that may sit in a sealed pocket.
    const targetPos = new RoomPosition(25, 25, toRoomName);
    const result = PathFinder.search(
        fromPos,
        { pos: targetPos, range: 24 },
        {
            plainCost: costs.plainCost,
            swampCost: costs.swampCost,
            maxRooms: config.get("routing.realRouteMaxRooms", 64),
            maxOps: Math.min(config.get("routing.realRouteMaxOps", 20000), opts.routeMaxOps || Infinity),
            roomCallback: (roomName) => {
                // ROADMAP 0193: the search starts in this room - never block it
                if (roomName === fromPos.roomName) return travelMatrix(roomName, costs.roadCost, opts) || undefined;
                if (roomName !== toRoomName && blockedPassiveTransit(roomName, opts)) return false;
                if (transitSafety.isBlockedRoom(roomName)) return false;
                if (avoid.indexOf(roomName) !== -1) return false;
                if (opts.blockHostiles && isDangerousRoom(roomName, opts)) return false;
                // ROADMAP 0075 - see findRoute()'s own allowRoom comment.
                if (opts.allowRoom && !opts.allowRoom(roomName)) return false;
                // ROADMAP 0076 - see isKnownDeadEnd()'s own comment.
                if (isKnownDeadEnd(roomName)) return false;
                // ROADMAP 0077 - see knownStructureMatrix()'s own comment:
                // undefined (the implicit fall-through) keeps the prior
                // terrain-only behavior for a room with no vision this tick.
                return travelMatrix(roomName, costs.roadCost, opts) || undefined;
            },
        }
    );
    if (!result || result.incomplete || !result.path.length) return null;

    const rooms = [];
    const entries = [];
    for (const pos of result.path) {
        if (pos.roomName === fromPos.roomName) continue;
        if (rooms[rooms.length - 1] !== pos.roomName) {
            rooms.push(pos.roomName);
            entries.push({ x: pos.x, y: pos.y, roomName: pos.roomName });
        }
    }
    if (!rooms.length) return null;

    // A terrain search can return a path whose room trace is not usable as a
    // hop plan after collapsing tiles. Never hand moveToRoom() a non-adjacent
    // first hop; fall back to the room-graph route instead.
    if (!isValidRoomTrace(fromPos.roomName, rooms)) return null;
    realRouteEntries.set(rooms, entries);
    return rooms;
}

function validatedEntry(creep, nextRoom) {
    const rooms = creep.memory._realRoute;
    const entries = rooms && realRouteEntries.get(rooms);
    if (!entries) return null;
    const current = rooms.indexOf(creep.room.name);
    const index = current + 1;
    // A deviation outside the validated sequence needs the normal fallback.
    if (current === -1 && creep.room.name !== creep.memory._realRouteFrom) return null;
    const entry = entries[index];
    return entry && entry.roomName === nextRoom
        ? new RoomPosition(entry.x, entry.y, entry.roomName)
        : null;
}

function isValidRoomTrace(fromRoomName, rooms) {
    let previousRoom = fromRoomName;
    for (const roomName of rooms || []) {
        let distance;
        try {
            distance = Game.map.getRoomLinearDistance
                ? Game.map.getRoomLinearDistance(previousRoom, roomName)
                : null;
        } catch (e) {
            distance = null;
        }
        if (distance !== null && distance !== 1) return false;
        previousRoom = roomName;
    }
    return true;
}

function hopEntryPosition(fromRoomName, toRoomName) {
    const matchRoom = (roomName) => {
        const match = /^([WE])(\d+)([NS])(\d+)$/.exec(roomName);
        if (!match) return null;
        return {
            x: (match[1] === "W" ? -1 : 1) * Number(match[2]),
            y: (match[3] === "N" ? -1 : 1) * Number(match[4]),
        };
    };
    const from = matchRoom(fromRoomName);
    const to = matchRoom(toRoomName);
    if (!from || !to) return new RoomPosition(25, 25, toRoomName);

    let edge = null;
    if (to.x > from.x) edge = { axis: "x", value: 0 };
    else if (to.x < from.x) edge = { axis: "x", value: 49 };
    else if (to.y > from.y) edge = { axis: "y", value: 0 };
    else if (to.y < from.y) edge = { axis: "y", value: 49 };
    if (!edge) return new RoomPosition(25, 25, toRoomName);

    const terrain = Game.map.getRoomTerrain && Game.map.getRoomTerrain(toRoomName);
    const fromTerrain = Game.map.getRoomTerrain && Game.map.getRoomTerrain(fromRoomName);
    const matrix = knownStructureMatrix(toRoomName);
    const fromMatrix = knownStructureMatrix(fromRoomName);
    const isWalkable = (roomTerrain, roomMatrix, x, y) =>
        (!roomTerrain || roomTerrain.get(x, y) !== TERRAIN_MASK_WALL) &&
        (!roomMatrix || roomMatrix.get(x, y) < 255);
    const candidates = [];
    for (let offset = 0; offset < 50; offset++) {
        for (const delta of [offset, -offset]) {
            const variable = 25 + delta;
            if (variable < 0 || variable > 49) continue;
            const x = edge.axis === "x" ? edge.value : variable;
            const y = edge.axis === "y" ? edge.value : variable;
            if (!isWalkable(terrain, matrix, x, y)) continue;
            const fromX = edge.axis === "x" ? (to.x > from.x ? 49 : 0) : variable;
            const fromY = edge.axis === "y" ? (to.y > from.y ? 49 : 0) : variable;
            if (!isWalkable(fromTerrain, fromMatrix, fromX, fromY)) continue;
            candidates.push(new RoomPosition(x, y, toRoomName));
        }
        if (candidates.length) return candidates[0];
    }
    return new RoomPosition(25, 25, toRoomName);
}

// Records each room this creep has actually STOOD IN while travelling
// toward the current destination, in visiting order (creep.memory.
// _routeStack) - ground truth for retreatFrom() below, never a guess about
// room-graph geometry. moveToRoom() resets this (and any in-progress
// retreat) whenever the destination itself changes, before this is ever
// called - a room-history from a past trip (e.g. squad.js sending the same
// creep to squad.target, then later to squad.from) would point
// retreatFrom() the wrong way otherwise.
function pushRouteHistory(creep) {
    const stack = creep.memory._routeStack || (creep.memory._routeStack = []);
    if (stack[stack.length - 1] !== creep.room.name) stack.push(creep.room.name);
}

// ROADMAP 0063 - the actual fix for "a creep gives up on a dead-end room
// and just sits at its border instead of backtracking" (ROADMAP
// 0057/0058/0060/0061/0062, five specs straight at the same live bug,
// none of which fixed it). Root cause, confirmed by reading how
// Game.map.findRoute() actually works: routeCallback(roomName) is called
// only for rooms the search CONSIDERS ENTERING - never for the room the
// search starts FROM. So every previous fix's core move, "push the room
// the creep is stuck in onto its own avoid list, then call findRoute()
// again FROM that same room", changed nothing: the very next findRoute()
// call still starts from that dead-end room, whose own entry in `avoid`
// is never once read by routeCallback. A room-graph edge (findRoute only
// knows room-adjacency, never terrain - ARCHITECTURE.md's routeCostCallback
// note) can look fine two hops away and only turn out unwalkable once a
// creep is actually standing in the room before it - and avoiding a room
// only ever works from a DIFFERENT room's search.
//
// So: retreat one hop back to the room this creep was last known to be
// in (creep.memory._routeStack, an honest record of its own path - never
// guessed from linear distance or a name-trail coin flip, the two ways
// ROADMAP 0061's fixes broke), NOW exclude the dead end (from there, it's
// a real candidate routeCallback actually evaluates), and let findRoute()
// pick a genuinely different room (ROADMAP: B>D>E instead of B>C>E, once
// C proves to be the dead end).
// Shared by retreatFrom() and retreatWithoutBlame() below: pop the current
// room off the visited-history stack (if it's on top) and point the creep
// back at whatever room is left on top after that - its own real path,
// never a guess. Returns the retreat target, or undefined if there was
// nothing earlier to retreat to (this room was the trip's own origin).
function popStackAndRetreat(creep) {
    const stack = creep.memory._routeStack || [];
    if (stack[stack.length - 1] === creep.room.name) stack.pop();
    creep.memory._routeStack = stack;
    const prev = stack[stack.length - 1];
    if (prev) creep.memory._routeRetreatTo = prev;
    return prev;
}

// ROADMAP 0078 - see retreatFrom()'s own comment below: does this creep's
// own visited history have anything BEHIND the room it's standing in right
// now? If not, this room is this leg's own origin - there's nowhere honest
// to retreat to, and treating it as a confirmed dead end would be exactly
// the mistake retreatWithoutBlame() already exists to avoid one level up.
function hasEarlierRoom(creep) {
    const stack = creep.memory._routeStack || [];
    const trimmed = stack[stack.length - 1] === creep.room.name ? stack.slice(0, -1) : stack;
    return trimmed.length > 0;
}

function retreatFrom(creep) {
    // ROADMAP 0078 - confirmed live: a pioneer's own OWNED home room
    // (spawns, roads to every exit by architect.js design) got blamed and
    // shared as a route dead end, blocking every other creep's routing
    // through/into it too. Root cause traced: when retreatWithoutBlame()
    // (below) falls through with no earlier room either, moveToRoom()
    // retries the ordinary findRoute()-based flow FROM that same room -
    // if THAT also fails for routing.noPathTicks ticks straight (a search
    // genuinely constrained by the accumulated avoid list, or some other
    // transient cause - never proof the room itself is unenterable), this
    // function fires again with creep.room.name now pointing at what is
    // really this leg's own origin.
    //
    // Only suspect a false blame under BOTH conditions at once: no earlier
    // room to retreat to (hasEarlierRoom) AND this creep has already
    // confirmed at least one OTHER dead end this same trip (_routeAvoid
    // already non-empty) - i.e. this is a SECOND-OR-LATER retreat cycle
    // landing back on ground with nothing behind it, exactly the
    // accumulating-constraint pattern retreatWithoutBlame() exists for.
    // A creep's very FIRST stall this trip (avoid still empty) with no
    // earlier room is a genuinely different, trustworthy signal - it
    // never moved, and native moveTo() still can't find a way out - so it
    // keeps the original ROADMAP 0063 blame (confirmed by the existing
    // "parked at its own trip origin" test in test/smoke.js).
    const avoidSoFar = creep.memory._routeAvoid || [];
    if (avoidSoFar.length > 0 && !hasEarlierRoom(creep)) {
        retreatWithoutBlame(creep);
        return;
    }

    delete creep.memory._move; // stale native path cache - force a fresh search
    creep.memory._routeNoPathTicks = 0; // fresh streak once we're back on known-good ground

    // ROADMAP 0064: a cached real-route (opts.realRoute) that still led
    // to this dead end was wrong about something (new construction, most
    // likely) - discard it rather than try to patch a validated sequence
    // mid-trip. findRoute()/the ordinary reactive backtrack above takes
    // over for the rest of the trip.
    delete creep.memory._realRoute;
    delete creep.memory._realRouteDest;
    delete creep.memory._realRouteFrom;

    // ROADMAP 0078: never let THIS creep permanently avoid a room it owns
    // either - the shared-cache guard in markDeadEnd() below covers every
    // OTHER creep, but this creep's own _routeAvoid is separate state; left
    // unguarded, it could later refuse to even try going home
    // (moveToRoom()'s own toRoomName-in-_routeAvoid early refusal).
    if (!remotes.isMine(creep.room.name)) {
        const avoid = creep.memory._routeAvoid || (creep.memory._routeAvoid = []);
        if (avoid.indexOf(creep.room.name) === -1) avoid.push(creep.room.name);
    }

    // ROADMAP 0076 - see isKnownDeadEnd()'s own comment: share it with every
    // other creep too - but ROADMAP 0193: only once the room's own terrain and
    // structures confirm it. A stalled or flip-flopping creep is not proof
    // (live 2026-10-23: W8N49, W6N49, W10N48 - all open rooms - were marked and
    // cut whole corridors). This creep still avoids the room on its own.
    // markDeadEnd() has its own independent "never mine" guard (ROADMAP
    // 0078) - kept there too, not just here, so it protects any future
    // caller of markDeadEnd(), not only this one.
    if (confirmsDeadEnd(creep)) markDeadEnd(creep.room.name);

    popStackAndRetreat(creep);
}

// ROADMAP 0064 live follow-up - confirmed live with a full trace: once
// _routeAvoid grows enough that computeRealRoute (200000 ops, 64 rooms -
// generous, not a per-tick search) can no longer find ANY complete route
// avoiding it, moveToRoom() used to silently fall back to plain
// findRoute() - the ORIGINAL room-graph-only, zero-terrain-validation
// mechanism computeRealRoute exists specifically to replace. findRoute()
// then handed back a long, entirely unvalidated room sequence (confirmed
// live: 36 hops, a wraparound detour), which failed to execute just like
// any ungrounded guess would - and the room the creep happened to be
// standing in (never actually blocked - confirmed after the fact by
// checking its terrain directly) got permanently blacklisted for a
// failure that was never really about that room at all. Each wrongful
// blacklist made the NEXT leg's avoid list bigger, forcing an even longer
// unvalidated detour, compounding until the creep's CREEP_CLAIM_LIFE_TIME
// ran out mid-cascade.
//
// So: when computeRealRoute itself can't find anything, that is not
// evidence the CURRENT room is a dead end (it was never actually
// attempted) - it means the accumulated avoid list has made the
// neighborhood too constrained FROM HERE. Retreat one more hop
// immediately (same one-room-at-a-time discipline as retreatFrom, driven
// by this creep's own real _routeStack) WITHOUT adding the current room
// to _routeAvoid, and without ever falling through to execute the
// unvalidated findRoute() route at all.
function retreatWithoutBlame(creep) {
    delete creep.memory._move;
    creep.memory._routeNoPathTicks = 0;
    delete creep.memory._realRoute;
    delete creep.memory._realRouteDest;
    delete creep.memory._realRouteFrom;

    popStackAndRetreat(creep);
}

// Route-aware Creep.moveTo() to a specific room - see findRoute() above.
// opts: range, reusePath (moveTo defaults below), blockHostiles (the
// reserver: never route through a room with known hostiles).
//
// Rooms that prove impassable are tracked per-CREEP (creep.memory.
// _routeAvoid, ROADMAP 0062), not as a global Memory.rooms flag with a TTL
// - permanently for the rest of this creep's trip. Avoiding one extra room
// a creep never needed anyway costs nothing; it never affects any other
// creep's routing.
//
// ROADMAP 0063 live follow-up: gating retreatFrom() on mere POSITION
// freeze (isStuck) was itself a false-positive trap. Confirmed live: a
// creep froze in W1N50, retreatFrom() backed it out to W2N50 - but W1N50's
// border to W0N50 turned out to be wide open (checked the room's terrain
// directly), so nothing there was actually a dead end. A creep can sit
// still for several ticks running for reasons that have nothing to do
// with the route being bad - a highway room is shared, foreign traffic
// (or a stalled ally) parked on the one tile ahead looks IDENTICAL to a
// sealed room from a position-freeze counter's point of view, but native
// moveTo() itself already knows the difference: it returns ERR_NO_PATH
// only when PathFinder genuinely finds nothing, and OK whenever a real
// path was found (traffic blocking the very next step doesn't change
// that return code - the path is still valid, just temporarily blocked).
// So the retreat trigger is now that authoritative signal directly -
// consecutive ERR_NO_PATH ticks (creep.memory._routeNoPathTicks) - never
// "hasn't moved". A room with real traffic never accumulates a streak (a
// single OK tick resets it); a genuine dead end returns ERR_NO_PATH every
// tick without exception, so it still gets caught just as fast.
//
// ROADMAP 0064 live follow-up: computeRealRoute() only ever ran ONCE, at
// the very start of a trip - confirmed live, that's not enough. A creep
// can legitimately walk a validated real route into a room that LOOKS
// fine on terrain alone (an ally's own room, exempt from isDangerousRoom
// on purpose - ROADMAP 0064's own live follow-up) but turns out blocked in
// practice by something terrain never sees (their interior rampart/wall,
// ROADMAP 0061's original incident). retreatFrom() correctly discards the
// stale _realRoute then - but every leg AFTER that dead end used to fall
// back to plain findRoute()-based routing for the REST of the trip, which
// is exactly the narrow-search-space mechanism ROADMAP 0064 exists to
// route around in the first place: confirmed live, it went on to falsely
// reject W1N50->W0N50 (a real, wide-open border) right after discarding
// the real route over the ally room. So: re-validate against real terrain
// again once a retreat actually completes (a natural "new leg" boundary,
// not a per-tick retry) - see moveToRoom() below.
//
// Returns true when a route was found and cached, false when opts.realRoute
// is on but computeRealRoute() found nothing (see retreatWithoutBlame()
// above for why that return value matters at the retreat-completion call
// site), and undefined when opts.realRoute is explicitly opted out
// (nothing to report either way).
//
// ROADMAP 0075: opts.realRoute flipped from opt-IN to opt-OUT
// (`opts.realRoute === false` skips this, anything else - including
// leaving it unset - runs it). Every real caller already passed
// `realRoute: true` explicitly by the time this changed (scout's
// sign/layout tasks, reserver, raider, pioneer, squad) - a role written
// tomorrow that forgets to pass the flag used to silently fall back to the
// original reactive-only backtrack this whole mechanism exists to avoid;
// now it gets the same upfront validation everyone else already relies on,
// with no way to forget it. The one caller that genuinely shouldn't pay
// this cost - scout's own free-roam exploration, no fixed destination, a
// fresh direct-neighbor hop every cycle, validating terrain for a room
// that's already adjacent buys nothing - opts out explicitly instead.
function tryComputeRealRoute(creep, toRoomName, opts) {
    if (opts.realRoute === false) return;
    const gate = planningGate(creep, toRoomName, opts);
    planningReasons.set(creep, gate.reason);
    if (gate.cached && gate.attempt.route) {
        // Reuse validation performed this tick, including its heap waypoints.
        creep.memory._realRoute = gate.attempt.route;
        creep.memory._realRouteDest = toRoomName;
        creep.memory._realRouteFrom = creep.room.name;
        planningReasons.set(creep, "cached_validation");
        return true;
    }
    if (gate.reason) return;
    planningTick = Game.time;
    const usedBefore = Game.cpu && typeof Game.cpu.getUsed === "function" ? Game.cpu.getUsed() : undefined;
    const avoid = creep.memory._routeAvoid || [];
    const real = computeRealRoute(
        creep.pos,
        toRoomName,
        Object.assign({}, opts, {
            avoid,
            routeMaxOps: gate.maxOps,
            body: creep.body,
            carriedAmount: creep.store && creep.store.getUsedCapacity
                ? creep.store.getUsedCapacity()
                : 0,
        })
    );
    const usedAfter = usedBefore !== undefined ? Game.cpu.getUsed() : undefined;
    planningAttempts.set(planningId(creep), { key: gate.key, allowRoom: opts.allowRoom, tick: Game.time,
        route: real,
        nextRetryTick: Game.time + (real ? 1 : config.get("routing.realRouteRetryTicks", 50)),
        maxOps: gate.maxOps, cpu: usedBefore !== undefined ? Math.max(0, usedAfter - usedBefore) : undefined });
    planningReasons.set(creep, real ? "validated" : "incomplete");
    if (real) {
        creep.memory._realRoute = real;
        creep.memory._realRouteDest = toRoomName;
        // computeRealRoute() excludes the room it started FROM (same
        // convention as Game.map.findRoute's own hop list) - the creep is
        // still standing right there this same tick, so remembering it is
        // what lets the route-selection below tell "haven't left yet, use
        // the whole cached sequence" apart from "genuinely fell off it
        // later" (both look like "not found in the array" otherwise).
        creep.memory._realRouteFrom = creep.room.name;
        return true;
    }
    return false;
}

// No PER-TICK reachability pre-check here on purpose (a PathFinder.search
// was tried and reverted - ROADMAP: it ran once per room entered, but a
// creep cycling through several dead-end candidate rooms in a row meant
// several fresh uncached searches in quick succession; that's cheap in
// isolation but was enough to drain the CPU bucket in practice). A pre-check
// PER LEG of a trip (start, and again after every retreat) is a different
// story - see opts.realRoute below (ROADMAP 0064, default-on since ROADMAP
// 0075 - opt OUT with `realRoute: false` instead) and tryComputeRealRoute()
// above, bounded by the number of dead ends actually found either way.
function moveRetreat(creep, moveOpts) {
    const target = creep.memory._routeRetreatTo;
    if (target !== creep.room.name && transitSafety.isBlockedRoom(target)) {
        delete creep.memory._routeRetreatTo;
        delete creep.memory._move;
        return ERR_NO_PATH;
    }
    return creep.moveTo(new RoomPosition(25, 25, target), Object.assign({}, moveOpts, {
        costCallback: avoidCostCallback([], { currentRoomName: creep.room.name, body: creep.body,
            allowSourceKeepers: moveOpts.allowSourceKeepers, blockHostiles: moveOpts.blockHostiles,
            trustPassiveOwners: moveOpts.trustPassiveOwners, drainedRooms: moveOpts.drainedRooms, targetRoomName: target }),
    }));
}

// One travel policy for roles; the existing state machine owns every crossing.
function travelToRoom(creep, toRoomName, opts) {
    if (creep.fatigue > 0) return ERR_TIRED;
    opts = Object.assign({}, opts);
    if (opts.incrementalRoute === undefined) {
        opts.incrementalRoute = opts.realRoute !== true && !opts.nativeRoute &&
            (opts.realRoute === false || config.get("routing.crossRoomMode", "incremental") === "incremental");
    }
    opts.reusePath = config.get("routing.crossRoomReusePathTicks", 1500);
    return module.exports.moveToRoom(creep, toRoomName, opts);
}

function moveToRoom(creep, toRoomName, opts) {
    opts = opts || {};
    // No movement or route-state churn is needed during recovery from fatigue.
    if ((opts.allowUnplannedHop === true || opts.incrementalRoute === true) && creep.fatigue > 0) return ERR_TIRED;
    if (opts.incrementalRoute === true) {
        opts = Object.assign({}, opts, { realRoute: false, allowUnplannedHop: true });
        // A previous full-trip trace must not choose hops in the new mode.
        delete creep.memory._realRoute;
        delete creep.memory._realRouteDest;
        delete creep.memory._realRouteFrom;
    }
    if (opts.incrementalRoute && Game.cpu && Number.isFinite(Game.cpu.tickLimit) &&
        typeof Game.cpu.getUsed === "function" && Game.cpu.tickLimit - Game.cpu.getUsed() <
            config.get("routing.realRouteCpuReserve", 5) + config.get("routing.realRouteMinCpu", 5)) return ERR_BUSY;
    planningReasons.delete(creep);
    // A new incident, its expiry, or new ownership intel makes native reusePath unsafe.
    const transitKey = transitSafety.restrictionKey();
    const nativeDest = creep.memory._move && creep.memory._move.dest;
    const cachedRooms = (creep.memory._realRoute || []).concat(
        nativeDest && (nativeDest.roomName || nativeDest.room));
    const cachedUnsafe = cachedRooms.some((roomName) => roomName && roomName !== creep.room.name &&
        (transitSafety.isBlockedRoom(roomName) || (opts.blockHostiles && isDangerousRoom(roomName, opts))));
    const policyChanged = creep.memory._routeTransitKey !== undefined &&
        creep.memory._routeTransitKey !== transitKey;
    if (opts.allowSourceKeepers) {
        const visible = Game.rooms[creep.room.name];
        if (visible) keeperTransit.observe(visible);
        keeperTransit.invalidateNextStep(creep);
    }
    const keeperKey = opts.allowSourceKeepers ? keeperTransit.policyKey() : "off";
    const keeperChanged = opts.allowSourceKeepers !== undefined && creep.memory._routeKeeperKey !== keeperKey;
    const passiveKey = passivePolicyKey(opts);
    const passiveId = planningId(creep);
    if (Game.time < passiveCleanupTick || Game.time - passiveCleanupTick >= 50) {
        for (const [id, entry] of passiveTravelPolicies) {
            if (Game.time < entry.tick || Game.time - entry.tick >= config.get("routing.realRouteCacheTicks", 1500)) passiveTravelPolicies.delete(id);
        }
        passiveCleanupTick = Game.time;
    }
    const previousPassive = passiveTravelPolicies.get(passiveId);
    const passiveChanged = (opts.trustPassiveOwners || previousPassive) &&
        (!previousPassive || previousPassive.key !== passiveKey);
    // Initial adoption must preserve a legitimate ongoing retreat when no ban affects it.
    if (creep.memory._routeTransitKey === undefined) delete creep.memory._move;
    if (policyChanged || cachedUnsafe || keeperChanged || passiveChanged) {
        if (passiveChanged) planningAttempts.delete(planningId(creep));
        if (cachedUnsafe) planningAttempts.delete(planningId(creep));
        for (const key of ["_move", "_realRoute", "_realRouteDest", "_realRouteFrom",
            "_routeStackDest", "_routeRetreatTo", "_routeProgressKey", "_routeProgressPos",
            "_routeNoProgressTicks", "_routeNoPathTicks", "_routeTrail"]) delete creep.memory[key];
    }
    creep.memory._routeTransitKey = transitKey;
    if (opts.allowSourceKeepers !== undefined) creep.memory._routeKeeperKey = keeperKey;
    if (opts.trustPassiveOwners) passiveTravelPolicies.set(passiveId, { tick: Game.time, key: passiveKey });
    else passiveTravelPolicies.delete(passiveId);
    if (toRoomName !== creep.room.name && transitSafety.isBlockedRoom(toRoomName)) return ERR_NO_PATH;
    const cachedRoute = creep.memory._realRouteDest === toRoomName && creep.memory._realRoute;
    const restoreEntries = cachedRoute && (opts.nativeRoute || creep.memory._routeStackDest === toRoomName) && !realRouteEntries.has(cachedRoute) &&
        !checkedRouteEntries.has(cachedRoute);
    const needsPlanning = restoreEntries || !creep.memory._realRoute ||
        creep.memory._realRouteDest !== toRoomName ||
        creep.memory._routeRetreatTo === creep.room.name;
    let planningDeferred = false;
    if (opts.realRoute !== false && needsPlanning) {
        const gate = planningGate(creep, toRoomName, opts);
        planningReasons.set(creep, gate.reason);
        // Planning budget delays full validation, not an authorized bounded hop.
        // Keep the hard tick reserve even when a planning gate fired first.
        planningDeferred = opts.allowUnplannedHop === true &&
            ["bucket", "tick_cpu", "tick_search_limit"].includes(gate.reason) && (!Game.cpu ||
            !Number.isFinite(Game.cpu.tickLimit) || Game.cpu.tickLimit - Game.cpu.getUsed() >=
                config.get("routing.realRouteCpuReserve", 5) + config.get("routing.realRouteMinCpu", 5));
        if (gate.reason && !gate.cached && !planningDeferred) {
            // Preserve initialization/retreat completion until CPU is available.
            return ERR_BUSY;
        }
    }
    if (restoreEntries && opts.realRoute !== false) {
        // Rebuild derived waypoints once after a heap reset. If validation
        // fails, retain the old room trace for the existing fallback.
        const restored = tryComputeRealRoute(creep, toRoomName, opts);
        if (restored !== undefined) checkedRouteEntries.add(cachedRoute);
    }
    if (opts.realRoute !== false && needsPlanning && !restoreEntries && !opts.nativeRoute &&
        creep.memory._routeStackDest === toRoomName && creep.memory._routeRetreatTo !== creep.room.name) {
        tryComputeRealRoute(creep, toRoomName, opts);
    }
    traceScoutMove(creep, "route-enter", null, undefined, {
        destination: toRoomName,
        nativeRoute: !!opts.nativeRoute,
    });
    const range = opts.range === undefined ? 20 : opts.range;
    const moveOpts = {
        range: 20,
        reusePath: opts.incrementalRoute ? config.get("routing.crossRoomReusePathTicks", 1500) :
            opts.reusePath === undefined ? 20 : opts.reusePath,
        allowSourceKeepers: opts.allowSourceKeepers,
        blockHostiles: opts.blockHostiles,
        trustPassiveOwners: opts.trustPassiveOwners,
        drainedRooms: opts.drainedRooms,
    };
    if (opts.incrementalRoute) {
        moveOpts.maxRooms = 2;
        moveOpts.maxOps = config.get("routing.hopMaxOps", 20000);
    }

    if (opts.nativeRoute) {
        if (isOnBorder(creep) && nudgeAwayFromBorder(creep)) {
            traceScoutMove(creep, "nudge", null, OK);
            return OK;
        }
        if (!creep.memory._realRoute || creep.memory._realRouteDest !== toRoomName) {
            tryComputeRealRoute(creep, toRoomName, opts);
        }
        const route = creep.memory._realRoute && creep.memory._realRouteDest === toRoomName
            ? (() => {
                const idx = creep.memory._realRoute.indexOf(creep.room.name);
                return (idx === -1
                    ? creep.memory._realRoute
                    : creep.memory._realRoute.slice(idx + 1)
                ).map((room) => ({ room }));
            })()
            : findRoute(creep.room.name, toRoomName, opts);
        if (!route && creep.room.name !== toRoomName) return ERR_NO_PATH;
        const nextRoom = route && route.length ? route[0].room : toRoomName;
        const cachedDest = creep.memory._move && creep.memory._move.dest;
        const cachedRoom = cachedDest && (cachedDest.roomName || cachedDest.room);
        if (cachedRoom && cachedRoom !== nextRoom) delete creep.memory._move;
        const carried = usedCapacity(creep);
        const bodyCosts = creepTravelCosts(creep, carried);
        const costs = bodyCosts || { roadCost: 1, plainCost: 1, swampCost: 5 };
        const hopOpts = Object.assign({}, opts, {
            body: creep.body,
            carriedAmount: carried,
            bodyCosts,
        });
        const entry = validatedEntry(creep, nextRoom);
        const targetPos = entry || hopEntryPosition(creep.room.name, nextRoom);
        traceScoutMove(creep, "native-before", targetPos);
        const status = cpuMeter.span("routing.movePlanned", () => creep.moveTo(targetPos, {
            range: entry ? 0 : range,
            reusePath: moveOpts.reusePath,
            maxOps: config.get("routing.hopMaxOps", 20000),
            maxRooms: 2,
            plainCost: costs.plainCost,
            swampCost: costs.swampCost,
            costCallback: hopCostCallback(creep.room.name, nextRoom, hopOpts),
        }));
        if (status === OK) requestCrossRoomClearance(creep);
        traceScoutMove(creep, "native-after", targetPos, status);
        return status;
    }

    // ROADMAP 0064 live follow-up: the engine's own defaults (maxOps 2000,
    // maxRooms 16) can be too small once routeCostCallback's "allowed" set
    // spans several rooms with real natural-wall clutter (maxOps) or the
    // validated route itself simply runs longer than 16 rooms (maxRooms,
    // a hard cap on rooms EXPLORED regardless of ops left) - confirmed
    // live, a route computeRealRoute (200000 ops, 64 rooms) had JUST
    // validated as genuinely walkable still came back ERR_NO_PATH from
    // this exact same native moveTo() call, immediately triggering
    // another (wrong) retreat. ROADMAP 0075: originally scoped to
    // opts.realRoute callers only (today, just the claimer's "claim"
    // mission) - now tracks the same opt-out default tryComputeRealRoute()
    // uses above, since every caller that reaches this branch already runs
    // computeRealRoute() itself; a bigger ceiling isn't free CPU-wise in
    // the abstract (constitution §1), but it's only ever paid on the same
    // tick a fresh path is actually needed, same as before.
    if (opts.realRoute !== false) {
        moveOpts.maxOps = config.get("routing.moveMaxOps", 20000);
        moveOpts.maxRooms = config.get("routing.moveMaxRooms", 64);
    }

    if (creep.memory._routeStackDest !== toRoomName) {
        // a new destination starts a fresh trip - any room-history/retreat
        // state left over from a previous one (e.g. squad.js sending this
        // same creep to squad.target, then later to squad.from) would
        // point retreatFrom() the wrong way otherwise.
        creep.memory._routeStackDest = toRoomName;
        creep.memory._routeStack = [];
        // ROADMAP 0192: the bounce trail belongs to one trip too - a creep whose role
        // flips between two destinations across a border (A->B->A->B) is not
        // bouncing off a dead end, and isBouncing() used to mark B for everyone
        creep.memory._routeTrail = [];
        creep.memory._routeNoPathTicks = 0;
        delete creep.memory._routeRetreatTo;
        delete creep.memory._realRoute;
        delete creep.memory._realRouteDest;
        delete creep.memory._realRouteFrom;

        // ROADMAP 0064, default-on since ROADMAP 0075: real-terrain
        // validation of this leg of the trip - see
        // tryComputeRealRoute()/computeRealRoute() above. Runs for every
        // caller unless it opts out with `realRoute: false` (scout's own
        // free-roam exploration - no fixed destination, a fresh
        // direct-neighbor hop every cycle, nothing worth pre-validating).
        tryComputeRealRoute(creep, toRoomName, opts);
    }

    let forceCachedStep = false;
    const progressKey = creep.room.name + ":" + toRoomName;
    const progressPos = creep.pos.x + ":" + creep.pos.y + ":" + creep.pos.roomName;
    if (creep.memory._routeProgressKey !== progressKey) {
        creep.memory._routeProgressKey = progressKey;
        creep.memory._routeProgressPos = progressPos;
        creep.memory._routeNoProgressTicks = 0;
    } else if (creep.memory._routeProgressPos === progressPos && creep.fatigue === 0) {
        creep.memory._routeNoProgressTicks = (creep.memory._routeNoProgressTicks || 0) + 1;
        if (creep.memory._routeNoProgressTicks >= config.get("routing.noProgressTicks", 4)) {
            delete creep.memory._move;
            creep.memory._routeNoProgressTicks = 0;
            forceCachedStep = true;
        }
    } else {
        creep.memory._routeProgressPos = progressPos;
        creep.memory._routeNoProgressTicks = 0;
    }

    // The destination ITSELF already proved unreachable from here - refuse
    // outright rather than walking up to its border and trying the
    // identical crossing every few ticks forever (routeCostCallback always
    // allows `toRoomName` - you have to be able to reach your actual
    // destination - so without this check nothing else here would ever
    // stop that retry loop once the trap IS the destination). ROADMAP 0076:
    // same refusal when a DIFFERENT creep already confirmed the destination
    // itself is a dead end - no reason for this one to rediscover it.
    if ((creep.memory._routeAvoid || []).indexOf(toRoomName) !== -1 || isKnownDeadEnd(toRoomName)) {
        return ERR_NO_PATH;
    }

    // Mid-retreat from a dead end found earlier this trip (retreatFrom()
    // below): keep walking back to that room, ignoring toRoomName for now,
    // until the creep is actually standing in it again.
    if (creep.memory._routeRetreatTo) {
        if (creep.room.name === creep.memory._routeRetreatTo) {
            delete creep.memory._routeRetreatTo;
            // ROADMAP 0064 live follow-up: a retreat completing is a new
            // leg of the trip starting from known-good ground, with the
            // dead end that caused it now correctly in _routeAvoid -
            // exactly the moment to re-validate the REST of the trip
            // against real terrain again, instead of leaving every leg
            // after the first dead end on the narrower findRoute()-only
            // path for good.
            const found = tryComputeRealRoute(creep, toRoomName, opts);
            if (found === false) {
                // computeRealRoute (200000 ops, 64 rooms) found NOTHING
                // avoiding _routeAvoid so far - confirmed live, falling
                // through to findRoute() here used to hand back a long,
                // entirely unvalidated room sequence that failed anyway
                // and got THIS room wrongly blacklisted for it (it was
                // never actually attempted). Retreat one more hop instead,
                // without blaming this room - see retreatWithoutBlame().
                retreatWithoutBlame(creep);
                if (creep.memory._routeRetreatTo) {
                    return moveRetreat(creep, moveOpts);
                }
                // no earlier room either - fail-soft, fall through to the
                // normal findRoute()-based flow below as an absolute last
                // resort (matches the trip-start case, which has the same
                // "nowhere to retreat to" fallback).
            }
        } else {
            return moveRetreat(creep, moveOpts);
        }
    }

    pushRouteHistory(creep);

    // isBouncing is a separate signal on purpose: a room whose interior is
    // a sealed pocket can still make native moveTo() return OK every tick
    // (a partial path into the pocket is still "a path"), so the
    // ERR_NO_PATH streak below would never catch it - only the room-name
    // trail can (ROADMAP 0062's live incident).
    if (isBouncing(creep)) {
        creep.memory._routeTrail = [];
        retreatFrom(creep);
        if (creep.memory._routeRetreatTo) {
            return moveRetreat(creep, moveOpts);
        }
    }

    const avoid = creep.memory._routeAvoid || [];

    // Confirmed live: the engine's own reusePath cache (creep.memory._move)
    // isn't invalidated just because a NEW costCallback closure is handed
    // to moveTo() this tick - it only recomputes when the destination
    // changes, the cache expires, or the next cached tile turns out
    // physically blocked. A path cached before some room joined `avoid`
    // can keep being walked, straight through that room, for the rest of
    // its reusePath window - retreatFrom() already deletes _move the
    // moment IT fires, but that's not the only way avoid can have grown
    // since the path now being followed was computed. Comparing avoid's
    // length catches that gap generally: any growth since the last time
    // this creep's path was (re)computed forces a fresh one, so the
    // costCallback below is never silently ignored.
    if (creep.memory._routeAvoidSeenLen !== avoid.length) {
        delete creep.memory._move;
        creep.memory._routeAvoidSeenLen = avoid.length;
    }

    // routeOpts keeps the callers' own carriedAmount (none for a plain role), so the callbacks'
    // costs are resolved for that load; the move options below use the creep's real load.
    const routeOpts = Object.assign({}, opts, { avoid, body: creep.body, currentRoomName: creep.room.name, targetRoomName: toRoomName,
        bodyCosts: creepTravelCosts(creep, opts.carriedAmount) });
    const costs = creepTravelCosts(creep, usedCapacity(creep)) || { roadCost: 1, plainCost: 1, swampCost: 5 };

    // ROADMAP 0064 same-day follow-up, second root cause: a validated real
    // route takes over from findRoute() entirely while it lasts - it's a
    // CONFIRMED walkable sequence, not a room-graph guess. Confirmed live
    // (a fresh trace right after the avoidCostCallback fix shipped): this
    // used to discard the ENTIRE cached _realRoute - falling all the way
    // back to findRoute()/routeCostCallback's narrow allowlist, the exact
    // mechanism this whole spec exists to route around - the instant the
    // creep's ACTUAL room wasn't found in the recorded sequence (idx===-1).
    // But avoidCostCallback is a deliberate BLOCKLIST, not an allowlist - it
    // never constrains the native search to the recorded sequence, only to
    // "not avoided/hostile". So the native PathFinder is completely free to
    // (and regularly does) choose a cheaper path through rooms outside that
    // exact list - confirmed live via _routeStack diverging from the
    // recorded _realRoute within the very first couple of hops (W2N51/
    // W0N50 walked, neither one in the cached sequence). That deviation is
    // NOT evidence the terrain validation was wrong - it's the blocklist
    // freedom working as designed - but the old code treated it as "stop
    // trusting this route", re-triggering the identical cascade of
    // wrongful one-room-at-a-time blaming the avoidCostCallback fix was
    // supposed to end. Fix: idx===-1 no longer invalidates _realRoute -
    // same treatment as "still standing at the search's own origin room"
    // (also always idx===-1, since computeRealRoute excludes the room it
    // started from) - just fall back to the whole cached sequence as a
    // best-effort logging aid; avoidCostCallback itself never reads `route`
    // at all, only the always-fresh `avoid` list below, so there's nothing
    // stale to worry about functionally, only for the diagnostic log line.
    if (
        creep.memory._realRoute &&
        creep.memory._realRouteDest === toRoomName &&
        !isValidRoomTrace(
            creep.memory._realRouteFrom || creep.room.name,
            creep.memory._realRoute
        )
    ) {
        delete creep.memory._realRoute;
        delete creep.memory._realRouteDest;
        delete creep.memory._realRouteFrom;
    }

    let route;
    let usingRealRoute = false;
    if (creep.memory._realRoute && creep.memory._realRouteDest === toRoomName) {
        usingRealRoute = true;
        const idx = creep.memory._realRoute.indexOf(creep.room.name);
        route = (idx === -1 ? creep.memory._realRoute : creep.memory._realRoute.slice(idx + 1)).map(
            (r) => ({ room: r })
        );
    } else if (opts.incrementalRoute) {
        route = incrementalRoute(creep, toRoomName, routeOpts);
    } else {
        route = findRoute(creep.room.name, toRoomName, routeOpts);
    }
    if ((planningDeferred || opts.incrementalRoute) && !usingRealRoute &&
        creep.room.name !== toRoomName && (!route || !route.length)) return ERR_NO_PATH;

    // A failed full-trip validation must not trigger another full-trip
    // native search on every path expiry. Advance the room-graph fallback
    // one crossing at a time; terrain validation keeps its existing retry.
    const fallbackHop = !usingRealRoute && (opts.realRoute !== false || opts.incrementalRoute) && route && route.length > 0;
    const nextHop = (usingRealRoute || fallbackHop) && route.length ? route[0].room : null;
    const singleHop = nextHop !== null && nextHop !== toRoomName;

    // ROADMAP 0064 live follow-up: a validated _realRoute gets the SAME
    // blocklist-only freedom computeRealRoute() itself used to validate it
    // (avoidCostCallback - see its own comment above for the full "raw
    // PathFinder.search from the console" diagnosis) - routeCostCallback's
    // narrower allowlist is reserved for the findRoute()-only fallback,
    // which was never checked against real terrain and still benefits from
    // being kept roughly on the room-graph path findRoute() chose.
    const entry = usingRealRoute && validatedEntry(creep, nextHop || toRoomName);
    const costCallback = fallbackHop || usingRealRoute && (singleHop || entry)
        ? hopCostCallback(creep.room.name, nextHop, routeOpts)
        : usingRealRoute
            ? avoidCostCallback(avoid, routeOpts)
        : routeCostCallback(route, creep.room.name, toRoomName, routeOpts);

    // ROADMAP 0064 same-day, the actual root cause (found via a live trace
    // across 3 separate legs - W0N47/W0N48/W0N50): native
    // moveTo()'s OWN internal multi-room search is measurably less capable
    // than computeRealRoute()'s raw PathFinder.search() under IDENTICAL
    // constraints (same avoid, same costs, same generous maxOps/maxRooms).
    // Confirmed live: computeRealRoute found a real, cheap (803-29770 ops)
    // route requiring an initial move AWAY from the goal before doubling
    // back (a detour, forced once enough rooms sit in _routeAvoid) every
    // time - and native moveTo(), given the exact same room-level answers,
    // still gave up early, sometimes without even exploring the room the
    // correct detour starts in (W0N49 - immediately adjacent, unblocked,
    // never queried at all).
    // Two independent multi-room searches that can silently disagree is
    // exactly the "2 filtros" the user suspected - not our costCallback
    // logic (proven correct every time), but running a SECOND, less
    // reliable search on top of the first at all. Fix: once
    // computeRealRoute has already decided the room sequence, never ask
    // native moveTo() to re-solve the WHOLE multi-room trip again - only
    // ever hand it the NEXT single hop as its target. Room geometry makes
    // this safe without a smaller range: two adjacent rooms' centers are
    // always >= 25 tiles apart in world coordinates, so satisfying
    // `range` (<=20 in every realRoute caller today) against a neighboring
    // room's center requires having actually crossed into it - capped at
    // 20 defensively regardless of what a future caller passes, so a
    // larger opts.range can never let the engine call the hop "reached"
    // while the creep is still in the room behind it.
    const moveTarget = singleHop ? nextHop : toRoomName;
    // Range 24 around the neighboring center requires entering its interior
    // but accepts any connected crossing, unlike an arbitrary border tile.
    const moveRange = fallbackHop ? 24 : 0;
    const targetPos = fallbackHop ? new RoomPosition(25, 25, moveTarget) :
        entry || hopEntryPosition(creep.room.name, moveTarget);
    traceScoutMove(creep, "route-before", targetPos, undefined, {
        forceCachedStep,
        progressKey,
        progressPos,
        noProgress: creep.memory._routeNoProgressTicks,
    });
    const status = cpuMeter.span(usingRealRoute ? "routing.movePlanned" : "routing.moveFallback", () => creep.moveTo(targetPos, {
        range: moveRange,
        reusePath: moveOpts.reusePath,
        maxOps: entry || fallbackHop ? config.get("routing.hopMaxOps", 20000) : moveOpts.maxOps,
        maxRooms: entry || fallbackHop ? 2 : moveOpts.maxRooms,
        plainCost: costs.plainCost,
        swampCost: costs.swampCost,
        costCallback,
    }));
    if (status === OK && !requestCrossRoomClearance(creep) && forceCachedStep) {
        followCachedStep(creep);
    }
    traceScoutMove(creep, "route-after", targetPos, status);

    if (status !== ERR_NO_PATH) {
        creep.memory._routeNoPathTicks = 0;
        return status;
    }

    creep.memory._routeNoPathTicks = (creep.memory._routeNoPathTicks || 0) + 1;
    if (creep.memory._routeNoPathTicks >= config.get("routing.noPathTicks", 2)) {
        retreatFrom(creep);
        if (creep.memory._routeRetreatTo) {
            return moveRetreat(creep, moveOpts);
        }
    }

    // The engine won't let a creep rest on an exit tile without a fresh
    // move queued that tick (confirmed live, ROADMAP 0060). moveTo() above
    // already provides that intent whenever it finds any path at all: this
    // is only a fallback for the (now rare) case where the updated avoid
    // list still leaves no path whatsoever and the creep is sitting right
    // on a border - nudge it off directly instead of leaving it to get
    // shoved back involuntarily.
    if (isOnBorder(creep)) nudgeAwayFromBorder(creep);

    return status;
}

// --- console: diagnose why a blockHostiles route can't reach a target -----
//   routeCheck("W1N49", "E1N45")
// Prints both the unrestricted route (ignoring hostiles) and the
// blockHostiles one, plus - when blockHostiles finds nothing - every hostile
// room on the unrestricted route, so it's visible whether that's a single
// avoidable room or a genuine dead end with no way around it.
global.routeCheck = function (fromRoomName, toRoomName) {
    const free = findRoute(fromRoomName, toRoomName, {});
    const safe = findRoute(fromRoomName, toRoomName, { blockHostiles: true });

    console.log(
        `[routeCheck] ${fromRoomName} -> ${toRoomName}: ` +
            (free
                ? `unrestricted route is ${free.length} hop(s): ${free.map((s) => s.room).join(" -> ")}`
                : "no unrestricted route at all (map disconnected?)")
    );
    console.log(
        `[routeCheck] blockHostiles route: ` +
            (safe
                ? `${safe.length} hop(s): ${safe.map((s) => s.room).join(" -> ")}`
                : "NONE - every path there crosses a room flagged hostile")
    );

    if (!safe && free) {
        const dangerousRooms = free.map((s) => s.room).filter(isDangerousRoom);
        console.log(
            dangerousRooms.length
                ? `[routeCheck] dangerous room(s) on the direct route: ${dangerousRooms.join(", ")} ` +
                      `(hostile creep seen - Memory.rooms[x].enemies, stale if not revisited since - ` +
                      `or foreign-owned outright - Memory.rooms[x].owner)`
                : "[routeCheck] no dangerous room on the direct route itself - " +
                      "the block must come from an alternate the engine tried and rejected"
        );
    }
};

module.exports = {
    planningStatus,
    isHighwayRoom,
    bodyTravelCosts,
    findRoute,
    routeCostCallback,
    avoidCostCallback,
    hopCostCallback,
    computeRealRoute,
    travelToRoom,
    moveToRoom,
    // exposed for smoke.js - otherwise only reachable indirectly through
    // moveToRoom() - and isStuck/isOnBorder/nudgeAwayFromBorder are also
    // reused directly by roles/scout.js's own free-roam exploration flap
    // guard
    isBouncing,
    isStuck,
    isOnBorder,
    nudgeAwayFromBorder,
    // ROADMAP 0076 - exposed for smoke.js; markDeadEnd is also reachable
    // indirectly through retreatFrom()/moveToRoom()
    isKnownDeadEnd,
    markDeadEnd,
};
