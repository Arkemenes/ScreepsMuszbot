// ARK-289 block A: the hauler's per-tick decision path does the same work with fewer scans -
// one pass over the room's structures, energy tests before plan lookups, labs skipped when
// they cannot need energy, the cheap energyAvailable test for idle haulers, ledgers built from
// the claimant roles only and one config read per tunable per tick. Every case also checks the
// result against what the old filters produced.
module.exports = function (project, assert) {
    const path = require("path");
    const mod = (rel) => require(path.join(project, rel));
    const saved = { game: global.Game, memory: global.Memory };
    const planStore = mod("src/utils/planStore");
    const transientStock = mod("src/utils/transientStock");
    const config = mod("src/utils/config");
    const savedGetPlan = planStore.getPlan;
    const savedEnergyNeed = transientStock.energyNeed;
    const savedConfigGet = config.get;
    try {
        const hauler = mod("src/roles/hauler");
        const reservations = mod("src/utils/reservations");
        let clock = 7700000;
        // a mid bucket: the normal CPU band, where hauler.idleRecheckTicks keeps its configured value
        const cpuTier = mod("src/utils/cpuTier");
        cpuTier.reset();
        const at = (time, extra) => {
            global.Game = Object.assign({}, saved.game, { time, creeps: {},
                cpu: Object.assign({}, saved.game && saved.game.cpu, { bucket: 5000 }) }, extra || {});
        };
        const nextTick = () => { clock++; at(clock); return clock; };
        const ids = (list) => list.map((s) => s.id);

        const store = (energy, capacity) => ({
            energy,
            getCapacity: () => capacity,
            getUsedCapacity: () => energy,
            getFreeCapacity: () => capacity - energy,
        });
        const mk = (type, id, x, y, roomName, props) => Object.assign({
            id, structureType: type, my: true, room: { name: roomName }, pos: { x, y, roomName },
            store: store(0, 0),
        }, props || {});
        const mkRoom = (name, structures, props) => Object.assign({
            name, controller: undefined, energyAvailable: 100, energyCapacityAvailable: 300,
            find: () => structures,
        }, props || {});

        // --- 1. towers: lists from the shared pass, the energy test before the plan lookup
        {
            global.Memory = { settings: {}, rooms: {} };
            const name = "HCpuTow";
            const tower = (id, x, energy) => mk(STRUCTURE_TOWER, id, x, 10, name, { store: store(energy, 1000) });
            const towers = [
                tower("tFull", 1, 1000), tower("tLow", 2, 200), tower("tLowSrc", 3, 200),
                tower("tMid", 4, 700), tower("tNear", 5, 980), tower("tMidSrc", 6, 700),
            ];
            const sourceDefense = new Set(["tLowSrc", "tMidSrc"]);
            let planCalls = 0;
            planStore.getPlan = (roomName) => {
                if (roomName !== name) return savedGetPlan(roomName);
                planCalls++;
                return { buildings: towers.filter((t) => sourceDefense.has(t.id)).map((t) => ({
                    x: t.pos.x, y: t.pos.y, structureType: STRUCTURE_TOWER, sourceDefense: true })) };
            };
            // the old filters, written out
            const low = (t) => t.store.energy < t.store.getCapacity() * 0.5;
            const refCritical = towers.filter((t) => !sourceDefense.has(t.id) && low(t));
            const refToppable = towers.filter((t) => !sourceDefense.has(t.id) && !refCritical.includes(t) &&
                t.store.getFreeCapacity() > t.store.getCapacity() * 0.05);
            const refFallback = towers.filter((t) => !sourceDefense.has(t.id) && t.store.getFreeCapacity() > 0);

            nextTick();
            const room = mkRoom(name, towers);
            const critical = hauler.criticalTowers(room), toppable = hauler.toppableTowers(room), fallback = hauler.fallbackTowers(room);
            assert(JSON.stringify([ids(critical), ids(toppable), ids(fallback)]) ===
                JSON.stringify([ids(refCritical), ids(refToppable), ids(refFallback)]),
                "ARK-289: critical/toppable/fallback tower lists are what the old filters produced (" +
                    JSON.stringify([ids(critical), ids(toppable), ids(fallback)]) + ")");
            // the old lists looked every tower up in every list (>= 3 x 6); only the ones that pass the cheap
            // tests are looked up now: critical 2 (tLow, tLowSrc), toppable 2 (tMid, tMidSrc), fallback 5
            assert(planCalls <= 9,
                "ARK-289: the source-defense plan lookup runs only for towers passing the energy tests (" + planCalls + " of 18)");

            // all towers full: no lookup at all, nothing listed
            const full = [tower("fa", 7, 1000), tower("fb", 8, 1000), tower("fc", 9, 1000)];
            nextTick();
            planCalls = 0;
            const fullRoom = mkRoom(name, full);
            const noneListed = hauler.criticalTowers(fullRoom).length + hauler.toppableTowers(fullRoom).length +
                hauler.fallbackTowers(fullRoom).length;
            assert(planCalls === 0 && noneListed === 0,
                "ARK-289: with every tower full no source-defense lookup is made (" + planCalls + " plan reads, " + noneListed + " listed)");
            planStore.getPlan = savedGetPlan;
        }

        // --- 2. one pass over the structures serves spawn/extension, towers, links and labs
        {
            global.Memory = { settings: {}, rooms: {} };
            const name = "HCpuPass";
            let rampartReads = 0;
            const ramparts = [];
            for (let i = 0; i < 300; i++) {
                ramparts.push({ id: "rp" + i, my: true, pos: { x: i % 50, y: 40, roomName: name },
                    get structureType() { rampartReads++; return STRUCTURE_RAMPART; } });
            }
            const hungry = (id, x) => mk(STRUCTURE_EXTENSION, id, x, 20, name, { store: store(0, 50) });
            const fullExt = (id, x) => mk(STRUCTURE_EXTENSION, id, x, 21, name, { store: store(50, 50) });
            const labs = [];
            for (let i = 0; i < 10; i++) labs.push(mk(STRUCTURE_LAB, "lab" + i, i, 30, name, { store: store(0, 2000) }));
            const link = (id, x, collector, energy) => mk(STRUCTURE_LINK, id, x, 15, name, {
                store: store(energy, 800), isCollector: () => collector });
            const structures = [
                ramparts[0], hungry("e1", 1), fullExt("e2", 2), labs[0], labs[1], mk(STRUCTURE_SPAWN, "sp", 3, 20, name, { store: store(100, 300) }),
                link("lkA", 1, false, 400), link("lkB", 2, true, 400), link("lkC", 3, false, 0), ...ramparts.slice(1, 150),
                mk(STRUCTURE_FACTORY, "fac", 5, 5, name, { store: store(0, 2000) }), ...labs.slice(2),
                mk(STRUCTURE_POWER_SPAWN, "ps", 6, 6, name, { store: store(0, 5000) }), hungry("e3", 9),
                ...ramparts.slice(150),
                mk(STRUCTURE_TOWER, "tw1", 7, 7, name, { store: store(100, 1000) }),
            ];
            let labNeedCalls = 0, otherNeedCalls = 0;
            transientStock.energyNeed = (s) => {
                if (s.structureType === STRUCTURE_LAB) labNeedCalls++; else otherNeedCalls++;
                return savedEnergyNeed(s);
            };
            planStore.getPlan = (roomName) => roomName === name ? { buildings: [] } : savedGetPlan(roomName);

            nextTick();
            const room = mkRoom(name, structures);
            const spawnExt = hauler.spawnExtNeedingEnergy(room), towers = hauler.criticalTowers(room), links = hauler.nonCollectorLinksWithEnergy(room);
            const labList = hauler.labFactoryPowerSpawnNeedingEnergy(room);
            hauler.toppableTowers(room); hauler.fallbackTowers(room);
            assert(rampartReads === 300,
                "ARK-289: spawn/extension, tower, link and lab lists share one pass over the room's structures (" + rampartReads + " reads of 300 ramparts; the old filters read them 5+ times)");
            assert(JSON.stringify(ids(spawnExt)) === JSON.stringify(["e1", "sp", "e3"]),
                "ARK-289: hungry spawn/extensions keep find order (" + ids(spawnExt) + ")");
            assert(JSON.stringify(ids(towers)) === JSON.stringify(["tw1"]) && JSON.stringify(ids(links)) === JSON.stringify(["lkA"]),
                "ARK-289: critical towers and non-collector links with energy are unchanged (" + ids(towers) + " / " + ids(links) + ")");
            // factory needs 0 (no product), power spawn takes energy; the 10 labs are not even looked at
            assert(JSON.stringify(ids(labList)) === JSON.stringify(["ps"]) && labNeedCalls === 0 && otherNeedCalls === 2,
                "ARK-289: labs are not scanned without a boost reservation or craft.labEnergyTarget (" + ids(labList) + ", lab energyNeed calls " + labNeedCalls + ")");

            // the old filter, for the two configurations that bring the labs back
            const refLabs = (room, list) => list.filter((s) => (s.structureType === STRUCTURE_LAB &&
                !(((mod("src/utils/labReservations").entry(room.name, s.id)) || {}).managedBy &&
                    mod("src/utils/labReservations").blocked(room.name, s.id)) ||
                s.structureType === STRUCTURE_FACTORY || s.structureType === STRUCTURE_POWER_SPAWN) &&
                savedEnergyNeed(s) > 0);

            global.Memory = { settings: {}, rooms: { [name]: { labBoostReservations: { lab3: {
                version: 1, reservationId: "r1", ownerRequestId: "o1", generation: 1, compound: "XGH2O",
                state: "reserved", requiredEnergy: 100, requiredMineral: 30 } } } } };
            nextTick();
            const reserved = mkRoom(name, structures);
            const withReservation = hauler.labFactoryPowerSpawnNeedingEnergy(reserved);
            assert(JSON.stringify(ids(withReservation)) === JSON.stringify(ids(refLabs(reserved, structures))) &&
                ids(withReservation).includes("lab3"),
                "ARK-289: a lab boost reservation in the room brings the lab scan back (" + ids(withReservation) + ")");

            global.Memory = { settings: { craft: { labEnergyTarget: 500 } }, rooms: {} };
            nextTick();
            const targeted = mkRoom(name, structures);
            const withTarget = hauler.labFactoryPowerSpawnNeedingEnergy(targeted);
            assert(JSON.stringify(ids(withTarget)) === JSON.stringify(ids(refLabs(targeted, structures))) &&
                withTarget.length === 11,
                "ARK-289: craft.labEnergyTarget > 0 brings the lab scan back, in find order (" + withTarget.length + " listed)");

            transientStock.energyNeed = savedEnergyNeed;
            planStore.getPlan = savedGetPlan;
        }

        // --- 3. idleSkip asks energyAvailable, not every extension's store
        {
            global.Memory = { settings: {}, rooms: {} };
            let storeReads = 0;
            const extensions = [];
            for (let i = 0; i < 60; i++) {
                extensions.push({ id: "x" + i, structureType: STRUCTURE_EXTENSION, my: true,
                    store: { getFreeCapacity: () => { storeReads++; return 0; } } });
            }
            const idleRoom = (energy) => ({ name: "HCpuIdle", controller: undefined, energyAvailable: energy,
                energyCapacityAvailable: 3000, find: () => extensions });
            const creep = (room) => ({ name: "HCpuIdle1", room, store: { getUsedCapacity: () => 0 } });
            const t0 = nextTick();
            at(t0, { creeps: { HCpuIdle1: {} } }); // markIdle forgets marks of creeps that no longer exist
            hauler.markIdle(creep(idleRoom(3000)));
            at(t0 + 1);
            const skips = hauler.idleSkip(creep(idleRoom(3000)));
            const readsWhenFull = storeReads;
            assert(skips === true && hauler.spawnsAndExtensionsFull(idleRoom(3000)) === true && readsWhenFull === 0,
                "ARK-289: an idle empty hauler in a full room skips without reading any extension store (" + readsWhenFull + " reads)");
            storeReads = 0; // the scan above was the old test's, not the skip's
            at(t0 + 2);
            const wakes = hauler.idleSkip(creep(idleRoom(2950)));
            assert(wakes === false && storeReads === 0,
                "ARK-289: a hungry room wakes the idle hauler, still without a store scan (" + wakes + ", " + storeReads + " reads)");
        }

        // --- 4. the reservation ledgers walk only the claimant roles
        {
            global.Memory = { settings: {}, rooms: {} };
            let foreignReads = 0;
            const creeps = {};
            const room = { name: "HCpuRsv" };
            const claimant = (name, role, memory, used, free) => {
                creeps[name] = { name, room, memory: Object.assign({ role }, memory),
                    store: { getUsedCapacity: () => used, getFreeCapacity: () => free } };
                return creeps[name];
            };
            for (let i = 0; i < 30; i++) {
                const memory = { role: "miner" };
                ["loadTarget", "deliverTarget"].forEach((key) => Object.defineProperty(memory, key, {
                    get() { foreignReads++; return undefined; }, enumerable: true }));
                creeps["Miner" + i] = { name: "Miner" + i, room, memory, store: { getUsedCapacity: () => 0, getFreeCapacity: () => 0 } };
            }
            for (let i = 0; i < 17; i++) {
                claimant("H" + (i < 10 ? "0" : "") + i, "hauler", i === 1 ? { deliverTarget: "tgt" } : i === 2 ? { deliverTarget: "tgt" } : {},
                    i === 1 ? 200 : i === 2 ? 300 : 50, 100);
            }
            claimant("Hlegacy", "harvester", { deliverTarget: "tgt" }, 100, 100);
            claimant("Hload5", "hauler", { loadTarget: "pile" }, 0, 200);
            claimant("Bx", "builder", { loadTarget: "pile" }, 0, 300);
            claimant("Pn", "pioneer", { loadTarget: "pile2" }, 0, 100);
            at(clock + 1, { creeps });
            clock++;

            const target = { id: "tgt", store: { getFreeCapacity: () => 1000 } };
            const free = reservations.availableDeliver(creeps.H00, target);
            // 1000 - (200 + 300 hauler cargo, 100 legacy harvester cargo)
            assert(free === 400,
                "ARK-289: the deliver ledger counts the haulers' and legacy harvesters' claims as before (" + free + ")");
            const pile = { id: "pile", amount: 1000 };
            const builderView = reservations.available(creeps.Bx, pile);
            const haulerView = reservations.available(creeps.H00, pile);
            const pioneerPile = { id: "pile2", amount: 1000 };
            assert(builderView === 0 && haulerView === 1000 && reservations.available(creeps.H00, pioneerPile) === 0,
                "ARK-289: the load ledger still ranks hauler over builder and pioneer over hauler (" + [builderView, haulerView].join() + ")");
            assert(foreignReads === 0,
                "ARK-289: the ledgers never read a miner's claim keys (" + foreignReads + " reads of 60 the full walk made)");
        }

        // --- 5. one config read per hauler tunable per tick
        {
            global.Memory = { settings: {}, rooms: {} };
            const counts = {};
            config.get = function (key, fallback, roomName) {
                counts[key] = (counts[key] || 0) + 1;
                return savedConfigGet.call(config, key, fallback, roomName);
            };
            nextTick();
            const room = { name: "HCpuCfg" };
            const entry = { id: "none", rank: 9, tick: Game.time, room: "HCpuCfg" };
            let kept = 0;
            for (let i = 0; i < 17; i++) {
                const creep = { name: "C" + i, room, store: { getUsedCapacity: () => 0 }, memory: {} };
                if (hauler.deliverPickValid(creep, entry)) kept++;
            }
            const reads = counts["hauler.deliverRepickTicks"] || 0;
            assert(reads === 1 && kept === 0,
                "ARK-289: 17 haulers deciding in one tick read hauler.deliverRepickTicks once (" + reads + " reads, " + kept + " kept)");
            // a replaced Memory.settings (a global reset) is re-read at once, the same tick
            global.Memory = { settings: { hauler: { deliverRepickTicks: 1 } }, rooms: {} };
            hauler.deliverPickValid({ name: "C1", room, store: { getUsedCapacity: () => 0 }, memory: {} }, entry);
            const afterReplace = counts["hauler.deliverRepickTicks"];
            config.get = savedConfigGet;
            assert(afterReplace === 2, "ARK-289: a replaced Memory.settings is read again (" + afterReplace + " reads)");
        }
    } finally {
        mod("src/utils/cpuTier").reset();
        planStore.getPlan = savedGetPlan;
        transientStock.energyNeed = savedEnergyNeed;
        config.get = savedConfigGet;
        global.Game = saved.game;
        global.Memory = saved.memory;
    }
};
