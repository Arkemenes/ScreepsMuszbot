"use strict";
// ROADMAP 0212 (specs/features/0212-power-bank-raids, Tranche 2): Highway Planner
// Pure functions for candidate scoring, combat sizing with heal margin,
// deposit exhaustion modeling, hauler timing, threat modeling, and economic valuation.
// Adheres to Constitution:
// - Fail-soft, deterministic, pure evaluation (no game state mutation or creep spawning).
// - Pricing in credits (~35 cr/energy), strict payback gate (<= 90 days), and unpriced detection.

const config = require("./config");

let market = null;
try {
    market = require("./market");
} catch (_) {}

let powerEconomics = null;
try {
    powerEconomics = require("./powerEconomics");
} catch (_) {}

let roomCache = null;
try {
    roomCache = require("./roomCache");
} catch (_) {}

const BODYPART_COST = {
    move: 50,
    work: 100,
    carry: 50,
    attack: 80,
    ranged_attack: 150,
    heal: 250,
    claim: 600,
    tough: 10,
};

// Official Screeps exhaustion formula: CD = ceil(0.001 * totalHarvested^1.2)
function cooldownAt(totalHarvested) {
    if (!totalHarvested || totalHarvested <= 0) return 0;
    return Math.ceil(0.001 * Math.pow(totalHarvested, 1.2));
}

// Inversion to estimate totalHarvested from current cooldown
function harvestedFromCooldown(cooldown) {
    if (!cooldown || cooldown <= 0) return 0;
    return Math.round(Math.pow(cooldown / 0.001, 1 / 1.2));
}

// Yield table entry at fixed harvested count N over workingTicks (default 1200 ticks = 1500 TTL - 300 roundtrip travel)
function yieldTableEntry(totalHarvested, workingTicks, energyPrice) {
    if (workingTicks === undefined) workingTicks = 1200;
    if (energyPrice === undefined) energyPrice = 35;
    const workParts = 25;
    const cd = cooldownAt(totalHarvested);
    const cycleTicks = 1 + cd;
    const cycles = Math.floor(workingTicks / cycleTicks);
    const yieldUnits = cycles * workParts;
    const harvesterEnergy = 3500;
    const energyPerUnit = yieldUnits > 0 ? harvesterEnergy / yieldUnits : Infinity;
    const creditsPerUnit = energyPerUnit * energyPrice;
    return {
        totalHarvested,
        cooldown: cd,
        cycleTicks,
        effectiveRate: Math.round((workParts / cycleTicks) * 100) / 100,
        cycles,
        yieldUnits,
        energyPerUnit: Math.round(energyPerUnit * 100) / 100,
        creditsPerUnit: Math.round(creditsPerUnit * 10) / 10,
    };
}

function getPrice(resourceType, context) {
    if (context && context.prices && context.prices[resourceType] !== undefined) {
        const p = context.prices[resourceType];
        return typeof p === "number" && p > 0 ? p : null;
    }
    const snap = (context && context.marketSnapshot) || (market && typeof market.snapshot === "function" ? market.snapshot() : null);
    if (snap && snap.resources && snap.resources[resourceType] !== undefined) {
        const r = snap.resources[resourceType];
        if (typeof r === "number") return r > 0 ? r : null;
        if (r && typeof r === "object") {
            if (typeof r.fairPrice === "number" && r.fairPrice > 0) return r.fairPrice;
            if (typeof r.sellPrice === "number" && r.sellPrice > 0) return r.sellPrice;
            if (typeof r.buyPrice === "number" && r.buyPrice > 0) return r.buyPrice;
            if (typeof r.currentSell === "number" && r.currentSell > 0) return r.currentSell;
            if (typeof r.currentBuy === "number" && r.currentBuy > 0) return r.currentBuy;
            if (typeof r.price === "number" && r.price > 0) return r.price;
        }
    }
    if (market && typeof market.marketPrice === "function") {
        try {
            const mp = market.marketPrice(resourceType);
            if (mp) {
                if (typeof mp.fairPrice === "number" && mp.fairPrice > 0) return mp.fairPrice;
                if (typeof mp.sellPrice === "number" && mp.sellPrice > 0) return mp.sellPrice;
                if (typeof mp.buyPrice === "number" && mp.buyPrice > 0) return mp.buyPrice;
            }
        } catch (_) {}
    }
    return null;
}

function parseRoomCoord(roomName) {
    if (typeof roomName !== "string") return null;
    const match = roomName.match(/^([WE])(\d+)([NS])(\d+)$/);
    if (!match) return null;
    let x = parseInt(match[2], 10);
    let y = parseInt(match[4], 10);
    if (match[1] === "W") x = -x - 1;
    if (match[3] === "S") y = -y - 1;
    return { x, y };
}

function linearDistance(roomA, roomB) {
    if (!roomA || !roomB) return 999;
    if (typeof Game !== "undefined" && Game.map && typeof Game.map.getRoomLinearDistance === "function") {
        return Game.map.getRoomLinearDistance(roomA, roomB);
    }
    const a = parseRoomCoord(roomA);
    const b = parseRoomCoord(roomB);
    if (!a || !b) return 999;
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

function findNearestBase(pos, kind, context) {
    if (!pos || !pos.roomName) return null;
    const targetRoom = pos.roomName;
    const maxDist = (context && context.maxDistance !== undefined) ? context.maxDistance : config.get("highway.maxDistance", 4);

    let candidateRooms = [];
    if (context && context.homeRooms) {
        candidateRooms = context.homeRooms;
    } else if (context && context.homeRoom) {
        candidateRooms = [context.homeRoom];
    } else if (typeof Game !== "undefined") {
        if (Array.isArray(Game.myRooms) && Game.myRooms.length > 0) {
            candidateRooms = Game.myRooms;
        } else if (Game.rooms) {
            candidateRooms = Object.keys(Game.rooms).map((k) => Game.rooms[k]).filter((r) => r.controller && r.controller.my);
        }
    }

    let best = null;
    let bestDist = Infinity;

    for (let i = 0; i < candidateRooms.length; i++) {
        const item = candidateRooms[i];
        if (!item) continue;
        const roomName = typeof item === "string" ? item : (item.name || (item.pos && item.pos.roomName));
        if (!roomName) continue;
        const r = typeof item === "object" ? item : (typeof Game !== "undefined" && Game.rooms ? Game.rooms[roomName] : null);
        if (!r) continue;

        // Eligibility: must have storage and terminal
        const hasStorage = Boolean(r.storage || (r.structures && r.structures.some((s) => s.structureType === (global.STRUCTURE_STORAGE || "storage"))));
        const hasTerminal = Boolean(r.terminal || (r.structures && r.structures.some((s) => s.structureType === (global.STRUCTURE_TERMINAL || "terminal"))));

        if (!hasStorage || !hasTerminal) continue;

        // If kind is powerBank, must have powerSpawn
        if (kind === "powerBank") {
            let hasPowerSpawn = false;
            if (r.powerSpawn) {
                hasPowerSpawn = true;
            } else if (roomCache && typeof roomCache.structuresByType === "function") {
                const psList = roomCache.structuresByType(r, global.STRUCTURE_POWER_SPAWN || "powerSpawn");
                if (psList && psList.length > 0) hasPowerSpawn = true;
            } else if (r.structures && Array.isArray(r.structures)) {
                hasPowerSpawn = r.structures.some((s) => s.structureType === (global.STRUCTURE_POWER_SPAWN || "powerSpawn"));
            } else if (typeof r.find === "function") {
                const found = r.find(global.FIND_MY_STRUCTURES || 100, {
                    filter: (s) => s.structureType === (global.STRUCTURE_POWER_SPAWN || "powerSpawn"),
                });
                if (found && found.length > 0) hasPowerSpawn = true;
            }
            if (!hasPowerSpawn) continue;
        }

        const dist = linearDistance(roomName, targetRoom);
        if (dist <= maxDist && dist < bestDist) {
            bestDist = dist;
            best = { room: r, name: roomName, distance: dist };
        }
    }

    return best;
}

// Power Bank combat squad sizing
// 16 ATTACK + 16 MOVE + 18 TOUGH attacker (480 DPS, 240 reflected)
// 25 HEAL + 25 MOVE healer (300 adjacent heal, providing healMargin 1.25 over reflection)
function sizePowerBankCombat(source, distance, context) {
    const hits = source.hits || global.POWER_BANK_HITS || 2000000;
    const healMargin = (context && context.healMargin !== undefined) ? context.healMargin : Number(config.get("highway.powerBanks.healMargin", 1.25));

    // Ratio = 1.25 (equilibrium) * healMargin = 1.5625
    const effectiveHealRatio = 1.25 * healMargin;
    const attackParts = 16;
    const healParts = Math.ceil(attackParts * effectiveHealRatio); // 25
    const movePartsAttacker = 16;
    const toughPartsAttacker = 18;
    const movePartsHealer = healParts; // 25

    const attackerCost = attackParts * BODYPART_COST.attack + movePartsAttacker * BODYPART_COST.move + toughPartsAttacker * BODYPART_COST.tough; // 2260
    const healerCost = healParts * BODYPART_COST.heal + movePartsHealer * BODYPART_COST.move; // 7500
    const duoCost = attackerCost + healerCost; // 9760

    const attackDps = attackParts * 30; // 480
    const reflectedDps = attackDps * 0.5; // 240
    const healDps = healParts * 12; // 300
    const actualMargin = reflectedDps > 0 ? (healDps - reflectedDps) / reflectedDps : 0; // 0.25 (25% margin)

    // Pairs limited by free adjacent walkable tiles (up to 4 duos max)
    const freeTiles = Math.max(0, source.freeTiles !== undefined ? source.freeTiles : 4);
    const maxPairs = (context && context.maxPairs !== undefined) ? context.maxPairs : 4;
    const pairs = Math.min(maxPairs, freeTiles);

    const reasons = [];
    if (pairs <= 0) {
        reasons.push("no-free-tiles");
        return {
            viable: false,
            reasons,
            pairs: 0,
            healMargin,
            effectiveHealRatio,
            actualMargin,
            attackerCost,
            healerCost,
            duoCost,
            totalDps: 0,
            killTicks: Infinity,
            spawnTicks: 0,
            travelTicks: distance * 50,
            totalTicks: Infinity,
            combatEnergy: 0,
        };
    }

    const totalDps = pairs * attackDps;
    const killTicks = Math.ceil(hits / totalDps);
    const spawnTicks = 150; // 50-part creep spawn duration
    const travelTicks = distance * 50;
    const totalTicks = spawnTicks + travelTicks + killTicks;
    const creepLifeTime = global.CREEP_LIFE_TIME || 1500;

    let viable = true;
    if (killTicks > creepLifeTime) {
        viable = false;
        reasons.push("kill-time-exceeds-lifetime");
    }

    const ticksToDecay = source.ticksToDecay || 0;
    if (ticksToDecay > 0 && totalTicks > ticksToDecay) {
        viable = false;
        reasons.push("insufficient-time-to-decay");
    }

    const combatEnergy = pairs * duoCost;

    return {
        viable,
        reasons,
        pairs,
        healMargin,
        effectiveHealRatio,
        actualMargin,
        attackerCost,
        healerCost,
        duoCost,
        totalDps,
        killTicks,
        spawnTicks,
        travelTicks,
        totalTicks,
        combatEnergy,
    };
}

// Pure verification helper to confirm whether heal margin is maintained
function isHealMarginMaintained(attackParts, healParts, healMargin) {
    if (healMargin === undefined) healMargin = 1.25;
    const reflectedDps = attackParts * 30 * 0.5;
    const healDps = healParts * 12;
    const requiredHealDps = reflectedDps * healMargin;
    return healDps >= requiredHealDps;
}

// Sizing haulers for cargo
function sizeHaulers(amount, distance, totalDps, context) {
    const carryCapacity = global.CARRY_CAPACITY || 50;
    const haulerCarry = 25;
    const haulerMove = 25;
    const haulerCapacity = haulerCarry * carryCapacity; // 1250
    const haulerCost = haulerCarry * BODYPART_COST.carry + haulerMove * BODYPART_COST.move; // 2500
    const haulersCount = Math.max(1, Math.ceil((amount || 0) / haulerCapacity));
    const totalCarryParts = haulersCount * haulerCarry;
    const haulerEnergy = haulersCount * haulerCost;

    const travelTicks = distance * 50;
    const spawnTicks = 150;
    const leadTicks = spawnTicks + travelTicks + 30; // buffer before kill
    const hitsTrigger = (totalDps || 0) * leadTicks;

    return {
        haulersCount,
        haulerCapacity,
        totalCarryParts,
        haulerEnergy,
        leadTicks,
        hitsTrigger,
    };
}

// Modeling deposit exhaustion and harvester output
// Harvester: 25 WORK, 5 CARRY, 15 MOVE (45 parts, 3500 energy, 0 HEAL)
function modelDepositExhaustion(source, distance, context) {
    const maxCooldown = (context && context.maxCooldown !== undefined) ? context.maxCooldown : Number(config.get("highway.deposits.maxCooldown", 100));
    const initialCooldown = source.cooldown !== undefined ? source.cooldown : (source.totalHarvested ? cooldownAt(source.totalHarvested) : 0);
    const reasons = [];

    if (initialCooldown >= maxCooldown) {
        reasons.push("cooldown-exhausted");
        return {
            viable: false,
            reasons,
            yield: 0,
            cycles: 0,
            initialCooldown,
            finalCooldown: initialCooldown,
            harvesterEnergy: 3500,
            haulerEnergy: 0,
            totalEnergy: 3500,
            haulers: 0,
        };
    }

    const workParts = 25;
    const carryParts = 5;
    const moveParts = 15;
    const harvesterEnergy = workParts * BODYPART_COST.work + carryParts * BODYPART_COST.carry + moveParts * BODYPART_COST.move; // 3500

    const creepLifeTime = global.CREEP_LIFE_TIME || 1500;
    const travelTicks = distance * 50;
    const workingTicks = Math.max(0, creepLifeTime - 2 * travelTicks);

    const ticksToDecay = source.ticksToDecay || workingTicks;
    if (source.ticksToDecay && source.ticksToDecay <= travelTicks) {
        reasons.push("insufficient-time-to-decay");
        return {
            viable: false,
            reasons,
            yield: 0,
            cycles: 0,
            initialCooldown,
            finalCooldown: initialCooldown,
            harvesterEnergy,
            haulerEnergy: 0,
            totalEnergy: harvesterEnergy,
            haulers: 0,
        };
    }

    let ticksLeft = Math.min(workingTicks, ticksToDecay);
    let totalHarvested = source.totalHarvested !== undefined ? source.totalHarvested : harvestedFromCooldown(initialCooldown);
    let cd = initialCooldown;
    let yieldUnits = 0;
    let cycles = 0;

    while (ticksLeft >= 1 && cd < maxCooldown) {
        yieldUnits += workParts * 1;
        totalHarvested += workParts * 1;
        cd = cooldownAt(totalHarvested);
        ticksLeft -= (1 + cd);
        cycles++;
    }

    const haulers = Math.max(1, Math.ceil(yieldUnits / 1250));
    const haulerEnergy = haulers * 2500;
    const totalEnergy = harvesterEnergy + haulerEnergy;

    return {
        viable: yieldUnits > 0,
        reasons,
        yield: yieldUnits,
        cycles,
        initialCooldown,
        finalCooldown: cd,
        harvesterEnergy,
        haulerEnergy,
        totalEnergy,
        haulers,
    };
}

// Threat assessment and arrive-late rule
function assessThreat(source, distance, combatOrHarvesterPlan, context) {
    const reasons = [];
    let threat = false;

    // 1. Home room under attack (Principle §9)
    if (context && context.defenseActive) {
        threat = true;
        reasons.push("home-defense-active");
    }

    // 2. CPU Bucket critical
    const bucket = (context && context.bucket !== undefined) ? context.bucket : (typeof Game !== "undefined" && Game.cpu ? Game.cpu.bucket : 10000);
    if (bucket < 1000) {
        threat = true;
        reasons.push("bucket-critical");
    }

    // 3. Rival presence assessment
    const rival = source.rival;
    if (rival && rival.present) {
        const attackParts = (rival.parts && rival.parts.attack) || 0;
        const healParts = (rival.parts && rival.parts.heal) || 0;
        const carryParts = (rival.parts && rival.parts.carry) || 0;
        const workParts = (rival.parts && rival.parts.work) || 0;

        if (source.kind === "powerBank") {
            if (attackParts > 0 || healParts > 0) {
                const rivalDps = attackParts * 30;
                const hits = source.hits || 2000000;
                const rivalKillTicks = rivalDps > 0 ? Math.ceil(hits / rivalDps) : 999999;
                const ourArrival = 150 + distance * 50;
                const safetyMargin = (context && context.safetyMarginTicks !== undefined) ? context.safetyMarginTicks : Number(config.get("highway.safetyMarginTicks", 100));

                if (ourArrival >= rivalKillTicks - safetyMargin) {
                    threat = true;
                    reasons.push("refused:arrive-late");
                } else {
                    threat = true;
                    reasons.push("refused:rival-present");
                }
            } else if (carryParts > 0) {
                // Hostile carry near bank
                threat = true;
                reasons.push("refused:arrive-late");
            }
        } else if (source.kind === "deposit") {
            if (workParts > 0) {
                threat = true;
                reasons.push("refused:rival-mining");
            } else if (attackParts > 0 || healParts > 0) {
                threat = true;
                reasons.push("refused:rival-present");
            } else if (carryParts > 0) {
                threat = true;
                reasons.push("refused:rival-in-corridor");
            }
        }
    }

    return {
        threat,
        reasons,
    };
}

// Economic valuation in credits
function evaluateEconomics(source, distance, plan, haulerPlan, context) {
    const energyPrice = getPrice(global.RESOURCE_ENERGY || "energy", context);
    if (energyPrice === null || energyPrice <= 0) {
        return {
            decision: "unknown",
            reasons: ["price-unknown:energy"],
            costCredits: 0,
            valueCredits: 0,
            creditsPerUnit: 0,
            marketPrice: null,
            paybackDays: null,
            roi: null,
        };
    }

    const totalEnergy = (plan.combatEnergy || 0) + (plan.harvesterEnergy || 0) + (haulerPlan.haulerEnergy || 0);
    const cpuCredits = (context && context.cpuCredits !== undefined) ? context.cpuCredits : config.get("highway.cpuCredits", config.get("stats.flows.roi.cpuCredits", null));
    const cpuCostCredits = (typeof cpuCredits === "number" && cpuCredits > 0) ? 10 * cpuCredits : 0;
    const costCredits = Math.round(totalEnergy * energyPrice + cpuCostCredits);

    if (source.kind === "powerBank") {
        const amount = source.amount || 0;
        const minPower = (context && context.minPower !== undefined) ? context.minPower : Number(config.get("highway.powerBanks.minPower", 3000));
        if (amount < minPower) {
            return {
                decision: "no-go",
                reasons: ["low-yield"],
                costCredits,
                valueCredits: 0,
                creditsPerUnit: 0,
                marketPrice: null,
                paybackDays: null,
                roi: null,
            };
        }

        const creditsPerUnit = amount > 0 ? Math.round((costCredits / amount) * 100) / 100 : 0;
        const powerEcon = (context && context.powerEconomics) || powerEconomics;
        let econVerdict = null;
        if (powerEcon && typeof powerEcon.evaluate === "function") {
            try {
                econVerdict = powerEcon.evaluate({ powerPrice: creditsPerUnit });
            } catch (e) {
                econVerdict = { status: "unknown", reason: "power-econ-error" };
            }
        }

        const marketPowerPrice = getPrice(global.RESOURCE_POWER || "power", context);
        const valueCredits = marketPowerPrice ? Math.round(amount * marketPowerPrice) : Math.round(amount * creditsPerUnit);
        const roi = (costCredits > 0 && marketPowerPrice) ? Math.round(((valueCredits - costCredits) / costCredits) * 100) / 100 : 0;
        const paybackDays = (econVerdict && Number.isFinite(econVerdict.paybackDays)) ? Math.round(econVerdict.paybackDays * 10) / 10 : null;

        if (!econVerdict || econVerdict.status === "unknown") {
            return {
                decision: "unknown",
                reasons: [(econVerdict && econVerdict.reason) || "power-economics-unknown"],
                costCredits,
                valueCredits,
                creditsPerUnit,
                marketPrice: marketPowerPrice,
                paybackDays,
                roi,
            };
        }

        if (econVerdict.status === "hold") {
            return {
                decision: "no-go",
                reasons: [econVerdict.reason || "payback-too-long"],
                costCredits,
                valueCredits,
                creditsPerUnit,
                marketPrice: marketPowerPrice,
                paybackDays,
                roi,
            };
        }

        return {
            decision: "go",
            reasons: [],
            costCredits,
            valueCredits,
            creditsPerUnit,
            marketPrice: marketPowerPrice,
            paybackDays,
            roi,
        };
    }

    if (source.kind === "deposit") {
        const resource = source.resource;
        const resourcePrice = getPrice(resource, context);
        if (resourcePrice === null || resourcePrice <= 0) {
            return {
                decision: "unknown",
                reasons: ["price-unknown:" + resource],
                costCredits,
                valueCredits: 0,
                creditsPerUnit: 0,
                marketPrice: null,
                paybackDays: null,
                roi: null,
            };
        }

        const yieldUnits = plan.yield || 0;
        if (yieldUnits <= 0) {
            return {
                decision: "no-go",
                reasons: ["low-yield"],
                costCredits,
                valueCredits: 0,
                creditsPerUnit: 0,
                marketPrice: resourcePrice,
                paybackDays: null,
                roi: null,
            };
        }

        const valueCredits = Math.round(yieldUnits * resourcePrice);
        const creditsPerUnit = Math.round((costCredits / yieldUnits) * 100) / 100;
        const roi = Math.round(((valueCredits - costCredits) / costCredits) * 100) / 100;
        const minProfitMargin = (context && context.minProfitMargin !== undefined) ? context.minProfitMargin : Number(config.get("highway.deposits.minProfitMargin", 1.20));

        if (costCredits > 0 && (valueCredits / costCredits) < minProfitMargin) {
            return {
                decision: "no-go",
                reasons: ["unprofitable"],
                costCredits,
                valueCredits,
                creditsPerUnit,
                marketPrice: resourcePrice,
                paybackDays: null,
                roi,
            };
        }

        return {
            decision: "go",
            reasons: [],
            costCredits,
            valueCredits,
            creditsPerUnit,
            marketPrice: resourcePrice,
            paybackDays: null,
            roi,
        };
    }

    return {
        decision: "no-go",
        reasons: ["unsupported-kind"],
        costCredits,
        valueCredits: 0,
        creditsPerUnit: 0,
        marketPrice: null,
        paybackDays: null,
        roi: null,
    };
}

// Candidate scoring
function scoreCandidate(source, distance, plan, econ, context) {
    if (econ && econ.decision === "no-go") return 0;
    const amount = source.amount || (plan && plan.yield) || 1000;
    const dist = Math.max(1, distance || 1);
    const freeTiles = Math.max(1, source.freeTiles || 1);
    const totalTicks = (plan && plan.totalTicks) || (plan && plan.cycles ? plan.cycles * 30 : 1000);
    const ticksToDecay = Math.max(1, source.ticksToDecay || 5000);
    const headroomRatio = Math.max(0.1, (ticksToDecay - totalTicks) / ticksToDecay);

    let score = (amount / dist) * (freeTiles / 4) * headroomRatio;
    if (econ && econ.decision === "unknown") score *= 0.5;
    if (source.rival && source.rival.present) score *= 0.1;

    return Math.round(score * 100) / 100;
}

// Master candidate planning and decision function
function planCandidate(source, context) {
    if (!source || !source.id) return null;
    const kind = source.kind;
    const pos = source.pos || { roomName: source.room || "" };
    const room = pos.roomName;
    const allReasons = [];

    // 1. Base finding
    const base = findNearestBase(pos, kind, context);
    if (!base) {
        allReasons.push("no-eligible-base");
        return {
            id: source.id,
            kind,
            resource: source.resource,
            room,
            amount: source.amount || 0,
            decision: "no-go",
            reasons: allReasons,
            costCredits: 0,
            valueCredits: 0,
            creditsPerUnit: 0,
            marketPrice: null,
            paybackDays: null,
            roi: null,
            killTicks: 0,
            pairs: 0,
            haulers: 0,
            rival: Boolean(source.rival && source.rival.present),
            score: 0,
            distance: 999,
            homeRoom: null,
            plan: {},
        };
    }

    const distance = base.distance;
    const homeRoom = base.name;

    // Check if home room under defense
    const threatCheck = assessThreat(source, distance, null, Object.assign({}, context, {
        defenseActive: context && context.defenseActive ? true : (base.room && base.room.memory && base.room.memory.defenseActive),
    }));

    // 2. Physical & combat sizing
    let sizing = null;
    let haulerSizing = null;

    if (kind === "powerBank") {
        sizing = sizePowerBankCombat(source, distance, context);
        haulerSizing = sizeHaulers(source.amount || 0, distance, sizing.totalDps, context);
    } else if (kind === "deposit") {
        sizing = modelDepositExhaustion(source, distance, context);
        haulerSizing = {
            haulersCount: sizing.haulers || 0,
            haulerEnergy: sizing.haulerEnergy || 0,
            totalCarryParts: (sizing.haulers || 0) * 25,
            leadTicks: 0,
            hitsTrigger: 0,
        };
    } else {
        return null;
    }

    if (!sizing.viable && sizing.reasons) {
        for (let i = 0; i < sizing.reasons.length; i++) allReasons.push(sizing.reasons[i]);
    }
    if (threatCheck.threat && threatCheck.reasons) {
        for (let i = 0; i < threatCheck.reasons.length; i++) allReasons.push(threatCheck.reasons[i]);
    }

    // 3. Economic valuation
    const econ = evaluateEconomics(source, distance, sizing, haulerSizing, context);
    if (econ.reasons) {
        for (let i = 0; i < econ.reasons.length; i++) allReasons.push(econ.reasons[i]);
    }

    // 4. Decision resolution
    let finalDecision = "go";
    const hasUnknown = allReasons.some((r) => r.indexOf("price-unknown:") === 0 || r === "power-economics-unknown");
    const hasRejections = allReasons.some((r) => r !== "power-economics-unknown" && r.indexOf("price-unknown:") !== 0);

    if (hasUnknown) {
        finalDecision = "unknown";
    } else if (hasRejections || econ.decision === "no-go" || !sizing.viable || threatCheck.threat) {
        finalDecision = "no-go";
    } else {
        finalDecision = "go";
    }

    const score = scoreCandidate(source, distance, sizing, econ, context);
    const amount = source.amount || sizing.yield || 0;

    return {
        id: source.id,
        kind,
        resource: source.resource,
        room,
        amount,
        decision: finalDecision,
        reasons: allReasons,
        costCredits: econ.costCredits,
        valueCredits: econ.valueCredits,
        creditsPerUnit: econ.creditsPerUnit,
        marketPrice: econ.marketPrice,
        paybackDays: econ.paybackDays,
        roi: econ.roi,
        killTicks: sizing.killTicks || 0,
        pairs: sizing.pairs || 0,
        haulers: haulerSizing.haulersCount || 0,
        rival: Boolean(source.rival && source.rival.present),
        score,
        distance,
        homeRoom,
        plan: {
            pairs: sizing.pairs || 0,
            haulers: haulerSizing.haulersCount || 0,
            killTicks: sizing.killTicks || 0,
            totalTicks: sizing.totalTicks || 0,
            dps: sizing.totalDps || 0,
            combatEnergy: sizing.combatEnergy || 0,
            harvesterEnergy: sizing.harvesterEnergy || 0,
            haulerEnergy: haulerSizing.haulerEnergy || 0,
            costCredits: econ.costCredits,
            valueCredits: econ.valueCredits,
            creditsPerUnit: econ.creditsPerUnit,
            marketPrice: econ.marketPrice,
            paybackDays: econ.paybackDays,
            roi: econ.roi,
        },
    };
}

module.exports = {
    cooldownAt,
    harvestedFromCooldown,
    yieldTableEntry,
    getPrice,
    findNearestBase,
    sizePowerBankCombat,
    isHealMarginMaintained,
    sizeHaulers,
    modelDepositExhaustion,
    assessThreat,
    evaluateEconomics,
    scoreCandidate,
    planCandidate,
};
