"use strict";
const assert = require("assert");
const { validate, canonicalFrame: canonical, terrain } = require("./run.cjs");
module.exports = function (check) {
    check = check || ((condition, message) => assert(condition, message));
    for (const ticks of [NaN, -1, 0, 11, 501, 20.5]) {
        let rejected = false;
        try { validate({ ticks, command: "labTravel" }); } catch (_) { rejected = true; }
        check(rejected, "0215 rejects invalid tick limit " + ticks);
    }
    assert.throws(() => validate({ ticks: 20, command: "unknown" }), /Unknown fixture command/);
    validate({ ticks: 20, command: "labTravel" });
    const before = { objects: [{ x: 1, meta: { created: 1 } }], memory: { order: "a", meta: { state: 2 } } };
    check(JSON.stringify(canonical(before)) === JSON.stringify(canonical({ memory: { order: "a", meta: { state: 2 } }, objects: [{ x: 1 }] })), "0215 ignores only storage record metadata in canonical state");
    check(JSON.stringify(canonical(before)) !== JSON.stringify(canonical({ objects: [{ x: 2 }], memory: before.memory })), "0215 preserves physical differences");
    check(JSON.stringify(canonical(before)) !== JSON.stringify(canonical({ objects: [{ x: 1 }], memory: { order: "b" } })), "0215 preserves Memory differences");
    check(canonical(before).memory.meta.state === 2, "0215 preserves user Memory.meta");
    const nested = { objects: [], memory: { objects: [{ meta: { state: 2 }, $loki: 9 }] } };
    check(canonical(nested).memory.objects[0].meta.state === 2 && canonical(nested).memory.objects[0].$loki === 9, "0215 preserves metadata-shaped keys inside Memory.objects");
    const rooms = terrain();
    check(rooms.length === 2 && rooms.every(r => r.terrain.length === 2500), "0215 defines two complete room terrains");
    check(rooms[0].terrain[25 * 50 + 49] === "0" && rooms[1].terrain[25 * 50] === "0", "0215 rooms have a shared traversable exit");
};
if (require.main === module) { module.exports(); console.log("0215 contracts passed"); }
