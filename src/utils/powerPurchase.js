"use strict";
// ROADMAP 0210: buy power on the market while the GPL it feeds still pays back.
//
// User decision 2026-10-27: buying power is allowed as long as the gain pays back within
// power.maxPaybackDays (90) - evaluated at the REAL cost of the lot, never blindly. Spec 0150
// ("nenhuma compra/listing nova") predates it; processing, feeding and the payback model stay in
// powerEconomics, this module only decides WHEN to open a purchase and HOW MUCH.
//
// Per evaluation (power.buy.checkTicks while nothing is open; one purchase operation at a time,
// one created per tick at most, in the room that owns the power spawn):
//   1. stop at power.targetLevel, with power.buy.enabled off, or without a power spawn + terminal;
//   2. the usual verdict (powerEconomics.verdict) must be "process" - "unknown" (missing data) and
//      "hold" (payback too long / non-positive margin) never authorize spending;
//   3. free power (stock in storage/terminal/power spawns + deals and transfers in flight) must be
//      below power.buy.refillBelow of the next chunk (min(lotSize, points left to the target));
//   4. the SELL book is walked cheapest first: price + freight energy at fair price, orders above
//      the break-even unit price (max payback days) or maxPriceRatio x fair price are ignored;
//   5. the lot is shrunk to maxLotCredits and to what keeps power.buy.creditReserve (and the shared
//      marketAccounting floor) in the bank, then re-priced;
//   6. powerEconomics.evaluate({ powerPrice: real unit cost }) must still say "process";
//   7. terminalOps.buy(..., limit) deals on the existing SELL orders only (never creates an
//      order); the limit is the planned worst effective unit price, so each deal is re-checked
//      against the live ask by terminalOps itself.
// While an operation is open it is cancelled as soon as the target level is reached, the flag goes
// off or the verdict stops being "process". Totals and the last decision live in
// Memory.powerPurchase and are published in stats.power.buy.
const config = require("./config");
const market = require("./market");
const roomCache = require("./roomCache");
const economics = require("./powerEconomics");
const orderBook = require("./orderBook");
const accounting = require("./marketAccounting");

const FINAL = ["completed", "failed", "cancelled", "forfeited"];
const deps = {
    terminalOps: () => require("./terminalOps"),
    powerSpawns: (room) => roomCache.structuresByType(room, STRUCTURE_POWER_SPAWN),
};
let lastTick = -1;
let nextCheck = 0;
let last = null; // heap: the last evaluation { tick, status, reason, ... }

function mem() {
    if (!Memory.powerPurchase) Memory.powerPurchase = { total: { power: 0, credits: 0, energy: 0, lots: 0 } };
    if (!Memory.powerPurchase.total) Memory.powerPurchase.total = { power: 0, credits: 0, energy: 0, lots: 0 };
    return Memory.powerPurchase;
}
function stock(object) { return object && object.store && object.store[RESOURCE_POWER] || 0; }
function num(key, fallback) { return Number(config.get("power.buy." + key, fallback)); }
function ratio() { return typeof POWER_SPAWN_ENERGY_RATIO === "number" ? POWER_SPAWN_ENERGY_RATIO : 50; }
function txCost(quantity, from, to) {
    return Game.market && typeof Game.market.calcTransactionCost === "function" ? Game.market.calcTransactionCost(quantity, from, to) : 0;
}
function fairPrice(resources, type) {
    const r = resources && resources[type];
    return r && r.fairPrice > 0 ? r.fairPrice : null;
}
function operations() { return Memory.terminalOps && Memory.terminalOps.operations || {}; }

// the room that will process: a power spawn, a terminal to receive and a storage to feed from
function targetRoom() {
    let best = null, bestFree = -1;
    for (const room of Game.myRooms || []) {
        if (!room.terminal || !room.storage || !deps.powerSpawns(room).length) continue;
        const free = room.terminal.store && typeof room.terminal.store.getFreeCapacity === "function" ? room.terminal.store.getFreeCapacity() : 0;
        if (free > bestFree || free === bestFree && best && room.name < best.name) { best = room; bestFree = free; }
    }
    return best;
}

// stock + deals/transfers in flight + power already in the spawns
function freePower() {
    let total = 0;
    for (const room of Game.myRooms || []) {
        total += stock(room.storage) + stock(room.terminal);
        for (const spawn of deps.powerSpawns(room)) total += stock(spawn);
    }
    const ops = operations();
    for (const id in ops) {
        const op = ops[id];
        if (!op || op.resourceType !== RESOURCE_POWER || FINAL.indexOf(op.state) >= 0) continue;
        if (op.kind === "buy") total += Math.max(0, op.remaining || 0) + Math.max(0, (op.dealtAmount || 0) - (op.receivedAmount || 0));
        else if (op.kind === "transfer") total += Math.max(0, (op.sentAmount || 0) - (op.receivedAmount || 0));
    }
    return total;
}

// Walk the SELL book cheapest first (price + freight energy at fair price). Only orders whose
// effective unit price is <= ceiling are used. Returns the lot actually obtainable.
function plan(room, wanted, ceiling, energyFair) {
    const quote = orderBook.query(typeof ORDER_SELL !== "undefined" ? ORDER_SELL : "sell", RESOURCE_POWER);
    if (!quote || !quote.covered) return { quantity: 0, reason: "book-unavailable" };
    const own = Game.market && Game.market.orders || {};
    const rows = [];
    for (const order of quote.orders) {
        if (!order || !(order.price > 0) || !order.roomName || own[order.id]) continue;
        if (!require("./terminalLink").connected(room.name, order.roomName)) continue; // ROADMAP 0229
        const amount = order.remainingAmount === undefined ? order.amount || 0 : order.remainingAmount;
        if (!(amount > 0)) continue;
        const probe = Math.min(amount, wanted);
        const unit = order.price + txCost(probe, room.name, order.roomName) * energyFair / probe;
        if (unit <= ceiling) rows.push({ order, amount, unit });
    }
    rows.sort((a, b) => a.unit - b.unit);
    let left = wanted, credits = 0, energy = 0, worst = 0, orders = 0;
    for (const row of rows) {
        if (left <= 0) break;
        const take = Math.min(left, row.amount), freight = txCost(take, room.name, row.order.roomName);
        credits += row.order.price * take; energy += freight; left -= take; orders++;
        worst = Math.max(worst, (row.order.price * take + freight * energyFair) / take);
    }
    const quantity = wanted - left;
    if (!(quantity > 0)) return { quantity: 0, reason: "no-orders-within-limit" };
    return { quantity, credits, energy, worst, orders, ask: credits / quantity, unit: (credits + energy * energyFair) / quantity };
}

function blocked(reason, extra) { return Object.assign({ status: "blocked", reason }, extra); }
function idle(reason, extra) { return Object.assign({ status: "idle", reason }, extra); }

// Largest effective unit price (power + 50 energy per point) that still pays back in maxPaybackDays
function breakeven(energyFair) {
    const base = economics.evaluate({ powerPrice: 1 });
    if (!(base.benefitPerDay > 0) || !(base.points > 0)) return { reason: "verdict:" + base.status + ":" + base.reason };
    const maxUnit = Number(config.get("power.maxPaybackDays", 90)) * base.benefitPerDay / base.points - ratio() * energyFair;
    return maxUnit > 0 ? { maxUnit, points: base.points } : { reason: "payback-too-long" };
}

function decide() {
    const gpl = Game.gpl || {};
    if (Number.isFinite(gpl.level) && gpl.level >= Number(config.get("power.targetLevel", 3))) return idle("target-reached");
    const room = targetRoom();
    if (!room) return idle("no-power-spawn");
    const verdict = economics.verdict();
    if (verdict.status !== "process") return blocked("verdict:" + verdict.status + ":" + verdict.reason);
    const lot = Math.max(1, Math.floor(num("lotSize", 100)));
    const free = freePower();
    // verdict.points is cached (power.checkTicks) and only ever shrinks as the GPL progresses, so it is
    // a safe upper bound for this early "stocked" exit; the lot itself is sized below from live points
    if (free >= Math.max(1, Math.min(lot, Math.ceil(verdict.points || 0))) * num("refillBelow", 0.5)) return idle("stocked", { free });
    const snap = market.snapshot(), resources = snap && snap.resources;
    const powerFair = fairPrice(resources, RESOURCE_POWER), energyFair = fairPrice(resources, RESOURCE_ENERGY);
    if (powerFair === null || energyFair === null) return blocked("price-unknown:" + (powerFair === null ? RESOURCE_POWER : RESOURCE_ENERGY));
    const be = breakeven(energyFair);
    if (!be.maxUnit) return blocked(be.reason);
    // breakeven() re-ran the economics on the live GPL: never buy past the points actually left
    const want = Math.max(1, Math.min(lot, Math.ceil(be.points)));
    if (free >= want * num("refillBelow", 0.5)) return idle("stocked", { free });
    let quantity = Math.max(1, Math.min(lot, Math.ceil(want - free)));
    const ceiling = Math.min(be.maxUnit, num("maxPriceRatio", 1.5) * powerFair);
    const credits = Game.market && Game.market.credits || 0;
    let lotPlan = null;
    // the lot shrinks to the caps and is re-priced (cheaper orders are taken first, so a smaller
    // lot is never dearer per unit); bounded, not a free-running loop
    for (let pass = 0; pass < 3; pass++) {
        lotPlan = plan(room, quantity, ceiling, energyFair);
        if (!lotPlan.quantity) return blocked(lotPlan.reason, { ceiling });
        const cost = lotPlan.credits + lotPlan.energy * energyFair;
        const cash = credits - num("creditReserve", 200000), floor = accounting.available();
        const scale = Math.min(num("maxLotCredits", 300000) / cost, lotPlan.credits > 0 ? Math.min(cash, floor) / lotPlan.credits : Infinity);
        if (scale >= 1) break;
        const smaller = Math.floor(lotPlan.quantity * Math.max(0, scale));
        if (smaller < 1) return blocked(cash < lotPlan.ask || floor < lotPlan.ask ? "credit-reserve" : "lot-cap", { ask: lotPlan.ask, credits });
        quantity = smaller; lotPlan = null;
    }
    if (!lotPlan) return blocked("credit-reserve");
    const check = economics.evaluate({ powerPrice: lotPlan.unit });
    if (check.status !== "process") return blocked("payback-too-long", { ask: lotPlan.ask, unit: lotPlan.unit, paybackDays: check.paybackDays });
    const store = room.terminal.store;
    if (store && typeof store.getFreeCapacity === "function" && store.getFreeCapacity(RESOURCE_POWER) < lotPlan.quantity) return blocked("terminal-full");
    const owner = { kind: "power", id: room.name + ":" + RESOURCE_POWER };
    const ops = deps.terminalOps();
    if (ops.lockConflict("buy", room.name, null, RESOURCE_POWER, false, { automaticPurchase: true, owner })) return blocked("terminal-busy");
    const limit = Math.min(be.maxUnit, lotPlan.worst * (1 + num("limitSlack", 0.02)));
    // The limit is a unit price with slack, so alone it cannot keep the lot inside the caps it was sized
    // for: the operation carries them and terminalOps re-checks both before EVERY deal, counting what
    // the operation already spent (op.buyCredits).
    // The freight is priced in too: capEnergyPrice makes terminalOps add the REAL freight energy (paid + this
    // deal's) at the fair energy price to the credits, so a longer route than planned cannot break the cap.
    const maxCredits = Math.max(0, num("maxLotCredits", 300000));
    const creditFloor = Math.max(0, num("creditReserve", 200000));
    const attempt = ops.buy(room.name, RESOURCE_POWER, lotPlan.quantity, limit, false, true,
        { automaticPurchase: true, owner, maxCredits, capEnergyPrice: energyFair, creditFloor });
    if (!attempt.ok) return blocked("buy-refused", { detail: attempt.error });
    const m = mem();
    m.opId = attempt.id;
    m.lastBuy = { tick: Game.time, opId: attempt.id, quantity: lotPlan.quantity, ask: round(lotPlan.ask), unit: round(lotPlan.unit), limit: round(limit),
        paybackDays: round(check.paybackDays) };
    console.log("[power] compra " + lotPlan.quantity + " power em " + room.name + ": ask médio " + Math.round(lotPlan.ask) + ", unitário real " +
        Math.round(lotPlan.unit) + " (limite " + Math.round(limit) + "), payback " + Math.round(check.paybackDays) + " dias");
    return { status: "bought", reason: "pays-back", opId: attempt.id, quantity: lotPlan.quantity, ask: lotPlan.ask, unit: lotPlan.unit, limit,
        paybackDays: check.paybackDays, cost: lotPlan.credits + lotPlan.energy * energyFair };
}

function round(x) { return Number.isFinite(x) ? Math.round(x * 10) / 10 : null; }
// The last decision lives in the heap (an idle/blocked evaluation every few ticks must not write
// Memory); only a purchase is persisted (Memory.powerPurchase.lastBuy + totals).
function record(result) {
    const clean = { tick: Game.time, status: result.status, reason: result.reason };
    for (const key of ["opId", "quantity", "ask", "unit", "limit", "paybackDays", "cost", "free", "ceiling", "credits"]) {
        if (result[key] !== undefined) clean[key] = typeof result[key] === "number" ? round(result[key]) : result[key];
    }
    last = clean;
}

// fold a finished operation into the totals, once
function settle(m) {
    if (!m.opId) return null;
    const op = operations()[m.opId];
    if (op && FINAL.indexOf(op.state) < 0) return op;
    if (op) {
        m.total.power += op.dealtAmount || 0;
        m.total.credits += op.buyCredits || 0;
        m.total.energy += op.transactionCost || 0;
        if (op.dealtAmount > 0) m.total.lots++;
    }
    delete m.opId;
    return null;
}

// purchases run while the flag is on and the power spawn subsystem itself is not switched off
function enabled() {
    return config.get("power.buy.enabled", true) !== false && config.get("powerSpawn.enabled", true) !== false;
}

function maintain(op) {
    const gpl = Game.gpl || {};
    // op.capBlock: terminalOps refused the next deal because it would break the lot cap / credit reserve
    // carried by the operation (see decide); it would only wait, so end it and let settle() book the part dealt
    const reason = !enabled() ? "disabled" :
        Number.isFinite(gpl.level) && gpl.level >= Number(config.get("power.targetLevel", 3)) ? "target-reached" :
        economics.verdict().status !== "process" ? "verdict" :
        op.capBlock ? op.capBlock : null;
    if (reason) {
        deps.terminalOps().cancel(op.id);
        record({ status: "idle", reason: "cancelled:" + reason, opId: op.id });
        return;
    }
    if (Game.time < nextCheck && nextCheck - Game.time <= num("checkTicks", 25)) return;
    nextCheck = Game.time + num("checkTicks", 25);
    // the break-even drifts with lab margins and prices: never leave a looser limit than it allows
    const snap = market.snapshot(), energyFair = fairPrice(snap && snap.resources, RESOURCE_ENERGY);
    const be = energyFair === null ? null : breakeven(energyFair);
    if (be && be.maxUnit && op.limit > be.maxUnit) op.limit = be.maxUnit;
}

function tick() {
    if (lastTick === Game.time) return;
    lastTick = Game.time;
    // an open operation is reconciled first, even with the flag off: it has to be cancelled, never left
    // running unattended inside terminalOps
    const open = Memory.powerPurchase && Memory.powerPurchase.opId ? settle(mem()) : null;
    if (open) { maintain(open); return; }
    if (!enabled()) return;
    if (Game.time < nextCheck && nextCheck - Game.time <= num("checkTicks", 25)) return;
    nextCheck = Game.time + num("checkTicks", 25);
    const result = decide();
    // a refused/blocked evaluation is retried at the normal cadence; an opened lot waits for settle()
    record(result);
}

function summary() {
    const m = Memory.powerPurchase || {};
    const on = enabled();
    // after a global reset the heap is empty: fall back to the persisted last purchase
    const seen = last || (m.lastBuy ? Object.assign({ status: "idle", reason: "since-reset" }, m.lastBuy) : {});
    const field = (key) => seen[key] === undefined ? null : seen[key];
    const total = m.total || {};
    return { enabled: on, status: seen.status || "idle", reason: seen.reason || (on ? "none" : "disabled"), tick: field("tick"),
        opId: m.opId || null, quantity: field("quantity"), ask: field("ask"), unit: field("unit"), limit: field("limit"),
        paybackDays: field("paybackDays"), power: Math.round(total.power || 0), credits: Math.round(total.credits || 0),
        energy: Math.round(total.energy || 0), lots: total.lots || 0 };
}

function reset() { lastTick = -1; nextCheck = 0; last = null; }

module.exports = { tick, decide, plan, breakeven, freePower, targetRoom, summary, reset, deps };
