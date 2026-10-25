"use strict";
// Heap index of the owned structures main.js dispatches to structureLogic (ids and types, in
// Game.structures order). Walking every owned structure each tick (spawns, extensions, roads
// of a dozen rooms) to find the few towers, links and labs with logic was a fixed cost; the
// list only changes when something is built or destroyed.
//
// Rebuilt from Game.structures when it is structures.indexTicks old, after a global reset, at
// once when a cached id no longer resolves (or is no longer ours), and every tick while any
// visible room has Memory.rooms[r].defenseActive (a tower finished mid-fight must not wait).
// A structure built since the last rebuild therefore starts running within indexTicks ticks.
const config = require("./config");

let types = {}; // structureType -> true, what the index keeps
let entries = null; // [{ id, type }] in Game.structures order; null = not built
let builtAt = -1;
let liveTick = -1; // tick of the last rebuild: its objects are this tick's, no need to resolve
let live = [];
let rebuilds = 0;

function track(list) {
    types = {};
    list.forEach((t) => { types[t] = true; });
    entries = null;
}

function defenseActive() {
    if (!Memory.rooms) return false;
    for (const name in Game.rooms) {
        const mem = Memory.rooms[name];
        if (mem && mem.defenseActive) return true;
    }
    return false;
}

function rebuild() {
    rebuilds++;
    entries = [];
    live = [];
    const all = Game.structures;
    for (const id in all) {
        const s = all[id];
        if (!types[s.structureType]) continue;
        entries.push({ id: s.id || id, type: s.structureType });
        live.push(s);
    }
    builtAt = Game.time;
    liveTick = Game.time;
}

function stale() {
    return entries === null || Game.time < builtAt ||
        Game.time - builtAt >= Math.max(1, Number(config.get("structures.indexTicks", 25)) || 25) ||
        defenseActive();
}

// The tracked structures, as objects, in Game.structures order. Optionally only one type.
function resolve(type) {
    if (stale()) rebuild();
    if (liveTick !== Game.time) {
        const out = [];
        for (let i = 0; i < entries.length; i++) {
            if (type && entries[i].type !== type) continue;
            const s = Game.getObjectById(entries[i].id);
            // gone, or no longer ours (a lost room): the index is out of date
            if (!s || s.my === false) { rebuild(); break; }
            out.push(s);
        }
        if (liveTick !== Game.time) return out;
    }
    return type ? live.filter((s) => s.structureType === type) : live;
}

function reset() {
    entries = null; builtAt = -1; liveTick = -1; live = [];
}

module.exports = { track, resolve, reset, rebuildCount: () => rebuilds };
