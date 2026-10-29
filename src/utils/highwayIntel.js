// ROADMAP 0212: Highway resource intel module (power banks and deposits).
// Tracks resource opportunities, attributes, decay, walkable capacity, and rival presence.
// Adheres to Constitution:
// - One pass over creeps / roomCache memoisation (no duplicate room.find).
// - Stored compactly in Memory (no Game objects, only ids and primitives).
// - Fail-soft, bounded size, and idempotent hooks.

const config = require("./config");
const routing = require("./routing");
const roomCache = require("./roomCache");
const { isAlly } = require("./hostiles");

function getRecords() {
    if (!Memory.highwayIntel) Memory.highwayIntel = {};
    return Memory.highwayIntel;
}

function countFreeAdjacentTiles(pos, room) {
    if (!pos) return 0;
    let terrain = null;
    if (room && typeof room.getTerrain === "function") {
        terrain = room.getTerrain();
    } else if (typeof Room !== "undefined" && typeof Room.Terrain === "function") {
        terrain = new Room.Terrain(pos.roomName);
    } else if (typeof Game !== "undefined" && Game.map && typeof Game.map.getRoomTerrain === "function") {
        terrain = Game.map.getRoomTerrain(pos.roomName);
    }

    const wallMask = global.TERRAIN_MASK_WALL || 1;
    let freeCount = 0;
    for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
            if (dx === 0 && dy === 0) continue;
            const nx = pos.x + dx;
            const ny = pos.y + dy;
            if (nx < 1 || nx > 48 || ny < 1 || ny > 48) continue;
            const t = terrain ? terrain.get(nx, ny) : 0;
            if ((t & wallMask) === 0) {
                freeCount++;
            }
        }
    }
    return freeCount;
}

function assessRivals(room) {
    const foreign = roomCache.foreignCreeps(room);
    if (!foreign || !foreign.length) {
        return {
            present: false,
            owner: null,
            parts: { attack: 0, heal: 0, carry: 0, work: 0 },
        };
    }

    let rivalOwner = null;
    let totalAttack = 0;
    let totalHeal = 0;
    let totalCarry = 0;
    let totalWork = 0;
    let rivalFound = false;

    for (let i = 0; i < foreign.length; i++) {
        const creep = foreign[i];
        if (!creep || creep.my) continue;
        const owner = creep.owner ? creep.owner.username : null;
        if (owner && typeof isAlly === "function" && isAlly(owner)) continue;

        let creepAttack = 0;
        let creepHeal = 0;
        let creepCarry = 0;
        let creepWork = 0;

        if (Array.isArray(creep.body)) {
            for (let b = 0; b < creep.body.length; b++) {
                const part = creep.body[b];
                const type = typeof part === "string" ? part : part.type;
                const hits = typeof part === "object" && typeof part.hits === "number" ? part.hits : 100;
                if (hits === 0) continue;
                if (type === (global.ATTACK || "attack") || type === (global.RANGED_ATTACK || "ranged_attack")) {
                    creepAttack++;
                } else if (type === (global.HEAL || "heal")) {
                    creepHeal++;
                } else if (type === (global.CARRY || "carry")) {
                    creepCarry++;
                } else if (type === (global.WORK || "work")) {
                    creepWork++;
                }
            }
        }

        if (creepAttack > 0 || creepHeal > 0 || creepCarry > 0 || creepWork > 0) {
            rivalFound = true;
            if (!rivalOwner && owner) rivalOwner = owner;
            totalAttack += creepAttack;
            totalHeal += creepHeal;
            totalCarry += creepCarry;
            totalWork += creepWork;
        }
    }

    return {
        present: rivalFound,
        owner: rivalOwner,
        parts: {
            attack: totalAttack,
            heal: totalHeal,
            carry: totalCarry,
            work: totalWork,
        },
    };
}

function purge() {
    const records = getRecords();
    const ttl = config.get("highway.intel.ttl", 5000);
    const maxCooldown = config.get("highway.deposits.maxCooldown", 100);
    const now = typeof Game !== "undefined" && Game.time !== undefined ? Game.time : 0;

    const ids = Object.keys(records);
    for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        const rec = records[id];
        if (!rec) {
            delete records[id];
            continue;
        }

        // 1. Stale by TTL
        if (now - rec.lastSeen > ttl) {
            delete records[id];
            continue;
        }

        // 2. Expired by natural decay time
        if (now >= rec.decayAt) {
            delete records[id];
            continue;
        }

        // 3. Deposit exceeding maxCooldown
        if (rec.kind === "deposit" && rec.cooldown > maxCooldown) {
            delete records[id];
            continue;
        }

        // 4. If room is visible, check if object still exists
        if (typeof Game !== "undefined" && Game.rooms && rec.pos && Game.rooms[rec.pos.roomName]) {
            if (typeof Game.getObjectById === "function" && !Game.getObjectById(id)) {
                delete records[id];
                continue;
            }
        }
    }

    // 5. Bounded size (cap per config, oldest first)
    const cap = config.get("highway.intel.maxRecords", 30);
    const remainingIds = Object.keys(records);
    if (remainingIds.length > cap) {
        remainingIds.sort((a, b) => (records[a].lastSeen || 0) - (records[b].lastSeen || 0));
        const toRemove = remainingIds.length - cap;
        for (let i = 0; i < toRemove; i++) {
            delete records[remainingIds[i]];
        }
    }
}

function observeRoom(room, opts) {
    if (!room || !room.name) return;
    if (opts && opts.dryRun) return;
    if (!config.get("highway.intel.enabled", true)) return;
    if (!routing.isHighwayRoom(room.name)) return;

    const records = getRecords();
    const seenIdsInRoom = new Set();
    const rivals = assessRivals(room);

    // 1. Scan Power Banks via roomCache.structuresByType
    const powerBanks = roomCache.structuresByType(room, STRUCTURE_POWER_BANK);
    for (let i = 0; i < powerBanks.length; i++) {
        const bank = powerBanks[i];
        if (!bank || !bank.id) continue;
        seenIdsInRoom.add(bank.id);
        const freeTiles = countFreeAdjacentTiles(bank.pos, room);
        const ticksToDecay = bank.ticksToDecay || 0;
        records[bank.id] = {
            id: bank.id,
            kind: "powerBank",
            resource: global.RESOURCE_POWER || "power",
            amount: bank.power || 0,
            hits: bank.hits || 0,
            hitsMax: bank.hitsMax || (global.POWER_BANK_HITS || 2000000),
            cooldown: 0,
            lastCooldown: 0,
            ticksToDecay,
            decayAt: Game.time + ticksToDecay,
            lastSeen: Game.time,
            pos: {
                x: bank.pos.x,
                y: bank.pos.y,
                roomName: bank.pos.roomName,
            },
            freeTiles,
            rival: rivals,
        };
    }

    // 2. Scan Deposits via roomCache.deposits
    const deposits = roomCache.deposits(room);
    const maxCooldown = config.get("highway.deposits.maxCooldown", 100);
    for (let i = 0; i < deposits.length; i++) {
        const dep = deposits[i];
        if (!dep || !dep.id) continue;
        const cooldown = dep.cooldown || 0;
        if (cooldown > maxCooldown) continue;
        seenIdsInRoom.add(dep.id);
        const freeTiles = countFreeAdjacentTiles(dep.pos, room);
        const ticksToDecay = dep.ticksToDecay || 0;
        records[dep.id] = {
            id: dep.id,
            kind: "deposit",
            resource: dep.depositType,
            amount: 0,
            hits: 0,
            hitsMax: 0,
            cooldown,
            lastCooldown: dep.lastCooldown || 0,
            ticksToDecay,
            decayAt: Game.time + ticksToDecay,
            lastSeen: Game.time,
            pos: {
                x: dep.pos.x,
                y: dep.pos.y,
                roomName: dep.pos.roomName,
            },
            freeTiles,
            rival: rivals,
        };
    }

    // 3. Any previous record in this room that was not seen is gone
    for (const id in records) {
        const rec = records[id];
        if (rec && rec.pos && rec.pos.roomName === room.name) {
            if (!seenIdsInRoom.has(id)) {
                delete records[id];
            }
        }
    }

    // 4. Bound and purge
    purge();
}

function tick() {
    if (!config.get("highway.intel.enabled", true)) return;
    purge();
}

function get(id) {
    if (!id) return null;
    return getRecords()[id] || null;
}

function list(filterFn) {
    const records = getRecords();
    const result = [];
    const keys = Object.keys(records);
    for (let i = 0; i < keys.length; i++) {
        const rec = records[keys[i]];
        if (!filterFn || filterFn(rec)) {
            result.push(rec);
        }
    }
    return result;
}

function byRoom(roomName) {
    if (!roomName) return [];
    return list((rec) => rec.pos && rec.pos.roomName === roomName);
}

module.exports = {
    observeRoom,
    tick,
    purge,
    get,
    list,
    byRoom,
    countFreeAdjacentTiles,
    assessRivals,
};
