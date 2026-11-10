let creepLogic = require("./roles");
const cpuMeter = require("./utils/cpuMeter");
// ROADMAP 0213 A: exclusive CPU partition for the Grafana Sankey (Memory.stats.cpu.sankey)
const cpuSankey = require("./utils/cpuSankey");
// ROADMAP 0213 B: Energy Sankey (Memory.stats.economy)
const energyFlow = require("./utils/energyFlow");
// ROADMAP 0213 C: Activity ROI (Memory.stats.activities)
const activity = require("./utils/activity");
const energyLedger = require("./utils/energyLedger");
let structureLogic = require("./structures");
const structureIndex = require("./utils/structureIndex");
// the dispatch loop only needs the owned structures that have logic (ramparts run per room)
structureIndex.track(Object.keys(structureLogic).filter((type) => type !== STRUCTURE_RAMPART));
let roomLogic = require("./rooms");
let prototypes = require("./prototypes");
let utils = require("./utils");
let config = require("./utils/config");
// ROADMAP 0162: which guard()ed subsystems run in this tick's bucket band
const cpuTier = require("./utils/cpuTier");
// ARK-116: count successful game actions (0.2 CPU each) - after ./prototypes replaced move/moveTo
const intentMeter = require("./utils/intentMeter");
intentMeter.install();

// Profiler wraps every prototype method, which is not free even when idle -
// only pay for it when explicitly switched on from the console:
//   Memory.settings.profiler = true
// Checked every tick (not just at module load) so flipping the flag from the
// console takes effect on the next tick instead of requiring a global reset.
let profilerEnabled = false;
// roomLogic functions replaced by registerFN while profiling, put back when it ends
let ownOriginals = null;
function maybeEnableProfiler() {
    if (!profilerEnabled && Memory.settings && Memory.settings.profiler) {
        profilerEnabled = true;
        utils.profiler.enable();
        // screeps-profiler only auto-wraps the engine prototypes it's
        // handed (Profiler.prototypes) - our own dispatch layer
        // (roleLogic[role].run(), structureLogic[type].run(), and the big
        // per-room passes) lives on plain objects/functions, so a profile()
        // run showed nothing for any of it. Register those too, once, right
        // here - same wrap, same on/off switch, no extra cost when the
        // profiler is disabled.
        for (const role in creepLogic) {
            utils.profiler.registerObject(creepLogic[role], "role:" + role);
        }
        for (const type in structureLogic) {
            utils.profiler.registerObject(
                structureLogic[type],
                "structure:" + type
            );
        }
        ownOriginals = {
            planCity: roomLogic.planCity,
            getIntel: roomLogic.getIntel,
            spawning: roomLogic.spawning,
        };
        roomLogic.planCity = utils.profiler.registerFN(
            roomLogic.planCity,
            "roomLogic.planCity"
        );
        roomLogic.getIntel = utils.profiler.registerFN(
            roomLogic.getIntel,
            "roomLogic.getIntel"
        );
        roomLogic.spawning = utils.profiler.registerFN(
            roomLogic.spawning,
            "roomLogic.spawning"
        );
    }
}

// Low bucket: pause the optional modules until it refills (cpu.shedBucket).
function shedding() {
    return Game.cpu.bucket < config.get("cpu.shedBucket", 2000);
}

// A pixel zeroes the bucket; only make one while the measured average leaves room to
// refill it (pixel.minHeadroom under the limit). No published window = no pixel.
function pixelHeadroom() {
    if (!config.get("pixel.headroomGate", true)) return true;
    const snap = cpuMeter.snapshot();
    return !!snap && snap.used <= Game.cpu.limit - config.get("pixel.minHeadroom", 3);
}

// cpu.throttle (ARK-235): roles that only run one tick in `every` while the bucket band is at
// or below maxBand - null when it does not apply this tick.
function roleThrottle() {
    const t = config.get("cpu.throttle", null);
    if (!t || !Array.isArray(t.roles) || !t.roles.length || !(t.every > 1)) return null;
    if (cpuTier.level() > cpuTier.BANDS.indexOf(t.maxBand || "normal")) return null;
    return t;
}

function disableProfiler() {
    utils.profiler.disable();
    if (ownOriginals) {
        roomLogic.planCity = ownOriginals.planCity;
        roomLogic.getIntel = ownOriginals.getIntel;
        roomLogic.spawning = ownOriginals.spawning;
        ownOriginals = null;
    }
    profilerEnabled = false;
}

// Once a `profile(ticks)` session's window has fully closed (the report
// already printed on the disableTick itself, inside utils.profiler.wrap),
// turn the setting back off so a future global reset doesn't re-wrap every
// prototype method for a session nobody asked for anymore.
function maybeAutoDisableProfiler() {
    // A profile session costs several times the normal CPU (every engine call is
    // wrapped): on 2026-10-03 one drained the bucket from 8500 to ~900 in 100 ticks.
    // Below profile.minBucket the window is closed on this very tick (the report still
    // prints from the ending tick), whatever its planned length.
    if (
        Memory.profiler &&
        Memory.profiler.type === "profile" &&
        Number.isInteger(Memory.profiler.disableTick) &&
        Game.time < Memory.profiler.disableTick &&
        Game.cpu.bucket < config.get("profile.minBucket", 100)
    ) {
        console.log("[profile] bucket " + Game.cpu.bucket + " < " + config.get("profile.minBucket", 100) + ": closing the window early");
        Memory.profiler.disableTick = Game.time;
    }
    if (
        Memory.settings &&
        Memory.settings.profiler &&
        Memory.profiler &&
        Memory.profiler.type === "profile" &&
        Number.isInteger(Memory.profiler.disableTick) &&
        Game.time > Memory.profiler.disableTick
    ) {
        // L2 (ROADMAP 0113): keep the heaviest functions, per tick, for Grafana and take
        // every wrapper off again - nothing keeps costing once the session is over
        cpuMeter.setFns(
            utils.profiler.rows(),
            Memory.profiler.ticks || Memory.profiler.disableTick - Memory.profiler.enabledTick + 1
        );
        printCallers(15);
        disableProfiler();
        Memory.settings.profiler = false;
        Memory.profiler = null;
        // the per-subsystem CPU meter was reset by profile(): print it with the report
        console.log("[profile] cpuTop da janela (inclui o overhead do profiler):");
        printCpuTop(15);
        resetCpuMeter();
    }
}

// --- console: profile(ticks=100) ----------------------------------------
// Turns on Game.profiler for `ticks` ticks, lets it print its own report on
// the last tick (screeps-profiler's usual behavior), then flips
// Memory.settings.profiler back off by itself - see
// maybeAutoDisableProfiler() above. Writes Memory.profiler directly instead
// of calling Game.profiler.profile() because Game.profiler may not exist
// yet the very first time this runs (it's only built by utils.profiler.wrap
// on a tick where the setting is already on).
global.profile = function (ticks) {
    ticks = Number.isInteger(ticks) && ticks > 0 ? ticks : 100;
    Memory.settings = Memory.settings || {};
    Memory.settings.profiler = true;
    resetCpuMeter(); // the same window feeds the cpuTop table printed at the end
    utils.profiler.clearCallers();
    Memory.profiler = {
        map: {},
        totalTime: 0,
        enabledTick: Game.time + 1,
        disableTick: Game.time + ticks,
        type: "profile",
        filter: undefined,
    };
    console.log(
        `[profile] profiling ${ticks} ticks (until tick ${Game.time + ticks}); ` +
            "report and the cpuTop table print automatically, then the profiler turns itself off"
    );
};

// Run `fn`, but never let one subsystem's exception abort the whole tick. The time
// it took feeds the CPU meter (utils/cpuMeter, ROADMAP 0113): always as a module (the
// label prefix before ":"), and, when `group`/`key` are given, also under that
// group (roles / structures) so Grafana can tell one role or structure type from
// another.
function meterKey(label) {
    const i = label.indexOf(":");
    return i < 0 ? label : label.slice(0, i);
}
function guard(label, fn, group, key, group2, key2) {
    const module = meterKey(label);
    if (!cpuTier.allows(module)) { cpuTier.skip(module); return; }
    const prevGroup = intentMeter.getActiveGroup();
    if (!prevGroup) intentMeter.setActiveGroup("managers");
    const start = Game.cpu.getUsed();
    try {
        fn();
    } catch (e) {
        console.log("[" + label + "] " + (e && e.stack ? e.stack : e));
    } finally {
        intentMeter.setActiveGroup(prevGroup);
    }
    const used = Game.cpu.getUsed() - start;
    cpuMeter.record("modules", module, used);
    if (group) cpuMeter.record(group, key, used);
    if (group2) cpuMeter.record(group2, key2, used);
}
// Console: cpuTop(n=15) prints the heaviest modules / roles / structures / spans of the
// window in progress (cpuTop(0) prints and restarts it); "unguarded" is whatever the
// guards do not cover (Memory parse, loops outside guard, profiler overhead). The same
// numbers are published every stats.cpuWindowTicks ticks in Memory.stats.cpu.meter.
function printCpuTop(n, reportBalance) {
    const current = cpuMeter.live();
    const closed = current.ticks === 0 && cpuMeter.snapshot();
    const live = closed || current;
    const ticks = Math.max(1, live.ticks);
    let guarded = 0;
    Object.keys(live.modules).forEach((k) => { guarded += live.modules[k].avg * ticks; });
    console.log("[cpuTop] " + live.ticks + " ticks in " + (closed ? "closed" : "partial") + " window (target " +
        config.get("stats.cpuWindowTicks", 60) + "; ticks " + live.fromTick + ".." + live.toTick +
        "; measured since meter reset " + current.totalTicks + "), script avg " + live.used.toFixed(2) + "/tick (before engine finalization), guarded " + (guarded / ticks).toFixed(2) + ", unguarded " + (live.used - guarded / ticks).toFixed(2) +
        (closed ? " (closed window at tick " + live.at + ")" : "") +
        "; boot " + live.bootTick + (live.includesReset ? " includesReset(cold start in window)" : "") +
        ", max tick " + live.maxTick.toFixed(2) + ", base operations (intents x0.2) " + (live.intentCpu || 0).toFixed(2));
    const balance = reportBalance || cpuMeter.accounting();
    if (balance.validTicks) console.log("[cpuBalance] bucket balance " + balance.validTicks + "/" + balance.ticks +
        " intervals (" + balance.fromTick + ".." + balance.toTick + "): inferred " + balance.used +
        "/tick, headroom " + balance.headroom + "; paired " + balance.pairedTicks +
        ", paired debit " + balance.pairedUsed + ", script " + balance.scriptUsed + ", unobserved residual " + balance.residual +
        ", missing end " + balance.missingEndTicks + ", invalid " + balance.skippedTicks + ", skipped game ticks " + balance.missingTicks +
        "; boot " + balance.bootTick + (balance.includesReset ? " includesReset" : "") + ", warm " + balance.warmUsed +
        (balance.coldUsed !== null ? ", cold tick " + balance.coldUsed : "") + ", max " + balance.maxUsed);
    else console.log("[cpuBalance] bucket balance unavailable: " + balance.ticks + " intervals, " + balance.skippedTicks + " invalid");
    const probes = require("./utils/probe").snapshot();
    if (probes.names.length) console.log("[probe] share of calls that saw the same inputs as the previous call (since tick " + probes.since + "): " +
        probes.names.map((p) => p.name + " " + p.rate + "% of " + p.calls).join(", "));
    const limit = n > 0 ? n : 15;
    cpuMeter.GROUPS.forEach((group) => {
        const rows = Object.keys(live[group]).map((k) => ({ k, s: live[group][k] }));
        rows.sort((a, b) => b.s.avg - a.s.avg);
        if (group !== "modules") console.log("  [" + group + "]");
        rows.slice(0, limit).forEach((r) => console.log("  " + r.k + ": " + r.s.avg.toFixed(3) + "/tick, " + r.s.calls.toFixed(1) + " calls/tick, max " + r.s.max.toFixed(2)));
    });
}
function resetCpuMeter() {
    const tp = utils.terminalOps.perf;
    Object.keys(tp).forEach((k) => delete tp[k]);
    cpuMeter.reset();
}
// Who calls Room.find (profile(N) session): per-tick average of the
// heaviest callers, so the 60 Room.find/tick can be traced to code.
function printCallers(n) {
    const ticks = Math.max(1, Memory.profiler.disableTick - Memory.profiler.enabledTick + 1);
    const rows = utils.profiler.callers();
    ["Room.find"].forEach((target) => {
        const mine = rows.filter((r) => r.name.indexOf(target + "<-") === 0);
        let total = 0;
        mine.forEach((r) => { total += r.calls; });
        console.log("[profile] " + target + " callers: " + (total / ticks).toFixed(1) + " calls/tick");
        mine.slice(0, n).forEach((r) => console.log("  " + r.name.slice(target.length + 2) + ": " + (r.calls / ticks).toFixed(2) + " calls/tick, " + (r.time / ticks).toFixed(3) + " cpu/tick"));
    });
    utils.profiler.clearCallers();
}
// Console: cpuProbe() prices the measuring itself - what an empty guard() and a bare
// Game.cpu.getUsed() cost - and projects it over the guard calls of the window in
// progress (cpuTop), to tell how much of "unguarded" is just the meter's own overhead.
global.cpuProbe = function () {
    const N = 300;
    let t = Game.cpu.getUsed();
    for (let i = 0; i < N; i++) Game.cpu.getUsed();
    const perGetUsed = (Game.cpu.getUsed() - t) / N;
    t = Game.cpu.getUsed();
    for (let i = 0; i < N; i++) guard("probe", () => {});
    const perGuard = (Game.cpu.getUsed() - t) / N;
    cpuMeter.drop("modules", "probe");
    const live = cpuMeter.live();
    let guards = 0;
    Object.keys(live.modules).forEach((k) => { guards += live.modules[k].calls; });
    console.log("[cpuProbe] getUsed " + perGetUsed.toFixed(4) + ", empty guard " + perGuard.toFixed(4) + " CPU; " + guards.toFixed(0) + " guards/tick => ~" + (guards * perGuard).toFixed(2) + " CPU/tick of measuring overhead");
};
global.cpuTop = function (n) {
    printCpuTop(n);
    if (n === 0) resetCpuMeter();
};
global.cpuAuditMemory = () => require("./utils/cpuAudit").memory();
global.cpuAuditRoomFields = () => require("./utils/cpuAudit").roomFields();
global.ordersAudit = (options) => require("./utils/ordersAudit").print(options);

// ARK-145: report balances cover only the requested new origins, not the boot history.
const cpuReport = require("./utils/cpuReport");
global.cpuReport = function (n) {
    const request = cpuReport.arm(n);
    console.log("[cpuReport] armed: prints after " + request.requestedTicks + " new ticks (window " + request.fromTick + ".." + request.toTick +
        (request.capped ? "; capped at the balance window" : "") + "); settings " + JSON.stringify(request.settings) + "; a global reset cancels it");
};
function maybeCpuReport() {
    const report = cpuReport.poll();
    if (!report) return;
    if (report.cancelled) { console.log("[cpuReport] cancelled: " + report.reason); return; }
    console.log("[cpuReport] reached at tick " + Game.time + " - " + (report.automatic ? "automatic" : "manual") +
        " isolated window " + report.fromTick + ".." + report.toTick + ": " + (report.complete ? "complete" : "incomplete") +
        "; settings " + JSON.stringify(report.settings) + "; settingsMatch " + report.settingsMatch +
        (report.settingsMatch ? "" : "; endingSettings " + JSON.stringify(report.endingSettings)) +
        "; module/role/span table uses its own recent window");
    printCpuTop(40, report.balance);
}

module.exports.loop = function () {
    // what the tick had already used before our code ran (engine setup, a global reset's
    // module load), and what the profiler/Memory wrappers cost - the "tick" meter group
    const entryCpu = Game.cpu.getUsed();
    // memory.wrap is the OUTERMOST layer on purpose: anything that touches `Memory`
    // before its cached object is swapped in (maybeEnableProfiler reads
    // Memory.settings) makes the engine JSON.parse the whole Memory every tick - ~3.5
    // CPU/tick in the 2026-10-03 profile (the "prelude" of the tick meter group).
    utils.memory.wrap(function () {
        cpuMeter.beginTick();
        maybeEnableProfiler();
        utils.profiler.wrap(function () {
            const prelude = Game.cpu.getUsed() - entryCpu;
            cpuMeter.record("tick", "entry", entryCpu);
            cpuMeter.record("tick", "prelude", prelude);
            // first guard of the tick, so every later module/creep lands in the vector it opens
            if (cpuSankey.enabled()) guard("stats.cpuSankey", () => cpuSankey.tick(prelude));
            // Must run AFTER memory.wrap swapped in the cached Memory object: before
            // it, the writes landed on the freshly parsed Memory, which the swap
            // throws away - the session never closed (and cpuTop printed every tick).
            maybeAutoDisableProfiler();
            // make a list of all of our rooms
            Game.myRooms = _.filter(
                Game.rooms,
                (r) => r.controller && r.controller.level > 0 && r.controller.my
            );
            // keep city-plan segments (0007) loadable for next tick
            guard("planStore", () => utils.planStore.activate());
            // ROADMAP 0146: one pass per global that drops dead/derived fields from Memory.rooms
            guard("memoryCleanup", () => require("./utils/memoryCleanup").run());
            // Assembly migration and dead squads must not depend on a survivor's role.
            guard("squads", () => require("./utils/squad").maintain());
            // ROADMAP 0171: resume claimRoom only after the Observer supplies current vision.
            guard("claimCheck", () => roomLogic.remotes.processPendingClaimCheck());
            // ROADMAP 0154 T6: close/re-apply experiment overlays before needs and spawn read settings
            guard("experiments", () => require("./utils/experiments").reconcile());
            // Resolve the central warehouse before any economy/role reads it.
            _.forEach(Game.myRooms, (r) =>
                guard("bootstrapStorage:" + r.name, () => require("./utils/bootstrapStorage").prepareRoom(r))
            );
            // get intel for each room
            // ROADMAP 0162: own rooms are tier 0; rooms we only see (scouts, observer) tier 1
            _.forEach(Game.rooms, (r) => {
                const owned = r.controller && r.controller.my;
                const knownHostiles = !owned && roomLogic.hasKnownHostiles(r);
                if (!owned && !knownHostiles && !cpuTier.allows("intelRemote")) { cpuTier.skip("intelRemote"); return; }
                if (!roomLogic.shouldRunIntel(r)) return;
                guard("intel:" + r.name, () => roomLogic.getIntel(r));
            });
            guard("autoLoot", () => require("./rooms/autoLoot").tick());
            // plan the city layout for each room in our empire
            _.forEach(Game.myRooms, (r) =>
                guard("plan:" + r.name, () => roomLogic.planCity(r))
            );
            // preview the layout for a scouted (not owned) room on request -
            // see planLayout()/roles/scout.js. Needs the scout parked there
            // for vision, same as Game.myRooms needs an owned structure/creep.
            if (Memory.layoutRequests) guard("layoutRequests", () => require("./structures/observer").expireLayoutRequests());
            _.forEach(Game.rooms, (r) => {
                if (Memory.layoutRequests && Memory.layoutRequests[r.name] && !cpuTier.allows("layoutPreview")) { cpuTier.skip("layoutPreview"); return; }
                if (
                    Memory.layoutRequests &&
                    Memory.layoutRequests[r.name] &&
                    !(r.controller && r.controller.my)
                ) {
                    guard("plan:" + r.name, () =>
                        roomLogic.planCity(r, { preview: true })
                    );
                }
            });
            // opt-in opportunistic raiding (ROADMAP 0032 O4) - off unless
            // Memory.settings.raiding.autoRaid is explicitly true
            if (config.get("raiding.autoRaid", false) && !Memory.raidTarget) {
                _.forEach(Game.myRooms, (r) => {
                    if (Memory.raidTarget) return; // another room's scan already claimed it this tick
                    guard("raiding:" + r.name, () => {
                        const target = roomLogic.raiding.findWeakTarget();
                        if (target) global.raidRoom(target, r.name);
                    });
                });
            }
            // run spawn logic for each room in our empire
            _.forEach(Game.myRooms, (r) =>
                guard("spawn:" + r.name, () => roomLogic.spawning(r))
            );
            // Hydrate and refresh prices before any market consumer evaluates them.
            guard("market", () => utils.market.scan()); // Market owns its 500-bucket gate.
            // ROADMAP 0212: dry-run evaluation of highway opportunities
            guard("highwayOps", () => require("./rooms/highwayOps").run());
            // ROADMAP 0210: before terminalOps, so a purchase to cancel (target level reached, flag off,
            // verdict lost) is stopped before terminalOps can accept another deal on it
            guard("powerPurchase", () => require("./utils/powerPurchase").tick());
            guard("terminalOps", () => utils.terminalOps.tick());
            if (!shedding()) guard("marketFlip", () => utils.marketFlip.tick());
            // Existing reservations need recovery even after flag off or a global reset.
            _.forEach(Game.myRooms, (room) => {
                if (Memory.rooms && Memory.rooms[room.name] && Memory.rooms[room.name].labBoostReservations)
                    guard("boostLogistics:" + room.name, () => require("./utils/boostLogistics").tickRoom(room));
            });
            // ROADMAP 0149: plan / confirm automatic builder boosts (application runs in roles/builder)
            _.forEach(Game.myRooms, (room) => guard("boostExecutor:" + room.name, () => require("./utils/boostExecutor").tick(room)));
            guard("craftPlanner", () => utils.craftPlanner.tick());
            guard("energyBalancing", () => utils.energyBalancing.run());
            if (!shedding()) guard("swingTrade", () => utils.swingTrade.tick());
            // automatic safe mode when a spawn is in real danger (ROADMAP
            // 0032 D6) - conservative gate, see rooms/defense.js
            _.forEach(Game.myRooms, (r) =>
                guard("defense:" + r.name, () => roomLogic.checkSafeMode(r))
            );
            // run each creep role see /roles/index.js
            guard("craftLedger", () => require("./utils/craftLedger").tick());
            const throttle = roleThrottle();
            let throttled = 0;
            // one clock read per creep instead of a guard()'s two: each item is timed from the
            // previous read, and the sums reach the same meter keys (modules.creep,
            // roles.<role>, creepRooms.<room>) once, after the loop
            const creepMeter = cpuMeter.batch();
            const creepAllowed = cpuTier.allows("creep");
            const trafficAllowed = cpuTier.allows("traffic");
            const sankeyOn = cpuSankey.active();
            let lap = Game.cpu.getUsed();
            for (var name in Game.creeps) {
                var creep = Game.creeps[name];
                let role = creep.memory.role;
                // 0014: the harvester role was folded into hauler
                if (role === "harvester") role = creep.memory.role = "hauler";
                // 0213 A: the operation a creep serves ("loot W16N40") is resolved BEFORE its role runs
                // (a role may clear its own target) and before the throttle: population counts everyone
                const operation = sankeyOn && creepLogic[role] ? cpuSankey.enter(role, creep.memory) : null;
                // below the full band the optional roles take turns: each runs one tick in
                // `every` (staggered, so the cost is spread instead of bunched on one tick).
                // ROADMAP 0195: never on a room edge - a creep that just crossed stands on the
                // exit tile, and a skipped tick there sends it straight back (live: a looter
                // bounced W9N49 <-> W9N50 on the same parity forever)
                const p = creep.pos;
                if (throttle && throttle.roles.indexOf(role) !== -1 &&
                    p.x !== 0 && p.y !== 0 && p.x !== 49 && p.y !== 49 &&
                    (throttled++ + Game.time) % throttle.every !== 0) {
                    cpuTier.skip("role:" + role);
                    continue;
                }
                // one timed block per creep (2026-10-22: a second one just for traffic.record
                // doubled the per-creep metering overhead); a traffic error never stops the role.
                // The try/catch logs exactly like guard() does.
                if (creepLogic[role]) {
                    const workRoom = creep.memory.home || creep.room.name;
                    if (!creepAllowed) { cpuTier.skip("creep"); continue; }
                    if (sankeyOn) cpuSankey.creepStart(role, operation);
                    try {
                        try { utils.traffic.record(creep); } catch (e) { console.log("[traffic:" + name + "] " + (e && e.stack ? e.stack : e)); }
                        creepLogic[role].run(creep);
                    } catch (e) {
                        console.log("[creep:" + name + "] " + (e && e.stack ? e.stack : e));
                    }
                    const now = Game.cpu.getUsed();
                    const used = now - lap;
                    lap = now;
                    creepMeter.hit("modules", "creep", used);
                    creepMeter.hit("roles", role, used);
                    creepMeter.hit("creepRooms", workRoom, used);
                    if (operation !== null) creepMeter.hit("operations", operation, used);
                    if (sankeyOn) cpuSankey.creepDone(role, operation, used, workRoom);
                    if (activity.enabled() && creep.memory.activityId) activity.recordCpu(creep.memory.activityId, used);
                } else {
                    if (!trafficAllowed) { cpuTier.skip("traffic"); continue; }
                    try {
                        utils.traffic.record(creep);
                    } catch (e) {
                        console.log("[traffic:" + name + "] " + (e && e.stack ? e.stack : e));
                    }
                    const now = Game.cpu.getUsed();
                    creepMeter.hit("modules", "traffic", now - lap);
                    lap = now;
                }
            }
            creepMeter.flush();
            guard("traffic:trace", () => utils.traffic.flushScoutTrace());
            // age the traffic counters down (heap-only, gated internally to
            // once every DECAY_INTERVAL ticks)
            guard("traffic:decay", () => utils.traffic.decay());
            // ROADMAP 0150 T8: the managed lab operator (create/upgrade behind the 48h lab evidence gate)
            guard("powerCreeps", () => require("./powerCreeps/operator").manage());
            // free up memory if creep no longer exists
            for (var name in Memory.creeps) {
                if (!Game.creeps[name]) {
                    delete Memory.creeps[name];
                }
            }
            // ramparts: one decision per room (which gates let an ally through), not one per
            // rampart - see structures/rampart.js
            _.forEach(Game.myRooms, (r) =>
                guard("rampart:" + r.name, () => structureLogic.rampart.runRoom(r), "structures", "rampart")
            );
            // run each structure role see /structures/index.js
            // (the heap index in utils/structureIndex keeps the walk off the structures that have
            // no logic; same timing scheme as the creep loop: modules.structure + structures.<type>)
            const structureMeter = cpuMeter.batch();
            const structureAllowed = cpuTier.allows("structure");
            lap = Game.cpu.getUsed();
            const dispatched = structureIndex.resolve();
            intentMeter.setActiveGroup("managers");
            for (let i = 0; i < dispatched.length; i++) {
                const structure = dispatched[i];
                const structureType = structure.structureType;
                if (structureType === STRUCTURE_RAMPART) continue;

                if (structureLogic[structureType]) {
                    if (!structureAllowed) { cpuTier.skip("structure"); continue; }
                    try {
                        structureLogic[structureType].run(structure);
                    } catch (e) {
                        console.log("[structure:" + structure.id + "] " + (e && e.stack ? e.stack : e));
                    }
                    const now = Game.cpu.getUsed();
                    const used = now - lap;
                    lap = now;
                    structureMeter.hit("modules", "structure", used);
                    structureMeter.hit("structures", structureType, used);
                }
            }
            intentMeter.setActiveGroup(null);
            structureMeter.flush();
            // free up memory if structure no longer exists
            for (var sid in Memory.structures) {
                if (!Game.structures[sid]) {
                    delete Memory.structures[sid];
                }
            }
            guard("energyLedger", () => energyLedger.finalize());
            // ROADMAP 0154-B: one compact sample per owned room for energyReport()
            guard("energyReport", () => require("./utils/energyReport").observe());
            // ROADMAP 0213 B: Energy Sankey
            if (energyFlow.enabled()) guard("stats.energyFlow", () => energyFlow.tick());
            // ROADMAP 0213 C: Activity ROI
            if (activity.enabled()) guard("stats.activityRoi", () => activity.tick());
            // ROADMAP 0212: Highway intel maintenance
            guard("stats.highwayIntel", () => require("./utils/highwayIntel").tick());
            // ROADMAP 0155: one classification per lab and tick for labReport()
            guard("labReport", () => require("./utils/labReport").observe());
            // ROADMAP 0163: terminal cooldown share for terminalReport() (freight comes from terminalOps)
            guard("terminalReport", () => require("./utils/terminalReport").observe());
            // ROADMAP 0045, old_1 parity: a full CPU bucket is wasted if it
            // just sits there - convert it into a Pixel every tick it stays
            // full. Off switch: Memory.settings.pixel.enabled = false.
            guard("pixel", () => {
                if (
                    config.get("pixel.enabled", true) &&
                    pixelHeadroom() &&
                    Game.cpu.bucket >= config.get("pixel.bucketThreshold", 10000) &&
                    typeof Game.cpu.generatePixel === "function"
                ) {
                    Game.cpu.generatePixel();
                }
            });
            guard("intentMeter", () => {
                const counts = intentMeter.drain();
                Object.keys(counts).forEach((k) => cpuMeter.add("intents", k, counts[k] * intentMeter.INTENT_CPU, counts[k]));
            });
            guard("stats", () => utils.stats());
            guard("autoLootStats", () => require("./rooms/autoLoot").publishStats());
            guard("statsFlush", () => require("./utils/statsStore").flush());
            cpuMeter.endTick();
            if (cpuReport.due()) guard("cpuReport", maybeCpuReport);
        });
    });
};
