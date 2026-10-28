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

const CFG = "stats.flows.energy.";
const FLOW_HOOKED = Symbol("energyFlowHook");

let win = freshWindow();
let published = null;
let curTick = -1;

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
        sources: map(),
        sinks: map(),
        fees: 0,
        remotes: map(),
    };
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
                let work = 0;
                if (this.body) {
                    for (let i = 0; i < this.body.length; i++) {
                        if (this.body[i].type === WORK) work++;
                    }
                }
                const power = typeof HARVEST_POWER !== "undefined" ? HARVEST_POWER : 2;
                const capacity = work * power;
                const amount = Math.min(target.energy !== undefined ? target.energy : capacity, capacity);
                if (amount > 0) {
                    const targetRoom = target.room && target.room.name || (this.room && this.room.name);
                    const home = this.memory && this.memory.home || (this.room && this.room.name);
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
    let totalCtrl = 0;
    let totalSinks = 0;
    let totalUnaccounted = 0;

    for (const name of allRoomNames) {
        const rData = win.rooms[name] || freshRoom();
        const roomObj = myRoomsByName[name];
        const rcl = roomObj && roomObj.controller ? roomObj.controller.level : 0;
        const isHub = roomObj && (roomObj.memory && roomObj.memory.isHub ||
                                 (roomObj.storage && roomObj.terminal)) ? 1 : 0;

        const currentReserve = roomObj ? getReserve(roomObj) : (rData.reserveEnd || 0);
        rData.reserveEnd = currentReserve;
        totalReserveEnd += currentReserve;

        const startReserve = rData.reserveStart !== null ? rData.reserveStart : currentReserve;
        const reserveDelta = currentReserve - startReserve;
        const toReserve = Math.max(0, reserveDelta);
        const fromReserve = Math.max(0, -reserveDelta);

        // Sources
        let roomSources = 0;
        const srcList = [];

        for (const k in rData.sources) {
            const val = rData.sources[k];
            if (val > 0) {
                srcList.push({ name: k, val });
                roomSources += val;
                if (k !== "from own rooms" && k !== "from reserve") totalIn += val;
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

        if (fromReserve > 0) {
            srcList.push({ name: "from reserve", val: fromReserve });
            roomSources += fromReserve;
        }

        // Sinks
        let roomSinks = 0;
        const dstList = [];

        for (const k in rData.sinks) {
            const val = rData.sinks[k];
            if (val > 0) {
                dstList.push({ name: k, val });
                roomSinks += val;
                if (k === "controllers") totalCtrl += val;
                totalSinks += val;
            }
        }

        if (toReserve > 0) {
            dstList.push({ name: "to reserve", val: toReserve });
            roomSinks += toReserve;
            totalSinks += toReserve;
        }

        if (rData.fees > 0) {
            dstList.push({ name: "fees", val: rData.fees });
            roomSinks += rData.fees;
            totalSinks += rData.fees;
        }

        // Residual: unaccounted = sources - sinks - reserveDelta - fees
        // Equivalent to: (sources + fromReserve) - (sinks + toReserve + fees) = roomSources - roomSinks
        const unaccounted = roomSources - roomSinks;
        totalUnaccounted += unaccounted;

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
            reserveDelta: round(reserveDelta / n),
            src: srcList.map((e) => [e.name, round(e.val / n)]),
            dst: dstList.map((e) => [e.name, round(e.val / n)]),
        };
    }

    // Transfers: collapse by [from, to] pair and normalize per tick
    const transferMap = map();
    for (const t of win.transfers) {
        const key = t[0] + ">" + t[1];
        if (!transferMap[key]) transferMap[key] = { from: t[0], to: t[1], sent: 0, arrived: 0 };
        transferMap[key].sent += t[2];
        transferMap[key].arrived += t[3];
    }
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
            reserve: round(totalReserveEnd),
            ctrl: round(totalCtrl / n),
            ctrlShare: totalSinks > 0 ? round(totalCtrl / totalSinks) : 0,
            unaccounted: round(totalUnaccounted / n),
        },
        rooms: roomMap,
        transfers: transferList,
    };

    energyFlowStore.save({ published, win: null });
    win = freshWindow();
}

function step() {
    installCreepHook();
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
        if (rData.reserveStart === null) {
            rData.reserveStart = getReserve(room);
        }
        rData.reserveEnd = getReserve(room);

        // Fold spend categories from energyLedger
        const cats = energyLedger.tickCategories(name) || {};
        if (cats.upgrade > 0) recordSink(name, "controllers", cats.upgrade);
        const creepsSpend = (cats.spawn || 0) + (cats.renew || 0);
        if (creepsSpend > 0) recordSink(name, "creeps", creepsSpend);
        const buildRepair = (cats.build || 0) + (cats.repairNormal || 0) + (cats.repairRampart || 0) +
                            (cats.repairWall || 0) + (cats.towerRepair || 0);
        if (buildRepair > 0) recordSink(name, "build+repair", buildRepair);
        const otherSpend = (cats.towerAttack || 0) + (cats.towerHeal || 0);
        if (otherSpend > 0) recordSink(name, "other", otherSpend);
    }

    win.ticks++;
    const target = intCfg("windowTicks", 1000);
    if (win.ticks >= target) close(now);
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
    snapshot,
    reset,
    close,
};
