// The only door to a room's city plan { buildings, mincutBoundries }.
//
// The plan is large (~200-300 entries) and static once done, so it lives in
// RawMemory.segments[id] (a JSON string) instead of the Memory blob the server
// serializes every tick. A heap cache holds the parsed object between ticks and
// is only invalidated when planStore itself writes - so a segment is parsed at
// most once per global reset per room.
//
// Segment ids are handed out lazily in Memory.planSegments, from 10 up.
// main.js calls activate() each tick so the segments are readable next tick.
// The energyReport persistence segment (ROADMAP 0211) takes its id from the same map under the
// pseudo-key energyReport.persist.segmentKey, so plans, market history (0..9) and the report never collide.
//
// Hardening (found while chasing "towers/links land somewhere different every
// replan"): the id->room mapping used to live in Memory.settings.planSegments.
// A console `Memory.settings = { profiler: true }` (the exact pattern main.js's
// own comment suggests) wholesale-replaces Memory.settings and wipes that
// mapping, while RawMemory.segments keeps the old payloads. The next room to
// request an id can then be handed an already-occupied slot and silently
// inherit a stranger's stale plan. Fixed two ways: the mapping now lives in
// its own Memory.planSegments key, outside Memory.settings; and every segment
// is tagged with its room name - getPlan() refuses a mismatched tag, so even a
// genuine id collision can never resurface as the wrong room's plan.

const BASE_SEGMENT = 10;
// 99 is reserved for utils/statsStore (ROADMAP 0223): the exporter reads it by a fixed id.
const MAX_SEGMENT = 98;
const MAX_ACTIVE = 10;
const marketHistory = require("./marketHistoryStore");
const energyReportStore = require("./energyReportStore");
const energyFlowStore = require("./energyFlowStore");
const activityStore = require("./activityStore");
const statsStore = require("./statsStore");

// roomName -> { buildings: [...], mincutBoundries: [...] }
const heap = {};
// roomName -> segment id last read without content (not owned, no plan); lost on a global reset, then re-probed
const knownEmpty = {};

function segmentMap() {
    if (!Memory.planSegments) Memory.planSegments = {};
    return Memory.planSegments;
}

function emptyPlan() {
    return { buildings: [], mincutBoundries: [] };
}

// The segment id for a room, allocating a free one on first use. Returns null
// only if all 90 segments are taken (never, in practice).
function segmentId(roomName) {
    const map = segmentMap();
    if (map[roomName] == null) {
        const used = {};
        for (const rn in map) used[map[rn]] = true;
        let id = BASE_SEGMENT;
        while (used[id] && id <= MAX_SEGMENT) id++;
        if (id > MAX_SEGMENT) return null;
        map[roomName] = id;
    }
    return map[roomName];
}

// Parse RawMemory.segments[id] and return its plan, but only if the segment is
// actually tagged for `roomName`. A mismatched (or untagged/legacy) tag means
// this slot belongs to someone else or is stale garbage - treat it as absent
// rather than ever handing back the wrong room's buildings.
function readSegment(roomName, id) {
    const raw = RawMemory.segments && RawMemory.segments[id];
    if (typeof raw !== "string" || !raw.length) return null;
    try {
        const stored = JSON.parse(raw);
        if (!stored || !stored.buildings || stored.room !== roomName) {
            return null;
        }
        return {
            buildings: stored.buildings,
            mincutBoundries: stored.mincutBoundries || [],
        };
    } catch (e) {
        console.log(
            "[planStore] segment " + id + " for " + roomName + " is corrupt"
        );
        return null;
    }
}

// The room's plan, or null when it has none. Heap-cached.
function getPlan(roomName) {
    if (heap[roomName]) return heap[roomName];

    const id = segmentId(roomName);
    if (id == null) return null;

    const plan = readSegment(roomName, id);
    if (plan) heap[roomName] = plan;
    return plan;
}

// Replace the room's plan (write-through to the segment + heap).
function setPlan(roomName, plan) {
    if (!plan.mincutBoundries) plan.mincutBoundries = [];
    heap[roomName] = plan;
    const id = segmentId(roomName);
    if (id != null && RawMemory.segments) {
        RawMemory.segments[id] = JSON.stringify(
            Object.assign({ room: roomName }, plan)
        );
    }
}

// get -> mutate in place -> write back. Creates an empty plan if none exists.
function mutate(roomName, fn) {
    const plan = getPlan(roomName) || emptyPlan();
    fn(plan);
    setPlan(roomName, plan);
    return plan;
}

// Forget the room's plan so planCity() rebuilds it. Keeps the segment id
// allocation so the rebuild reuses the same slot.
function dropPlan(roomName) {
    delete heap[roomName];
    const map = segmentMap();
    const id = map[roomName];
    if (id != null && RawMemory.segments) delete RawMemory.segments[id];
}

// A plan already parsed in the heap is readable without its segment.
function cached(roomName) {
    return !!heap[roomName];
}

function hasPlan(roomName) {
    if (heap[roomName]) return true;
    const map = segmentMap();
    const id = map[roomName];
    if (id == null) return false;
    const raw = (typeof RawMemory !== "undefined" && RawMemory.segments) || {};
    if (id in raw) {
        const text = raw[id];
        return typeof text === "string" && text.length > 0;
    }
    return null;
}

// Ask the server to make our plan segments readable next tick (max 10 active).
// Owned rooms first.
//
// ROADMAP 0211: the energyReport blocks live in a pseudo-key slot of the same id map (no id outside
// 10..99 is free). The slot is not kept: the report only needs to be ACTIVE to be read once after a
// reset, so it takes an active slot right after the market-history root only while that restore is
// pending (the hydrating history page waits a few ticks; no plan is displaced). Writing a segment does not
// need it active but does need the end-of-tick key count to stay <= MAX_ACTIVE: when a save found no room,
// the next activation leaves one slot free (history page and plans already in the heap give way first).
// Plans of rooms that are not ours are requested only until they are parsed, known-empty segments last, so
// a preview plan is never starved by the report or by a room that has no plan.
function activate() {
    const map = segmentMap();
    const reportKey = energyReportStore.segmentKey();
    let reportId = null;
    if (energyReportStore.wantsActive()) reportId = segmentId(reportKey);
    energyReportStore.bindSegment(reportId);
    const restoring = reportId !== null && !energyReportStore.resolved();
    const flowKey = energyFlowStore.segmentKey();
    let flowId = null;
    if (energyFlowStore.wantsActive()) flowId = segmentId(flowKey);
    energyFlowStore.bindSegment(flowId);
    const flowRestoring = flowId !== null && !energyFlowStore.resolved();
    const roiKey = activityStore.segmentKey();
    let roiId = null;
    if (activityStore.wantsActive()) roiId = segmentId(roiKey);
    activityStore.bindSegment(roiId);
    const roiRestoring = roiId !== null && !activityStore.resolved();
    let writePendingCount = 0;
    if (reportId !== null && !restoring && energyReportStore.writePending()) writePendingCount++;
    if (flowId !== null && !flowRestoring && energyFlowStore.writePending()) writePendingCount++;
    if (roiId !== null && !roiRestoring && activityStore.writePending()) writePendingCount++;
    const writing = writePendingCount > 0;
    const limit = Math.max(1, MAX_ACTIVE - writePendingCount - (statsStore.wantsSlot() ? 1 : 0));
    const ids = [];
    const push = (id) => {
        if (id != null && ids.indexOf(id) === -1 && ids.length < limit) {
            ids.push(id);
        }
    };
    // Root plus one history page while hydrating; plans still begin at 10.
    const history = marketHistory.activeSegmentIds();
    push(history[0]);
    if (restoring) push(reportId);
    if (flowRestoring) push(flowId);
    if (roiRestoring) push(roiId);
    if (!restoring && !writing) history.slice(1).forEach(push);
    const owned = new Set();
    const mine = [];
    for (const r of Game.myRooms || []) { owned.add(r.name); mine.push(r.name); }
    mine.filter((name) => !cached(name)).forEach((name) => push(map[name]));
    mine.filter(cached).forEach((name) => push(map[name]));
    const raw = RawMemory.segments || {};
    const withPlan = [], empty = [];
    for (const rn in map) {
        if (rn === reportKey || rn === flowKey || rn === roiKey || owned.has(rn) || cached(rn)) continue;
        const id = map[rn];
        const text = raw[id];
        // a segment read this tick without content holds no plan: it only gets a slot nobody else wants.
        // The finding is remembered (heap) after the segment leaves the active set, or two empty previews
        // would take turns on the one free slot and a third, wanted one would never be probed
        if (id in raw) {
            if (typeof text === "string" && text.length) delete knownEmpty[rn]; else knownEmpty[rn] = id;
        }
        (knownEmpty[rn] === id ? empty : withPlan).push(id);
    }
    withPlan.forEach(push);
    empty.forEach(push);

    if (ids.length && RawMemory.setActiveSegments) {
        RawMemory.setActiveSegments(ids);
    }
}

module.exports = {
    getPlan,
    hasPlan,
    setPlan,
    mutate,
    dropPlan,
    activate,
    segmentId,
    emptyPlan,
};
