"use strict";
// ROADMAP 0213 B: persistence of the energyFlow window and snapshot, so a global reset
// (every deploy) only loses the ticks that were really not observed.
//
// Follows the 0211 pattern (utils/energyReportStore). planStore allocates the segment id
// under stats.flows.energy.persist.segmentKey ("_energyFlow") and requests it on activate().
// Active only while restore is pending; writes defer if 10 segments are already active/written.
const config = require("./config");

const VERSION = 1;
const MAGIC = "energyFlow";
const MAX_SEGMENTS = 10;

let boundId = null;
const state = {
    resolved: false,
    since: -1,
    outcome: "pending",
    lastSave: -1,
    saves: 0,
    bytes: 0,
    deferred: false,
    error: null,
};

function enabled() {
    return config.get("stats.flows.energy.persist.enabled", true) !== false &&
           config.get("stats.flows.energy.enabled", true) !== false;
}

function segmentKey() {
    const key = config.get("stats.flows.energy.persist.segmentKey", "_energyFlow");
    return typeof key === "string" && key.length ? key : "_energyFlow";
}

function bindSegment(id) {
    boundId = Number.isInteger(id) ? id : null;
}

// stays bound after the restore resolved: a bound segment is what lets save() write (energyReportStore pattern)
function wantsActive() {
    return enabled();
}

function writePending() {
    return enabled() && boundId !== null && state.deferred;
}

function resolved() {
    return state.resolved;
}

function rawSegments() {
    return typeof RawMemory !== "undefined" && RawMemory.segments ? RawMemory.segments : null;
}

function poll(onRestore) {
    if (state.resolved || !enabled()) return;
    if (boundId === null) return;
    if (state.since === -1) state.since = typeof Game !== "undefined" ? Game.time : 0;
    const raw = rawSegments();
    if (!raw) return;
    const text = raw[boundId];
    if (typeof text !== "string") {
        const waited = (typeof Game !== "undefined" ? Game.time : 0) - state.since;
        if (waited >= 50) {
            state.resolved = true;
            state.outcome = "timeout";
        }
        return;
    }
    state.resolved = true;
    if (!text.length) {
        state.outcome = "empty";
        return;
    }
    try {
        const payload = JSON.parse(text);
        if (payload && payload.magic === MAGIC && payload.v === VERSION) {
            state.outcome = "restored";
            if (typeof onRestore === "function") onRestore(payload);
        } else {
            state.outcome = "corrupt";
        }
    } catch (e) {
        state.outcome = "error";
        state.error = e && e.message ? e.message : String(e);
    }
}

function save(data) {
    if (!enabled() || boundId === null) return false;
    const raw = rawSegments();
    if (!raw) return false;
    // Do not save before restore has resolved
    if (!state.resolved) return false;

    const payload = {
        magic: MAGIC,
        v: VERSION,
        tick: typeof Game !== "undefined" ? Game.time : 0,
        data,
    };

    let text;
    try {
        text = JSON.stringify(payload);
    } catch (_) {
        return false;
    }

    const maxBytes = Number(config.get("stats.flows.energy.persist.maxBytes", 95000)) || 95000;
    if (text.length > maxBytes) {
        state.error = "payload exceeded maxBytes (" + text.length + " > " + maxBytes + ")";
        return false;
    }

    // Check segment limit
    const activeCount = Object.keys(raw).length;
    if (!(boundId in raw) && activeCount >= MAX_SEGMENTS) {
        state.deferred = true;
        return false;
    }

    raw[boundId] = text;
    state.deferred = false;
    state.lastSave = payload.tick;
    state.saves++;
    state.bytes = text.length;
    return true;
}

function status() {
    return Object.assign({}, state, { boundId, enabled: enabled() });
}

function reset() {
    boundId = null;
    state.resolved = false;
    state.since = -1;
    state.outcome = "pending";
    state.lastSave = -1;
    state.saves = 0;
    state.bytes = 0;
    state.deferred = false;
    state.error = null;
}

module.exports = {
    enabled,
    segmentKey,
    bindSegment,
    wantsActive,
    writePending,
    resolved,
    poll,
    save,
    status,
    reset,
};
