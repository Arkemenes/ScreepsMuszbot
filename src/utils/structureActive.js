"use strict";
// ROADMAP 0199: structure.isActive() walks every structure of the room inside the engine,
// and labs/links asked it on every tick (live 2026-10-23: 22 labs ~1 CPU/tick with no
// reaction at all). Its answer only changes with the controller level or with the count
// of structures of that type (the RCL cap), so it is cached on the heap under that key.
const roomCache = require("./roomCache");

const TTL = 1500; // a safety net only: the key already covers every way the answer changes
const cache = new Map(); // structure id -> { key, tick, value }

function keyOf(structure) {
    const room = structure.room;
    const controller = room && room.controller;
    const level = controller ? (controller.my ? "" : "x") + controller.level : "-";
    let count = 0;
    try { count = room ? roomCache.structuresByType(room, structure.structureType).length : 0; } catch (e) { count = -1; }
    return level + ":" + count;
}

function isActive(structure) {
    if (!structure || typeof structure.isActive !== "function") return true;
    const key = keyOf(structure);
    const memo = cache.get(structure.id);
    // same method object too (as labPolicyRuntime's 0147 cache): a swapped one is a new answer
    if (memo && memo.key === key && memo.fn === structure.isActive && Game.time >= memo.tick &&
        Game.time - memo.tick < TTL) return memo.value;
    const value = structure.isActive();
    if (cache.size > 500) cache.clear();
    cache.set(structure.id, { key, fn: structure.isActive, tick: Game.time, value });
    return value;
}

function reset() { cache.clear(); }

module.exports = { isActive, reset };
