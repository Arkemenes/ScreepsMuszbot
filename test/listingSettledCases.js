"use strict";
// ROADMAP 0196: a finished sale whose listing is confirmed gone is never halted as an
// unconfirmed create, so terminalHistory.prune can drop it from Memory.
module.exports = function (project, assert) {
    const path = require("path");
    const lifecycle = require(path.join(project, "src/utils/listingLifecycle"));
    const tick = 900000, now = 1800000000000;
    const sale = (state, halted) => ({
        id: "settled-" + state, kind: "sell", state, createdListing: true, listedTick: tick - 500,
        owner: { kind: "swing", id: "R:LH" }, listingPolicyManaged: true,
        listingLifecycle: Object.assign({ owner: "swing:R:LH", generation: 1, observedAt: now, createdAt: now,
            orderId: "gone", cancelConfirmed: true, cancelReason: "requested" }, halted ? { halted } : {}),
    });
    const fresh = [sale("cancelled"), sale("completed")];
    const healed = [sale("cancelled", "unconfirmed-create"), sale("completed", "unconfirmed-create")];
    fresh.concat(healed).forEach((op) => lifecycle.observe(op, undefined, tick, now, 10));
    assert(fresh.concat(healed).every((op) => !op.listingLifecycle.halted),
        "0196: a finished sale whose listing is confirmed gone is never halted as an unconfirmed create, and an old false halt heals");

    const active = sale("listed");
    lifecycle.observe(active, undefined, tick, now, 10);
    const manual = sale("cancelled", "manual-edit");
    lifecycle.observe(manual, undefined, tick, now, 10);
    assert(active.listingLifecycle.halted === "unconfirmed-create" && manual.listingLifecycle.halted === "manual-edit",
        "0196: an active sale still halts on an unconfirmed create, and other halts are kept");
};
