"use strict";
// ROADMAP 0194: a creep carrying energy to a deposit (storage or container) that
// passes right next to an empty worker (builder / upgrader / helper) hands it the
// energy: the worker goes back to work without walking to the pile, the giver keeps
// what is left for the deposit. Only energy (minerals and job cargo keep their own
// destinations and ledgers), only toward a deposit (never spawn/extension/tower/lab
// energy), never a detour - nobody moves to meet anybody.
//
// CPU: runs only for a giver whose transfer to the deposit was out of range this tick
// (a failed transfer is no intent); the room's empty workers are listed once per room
// per tick from the census, and only when a giver asks; then one isNearTo per worker.
// calls/tick of the "handoff" span = handoffs made.
const config = require("./config");
const census = require("./census");
const cpuMeter = require("./cpuMeter");
const reservations = require("./reservations");

const RECEIVERS = ["builder", "upgrader", "helper"];

let tick = -1;
let byRoom = new Map(); // room name -> empty workers not served yet this tick

function hungry(roomName) {
    if (tick !== Game.time) {
        tick = Game.time;
        byRoom = new Map();
    }
    let list = byRoom.get(roomName);
    if (!list) {
        list = [];
        for (const role of RECEIVERS) {
            for (const c of census.creepsByRole(roomName, role)) {
                if (!c.spawning && c.store.getUsedCapacity(RESOURCE_ENERGY) === 0) list.push(c);
            }
        }
        byRoom.set(roomName, list);
    }
    return list;
}

function isDeposit(target) {
    return !!target && (target.structureType === STRUCTURE_STORAGE || target.structureType === STRUCTURE_CONTAINER);
}

// For a giver that is NOT in range of its deposit `target` this tick. Returns the
// energy handed over (0 when nothing happened).
function offer(creep, target) {
    if (!isDeposit(target) || config.get("handoff.enabled", true) === false) return 0;
    const energy = creep.store[RESOURCE_ENERGY] || 0;
    if (energy < config.get("handoff.minAmount", 50)) return 0;
    const list = hungry(creep.room.name);
    for (let i = 0; i < list.length; i++) {
        const worker = list[i];
        if (!creep.pos.isNearTo(worker)) continue;
        const amount = Math.min(energy, worker.store.getFreeCapacity(RESOURCE_ENERGY));
        if (amount <= 0 || creep.transfer(worker, RESOURCE_ENERGY, amount) !== OK) continue;
        list.splice(i, 1);
        reservations.release(worker); // its pile is free for someone else again
        cpuMeter.record("spans", "handoff", 0);
        return amount;
    }
    return 0;
}

module.exports = { offer, isDeposit, RECEIVERS };
