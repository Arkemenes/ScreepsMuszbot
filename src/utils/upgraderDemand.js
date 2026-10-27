"use strict";
// ROADMAP 0209 T3 (ARK-204): on-demand upgrader, observation tranche only. Runs after every
// rooms/needs deduction (autoscale, override, RCL8 clamp, conversions, helpers) and records why
// a cap would not be allowed yet. It never writes to `wanted`, never invalidates a cache and
// never converts/recycles: spawnTarget === legacyTarget by construction.
//
// Reasons (all that apply, in this order): flag-off (mode off), rcl8, manual-override, threat,
// the resourceTiers.supplyShortfall reason, energyReport-coverage, attribution-incomplete,
// controller-<reason>; then always marginal-capacity-unproven and execution-unproven - the
// report's WORK is nominal and a per-role mean is no proof of a dispensable marginal slot.
// Last decision per room lives in the heap only (status()).
const config = require("./config");
const energyReport = require("./energyReport");
const resourceTiers = require("./resourceTiers");

const last = {}; // roomName -> last decision

function reasonsFor(room, mem) {
    const reasons = [];
    const ctrl = room.controller;
    if (ctrl && ctrl.level >= 8) reasons.push("rcl8");
    if (mem.wantedOverride && typeof mem.wantedOverride.upgrader === "number") reasons.push("manual-override");
    if (mem.defenseActive || mem.enemies > 0) reasons.push("threat");
    const shortfall = resourceTiers.supplyShortfall(room);
    if (shortfall) reasons.push(shortfall);
    const r = energyReport.report(room.name);
    if (!r || !(r.coverage >= Number(config.get("energyReport.minCoverage", 0.9)))) reasons.push("energyReport-coverage");
    if (!r || !r.upgrade || !r.upgrade.complete) reasons.push("attribution-incomplete");
    if (!r || !r.controller || !r.controller.available) reasons.push("controller-" + (r && r.controller && r.controller.reason || "missing"));
    reasons.push("marginal-capacity-unproven", "execution-unproven");
    return reasons;
}

function observe(room, wanted, mem) {
    const target = wanted.upgrader || 0;
    const decision = { tick: Game.time, mode: "observe", legacyTarget: target, spawnTarget: target, reasons: [] };
    if (config.get("population.onDemand.upgrader.enabled", true, room.name) === false) {
        decision.mode = "off";
        decision.reasons = ["flag-off"];
    } else {
        try { decision.reasons = reasonsFor(room, mem || {}); } catch (_) {
            decision.mode = "fault";
            decision.reasons = ["fault"];
        }
    }
    last[room.name] = decision;
}

function status(roomName) { return last[roomName] || null; }

module.exports = { observe, status };
