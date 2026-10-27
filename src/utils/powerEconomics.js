"use strict";
// ROADMAP 0150 T1 (ARK-137): is processing power into GPL still paying back fast enough?
//
// Cost of a GPL point = 1 power (its market bid: what selling it would fetch) + POWER_SPAWN_ENERGY_RATIO
// (50) energy at fairPrice. Points still needed: to power.targetLevel (3, the first useful operator:
// GENERATE_OPS + OPERATE_LAB) while below it, else to the next level - a milestone, never a cap.
// Benefit per day of one more operator level (OPERATE_LAB on power.operatedLabs labs): extra units
// per reaction (POWER_INFO OPERATE_LAB level 1, +2) x reactions per lab per tick observed by the
// labReport over the WHOLE window (labs idle between jobs lower it) x the live margin (product - both
// inputs, fairPrice) x power.ticksPerDay. The margin comes
// from what the labs actually produced over the labReport window (production-weighted average over the
// confirmed products, source "history"), not only from the reaction registered now: reactions exist only
// while a chain step runs, so labs between jobs would otherwise read as no-reaction. A room with no
// history falls back to its registered reactions (source "registered"); a room WITH history never does.
// A product made but not priced (listed in `excluded`) makes the history unknown: its margin may be
// negative, so it cannot authorize spending. payback = cost / benefit; processing goes on while payback <= power.maxPaybackDays
// (user decision 2026-10-21: up to 90 days). Quadratic GPL costs make the payback grow level by
// level, so processing stops by itself when it no longer pays.
// Missing DATA gives "unknown" and processing CONTINUES (user decision 2026-10-21); the reason says
// which data: no-lab-data (no output lab / labReport), no-reaction (labs but neither production history nor a registered reaction),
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

let recipeIndex = null; // heap: product -> [a, b] from REACTIONS, built once per tick it is asked
let recipeTick = -1;

function recipeOf(product) {
    if (typeof REACTIONS === "undefined") return null;
    if (!recipeIndex || recipeTick !== Game.time) {
        recipeIndex = {};
        recipeTick = Game.time;
        for (const a of Object.keys(REACTIONS)) {
            for (const b of Object.keys(REACTIONS[a])) {
                if (!recipeIndex[REACTIONS[a][b]]) recipeIndex[REACTIONS[a][b]] = [a, b];
            }
        }
    }
    return recipeIndex[product] || null;
}

// output labs that share a room's production: the labs a running reaction assigns (summary.outputLabsRunning),
// NOT summary.outputLabs, which is averaged over the whole window including the ticks between jobs. Dividing
// the window's production by the latter would cancel the idle time out of the rate (6 labs busy 20 of 1000
// ticks would read 0.05 reactions/lab/tick instead of 0.001). Epochs without the gap counters only have
// outputLabs, which is then the best known count.
function labCount(s) {
    return s.outputLabsRunning > 0 ? Math.max(s.outputLabsRunning, s.outputLabs) : s.outputLabs;
}

// ROADMAP 0210: what a room's labs really produced over the labReport window, valued at the fair prices:
// the production-weighted average margin (product - both reagents) of the confirmed products, times the
// window-wide rate (production / LAB_REACTION_AMOUNT / labs / window ticks, so idle time between jobs
// lowers it). A product with no price (or no known recipe) cannot bound the loss it may have carried, so
// partially priced history gives no value at all: { best: null, missing, excluded } with `excluded` listing
// those products and `missing` naming the first unpriced resource. null when the window has no confirmed
// production. Registered reactions are not read.
function historyValue(resources, roomName, s, base) {
    const made = require("./labReport").products(roomName);
    if (!made || !(s.outputLabs > 0)) return null;
    let included = 0, weighted = 0, top = null, missing = null;
    const excluded = [];
    for (const product of Object.keys(made.byProduct)) {
        const amount = made.byProduct[product];
        const recipe = recipeOf(product);
        const p = fair(resources, product), a = recipe ? fair(resources, recipe[0]) : null, b = recipe ? fair(resources, recipe[1]) : null;
        if (p === null || a === null || b === null) {
            excluded.push(product);
            if (missing === null) missing = p === null || !recipe ? product : a === null ? recipe[0] : recipe[1];
            continue;
        }
        included += amount;
        weighted += (p - a - b) * amount;
        if (!top || amount > top.amount) top = { product, amount };
    }
    if (excluded.length || !included) return { best: null, missing, excluded };
    const margin = weighted / included;
    const reactionsPerLab = included / made.ticks / base / labCount(s);
    return { best: { room: roomName, product: top.product, margin, reactionsPerLab, value: margin * reactionsPerLab, source: "history" },
        missing, excluded };
}

// best (room, reaction) margin and reactions per output lab per tick (window-wide), from the labReport.
// A room with confirmed production on record is valued from it (historyValue) and ONLY from it, even when
// that history cannot be valued (partially priced): only a room without history falls back to the reactions
// registered right now (they exist only while a chain step runs). No room with valid evidence -> unknown.
// Returns { best, excluded } when a reaction has a positive value, else { reason, status, source,
// excluded } saying why not: missing data is "unknown", a proven non-positive margin is "hold".
function labEvidence(resources) {
    let best = null, labRooms = 0, reactions = 0, missing = null, idle = false, history = false;
    const excluded = [];
    for (const room of Game.myRooms || []) {
        const s = require("./labReport").summary(room.name);
        if (!s || !(s.outputLabs > 0)) continue;
        labRooms++;
        const base = typeof LAB_REACTION_AMOUNT === "number" ? LAB_REACTION_AMOUNT : 5;
        const past = historyValue(resources, room.name, s, base);
        if (past) {
            reactions++; // confirmed production is proof that a reaction ran
            if (past.missing !== null && missing === null) missing = past.missing;
            for (const name of past.excluded) if (excluded.indexOf(name) < 0) excluded.push(name);
            history = true;
            if (past.best && (!best || past.best.value > best.value)) best = past.best;
            continue; // history rules the room, valued or not: never fall back to the registered reaction
        }
        // confirmedPerTick is per window tick, so dividing by the labs that share it keeps the idle time (labCount)
        const perTick = s.confirmedPerTick > 0 ? s.confirmedPerTick : s.amountPerTick;
        const reactionsPerLab = perTick / base / labCount(s);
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
            if (!best || value > best.value) best = { room: room.name, product: r.product, margin, reactionsPerLab, value, source: "registered" };
        }
    }
    if (best && best.value > 0) return { best, excluded };
    const source = history ? "history" : reactions ? "registered" : null;
    if (!labRooms) return { status: "unknown", reason: "no-lab-data", source, excluded };
    if (!reactions) return { status: "unknown", reason: "no-reaction", source, excluded };
    // a product that could not be priced may have been the profitable one: not a proven loss
    if (missing !== null) return { status: "unknown", reason: "price-unknown:" + missing, source, excluded };
    if (idle) return { status: "unknown", reason: "no-lab-throughput", source, excluded };
    return { status: "hold", reason: "no-profitable-reaction", source, excluded };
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
    // where the lab value came from ("history" | "registered") and the products left out for lack of a price
    out.source = evidence.best ? evidence.best.source : evidence.source;
    out.excluded = evidence.excluded && evidence.excluded.length ? evidence.excluded.slice(0, 5) : null;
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
        Math.round(v.cost / 1e6 * 10) / 10 + "M cr; benefício ~" + Math.round(v.benefitPerDay) + " cr/dia (" + v.best + (v.source ? " " + v.source : "") + ", margem " +
        Math.round(v.margin) + "); payback " + Math.round(v.paybackDays) + " dias → " + (v.status === "process" ? "processa" : "pausa");
}

function summary() {
    const v = verdict();
    const round = (x) => (Number.isFinite(x) ? Math.round(x) : null);
    return { status: v.status, reason: v.reason, source: v.source || null, excluded: v.excluded || null,
        target: v.target === undefined ? null : v.target, points: round(v.points),
        paybackDays: Number.isFinite(v.paybackDays) ? Math.round(v.paybackDays * 10) / 10 : null, benefitPerDay: round(v.benefitPerDay),
        cost: round(v.cost) };
}

function reset() { cache = null; recipeIndex = null; }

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
