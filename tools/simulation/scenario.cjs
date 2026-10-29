"use strict";
const ROOM = /^[WE](0|[1-9]\d?)[NS](0|[1-9]\d?)$/;
function parseRooms(input) {
    const rooms = Array.isArray(input) ? input : String(input || "").split(",");
    if (!rooms.length || rooms.length > 4 || rooms.some(r => !ROOM.test(r))) throw new Error("Provide 1..4 valid room names, separated by commas");
    if (new Set(rooms).size !== rooms.length) throw new Error("Duplicate room names");
    return rooms;
}
function validateScenario(scenario) {
    if (scenario.schemaVersion !== 1 || !Number.isSafeInteger(scenario.initialTick) || scenario.initialTick < 1) throw new Error("Invalid scenario version/tick");
    const rooms = parseRooms(scenario.rooms.map(r => r.room));
    if (scenario.rooms.some(r => !/^[0-3]{2500}$/.test(r.terrain))) throw new Error("Invalid terrain");
    if (!scenario.primaryUser || !scenario.users.some(u => u._id === scenario.primaryUser)) throw new Error("Scenario primary user missing");
    if (!scenario.objects.length || scenario.objects.some(o => !o._id || !rooms.includes(o.room))) throw new Error("Missing objects or object outside scenario");
    if (new Set(scenario.objects.map(o => o._id)).size !== scenario.objects.length) throw new Error("Duplicate object IDs");
    if (!scenario.objects.some(o => o.user === scenario.primaryUser)) throw new Error("Selected user has no observable owned objects in requested rooms");
    return scenario;
}
function validateCommands(commands, ticks) {
    if (!Array.isArray(commands) || commands.length > 50) throw new Error("At most 50 console commands");
    for (const command of commands) {
        if (!Number.isInteger(command.tick) || command.tick < 0 || command.tick >= ticks) throw new Error("Console tick must be a zero-based offset inside the run");
        if (typeof command.expression !== "string" || !command.expression.trim() || Buffer.byteLength(command.expression) > 1024) throw new Error("Console expression must be 1..1024 bytes");
    }
    return commands;
}
function redact(value, redactions = [], prefix = "") {
    if (Array.isArray(value)) return value.map((v,i) => redact(v, redactions, prefix + "." + i));
    if (!value || typeof value !== "object") return value;
    const result = {};
    for (const key of Object.keys(value)) {
        if (/token|password|secret|credential|authorization|apiKey|privateKey/i.test(key)) { redactions.push(prefix + "." + key); continue; }
        Object.defineProperty(result, key, { value: redact(value[key], redactions, prefix + "." + key), enumerable: true, writable: true, configurable: true });
    }
    return result;
}
module.exports = { parseRooms, validateScenario, validateCommands, redact };
