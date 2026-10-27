module.exports = function creepEnergyStateCases(PROJECT, assert) {
    const path = require("path");
    require(path.join(PROJECT, "src/prototypes/roomObject"));
    require(path.join(PROJECT, "src/prototypes/creep"));

    const savedGetObjectById = Game.getObjectById;
    const objects = {};
    Game.getObjectById = (id) => objects[id] || null;

    try {
        const roomName = "CreepEnergyStateRoom";
        const pos = (x, y) => new RoomPosition(x, y, roomName);
        const makeCreep = (name, x, y) => Object.assign(Object.create(Creep.prototype), {
            name,
            room: { name: roomName },
            pos: pos(x, y),
            memory: { stack: [["GetEnergy", ""]], loadTarget: "" },
            store: { energy: 0, getFreeCapacity: () => 50, getUsedCapacity: () => 0 },
        });

        const storage = Object.assign(new Structure(), {
            id: "creep-energy-far-storage",
            pos: pos(20, 20),
            store: { energy: 500 },
        });
        objects[storage.id] = storage;
        const withdrawer = makeCreep("creep-energy-far-withdrawer", 10, 10);
        withdrawer.memory.stack[0][1] = storage.id;
        withdrawer.memory.loadTarget = storage.id;
        let moves = 0;
        let withdraws = 0;
        withdrawer.moveTo = () => { moves++; return OK; };
        withdrawer.withdraw = () => { withdraws++; return ERR_NOT_IN_RANGE; };
        withdrawer.runGetEnergy(storage.id);
        assert(moves === 1 && withdraws === 0,
            "GetEnergy moves toward a distant store without issuing an out-of-range withdraw");
        assert(withdrawer.getState() === "GetEnergy" && withdrawer.memory.loadTarget === storage.id,
            "GetEnergy keeps its state and reservation while traveling to a store");

        const source = Object.assign(new Source(), {
            id: "creep-energy-adjacent-source",
            pos: pos(10, 11),
        });
        objects[source.id] = source;
        const harvester = makeCreep("creep-energy-source-harvester", 10, 10);
        harvester.memory.stack[0][1] = source.id;
        let harvests = 0;
        harvester.harvest = () => { harvests++; return OK; };
        harvester.runGetEnergy(source.id);
        assert(harvests === 1,
            "GetEnergy issues a single harvest intent for an adjacent source");
        assert(harvester.getState() === "GetEnergy",
            "GetEnergy keeps harvesting state while the creep still has free capacity");

        const missing = makeCreep("creep-energy-missing-target", 10, 10);
        missing.memory.stack[0][1] = "creep-energy-missing-pile";
        missing.memory.loadTarget = "creep-energy-missing-pile";
        missing.runGetEnergy("creep-energy-missing-pile");
        assert(missing.memory.stack === undefined && !missing.memory.loadTarget,
            "GetEnergy releases its pile reservation when the target disappears");
    } finally {
        Game.getObjectById = savedGetObjectById;
    }
};
