"use strict";
// A small, identified infrastructure fixture, not the Muszbot bundle.
global.labTravel = function (name, room, x) {
    if (!Game.creeps[name] || !/^[WE]\d+[NS]\d+$/.test(room) || !Number.isInteger(x)) {
        throw new Error("Invalid labTravel arguments");
    }
    Memory.commandCount = (Memory.commandCount || 0) + 1;
    Memory.order = { name: name, room: room, x: x };
    return "scheduled";
};
module.exports.loop = function () {
    if (Game.time === Memory.request.tick && !Memory.receipt) {
        if (Memory.request.name !== "labTravel") throw new Error("Unknown fixture command");
        Memory.receipt = { tick: Game.time, result: global.labTravel.apply(null, Memory.request.args) };
    }
    var order = Memory.order;
    if (!order) return;
    var creep = Game.creeps[order.name];
    if (!creep) throw new Error("Fixture creep missing");
    if (creep.room.name !== order.room || creep.pos.x < order.x) {
        Memory.lastMove = creep.move(RIGHT);
    }
};
