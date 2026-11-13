"use strict";
// ROADMAP 0225 (ARK-358): the engine JSON.stringifies Memory after the loop only on a tick
// where RawMemory._parsed is set (~1.75 CPU for 187 KB). utils/memory keeps the live object
// on the heap, so it hands it over one tick in memory.flushEvery and the others cost nothing.
// A global reset then loses at most flushEvery - 1 ticks of Memory changes, so the actions
// whose bookkeeping must not be lost (a spawned creep's memory, a market deal, a terminal
// send) ask for a flush on their own tick: request(), or intent(key) from utils/intentMeter.
const config = require("./config");

const DEFAULT_INTENTS = [
    "spawn.spawnCreep", "terminal.send", "nuker.launchNuke", "controller.activateSafeMode",
    "controller.unclaim", "creep.claimController", "lab.boostCreep", "lab.unboostCreep",
];

let lastFlush = -1;
let requested = false;
let intentSet = null;
let intentTick = -1;

function every() {
    const n = Math.floor(Number(config.get("memory.flushEvery", 5)));
    return n >= 1 ? n : 1;
}

function request() {
    requested = true;
}

// Called for every OK intent: the configured list is read once per tick.
function intent(key) {
    if (requested) return;
    if (intentTick !== Game.time) {
        intentTick = Game.time;
        const list = config.get("memory.flushIntents", DEFAULT_INTENTS);
        intentSet = new Set(Array.isArray(list) ? list : DEFAULT_INTENTS);
    }
    if (intentSet.has(key)) requested = true;
}

function due(force) {
    return !!force || requested || lastFlush < 0 || Game.time < lastFlush || Game.time - lastFlush >= every();
}

function done() {
    lastFlush = Game.time;
    requested = false;
}

function reset() {
    lastFlush = -1;
    requested = false;
    intentSet = null;
    intentTick = -1;
}

module.exports = { request, intent, due, done, every, reset, DEFAULT_INTENTS };
