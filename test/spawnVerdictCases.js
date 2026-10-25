// ARK-289 block B: the spawn idle verdict survives equal recomputes, looter/helper "nothing
// wanted" answers are kept for needs.cacheTicks, and the spawn/extension fill order is kept
// while the room's structures are unchanged.
module.exports = function (project, assert) {
    const path = require("path");
    const saved = { memoryRooms: global.Memory.rooms, lootTargets: global.Memory.lootTargets, lootTarget: global.Memory.lootTarget };
    const spawnMod = require(path.join(project, "src/rooms/spawning"));
    const logic = require(path.join(project, "src/roles"));
    const needsMod = require(path.join(project, "src/rooms/needs"));
    const cfg = require(path.join(project, "src/utils/config"));
    // other cases reload cpuMeter into require.cache; the instance that matters is the one
    // spawning.js and needs.js were loaded with
    const meterOf = (file) => require.cache[require.resolve(path.join(project, file))].children
        .find((child) => /cpuMeter\.js$/.test(child.id)).exports;
    const cpuMeter = meterOf("src/rooms/spawning");
    assert(meterOf("src/rooms/needs") === cpuMeter, "ARK-289 B: spawning and needs share one cpuMeter instance");
    const savedTtl = cfg.defaults.needs.cacheTicks;
    const savedSpan = cpuMeter.span;
    const savedFns = {};
    ["looter", "helper"].forEach((role) => {
        savedFns[role] = { wanted: logic[role].wanted, spawn: logic[role].spawn, spawnData: logic[role].spawnData };
    });
    const savedSpawns = {};
    Object.keys(logic).forEach((type) => { savedSpawns[type] = logic[type].spawn; });
    try {
        cfg.defaults.needs.cacheTicks = 10; // production value: the smoke fixes it at 1
        Game.time += 300;
        const NAME = "VerdictA";
        Memory.rooms[NAME] = {};
        Memory.lootTargets = {};
        delete Memory.lootTarget;

        let computes = 0;
        const spanKeys = [];
        cpuMeter.span = (key, fn) => {
            if (key === "needs.compute") computes++;
            spanKeys.push(key);
            return fn();
        };

        // every role: nothing wanted, except what the flags below ask for
        const want = { looter: false, helper: false };
        const calls = { looterWanted: 0, helperWanted: 0, otherSpawn: 0 };
        Object.keys(logic).forEach((type) => { logic[type].spawn = () => { calls.otherSpawn++; return false; }; });
        logic.looter.wanted = () => { calls.looterWanted++; return want.looter ? 1 : 0; };
        logic.looter.spawn = () => want.looter;
        logic.looter.spawnData = () => ({ name: "looterV", body: [CARRY, MOVE], memory: { role: "looter" } });
        logic.helper.wanted = () => { calls.helperWanted++; return want.helper ? 1 : 0; };
        logic.helper.spawn = () => want.helper;
        logic.helper.spawnData = () => ({ name: "helperV", body: [WORK, CARRY, MOVE], memory: { role: "helper" } });

        const built = [];
        const spawn = Object.assign(new Spawn(), {
            id: "verdictSpawn", structureType: STRUCTURE_SPAWN, spawning: null,
            pos: new RoomPosition(10, 10, NAME),
            spawnCreep: (body, name, opts) => { if (!opts.dryRun) built.push({ tick: Game.time, role: opts.memory.role }); return OK; },
        });
        const room = { name: NAME, energyAvailable: 300, energyCapacityAvailable: 300, storage: null, controller: undefined,
            find: (t) => (t === FIND_MY_SPAWNS ? [spawn] : []) };
        const tick = (n) => { for (let i = 0; i < (n || 1); i++) { Game.time++; spawnMod(room); } };
        const reset = () => { spawnMod.resetIdleVerdict(); needsMod.invalidate(NAME); built.length = 0; };

        // --- 1. roomNeeds keeps its object across an equal recompute
        reset();
        const first =needsMod.roomNeeds(room);
        const computesBefore = computes;
        Game.time += 10; // past the window: a recompute
        const second = needsMod.roomNeeds(room);
        assert(computes === computesBefore + 1 && second === first,
            "ARK-289 B: a recompute with equal values keeps the previous needs object (" + (computes - computesBefore) + " recompute)");
        Memory.rooms[NAME].enemies = 2; // a threat changes the headcount
        Game.time += 10;
        const third = needsMod.roomNeeds(room);
        assert(third !== second && third.defender + third.defenderStriker > 0,
            "ARK-289 B: ...and a changed headcount is a new object carrying the new values");
        Memory.rooms[NAME].enemies = 0;
        reset();

        // --- 1b. the idle verdict survives a needs recompute (the saving)
        tick(); // verdict set
        const prime = calls.otherSpawn;
        const primeComputes = computes;
        tick(10); // crosses the needs window once
        assert(computes > primeComputes && calls.otherSpawn === prime,
            "ARK-289 B: an idle room is not re-evaluated after an equal needs recompute (" + (computes - primeComputes) + " recomputes, " + (calls.otherSpawn - prime) + " role checks)");

        // --- 2. looter/helper "nothing wanted" is asked once per needs.cacheTicks window
        reset();
        tick(); // builds requests: asks looter and helper once, keeps both answers
        const askedLooter = calls.looterWanted, askedHelper = calls.helperWanted;
        tick(9);
        assert(calls.looterWanted === askedLooter && calls.helperWanted === askedHelper,
            "ARK-289 B: looter.wanted/helper.wanted are not re-asked inside the window (" +
            (calls.looterWanted - askedLooter) + "/" + (calls.helperWanted - askedHelper) + " extra calls in 9 ticks)");
        tick();
        assert(calls.looterWanted > askedLooter && calls.helperWanted > askedHelper,
            "ARK-289 B: ...and asked again once needs.cacheTicks has passed (the allowed lag)");

        // a demand change appears no later than the window ends
        reset();
        tick();
        const startedAt = Game.time;
        want.looter = true;
        tick(9);
        assert(built.length === 0, "ARK-289 B: a looter demand that appears mid-window may lag (nothing built for 9 ticks)");
        tick();
        assert(built.length === 1 && built[0].role === "looter" && built[0].tick - startedAt <= 10,
            "ARK-289 B: ...but is served within needs.cacheTicks (built at +" + (built.length ? built[0].tick - startedAt : "never") + ")");
        want.looter = false;

        // a new loot mission is never delayed
        reset();
        tick();
        want.looter = true;
        Memory.lootTargets.m1 = { id: "m1", room: "E9N9", from: NAME };
        tick();
        assert(built.length === 1 && built[0].role === "looter",
            "ARK-289 B: a new loot mission invalidates the kept answer at once");
        delete Memory.lootTargets.m1;
        want.looter = false;

        // a threat is served at once and leaves nothing kept behind it
        reset();
        tick();
        const beforeThreat = calls.otherSpawn;
        Memory.rooms[NAME].defenseActive = true;
        tick();
        assert(calls.otherSpawn > beforeThreat, "ARK-289 B: a threat is evaluated at once, never served from the verdict");
        want.helper = true;
        delete Memory.rooms[NAME].defenseActive;
        built.length = 0;
        tick();
        assert(built.length === 1 && built[0].role === "helper",
            "ARK-289 B: after a threat nothing kept from before it hides a helper demand");
        want.helper = false;

        // the console override replaces the needs object and drops the kept answers
        reset();
        tick();
        const keptLooter = calls.looterWanted;
        needsMod.invalidate(NAME);
        tick();
        assert(calls.looterWanted > keptLooter, "ARK-289 B: a console invalidate re-asks the demand at once");

        // --- 3. spans make the remaining cost visible
        reset();
        spanKeys.length = 0;
        tick();
        const idleKeys = spanKeys.filter((k) => k.indexOf("spawn.") === 0);
        spanKeys.length = 0;
        tick();
        const heldKeys = spanKeys.filter((k) => k.indexOf("spawn.") === 0);
        want.helper = true;
        reset();
        spanKeys.length = 0;
        tick();
        const pendingKeys = spanKeys.filter((k) => k.indexOf("spawn.") === 0);
        want.helper = false;
        assert(idleKeys.join() === "spawn.pre,spawn.requests" && heldKeys.join() === "spawn.pre" &&
            pendingKeys.join() === "spawn.pre,spawn.requests,spawn.afford",
            "ARK-289 B: spawn.pre / spawn.requests / spawn.afford spans appear exactly when that part runs (" +
            idleKeys.join("+") + " | " + heldKeys.join("+") + " | " + pendingKeys.join("+") + ")");
    } finally {
        cpuMeter.span = savedSpan;
        cfg.defaults.needs.cacheTicks = savedTtl;
        Object.keys(savedSpawns).forEach((type) => { logic[type].spawn = savedSpawns[type]; });
        ["looter", "helper"].forEach((role) => Object.assign(logic[role], savedFns[role]));
        spawnMod.resetIdleVerdict();
        needsMod.invalidate("VerdictA");
        delete Memory.rooms.VerdictA;
        if (saved.lootTargets === undefined) delete Memory.lootTargets; else Memory.lootTargets = saved.lootTargets;
        if (saved.lootTarget !== undefined) Memory.lootTarget = saved.lootTarget;
    }

    // --- 4. the fill order is sorted once per layout, not once per tick
    {
        let rangeCalls = 0;
        const point = (x, y) => ({ x, y, roomName: "OrderV", getRangeTo: (other) => { rangeCalls++; return Math.max(Math.abs(x - other.x), Math.abs(y - other.y)); } });
        const ext = (id, x, y) => ({ id, structureType: STRUCTURE_EXTENSION, pos: point(x, y) });
        const makeRoom = (list, storagePos) => ({ name: "OrderV", storage: storagePos ? { pos: storagePos } : null, find: () => list });
        const anchorSpawn = { id: "orderSpawn", structureType: STRUCTURE_SPAWN, pos: point(20, 20) };
        const ids = (list) => list.map((s) => s.id).join();
        const layout = () => [anchorSpawn, ext("far", 40, 40), ext("near", 21, 20), ext("mid", 30, 30)];
        const spawnerOf = spawnMod.energyStructuresForSpawn;

        Game.time += 5;
        const firstList = layout();
        const firstOrder = spawnerOf(makeRoom(firstList), anchorSpawn);
        const sortCalls = rangeCalls;
        Game.time++;
        const nextList = layout(); // new tick, new objects, same ids
        const nextOrder = spawnerOf(makeRoom(nextList), anchorSpawn);
        assert(sortCalls > 0 && rangeCalls === sortCalls,
            "ARK-289 B: an unchanged layout is not re-ranged on the next tick (" + sortCalls + " range calls, then " + (rangeCalls - sortCalls) + ")");
        assert(ids(firstOrder) === ids(nextOrder) && ids(nextOrder) === "orderSpawn,near,mid,far" &&
            nextOrder.every((s) => nextList.indexOf(s) !== -1),
            "ARK-289 B: ...and the kept order is the same sort, applied to this tick's objects (" + ids(nextOrder) + ")");

        Game.time++;
        const grown = layout().concat([ext("nearer", 22, 20)]);
        const grownOrder = spawnerOf(makeRoom(grown), anchorSpawn);
        assert(rangeCalls > sortCalls && ids(grownOrder) === "orderSpawn,near,nearer,mid,far",
            "ARK-289 B: a new extension re-ranks the layout (" + ids(grownOrder) + ")");
        const afterGrown = rangeCalls;

        Game.time++;
        const swapped = layout().concat([ext("other", 22, 20)]); // same count as `grown`, different structure
        const swappedOrder = spawnerOf(makeRoom(swapped), anchorSpawn);
        assert(rangeCalls > afterGrown && ids(swappedOrder) === "orderSpawn,near,other,mid,far",
            "ARK-289 B: a swapped structure with an equal count is re-ranked (" + ids(swappedOrder) + ")");

        Game.time++;
        const beforeAnchor = rangeCalls;
        const storageOrder = spawnerOf(makeRoom(swapped, point(40, 41)), anchorSpawn);
        assert(rangeCalls > beforeAnchor && storageOrder[0].id === "far",
            "ARK-289 B: a different anchor (storage built) re-ranks the layout (" + ids(storageOrder) + ")");
    }
};
