// Shared loot route (0221): one heap path/index per mission for round trips.
// Relay chains (0187) split the same path into one segment per live looter,
// handing cargo creep-to-creep until the last link delivers. The relay's
// segment protocol is unchanged; a missing link falls back to the round trip.
// Missing/failed routes delegate to the ordinary room router.

const config = require("../utils/config");
const roomCache = require("../utils/roomCache");
const routing = require("../utils/routing");
const cpuMeter = require("../utils/cpuMeter");
const towerDrain = require("./towerDrain");
const remotes = require("./remotes");
const transitSafety = require("../utils/transitSafety");

const plans = new Map(); // loot id -> plan
const memberLists = new Map(); // loot id -> { tick, members, names }
const routeWalkers = new Map(); // creep name -> position, stall and fallback window
let sweepTick = -1;

function members(loot, loadMembers) {
    const memo = memberLists.get(loot.id);
    if (memo && memo.tick === Game.time) return memo;
    const list = loadMembers();
    const entry = { tick: Game.time, members: list, names: list.map((creep) => creep.name).sort().join(",") };
    memberLists.set(loot.id, entry);
    return entry;
}

function enabled(loot) {
    return !!loot && loot.relay !== false && config.get("loot.relay", true) !== false;
}

function key(pos) {
    return pos.roomName + ":" + pos.x + ":" + pos.y;
}

function isEdge(pos) {
    return pos.x === 0 || pos.x === 49 || pos.y === 0 || pos.y === 49;
}

// The fixed end of the chain: the mother's storage, else one of its containers.
function destination(loot) {
    const mother = Game.rooms[loot.from];
    if (!mother || !mother.controller || !mother.controller.my) return null;
    if (mother.storage) return mother.storage;
    return roomCache.structures(mother).find((s) => s.structureType === STRUCTURE_CONTAINER) || null;
}

// Searched from the mother's store toward the loot room and reversed: any
// interior tile of the loot room ends the search, so walls/ramparts around
// the room's center can no longer turn it into a full-maxOps failure.
// What the last route resolution of each mission found (heap; published by autoLoot stats).
const routeNotes = new Map(); // loot id -> { tick, state, ... }

// 0224: a search only sees structures in rooms visible at that moment, so a path can
// cross walls of a room seen later (live: W5N48, constructed walls on y=47 kept six
// looters stuck for ~1000 ticks). The first look at each plan room checks its tiles,
// and the obstacles seen stay in the heap for later searches made without vision.
const knownObstacles = new Map(); // room name -> { tick, tiles: Set of "x:y" blocking tiles }
const OBSTACLES = typeof OBSTACLE_OBJECT_TYPES !== "undefined" ? OBSTACLE_OBJECT_TYPES
    : ["spawn", "creep", "powerCreep", "source", "mineral", "controller", "constructedWall", "extension", "link",
        "storage", "tower", "observer", "powerSpawn", "powerBank", "lab", "terminal", "nuker", "factory", "invaderCore"];

function obstacleTiles(room) {
    const tiles = new Set();
    for (const s of roomCache.structures(room)) {
        const passable = s.structureType === STRUCTURE_RAMPART ? (s.my || s.isPublic)
            : s.structureType === STRUCTURE_ROAD || s.structureType === STRUCTURE_CONTAINER ||
                OBSTACLES.indexOf(s.structureType) === -1;
        if (!passable) tiles.add(s.pos.x + ":" + s.pos.y);
    }
    return tiles;
}

// True when a newly visible plan room has a blocking structure on the path.
function blockedByStructure(plan) {
    for (const [roomName, indices] of plan.byRoom) {
        if (plan.checked.has(roomName)) continue;
        const room = Game.rooms[roomName];
        if (!room) continue;
        plan.checked.add(roomName);
        const tiles = obstacleTiles(room);
        knownObstacles.set(roomName, { tick: Game.time, tiles });
        if (indices.some((i) => tiles.has(plan.path[i].x + ":" + plan.path[i].y))) return roomName;
    }
    return null;
}

function withKnownObstacles(roomName, base) {
    if (base === false || Game.rooms[roomName]) return base;
    const seen = knownObstacles.get(roomName);
    const tiles = seen && seen.tiles;
    if (!tiles || !tiles.size) return base;
    const matrix = base ? base.clone() : new PathFinder.CostMatrix();
    for (const tile of tiles) {
        const [x, y] = tile.split(":");
        matrix.set(+x, +y, 255);
    }
    return matrix;
}

function noteRoute(loot, state, detail) {
    routeNotes.set(loot.id, Object.assign({ tick: Game.time, state, room: loot.room }, detail));
}

function routeSearched(loot, result) {
    if (result) {
        noteRoute(loot, result.incomplete ? "incomplete" : "found",
            { ops: result.ops, cost: result.cost, steps: result.path ? result.path.length : 0 });
    }
    return result;
}

function routeDiagnostics() {
    for (const id of routeNotes.keys()) if (!(Memory.lootTargets || {})[id]) routeNotes.delete(id);
    return Object.fromEntries(routeNotes);
}

function searchPath(loot, dest) {
    return cpuMeter.span("loot.relayPath", () => {
        // Live, unrestricted searches spent all their ops around the route and returned
        // incomplete paths. The room graph already knows which rooms the path can use.
        const hops = routing.findRoute(dest.pos.roomName, loot.room,
            Object.assign({ allowUnplannedHop: true, incrementalRoute: true }, towerDrain.travelOptions(loot)));
        // No graph route: an unrestricted search would only burn ops on the same answer.
        if (!Array.isArray(hops)) {
            noteRoute(loot, "no-graph-route");
            return null;
        }
        const corridor = new Set([dest.pos.roomName, loot.room].concat(hops.map((step) => step.room)));
        const roomCost = routing.avoidCostCallback([], Object.assign({ currentRoomName: dest.pos.roomName,
            targetRoomName: loot.room }, towerDrain.travelOptions(loot)));
        const result = routeSearched(loot, PathFinder.search(dest.pos, { pos: new RoomPosition(25, 25, loot.room), range: 23 }, {
            plainCost: 2,
            swampCost: 10,
            maxRooms: config.get("loot.relayMaxRooms", 16),
            maxOps: config.get("loot.relayMaxOps", 10000),
            roomCallback: (roomName, matrix) => (corridor.has(roomName)
                ? withKnownObstacles(roomName, roomCost(roomName, matrix)) : false),
        }));
        if (!result || result.incomplete || !result.path || !result.path.length) return null;
        const path = result.path.slice().reverse();
        return path[0].roomName === loot.room ? path : null;
    });
}

// A failed or skipped search must not repeat every tick for every looter.
const retryAt = new Map(); // loot id -> first tick another search may run
let searchTick = -1;

function canSearch(loot, sharedRoute) {
    const retry = retryAt.get(loot.id);
    if (retry !== undefined && Game.time >= retry - config.get("loot.relayRetryTicks", 500) &&
        Game.time < retry) return false;
    if (searchTick === Game.time) return false; // one path search per tick in total
    const cpu = Game.cpu;
    if (sharedRoute) {
        const limit = cpu && (cpu.tickLimit || cpu.limit);
        return !cpu || !Number.isFinite(limit) || typeof cpu.getUsed !== "function" ||
            limit - cpu.getUsed() >= config.get("loot.routeMinTickCpu", 5);
    }
    return !cpu || !Number.isFinite(cpu.bucket) || cpu.bucket >= config.get("loot.relayMinBucket", 3000);
}

// Handoff indices: the giver waits on b-1 and the receiver on b, so neither
// may be an exit tile (standing there pushes the creep into the next room).
function boundaries(path, n) {
    const last = path.length - 1;
    if (n < 1 || last < 2 * n) return null;
    const bounds = [0];
    const usable = (b) => b >= 1 && b < last && !isEdge(path[b]) && !isEdge(path[b - 1]);
    for (let k = 1; k < n; k++) {
        const ideal = Math.round((k * path.length) / n);
        let found = -1;
        for (let d = 0; d <= last && found === -1; d++) {
            for (const b of [ideal + d, ideal - d]) {
                if (b > bounds[k - 1] + 1 && usable(b)) { found = b; break; }
            }
        }
        if (found === -1) return null;
        bounds.push(found);
    }
    if (bounds[n - 1] >= last) return null;
    bounds.push(last);
    return bounds;
}

// Path index of a creep: on the path exactly, else the closest tile of the
// path in its room, -1 in the loot room itself, the path end anywhere else.
// 0224: an exit tile costs one more (stepping on it flips the creep into the
// next room, live: a loaded looter bounced W5N48/W5N47), and `ahead` (+1 toward
// the store, -1 toward the mission) breaks ties in the direction of travel.
function nearestIndex(plan, pos, ahead) {
    const exact = plan.index.get(key(pos));
    if (exact !== undefined) return exact;
    const inRoom = plan.byRoom.get(pos.roomName);
    if (!inRoom) return undefined;
    let best, bestRange = Infinity;
    for (const i of inRoom) {
        const p = plan.path[i];
        const range = Math.max(Math.abs(p.x - pos.x), Math.abs(p.y - pos.y)) + (isEdge(p) ? 1 : 0);
        if (range < bestRange || (range === bestRange && ahead && (ahead > 0 ? i > best : i < best))) {
            best = i; bestRange = range;
        }
    }
    return best;
}

function progress(plan, loot, creep) {
    if (creep.room.name === loot.room && !plan.index.has(key(creep.pos))) return -1;
    const near = nearestIndex(plan, creep.pos);
    return near === undefined ? plan.path.length : near;
}

function newPlan(loot, dest) {
    const path = searchPath(loot, dest);
    if (!path) return null;
    const index = new Map();
    const byRoom = new Map();
    path.forEach((pos, i) => {
        index.set(key(pos), i);
        (byRoom.get(pos.roomName) || byRoom.set(pos.roomName, []).get(pos.roomName)).push(i);
    });
    return { destId: dest.id, tick: Game.time, used: Game.time, path, index, byRoom,
        policyKey: towerDrain.transitKey(loot.drain && loot.drain.drainedRooms) + transitSafety.restrictionKey(), loot,
        members: null, bounds: null, assign: new Map(), checked: new Set() };
}

function sweep() {
    if (sweepTick === Game.time) return;
    sweepTick = Game.time;
    const missions = Memory.lootTargets || {};
    for (const [id, plan] of plans) {
        if (!missions[id] || Game.time < plan.used) plans.delete(id);
    }
    for (const [id, entry] of memberLists) {
        if (!missions[id] || Game.time < entry.tick || Game.time - entry.tick > 1) memberLists.delete(id);
    }
    for (const id of retryAt.keys()) {
        if (!missions[id]) retryAt.delete(id);
    }
    for (const id of routeNotes.keys()) {
        if (!missions[id]) routeNotes.delete(id);
    }
    // A wall seen long ago may have decayed or been removed while the room was out of sight.
    const obstacleTtl = config.get("loot.obstacleTtlTicks", 20000);
    for (const [roomName, seen] of knownObstacles) {
        if (Game.time < seen.tick || Game.time - seen.tick > obstacleTtl) knownObstacles.delete(roomName);
    }
    for (const [name, state] of routeWalkers) {
        if (!Game.creeps[name] || !missions[state.lootId] || Game.time < state.tick ||
            Game.time - state.tick > config.get("loot.routeFallbackTicks", 10)) routeWalkers.delete(name);
    }
}

// Both round trips and relay links share the same mission path in the heap.
// A looter asks up to three times per tick (travel, headroom, delivery) and every
// answer is the same within the tick, so the policy keys are built only once.
const routeMemo = new Map(); // loot id + mode -> { plan, mission }, this tick only
let routeMemoTick = -1;

function routeFor(loot, sharedRoute = true) {
    if (!loot) return null;
    if (routeMemoTick !== Game.time) { routeMemoTick = Game.time; routeMemo.clear(); }
    const memoKey = loot.id + (sharedRoute ? ":shared" : ":relay");
    const mission = (Memory.lootTargets || {})[loot.id];
    const hit = routeMemo.get(memoKey);
    // The room-by-room safety scan is what the memo saves; a new policy still re-checks it.
    const policyKey = towerDrain.transitKey(loot.drain && loot.drain.drainedRooms) + transitSafety.restrictionKey();
    if (hit && mission && hit.mission === mission && hit.policyKey === policyKey) return hit.plan;
    const plan = resolveRoute(loot, sharedRoute);
    // A missing plan stays unmemoized: a deferred search may still run later this tick.
    if (plan) routeMemo.set(memoKey, { plan, mission, policyKey });
    else routeMemo.delete(memoKey);
    return plan;
}

function resolveRoute(loot, sharedRoute) {
    sweep();
    if (!(Memory.lootTargets || {})[loot.id]) {
        plans.delete(loot.id);
        retryAt.delete(loot.id);
        return null;
    }
    const dest = destination(loot);
    if (!dest) return null;
    let plan = plans.get(loot.id);
    const policyKey = towerDrain.transitKey(loot.drain && loot.drain.drainedRooms) + transitSafety.restrictionKey();
    if (plan && (plan.loot.room !== loot.room || plan.loot.from !== loot.from ||
        plan.policyKey !== policyKey || [...plan.byRoom.keys()].some((name) =>
        name !== loot.room && name !== loot.from && (transitSafety.isBlockedRoom(name) ||
            remotes.hasHostiles(name) || remotes.isForeignOwned(name) &&
                !towerDrain.trustedRoom(name, loot.drain && loot.drain.drainedRooms))))) {
        // Never keep an unsafe old path while waiting for the search budget.
        noteRoute(loot, "revoked");
        plans.delete(loot.id);
        retryAt.delete(loot.id);
        plan = null;
    }
    const blockedRoom = plan && blockedByStructure(plan);
    if (blockedRoom) {
        // The room is visible now, so the next search sees the walls (and the heap keeps them).
        noteRoute(loot, "blocked", { blockedRoom });
        plans.delete(loot.id);
        retryAt.delete(loot.id);
        plan = null;
    }
    const repath = config.get("loot.relayRepathTicks", 1500);
    const stale = !plan || plan.destId !== dest.id || Game.time < plan.tick || Game.time - plan.tick >= repath;
    if (stale) {
        // an expired plan for the same store keeps serving until a search may run
        const usable = plan && plan.destId === dest.id;
        if (!canSearch(loot, sharedRoute)) {
            if (!usable) return null;
        } else {
            searchTick = Game.time;
            let fresh;
            try { fresh = newPlan(loot, dest); } catch (err) {
                fresh = null;
                noteRoute(loot, "error", { message: String(err && err.message || err).slice(0, 120) });
            }
            if (fresh) {
                retryAt.delete(loot.id);
                plan = fresh;
                plans.set(loot.id, plan);
            } else {
                retryAt.set(loot.id, Game.time + config.get("loot.relayRetryTicks", 500));
                if (!usable) {
                    plans.delete(loot.id);
                    return null;
                }
                plan.tick = Game.time; // keep the old path, retry after relayRepathTicks
            }
        }
    }
    plan.used = Game.time;
    return plan;
}

// The relay keeps its existing enable/bucket rules and segment protocol.
function planFor(loot, members, memberNames) {
    if (!enabled(loot) || members.length < 2) return null;
    const plan = routeFor(loot, false);
    if (!plan) return null;
    const names = memberNames === undefined ? members.map((c) => c.name).sort().join(",") : memberNames;
    if (plan.members !== names) {
        const bounds = boundaries(plan.path, members.length);
        if (!bounds) return null;
        const order = members.map((c) => ({ name: c.name, at: progress(plan, loot, c) }))
            .sort((a, b) => a.at - b.at || (a.name < b.name ? -1 : 1));
        plan.bounds = bounds;
        plan.assign = new Map(order.map((entry, seg) => [entry.name, seg]));
        plan.members = names;
    }
    return plan;
}

// This creep's link in the chain, or null for the 0184 round trip.
function link(loot, creep, members, memberNames) {
    const plan = planFor(loot, members, memberNames);
    if (!plan) return null;
    const seg = plan.assign.get(creep.name);
    if (seg === undefined) return null;
    const n = plan.bounds.length - 1;
    const nextName = [...plan.assign].find(([, s]) => s === seg + 1);
    return { plan, seg, n, start: plan.bounds[seg], end: plan.bounds[seg + 1],
        next: nextName ? nextName[0] : null, dest: plan.destId };
}

function indexOf(plan, pos) {
    return plan.index.get(key(pos));
}

function stepsLeft(plan, creep, towardMission) {
    const here = indexOf(plan, creep.pos);
    return here === undefined ? undefined : towardMission ? here : plan.path.length - 1 - here;
}

// Null delegates to the ordinary router. Only attempted walking counts as stuck.
function step(creep, plan, towardMission) {
    const target = towardMission ? 0 : plan.path.length - 1;
    const here = indexOf(plan, creep.pos);
    if (here === target) { routeWalkers.delete(creep.name); return OK; }
    let state = routeWalkers.get(creep.name);
    const pos = key(creep.pos);
    if (!state || state.plan !== plan || state.toward !== towardMission || Game.time < state.tick) {
        state = { plan, toward: towardMission, lootId: plan.loot.id, pos, best: here, tick: Game.time, stuck: 0, until: 0 };
        routeWalkers.set(creep.name, state);
    }
    if (Game.time < state.until) { state.tick = Game.time; return null; }
    if (state.until) { state.until = 0; state.stuck = 0; state.pos = pos; state.best = here; state.tick = Game.time; }
    if (state.tick !== Game.time) {
        // Progress is a new best index, not a changed tile: a creep pushed back and forth
        // across a room border changes position every tick without advancing.
        const progressed = here !== undefined && state.best !== undefined
            ? (towardMission ? here < state.best : here > state.best) : state.pos !== pos;
        if (progressed) state.stuck = 0;
        else if (!creep.fatigue) state.stuck++;
        if (here !== undefined && (progressed || state.best === undefined)) state.best = here;
        state.pos = pos;
        state.tick = Game.time;
    }
    if (state.stuck >= config.get("loot.routeStuckTicks", 3)) {
        state.until = Game.time + config.get("loot.routeFallbackTicks", 10);
        return null;
    }
    let result;
    try {
        if (here !== undefined) {
            const next = plan.path[here + (towardMission ? -1 : 1)];
            result = creep.move(creep.pos.getDirectionTo(next));
        } else {
            const near = nearestIndex(plan, creep.pos, towardMission ? -1 : 1);
            if (near === undefined) return null;
            result = creep.moveTo(plan.path[near], { range: 0, reusePath: 10 });
        }
    } catch (err) { return null; }
    return result === OK || result === ERR_TIRED ? result : null;
}

// Walk the stored path to `target` (forward or backward); off the path, rejoin
// it at its closest tile in this room or route toward the target's room.
function walk(creep, plan, target) {
    const here = indexOf(plan, creep.pos);
    if (here === target) return OK;
    if (here !== undefined) {
        const steps = here < target ? plan.path.slice(here, target + 1)
            : plan.path.slice(target, here + 1).reverse();
        return creep.moveByPath(steps);
    }
    // Off the path the creep's own index is unknown; only the path ends give a direction.
    const ahead = target === 0 ? -1 : target === plan.path.length - 1 ? 1 : undefined;
    const near = nearestIndex(plan, creep.pos, ahead);
    if (near !== undefined) return creep.moveTo(plan.path[near], { range: 0, reusePath: 10 });
    return routing.travelToRoom(creep, plan.path[target].roomName, Object.assign({ range: 20, reusePath: 20,
        blockHostiles: false }, towerDrain.travelOptions(plan.loot)));
}

function describe(loot) {
    const plan = plans.get(loot.id);
    if (!enabled(loot) || !plan || !plan.bounds) return null;
    const links = {};
    for (const [name, seg] of plan.assign) links[name] = seg;
    return {
        segments: plan.bounds.length - 1,
        length: plan.path.length,
        handoffs: plan.bounds.slice(1, -1).map((b) => plan.path[b].roomName + ":" + plan.path[b].x + "," + plan.path[b].y),
        links,
    };
}

module.exports = { routeDiagnostics, enabled, boundaries, members, link, walk, indexOf, describe, isEdge, routeFor, step, stepsLeft };
