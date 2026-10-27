// One purchase evaluation for execution, swing quotes and diagnostics.
const config = require("./config");
function evaluate(op, price, quantity, freight, energyPrice) {
    const netAmount = op.resourceType === RESOURCE_ENERGY ? quantity - freight : quantity;
    const fee = quantity > 0 ? freight * energyPrice / quantity : Infinity;
    const sunk = Math.max(0, op.cancelledListingFees || 0);
    const effective = netAmount > 0 ? (price * quantity + sunk +
        (op.resourceType === RESOURCE_ENERGY ? 0 : freight * energyPrice)) / netAmount : Infinity;
    const freightShare = op.resourceType === RESOURCE_ENERGY ? freight / Math.max(1, quantity) : fee / Math.max(Number.EPSILON, price + fee);
    const cap = op.maxBuyFreightShare === undefined ? config.get("terminalOps.maxBuyFreightShare", null) : op.maxBuyFreightShare;
    const reason = !(quantity > 0) || !(netAmount > 0) ? "nonpositive-net-amount" : effective > op.limit ? "effective-price-limit" :
        typeof cap === "number" && freightShare > cap ? "freight-share-limit" : null;
    return { ok: !reason, reason, quantity, netAmount, cost: freight, fee, effective, freightShare, maxBuyFreightShare: cap, sunkFees: sunk, limit: op.limit };
}
// ROADMAP 0210: caps a caller carries on the operation itself (op.maxCredits: credits, plus freight energy
// at op.capEnergyPrice, the whole operation may spend; op.creditFloor: balance that must stay in the bank). The unit-price limit cannot enforce
// either, so every deal is checked against them with what the operation already spent (op.buyCredits).
// `balance` is what the bank will really hold before this deal (credits net of the debits already accepted
// this tick, see marketAccounting.pending). op.capEnergyPrice prices the freight energy (op.transactionCost
// already paid + `freight` of this deal) into the lot cap, so the real freight cannot push the lot past it.
// Returns "lot-cap" | "credit-reserve" | null.
function capReason(op, credits, balance, freight) {
    if (Number.isFinite(op.maxCredits)) {
        const energy = Number.isFinite(op.capEnergyPrice) && op.capEnergyPrice > 0 ?
            ((op.transactionCost || 0) + Math.max(0, freight || 0)) * op.capEnergyPrice : 0;
        if ((op.buyCredits || 0) + credits + energy > op.maxCredits) return "lot-cap";
    }
    if (Number.isFinite(op.creditFloor) && balance - credits < op.creditFloor) return "credit-reserve";
    return null;
}
module.exports = { evaluate, capReason };
