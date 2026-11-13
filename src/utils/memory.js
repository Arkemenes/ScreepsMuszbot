"use strict";

// Kept at module scope so the reference survives between ticks - that is what
// lets us skip the (expensive) Memory JSON.parse on consecutive ticks.
const memoryFlush = require("./memoryFlush");

let memory;
let tick;

module.exports = {
    wrap(fn) {
        // the engine serializes on its own when it parsed Memory this tick
        let force = false;
        if (tick && tick + 1 === Game.time && memory) {
            // Skip the server's default Memory deserialization and reuse last
            // tick's object. `global.Memory =` (not bare `Memory =`) so this
            // keeps working under "use strict".
            delete global.Memory;
            global.Memory = memory;
        } else {
            const parsed = Memory;
            force = true;
            // ROADMAP 0225: after a skipped tick the heap copy is newer than the stored
            // one (unflushed ticks) unless another global wrote in between - the stamp
            // of the last flush tells the two apart.
            if (memory && tick && tick < Game.time && memory.flushedAt !== undefined &&
                parsed && parsed.flushedAt === memory.flushedAt) {
                delete global.Memory;
                global.Memory = memory;
            } else {
                memory = parsed;
            }
        }

        tick = Game.time;

        // ROADMAP 0223: stats stay reachable here but out of the serialized Memory
        require("./statsStore").attach();

        fn();

        if (tick % 10000 == 0) {
            global.GCStructureMemory();
        }

        // RawMemory._parsed = Memory is the undocumented way of saving: the engine
        // serializes it after our loop (charged, outside the in-script getUsed) and the
        // Memory watcher/console keep working. ROADMAP 0225: one tick in
        // memory.flushEvery, or when an action asked for it (utils/memoryFlush).
        if (memoryFlush.due(force)) {
            Memory.flushedAt = Game.time;
            RawMemory._parsed = Memory;
            memoryFlush.done();
        } else if (RawMemory._parsed) {
            RawMemory._parsed = undefined;
        }
    },
    // test hook: forget the heap copy, as a global reset does
    reset() {
        memory = undefined;
        tick = undefined;
        memoryFlush.reset();
    },
};

// This is called during global reset to set up structure memory,
// because it doesn't need to be called often.
if (!Memory.structures) {
    console.log("[Memory] Initializing structure memory");
    Memory.structures = {};
}

// Adds structure memory to OwnedStructure things.
// Easier to reason about garbage collection in this implementation.
Object.defineProperty(OwnedStructure.prototype, "memory", {
    get: function () {
        if (!Memory.structures) Memory.structures = {};
        if (!Memory.structures[this.id]) Memory.structures[this.id] = {};
        return Memory.structures[this.id];
    },
    set: function (v) {
        if (!Memory.structures) Memory.structures = {};
        return _.set(Memory, "structures." + this.id, v);
    },
    configurable: true,
    enumerable: false,
});

// Call this periodically to garbage collect structure memory
// (I find once every 10k ticks is fine)
global.GCStructureMemory = function () {
    if (!Memory.structures) Memory.structures = {};
    for (var id in Memory.structures)
        if (!Game.structures[id]) {
            console.log(
                "Garbage collecting structure " +
                    id +
                    ", " +
                    JSON.stringify(Memory.structures[id])
            );
            delete Memory.structures[id];
        }
};
