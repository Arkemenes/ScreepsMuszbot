// Emptying another player's room of every resource it holds (ROADMAP 0177) -
// the single place that decides what is lootable and when damage cancels
// the mission; roles/looter.js only executes. Console:
//   lootRoom("W4N48")            -> mother = nearest owned room with spawn + storage
//   lootRoom("W4N48", "W7N49")   -> explicit mother room
//   cancelLoot(room?, mother?)   -> stop matching missions; no args stops all
//   lootStatus(room?)            -> list matching missions and populations
// Memory.lootTargets[id] = {id, room, from}; creep.memory.lootId identifies it.

const config = require("../utils/config");
const census = require("../utils/census");
const roomCache = require("../utils/roomCache");
const salvage = require("../utils/salvage");
const { isAlly } = require("../utils/hostiles");
const remotes = require("./remotes");

// withdraw() is refused by the engine for these
const NOT_WITHDRAWABLE = [STRUCTURE_NUKER, STRUCTURE_POWER_BANK, STRUCTURE_INVADER_CORE];

// ARK-346: use the route the bot walks, with the shortest map route as a floor
// when no policy route exists. Lazy require: routing depends on remotes.
function tripHops(fromRoom, toRoom, loot) {
    const shortest = remotes.roomDistance(fromRoom, toRoom);
    if (fromRoom === toRoom) return shortest;
    const routing = require("../utils/routing");
    const towerDrain = require("./towerDrain");
    const mission = loot || Object.values(Memory.lootTargets || {}).find((entry) =>
        entry.room === fromRoom && entry.from === toRoom || entry.from === fromRoom && entry.room === toRoom);
    const route = routing.findRoute(fromRoom, toRoom, Object.assign({ allowUnplannedHop: true, incrementalRoute: true },
        towerDrain.travelOptions(mission)));
    return Array.isArray(route) ? Math.max(shortest, route.length) : shortest;
}

function lootResource(pile) {
    const eligible = (resource, amount) => amount > 0 &&
        (resource !== RESOURCE_ENERGY || amount >= config.get("loot.minEnergyAmount", 30));
    if (pile.resourceType !== undefined) {
        return eligible(pile.resourceType, pile.amount) ? pile.resourceType : null;
    }
    return pile.store && Object.keys(pile.store).find((r) => eligible(r, pile.store[r])) || null;
}

function receivingStore(room, resource, required, creep) {
    const available = (s) => s && s.store && s.store.getFreeCapacity(resource) >= required;
    if (available(room.storage)) return room.storage;
    let target = null;
    let range = Infinity;
    for (const s of roomCache.structures(room)) {
        if (s.structureType !== STRUCTURE_CONTAINER || !available(s)) continue;
        const distance = creep && room.name === creep.room.name ? creep.pos.getRangeTo(s) : 0;
        if (!target || distance < range) { target = s; range = distance; }
    }
    return target;
}

// Admission, life checks and delivery all rank receiving rooms by the policy route.
function receivingDestination(from, home, loot, resource, required, creep) {
    let target = null;
    let hops = Infinity;
    for (const name in Game.rooms) {
        const room = Game.rooms[name];
        if (!room.controller || !room.controller.my) continue;
        const store = receivingStore(room, resource, required, creep);
        if (!store) continue;
        const distance = tripHops(from, name, loot);
        if (!Number.isFinite(distance)) continue;
        if (distance < hops || distance === hops && (!target || name === home)) {
            target = store;
            hops = distance;
        }
    }
    return { target, hops };
}

// Prospective cargo is unknown: require some free storage/container capacity.
// Actual delivery still checks the resource and the entire load live.
const returnRooms = new Map(); // target + transit policy -> { tick, hops }
function returnHops(targetRoom, home, loot) {
    const ttl = config.get("loot.returnRoomCacheTicks", 50);
    const key = targetRoom + "|" + require("./towerDrain").transitKey(loot && loot.drain && loot.drain.drainedRooms);
    let memo = returnRooms.get(key);
    if (!memo || Game.time < memo.tick || Game.time - memo.tick >= ttl) {
        const { hops } = receivingDestination(targetRoom, home, loot, undefined, 1);
        memo = { tick: Game.time, hops };
        const maxRooms = Math.max(1, Math.floor(config.get("loot.returnRoomCacheRooms", 100)));
        if (returnRooms.size >= maxRooms) returnRooms.clear();
        returnRooms.set(key, memo);
    }
    return Number.isFinite(memo.hops) ? memo.hops : tripHops(targetRoom, home, loot);
}

// Prefer the closest owned room that can receive the entire cargo, then storage
// before containers within that room. Capacity is checked live, even same tick.
function deliveryDestination(creep, resource) {
    const required = Math.max(1, creep.store.getUsedCapacity());
    return receivingDestination(creep.room.name, creep.memory.home,
        require("./towerDrain").travelMissionFor(creep), resource, required, creep).target;
}

// Every pile in `room` a looter may take: dropped resources, tombstones,
// ruins, and any non-ally, non-mine structure store - minus what a hostile
// rampart covers (the engine refuses withdraw through it).
// ROADMAP 0188: one scan per room per tick for all its looters, keyed on the
// roomCache lists so a roomCache refill means a fresh scan.
const pileScans = new Map(); // room name -> { tick, drops, structures, piles }
function lootablePiles(room) {
    const drops = roomCache.droppedResources(room);
    const structures = roomCache.structures(room);
    const scan = pileScans.get(room.name);
    if (scan && scan.tick === Game.time && scan.drops === drops && scan.structures === structures) {
        return scan.piles;
    }
    if (pileScans.size > 20) pileScans.clear();
    const piles = scanPiles(room);
    pileScans.set(room.name, { tick: Game.time, drops, structures, piles });
    return piles;
}

function scanPiles(room) {
    const piles = [];
    for (const drop of roomCache.droppedResources(room)) {
        if (lootResource(drop)) piles.push(drop);
    }
    for (const t of roomCache.tombstones(room).concat(roomCache.ruins(room))) {
        if (lootResource(t)) piles.push(t);
    }
    for (const s of roomCache.structures(room)) {
        if (s.my === true || NOT_WITHDRAWABLE.indexOf(s.structureType) !== -1) continue;
        if (s.owner && isAlly(s.owner.username)) continue;
        if (lootResource(s)) piles.push(s);
    }
    return salvage.excludeProtected(piles, room);
}

// ROADMAP 0189: on the way to its mission room a looter with room to spare
// takes floor loot it passes - drops, tombstones (a fallen looter's cargo),
// ruins - within loot.wayPickupRange tiles. Never in a room of ours (that is
// the haulers' salvage) nor in the mission room (collect() owns it there).
// ROADMAP 0217: only a room with no eligible floor loot can skip future scans;
// a pile outside one creep's range may still be in range of the next looter.
const wayIdleRooms = new Map(); // room name -> last empty scan tick (heap only)
function wayPile(creep) {
    const range = config.get("loot.wayPickupRange", 10);
    const room = creep.room;
    if (!(range > 0) || room.name === creep.memory.targetRoom || (room.controller && room.controller.my)) return null;
    const idleTicks = config.get("loot.wayPickupIdleTicks", 10);
    const idle = wayIdleRooms.get(room.name);
    if (idle !== undefined && Game.time >= idle && Game.time - idle < idleTicks) return null;
    wayIdleRooms.delete(room.name);
    const eligible = salvage.excludeProtected(
        roomCache.droppedResources(room).concat(roomCache.tombstones(room), roomCache.ruins(room))
            .filter((p) => lootResource(p)), room);
    if (!eligible.length) {
        const maxRooms = Math.max(1, Math.floor(config.get("loot.wayPickupCacheRooms", 100)));
        if (wayIdleRooms.size >= maxRooms) wayIdleRooms.delete(wayIdleRooms.keys().next().value);
        wayIdleRooms.set(room.name, Game.time);
        return null;
    }
    const near = eligible.filter((p) => creep.pos.getRangeTo(p) <= range);
    if (!near.length) return null;
    // floor first (0169), then the closest tile - no path search on the way
    let best = null;
    let bestKey = Infinity;
    for (const p of near) {
        const key = salvage.decayTier(p) * 100 + creep.pos.getRangeTo(p);
        if (key < bestKey) { best = p; bestKey = key; }
    }
    return best;
}

function nextId() {
    Memory.lootSequence = (Memory.lootSequence || 0) + 1;
    return "loot" + Game.time + "-" + Memory.lootSequence;
}

function missions() {
    const all = Memory.lootTargets || (Memory.lootTargets = {});
    const legacy = Memory.lootTarget;
    if (legacy) {
        let entry = Object.values(all).find((m) => m.room === legacy.room && m.from === legacy.from);
        if (!entry) {
            const id = nextId();
            entry = all[id] = { id, room: legacy.room, from: legacy.from };
        }
        entry.legacy = true; // adopt old looters, including ones still spawning
        delete Memory.lootTarget;
    }
    return all;
}

function findMission(room, from) {
    return Object.values(missions()).find((m) => m.room === room && (!from || m.from === from));
}

function matches(creep, loot) {
    if (!loot || creep.memory.home !== loot.from || creep.memory.targetRoom !== loot.room) return false;
    if (creep.memory.lootId) return creep.memory.lootId === loot.id;
    if (!loot.legacy) return false;
    creep.memory.lootId = loot.id;
    return true;
}

function forCreep(creep) {
    const all = missions();
    if (creep.memory.lootId) {
        const entry = all[creep.memory.lootId];
        return matches(creep, entry) ? entry : null;
    }
    return Object.values(all).find((entry) => entry.legacy && matches(creep, entry)) || null;
}

function finish(loot, reason) {
    if (!loot || !missions()[loot.id]) return;
    require("./towerDrain").preserveTransit(loot, looters(loot));
    console.log(`[loot] ${loot.room}: ${reason} - loot finished`);
    delete Memory.lootTargets[loot.id];
}

// ROADMAP 0188: run(), checkHealth(), the relay and spawning all ask for the
// same mission's members - one census filter per mission per tick.
let lootersTick = -1;
let lootersByMission = new Map();
function looters(loot) {
    if (lootersTick !== Game.time) {
        lootersTick = Game.time;
        lootersByMission = new Map();
    }
    const hit = lootersByMission.get(loot);
    if (hit) return hit;
    const list = census.all("looter").filter((c) => matches(c, loot));
    lootersByMission.set(loot, list);
    return list;
}

// Observe all members before spawning or acting, independent of role order.
// Include the caller so its current health is checked directly as well.
function checkHealth(loot, creep) {
    if (!loot || !missions()[loot.id]) return false;
    if (loot.automatic) {
        const drain = require("./towerDrain");
        if (drain.targetDangerous(loot) && (loot.noDrain || !config.get("drain.enabled", true) ||
            !(config.get("drain.maxDrainers", 2) > 0))) {
            finish(loot, "automatic target requires unavailable draining");
            return true;
        }
        const room = Game.rooms[loot.room];
        const controller = room && room.controller;
        const mem = Memory.rooms[loot.room] || {};
        const owner = controller ? controller.owner && controller.owner.username : mem.owner;
        if (controller && controller.my || mem.my || isAlly(owner) ||
            loot.autoOwner && owner !== loot.autoOwner || !config.get("autoLoot.enabled", true)) {
            finish(loot, "automatic target no longer authorized");
            return true;
        }
    }
    delete loot.pausedUntil; // old tower-based cooldowns no longer apply
    const ratio = config.get("loot.cancelHpRatio", 0.5);
    const damaged = (creep ? [creep] : []).concat(looters(loot)).find((c) =>
        matches(c, loot) &&
        c.hitsMax > 0 && c.hits <= c.hitsMax * ratio);
    if (!damaged) return false;
    finish(loot, `cancelled: ${damaged.name || damaged.id} at or below ${ratio * 100}% hits`);
    return true;
}

const tripWarnings = new Map(); // mission id -> last log tick; heap only
function freshTripFits(entry) {
    const hops = tripHops(entry.from, entry.room, entry) + returnHops(entry.room, entry.from, entry);
    // Reserve the initial room crossing: TTL falls before the hop count does.
    const required = (hops + 1) * config.get("loot.ticksPerHop", 50) + config.get("loot.returnMargin", 50);
    if (required <= CREEP_LIFE_TIME) return true;
    const last = tripWarnings.get(entry.id);
    if (last !== undefined && Game.time >= last && Game.time - last < CREEP_LIFE_TIME) return false;
    for (const [id, tick] of tripWarnings) {
        if (Game.time < tick || Game.time - tick >= CREEP_LIFE_TIME) tripWarnings.delete(id);
    }
    const maxMissions = Math.max(1, Math.floor(config.get("loot.spawnTripLogCacheMissions", 100)));
    // Keep recent entries: evicting them could log the same mission twice per life.
    if (tripWarnings.size < maxMissions) {
        tripWarnings.set(entry.id, Game.time);
        console.log(`[loot] ${entry.id}: ${entry.from} -> ${entry.room}: trip needs ${required} ticks ` +
            `(life ${CREEP_LIFE_TIME}) - no new looters`);
    }
    return false;
}

// How many looters `motherRoom` should still spawn.
function candidates(motherRoom) {
    const entries = Object.values(missions()).filter((m) => m.from === motherRoom.name && !checkHealth(m));
    const towerDrain = require("./towerDrain");
    for (const entry of entries) {
        if (towerDrain.required(entry)) towerDrain.begin(entry);
        else if (entry.drain && entry.drain.phase !== "clear") towerDrain.transition(entry, "clear");
    }
    const mem = Memory.rooms[motherRoom.name];
    if (mem && mem.defenseActive) return [];
    // looting is optional: no new looters while the CPU bucket is in its critical band
    if (config.get("cpu.pauseLootersInCritical", true) && require("../utils/cpuTier").band() === "critical") return [];
    const band = require("../utils/cpuTier").band();
    const limit = band === "low" || band === "critical"
        ? config.get("loot.maxHaulersLowBucket", 1) : config.get("loot.maxHaulers", 3);
    return entries.map((entry) => ({ entry, count: looters(entry).length, limit }))
        .filter(({ entry, count }) => count < limit &&
            !towerDrain.blocksLooters(entry) && freshTripFits(entry));
}

function lootersWanted(motherRoom) {
    return candidates(motherRoom).reduce((n, item) => n + item.limit - item.count, 0);
}

function nextLoot(motherRoom) {
    let best = null;
    for (const item of candidates(motherRoom)) {
        if (!best || item.count < best.count) best = item;
    }
    return best && best.entry;
}

function canReceive(room) {
    return !!(room && room.controller && room.controller.my &&
        roomCache.mySpawns(room).length && (room.storage ||
            roomCache.structures(room).some((s) => s.structureType === STRUCTURE_CONTAINER)));
}

function nearestMother(targetRoomName) {
    let best = null;
    let bestDist = Infinity;
    for (const name in Game.rooms) {
        const room = Game.rooms[name];
        if (name === targetRoomName || !canReceive(room)) continue;
        const dist = remotes.roomDistance(name, targetRoomName);
        if (dist < bestDist) {
            bestDist = dist;
            best = name;
        }
    }
    return best;
}

function refusalReason(targetRoomName, motherRoomName) {
    const tmem = Memory.rooms[targetRoomName];
    if (!tmem || !tmem.lastVisit) return `${targetRoomName} hasn't been scouted yet`;
    if (tmem.my) return `${targetRoomName} is mine`;
    if (tmem.owner && isAlly(tmem.owner)) return `${targetRoomName} belongs to ${tmem.owner}, an ally`;
    if (!motherRoomName) return "no owned room with a spawn and a storage/container to deliver to";
    if (!canReceive(Game.rooms[motherRoomName])) {
        return `${motherRoomName} needs to be mine, in vision, with a spawn and a storage/container`;
    }
    const hops = remotes.roomDistance(motherRoomName, targetRoomName);
    const maxHops = config.get("loot.maxHops", 10);
    if (hops > maxHops) return `${targetRoomName} is ${hops} rooms from ${motherRoomName} (max loot.maxHops=${maxHops})`;
    return null;
}

// opts.relay === false keeps this mission on the 0184 round trip (ROADMAP 0187).
function startMission(targetRoomName, motherRoomName, opts) {
    const mother = motherRoomName || nearestMother(targetRoomName);
    const reason = refusalReason(targetRoomName, mother);
    if (reason) {
        console.log(`[loot] refusing: ${reason}`);
        return;
    }
    const relayOff = !!opts && opts.relay === false;
    const drainOff = !!opts && opts.drain === false;
    const existing = findMission(targetRoomName, mother);
    if (existing) {
        if (relayOff) existing.relay = false;
        else if (opts && opts.relay === true) delete existing.relay;
        if (drainOff) { existing.noDrain = true; delete existing.drain; }
        console.log(`[loot] ${existing.id}: ${mother} is already looting ${targetRoomName}`);
        return existing.id;
    }
    const id = nextId();
    missions()[id] = { id, room: targetRoomName, from: mother };
    if (relayOff) missions()[id].relay = false;
    if (drainOff) missions()[id].noDrain = true;
    require("./towerDrain").prepareTransit(missions()[id]);
    console.log(`[loot] ${id}: ${mother} will send up to ${config.get("loot.maxHaulers", 3)} looters to empty ${targetRoomName}`);
    return id;
}
global.lootRoom = startMission;

global.cancelLoot = function (targetRoomName, motherRoomName) {
    const entries = Object.values(missions()).filter((m) =>
        (!targetRoomName || m.room === targetRoomName) && (!motherRoomName || m.from === motherRoomName));
    if (!entries.length) {
        console.log("[loot] no loot pending");
        return;
    }
    for (const entry of entries) finish(entry, "cancelled");
};

global.lootStatus = function (targetRoomName) {
    const entries = Object.values(missions()).filter((m) => !targetRoomName || m.room === targetRoomName);
    if (!entries.length) {
        console.log("[loot] no loot pending");
        return [];
    }
    const lootRelay = require("./lootRelay"); // lazy: lootRelay -> routing -> remotes
    const towerDrain = require("./towerDrain");
    return entries.map((loot) => {
        const count = looters(loot).length;
        const relay = lootRelay.describe(loot);
        const drain = towerDrain.status(loot);
        console.log(`[loot] ${loot.id}: ${loot.from} -> ${loot.room}: ${count} looter(s) out` +
            (relay ? `, relay ${relay.segments} segments over ${relay.length} tiles, handoffs ` +
                (relay.handoffs.join(" ") || "-") : loot.relay === false ? ", relay off" : "") +
            `, drain ${drain.phase} @ ${drain.tick || "-"}, tower energy ${drain.towerEnergy.join("/") || "-"}` +
            `, transit ${(drain.rooms || []).join(" -> ") || "-"}, current ${drain.currentRoom || loot.room}`);
        return { id: loot.id, room: loot.room, from: loot.from, looters: count, relay, drain };
    });
};

module.exports = {
    startMission,
    nearestMother,
    freshTripFits,
    tripHops,
    returnHops,
    lootResource,
    deliveryDestination,
    lootablePiles,
    wayPile,
    findMission,
    forCreep,
    nextLoot,
    checkHealth,
    finish,
    looters,
    lootersWanted,
    refusalReason,
};
