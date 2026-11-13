"use strict";
// ROADMAP 0162 (ARK-198): priority tiers by CPU bucket band.
//
// band()        "critical" | "low" | "normal" | "full", from Game.cpu.bucket against
//               cpu.bands, with cpu.bands.hysteresis so a bucket hovering on a threshold
//               does not flip the band every tick (state in the heap; a global reset
//               starts from the raw value).
// runs(tier)    whether a tier runs in this tick's band: critical T0, low T0-1,
//               normal T0-2, full T0-3.
// allows(label) the tier of a guard() label prefix (cpu.tiers) checked with runs();
//               an unknown label runs (never switch something off by omission).
// scaled(key, fallback)  a config value boosted in the full band: an interval divided,
//               a budget multiplied, per cpu.boost[key] = { factor, kind }.
// skip(label)   counts what was skipped this tick (published as cpu.skipped).
const config = require("./config");

const BANDS = ["critical", "low", "normal", "full"];
const MAX_TIER = { critical: 0, low: 1, normal: 2, full: 3 };

let current = null; // band of the last evaluated tick
let bandTick = -1;
let skipped = {};
let skippedTick = -1;

// Read key by key so a partial Memory.settings override keeps the other defaults.
function thresholds() {
    return {
        critical: Number(config.get("cpu.bands.critical", 1000)) || 1000,
        low: Number(config.get("cpu.bands.low", 3000)) || 3000,
        full: Number(config.get("cpu.bands.full", 9500)) || 9500,
        hysteresis: Math.max(0, Number(config.get("cpu.bands.hysteresis", 0)) || 0),
    };
}

function raw(bucket, t) {
    if (bucket < t.critical) return "critical";
    if (bucket < t.low) return "low";
    if (bucket >= t.full) return "full";
    return "normal";
}

// ROADMAP 0201: moving up a band also needs the last measured window to sit
// cpu.bands.exitHeadroom under the limit. Without it the bucket crossed an edge + h, the
// next tier came back, and it drained straight back under edge - h (live: a 725..1250
// sawtooth on 2026-10-24, then 2750..3250 once critical was gated). No published window =
// stay put. Moving down is never held.
function headroomAllowsExit(from) {
    // ROADMAP 0227: with the governor the load comes back gradually above the low edge,
    // so leaving the low band no longer needs the measured headroom
    if (from === "low" && governorEnabled()) return true;
    const hConfig = config.get("cpu.bands.exitHeadroom", null);
    if (hConfig === null || hConfig === undefined) return true;
    let h;
    if (typeof hConfig === "object" && hConfig !== null) {
        h = from && hConfig[from] !== undefined ? hConfig[from] : hConfig.default;
    } else {
        h = Number(hConfig);
    }
    if (h === null || h === undefined || !(Number(h) >= 0)) return true;
    const snap = require("./cpuMeter").snapshot();
    return !!snap && Number.isFinite(snap.used) && snap.used <= Game.cpu.limit - Number(h);
}

// Edges sit at critical / low / full; moving up needs bucket >= edge + h, moving down
// needs bucket < edge - h. Inside the dead zone the previous band holds.
function band() {
    if (bandTick === Game.time && current) return current;
    const bucket = Game.cpu.bucket;
    const t = thresholds();
    const target = raw(bucket, t);
    const from = current;
    if (!current || t.hysteresis === 0 || target === current) {
        current = target;
    } else {
        const up = BANDS.indexOf(target) > BANDS.indexOf(current);
        const shifted = raw(up ? bucket - t.hysteresis : bucket + t.hysteresis, t);
        // move only as far as the band the bucket clears with the margin
        if (up ? BANDS.indexOf(shifted) > BANDS.indexOf(current) : BANDS.indexOf(shifted) < BANDS.indexOf(current)) current = shifted;
    }
    if (from && BANDS.indexOf(current) > BANDS.indexOf(from) && !headroomAllowsExit(from)) current = from;
    bandTick = Game.time;
    return current;
}

// ROADMAP 0227: continuous governor. pressure() is how hard cpu.shed applies this tick:
// 1 at or under cpu.governor.floorBucket (and always in the critical band), 0 at or above
// cpu.governor.relaxBucket, linear in between. The demand then settles at the limit on
// some bucket between the two instead of flipping between a shed and an unshed band.
let governorForced = null; // test hook: the older smoke cases pin the per-band behaviour
function governorEnabled() {
    if (governorForced !== null) return governorForced;
    return config.get("cpu.governor.enabled", true) !== false;
}
function forceGovernor(value) {
    governorForced = value === null || value === undefined ? null : !!value;
    pressureTick = -1;
}

let pressureTick = -1;
let pressureValue = 0;
function pressure() {
    if (pressureTick === Game.time) return pressureValue;
    pressureTick = Game.time;
    const b = band();
    if (!governorEnabled()) return (pressureValue = b === "critical" || b === "low" ? 1 : 0);
    if (b === "critical") return (pressureValue = 1);
    const floor = Number(config.get("cpu.governor.floorBucket", 3000)) || 0;
    const relax = Number(config.get("cpu.governor.relaxBucket", 8000)) || 0;
    const bucket = Game.cpu.bucket;
    if (!(relax > floor)) return (pressureValue = bucket < floor ? 1 : 0);
    return (pressureValue = Math.max(0, Math.min(1, (relax - bucket) / (relax - floor))));
}

function level() {
    return BANDS.indexOf(band());
}

function runs(tier) {
    return tier <= MAX_TIER[band()];
}

function tierOf(label) {
    const t = config.get("cpu.tiers." + label, 0);
    return Number.isInteger(t) ? t : 0;
}

// cpu.boost / cpu.shed keys are config paths (with dots), so the map is merged, not walked.
function rule(map, key) {
    const own = Memory.settings && Memory.settings.cpu && Memory.settings.cpu[map];
    if (own && Object.prototype.hasOwnProperty.call(own, key)) return own[key];
    const defs = config.defaults.cpu && config.defaults.cpu[map];
    return defs && defs[key];
}

// The answer cannot change inside a tick (band() holds per tick), and guard() asks once per
// call - ~200 times a tick for a few dozen labels. A replaced Memory.settings object also
// drops the cache (tests and console overrides swap it within one tick).
let allowsTick = -1;
let allowsSettings;
let allowsCache = Object.create(null);

function allows(label) {
    const settings = typeof Memory !== "undefined" ? Memory.settings : undefined;
    if (allowsTick !== Game.time || allowsSettings !== settings) {
        allowsTick = Game.time; allowsSettings = settings; allowsCache = Object.create(null);
    }
    const hit = allowsCache[label];
    if (hit !== undefined) return hit;
    return (allowsCache[label] = runs(tierOf(label)));
}

// full band: cpu.boost speeds an interval up (divides it) or grows a budget.
// critical/low bands: cpu.shed slows an interval down (multiplies it) or shrinks a budget,
// so the bucket can refill without switching the work off.
function scaled(key, fallback) {
    const value = config.get(key, fallback);
    const b = band();
    const p = b === "full" ? 0 : pressure();
    if (b !== "full" && p === 0) return value;
    const r = rule(b === "full" ? "boost" : "shed", key);
    let factor = r && Number(r.factor);
    if (!(factor > 0) || !(Number(value) > 0)) return value;
    // ROADMAP 0227: the shed factor grows with the pressure (1 at none, the rule's at full)
    if (b !== "full") factor = 1 + (factor - 1) * p;
    const grow = (b === "full") === (r.kind === "budget");
    if (r.kind === "budget") return grow ? value * factor : value / factor;
    return grow ? Math.max(1, Math.round(value * factor)) : Math.max(1, Math.round(value / factor));
}

function skip(label) {
    if (skippedTick !== Game.time) { skippedTick = Game.time; skipped = {}; }
    skipped[label] = (skipped[label] || 0) + 1;
}

// This tick's skipped labels (empty object when nothing was skipped).
function skippedNow() {
    return skippedTick === Game.time ? skipped : {};
}

// Tests start each case from a clean heap.
function reset() {
    current = null; bandTick = -1; skipped = {}; skippedTick = -1;
    allowsTick = -1; allowsCache = Object.create(null);
    pressureTick = -1; pressureValue = 0;
}

module.exports = { band, level, runs, tierOf, allows, scaled, skip, skippedNow, reset, pressure, forceGovernor, BANDS };
