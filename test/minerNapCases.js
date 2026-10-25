// ARK-289 (CPU block B): a miner whose output is completely blocked naps a few ticks, a miner on its
// seat does not call harvest on a dry source, and the per-miner nearbyTargets span is gone.
module.exports = function (project, assert) {
    const path = require("path");
    const saved = { game: global.Game, memory: global.Memory };
    try {
        const miner = require(path.join(project, "src/roles/miner"));
        const cpuMeter = require(path.join(project, "src/utils/cpuMeter"));
        const store = (used, cap) => ({
            [RESOURCE_ENERGY]: used,
            getCapacity: () => cap,
            getFreeCapacity: () => cap - used,
            getUsedCapacity: () => used,
        });
        const body = [MOVE, WORK, WORK, WORK, WORK, WORK, CARRY].map((type) => ({ type })); // 5 WORK -> 10/tick

        let now = 300000;
        let getUsedCalls = 0;
        const objects = {};
        const setClock = (time, settings) => {
            now = time;
            global.Game = Object.assign({}, saved.game, {
                time,
                getObjectById: (id) => objects[id] || null,
                cpu: Object.assign({}, saved.game && saved.game.cpu, { getUsed: () => { getUsedCalls++; return 0; } }),
            });
            global.Memory = { settings: settings || {}, rooms: { MnRoom: { defenseActive: false } } };
        };
        setClock(now);

        // One seated miner at (4,5) beside its source at (5,5); `o` shapes the world.
        //   container: { used } | null   link: { free } | null   sourceEnergy / regen   held   seated
        function world(o) {
            o = o || {};
            const list = [];
            const room = { name: "MnRoom", find: (type) => (type === FIND_STRUCTURES ? list : []) };
            const source = Object.assign(new Source(), {
                id: "mnsrc", energy: o.sourceEnergy === undefined ? 0 : o.sourceEnergy, energyCapacity: 3000,
                pos: new RoomPosition(5, 5, "MnRoom"), room,
            });
            if (o.regen !== undefined) source.ticksToRegeneration = o.regen;
            objects.mnsrc = source;
            if (o.container !== false) {
                const used = o.container ? o.container.used : 2000;
                const container = Object.assign(new StructureContainer(), {
                    id: "mncont", structureType: STRUCTURE_CONTAINER, pos: new RoomPosition(4, 5, "MnRoom"), room,
                    store: store(used, 2000),
                });
                list.push(container);
                objects.mncont = container;
            }
            if (o.link !== false) {
                const free = o.link ? o.link.free : 0;
                const link = Object.assign(new OwnedStructure(), {
                    id: "mnlink", structureType: STRUCTURE_LINK, my: true, pos: new RoomPosition(3, 4, "MnRoom"), room,
                    store: store(800 - free, 800), isCollector: () => true,
                });
                list.push(link);
                objects.mnlink = link;
            }
            const held = o.held === undefined ? 0 : o.held;
            const seated = o.seated !== false;
            const calls = { harvest: 0, transfer: 0, moveTo: [] };
            const creep = Object.assign(Object.create(Creep.prototype), {
                id: "mncreep", name: "mncreep", room, body, ticksToLive: 1000,
                store: store(held, 50), pos: new RoomPosition(seated ? 4 : 6, 5, "MnRoom"),
                harvest: () => { calls.harvest++; return o.harvestResult === undefined ? OK : o.harvestResult; },
                transfer: () => { calls.transfer++; return OK; },
                withdraw: () => OK, pickup: () => OK, move: () => OK,
                moveTo: (t) => { calls.moveTo.push(t && (t.id || t)); return OK; },
            });
            creep.memory = { role: "miner", target: "mnsrc", seat: o.noSeat ? null : [4, 5], onContainer: o.noSeat ? true : seated };
            miner.clearNeighbourCache();
            return { creep, calls, source };
        }

        // --- item 2a: no harvest call on a dry source, from the seat
        let w = world({ container: { used: 100 }, link: false, sourceEnergy: 0, regen: 100 });
        setClock(now + 1);
        miner.run(w.creep);
        assert(w.calls.harvest === 0,
            "ARK-289: a miner on its seat with a dry source does not call harvest (" + w.calls.harvest + " calls)");
        w = world({ container: { used: 100 }, link: false, sourceEnergy: 3000, regen: 100 });
        setClock(now + 1);
        miner.run(w.creep);
        assert(w.calls.harvest === 1,
            "ARK-289: ...but with energy in the source it still harvests, once per tick (" + w.calls.harvest + " calls)");
        w = world({ container: { used: 100 }, link: false, sourceEnergy: 0, regen: 100, seated: false, harvestResult: ERR_NOT_IN_RANGE });
        setClock(now + 1);
        miner.run(w.creep);
        assert(w.calls.harvest === 1 && w.calls.moveTo.indexOf("mncont") !== -1,
            "ARK-289: ...and a miner off its seat still heads for it and harvests (" + w.calls.harvest + " calls, moveTo " + w.calls.moveTo + ")");
        w = world({ container: false, link: false, sourceEnergy: 0, regen: 100, noSeat: true, harvestResult: ERR_NOT_IN_RANGE });
        setClock(now + 1);
        miner.run(w.creep);
        assert(w.calls.harvest === 1 && w.calls.moveTo.indexOf("mnsrc") !== -1,
            "ARK-289: ...and a miner with no seat at all still walks to the source (" + w.calls.harvest + " calls, moveTo " + w.calls.moveTo + ")");

        // --- item 2b: no per-miner nearbyTargets span (miner.distribute stays)
        cpuMeter.reset();
        w = world({ container: { used: 100 }, link: false, sourceEnergy: 3000 });
        setClock(now + 1);
        getUsedCalls = 0;
        miner.run(w.creep);
        const spans = cpuMeter.live().spans;
        assert(!spans["miner.nearbyTargets"] && !!spans["miner.distribute"] && getUsedCalls === 2,
            "ARK-289: a miner tick records only the miner.distribute span (" + Object.keys(spans) + "; getUsed x" + getUsedCalls + ")");

        // --- item 1: blocked nap
        const blocked = (o) => Object.assign({ container: { used: 2000 }, link: { free: 0 }, sourceEnergy: 0, regen: 150, held: 10 }, o);
        w = world(blocked());
        setClock(now + 1);
        const t0 = now;
        miner.run(w.creep);
        assert(w.creep.memory.sleepUntil === t0 + 5,
            "ARK-289: container full + link full + no tower -> the miner naps miner.blockedNapTicks (got " + w.creep.memory.sleepUntil + ", now " + t0 + ")");

        // the saving: five blocked ticks cost one awake run instead of five
        let runTick = 300100;
        const awakeRuns = (settings) => {
            w = world(blocked());
            getUsedCalls = 0;
            for (let i = 1; i <= 5; i++) { setClock(++runTick, settings); miner.run(w.creep); }
            return getUsedCalls / 2; // each awake run is one miner.distribute span = two getUsed reads
        };
        const withNap = awakeRuns();
        const withoutNap = awakeRuns({ miner: { blockedNapTicks: 0 } });
        assert(withNap === 1 && withoutNap === 5,
            "ARK-289: five blocked ticks run the miner logic once with the nap, five times without (" + withNap + " vs " + withoutNap + ")");
        w = world(blocked());
        setClock(300200); miner.run(w.creep);
        const wake = w.creep.memory.sleepUntil;
        setClock(wake - 1); getUsedCalls = 0; miner.run(w.creep);
        const asleepCalls = getUsedCalls;
        setClock(wake); miner.run(w.creep);
        assert(asleepCalls === 0 && getUsedCalls > 0,
            "ARK-289: the nap ends on its wake tick (asleep reads " + asleepCalls + ", awake reads " + getUsedCalls + ")");

        // the boundary of the allowed change: anything with somewhere to put the energy stays awake
        // ticks napped (undefined = awake); a fresh tick per call, the room cache is per tick
        let napTick = 300300;
        const napOf = (o, settings) => {
            w = world(o);
            setClock(++napTick, settings);
            miner.run(w.creep);
            return w.creep.memory.sleepUntil === undefined ? undefined : w.creep.memory.sleepUntil - napTick;
        };
        assert(napOf(blocked({ link: { free: 100 } })) === undefined,
            "ARK-289: ...never with a link that still has room");
        assert(napOf(blocked({ container: { used: 1500 } })) === undefined,
            "ARK-289: ...never with room left in the container");
        assert(napOf(blocked({ container: false })) === undefined,
            "ARK-289: ...never without a container (the overflow drops for a hauler)");
        assert(napOf(blocked({ sourceEnergy: 3000, regen: 10, held: 0 })) === undefined,
            "ARK-289: ...never when the source could not be drained before it regenerates");
        assert(napOf(blocked({ sourceEnergy: 60, regen: 10, held: 0 })) === undefined,
            "ARK-289: ...(60 left, 10/tick, 10 ticks to regen: a 5-tick nap leaves too little time)");
        assert(napOf(blocked({ sourceEnergy: 50, regen: 10, held: 0 })) === 5,
            "ARK-289: ...but 50 left still drains in the 5 ticks after the nap, so it naps");
        assert(napOf(blocked({ regen: 3 })) === 2,
            "ARK-289: ...a nap never reaches the regeneration tick (regen 3 -> nap 2)");
        assert(napOf(blocked({ regen: 1 })) === undefined,
            "ARK-289: ...and a source regenerating next tick is not napped on");
        assert(napOf(blocked(), { miner: { blockedNapTicks: 0 } }) === undefined,
            "ARK-289: miner.blockedNapTicks = 0 turns the nap off");
        assert(napOf(blocked({ sourceEnergy: 3000, regen: undefined, held: 0 })) === 5,
            "ARK-289: a full source (no regeneration timer running) naps the full miner.blockedNapTicks");
    } finally {
        global.Game = saved.game;
        global.Memory = saved.memory;
    }
};
