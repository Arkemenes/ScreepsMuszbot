"use strict";
// ROADMAP 0213 B: Energy Sankey (Memory.stats.economy).
// Accumulates energy sources and sinks per owned room over a paired window of
// stats.flows.energy.windowTicks (default ~1000 ticks).
//
// Sources: harvest, remote harvest, bought, terminal-in (from own rooms), from reserve, other.
// Sinks: controllers, creeps by purpose, build+repair, market sale, terminal-out (to own rooms),
//        to reserve, fees, other, unaccounted.
//
// In each room:
//   sources - sinks - reserveDelta - fees = unaccounted
//   conservation: sources == sinks + reserveDelta + fees + unaccounted
//
// The window closes atomically and rates (value / ticks) are published in Memory.stats.economy.
// Persists through utils/energyFlowStore across heap and global resets (ROADMAP 0211 pattern).
const config = require("./config");
const cpuMeter = require("./cpuMeter");
const energyLedger = require("./energyLedger");
const energyFlowStore = require("./energyFlowStore");
const roomCache = require("./roomCache");
const census = require("./census");

const CFG = "stats.flows.energy.";
const FLOW_HOOKED = Symbol("energyFlowHook");

let spawnListener = null;
let renewListener = null;
let boostListener = null;

function setSpawnListener(fn) { spawnListener = fn; }
function setRenewListener(fn) { renewListener = fn; }
function setBoostListener(fn) { boostListener = fn; }

let win = freshWindow();
let published = null;
let curTick = -1;

let curTickHooks = -1;
const curTickHarvestCreeps = new Set();
let curTickSourceRemaining = map();
const curTickSpawns = new Set();
const curTickRenews = new Set();
const curTickLinks = new Set();
const curTickLabs = new Set();
const curTickPowerSpawns = new Set();
const curTickFactories = new Set();
const curTickNukers = new Set();

function ensureHookTick() {
    const now = typeof Game !== "undefined" ? Game.time : 0;
    if (now !== curTickHooks) {
        curTickHooks = now;
        curTickHarvestCreeps.clear();
        curTickSourceRemaining = map();
        curTickSpawns.clear();
        curTickRenews.clear();
        curTickLinks.clear();
        curTickLabs.clear();
        curTickPowerSpawns.clear();
        curTickFactories.clear();
        curTickNukers.clear();
    }
    return now;
}

function map() {
    return Object.create(null);
}

function freshWindow() {
    return {
        ticks: 0,
        from: null,
        to: null,
        rooms: map(),
        transfers: [], // [[from, to, sent, arrived]]
    };
}

function freshRoom() {
    return {
        reserveStart: null,
        reserveEnd: null,
        bufferStart: null,
        bufferEnd: null,
        sources: map(),
        sinks: map(),
        fees: 0,
        remotes: map(),
        creepSinks: map(),
        tickCreepSpawn: 0,
    };
}

function destinationOfCreep(homeRoom, mem) {
    if (!mem) return "creeps: home";
    if (typeof mem === "string") {
        if (mem.indexOf("creeps:") === 0) return mem;
        if (mem === "home") return "creeps: home";
        if (mem.indexOf("remote ") === 0 || mem.indexOf("chest ") === 0 || mem.indexOf("loot ") === 0) {
            return "creeps: " + mem;
        }
        return "creeps: " + mem;
    }
    const role = mem.role;
    const target = mem.targetRoom || mem.lootRoom;
    if (role === "looter" || mem.lootId || mem.mission === "loot") {
        const r = target || (mem.home && mem.home !== homeRoom ? mem.home : null);
        return r ? "creeps: chest " + r : "creeps: chest";
    }
    if (role === "remoteMiner" || role === "remoteHauler" || role === "reserver" || mem.mission === "reserve") {
        return target ? "creeps: remote " + target : "creeps: home";
    }
    if (mem.squadId && typeof Memory !== "undefined" && Memory.squads && Memory.squads[mem.squadId]) {
        const squadRoom = Memory.squads[mem.squadId].room;
        if (squadRoom) return "creeps: remote " + squadRoom;
    }
    if (target && target !== homeRoom) {
        return "creeps: remote " + target;
    }
    return "creeps: home";
}

function recordCreepSpawn(roomName, targetOrMem, amount) {
    if (!roomName || !(amount > 0)) return;
    const dest = destinationOfCreep(roomName, targetOrMem);
    const r = roomSlot(roomName);
    r.creepSinks[dest] = (r.creepSinks[dest] || 0) + amount;
    r.tickCreepSpawn = (r.tickCreepSpawn || 0) + amount;
}

function round(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.round(value * 1000) / 1000;
}

function enabled() {
    return config.get(CFG + "enabled", true) !== false;
}

function intCfg(name, fallback) {
    const n = Math.floor(Number(config.get(CFG + name, fallback)));
    return n >= 1 ? n : fallback;
}

function roomSlot(name) {
    if (!win.rooms[name]) win.rooms[name] = freshRoom();
    return win.rooms[name];
}

function getReserve(room) {
    if (!room) return 0;
    const storage = room.storage;
    const terminal = room.terminal;
    let total = 0;
    if (storage && storage.store) total += storage.store[RESOURCE_ENERGY] || 0;
    if (terminal && terminal.store) total += terminal.store[RESOURCE_ENERGY] || 0;
    return total;
}

function getBuffers(room) {
    if (!room) return 0;
    if (typeof room._mockBuffers === "number") return room._mockBuffers;
    let total = 0;
    try {
        if (typeof room.find !== "function") return 0;
        const types = [
            typeof STRUCTURE_CONTAINER !== "undefined" ? STRUCTURE_CONTAINER : "container",
            typeof STRUCTURE_SPAWN !== "undefined" ? STRUCTURE_SPAWN : "spawn",
            typeof STRUCTURE_EXTENSION !== "undefined" ? STRUCTURE_EXTENSION : "extension",
            typeof STRUCTURE_TOWER !== "undefined" ? STRUCTURE_TOWER : "tower",
            typeof STRUCTURE_LAB !== "undefined" ? STRUCTURE_LAB : "lab",
            typeof STRUCTURE_LINK !== "undefined" ? STRUCTURE_LINK : "link",
            typeof STRUCTURE_FACTORY !== "undefined" ? STRUCTURE_FACTORY : "factory",
            typeof STRUCTURE_POWER_SPAWN !== "undefined" ? STRUCTURE_POWER_SPAWN : "powerSpawn",
            typeof STRUCTURE_NUKER !== "undefined" ? STRUCTURE_NUKER : "nuker",
        ];
        for (let i = 0; i < types.length; i++) {
            const list = roomCache.structuresByType(room, types[i]);
            if (list) {
                for (let j = 0; j < list.length; j++) {
                    const s = list[j];
                    if (s && s.store) total += s.store[RESOURCE_ENERGY] || 0;
                    else if (s && s.energy) total += s.energy;
                }
            }
        }
        const dropped = roomCache.droppedResources(room);
        if (dropped) {
            for (let i = 0; i < dropped.length; i++) {
                const d = dropped[i];
                if (d && (d.resourceType === RESOURCE_ENERGY || (!d.resourceType && d.amount))) {
                    total += d.amount || 0;
                }
            }
        }
        const creeps = census.allInRoom(room.name);
        if (creeps) {
            for (let i = 0; i < creeps.length; i++) {
                const c = creeps[i];
                if (c && c.store) total += c.store[RESOURCE_ENERGY] || 0;
            }
        }
    } catch (_) {}
    return total;
}

function recordHarvest(roomName, amount) {
    if (!roomName || !(amount > 0)) return;
    const r = roomSlot(roomName);
    r.sources.harvest = (r.sources.harvest || 0) + amount;
}

function recordRemote(homeRoom, targetRoom, amount) {
    if (!homeRoom || !targetRoom || !(amount > 0)) return;
    const r = roomSlot(homeRoom);
    r.remotes[targetRoom] = (r.remotes[targetRoom] || 0) + amount;
}

function recordBought(roomName, amount) {
    if (!roomName || !(amount > 0)) return;
    const r = roomSlot(roomName);
    r.sources.bought = (r.sources.bought || 0) + amount;
}

function recordMarketSale(roomName, amount) {
    if (!roomName || !(amount > 0)) return;
    const r = roomSlot(roomName);
    r.sinks.market = (r.sinks.market || 0) + amount;
}

function recordTerminal(fromRoom, toRoom, sent, arrived, fee) {
    if (!fromRoom || !toRoom || !(sent > 0 || arrived > 0)) return;
    const actualFee = fee !== undefined && fee >= 0 ? fee : Math.max(0, sent - arrived);
    const actualArrived = arrived !== undefined && arrived >= 0 ? arrived : Math.max(0, sent - actualFee);
    const actualSent = sent !== undefined && sent >= 0 ? sent : actualArrived + actualFee;

    const src = roomSlot(fromRoom);
    src.sinks["to own rooms"] = (src.sinks["to own rooms"] || 0) + actualArrived;
    src.fees += actualFee;

    const dst = roomSlot(toRoom);
    dst.sources["from own rooms"] = (dst.sources["from own rooms"] || 0) + actualArrived;

    win.transfers.push([fromRoom, toRoom, actualSent, actualArrived]);
}

function recordSink(roomName, category, amount) {
    if (!roomName || !category || !(amount > 0)) return;
    const r = roomSlot(roomName);
    r.sinks[category] = (r.sinks[category] || 0) + amount;
}

function recordSource(roomName, category, amount) {
    if (!roomName || !category || !(amount > 0)) return;
    const r = roomSlot(roomName);
    r.sources[category] = (r.sources[category] || 0) + amount;
}

function installCreepHook() {
    if (typeof Creep === "undefined" || !Creep.prototype) return;
    const orig = Creep.prototype.harvest;
    if (typeof orig !== "function" || orig[FLOW_HOOKED]) return;
    const wrapped = function (target) {
        const res = orig.apply(this, arguments);
        if (res === OK && target && enabled()) {
            try {
                // Must be a valid energy source (minerals/deposits have undefined target.energy and must NOT count)
                if (typeof target.energy !== "number" || target.energy <= 0) return res;

                const now = ensureHookTick();

                // Prevent double booking from stacked wrappers or duplicate calls on the same creep in the same tick
                const creepKey = this.id || this.name || this;
                if (curTickHarvestCreeps.has(creepKey)) return res;
                curTickHarvestCreeps.add(creepKey);

                let work = 0;
                if (this.body) {
                    for (let i = 0; i < this.body.length; i++) {
                        const part = this.body[i];
                        if ((part.type || part) === WORK) work++;
                    }
                }
                const power = typeof HARVEST_POWER !== "undefined" ? HARVEST_POWER : 2;
                const capacity = work * power;

                // Physical source cap: cannot book more per source in a tick than the source has left
                const sourceKey = target.id || target;
                let remaining = target.energy;
                if (curTickSourceRemaining[sourceKey] !== undefined) {
                    remaining = curTickSourceRemaining[sourceKey];
                }
                const amount = Math.min(remaining, capacity);
                curTickSourceRemaining[sourceKey] = Math.max(0, remaining - amount);

                if (amount > 0) {
                    const targetRoom = (target.room && target.room.name) || (this.room && this.room.name);
                    const home = (this.memory && this.memory.home) || (this.room && this.room.name);
                    const isOwn = target.room && target.room.controller && target.room.controller.my;
                    if (isOwn) {
                        recordHarvest(targetRoom, amount);
                    } else if (home && targetRoom) {
                        recordRemote(home, targetRoom, amount);
                    }
                }
            } catch (_) {}
        }
        return res;
    };
    wrapped[FLOW_HOOKED] = true;
    Creep.prototype.harvest = wrapped;
}

function installLinkHook() {
    if (typeof StructureLink === "undefined" || !StructureLink.prototype) return;
    const orig = StructureLink.prototype.transferEnergy;
    if (typeof orig !== "function" || orig[FLOW_HOOKED]) return;
    const wrapped = function (target, amount) {
        const res = orig.apply(this, arguments);
        if (res === OK && enabled()) {
            try {
                ensureHookTick();
                const linkKey = this.id || this;
                if (curTickLinks.has(linkKey)) return res;
                curTickLinks.add(linkKey);

                const ratio = typeof LINK_LOSS_RATIO !== "undefined" ? LINK_LOSS_RATIO : 0.03;
                const xfer = amount !== undefined ? amount : (this.store ? this.store[RESOURCE_ENERGY] : 0);
                const loss = Math.ceil((xfer || 0) * ratio);
                const roomName = this.room && this.room.name;
                if (loss > 0 && roomName) {
                    recordSink(roomName, "link loss", loss);
                }
            } catch (_) {}
        }
        return res;
    };
    wrapped[FLOW_HOOKED] = true;
    StructureLink.prototype.transferEnergy = wrapped;
}

function installLabHook() {
    if (typeof StructureLab === "undefined" || !StructureLab.prototype) return;
    const orig = StructureLab.prototype.boostCreep;
    if (typeof orig !== "function" || orig[FLOW_HOOKED]) return;
    const wrapped = function (creep, bodyPartsCount) {
        const res = orig.apply(this, arguments);
        if (res === OK) {
            try {
                ensureHookTick();
                const labKey = this.id || this;
                if (!curTickLabs.has(labKey)) {
                    curTickLabs.add(labKey);

                    let parts = bodyPartsCount;
                    if (parts === undefined && creep && Array.isArray(creep.body)) {
                        parts = creep.body.length;
                    }
                    const boostPower = typeof LAB_BOOST_ENERGY !== "undefined" ? LAB_BOOST_ENERGY : 20;
                    const cost = (parts > 0 ? parts : 1) * boostPower;
                    const roomName = this.room && this.room.name;
                    if (cost > 0 && roomName && enabled()) {
                        recordSink(roomName, "labs", cost);
                    }
                    if (boostListener) {
                        try { boostListener(this, creep, parts > 0 ? parts : 1, cost); } catch (_) {}
                    }
                }
            } catch (_) {}
        }
        return res;
    };
    wrapped[FLOW_HOOKED] = true;
    StructureLab.prototype.boostCreep = wrapped;
}

function installPowerSpawnHook() {
    if (typeof StructurePowerSpawn === "undefined" || !StructurePowerSpawn.prototype) return;
    const orig = StructurePowerSpawn.prototype.processPower;
    if (typeof orig !== "function" || orig[FLOW_HOOKED]) return;
    const wrapped = function () {
        const res = orig.apply(this, arguments);
        if (res === OK && enabled()) {
            try {
                ensureHookTick();
                const key = this.id || this;
                if (curTickPowerSpawns.has(key)) return res;
                curTickPowerSpawns.add(key);

                const cost = typeof POWER_SPAWN_ENERGY_RATIO !== "undefined" ? POWER_SPAWN_ENERGY_RATIO : 50;
                const roomName = this.room && this.room.name;
                if (cost > 0 && roomName) {
                    recordSink(roomName, "power spawn", cost);
                }
            } catch (_) {}
        }
        return res;
    };
    wrapped[FLOW_HOOKED] = true;
    StructurePowerSpawn.prototype.processPower = wrapped;
}

function installFactoryHook() {
    if (typeof StructureFactory === "undefined" || !StructureFactory.prototype) return;
    const orig = StructureFactory.prototype.produce;
    if (typeof orig !== "function" || orig[FLOW_HOOKED]) return;
    const wrapped = function (resourceType) {
        const res = orig.apply(this, arguments);
        if (res === OK && enabled()) {
            try {
                ensureHookTick();
                const key = this.id || this;
                if (curTickFactories.has(key)) return res;
                curTickFactories.add(key);

                if (typeof COMMODITIES !== "undefined" && COMMODITIES[resourceType]) {
                    const comps = COMMODITIES[resourceType].components;
                    const energy = comps && comps[RESOURCE_ENERGY] || 0;
                    const roomName = this.room && this.room.name;
                    if (energy > 0 && roomName) {
                        recordSink(roomName, "factory", energy);
                    }
                }
            } catch (_) {}
        }
        return res;
    };
    wrapped[FLOW_HOOKED] = true;
    StructureFactory.prototype.produce = wrapped;
}

function installNukerHook() {
    if (typeof StructureNuker === "undefined" || !StructureNuker.prototype) return;
    const orig = StructureNuker.prototype.launchNuke;
    if (typeof orig !== "function" || orig[FLOW_HOOKED]) return;
    const wrapped = function () {
        const res = orig.apply(this, arguments);
        if (res === OK && enabled()) {
            try {
                ensureHookTick();
                const key = this.id || this;
                if (curTickNukers.has(key)) return res;
                curTickNukers.add(key);

                const cost = typeof NUKER_ENERGY_CAPACITY !== "undefined" ? NUKER_ENERGY_CAPACITY : 300000;
                const roomName = this.room && this.room.name;
                if (cost > 0 && roomName) {
                    recordSink(roomName, "nuker", cost);
                }
            } catch (_) {}
        }
        return res;
    };
    wrapped[FLOW_HOOKED] = true;
    StructureNuker.prototype.launchNuke = wrapped;
}

const DEFAULT_BODYPART_COST = {
    move: 50, work: 100, carry: 50, attack: 80,
    ranged_attack: 150, heal: 250, claim: 600, tough: 10,
};

function installSpawnHook() {
    if (typeof StructureSpawn === "undefined" || !StructureSpawn.prototype) return;
    const orig = StructureSpawn.prototype.spawnCreep;
    if (typeof orig !== "function" || orig[FLOW_HOOKED]) return;
    const wrapped = function (body, name, opts) {
        const res = orig.apply(this, arguments);
        // dryRun answers OK without spawning anything: no energy is spent
        if (res === OK && !(opts && opts.dryRun)) {
            try {
                ensureHookTick();
                const key = this.id || this.name || this;
                if (!curTickSpawns.has(key)) {
                    curTickSpawns.add(key);

                    let cost = 0;
                    if (Array.isArray(body)) {
                        for (let i = 0; i < body.length; i++) {
                            const part = body[i];
                            const type = (part && part.type) || part;
                            const partCost = (typeof BODYPART_COST !== "undefined" && BODYPART_COST[type]) || DEFAULT_BODYPART_COST[type] || 0;
                            cost += partCost;
                        }
                    }
                    const roomName = this.room && this.room.name;
                    const mem = (opts && opts.memory) || {};
                    if (cost > 0 && roomName && enabled()) {
                        recordCreepSpawn(roomName, mem, cost);
                    }
                    if (spawnListener) {
                        try { spawnListener(this, body, name, opts, cost); } catch (_) {}
                    }
                }
            } catch (_) {}
        }
        return res;
    };
    wrapped[FLOW_HOOKED] = true;
    StructureSpawn.prototype.spawnCreep = wrapped;
}

function installRenewHook() {
    if (typeof StructureSpawn === "undefined" || !StructureSpawn.prototype) return;
    const orig = StructureSpawn.prototype.renewCreep;
    if (typeof orig !== "function" || orig[FLOW_HOOKED]) return;
    const wrapped = function (target) {
        const res = orig.apply(this, arguments);
        if (res === OK && target) {
            try {
                ensureHookTick();
                const key = (this.id || this.name || this) + ":" + (target.id || target.name || target);
                if (!curTickRenews.has(key)) {
                    curTickRenews.add(key);

                    const roomName = this.room && this.room.name;
                    const bodyLen = (target.body && target.body.length) || 1;
                    const spawnPower = typeof CREEP_SPAWN_POWER !== "undefined" ? CREEP_SPAWN_POWER : 1;
                    const cost = Math.ceil(200 / bodyLen / spawnPower);
                    if (cost > 0 && roomName && enabled()) {
                        recordCreepSpawn(roomName, target.memory, cost);
                    }
                    if (renewListener) {
                        try { renewListener(this, target, cost); } catch (_) {}
                    }
                }
            } catch (_) {}
        }
        return res;
    };
    wrapped[FLOW_HOOKED] = true;
    StructureSpawn.prototype.renewCreep = wrapped;
}

function installHooks() {
    installCreepHook();
    installLinkHook();
    installLabHook();
    installPowerSpawnHook();
    installFactoryHook();
    installNukerHook();
    installSpawnHook();
    installRenewHook();
}

function onRestore(payload) {
    if (!payload || !payload.data) return;
    const data = payload.data;
    if (data.published) {
        published = Object.assign({}, data.published);
        const gap = typeof Game !== "undefined" && payload.tick ? Game.time - payload.tick : 0;
        if (gap > 0 && published.ticks) {
            published.coverage = round(published.ticks / (published.ticks + gap));
        }
    }
    if (data.win) {
        win = data.win;
        if (typeof Game !== "undefined" && payload.tick < Game.time && win.from !== null) {
            win.to = Game.time;
        }
    }
}

function close(now) {
    const n = Math.max(1, win.ticks);
    const topN = intCfg("remotesTopN", 6);
    const roomMap = map();
    const myRooms = (typeof Game !== "undefined" && Game.myRooms) || [];
    const myRoomsByName = map();
    for (const r of myRooms) myRoomsByName[r.name] = r;

    const allRoomNames = new Set([...Object.keys(win.rooms), ...Object.keys(myRoomsByName)]);

    let totalIn = 0;
    let totalReserveEnd = 0;
    let totalBufferEnd = 0;
    let totalCtrl = 0;
    let totalSinks = 0;
    let totalUnaccounted = 0;
    let totalUncertainty = 0;
    let totalToReserve = 0;
    let totalFromReserve = 0;
    let totalToBuffers = 0;
    let totalFromBuffers = 0;

    for (const name of allRoomNames) {
        const rData = win.rooms[name] || freshRoom();
        const roomObj = myRoomsByName[name];
        const rcl = roomObj && roomObj.controller ? roomObj.controller.level : 0;
        const isHub = roomObj && (roomObj.memory && roomObj.memory.isHub ||
                                 (roomObj.storage && roomObj.terminal)) ? 1 : 0;

        const currentReserve = roomObj ? getReserve(roomObj) : (rData.reserveEnd || 0);
        rData.reserveEnd = currentReserve;
        totalReserveEnd += currentReserve;

        const currentBuffer = roomObj ? getBuffers(roomObj) : (rData.bufferEnd || 0);
        rData.bufferEnd = currentBuffer;
        totalBufferEnd += currentBuffer;

        const startReserve = rData.reserveStart !== null ? rData.reserveStart : currentReserve;
        const actualDelta = currentReserve - startReserve;

        const startBuffer = rData.bufferStart !== null ? rData.bufferStart : currentBuffer;
        const actualBufferDelta = currentBuffer - startBuffer;

        if (rData.creepSinks) {
            for (const dest in rData.creepSinks) {
                const amt = rData.creepSinks[dest];
                if (amt > 0) recordSink(name, dest, amt);
            }
            rData.creepSinks = map();
        }

        // Sources
        let roomSources = 0;
        const srcList = [];

        for (const k in rData.sources) {
            const val = rData.sources[k];
            if (val > 0) {
                srcList.push({ name: k, val });
                roomSources += val;
                if (k !== "from own rooms" && k !== "from reserve" && k !== "from buffers") totalIn += val;
            }
        }

        // Remotes top-N + "remote other"
        const remoteEntries = [];
        for (const k in rData.remotes) {
            const val = rData.remotes[k];
            if (val > 0) remoteEntries.push({ name: "remote " + k, val });
        }
        remoteEntries.sort((a, b) => b.val - a.val || (a.name < b.name ? -1 : 1));
        const keptRemotes = remoteEntries.slice(0, topN);
        let remOther = 0;
        for (let i = topN; i < remoteEntries.length; i++) remOther += remoteEntries[i].val;
        for (const entry of keptRemotes) {
            srcList.push(entry);
            roomSources += entry.val;
            totalIn += entry.val;
        }
        if (remOther > 0) {
            srcList.push({ name: "remote other", val: remOther });
            roomSources += remOther;
            totalIn += remOther;
        }

        // Sinks
        let roomSinks = 0;
        const dstList = [];
        const remoteCreepEntries = [];

        for (const k in rData.sinks) {
            const val = rData.sinks[k];
            if (val > 0) {
                if (k.indexOf("creeps: remote ") === 0) {
                    remoteCreepEntries.push({ name: k, val });
                } else {
                    dstList.push({ name: k, val });
                    roomSinks += val;
                    if (k === "controllers") totalCtrl += val;
                    totalSinks += val;
                }
            }
        }

        if (remoteCreepEntries.length > 0) {
            remoteCreepEntries.sort((a, b) => b.val - a.val || (a.name < b.name ? -1 : 1));
            const keptRemoteCreeps = remoteCreepEntries.slice(0, topN);
            let remCreepOther = 0;
            for (let i = topN; i < remoteCreepEntries.length; i++) remCreepOther += remoteCreepEntries[i].val;
            for (const entry of keptRemoteCreeps) {
                dstList.push(entry);
                roomSinks += entry.val;
                totalSinks += entry.val;
            }
            if (remCreepOther > 0) {
                dstList.push({ name: "creeps: remote other", val: remCreepOther });
                roomSinks += remCreepOther;
                totalSinks += remCreepOther;
            }
        }

        const topSinks = intCfg("topSinks", 14);
        if (dstList.length > topSinks) {
            const standardSinks = new Set([
                "controllers", "creeps: home", "build+repair", "spawn", "towers",
                "link loss", "labs", "market", "to own rooms", "fees", "other",
                "to reserve", "to buffers"
            ]);
            const keep = [];
            const candidates = [];
            for (const entry of dstList) {
                if (standardSinks.has(entry.name) || entry.name.indexOf("creeps:") === 0) {
                    keep.push(entry);
                } else {
                    candidates.push(entry);
                }
            }
            if (keep.length + candidates.length > topSinks) {
                candidates.sort((a, b) => b.val - a.val);
                const slotsLeft = Math.max(0, topSinks - keep.length);
                let foldedVal = 0;
                for (let i = 0; i < candidates.length; i++) {
                    if (i < slotsLeft) keep.push(candidates[i]);
                    else foldedVal += candidates[i].val;
                }
                if (foldedVal > 0) {
                    const existingOther = keep.find((e) => e.name === "other");
                    if (existingOther) existingOther.val += foldedVal;
                    else keep.push({ name: "other", val: foldedVal });
                }
                dstList.length = 0;
                dstList.push(...keep);
            }
        }

        if (rData.fees > 0) {
            dstList.push({ name: "fees", val: rData.fees });
            roomSinks += rData.fees;
            totalSinks += rData.fees;
        }

        const reserveMode = config.get(CFG + "reserveMode", "stock");
        const foldBuffers = config.get(CFG + "foldBuffers", false);

        let toReserve = 0;
        let fromReserve = 0;
        let toBuffers = 0;
        let fromBuffers = 0;
        let reserveDelta = actualDelta;
        let bufferDelta = actualBufferDelta;

        if (reserveMode === "net") {
            const net = roomSources - roomSinks;
            if (net > 0) toReserve = net;
            else if (net < 0) fromReserve = -net;
            reserveDelta = net;
            bufferDelta = 0;
            toBuffers = 0;
            fromBuffers = 0;
        } else if (foldBuffers) {
            reserveDelta = actualDelta + actualBufferDelta;
            toReserve = Math.max(0, reserveDelta);
            fromReserve = Math.max(0, -reserveDelta);
            bufferDelta = 0;
            toBuffers = 0;
            fromBuffers = 0;
        } else {
            reserveDelta = actualDelta;
            toReserve = Math.max(0, reserveDelta);
            fromReserve = Math.max(0, -reserveDelta);

            bufferDelta = actualBufferDelta;
            toBuffers = Math.max(0, bufferDelta);
            fromBuffers = Math.max(0, -bufferDelta);
        }

        if (fromReserve > 0) {
            srcList.push({ name: "from reserve", val: fromReserve });
            roomSources += fromReserve;
            totalFromReserve += fromReserve;
        }

        if (toReserve > 0) {
            dstList.push({ name: "to reserve", val: toReserve });
            roomSinks += toReserve;
            totalSinks += toReserve;
            totalToReserve += toReserve;
        }

        if (fromBuffers > 0) {
            srcList.push({ name: "from buffers", val: fromBuffers });
            roomSources += fromBuffers;
            totalFromBuffers += fromBuffers;
        }

        if (toBuffers > 0) {
            dstList.push({ name: "to buffers", val: toBuffers });
            roomSinks += toBuffers;
            totalSinks += toBuffers;
            totalToBuffers += toBuffers;
        }

        // Residual: unaccounted = sources - sinks - reserveDelta - bufferDelta - fees
        // Equivalent to: roomSources - roomSinks
        const unaccounted = roomSources - roomSinks;
        totalUnaccounted += unaccounted;
        totalUncertainty += Math.abs(unaccounted);

        if (unaccounted > 0) {
            dstList.push({ name: "unaccounted", val: unaccounted });
            roomSinks += unaccounted;
        } else if (unaccounted < 0) {
            srcList.push({ name: "unaccounted", val: -unaccounted });
            roomSources += -unaccounted;
        }

        srcList.sort((a, b) => b.val - a.val || (a.name < b.name ? -1 : 1));
        dstList.sort((a, b) => b.val - a.val || (a.name < b.name ? -1 : 1));

        roomMap[name] = {
            hub: isHub,
            rcl,
            residual: round(unaccounted / n),
            reserveDelta: round(actualDelta / n),
            bufferDelta: round(actualBufferDelta / n),
            stockDelta: round((actualDelta + actualBufferDelta) / n),
            src: srcList.map((e) => [e.name, round(e.val / n)]),
            dst: dstList.map((e) => [e.name, round(e.val / n)]),
        };
    }

    // Transfers: collapse by [from, to] pair and normalize per tick
    const transferMap = map();
    let totalTerminalSent = 0;
    let totalTerminalArrived = 0;
    for (const t of win.transfers) {
        const key = t[0] + ">" + t[1];
        if (!transferMap[key]) transferMap[key] = { from: t[0], to: t[1], sent: 0, arrived: 0 };
        transferMap[key].sent += t[2];
        transferMap[key].arrived += t[3];
        totalTerminalSent += t[2];
        totalTerminalArrived += t[3];
    }
    const totalTerminalFee = Math.max(0, totalTerminalSent - totalTerminalArrived);
    const transferList = Object.values(transferMap).map((t) => [
        t.from,
        t.to,
        round(t.sent / n),
        round(t.arrived / n),
    ]);
    transferList.sort((a, b) => b[2] - a[2] || (a[0] < b[0] ? -1 : 1));

    const totalSpan = win.to && win.from ? Math.max(1, win.to - win.from + 1) : n;
    const coverage = Math.min(1.0, win.ticks / totalSpan);

    published = {
        at: now,
        ticks: n,
        from: win.from,
        to: win.to,
        coverage: round(coverage),
        head: {
            in: round(totalIn / n),
            toReserve: round(totalToReserve / n),
            fromReserve: round(totalFromReserve / n),
            toBuffers: round(totalToBuffers / n),
            fromBuffers: round(totalFromBuffers / n),
            reserve: round(totalReserveEnd),
            bufferStock: round(totalBufferEnd),
            stock: round(totalReserveEnd + totalBufferEnd),
            ctrl: round(totalCtrl / n),
            ctrlShare: totalSinks > 0 ? round(totalCtrl / totalSinks) : 0,
            unaccounted: round(totalUnaccounted / n),
            uncertainty: round(totalUncertainty / n),
            terminalSent: round(totalTerminalSent / n),
            terminalArrived: round(totalTerminalArrived / n),
            terminalFee: round(totalTerminalFee / n),
        },
        rooms: roomMap,
        transfers: transferList,
    };

    energyFlowStore.save({ published, win: null });
    win = freshWindow();
    for (const name of allRoomNames) {
        const nextRoom = freshRoom();
        const roomObj = myRoomsByName[name];
        if (roomObj) {
            nextRoom.reserveStart = getReserve(roomObj);
            nextRoom.bufferStart = getBuffers(roomObj);
        } else {
            const old = roomMap[name];
            nextRoom.reserveStart = old ? (win.rooms[name] ? win.rooms[name].reserveEnd : null) : null;
            nextRoom.bufferStart = null;
        }
        win.rooms[name] = nextRoom;
    }
}

function step() {
    installHooks();
    const now = typeof Game !== "undefined" ? Game.time : 0;
    curTick = now;

    energyFlowStore.poll(onRestore);

    if (win.from === null) win.from = now;
    win.to = now;

    // Observe owned rooms
    const myRooms = (typeof Game !== "undefined" && Game.myRooms) || [];
    for (const room of myRooms) {
        const name = room.name;
        const rData = roomSlot(name);
        const reserveVal = getReserve(room);
        if (rData.reserveStart === null) {
            rData.reserveStart = reserveVal;
        }
        rData.reserveEnd = reserveVal;

        if (rData.bufferStart === null) {
            rData.bufferStart = getBuffers(room);
        }

        // Fold spend categories from energyLedger
        const cats = energyLedger.tickCategories(name) || {};
        if (cats.upgrade > 0) recordSink(name, "controllers", cats.upgrade);

        // Fold creep sinks into room sinks
        if (rData.creepSinks) {
            for (const dest in rData.creepSinks) {
                const amt = rData.creepSinks[dest];
                if (amt > 0) recordSink(name, dest, amt);
            }
            rData.creepSinks = map();
        }

        const spawnSpend = (cats.spawn || 0) + (cats.renew || 0);
        const unattributed = Math.max(0, spawnSpend - (rData.tickCreepSpawn || 0));
        if (unattributed > 0) recordSink(name, "spawn", unattributed);
        rData.tickCreepSpawn = 0;

        const towerSpend = (cats.towerAttack || 0) + (cats.towerHeal || 0) + (cats.towerRepair || 0);
        if (towerSpend > 0) recordSink(name, "towers", towerSpend);

        const buildRepair = (cats.build || 0) + (cats.repairNormal || 0) + (cats.repairRampart || 0) +
                            (cats.repairWall || 0);
        if (buildRepair > 0) recordSink(name, "build+repair", buildRepair);

        for (const cat in cats) {
            if (cat !== "upgrade" && cat !== "spawn" && cat !== "renew" &&
                cat !== "towerAttack" && cat !== "towerHeal" && cat !== "towerRepair" &&
                cat !== "build" && cat !== "repairNormal" && cat !== "repairRampart" && cat !== "repairWall") {
                if (cats[cat] > 0) recordSink(name, cat, cats[cat]);
            }
        }
    }

    win.ticks++;
    const target = intCfg("windowTicks", 14);
    if (win.ticks >= target) {
        close(now);
    } else if (energyFlowStore.writePending() && published) {
        energyFlowStore.save({ published, win: null });
    }
}

function tick() {
    if (!enabled()) {
        curTick = -1;
        return;
    }
    cpuMeter.span("stats.energyFlow", step);
}

function active() {
    return enabled() && curTick === (typeof Game !== "undefined" ? Game.time : 0);
}

function snapshot() {
    return published;
}

function reset() {
    win = freshWindow();
    published = null;
    curTick = -1;
    curTickHooks = -1;
    curTickHarvestCreeps.clear();
    curTickSourceRemaining = map();
    curTickSpawns.clear();
    curTickRenews.clear();
    curTickLinks.clear();
    curTickLabs.clear();
    curTickPowerSpawns.clear();
    curTickFactories.clear();
    curTickNukers.clear();
    energyFlowStore.reset();
}

module.exports = {
    enabled,
    tick,
    active,
    recordHarvest,
    recordRemote,
    recordBought,
    recordMarketSale,
    recordTerminal,
    recordSink,
    recordSource,
    installHooks,
    installCreepHook,
    installLinkHook,
    installLabHook,
    installPowerSpawnHook,
    installFactoryHook,
    installNukerHook,
    installSpawnHook,
    installRenewHook,
    FLOW_HOOKED,
    setSpawnListener,
    setRenewListener,
    setBoostListener,
    recordCreepSpawn,
    destinationOfCreep,
    getReserve,
    getBuffers,
    snapshot,
    reset,
    close,
};

try {
    installHooks();
} catch (_) {}
