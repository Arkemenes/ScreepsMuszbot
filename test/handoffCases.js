// ROADMAP 0194: energy on its way to a storage/container goes to an empty worker
// the carrier passes right next to - cheaply, and never from critical deliveries.
module.exports = function (project, assert) {
    const path = require("path");
    // fresh copy: an earlier case reloads utils/cpuMeter, and this must bind the live one
    const handoffPath = require.resolve(path.join(project, "src/utils/handoff"));
    delete require.cache[handoffPath];
    const handoff = require(handoffPath);
    const census = require(path.join(project, "src/utils/census"));
    const cpuMeter = require(path.join(project, "src/utils/cpuMeter"));
    const saved = { game: global.Game, memory: global.Memory, byRole: census.creepsByRole };
    try {
        let time = 600000;
        const room = { name: "HoRoom" };
        const mkCreep = (name, role, x, energy, capacity) => ({
            name, room, spawning: false, pos: new RoomPosition(x, 20, "HoRoom"),
            memory: { role, loadTarget: "pile1" },
            store: {
                [RESOURCE_ENERGY]: energy,
                getUsedCapacity: () => energy,
                getFreeCapacity: () => capacity - energy,
            },
        });
        const workers = {
            hoBuilder: mkCreep("hoBuilder", "builder", 21, 0, 300),
            hoUpgrader: mkCreep("hoUpgrader", "upgrader", 40, 0, 300),
            hoBusy: mkCreep("hoBusy", "builder", 19, 100, 300),
        };
        const tick = () => {
            time++;
            global.Game = Object.assign({}, saved.game, { time, creeps: Object.assign({}, workers) });
        };
        global.Memory = { settings: {}, rooms: {}, creeps: {} };
        const transfers = [];
        const giver = (name, energy) => ({
            name, room, pos: new RoomPosition(20, 20, "HoRoom"),
            store: { [RESOURCE_ENERGY]: energy, getUsedCapacity: () => energy },
            transfer: (t, r, amount) => { transfers.push(name + ">" + t.name + ":" + amount); return OK; },
        });
        const storage = { structureType: STRUCTURE_STORAGE };
        let lookups = 0;
        census.creepsByRole = function () { lookups++; return saved.byRole.apply(census, arguments); };

        tick();
        let counted = 0;
        const realRecord = cpuMeter.record;
        cpuMeter.record = function (group, key) {
            if (group === "spans" && key === "handoff") counted++;
            return realRecord.apply(cpuMeter, arguments);
        };
        const given = handoff.offer(giver("hoHauler", 400), storage);
        const again = handoff.offer(giver("hoHauler2", 400), storage); // hoBuilder already served
        cpuMeter.record = realRecord;
        assert(given === 300 && again === 0 && transfers.join() === "hoHauler>hoBuilder:300" &&
            !workers.hoBuilder.memory.loadTarget && workers.hoBusy.memory.loadTarget === "pile1" && counted === 1,
            "0194: a carrier on its way to storage hands its energy to the empty worker next to it, once (" + transfers.join() + ", " +
            JSON.stringify([given, again, workers.hoBuilder.memory.loadTarget || null, counted]) + ")");
        assert(lookups === handoff.RECEIVERS.length,
            "0194: the room's empty workers are listed once per room per tick (" + lookups + " census lookups for 2 offers)");

        tick();
        workers.hoBuilder.memory.loadTarget = "pile1";
        transfers.length = 0;
        const spawnTarget = handoff.offer(giver("hoHauler", 400), { structureType: STRUCTURE_EXTENSION });
        const tiny = handoff.offer(giver("hoHauler", 30), storage);
        Memory.settings.handoff = { enabled: false };
        const off = handoff.offer(giver("hoHauler", 400), storage);
        Memory.settings.handoff = {};
        tick();
        lookups = 0;
        const quiet = handoff.offer(giver("hoHauler", 400), { structureType: STRUCTURE_TOWER });
        assert(spawnTarget === 0 && tiny === 0 && off === 0 && quiet === 0 && lookups === 0 && !transfers.length,
            "0194: no handoff from a delivery to spawn/extension/tower, a tiny load, or with handoff.enabled false - and no lookup then");
    } finally {
        census.creepsByRole = saved.byRole;
        global.Game = saved.game;
        global.Memory = saved.memory;
    }
};
