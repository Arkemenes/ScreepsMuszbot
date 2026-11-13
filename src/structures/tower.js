const { getHostiles, isHostile, bodyInfo } = require("../utils/hostiles");
const damaged = require("../utils/damagedStructures");
const rampartRepair = require("../utils/rampartRepair");
const energyLedger = require("../utils/energyLedger");
const config = require("../utils/config");
const cpuTier = require("../utils/cpuTier");
let cacheTick;
let hostileTargets = {};
let roomHasHostiles = {};
let repairLists = {};
let claimedRepairTargets = {};
let healingTargets = {};
let peaceRepairCounts = {};
// ARK-116: highest tower energy ratio per room that found nothing to repair this tick
let noRepairAt = {};
// ROADMAP 0226: tower id -> first tick it looks again after finding nothing to do (heap)
const sleepUntil = {};

// A tower that found no hostile, no injured creep and nothing to repair skips its scans for
// tower.idleSleepTicks. Intel refreshes enemies/defenseActive of an owned room every tick,
// so a hostile wakes the room's towers on the tick it is seen.
function asleep(tower) {
    const until = sleepUntil[tower.id];
    if (until === undefined) return false;
    if (Game.time >= until || until - Game.time > idleSleepTicks()) { delete sleepUntil[tower.id]; return false; }
    const roomMemory = Memory.rooms && Memory.rooms[tower.room.name];
    if (roomMemory && (roomMemory.enemies > 0 || roomMemory.defenseActive)) { delete sleepUntil[tower.id]; return false; }
    return true;
}

function idleSleepTicks() {
    const configured = Number(config.get("tower.idleSleepTicks", 5));
    return Number.isFinite(configured) ? Math.max(0, Math.floor(configured)) : 0;
}

const hostilePartPriority = {
    [HEAL]: 0,
    [RANGED_ATTACK]: 1,
    [ATTACK]: 2,
    [WORK]: 3,
    [CLAIM]: 4,
    [CARRY]: 5,
};

// Cheapest part type first: HEAL 0 ... CARRY 5; Infinity when it has none of them.
function getHostilePriority(creep) {
    const info = bodyInfo(creep);
    let priority = Infinity;
    for (const type in hostilePartPriority) {
        if (info.parts[type] && hostilePartPriority[type] < priority) priority = hostilePartPriority[type];
    }
    return info.boosted ? priority - 0.5 : priority;
}

function hasPriorityPart(creep) {
    const parts = bodyInfo(creep).parts;
    for (const type in hostilePartPriority) {
        if (parts[type]) return true;
    }
    return false;
}

function getTowerDamage(tower, creep) {
    const range = tower.pos.getRangeTo(creep);
    const optimalRange = 5;
    const falloffRange = 20;
    const falloff = 0.75;
    const effectiveRange = Math.max(
        optimalRange,
        Math.min(range, falloffRange)
    );

    return 600 * (1 - falloff * (effectiveRange - optimalRange) / 15);
}

function resetCache() {
    if (cacheTick !== Game.time) {
        cacheTick = Game.time;
        hostileTargets = {};
        roomHasHostiles = {};
        repairLists = {};
        claimedRepairTargets = {};
        healingTargets = {};
        peaceRepairCounts = {};
        noRepairAt = {};
    }
}

function findHostileTarget(tower) {
    resetCache();
    if (Object.prototype.hasOwnProperty.call(hostileTargets, tower.room.name)) {
        return hostileTargets[tower.room.name];
    }

    const roomMemory = Memory.rooms[tower.room.name];
    if (
        roomMemory &&
        roomMemory.defenseTargetId &&
        Game.time - roomMemory.defenseTargetTick < 5
    ) {
        const rememberedTarget = Game.getObjectById(roomMemory.defenseTargetId);
        if (rememberedTarget && isHostile(rememberedTarget, tower.room)) {
            hostileTargets[tower.room.name] = rememberedTarget;
            roomHasHostiles[tower.room.name] = true;
            return rememberedTarget;
        }
    }

    const allHostiles = getHostiles(tower.room);
    roomHasHostiles[tower.room.name] = allHostiles.length > 0;
    const hostiles = allHostiles.filter(
        (creep) =>
            hasPriorityPart(creep) &&
            creep.pos.x > 0 &&
            creep.pos.x < 49 &&
            creep.pos.y > 0 &&
                creep.pos.y < 49
            );

    hostileTargets[tower.room.name] = _.sortBy(hostiles, (creep) => {
        const damage = getTowerDamage(tower, creep);
        const timeToKill = creep.hits / damage;
        const distance = tower.pos.getRangeTo(creep);
        return getHostilePriority(creep) * 100000 + timeToKill * 1000 + distance;
    })[0];

    if (hostileTargets[tower.room.name]) {
        roomMemory.defenseTargetId = hostileTargets[tower.room.name].id;
        roomMemory.defenseTargetTick = Game.time;
    }

    return hostileTargets[tower.room.name];
}

function countNearbyHostiles(tower) {
    return getHostiles(tower.room).filter(
        (creep) =>
            tower.pos.getRangeTo(creep) <= 3 && hasPriorityPart(creep)
    ).length;
}

function findHealingTarget(tower) {
    resetCache();
    const name = tower.room.name;
    if (!Object.prototype.hasOwnProperty.call(healingTargets, name)) {
        const injuredCreeps = tower.room.find(FIND_MY_CREEPS, {
            filter: (creep) => creep.hits < creep.hitsMax,
        });
        healingTargets[name] = _.sortBy(
            injuredCreeps,
            (creep) => creep.hits / Math.max(creep.hitsMax, 1)
        )[0];
    }
    return healingTargets[name];
}

// The expensive part (the one room.find/tick, constitution §1) - computed
// once per room per tick regardless of how many towers call findRepairTarget
// below, cached the same way findHostileTarget already is. A single
// tier+type+ratio-sorted list (utils/rampartRepair.priority, ROADMAP 0072 -
// user-specified: tower and builder now share the exact same ordering
// logic) - critical/satisfactory/optimal, normal-before-rampart-before-wall
// within a tier, ratio ascending as the finest tiebreak. Replaces the old
// two SEQUENTIAL pools (ROADMAP 0070 already fixed the worst symptom of
// that split - any trivial normal-structure damage permanently starving a
// critical rampart - but a single unified list is the cleaner fix the
// tier system was always meant to enable).
// Not gated on utils/plan's isPlanned - a structure that physically exists
// and is dying is worth repairing whether or not the current plan still
// reserves that tile for it (same reasoning as roles/builder.js's repair
// candidate pools - a rampart can fall out of the plan, e.g. a replan
// moving the mincut, and since nothing dismantles an unplanned structure
// either, gating repair on it used to leave a critical-tier rampart
// permanently unrepaired until it decayed and vanished).
function computeRepairCandidates(room) {
    if (Object.prototype.hasOwnProperty.call(repairLists, room.name)) {
        return repairLists[room.name];
    }
    // the shared per-room list (utils/damagedStructures): scanned every 5 ticks, sorted
    // once a tick - the builder reads the very same one
    repairLists[room.name] = damaged.sorted(room);
    return repairLists[room.name];
}

// ROADMAP 0071 (review finding): with 2+ towers in the same room, all of
// them used to share the exact same single cached target - never a bug in
// the sense of picking the WRONG structure, but a room with two
// simultaneously-critical ramparts always had every tower pile onto
// whichever sorted first, leaving the other completely unattended that
// tick. Each tower now claims the target it picks (per room, per tick,
// cleared by resetCache) and skips anything already claimed by an earlier
// tower this tick - spreading attention across distinct urgent targets
// first, and only doubling up once every one of them already has a tower
// on it (at which point piling on the single worst remaining target is
// exactly what you want).
//
// ROADMAP 0072: eligibility (utils/rampartRepair.towerMayRepair) now
// depends on THIS tower's own energy ratio, which can differ between
// towers in the same room - so a candidate that one tower can't yet
// afford might still be skippable in favor of one it can, rather than
// blocking on the single most-urgent target across the board.
// ROADMAP 0200: with the bucket low, a tower repair is CPU the bucket needs more than
// the structure does - only critical-tier damage is the towers' then.
function criticalOnly() {
    const maxBand = config.get("cpu.towerCriticalOnlyMaxBand", "low");
    if (!maxBand) return false;
    return cpuTier.level() <= cpuTier.BANDS.indexOf(maxBand);
}

function findRepairTarget(tower) {
    resetCache();
    const candidates = computeRepairCandidates(tower.room);
    if (!candidates.length) return null;
    // ARK-116: towerMayRepair only widens with the tower's energy ratio and the claimed set only
    // grows within a tick, so a tower with no more energy than one that already found nothing
    // here cannot find anything either - skip its walk over the room's damaged list
    const ratio = tower.store.energy / tower.store.getCapacity(RESOURCE_ENERGY);
    const failedAt = noRepairAt[tower.room.name];
    if (failedAt !== undefined && ratio <= failedAt) return null;

    const claimed =
        claimedRepairTargets[tower.room.name] ||
        (claimedRepairTargets[tower.room.name] = new Set());

    // sorted by tier: once this tower is below the non-critical energy floor, nothing
    // after the critical entries can pass towerMayRepair - stop there instead of
    // walking (and tier()-ing) every damaged structure of the room, per tower, per tick
    const nonCritical = rampartRepair.towerMayRepairNonCritical(tower) && !criticalOnly();
    const harden = rampartRepair.towerMayHarden();
    let target = null;
    for (let i = 0; i < candidates.length; i++) {
        const s = candidates[i];
        if (!nonCritical && rampartRepair.tier(s) !== "critical") break;
        // optimal ramparts/walls sort last: without tower hardening nothing after
        // the first one is the tower's to repair
        if (!harden && rampartRepair.isDefensive(s) && rampartRepair.tier(s) === "optimal") break;
        if (!claimed.has(s.id) && rampartRepair.towerMayRepair(s, tower)) {
            target = s;
            break;
        }
    }

    // nothing new to claim (or affordable) - double up on the single most
    // urgent target overall, but only if THIS tower can actually afford
    // it; never fall back to something less urgent it happens to be able
    // to pay for instead.
    if (!target && (nonCritical || rampartRepair.tier(candidates[0]) === "critical") &&
        rampartRepair.towerMayRepair(candidates[0], tower)) {
        target = candidates[0];
    }

    if (target) claimed.add(target.id);
    else noRepairAt[tower.room.name] = Math.max(ratio, failedAt === undefined ? -Infinity : failedAt);
    return target;
}

function peaceRepairLimit() {
    // Default to one peace repair intent per room and tick; set to 0 to disable repairs.
    const configured = config.get("tower.peaceRepairPerRoom", 1);
    return Number.isFinite(configured) ? Math.max(0, Math.floor(configured)) : 1;
}

function isPeaceful(room) {
    const roomMemory = Memory.rooms && Memory.rooms[room.name];
    return !(roomMemory && roomMemory.defenseActive) && roomHasHostiles[room.name] === false;
}

var tower = {
    /** @param {Structure} tower **/
    run: function (tower) {
        if (asleep(tower)) return;
        const hostileTarget = findHostileTarget(tower);
        if (hostileTarget) {
            if (countNearbyHostiles(tower) >= 2) {
                tower.rangedMassAttack();
            } else {
                tower.attack(hostileTarget);
            }
            energyLedger.creditTower(tower, "towerAttack");
            return;
        }

        const healingTarget = findHealingTarget(tower);
        if (healingTarget) {
            tower.heal(healingTarget);
            energyLedger.creditTower(tower, "towerHeal");
            return;
        }

        // the tower's own energy-ratio gate is tier-dependent now
        // (utils/rampartRepair.towerMayRepair, ROADMAP 0072) - already
        // checked by findRepairTarget above, nothing left to gate here.
        const peaceful = isPeaceful(tower.room);
        if (peaceful) {
            const used = peaceRepairCounts[tower.room.name] || 0;
            if (used >= peaceRepairLimit()) return;
        }
        const repairTarget = findRepairTarget(tower);
        if (repairTarget) {
            if (peaceful) peaceRepairCounts[tower.room.name] = (peaceRepairCounts[tower.room.name] || 0) + 1;
            tower.repair(repairTarget);
            energyLedger.creditTower(tower, "towerRepair", repairTarget);
        } else {
            const ticks = idleSleepTicks();
            if (ticks > 1) sleepUntil[tower.id] = Game.time + ticks;
        }
    },
};

// Drops the shared heap scan of damaged structures (tests build a fresh room per case).
tower.resetRepairScan = function () {
    damaged.reset();
    for (const id in sleepUntil) delete sleepUntil[id];
};

module.exports = tower;
