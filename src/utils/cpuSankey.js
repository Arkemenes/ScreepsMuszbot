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
const intentMeter = require("./intentMeter");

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
        roles: map(), ops: map(), mods: map(), intents: map(), roomPaths: map() };
}

function freshTick(tick, bucket, limit, prelude) {
    return { tick, bucket, limit, prelude: prelude > 0 ? prelude : 0,
        roleCpu: map(), rolePop: map(), opCpu: map(), opPop: map(), mods: map(), intents: map(), roomCpu: map() };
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
function creepStart(role, op) {
    intentMeter.setActiveGroup(op !== null ? "operations" : "creeps");
}

function creepDone(role, op, used, room) {
    intentMeter.setActiveGroup(null);
    if (op === null) {
        cur.roleCpu[role] = (cur.roleCpu[role] || 0) + used;
        const r = (typeof room === "string" && room) || "home";
        const key = r + "||creeps||" + role;
        cur.roomCpu[key] = (cur.roomCpu[key] || 0) + used;
    }
    else {
        cur.opCpu[op] = (cur.opCpu[op] || 0) + used;
        const i = op.indexOf(" ");
        const targetRoom = i !== -1 ? op.slice(i + 1) : "other";
        const opKind = i !== -1 ? op.slice(0, i) : op;
        const key = targetRoom + "||operations||" + opKind;
        cur.roomCpu[key] = (cur.roomCpu[key] || 0) + used;
    }
}

function onIntent(group, key) {
    if (cur === null || cur.tick !== Game.time) return;
    const g = group || (key.indexOf("creep.") === 0 ? "creeps" : "managers");
    const targetGroup = (g === "operations" || g === "managers" || g === "memory+instrumentation" || g === "other") ? g : "creeps";
    const slot = cur.intents[targetGroup] || (cur.intents[targetGroup] = map());
    slot[key] = (slot[key] || 0) + 1;
}

function recordIntent(group, key, count) {
    if (cur === null) return;
    const g = group || (key.indexOf("creep.") === 0 ? "creeps" : "managers");
    const targetGroup = (g === "operations" || g === "managers" || g === "memory+instrumentation" || g === "other") ? g : "creeps";
    const slot = cur.intents[targetGroup] || (cur.intents[targetGroup] = map());
    slot[key] = (slot[key] || 0) + (count !== undefined ? count : 1);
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
    for (k in t.roomCpu) {
        win.roomPaths[k] = (win.roomPaths[k] || 0) + t.roomCpu[k];
    }
    for (k in t.mods) {
        if (!instr[k]) {
            const rKey = "managers||managers||" + k;
            win.roomPaths[rKey] = (win.roomPaths[rKey] || 0) + t.mods[k];
        }
    }
    for (k in t.intents) {
        const src = t.intents[k];
        const dstKey = (k === "operations" || k === "managers" || k === "memory+instrumentation" || k === "other") ? k : "creeps";
        const dst = win.intents[dstKey] || (win.intents[dstKey] = map());
        for (const act in src) {
            dst[act] = (dst[act] || 0) + src[act];
        }
    }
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
    // creep group: all creep roles without an operation are unified into "creeps"
    let totalCreepCpu = 0;
    let totalCreepPop = 0;
    for (k in win.roles) {
        totalCreepCpu += win.roles[k].cpu / n;
        totalCreepPop += win.roles[k].creeps / n;
    }
    const groups = [];
    let leaves = 0;
    const creepCpu = round(totalCreepCpu);
    const creepPop = Math.round(totalCreepPop * 100) / 100;
    if (creepCpu > 0 || creepPop > 0) {
        groups.push(["creeps", creepCpu, creepPop]);
        leaves += creepCpu;
    }
    const instrCpu = round((win.instr + win.post) / n);
    groups.push(["operations", opsCpu, Math.round(opCreeps * 100) / 100]);
    groups.push(["managers", mgrCpu, 0]);
    groups.push(["memory+instrumentation", instrCpu, 0]);
    leaves += opsCpu + mgrCpu + instrCpu;
    let other = round(round(win.spent / n) - leaves);
    if (other < 0) other = 0; // rounding only: the tick-level partition never overshoots
    groups.push(["other", other, 0]);
    const pubIntents = map();
    for (k in win.intents) {
        const actMap = win.intents[k];
        const groupMap = map();
        let groupIntentCpu = 0;
        for (const act in actMap) {
            const cpu = round((actMap[act] * intentMeter.INTENT_CPU) / n);
            if (cpu > 0) {
                groupMap[act] = cpu;
                groupIntentCpu += cpu;
            }
        }
        if (groupIntentCpu > 0) {
            const grp = groups.find((g) => g[0] === k);
            const maxCpu = grp ? grp[1] : 0;
            if (groupIntentCpu > maxCpu && maxCpu > 0) {
                const factor = maxCpu / groupIntentCpu;
                let adjTotal = 0;
                const acts = Object.keys(groupMap);
                acts.forEach((act, idx) => {
                    if (idx === acts.length - 1) {
                        groupMap[act] = round(maxCpu - adjTotal);
                    } else {
                        const scaled = round(groupMap[act] * factor);
                        groupMap[act] = scaled;
                        adjTotal += scaled;
                    }
                });
            } else if (maxCpu <= 0) {
                continue;
            }
            pubIntents[k] = groupMap;
        }
    }
    const roleEntries = [];
    for (k in win.roles) {
        const rCpu = win.roles[k].cpu / n;
        const rPop = win.roles[k].creeps / n;
        if (rCpu > 0 || rPop > 0) {
            roleEntries.push([k, round(rCpu), Math.round(rPop * 100) / 100]);
        }
    }
    roleEntries.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));

    const roomPathEntries = [];
    for (k in win.roomPaths) {
        const parts = k.split("||");
        const val = win.roomPaths[k] / n;
        if (val > 0) {
            roomPathEntries.push({ room: parts[0], group: parts[1], leaf: parts[2], cpu: val });
        }
    }
    if (instrCpu > 0) {
        roomPathEntries.push({ room: "memory+instrumentation", group: "system", leaf: "memory+instrumentation", cpu: instrCpu });
    }
    if (other > 0) {
        roomPathEntries.push({ room: "other", group: "other", leaf: "other", cpu: other });
    }

    roomPathEntries.sort((a, b) => b.cpu - a.cpu || (a.room < b.room ? -1 : 1));
    const topPaths = intCfg("topRoomPaths", 24);
    const keptPaths = roomPathEntries.slice(0, topPaths);
    let restPaths = 0;
    for (let i = topPaths; i < roomPathEntries.length; i++) restPaths += roomPathEntries[i].cpu;
    const roomPaths = keptPaths.map((p) => [p.room, p.group, p.leaf, round(p.cpu)]);
    if (restPaths > 0) {
        roomPaths.push(["other", "other", "other (rest)", round(restPaths)]);
    }

    published = {
        at: now, ticks: n, from: win.from, to: win.to,
        head: {
            spent: round(leaves + other), limit: round(win.limit / n), over: round(win.over / n),
            bucket, bucketMax: BUCKET_MAX, memEst: win.postTicks > 0 ? round(win.post / win.postTicks) : null, memTicks: win.postTicks,
        },
        groups, roles: roleEntries, ops, mgrs, roomPaths, intents: pubIntents,
    };
    win = freshWindow();
}

function step(prelude) {
    const now = Game.time;
    const bucket = Game.cpu.bucket;
    const limit = Game.cpu.limit;
    cpuMeter.setTap(onMeter);
    intentMeter.setTap(onIntent);
    if (cur !== null) fold(cur, now, bucket, limit);
    cur = freshTick(now, bucket, limit, prelude);
    const target = intCfg("windowTicks", 14);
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
        intentMeter.setTap(null);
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
    intentMeter.setTap(null);
}

module.exports = { enabled, tick, active, enter, creepStart, creepDone, operationOf, snapshot, reset, recordIntent, onIntent };
