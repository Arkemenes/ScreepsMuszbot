"use strict";
// ROADMAP 0211: persistence of the energyReport block rings, so a global reset (every deploy)
// only loses the ticks that were really not observed.
//
// ONE RawMemory segment holds the complete blocks of every room (an open block is still
// accumulating and is left out). The segment id is not fixed: planStore allocates it under
// energyReport.persist.segmentKey and hands it over with bindSegment() on every activate(). It is
// active only while the restore is pending (and one slot is kept free on the tick after a save found
// none): the engine takes at most ten segments in RawMemory.segments per tick, active or written, so
// save() never adds the key as an eleventh one - it waits (deferred) and planStore frees a slot.
//
// Format (version 1), one JSON object { v, k, tick, bs, cat, role, rsn, uk, rooms }: the
// dictionaries (spend categories, roles, upgrade reasons, upgrade fields) are written once and the
// blocks of a room are stored as columns - starts and sizes as sparse exceptions to "contiguous,
// sampleTicks long", stored energy and controller progress as deltas, spend / roles / upgrade as flat
// numeric rows with zero fields dropped. Floats are rounded to 1e-3. A block's last tick is
// t + n - 1 (blocks are contiguous inside), so it is not stored.
//
// Size: the payload is bounded by energyReport.persist.maxBytes (the segment limit is 100 KB). Over it,
// blocks older than a recent horizon are first folded into 50 / 100 / 150-tick groups (LADDER; totals
// and coverage stay exact, only the window edge gets coarser), and only then the oldest blocks of
// every room are dropped together ("keep the newest that fit"; status().truncated says so).
//
// Reading is only possible on the tick after planStore requested the segment, so restore is a
// poll(): "pending" until the segment is readable. Nothing is saved before the restore resolved
// (a short post-reset ring must not overwrite the long persisted one); after restoreWaitTicks of
// an unreadable segment it gives up and saves anyway. A corrupt / foreign / other-version payload
// is ignored and overwritten (constitution 3).
const config = require("./config");

const VERSION = 1;
const MAGIC = "energyReport";
// The engine takes at most ten segments in RawMemory.segments at the end of a tick (active or written).
const MAX_SEGMENTS = 10;

let boundId = null;
const state = { resolved: false, since: -1, outcome: "pending", lastSave: -1, saves: 0, bytes: 0, blocks: 0, level: 0,
    truncated: false, restoredBlocks: 0, error: null, deferred: false, deferrals: 0 };

function enabled() {
    return config.get("energyReport.persist.enabled", true) !== false && config.get("energyReport.enabled", true) !== false;
}

function segmentKey() {
    const key = config.get("energyReport.persist.segmentKey", "_energyReport");
    return typeof key === "string" && key.length ? key : "_energyReport";
}

function numberOption(path, fallback, min) {
    const value = Number(config.get(path, fallback));
    return Number.isFinite(value) && value >= min ? Math.floor(value) : fallback;
}

function bindSegment(id) { boundId = Number.isInteger(id) ? id : null; }
function wantsActive() { return enabled(); }
// A save waiting for a free segment slot: planStore.activate() frees one on the next tick.
function writePending() { return enabled() && boundId !== null && state.deferred; }
function rawSegments() { return typeof RawMemory !== "undefined" && RawMemory.segments ? RawMemory.segments : null; }

function num(x) {
    if (!Number.isFinite(x)) return null;
    return Number.isInteger(x) ? x : Math.round(x * 1000) / 1000;
}

function dictIndex(list, map, name) {
    let i = map[name];
    if (i === undefined) { i = list.length; list.push(name); map[name] = i; }
    return i;
}

function trim(row, keep) {
    while (row.length > keep && (row[row.length - 1] === 0 || (Array.isArray(row[row.length - 1]) && !row[row.length - 1].length))) row.pop();
    return row;
}

// delta column: null marks a non-finite value, the baseline is the last finite one
function deltas(values) {
    let prev = 0;
    return values.map((v) => {
        if (!Number.isFinite(v)) return null;
        const d = num(v - prev);
        prev = v;
        return d;
    });
}

function undeltas(col) {
    let prev = 0;
    return col.map((d) => {
        if (d === null || !Number.isFinite(d)) return undefined;
        prev += d;
        return prev;
    });
}

// flat [index, value, ...] list of the positions where the value differs from the previous one
function changes(values) {
    const out = [];
    let prev;
    values.forEach((v, i) => {
        const value = Number.isFinite(v) ? v : null;
        if (i === 0 || value !== prev) out.push(i, value);
        prev = value;
    });
    return out;
}

function unchanges(flat, length) {
    const out = new Array(length);
    let at = 0, current;
    for (let i = 0; i < length; i++) {
        while (at < flat.length && flat[at] === i) { current = flat[at + 1] === null ? undefined : flat[at + 1]; at += 2; }
        out[i] = current;
    }
    return out;
}

function encodeRoom(blocks, size, dicts, uk) {
    const col = { t: blocks[0].t, st: [], pr: [], w: [], wa: [], sp: [], ro: [], up: [] };
    const sizes = [], gaps = [];
    blocks.forEach((b, i) => {
        if (b.n !== size) sizes.push(i, b.n);
        if (i) {
            const gap = b.t - (blocks[i - 1].t + blocks[i - 1].n);
            if (gap) gaps.push(i, gap);
        }
        col.w.push(num(b.workers) || 0);
        col.wa.push(num(b.workersActing) || 0);
        const spend = [];
        for (const c in b.spend) { const v = num(b.spend[c]); if (v) spend.push(dictIndex(dicts.cat, dicts.catMap, c), v); }
        col.sp.push(spend.length ? spend : 0);
        const roles = [];
        for (const r in b.roles) {
            const a = num(b.roles[r][0]) || 0, p = num(b.roles[r][1]) || 0;
            if (a || p) roles.push(dictIndex(dicts.role, dicts.roleMap, r), a, p);
        }
        col.ro.push(roles.length ? roles : 0);
        const u = b.upgrade;
        if (!u) { col.up.push(0); return; }
        const roleRows = [];
        for (const r in u.roles) {
            const row = [dictIndex(dicts.role, dicts.roleMap, r)];
            for (const key of uk) row.push(num(u.roles[r][key]) || 0);
            roleRows.push(trim(row, 1));
        }
        const reasons = [];
        for (const r in u.reasons) { const v = num(u.reasons[r]); if (v) reasons.push(dictIndex(dicts.rsn, dicts.rsnMap, r), v); }
        const row = trim([num(u.ok) || 0, num(u.off) || 0, num(u.fault) || 0, roleRows, reasons], 0);
        col.up.push(row.length ? row : 0);
    });
    col.st = deltas(blocks.map((b) => b.stored));
    col.pr = deltas(blocks.map((b) => b.progress));
    col.lv = changes(blocks.map((b) => b.level));
    col.pt = changes(blocks.map((b) => b.progressTotal));
    if (sizes.length) col.n = sizes;
    if (gaps.length) col.g = gaps;
    return col;
}

function emptyUpgrade() { return { ok: 0, off: 0, fault: 0, roles: {}, reasons: {} }; }

function decodeRoom(col, size, dicts) {
    const m = col.w.length;
    if (!Number.isInteger(col.t) || m < 1) throw new Error("room-columns");
    const sizes = col.n || [], gaps = col.g || [];
    const stored = undeltas(col.st), progress = undeltas(col.pr);
    const level = unchanges(col.lv, m), total = unchanges(col.pt, m);
    const blocks = [];
    let t = col.t, prevEnd = col.t, sizeAt = 0, gapAt = 0;
    for (let i = 0; i < m; i++) {
        let n = size;
        if (sizes[sizeAt] === i) { n = sizes[sizeAt + 1]; sizeAt += 2; }
        if (gaps[gapAt] === i) { t = prevEnd + gaps[gapAt + 1]; gapAt += 2; } else if (i) t = prevEnd;
        if (!Number.isInteger(n) || n < 1 || !Number.isInteger(t)) throw new Error("block-shape");
        prevEnd = t + n;
        const spend = {}, roles = {};
        const sp = col.sp[i] || [], ro = col.ro[i] || [];
        for (let k = 0; k < sp.length; k += 2) spend[dicts.cat[sp[k]]] = sp[k + 1];
        for (let k = 0; k < ro.length; k += 3) roles[dicts.role[ro[k]]] = [ro[k + 1], ro[k + 2]];
        const upgrade = emptyUpgrade();
        const up = col.up[i];
        if (up) {
            upgrade.ok = up[0] || 0; upgrade.off = up[1] || 0; upgrade.fault = up[2] || 0;
            for (const row of up[3] || []) {
                const to = {};
                dicts.uk.forEach((key, j) => { to[key] = row[j + 1] || 0; });
                upgrade.roles[dicts.role[row[0]]] = to;
            }
            const rs = up[4] || [];
            for (let k = 0; k < rs.length; k += 2) upgrade.reasons[dicts.rsn[rs[k]]] = rs[k + 1];
        }
        blocks.push({ t, n, last: t + n - 1, spend, roles, workers: col.w[i], workersActing: col.wa[i], stored: stored[i],
            level: level[i], progress: progress[i], progressTotal: total[i], upgrade });
    }
    return blocks;
}

// The complete blocks of a ring: the open tail is still accumulating.
function completeBlocks(ring, size) {
    return ring.filter((s, i) => i < ring.length - 1 || s.n >= size);
}

function build(perRoom, size, now, uk) {
    const dicts = { cat: [], catMap: Object.create(null), role: [], roleMap: Object.create(null), rsn: [], rsnMap: Object.create(null), uk };
    const rooms = {};
    for (const name of Object.keys(perRoom)) if (perRoom[name].length) rooms[name] = encodeRoom(perRoom[name], size, dicts, uk);
    return JSON.stringify({ v: VERSION, k: MAGIC, tick: now, bs: size, cat: dicts.cat, role: dicts.role, rsn: dicts.rsn, uk, rooms });
}

function sumMap(a, b) {
    const out = {};
    for (const k in a) out[k] = a[k];
    for (const k in b) out[k] = (out[k] || 0) + b[k];
    return out;
}

function sumRoles(a, b) {
    const out = {};
    for (const k in a) out[k] = [a[k][0], a[k][1]];
    for (const k in b) {
        if (out[k]) { out[k][0] += b[k][0]; out[k][1] += b[k][1]; } else out[k] = [b[k][0], b[k][1]];
    }
    return out;
}

function sumUpgrade(a, b, uk) {
    a = a || emptyUpgrade(); b = b || emptyUpgrade();
    const roles = {};
    for (const src of [a.roles, b.roles]) {
        for (const r in src) {
            const to = roles[r] || (roles[r] = {});
            for (const key of uk) to[key] = (to[key] || 0) + (src[r][key] || 0);
        }
    }
    return { ok: a.ok + b.ok, off: a.off + b.off, fault: a.fault + b.fault, roles, reasons: sumMap(a.reasons, b.reasons) };
}

// Two contiguous blocks as one: every counter adds up, the stored / controller snapshots stay those
// of the first tick (what a block of that size would have read). Never mutates its arguments.
function mergeBlocks(a, b, uk) {
    return { t: a.t, n: a.n + b.n, last: b.last, stored: a.stored, level: a.level, progress: a.progress,
        progressTotal: a.progressTotal, workers: (a.workers || 0) + (b.workers || 0),
        workersActing: (a.workersActing || 0) + (b.workersActing || 0), spend: sumMap(a.spend, b.spend),
        roles: sumRoles(a.roles, b.roles), upgrade: sumUpgrade(a.upgrade, b.upgrade, uk) };
}

// Blocks that ended before `before` are folded into groups of at most `span` ticks (only contiguous
// ones); the recent blocks stay as they are. Totals and coverage are exact, the window edge is
// exact to one group instead of one block.
function coarsen(blocks, before, span, uk) {
    const out = [];
    let cur = null;
    for (const b of blocks) {
        if (b.last >= before) { if (cur) { out.push(cur); cur = null; } out.push(b); continue; }
        if (cur && b.t === cur.last + 1 && cur.n + b.n <= span) cur = mergeBlocks(cur, b, uk);
        else { if (cur) out.push(cur); cur = b; }
    }
    if (cur) out.push(cur);
    return out;
}

// Under size pressure, older history gets coarser before any of it is dropped.
const LADDER = [{ recent: 600, span: 50 }, { recent: 300, span: 100 }, { recent: 150, span: 150 }];

// rings: roomName -> [block] as energyReport keeps them. opts: { now, size, maxBytes, upgradeKeys }.
// Returns { raw, blocks, level, truncated }: level is the LADDER step used (0 = full resolution),
// and over maxBytes even then the oldest blocks of every room go together (truncated).
function encode(rings, opts) {
    let perRoom = {};
    let blocks = 0;
    for (const name of Object.keys(rings)) {
        perRoom[name] = completeBlocks(rings[name], opts.size);
        blocks += perRoom[name].length;
    }
    let raw = build(perRoom, opts.size, opts.now, opts.upgradeKeys);
    let level = 0;
    const full = perRoom;
    while (raw.length > opts.maxBytes && level < LADDER.length) {
        const step = LADDER[level++];
        perRoom = {};
        blocks = 0;
        for (const name in full) { perRoom[name] = coarsen(full[name], opts.now - step.recent, step.span, opts.upgradeKeys); blocks += perRoom[name].length; }
        raw = build(perRoom, opts.size, opts.now, opts.upgradeKeys);
    }
    let truncated = false;
    // stall guard: each round keeps a strictly smaller share, and the loop is bounded
    for (let round = 0; round < 8 && raw.length > opts.maxBytes && blocks > 0; round++) {
        truncated = true;
        const starts = [];
        for (const name in perRoom) for (const b of perRoom[name]) starts.push(b.t);
        starts.sort((a, b) => a - b);
        const keep = Math.max(1, Math.min(starts.length - 1, Math.floor(starts.length * (opts.maxBytes / raw.length) * 0.95)));
        const cutoff = starts[starts.length - keep];
        blocks = 0;
        for (const name in perRoom) { perRoom[name] = perRoom[name].filter((b) => b.t >= cutoff); blocks += perRoom[name].length; }
        raw = build(perRoom, opts.size, opts.now, opts.upgradeKeys);
    }
    if (raw.length > opts.maxBytes) { raw = build({}, opts.size, opts.now, opts.upgradeKeys); blocks = 0; truncated = true; }
    return { raw, blocks, level, truncated };
}

// { ok, blocks: roomName -> [block], tick } or { ok: false, reason }; a room whose columns are
// inconsistent is skipped, the others still load.
function decode(raw) {
    let p;
    try { p = JSON.parse(raw); } catch (e) { return { ok: false, reason: "corrupt" }; }
    if (!p || p.k !== MAGIC) return { ok: false, reason: "foreign" };
    if (p.v !== VERSION) return { ok: false, reason: "version" };
    if (!p.rooms || typeof p.rooms !== "object" || !Array.isArray(p.cat) || !Array.isArray(p.role) ||
        !Array.isArray(p.rsn) || !Array.isArray(p.uk) || !Number.isInteger(p.bs)) return { ok: false, reason: "shape" };
    const dicts = { cat: p.cat, role: p.role, rsn: p.rsn, uk: p.uk };
    const blocks = {};
    for (const name of Object.keys(p.rooms)) {
        try { blocks[name] = decodeRoom(p.rooms[name], p.bs, dicts); } catch (e) { /* skip this room */ }
    }
    return { ok: true, blocks, tick: p.tick };
}

// Restore step: null while pending (the segment is not readable yet), else { outcome, blocks }.
// Resolves once; save() stays blocked until then.
function poll(now) {
    if (state.resolved || !enabled()) return null;
    const segments = rawSegments();
    if (boundId === null || !segments) return null;
    if (state.since < 0) state.since = now;
    const raw = segments[boundId];
    if (raw === undefined) {
        if (now - state.since >= numberOption("energyReport.persist.restoreWaitTicks", 30, 1)) {
            state.resolved = true; state.outcome = "unreadable";
            return { outcome: "unreadable", blocks: {} };
        }
        return null;
    }
    state.resolved = true;
    if (typeof raw !== "string" || !raw.length) { state.outcome = "empty"; return { outcome: "empty", blocks: {} }; }
    const got = decode(raw);
    if (!got.ok) { state.outcome = "ignored"; state.error = got.reason; return { outcome: "ignored", blocks: {} }; }
    state.outcome = "restored";
    return { outcome: "restored", blocks: got.blocks, tick: got.tick };
}

function resolved() { return state.resolved; }
function countRestored(n) { state.restoredBlocks = n; }

// True when a save is due: restore resolved, a block just closed (or one is overdue) and saveTicks passed.
function due(now, closedNow, size) {
    if (!enabled() || boundId === null || !state.resolved) return false;
    if (state.deferred) return true; // the slot may be free now: retry every tick, the check is cheap
    const every = numberOption("energyReport.persist.saveTicks", 30, 1);
    if (state.lastSave < 0) return closedNow;
    const since = now - state.lastSave;
    return since >= every && (closedNow || since >= every + size);
}

function save(rings, opts) {
    const segments = rawSegments();
    if (!segments || boundId === null) return false;
    // Writing a segment that is not among the active ones adds a key to RawMemory.segments: past ten the
    // whole write fails. Nothing is serialized until the segment fits; planStore frees a slot meanwhile.
    if (!(boundId in segments) && Object.keys(segments).length >= MAX_SEGMENTS) {
        if (!state.deferred) state.deferrals++;
        state.deferred = true;
        return false;
    }
    const out = encode(rings, { now: opts.now, size: opts.size, upgradeKeys: opts.upgradeKeys,
        maxBytes: numberOption("energyReport.persist.maxBytes", 95000, 1000) });
    segments[boundId] = out.raw;
    state.deferred = false;
    state.lastSave = opts.now; state.saves++;
    state.bytes = out.raw.length; state.blocks = out.blocks; state.truncated = out.truncated; state.level = out.level;
    return true;
}

function status() {
    return { enabled: enabled(), segment: boundId, resolved: state.resolved, outcome: state.outcome, error: state.error,
        lastSave: state.lastSave, saves: state.saves, bytes: state.bytes, blocks: state.blocks, level: state.level,
        truncated: state.truncated, restoredBlocks: state.restoredBlocks, deferred: state.deferred, deferrals: state.deferrals };
}

// Empty the persisted blocks (a new world, tests); the next poll reads an empty segment.
function wipe() {
    const segments = rawSegments();
    if (segments && boundId !== null && (boundId in segments || Object.keys(segments).length < MAX_SEGMENTS)) segments[boundId] = "";
}

function reset() {
    state.resolved = false; state.since = -1; state.outcome = "pending"; state.lastSave = -1; state.saves = 0;
    state.bytes = 0; state.blocks = 0; state.level = 0; state.truncated = false; state.restoredBlocks = 0; state.error = null;
    state.deferred = false; state.deferrals = 0;
}

global.energyReportPersistStatus = status;
module.exports = { enabled, segmentKey, bindSegment, wantsActive, writePending, poll, resolved, countRestored, due, save, encode,
    decode, completeBlocks, status, wipe, reset };
