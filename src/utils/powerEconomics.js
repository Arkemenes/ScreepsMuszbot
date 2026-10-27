"use strict";
// ROADMAP 0150 T1 (ARK-137): is processing power into GPL still paying back fast enough?
//
// Cost of a GPL point = 1 power (its market bid: what selling it would fetch) + POWER_SPAWN_ENERGY_RATIO
// (50) energy at fairPrice. Points still needed: to power.targetLevel (3, the first useful operator:
// GENERATE_OPS + OPERATE_LAB) while below it, else to the next level - a milestone, never a cap.
// Benefit per day of one more operator level (OPERATE_LAB on power.operatedLabs labs): extra units
// per reaction (POWER_INFO OPERATE_LAB level 1, +2) x reactions per lab per tick observed by the
// labReport x the best running reaction's live margin (product - both inputs, fairPrice) x
// power.ticksPerDay. payback = cost / benefit; processing goes on while payback <= power.maxPaybackDays
// (user decision 2026-10-21: up to 90 days). Quadratic GPL costs make the payback grow level by
// level, so processing stops by itself when it no longer pays.
// Missing DATA gives "unknown" and processing CONTINUES (user decision 2026-10-21); the reason says
// which data: no-lab-data (no output lab / labReport), no-reaction (labs but no registered reaction),
// no-lab-throughput (margin > 0 but no reaction observed yet), price-unknown:<resource>. A proven
// non-positive gain (every priced reaction has margin <= 0) is a real verdict, "hold" with reason
// no-profitable-reaction: it must not authorize spending (ROADMAP 0210, 0150 spec). A supply
// shortfall (resourceTiers.supplyShortfall) always pauses processing.
// Heap cache: power.checkTicks, or power.unknownRecheckTicks while the verdict is "unknown".
// ROADMAP 0210: evaluate({ powerPrice }) re-runs the same payback with the REAL unit cost of a
// purchase (ask + freight energy, utils/powerPurchase) instead of the bid.
const config = require("./config");
const market = require("./market");
const resourceTiers = require("./resourceTiers");
const labReactions = require("./labReactions");
const roomCache = require("./roomCache");

let cache = null; // { tick, verdict }

function fair(resources, type) {
    const r = resources && resources[type];
    return r && r.fairPrice > 0 ? r.fairPrice : null;
}

function bid(resources, type) {
    const r = resources && resources[type];
    return r && r.buyPrice > 0 ? r.buyPrice : fair(resources, type);
}

function totalFor(level) {
    const mult = typeof POWER_LEVEL_MULTIPLY === "number" ? POWER_LEVEL_MULTIPLY : 1000;
    const pow = typeof POWER_LEVEL_POW === "number" ? POWER_LEVEL_POW : 2;
    return mult * Math.pow(level, pow);
}

// best (room, reaction) margin and reactions per output lab per tick, from the labReport.
// Returns { best } when a reaction has a positive value, else { reason, status } saying why not:
// missing data is "unknown", a proven non-positive margin is "hold".
function labEvidence(resources) {
    let best = null, labRooms = 0, reactions = 0, missing = null, idle = false;
    for (const room of Game.myRooms || []) {
        const s = require("./labReport").summary(room.name);
        if (!s || !(s.outputLabs > 0)) continue;
        labRooms++;
        const base = typeof LAB_REACTION_AMOUNT === "number" ? LAB_REACTION_AMOUNT : 5;
        const perTick = s.confirmedPerTick > 0 ? s.confirmedPerTick : s.amountPerTick;
        const reactionsPerLab = perTick / base / s.outputLabs;
        for (const r of labReactions.list(room.name)) {
            reactions++;
            const p = fair(resources, r.product), a = fair(resources, r.a), b = fair(resources, r.b);
            if (p === null || a === null || b === null) {
                if (missing === null) missing = p === null ? r.product : a === null ? r.a : r.b;
                continue;
            }
            const margin = p - a - b;
            if (!(reactionsPerLab > 0)) { if (margin > 0) idle = true; continue; }
            const value = margin * reactionsPerLab;
            if (!best || value > best.value) best = { room: room.name, product: r.product, margin, reactionsPerLab, value };
        }
    }
    if (best && best.value > 0) return { best };
    if (!labRooms) return { status: "unknown", reason: "no-lab-data" };
    if (!reactions) return { status: "unknown", reason: "no-reaction" };
    if (missing !== null) return { status: "unknown", reason: "price-unknown:" + missing };
    if (idle) return { status: "unknown", reason: "no-lab-throughput" };
    return { status: "hold", reason: "no-profitable-reaction" };
}

function evaluate(options) {
    const gpl = Game.gpl || {};
    const snap = market.snapshot();
    const resources = snap && snap.resources;
    const out = { level: gpl.level, progress: gpl.progress, progressTotal: gpl.progressTotal };
    const override = options && options.powerPrice > 0 ? options.powerPrice : null;
    const powerValue = override !== null ? override : bid(resources, RESOURCE_POWER), energyValue = fair(resources, RESOURCE_ENERGY);
    if (powerValue === null || energyValue === null || !Number.isFinite(gpl.level)) return Object.assign(out, { status: "unknown", reason: "price-or-gpl-unknown" });
    const ratio = typeof POWER_SPAWN_ENERGY_RATIO === "number" ? POWER_SPAWN_ENERGY_RATIO : 50;
    const pointCost = powerValue + ratio * energyValue;
    const target = Math.max(gpl.level + 1, Number(config.get("power.targetLevel", 3)));
    // progress is measured from the current level's start: total processed = totalFor(level) + progress
    const processed = totalFor(gpl.level) + (gpl.progress || 0);
    const points = Math.max(0, totalFor(target) - processed);
    const evidence = labEvidence(resources);
    if (!evidence.best) return Object.assign(out, { status: evidence.status, reason: evidence.reason, pointCost, points, target });
    const lab = evidence.best;
    const info = typeof POWER_INFO !== "undefined" && typeof PWR_OPERATE_LAB !== "undefined" ? POWER_INFO[PWR_OPERATE_LAB] : null;
    const extra = info && Array.isArray(info.effect) ? info.effect[0] : 2;
    const benefitPerDay = extra * Number(config.get("power.operatedLabs", 2)) * lab.value * Number(config.get("power.ticksPerDay", 25000));
    // below the milestone the levels carry no benefit of their own: the whole path pays back as one
    const cost = points * pointCost;
    const paybackDays = cost / benefitPerDay;
    const max = Number(config.get("power.maxPaybackDays", 90));
    return Object.assign(out, { status: paybackDays <= max ? "process" : "hold", reason: paybackDays <= max ? "pays-back" : "payback-too-long",
        target, points, pointCost, cost, benefitPerDay, paybackDays, best: lab.product + "@" + lab.room, margin: lab.margin });
}

function verdict() {
    const every = cache && cache.verdict.status === "unknown"
        ? Math.min(Number(config.get("power.checkTicks", 500)), Number(config.get("power.unknownRecheckTicks", 100)))
        : Number(config.get("power.checkTicks", 500));
    if (!cache || Game.time - cache.tick >= every || Game.time < cache.tick) {
        let v;
        try { v = evaluate(); } catch (e) { v = { status: "unknown", reason: "error:" + (e && e.message) }; }
        if (!cache || cache.verdict.status !== v.status || cache.verdict.reason !== v.reason && v.status !== "process") console.log("[power] " + line(v));
        cache = { tick: Game.time, verdict: v };
    }
    return cache.verdict;
}

// may this room's power spawn be fed / process now?
function allows(room) {
    if (config.get("power.economicGate", true) === false) return true;
    if (room && resourceTiers.supplyShortfall(room)) return false;
    return verdict().status !== "hold"; // unknown keeps processing (user decision 2026-10-21)
}

function line(v) {
    if (v.status === "unknown") return "GPL " + v.level + ": " + v.reason + " - processamento segue";
    if (!Number.isFinite(v.paybackDays)) return "GPL " + v.level + ": " + v.reason + " - pausa";
    return "GPL " + v.level + " → " + v.target + ": " + Math.round(v.points) + " power × " + Math.round(v.pointCost) + " cr = " +
        Math.round(v.cost / 1e6 * 10) / 10 + "M cr; benefício ~" + Math.round(v.benefitPerDay) + " cr/dia (" + v.best + ", margem " +
        Math.round(v.margin) + "); payback " + Math.round(v.paybackDays) + " dias → " + (v.status === "process" ? "processa" : "pausa");
}

function summary() {
    const v = verdict();
    const round = (x) => (Number.isFinite(x) ? Math.round(x) : null);
    return { status: v.status, reason: v.reason, target: v.target === undefined ? null : v.target, points: round(v.points),
        paybackDays: Number.isFinite(v.paybackDays) ? Math.round(v.paybackDays * 10) / 10 : null, benefitPerDay: round(v.benefitPerDay),
        cost: round(v.cost) };
}

function reset() { cache = null; }

function powerIn(structure) { return structure && structure.store && structure.store[RESOURCE_POWER] || 0; }

// ROADMAP 0210: power that is going to feed the GPL - the points left to power.targetLevel, less what every
// power spawn already holds - is not surplus. resourcePolicy.commitments() adds it, so every seller
// (swingTrade, marketFlip, listings, manual sells) leaves it alone, whoever bought it. Live GPL, no cache.
// The deficit is global: it is reserved ONCE across the power-spawn rooms, never per room. Rooms are filled in
// order of their power stock (biggest first, name breaks ties), each up to what it holds; what no room holds
// yet (still to be bought or in flight) goes to the first room, where the purchase arrives.
function reserved(room) {
    const gpl = Game.gpl || {};
    const goal = Number(config.get("power.targetLevel", 3));
    if (!room || typeof room.find !== "function" || !Number.isFinite(gpl.level) || gpl.level >= goal) return 0;
    if (config.get("powerSpawn.enabled", true) === false) return 0;
    const rooms = [];
    let loaded = 0;
    const take = (candidate) => {
        const spawns = roomCache.structuresByType(candidate, STRUCTURE_POWER_SPAWN);
        if (!spawns.length) return false;
        for (let i = 0; i < spawns.length; i++) loaded += powerIn(spawns[i]);
        rooms.push({ name: candidate.name, stock: powerIn(candidate.storage) + powerIn(candidate.terminal) });
        return true;
    };
    for (const other of Game.myRooms || []) {
        if (other && other !== room && other.name !== room.name && typeof other.find === "function") take(other);
    }
    if (!take(room)) return 0; // the room being asked about always counts, even when it is not in Game.myRooms
    rooms.sort((a, b) => b.stock - a.stock || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    let left = Math.max(0, Math.ceil(totalFor(goal) - totalFor(gpl.level) - (gpl.progress || 0)) - loaded);
    let mine = 0;
    for (let i = 0; i < rooms.length; i++) {
        const share = Math.min(left, rooms[i].stock);
        left -= share;
        if (rooms[i].name === room.name) mine = share;
    }
    // `left` is the part of the deficit no room holds yet
    return rooms[0].name === room.name ? mine + left : mine;
}

global.powerEconomics = () => line(verdict());

module.exports = { evaluate, verdict, allows, summary, reserved, reset };
