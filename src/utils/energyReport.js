"use strict";
// ROADMAP 0154-B (ARK-133): energyReport - where a room's energy goes and how much of its
// WORK is actually working, over a trailing window of game ticks.
//
// observe() runs once per tick after energyLedger.finalize() and folds each owned room into
// a heap ring of blocks (energyReport.sampleTicks ticks each, default 10; window
// energyReport.windowTicks, default 1500): spend by ledger category and WORK parts alive /
// WORK parts that acted per role are summed every tick; stored energy and controller
// progress are read once, at the block's first tick. Nothing goes to Memory; a global
// reset or a skipped tick shows up as missing coverage (n < ticks), never as zero activity.
// ROADMAP 0211: the complete blocks are also saved to one RawMemory segment (utils/energyReportStore)
// and restored by the first observe() after a global reset, so a deploy only costs its real gap.
//
// report(room, n) aggregates the last n ticks. "income" is a PROXY (delta of stored energy
// plus estimated spend): it ignores transfers, purchases and sales, and is labelled as
// such. Utilization = WORK-ticks with a resolved build/repair/upgrade or accepted harvest
// intent / WORK-ticks alive, per role - one idle builder and several half-idle ones read differently.
// context(room) is the small read-only view later policies (0157/0148/0149) consume.
//
// ROADMAP 0157 T3: per-action utilization over the worker roles (energyReport.workerRoles):
// U_a = (energy spent on action a / e_a) / WORK-ticks of those roles, with e_build = BUILD_POWER (5)
// and e_repair = e_upgrade = 1 energy per WORK per tick; occupancy = WORK-ticks that did anything /
// WORK-ticks (a union per worker: build + upgrade can both be 1 while occupancy is 1). Energy is the
// ledger's estimate (kind "estimated"); a zero denominator reads null.
// ROADMAP 0157 T1: subwindowRates(room) - net stored-energy rate of each of the
// readiness.incomeWindowTicks / readiness.subwindowTicks (600 / 100) subwindows, with coverage, so
// the readiness supply is the slowest complete subwindow, never the window mean.
const config = require("./config");
const census = require("./census");
const roomCache = require("./roomCache");
const energyLedger = require("./energyLedger");
const cpuMeter = require("./cpuMeter");
const store = require("./energyReportStore");

const rings = {}; // roomName -> [sample], oldest first
let lastTick = -1;
let lastAuto = -1;
// report() per (room, window) for the current tick: one publish asks for the same window several times
let memoTick = -1, memo = {};
const workCache = new Map(); // creep id -> WORK parts (a creep's part types never change)

function windowTicks() {
    const value = Number(config.get("energyReport.windowTicks", 1500));
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 1500;
}

// Keyed by id only: the engine rebuilds game objects every tick, so a body-identity check
// would never hit live.
function sampleTicks() {
    const value = Number(config.get("energyReport.sampleTicks", 10));
    return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 10;
}

function workParts(creep) {
    const hit = workCache.get(creep.id);
    if (hit !== undefined) return hit;
    const body = creep.body;
    if (!body) return 0;
    let work = 0;
    for (let i = 0; i < body.length; i++) if (body[i].type === WORK) work++;
    workCache.set(creep.id, work);
    return work;
}

function storedEnergy(room) {
    const storage = room.storage, terminal = room.terminal;
    let energy = (storage && storage.store[RESOURCE_ENERGY] || 0) + (terminal && terminal.store[RESOURCE_ENERGY] || 0);
    for (const c of roomCache.structuresByType(room, STRUCTURE_CONTAINER)) energy += c.store[RESOURCE_ENERGY] || 0;
    return energy;
}

let workerTick = -1, workerSet = null;
function workerRoles() {
    if (workerTick !== Game.time) {
        workerTick = Game.time;
        const roles = config.get("energyReport.workerRoles", ["builder", "upgrader"]);
        workerSet = new Set(Array.isArray(roles) ? roles : []);
    }
    return workerSet;
}

function observe() {
    if (config.get("energyReport.enabled", true) === false) return;
    if (lastTick === Game.time) return;
    // a clock that goes backwards is a new world: the persisted blocks belong to another timeline
    if (Game.time < lastTick) { for (const name of Object.keys(rings)) delete rings[name]; store.reset(); store.wipe(); }
    lastTick = Game.time;
    memoTick = -1; // the rings are about to change
    const acted = cpuMeter.span("energyReport.acted", () => energyLedger.actedIds());
    const keep = windowTicks(), block = sampleTicks();
    const live = new Set();
    let creepsCpu = 0, sampleCpu = 0, mark;
    for (const room of Game.myRooms || []) {
        const name = room.name;
        const roles = {};
        let workers = 0, workersActing = 0;
        const workerSet = workerRoles();
        mark = Game.cpu.getUsed();
        const byRole = census.rolesInRoom(name);
        for (const role in byRole) {
            const creeps = byRole[role];
            let alive = 0, acting = 0;
            for (let i = 0; i < creeps.length; i++) {
                const creep = creeps[i];
                live.add(creep.id);
                const work = workParts(creep);
                if (!work) continue;
                alive += work;
                if (acted.has(creep.id)) acting += work;
            }
            if (alive) roles[role] = [alive, acting];
            if (workerSet.has(role)) { workers += alive; workersActing += acting; }
        }
        const between = Game.cpu.getUsed();
        creepsCpu += between - mark;
        const ring = rings[name] || (rings[name] = []);
        let sample = ring[ring.length - 1];
        if (!sample || Game.time - sample.t >= block || sample.last !== Game.time - 1) {
            sample = { t: Game.time, n: 0, spend: {}, roles: {}, workers: 0, workersActing: 0, stored: storedEnergy(room),
                level: room.controller && room.controller.level,
                progress: room.controller && room.controller.progress,
                progressTotal: room.controller && room.controller.progressTotal,
                upgrade: { ok: 0, off: 0, fault: 0, roles: {}, reasons: {} } };
            ring.push(sample);
            // Retain the boundary block for exact temporal coverage, not action proration.
            while (ring.length > 1 && ring[0].last <= Game.time - keep) ring.shift();
        }
        sample.n++;
        sample.workers += workers;
        sample.workersActing += workersActing;
        const spend = energyLedger.tickCategories(name);
        for (const category in spend) sample.spend[category] = (sample.spend[category] || 0) + spend[category];
        for (const role in roles) {
            const sum = sample.roles[role] || (sample.roles[role] = [0, 0]);
            sum[0] += roles[role][0]; sum[1] += roles[role][1];
        }
        // A throwing accessor still classifies the tick (as fault), so attributed + off + fault = n.
        let upgradeView = null;
        try { upgradeView = energyLedger.tickUpgradeRoles(name); } catch (e) { upgradeView = null; }
        foldUpgrade(sample.upgrade, upgradeView);
        sample.last = Game.time;
        sampleCpu += Game.cpu.getUsed() - between;
    }
    cpuMeter.add("spans", "energyReport.creeps", creepsCpu, 1);
    cpuMeter.add("spans", "energyReport.sample", sampleCpu, 1);
    cpuMeter.span("energyReport.persist", () => persist(block, keep));
    if (Game.time % 100 === 0) for (const id of workCache.keys()) if (!live.has(id)) workCache.delete(id);
    const every = Number(config.get("energyReport.autoTicks", 1500));
    if (every > 0 && (lastAuto < 0 || Game.time - lastAuto >= every || Game.time < lastAuto)) {
        if (lastAuto >= 0) for (const room of Game.myRooms || []) console.log(line(report(room.name, every)));
        lastAuto = Game.time;
    }
}

// 0211: restore the rings from the persisted segment once it is readable, then save the complete
// blocks when one closes. Restored blocks only go before the live ones (a block that starts at or
// after the first live block is the same observation and is dropped), and only for rooms we own now.
// The ticks between the last persisted block and the first live one stay unobserved: coverage and
// gapTicks show them, they are never zero activity.
function persist(block, keep) {
    if (!store.enabled()) return;
    if (!store.resolved()) {
        const got = store.poll(Game.time);
        if (got) mergeRestored(got.blocks, keep);
    }
    let closed = false;
    for (const name in rings) {
        const tail = rings[name][rings[name].length - 1];
        if (tail && tail.last === Game.time && tail.n >= block) { closed = true; break; }
    }
    if (!store.due(Game.time, closed, block)) return;
    const view = {};
    for (const name in rings) view[name] = rings[name].filter((s) => s.last > Game.time - keep);
    store.save(view, { now: Game.time, size: block, upgradeKeys });
}

function mergeRestored(blocks, keep) {
    const mine = new Set((Game.myRooms || []).map((room) => room.name));
    let count = 0;
    for (const name in blocks) {
        const ring = rings[name];
        if (!ring || !mine.has(name)) continue;
        const head = ring[0];
        const older = blocks[name].filter((b) => b.last > Game.time - keep && b.last <= Game.time && (!head || b.last < head.t));
        if (!older.length) continue;
        ring.unshift(...older);
        count += older.length;
    }
    store.countRestored(count);
    if (count) memoTick = -1;
}

// 0209: one tick of role-attributed upgrade estimates into a block. Off/fault ticks are counted,
// never folded as zero activity.
const upgradeKeys = ["actions", "unknown", "zeroEffect", "energy", "effect", "energyLower", "energyUpper", "upperUnavailable"];
function foldUpgrade(block, view) {
    if (!view || view.status !== "ok") { if (view && view.status === "off") block.off++; else block.fault++; return; }
    block.ok++;
    for (const role in view.roles) {
        const from = view.roles[role];
        const to = block.roles[role] || (block.roles[role] = { actions: 0, unknown: 0, zeroEffect: 0, energy: 0, effect: 0,
            energyLower: 0, energyUpper: 0, upperUnavailable: 0 });
        for (const key of upgradeKeys) to[key] += from[key] || 0;
        for (const reason in from.reasons) block.reasons[reason] = (block.reasons[reason] || 0) + from.reasons[reason];
    }
}

// 0209: per-role upgrade estimates over the attributed ticks only. Temporal coverage (report
// coverage/gapTicks) and attribution completeness (off/fault/unknown/unbounded) are separate.
function upgradeEvidence(samples, observed) {
    const out = { kind: "estimated", attributedTicks: 0, offTicks: 0, faultTicks: 0, gapTicks: 0, complete: false, reasons: {}, roles: {} };
    if (!samples.length) return out;
    const roles = {};
    for (const s of samples) {
        const u = s.upgrade;
        if (!u) continue;
        out.attributedTicks += u.ok; out.offTicks += u.off; out.faultTicks += u.fault;
        for (const reason in u.reasons) out.reasons[reason] = (out.reasons[reason] || 0) + u.reasons[reason];
        for (const role in u.roles) {
            const to = roles[role] || (roles[role] = { actions: 0, unknown: 0, zeroEffect: 0, energy: 0, effect: 0,
                energyLower: 0, energyUpper: 0, upperUnavailable: 0 });
            for (const key of upgradeKeys) to[key] += u.roles[role][key];
        }
    }
    // gapTicks counts only unobserved ticks between the first and last block; missing ticks at the
    // window start show in coverage, not here.
    out.gapTicks = samples[samples.length - 1].last - samples[0].t + 1 - observed;
    const ticks = out.attributedTicks;
    // Complete only when every observed tick was attributed (no off/fault/unclassified tick).
    let clean = ticks > 0 && ticks === observed && !out.offTicks && !out.faultTicks;
    for (const [role, r] of Object.entries(roles)) {
        // _unknown energy is credited to no role: never complete, even with tight bounds.
        if (r.unknown || r.upperUnavailable || (role === "_unknown" && r.actions)) clean = false;
        out.roles[role] = { actions: r.actions, unknownActions: r.unknown, zeroEffectActions: r.zeroEffect,
            upperUnavailable: r.upperUnavailable,
            energyPerTick: ticks ? r.energy / ticks : null, effectPerTick: ticks ? r.effect / ticks : null,
            energyLowerPerTick: ticks ? r.energyLower / ticks : null,
            energyUpperPerTick: ticks && !r.upperUnavailable ? r.energyUpper / ticks : null };
    }
    out.complete = clean;
    return out;
}

// 0209: observed controller progress between two real block snapshots, never split by role.
// Unavailable across an RCL change, at RCL8, with fewer than two snapshots (reset) or incompatible ones.
function controllerDelta(samples) {
    const out = { available: false, reason: null, fromTick: null, toTick: null, ticks: null, delta: null, perTick: null };
    const first = samples[0], last = samples[samples.length - 1];
    if (!first || last.t <= first.t) { out.reason = "insufficient-snapshots"; return out; }
    if (samples.some((s) => s.level === 8)) { out.reason = "rcl8"; return out; }
    if (samples.some((s) => s.level !== first.level)) { out.reason = "rcl-change"; return out; }
    const delta = last.progress - first.progress;
    if (!Number.isFinite(delta) || delta < 0 || last.progressTotal !== first.progressTotal) { out.reason = "incompatible-snapshots"; return out; }
    out.available = true;
    out.fromTick = first.t; out.toTick = last.t; out.ticks = last.t - first.t;
    out.delta = delta; out.perTick = delta / out.ticks;
    return out;
}

// Read-only: callers within a tick share the returned object.
function report(roomName, n) {
    const want = Math.max(1, Math.floor(Number(n) || windowTicks()));
    if (memoTick !== Game.time) { memoTick = Game.time; memo = {}; }
    const key = roomName + ":" + want;
    return memo[key] || (memo[key] = buildReport(roomName, want));
}

function buildReport(roomName, want) {
    const ring = rings[roomName] || [];
    // blocks are kept whole: the window edge is exact to one block (sampleTicks)
    const samples = ring.filter((s) => s.t > Game.time - want);
    const observed = samples.reduce((sum, s) => sum + s.n, 0);
    const out = { room: roomName, requestedTicks: want, observedTicks: observed,
        coverage: observed / want, fromTick: samples.length ? samples[0].t : null,
        toTick: samples.length ? samples[samples.length - 1].last : null,
        spend: {}, spendPerTick: 0, utilization: {}, storedDelta: null, incomeProxyPerTick: null,
        rcl: null, kind: "estimated", actions: null };
    out.upgrade = upgradeEvidence(samples, observed);
    out.controller = controllerDelta(samples);
    if (!samples.length) return out;
    let spend = 0, workers = 0, workersActing = 0;
    const work = {};
    for (const s of samples) {
        workers += s.workers || 0;
        workersActing += s.workersActing || 0;
        for (const [category, amount] of Object.entries(s.spend || {})) {
            out.spend[category] = (out.spend[category] || 0) + amount;
            spend += amount;
        }
        for (const [role, [alive, acting]] of Object.entries(s.roles)) {
            const w = work[role] || (work[role] = [0, 0]);
            w[0] += alive; w[1] += acting;
        }
    }
    const ticks = observed;
    out.spendPerTick = spend / ticks;
    for (const [role, [alive, acting]] of Object.entries(work)) {
        out.utilization[role] = { workAlive: alive / ticks, workActing: acting / ticks, ratio: alive ? acting / alive : 0 };
    }
    const buildPower = typeof BUILD_POWER === "number" ? BUILD_POWER : 5;
    const repairEnergy = (out.spend.repairNormal || 0) + (out.spend.repairRampart || 0) + (out.spend.repairWall || 0);
    const per = (energy, e) => (workers > 0 ? (energy || 0) / e / workers : null);
    out.actions = { workerWorkTicks: workers, build: per(out.spend.build, buildPower), repair: per(repairEnergy, 1),
        upgrade: per(out.spend.upgrade, 1), occupancy: workers > 0 ? workersActing / workers : null };
    const first = samples[0], last = samples[samples.length - 1];
    if (last.t > first.t) {
        out.storedDelta = last.stored - first.stored;
        // stored is read at a block's first tick (before its intents apply), so the
        // "last - first" interval holds every block's spend except the last one's
        const spendInside = spend - Object.values(last.spend || {}).reduce((a, b) => a + b, 0);
        out.incomeProxyPerTick = (out.storedDelta + spendInside) / (last.t - first.t);
    }
    if (last.level) {
        out.rcl = { level: last.level, progress: last.progress, progressTotal: last.progressTotal, etaTicks: null };
        if (last.t > first.t && last.level === first.level && last.progressTotal) {
            const rate = (last.progress - first.progress) / (last.t - first.t);
            if (rate > 0) out.rcl.etaTicks = Math.ceil((last.progressTotal - last.progress) / rate);
        }
    }
    return out;
}

function line(r) {
    const util = Object.entries(r.utilization).map(([role, u]) =>
        role + " " + Math.round(u.ratio * 100) + "% de " + u.workAlive.toFixed(1) + "W").join(", ");
    const top = Object.entries(r.spend).sort((a, b) => b[1] - a[1]).slice(0, 4)
        .map(([c, v]) => c + " " + (v / Math.max(1, r.observedTicks)).toFixed(1)).join(", ");
    return "[energyReport] " + r.room + " " + r.observedTicks + "/" + r.requestedTicks + " ticks: gasto " +
        r.spendPerTick.toFixed(1) + "/t (" + top + "); renda~ " +
        (r.incomeProxyPerTick === null ? "?" : r.incomeProxyPerTick.toFixed(1)) + "/t; Δestoque " +
        (r.storedDelta === null ? "?" : r.storedDelta) + "; WORK ativo: " + (util || "-") +
        (r.rcl && r.rcl.etaTicks ? "; RCL" + (r.rcl.level + 1) + " em ~" + r.rcl.etaTicks + "t" : "");
}

// Temporal evidence is anchored to the last real observation; freshness is checked separately.
// Blocks are contiguous, so intersections count actual observations without interpolating actions.
function evidence(roomName, n) {
    const want = Math.max(1, Math.floor(Number(n) || windowTicks()));
    const ring = rings[roomName] || [];
    const end = ring.length ? ring[ring.length - 1].last : null;
    const start = end === null ? null : end - want;
    const observed = end === null ? 0 : coveredTicks(ring, start, end);
    return { observedTick: end === null ? -1 : end, fromTick: start === null ? null : start + 1,
        toTick: end, observedTicks: observed, coverage: observed / want };
}

function coveredTicks(ring, start, end) {
    let count = 0;
    for (const sample of ring) count += Math.max(0, Math.min(sample.last, end) - Math.max(sample.t, start + 1) + 1);
    return count;
}

// 0157 T1: net stored-energy rate per subwindow ending at the last observation, oldest first:
// [{ fromTick, toTick, observedTicks, coverage, rate }] - rate is null without two blocks in it.
function subwindowRates(roomName, windowT, subT) {
    const win = Math.max(1, Math.floor(Number(windowT || config.get("readiness.incomeWindowTicks", 600))));
    const sub = Math.max(1, Math.floor(Number(subT || config.get("readiness.subwindowTicks", 100))));
    const ring = rings[roomName] || [];
    const out = [];
    const through = ring.length ? ring[ring.length - 1].last : Game.time;
    for (let start = through - win; start < through; start += sub) {
        const end = Math.min(through, start + sub);
        const samples = ring.filter((s) => s.t > start && s.t <= end);
        const observed = coveredTicks(ring, start, end);
        const first = samples[0], last = samples[samples.length - 1];
        out.push({ fromTick: start + 1, toTick: end, observedTicks: observed, coverage: observed / (end - start),
            rate: samples.length > 1 && last.t > first.t ? (last.stored - first.stored) / (last.t - first.t) : null });
    }
    return out;
}

// Read-only view for policies: null until the window holds enough coverage to judge.
function context(roomName, n) {
    const r = report(roomName, n);
    const minCoverage = Number(config.get("energyReport.minCoverage", 0.9));
    return r.coverage >= minCoverage ? r : null;
}

global.energyReport = function (roomName, n) {
    const names = roomName ? [roomName] : (Game.myRooms || []).map((room) => room.name);
    return names.map((name) => line(report(name, n))).join("\n");
};

// Compact numbers for Memory.stats (Grafana / live checks): rounded, no per-tick series.
function summary(roomName, n) {
    const r = report(roomName, n);
    const round = (v, d = 2) => v === null || v === undefined ? null : Math.round(v * 10 ** d) / 10 ** d;
    const utilization = {};
    for (const [role, u] of Object.entries(r.utilization)) utilization[role] = { ratio: round(u.ratio), work: round(u.workAlive, 1) };
    return { ticks: r.observedTicks, coverage: round(r.coverage), spendPerTick: round(r.spendPerTick),
        incomeProxyPerTick: round(r.incomeProxyPerTick), storedDelta: r.storedDelta, utilization,
        rclEtaTicks: r.rcl ? r.rcl.etaTicks : null,
        actions: r.actions ? { build: round(r.actions.build, 3), repair: round(r.actions.repair, 3), upgrade: round(r.actions.upgrade, 3),
            occupancy: round(r.actions.occupancy, 3), workerWork: round(r.actions.workerWorkTicks / Math.max(1, r.observedTicks), 1) } : null,
        upgrade: upgradeSummary(r, round) };
}

// 0209: compact role estimates [energy, effect, lower, upper|null] per tick, unknown actions apart
function upgradeSummary(r, round) {
    const u = r.upgrade, roles = {};
    for (const [role, v] of Object.entries(u.roles)) {
        roles[role] = { e: round(v.energyPerTick), x: round(v.effectPerTick), lo: round(v.energyLowerPerTick),
            hi: round(v.energyUpperPerTick), unknown: v.unknownActions, unbounded: v.upperUnavailable };
    }
    return { complete: u.complete ? 1 : 0, ticks: u.attributedTicks, offTicks: u.offTicks, faultTicks: u.faultTicks,
        gapTicks: u.gapTicks, roles, controllerPerTick: round(r.controller.perTick),
        controllerReason: r.controller.reason || "" };
}

// What a global reset does: the heap goes, the persisted segment stays and is restored by the next observe().
function resetHeap() { for (const name of Object.keys(rings)) delete rings[name]; lastTick = -1; lastAuto = -1; memoTick = -1; workCache.clear(); store.reset(); }

// Forget everything, the persisted blocks too (tests; a new world).
function reset() { resetHeap(); store.wipe(); }

module.exports = { observe, report, summary, context, evidence, subwindowRates, reset, resetHeap };
