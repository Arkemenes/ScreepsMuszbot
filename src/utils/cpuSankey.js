"use strict";
// ROADMAP 0213 A: the CPU Sankey. The meter (utils/cpuMeter) measures the same CPU through
// overlapping views (module, role, structure, creepRooms, span, intent) - they must never be
// added up. This module re-cuts it into ONE exclusive partition and closes it over a window
// of stats.flows.cpu.windowTicks ticks:
//
//   spent = role groups (creep CPU of creeps with no operation, by role)
//         + operations  (creep CPU of creeps that serve a target room: "loot W16N40")
//         + managers    (guard()ed modules and structure types, minus what is counted above)
//         + memory+instrumentation (stats/report modules, the tick prelude, and the
//                                   post-script residual estimate)
//         + other       (script CPU nothing measured)
//
// Precedence for a creep: operation > role (resolved BEFORE the role runs: it may clear its
// own target). modules.creep and modules.structure are not managers (their CPU is already in
// the role/operation leaves and in the structure types); guard("rampart:*") is the module
// "rampart", so structures.rampart is skipped.
//
// A tick is only folded once the NEXT tick shows the bucket: charged = limit + bucket(start)
// - bucket(next start), the same observation as utils/cpuAccounting. charged - script is the
// post-script residual (serialization, GC, finalization - an ESTIMATE, the real Memory write is
// not measurable). A tick with a saturated/empty bucket, a gap or a limit change is dropped
// whole, so header and edges always average the same ticks.
//
// Heap only: a per-tick vector (the tick in progress) and one window accumulator; the closed
// window is the only thing published (Memory.stats.cpu.sankey, utils/stats.js carries it over
// a global reset). Work per tick is O(keys): one add per creep, one per guard, one fold.
const config = require("./config");
const cpuMeter = require("./cpuMeter");

const CFG = "stats.flows.cpu.";
const BUCKET_MAX = 10000;

// role -> operation kind. The target room is memory.targetRoom (squad roles: the room of
// Memory.squads[squadId]); a reserver's kind is its mission (reserve | claim | contest). A
// scout's targetRoom is an exploration waypoint, not an operation. memory.activityId (0213 C)
// will take precedence once creeps carry it.
const KIND = Object.assign(Object.create(null), {
    looter: "loot",
    remoteMiner: "remote",
    remoteHauler: "remote",
    reserver: "reserve",
    raider: "raid",
    pioneer: "pioneer",
    defenderStriker: "squad",
    defenderMedic: "squad",
    squadDismantler: "squad",
});

let cur = null; // the tick in progress; its vector waits for the next tick's bucket reading
let win = freshWindow();
let published = null; // last closed window
let instrList = null;
let instrSet = Object.create(null);

function map() {
    return Object.create(null);
}

function freshWindow() {
    return { ticks: 0, from: null, to: null, spent: 0, limit: 0, over: 0, post: 0, postTicks: 0, instr: 0,
        roles: map(), ops: map(), mods: map() };
}

function freshTick(tick, bucket, limit, prelude) {
    return { tick, bucket, limit, prelude: prelude > 0 ? prelude : 0,
        roleCpu: map(), rolePop: map(), opCpu: map(), opPop: map(), mods: map() };
}

function round(value) {
    return Math.round(value * 1000) / 1000;
}

function enabled() {
    return config.get(CFG + "enabled", true) !== false;
}

function intCfg(name, fallback) {
    const n = Math.floor(Number(config.get(CFG + name, fallback)));
    return n >= 1 ? n : fallback;
}

function instrumentation() {
    const list = config.get(CFG + "instrumentation", []);
    if (list !== instrList) {
        instrList = list;
        instrSet = map();
        if (Array.isArray(list)) list.forEach((name) => { instrSet[name] = true; });
    }
    return instrSet;
}

// The operation a creep serves, "<kind> <room>", or null (it then counts under its role).
function operationOf(role, mem) {
    let kind = KIND[role];
    if (kind === undefined) return null;
    let room;
    if (kind === "squad") {
        const squad = Memory.squads && Memory.squads[mem.squadId];
        room = squad && squad.room;
    } else {
        room = mem.targetRoom;
        if (role === "reserver" && typeof mem.mission === "string" && mem.mission) kind = mem.mission;
    }
    return typeof room === "string" && room ? kind + " " + room : null;
}

// Per creep with a role, BEFORE it runs (and before any throttle skip: the population counts
// every creep). Returns the operation key to hand back to creepDone().
function enter(role, mem) {
    const op = operationOf(role, mem);
    if (op === null) cur.rolePop[role] = (cur.rolePop[role] || 0) + 1;
    else cur.opPop[op] = (cur.opPop[op] || 0) + 1;
    return op;
}

// The CPU the creep just cost (main's lap delta, the same number the meter records).
function creepDone(role, op, used) {
    if (op === null) cur.roleCpu[role] = (cur.roleCpu[role] || 0) + used;
    else cur.opCpu[op] = (cur.opCpu[op] || 0) + used;
}

// cpuMeter tap: guard()ed modules and structure types of this tick
function onMeter(group, key, used) {
    if (cur === null || cur.tick !== Game.time) return;
    // after endTick() (cpuReport and the like) the cost already lands in the post-script residual
    if (cpuMeter.scriptOf(Game.time) !== null) return;
    if (group === "modules") {
        if (key === "creep" || key === "structure") return;
    } else if (key === "rampart") return;
    cur.mods[key] = (cur.mods[key] || 0) + used;
}

function slot(table, key) {
    return table[key] || (table[key] = { cpu: 0, creeps: 0 });
}

// Fold the finished tick `t` into the window - only when its bucket debit is observable.
function fold(t, now, bucket, limit) {
    const script = cpuMeter.scriptOf(t.tick);
    if (script === null || script < 0 || now !== t.tick + 1 || limit !== t.limit) return;
    // A saturated/empty bucket hides the debit, so only the post-script residual is unknown there:
    // the tick still counts on its script CPU and memEst averages the observable ticks alone
    // (a healthy colony sits at a full bucket and must not publish an empty Sankey).
    const observable = t.limit >= 0 && t.bucket > 0 && bucket > 0 && bucket < BUCKET_MAX && t.bucket + t.limit < BUCKET_MAX;
    const charged = observable ? t.limit + t.bucket - bucket : null;
    const post = charged !== null && charged >= 0 ? Math.max(0, charged - script) : 0;
    if (charged !== null && charged >= 0) win.postTicks++;
    const instr = instrumentation();
    let measured = t.prelude;
    let instrCpu = t.prelude;
    let k;
    for (k in t.roleCpu) { slot(win.roles, k).cpu += t.roleCpu[k]; measured += t.roleCpu[k]; }
    for (k in t.rolePop) slot(win.roles, k).creeps += t.rolePop[k];
    for (k in t.opCpu) { slot(win.ops, k).cpu += t.opCpu[k]; measured += t.opCpu[k]; }
    for (k in t.opPop) slot(win.ops, k).creeps += t.opPop[k];
    for (k in t.mods) {
        const v = t.mods[k];
        measured += v;
        if (instr[k]) instrCpu += v;
        else win.mods[k] = (win.mods[k] || 0) + v;
    }
    // measured work is never more than what was spent (a late guard, such as cpuReport after
    // endTick, can land past the script reading): the leaves always fit inside the total
    const spent = Math.max(script, measured) + post;
    win.ticks++;
    if (win.from === null) win.from = t.tick;
    win.to = t.tick;
    win.spent += spent;
    win.limit += t.limit;
    win.over += Math.max(0, spent - t.limit);
    win.post += post;
    win.instr += instrCpu;
}

// Entries {name, cpu} sorted heaviest first (ties by name, so the labels are stable): the top
// `n` are kept, the rest summed. Returns { kept, other } - other is the rounded rest, or null
// when everything fit.
function top(entries, n) {
    entries.sort((a, b) => b.cpu - a.cpu || (a.name < b.name ? -1 : 1));
    const kept = entries.slice(0, n);
    let rest = 0;
    for (let i = n; i < entries.length; i++) rest += entries[i].cpu;
    return { kept, other: entries.length > n ? round(rest) : null };
}

function close(now, bucket) {
    const n = win.ticks;
    let k;
    // operations: top-N by name + "other operations"
    const opEntries = [];
    let opCreeps = 0;
    for (k in win.ops) {
        const o = win.ops[k];
        const i = k.indexOf(" ");
        opEntries.push({ name: k, kind: k.slice(0, i), room: k.slice(i + 1), cpu: o.cpu / n });
        opCreeps += o.creeps / n;
    }
    const topOps = top(opEntries, intCfg("topOps", 8));
    const ops = topOps.kept.map((e) => [e.kind, e.room, round(e.cpu)]);
    if (topOps.other !== null) ops.push(["other", "", topOps.other]);
    let opsCpu = 0;
    ops.forEach((e) => { opsCpu += e[2]; });
    // managers: guard()ed modules + structure types, top-N + "other"
    const mgrEntries = [];
    for (k in win.mods) mgrEntries.push({ name: k, cpu: win.mods[k] / n });
    const topMgrs = top(mgrEntries, intCfg("topManagers", 8));
    const mgrs = topMgrs.kept.map((e) => [e.name, round(e.cpu)]);
    if (topMgrs.other !== null) mgrs.push(["other", topMgrs.other]);
    let mgrCpu = 0;
    mgrs.forEach((e) => { mgrCpu += e[1]; });
    // role groups: every leaf below is the rounded number that is published, so they add up
    const roleEntries = [];
    for (k in win.roles) roleEntries.push({ name: k + "s", cpu: win.roles[k].cpu / n, creeps: win.roles[k].creeps / n });
    roleEntries.sort((a, b) => b.cpu - a.cpu || (a.name < b.name ? -1 : 1));
    const groups = [];
    let leaves = 0;
    roleEntries.forEach((e) => {
        const cpu = round(e.cpu);
        if (cpu === 0 && e.creeps === 0) return;
        groups.push([e.name, cpu, Math.round(e.creeps * 100) / 100]);
        leaves += cpu;
    });
    const instrCpu = round((win.instr + win.post) / n);
    groups.push(["operations", opsCpu, Math.round(opCreeps * 100) / 100]);
    groups.push(["managers", mgrCpu, 0]);
    groups.push(["memory+instrumentation", instrCpu, 0]);
    leaves += opsCpu + mgrCpu + instrCpu;
    let other = round(round(win.spent / n) - leaves);
    if (other < 0) other = 0; // rounding only: the tick-level partition never overshoots
    groups.push(["other", other, 0]);
    published = {
        at: now, ticks: n, from: win.from, to: win.to,
        head: {
            spent: round(leaves + other), limit: round(win.limit / n), over: round(win.over / n),
            bucket, memEst: win.postTicks > 0 ? round(win.post / win.postTicks) : null, memTicks: win.postTicks,
        },
        groups, ops, mgrs,
    };
    win = freshWindow();
}

function step(prelude) {
    const now = Game.time;
    const bucket = Game.cpu.bucket;
    const limit = Game.cpu.limit;
    cpuMeter.setTap(onMeter);
    if (cur !== null) fold(cur, now, bucket, limit);
    cur = freshTick(now, bucket, limit, prelude);
    const target = intCfg("windowTicks", 100);
    // a window open for far longer than its length (a long run of unobservable ticks) restarts
    if (win.ticks > 0 && now - win.from > target * 4) win = freshWindow();
    if (win.ticks >= target) close(now, bucket);
}

// Once per tick, first thing (main.js, under guard): folds the tick that just ended and closes
// the window when it is full. `prelude` is what the tick had cost before this call (profiler and
// Memory wrappers). Disabled: nothing is collected, published or measured.
function tick(prelude) {
    if (!enabled()) {
        cpuMeter.setTap(null);
        cur = null;
        return;
    }
    cpuMeter.span("stats.cpuSankey", () => step(prelude));
}

// True when tick() ran this tick, so enter()/creepDone() have a vector to write to.
function active() {
    return cur !== null && cur.tick === Game.time;
}

// The last closed window (null until the first one closes after a global reset).
function snapshot() {
    return published;
}

function reset() {
    cur = null;
    win = freshWindow();
    published = null;
    cpuMeter.setTap(null);
}

module.exports = { enabled, tick, active, enter, creepDone, operationOf, snapshot, reset };
