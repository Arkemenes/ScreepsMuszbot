"use strict";
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const common = require("@screeps/common");
const { terrain } = require("./run.cjs");
async function seed() {
    common.configManager.load();
    await common.storage._connect();
    const { db, env } = common.storage;
    // The bundled default is used only to initialize collection/env structure.
    for (const name of common.configManager.config.common.dbCollections) await db[name].clear();
    const rooms = terrain();
    for (const room of rooms) {
        await db.rooms.insert({ _id: room.room, status: "normal", active: true, invaderGoal: 1000000 });
        await db["rooms.terrain"].insert(room);
    }
    await db.users.insert({ _id: "lab", username: "Laboratory", cpu: 100, cpuAvailable: 10000, active: 10000, gcl: 0, power: 0, money: 0 });
    await db["users.code"].insert({ user: "lab", branch: "default", activeWorld: true, activeSim: false,
        modules: { main: fs.readFileSync(path.join(__dirname, "fixture.js"), "utf8") }, timestamp: 1 });
    await db["rooms.objects"].insert({ _id: "probe", type: "creep", name: "Probe", user: "lab", room: "E0S0", x: 47, y: 25,
        body: [{ type: "move", hits: 100 }, { type: "carry", hits: 100 }], store: {}, storeCapacity: 50,
        fatigue: 0, hits: 200, hitsMax: 200, ageTime: 2500, spawning: false, notifyWhenAttacked: false });
    await env.set(env.keys.GAMETIME, "1000");
    await env.set(env.keys.MAIN_LOOP_PAUSED, "0");
    await env.set(env.keys.MEMORY + "lab", JSON.stringify({ request: { name: "labTravel", args: ["Probe", "E1S0", 6], tick: 1000 } }));
    await env.set(env.keys.TERRAIN_DATA, zlib.deflateSync(JSON.stringify(rooms)).toString("base64"));
    await env.set(env.keys.ACCESSIBLE_ROOMS, JSON.stringify(rooms.map(r => r.room)));
    await env.set(env.keys.ROOM_STATUS_DATA, JSON.stringify({ novice: {}, respawn: {}, closed: {} }));
    await env.set(env.keys.ACTIVE_ROOMS, []);
    await env.sadd(env.keys.ACTIVE_ROOMS, rooms.map(r => r.room));
    if (process.send) process.send({ seeded: true });
}
seed().catch(err => { console.error(err.stack); process.exit(1); });
