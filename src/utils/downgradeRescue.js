// Controller about to downgrade (resourceTiers.controllerCritical): a worker holding
// energy upgrades before anything else - delivering, building, repairing or renewing.
// One upgrade intent gives the timer 100 ticks back.
const resourceTiers = require("./resourceTiers");
const energyLedger = require("./energyLedger");

// True when the creep's tick went to the controller.
function rescueController(creep) {
    if (!(creep.store[RESOURCE_ENERGY] > 0) || !resourceTiers.controllerCritical(creep.room)) return false;
    const controller = creep.room.controller;
    if (energyLedger.invoke(creep, "upgradeController", controller) === ERR_NOT_IN_RANGE) {
        creep.moveTo(controller, { range: 3, reusePath: 10 });
    }
    return true;
}

module.exports = { rescueController };
