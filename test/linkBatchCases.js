// ARK-289 block B: collector links batch their sends (link.sendMin / link.flushTicks) and
// the second collector of a room returns before it scans for a target.
module.exports = function (project, assert) {
    const path = require("path");
    const saved = { game: global.Game, memory: global.Memory };
    try {
        const linkMod = require(path.join(project, "src/structures/link"));
        const roomCache = require(path.join(project, "src/utils/roomCache"));

        const store = (energy, cap) => ({
            energy,
            getCapacity: () => cap,
            getFreeCapacity: () => cap - energy,
            getUsedCapacity: () => energy,
        });
        let calls = { sends: [], free: 0, isCollector: 0 };
        const mkCollector = (id, energy, roomRef) => ({
            id, structureType: STRUCTURE_LINK, my: true, cooldown: 0,
            pos: new RoomPosition(5, 5, "LinkBatchRoom"), room: roomRef,
            store: store(energy, 800),
            isCollector: () => true,
            isActive: () => true,
            transferEnergy(target, amount) { calls.sends.push({ from: id, target: target.id, amount }); return OK; },
        });
        const mkTarget = (id, energy) => {
            const s = store(energy, 800);
            const free = s.getFreeCapacity;
            s.getFreeCapacity = () => { calls.free++; return free(); };
            return {
                id, structureType: STRUCTURE_LINK, my: true, cooldown: 0,
                pos: new RoomPosition(40, 40, "LinkBatchRoom"), store: s,
                isCollector: () => { calls.isCollector++; return false; },
            };
        };
        const mkRoom = (name, list, extra) => {
            const room = Object.assign(new Room(name), { controller: null, storage: undefined, find: (type) => (type === FIND_STRUCTURES ? list : []) }, extra || {});
            list.forEach((s) => { if (s.room === undefined || s.room === null) s.room = room; });
            return room;
        };
        const at = (time, settings) => {
            global.Game = Object.assign({}, saved.game, { time });
            global.Memory = Object.assign({}, saved.memory, { settings: settings || {}, rooms: {} });
        };
        const run = (time, collector, settings) => {
            at(time, settings);
            calls.sends = [];
            linkMod.run(collector);
            return calls.sends.length;
        };

        // --- send threshold and flush: a 100-energy collector waits, 400 goes, 20 ticks flush
        {
            const col = mkCollector("lb-col", 400, null);
            const target = mkTarget("lb-target", 0);
            col.room = mkRoom("LinkBatchRoom", [col, target]);
            assert(run(500000, col) === 1, "0202 link: a collector holding link.sendMin (400) sends");
            assert(calls.sends[0].amount === 400, "0202 link: ...the whole load goes in one transferEnergy");

            col.store = store(399, 800);
            assert(run(500001, col) === 0, "0202 link: 399 energy, 1 tick after the last send, waits (sendMin boundary)");
            col.store = store(400, 800);
            assert(run(500002, col) === 1, "0202 link: exactly 400 energy sends again at once");

            col.store = store(100, 800);
            assert(run(500003, col) === 0, "0202 link: 100 energy shortly after a send is held back");
            assert(run(500021, col) === 0, "0202 link: ...still held 19 ticks after the last send (flush boundary)");
            assert(run(500022, col) === 1, "0202 link: ...flushed once link.flushTicks (20) passed since the last send");

            col.store = store(49, 800);
            assert(run(500060, col) === 0, "0202 link: the flush still needs the 50-energy floor");

            col.store = store(100, 800);
            assert(run(500100, col, { link: { flushTicks: 5 } }) === 1, "0202 link: link.flushTicks is configurable");
            col.store = store(300, 800);
            assert(run(500101, col, { link: { sendMin: 250 } }) === 1, "0202 link: link.sendMin is configurable");
        }

        // --- urgent receiving side sends below sendMin
        {
            const prime = (id, room) => { // one recent send so only the urgency can release the next
                const c = mkCollector(id, 400, null);
                const t = mkTarget(id + "-t", 0);
                c.room = room(c, t);
                assert(run(600000, c) === 1, "0202 link: setup send for " + id);
                c.store = store(100, 800);
                return { c, t };
            };
            // controller about to downgrade
            const ctrl = { my: true, level: 4, ticksToDowngrade: 100, pos: new RoomPosition(25, 25, "LinkUrgentA") };
            const a = prime("lb-urg-a", (c, t) => mkRoom("LinkUrgentA", [c, t], { controller: ctrl }));
            assert(run(600001, a.c) === 1, "0202 link: a controller-critical room is served below sendMin");

            // storage at/under its reserve floor
            const b = prime("lb-urg-b", (c, t) => mkRoom("LinkUrgentB", [c, t], { storage: { store: store(0, 1000000) } }));
            assert(run(600001, b.c) === 1, "0202 link: storage below its reserve is served below sendMin");

            // critical economy (a hungry spawn) with a receiving link under the fill ratio
            const hungry = { structureType: STRUCTURE_SPAWN, my: true, store: store(0, 300) };
            const mkEcon = (name) => (c, t) => mkRoom(name, [c, t], {
                energyAvailable: 100, energyCapacityAvailable: 300,
                find: (type) => (type === FIND_STRUCTURES ? [c, t] : type === FIND_MY_STRUCTURES ? [hungry] : []),
            });
            const d = prime("lb-urg-c", mkEcon("LinkUrgentC"));
            assert(run(600001, d.c) === 1, "0202 link: a critical economy is served below sendMin");

            // the same critical economy but every receiving link above the fill ratio: nothing to send to
            const e = prime("lb-urg-d", mkEcon("LinkUrgentD"));
            e.t.store = store(790, 800);
            assert(run(600001, e.c) === 0, "0202 link: urgency never sends into a receiving link above the fill ratio");

            // a calm room (full spawns, no controller risk) stays batched
            const calm = prime("lb-urg-e", (c, t) => mkRoom("LinkCalm", [c, t], { energyAvailable: 300, energyCapacityAvailable: 300 }));
            assert(run(600001, calm.c) === 0, "0202 link: a calm room keeps batching below sendMin");
        }

        // --- the saving: a 10/tick source link, 100 ticks
        {
            const simulate = (settings) => {
                const col = mkCollector("lb-sim-" + (settings.link ? "old" : "new"), 0, null);
                const target = mkTarget("lb-sim-target", 0);
                col.room = mkRoom("LinkSimRoom", [col, target], { energyAvailable: 300, energyCapacityAvailable: 300 });
                let sends = 0;
                for (let t = 0; t < 100; t++) {
                    col.store = store(col.store.energy + 10, 800);
                    target.store = store(0, 800);
                    const n = run(700000 + t, col, settings);
                    sends += n;
                    if (n) col.store = store(0, 800);
                }
                return sends;
            };
            const oldWay = simulate({ link: { sendMin: 50, flushTicks: 1 } }); // the pre-0202 rule
            const batched = simulate({});
            assert(oldWay >= 18, "0202 link: sendMin 50 / flushTicks 1 reproduces the per-load sends (" + oldWay + ")");
            assert(batched <= 6 && batched * 3 <= oldWay,
                "0202 link: the default rule sends at least 3x less often over 100 ticks (" + batched + " vs " + oldWay + ")");
        }

        // --- the second collector of a room returns before any target scan
        {
            const a = mkCollector("lb-two-a", 450, null);
            const b = mkCollector("lb-two-b", 450, null);
            const target = mkTarget("lb-two-t", 0);
            const other = mkTarget("lb-two-o", 0);
            const room = mkRoom("LinkTwoRoom", [a, b, target, other]);
            a.room = room; b.room = room;
            calls.free = 0; calls.isCollector = 0;
            assert(run(800000, a) === 1, "0202 link: the first collector of the room sends");
            const freeAfterFirst = calls.free, isCollAfterFirst = calls.isCollector;
            assert(freeAfterFirst > 0 && isCollAfterFirst > 0, "0202 link: the first collector scans the receiving links");
            calls.sends = [];
            linkMod.run(b);
            assert(calls.sends.length === 0, "0202 link: the second collector of the room sends nothing this tick");
            assert(calls.free === freeAfterFirst && calls.isCollector === isCollAfterFirst,
                "0202 link: ...and never reads a receiving link (no candidate list built after the claim)");
            assert(run(800001, b) === 1, "0202 link: the claim resets next tick, the second collector sends");
        }

        // --- the candidate list comes from the per-type bucket, not a scan of every structure
        {
            let typeReads = 0;
            const extensions = [];
            for (let i = 0; i < 300; i++) {
                extensions.push({ id: "lb-ext" + i, get structureType() { typeReads++; return STRUCTURE_EXTENSION; } });
            }
            const col = mkCollector("lb-scan-col", 450, null);
            const target = mkTarget("lb-scan-t", 0);
            const room = mkRoom("LinkScanRoom", [col, target].concat(extensions));
            col.room = room;
            at(900000);
            // another caller of the same tick buckets the room first (as hauler/needs do)
            roomCache.structuresByType(room, STRUCTURE_CONTAINER);
            const before = typeReads;
            calls.sends = [];
            linkMod.run(col);
            assert(calls.sends.length === 1, "0202 link: the send still happens with 300 other structures in the room");
            assert(typeReads === before, "0202 link: the target lookup reads no structureType of the room's 300 other structures (" + (typeReads - before) + ")");
        }
    } finally {
        global.Game = saved.game;
        global.Memory = saved.memory;
    }
};
