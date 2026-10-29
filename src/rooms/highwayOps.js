"use strict";
// ROADMAP 0212 (specs/features/0212-power-bank-raids, Tasks 4.2 / 4.3): Highway Operations Manager (Dry-run)
// Gated by cpuTier, cadence, and master flags.
// Evaluates top candidates from highwayIntel, calculates economic feasibility,
// and publishes Memory.stats.highway summary.
// No creep spawning, no active roles, and no persistence beyond Memory.stats.

const config = require("../utils/config");
const cpuTier = require("../utils/cpuTier");
const cpuMeter = require("../utils/cpuMeter");
const highwayIntel = require("../utils/highwayIntel");
const highwayPlanner = require("../utils/highwayPlanner");

let loggedOpsWarning = false;

function isEnabled() {
    const pbEnabled = Boolean(config.get("highway.powerBanks.enabled", false));
    const depEnabled = Boolean(config.get("highway.deposits.enabled", false));
    const masterEnabled = Boolean(config.get("highway.enabled", true));
    const dryRunEnabled = Boolean(config.get("highway.dryRun.enabled", true));
    return masterEnabled && dryRunEnabled && (pbEnabled || depEnabled);
}

function resetWarning() {
    loggedOpsWarning = false;
}

function run(opts) {
    return cpuMeter.span("stats.highwayPlan", () => {
        // 1. Flag off check -> publishes nothing and removes previous stats
        if (!isEnabled()) {
            if (typeof Memory !== "undefined" && Memory.stats && Memory.stats.highway) {
                delete Memory.stats.highway;
            }
            return null;
        }

        // 2. CPU tier and bucket gate (Constitution §1, §9)
        if (!cpuTier.allows("highwayOps") || !cpuTier.allows("stats.highwayPlan")) {
            cpuTier.skip("highwayOps");
            return null;
        }

        const bucket = (opts && opts.bucket !== undefined) ? opts.bucket : (typeof Game !== "undefined" && Game.cpu ? Game.cpu.bucket : 10000);
        if (bucket < 1000) {
            return null;
        }

        // 3. Cadence check
        const cadence = config.get("highway.dryRun.cadence", 20);
        const force = Boolean(opts && opts.force);
        const now = (opts && opts.time !== undefined) ? opts.time : (typeof Game !== "undefined" && typeof Game.time === "number" ? Game.time : 0);
        if (!force && cadence > 1 && (now % cadence !== 0)) {
            return (typeof Memory !== "undefined" && Memory.stats) ? Memory.stats.highway : null;
        }

        // 4. Phase handling
        const phaseCfg = config.get("highway.phase", "dryRun");
        let activePhase = "dryRun";
        if (phaseCfg === "ops" || phaseCfg === 3) {
            if (!loggedOpsWarning) {
                loggedOpsWarning = true;
                console.log("[highwayOps] phase 'ops' is not implemented; refusing live operations and staying in dryRun");
            }
            activePhase = "dryRun";
        } else if (phaseCfg === 1 || phaseCfg === "intel") {
            if (typeof Memory !== "undefined" && Memory.stats && Memory.stats.highway) {
                delete Memory.stats.highway;
            }
            return null;
        }

        const pbEnabled = Boolean(config.get("highway.powerBanks.enabled", false));
        const depEnabled = Boolean(config.get("highway.deposits.enabled", false));

        // 5. Gather and evaluate candidates from highwayIntel
        const sources = highwayIntel.list();
        const evaluated = [];
        let countGo = 0;
        let countNoGo = 0;
        let countUnknown = 0;

        for (let i = 0; i < sources.length; i++) {
            const src = sources[i];
            if (!src) continue;
            if (src.kind === "powerBank" && !pbEnabled) continue;
            if (src.kind === "deposit" && !depEnabled) continue;

            const planResult = highwayPlanner.planCandidate(src, opts && opts.context);
            if (!planResult) continue;

            if (planResult.decision === "go") countGo++;
            else if (planResult.decision === "no-go") countNoGo++;
            else if (planResult.decision === "unknown") countUnknown++;

            evaluated.push(planResult);
        }

        // 6. Stable ordering: score descending, tie-break by id ascending
        evaluated.sort((a, b) => {
            const diff = (b.score || 0) - (a.score || 0);
            if (Math.abs(diff) > 0.001) return diff;
            return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        });

        // 7. Cap at top-K
        const topK = config.get("highway.dryRun.topK", 5);
        const topCandidates = evaluated.slice(0, topK).map((c) => ({
            id: c.id,
            kind: c.kind,
            resource: c.resource,
            room: c.room,
            amount: c.amount,
            decision: c.decision,
            reasons: c.reasons,
            costCredits: c.costCredits,
            valueCredits: c.valueCredits,
            creditsPerUnit: c.creditsPerUnit,
            marketPrice: c.marketPrice,
            paybackDays: c.paybackDays,
            roi: c.roi,
            killTicks: c.killTicks,
            pairs: c.pairs,
            haulers: c.haulers,
            rival: c.rival,
            score: c.score,
        }));

        const result = {
            at: now,
            phase: activePhase,
            flags: {
                powerBanks: pbEnabled,
                deposits: depEnabled,
            },
            candidates: topCandidates,
            counters: {
                evaluated: evaluated.length,
                go: countGo,
                "no-go": countNoGo,
                noGo: countNoGo,
                unknown: countUnknown,
            },
        };

        if (typeof Memory !== "undefined") {
            if (!Memory.stats) Memory.stats = {};
            Memory.stats.highway = result;
        }

        return result;
    });
}

module.exports = {
    run,
    isEnabled,
    resetWarning,
    cpuMeter,
};
