// Carries loot to the nearest owned room's storage or containers,
// round trip after round trip, until the mission room is
// empty (ROADMAP 0177). rooms/looting.js decides what is lootable and when
// damage cancels the mission (ROADMAP 0182);
// this only executes. CARRY/MOVE 1:1 - full speed loaded or not.

const { scaledBody } = require("../utils/population");
const routing = require("../utils/routing");
const names = require("../utils/names");
const config = require("../utils/config");
const salvage = require("../utils/salvage");
const roomCache = require("../utils/roomCache");
const looting = require("../rooms/looting");
const towerDrain = require("../rooms/towerDrain");
const lootRelay = require("../rooms/lootRelay");
const handoff = require("../utils/handoff");
const transitSafety = require("../utils/transitSafety");

// Heap: tick a relay giver started waiting at its handoff point.
const relayWaits = new Map();

// Heap: each delivery pick ranks owned rooms by their policy route,
// so reuse it across room changes within its TTL and transit policy.
// A cached target is re-resolved and re-checked for capacity on every use.
const deliveries = new Map();

function deliveryDestination(creep, resource) {
    const ttl = config.get("loot.deliveryCacheTicks", 20);
    const loot = towerDrain.travelMissionFor(creep);
    const planDest = routeDestination(creep, loot, resource);
    if (planDest) return planDest;
    const policyKey = towerDrain.transitKey(loot && loot.drain && loot.drain.drainedRooms) + transitSafety.restrictionKey();
    const memo = deliveries.get(creep.name);
    if (memo && memo.resource === resource && memo.policyKey === policyKey &&
        Game.time >= memo.tick && Game.time - memo.tick < ttl) {
        if (!memo.id) return null;
        const dest = Game.getObjectById(memo.id);
        const required = Math.max(1, creep.store.getUsedCapacity());
        if (dest && dest.store && dest.store.getFreeCapacity(resource) >= required) return dest;
    }
    if (deliveries.size > 50) {
        for (const [name, entry] of deliveries) {
            if (!Game.creeps[name] || Game.time - entry.tick >= ttl) deliveries.delete(name);
        }
    }
    const dest = looting.deliveryDestination(creep, resource);
    deliveries.set(creep.name, { room: creep.room.name, resource, policyKey, tick: Game.time, id: dest ? dest.id : null });
    return dest;
}

function routeDestination(creep, loot, resource) {
    const plan = lootRelay.routeFor(loot);
    const dest = plan && Game.getObjectById(plan.destId);
    return dest && dest.store && dest.store.getFreeCapacity(resource) >= Math.max(1, creep.store.getUsedCapacity())
        ? dest : null;
}

function travel(creep, roomName) {
    const loot = towerDrain.travelMissionFor(creep);
    const plan = lootRelay.routeFor(loot);
    const end = plan && plan.path[plan.path.length - 1];
    if (plan && (roomName === loot.room || roomName === end.roomName) &&
        lootRelay.step(creep, plan, roomName === loot.room) !== null) return;
    routing.travelToRoom(creep, roomName, Object.assign({ range: 20, reusePath: 20, blockHostiles: false },
        towerDrain.travelOptions(towerDrain.travelMissionFor(creep))));
}

function cargoResource(creep) {
    return Object.keys(creep.store).find((r) => creep.store[r] > 0);
}

// ROADMAP 0192: an empty looter goes out only with life for the round trip to the
// mission room and a delivery room; otherwise it retires. Estimate from the target
// rather than the room it is currently in to avoid flipping back and forth -
// live 2026-10-23, a dying looter crossing W7N49/W8N49 every few ticks (mustHeadHome
// measures from the room it stands in) made the router mark W8N49 a dead end.
function tripTooLongNow(creep) {
    const ttl = creep.ticksToLive;
    if (!ttl || creep.store.getUsedCapacity() > 0) return false;
    const target = creep.memory.targetRoom;
    const home = creep.memory.home;
    if (!target || !home) return false;
    const loot = towerDrain.travelMissionFor(creep);
    const hops = looting.tripHops(creep.room.name, target, loot) + looting.returnHops(target, home, loot);
    return ttl < hops * config.get("loot.ticksPerHop", 50) + config.get("loot.returnMargin", 50);
}

// Ticks to reach a delivery room at ~1 tick/tile, plus margin.
function mustHeadHomeNow(creep) {
    const ttl = creep.ticksToLive;
    if (!ttl) return false;
    const dest = deliveryDestination(creep, cargoResource(creep) || RESOURCE_ENERGY);
    const hops = looting.tripHops(creep.room.name, dest ? dest.pos.roomName : creep.memory.home, towerDrain.travelMissionFor(creep));
    return ttl < hops * config.get("loot.ticksPerHop", 50) + config.get("loot.returnMargin", 50);
}

// Reuse the route-life decisions for five ticks, including across room changes.
const headroomChecks = new Map(); // creep name -> { tick, room, mustHeadHome, tripTooLong }

function headroom(creep) {
    const every = Math.max(1, Math.floor(config.get("loot.headroomRecheckTicks", 5)));
    const memo = headroomChecks.get(creep.name);
    const elapsed = memo && Game.time >= memo.tick ? Game.time - memo.tick : Infinity;
    const ttl = creep.ticksToLive;
    const cargo = cargoResource(creep);
    const loot = towerDrain.travelMissionFor(creep);
    const plan = lootRelay.routeFor(loot);
    const remaining = plan && lootRelay.stepsLeft(plan, creep, false);
    if (remaining !== undefined && remaining !== null && routeDestination(creep, loot, cargo || RESOURCE_ENERGY)) {
        const margin = config.get("loot.returnMargin", 50);
        return {
            mustHeadHome: !!ttl && ttl < remaining + margin,
            tripTooLong: !cargo && !!ttl && ttl < lootRelay.stepsLeft(plan, creep, true) + plan.path.length - 1 + margin,
        };
    }
    const policyKey = towerDrain.transitKey(loot && loot.drain && loot.drain.drainedRooms) + transitSafety.restrictionKey();
    const ttlUnchangedApartFromAge = !Number.isFinite(ttl) || !Number.isFinite(memo && memo.ttl) ||
        ttl === memo.ttl - elapsed;
    if (memo && memo.cargo === cargo && memo.policyKey === policyKey && elapsed < every && ttlUnchangedApartFromAge) {
        return {
            mustHeadHome: memo.mustHeadHome,
            tripTooLong: creep.store.getUsedCapacity() > 0 ? false : memo.tripTooLong,
        };
    }
    const result = {
        mustHeadHome: mustHeadHomeNow(creep),
        tripTooLong: tripTooLongNow(creep),
    };
    headroomChecks.set(creep.name, { tick: Game.time, ttl, cargo, policyKey, room: creep.room.name, ...result });
    if (headroomChecks.size > 100) {
        for (const [name, entry] of headroomChecks) {
            if (!Game.creeps[name] || Game.time - entry.tick > 50) headroomChecks.delete(name);
        }
    }
    return result;
}

// Deliver each resource to the nearest room with capacity. False once empty.
function unload(creep) {
    const resource = cargoResource(creep);
    if (!resource) return false;
    const dest = deliveryDestination(creep, resource);
    if (!dest) return true; // nowhere with room right now - hold the cargo
    if (creep.room.name !== dest.pos.roomName) {
        travel(creep, dest.pos.roomName);
        return true;
    }
    if (creep.transfer(dest, resource) === ERR_NOT_IN_RANGE &&
        handoff.offer(creep, dest) < creep.store.getUsedCapacity()) { // ROADMAP 0194
        creep.moveTo(dest, { range: 1, reusePath: 10 });
    }
    return true;
}

function retire(creep) {
    // ARK-346: any room of ours with a spawn will do, the trip home is only CPU
    const mine = creep.room.controller && creep.room.controller.my;
    const spawn = mine ? creep.pos.findClosestByRange(FIND_MY_SPAWNS) : null;
    if (spawn) {
        if (spawn.recycleCreep(creep) === ERR_NOT_IN_RANGE) creep.moveTo(spawn, { range: 1, reusePath: 10 });
        return;
    }
    if (creep.room.name !== creep.memory.home) {
        travel(creep, creep.memory.home);
        return;
    }
    creep.suicide();
}

function take(creep, pile) {
    if (!creep.pos.isNearTo(pile)) {
        creep.moveTo(pile, { range: 1, reusePath: 10 });
        return;
    }
    if (pile.resourceType !== undefined) {
        if (creep.pickup(pile) === OK) towerDrain.noteLootTaken(creep);
        return;
    }
    const resource = looting.lootResource(pile);
    if (resource && creep.withdraw(pile, resource) === OK) towerDrain.noteLootTaken(creep);
}

// Heap: the pile a looter is walking to (ROADMAP 0188). The decay-first
// path search re-runs only every loot.pileRepickTicks, or at once when the
// pile is gone, emptied or the looter changed rooms.
const pileTargets = new Map(); // creep name -> { id, room, tick }
const unreachablePiles = new Map(); // creep:room:id -> { name, room, id, until }

function pileKey(creep, room, id) {
    return creep.name + ":" + room + ":" + id;
}

function hasPendingUnreachable(creep) {
    const piles = looting.lootablePiles(creep.room);
    const alive = new Set(piles.map((pile) => pile.id));
    for (const [key, entry] of unreachablePiles) {
        if (Game.time >= entry.until) {
            unreachablePiles.delete(key);
            continue;
        }
        if (entry.name !== creep.name || entry.room !== creep.room.name) continue;
        if (!alive.has(entry.id)) {
            unreachablePiles.delete(key);
            continue;
        }
        return true;
    }
    return false;
}

function pickPile(creep) {
    const ttl = config.get("loot.pileRepickTicks", 10);
    const memo = pileTargets.get(creep.name);
    if (memo && memo.room === creep.room.name && Game.time >= memo.tick && Game.time - memo.tick < ttl) {
        const kept = Game.getObjectById(memo.id);
        if (kept && kept.pos && kept.pos.roomName === creep.room.name && looting.lootResource(kept)) return kept;
    }
    if (pileTargets.size > 50) {
        for (const [name, entry] of pileTargets) {
            if (!Game.creeps[name] || Game.time - entry.tick >= ttl) pileTargets.delete(name);
        }
    }
    if (unreachablePiles.size > 100) {
        for (const [key, entry] of unreachablePiles) {
            if (Game.time >= entry.until || !Game.creeps[entry.name] || !Game.rooms[entry.room]) unreachablePiles.delete(key);
        }
    }
    // Prefer an adjacent pile within the best decay tier before asking the pathfinder.
    const allPiles = looting.lootablePiles(creep.room);
    const tiers = [[], [], []];
    const retryTicks = Math.max(1, Math.floor(config.get("loot.unreachableTicks", 50)));
    for (const pile of allPiles) {
        const key = pileKey(creep, creep.room.name, pile.id);
        const memo = unreachablePiles.get(key);
        if (memo && Game.time < memo.until) continue;
        if (memo) unreachablePiles.delete(key);
        tiers[salvage.decayTier(pile)].push(pile);
    }
    for (const tier of tiers) {
        if (!tier.length) continue;
        const adjacent = tier.find((pile) => creep.pos.isNearTo(pile));
        if (adjacent) {
            pileTargets.set(creep.name, { id: adjacent.id, room: creep.room.name, tick: Game.time });
            return adjacent;
        }
        const pile = creep.pos.findClosestByPath(tier);
        if (pile) {
            pileTargets.set(creep.name, { id: pile.id, room: creep.room.name, tick: Game.time });
            return pile;
        }
        for (const unreachable of tier) {
            unreachablePiles.set(pileKey(creep, creep.room.name, unreachable.id), {
                name: creep.name, room: creep.room.name, id: unreachable.id, until: Game.time + retryTicks,
            });
        }
    }
    pileTargets.delete(creep.name);
    return null;
}

// ROADMAP 0189: floor loot passed on the way out is taken first. True when acting.
function wayPickup(creep) {
    if (!creep.store.getFreeCapacity()) return false;
    const pile = looting.wayPile(creep);
    if (!pile) return false;
    take(creep, pile);
    return true;
}

// Collect in the mission room; false when it is empty (mission finished).
function collect(creep, loot) {
    const pile = pickPile(creep);
    if (!pile) {
        if (hasPendingUnreachable(creep)) return false;
        looting.finish(loot, "nothing left to take");
        creep.memory.unloading = creep.store.getUsedCapacity() > 0;
        return false;
    }
    take(creep, pile);
    return true;
}

// A full giver waits at its handoff point at most loot.relayWaitTicks, then
// delivers this load itself through the 0184 flow.
function waitForLink(creep) {
    const since = relayWaits.get(creep.name);
    if (since === undefined || Game.time < since) {
        relayWaits.set(creep.name, Game.time);
        return;
    }
    if (Game.time - since >= config.get("loot.relayWaitTicks", 50)) {
        relayWaits.delete(creep.name);
        creep.memory.unloading = true;
    }
}

// Last link: storage of the mother, else a mother container with room, else wait.
function deliverRelay(creep, link, resource) {
    const fits = (s) => s && s.store && s.store.getFreeCapacity(resource) > 0;
    let dest = Game.getObjectById(link.dest);
    if (!fits(dest)) {
        const mother = Game.rooms[creep.memory.home];
        dest = mother && (fits(mother.storage) ? mother.storage
            : roomCache.structures(mother).find((s) => s.structureType === STRUCTURE_CONTAINER && fits(s)));
    }
    if (!dest) return; // mother full: hold the cargo where the chain ends
    if (creep.pos.isNearTo(dest)) creep.transfer(dest, resource);
    else if (creep.room.name === dest.pos.roomName && lootRelay.indexOf(link.plan, creep.pos) === link.end) {
        creep.moveTo(dest, { range: 1, reusePath: 10 });
    } else lootRelay.walk(creep, link.plan, link.end);
}

function runRelay(creep, loot, link) {
    const resource = cargoResource(creep);
    const free = creep.store.getFreeCapacity();
    // First link: fills up in the mission room, partial loads included.
    if (link.seg === 0 && (!resource || free > 0)) {
        if (creep.room.name === loot.room) {
            relayWaits.delete(creep.name);
            collect(creep, loot);
            return;
        }
        if (!resource) {
            relayWaits.delete(creep.name);
            if (!wayPickup(creep)) lootRelay.walk(creep, link.plan, 0);
            return;
        }
    }
    if (!resource) {
        relayWaits.delete(creep.name);
        if (!wayPickup(creep)) lootRelay.walk(creep, link.plan, link.start);
        return;
    }
    if (link.seg === link.n - 1) {
        deliverRelay(creep, link, resource);
        return;
    }
    const receiver = link.next && Game.creeps[link.next];
    if (receiver && creep.pos.isNearTo(receiver) && receiver.store.getFreeCapacity() > 0) {
        relayWaits.delete(creep.name);
        creep.transfer(receiver, resource);
        return;
    }
    const handoff = link.end - 1;
    if (lootRelay.indexOf(link.plan, creep.pos) === handoff) waitForLink(creep);
    else lootRelay.walk(creep, link.plan, handoff);
}

const looter = {
    run(creep) {
        towerDrain.trackDamage(creep);
        let loot = looting.forCreep(creep);
        if (looting.checkHealth(loot, creep)) loot = null;
        const target = creep.memory.targetRoom;
        const active = !!loot;
        const carrying = creep.store.getUsedCapacity() > 0;
        const life = active ? headroom(creep) : { mustHeadHome: false, tripTooLong: false };

        // ROADMAP 0187: a live chain takes over until a stalled handoff
        // falls back to delivering this load directly (memory.unloading).
        const members = active && !creep.memory.unloading && lootRelay.enabled(loot)
            ? lootRelay.members(loot, () => looting.looters(loot).filter((c) => !c.spawning)) : null;
        const link = members ? lootRelay.link(loot, creep, members.members, members.names) : null;
        if (link) {
            runRelay(creep, loot, link);
            return;
        }

        if (
            creep.memory.unloading ||
            (carrying && (!creep.store.getFreeCapacity() || !active || life.mustHeadHome))
        ) {
            creep.memory.unloading = true;
            if (unload(creep)) return;
            delete creep.memory.unloading;
        }

        if (!active || life.mustHeadHome || life.tripTooLong) {
            retire(creep);
            return;
        }
        if (creep.room.name !== target) {
            if (!wayPickup(creep)) travel(creep, target);
            return;
        }
        collect(creep, loot);
    },

    wanted(room) {
        return looting.lootersWanted(room);
    },

    spawn(room) {
        if (room.energyAvailable < BODYPART_COST[CARRY] + BODYPART_COST[MOVE]) return false;
        return looting.lootersWanted(room) > 0;
    },

    spawnData(room) {
        const loot = looting.nextLoot(room);
        if (!loot) return null;
        return {
            name: names.generate("looter"),
            body: scaledBody(room, [CARRY, MOVE]),
            memory: {
                role: "looter",
                lootId: loot.id,
                targetRoom: loot.room,
                home: room.name,
            },
        };
    },
};

looter.pickPile = pickPile;
looter.hasPendingUnreachable = hasPendingUnreachable;
looter.headroom = headroom;
module.exports = looter;
