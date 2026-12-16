"use strict";
// Terminal Nodes (Screeps World update of 2026-12-16, ROADMAP 0229).
//
// Every room holds a neutral StructureTerminalNode (STRUCTURE_TERMINAL_NODE, "terminalNode") on
// a wall tile. Per the API docs (screeps/docs api/source/Map.md, StructureTerminalNode.md):
// rooms sharing a side trade directly; other rooms are connected when each shares a side with
// a room holding an ACTIVE node of one chain of side-sharing node rooms. The terminal rooms'
// own nodes do not count. The answer is fixed for the tick (nodes active at its start).
// send()/deal() to an unconnected room return ERR_NO_PATH. A destroyed node leaves a ruin for
// 500 ticks; its replacement is inactive until it regrows to full hits (~5000 ticks). So an
// enemy cuts one of our rooms off from every non-adjacent room by killing the nodes of its
// (up to 4) side neighbours; those neighbours can still trade with it directly.
//
//   connected(a, b[, { fresh }])  may a terminal in room a reach room b this tick? true for the same room,
//                     orthogonal neighbours, a missing room name (account-wide market orders),
//                     and whenever the engine has no hasTerminalConnection (private server,
//                     smoke harness) or throws - the pre-update behaviour. The engine's answer
//                     is kept on the heap for terminalLink.cacheTicks.
//   isNode(s)         the neutral node: nobody may repair or dismantle it.
//   isolated(room)    one of our terminal rooms that reaches none of our other, non-adjacent
//                     terminal rooms. Re-checked every terminalLink.isolationCheckTicks; the
//                     transition is logged once.
const config = require("./config");

const NODE_TYPE = "terminalNode";
const MAX_CACHE = 20000;

let pairs = new Map(); // "A|B" (sorted) -> { tick, value }
const isolation = {}; // roomName -> { tick, value }

function parse(name) {
    const m = typeof name === "string" && /^([WE])(\d+)([NS])(\d+)$/.exec(name);
    if (!m) return null;
    const x = m[1] === "W" ? -Number(m[2]) - 1 : Number(m[2]);
    const y = m[3] === "N" ? -Number(m[4]) - 1 : Number(m[4]);
    return { x, y };
}

// Orthogonal neighbours always transfer directly; rooms sharing only a corner do not.
function adjacent(a, b) {
    const pa = parse(a), pb = parse(b);
    if (!pa || !pb) return false;
    return Math.abs(pa.x - pb.x) + Math.abs(pa.y - pb.y) === 1;
}

function engineCheck() {
    const map = typeof Game !== "undefined" && Game.map;
    return map && typeof map.hasTerminalConnection === "function" ? map : null;
}

function cacheTicks() {
    const value = Number(config.get("terminalLink.cacheTicks", 50));
    return Number.isFinite(value) && value >= 0 ? value : 50;
}

// Drop expired engine answers first; wipe only if the live set alone is still over the cap.
function remember(key, entry, ttl) {
    if (pairs.size >= MAX_CACHE) {
        for (const [k, v] of pairs) if (!v.adjacent && !(Game.time >= v.tick && Game.time - v.tick < ttl)) pairs.delete(k);
        if (pairs.size >= MAX_CACHE) pairs = new Map();
    }
    pairs.set(key, entry);
}

// options.fresh asks the engine again (cache refreshed) - for an irreversible send such as
// relay cargo that was already paid for.
function connected(a, b, options) {
    if (!a || !b || a === b) return true;
    const map = engineCheck();
    if (!map) return true;
    const key = a < b ? a + "|" + b : b + "|" + a;
    const ttl = Math.max(1, cacheTicks());
    const cached = pairs.get(key);
    const fresh = !!(options && options.fresh);
    if (cached && (cached.adjacent || !fresh && Game.time >= cached.tick && Game.time - cached.tick < ttl)) return cached.value;
    if (adjacent(a, b)) { remember(key, { adjacent: true, value: true }, ttl); return true; }
    let value = true;
    try { value = map.hasTerminalConnection(a, b) !== false; } catch (error) { value = true; }
    remember(key, { tick: Game.time, value }, ttl);
    return value;
}

function isNode(structure) {
    if (!structure) return false;
    const type = structure.structureType;
    if (type === NODE_TYPE) return true;
    if (typeof STRUCTURE_TERMINAL_NODE !== "undefined" && type === STRUCTURE_TERMINAL_NODE) return true;
    return !!(structure.constructor && structure.constructor.name === "StructureTerminalNode");
}

function terminalRooms() {
    const out = [];
    const rooms = typeof Game !== "undefined" && Game.rooms || {};
    for (const name in rooms) {
        const room = rooms[name];
        if (room && room.controller && room.controller.my && room.terminal) out.push(name);
    }
    return out.sort();
}

function isolationCheckTicks() {
    const value = Number(config.get("terminalLink.isolationCheckTicks", 50));
    return Number.isFinite(value) && value >= 1 ? value : 50;
}

function computeIsolated(roomName) {
    if (!engineCheck()) return false;
    const others = terminalRooms().filter((name) => name !== roomName && !adjacent(name, roomName));
    if (!others.length) return false;
    for (const other of others) if (connected(roomName, other)) return false;
    return true;
}

function isolated(roomName) {
    const state = isolation[roomName];
    if (state && Game.time >= state.tick && Game.time - state.tick < isolationCheckTicks()) return state.value;
    const value = computeIsolated(roomName);
    if (state && state.value !== value) {
        console.log("[terminalLink] " + roomName + (value ?
            " isolada: nenhuma cadeia de nós de terminal até as outras salas" :
            " reconectada à rede de nós de terminal"));
    } else if (!state && value) {
        console.log("[terminalLink] " + roomName + " isolada: nenhuma cadeia de nós de terminal até as outras salas");
    }
    isolation[roomName] = { tick: Game.time, value };
    return value;
}

// The engine answered ERR_NO_PATH: trust that over a cached "connected" until it expires.
function markDisconnected(a, b) {
    if (!a || !b || a === b || adjacent(a, b)) return;
    const key = a < b ? a + "|" + b : b + "|" + a;
    remember(key, { tick: Game.time, value: false }, Math.max(1, cacheTicks()));
}

// Tests build fresh worlds per case.
function reset() {
    pairs = new Map();
    Object.keys(isolation).forEach((name) => delete isolation[name]);
}

module.exports = { connected, markDisconnected, adjacent, isNode, isolated, reset, NODE_TYPE };
