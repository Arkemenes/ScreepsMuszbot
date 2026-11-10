"use strict";
// ROADMAP 0223: Memory.stats lives in the heap and reaches the exporter through one segment.
//
// The engine serializes Memory on every tick, and stats are rebuilt only every 60 ticks and
// read about once a minute. attach() keeps Memory.stats as the property every module already
// uses, but non-enumerable, so JSON.stringify leaves it out. flush() publishes it to SEGMENT.
//
// A global reset starts from an empty object: the first stats() call rebuilds everything that
// matters, and what it cannot rebuild only fills a gap until the next window closes.
const config = require("./config");

// Fixed because the exporter has to know it; planStore never allocates it.
const SEGMENT = 99;
const SEGMENTS_PER_TICK = 10;
// Dropped in this order when the payload does not fit: the largest, least urgent detail first.
const DROP_ORDER = ["market", "activities", "economy", "rooms"];

let lastFlush = -Infinity;
let lastWarning = -Infinity;
let deferred = false;
let cleared = false;

function enabled() {
    return config.get("stats.segment.enabled", true) !== false;
}

function flushTicks() {
    return Math.max(1, Number(config.get("stats.segment.flushTicks", 12)) || 12);
}

function attach() {
    const current = Object.getOwnPropertyDescriptor(Memory, "stats");
    if (!enabled()) {
        // Rollback takes effect at once, without waiting for a global reset.
        if (current && !current.enumerable) Memory.stats = Object.assign({}, delete Memory.stats && current.value);
        return;
    }
    if (current && !current.enumerable) return;
    Object.defineProperty(Memory, "stats", {
        value: current && current.value ? current.value : {},
        writable: true, configurable: true, enumerable: false,
    });
}

function dueAt(tick) {
    return tick < lastFlush || tick - lastFlush >= flushTicks();
}

// True after a flush found no free segment: planStore then leaves one on its next request,
// the same way the other segment stores do. Most flushes find room and take no plan's slot.
function wantsSlot() {
    return enabled() && deferred;
}

function serialize(stats) {
    const max = Number(config.get("stats.segment.maxChars", 100 * 1024));
    let text = JSON.stringify(stats);
    if (text.length <= max) return text;
    const trimmed = Object.assign({}, stats);
    for (const key of DROP_ORDER) {
        delete trimmed[key];
        text = JSON.stringify(trimmed);
        if (text.length <= max) break;
    }
    if (Game.time < lastWarning || Game.time - lastWarning >= 1000) {
        lastWarning = Game.time;
        console.log("[statsStore] stats above " + max + " chars: detail dropped from the published segment");
    }
    return text.length <= max ? text : null;
}

function hasRoom() {
    return SEGMENT in RawMemory.segments || Object.keys(RawMemory.segments).length < SEGMENTS_PER_TICK;
}

function flush() {
    if (!enabled()) {
        // Segments persist: an old payload would keep the exporter on frozen numbers.
        if (!cleared && RawMemory.segments && hasRoom()) {
            RawMemory.segments[SEGMENT] = "";
            cleared = true;
        }
        return false;
    }
    cleared = false;
    if (!Memory.stats || !RawMemory.segments || !dueAt(Game.time)) return false;
    // The engine rejects an eleventh segment: wait for the slot planStore frees.
    if (!hasRoom()) {
        deferred = true;
        return false;
    }
    const text = serialize(Memory.stats);
    // A payload that cannot fit waits for the next interval, not for the next tick.
    lastFlush = Game.time;
    deferred = false;
    if (text === null) return false;
    RawMemory.segments[SEGMENT] = text;
    return true;
}

// Tests start each case from a clean heap.
function reset() {
    lastFlush = -Infinity;
    lastWarning = -Infinity;
    deferred = false;
    cleared = false;
}

module.exports = { SEGMENT, attach, flush, wantsSlot, reset };
