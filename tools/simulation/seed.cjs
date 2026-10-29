"use strict";
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const common = require("@screeps/common");
const { terrain } = require("./run.cjs");
const { validateScenario } = require("./scenario.cjs");

async function seed() {
    common.configManager.load();
    await common.storage._connect();
    const { db, env } = common.storage;
    // The bundled default is used only to initialize collection/env structure.
    for (const name of common.configManager.config.common.dbCollections) await db[name].clear();

    const scenarioFile = process.env.LAB_SCENARIO;
    if (scenarioFile && fs.existsSync(scenarioFile)) {
        const scenario = validateScenario(JSON.parse(fs.readFileSync(scenarioFile, "utf8")));
        const primaryUserId = scenario.primaryUser;
        const initialTick = scenario.initialTick || 1000;

        for (const room of scenario.rooms) {
            await db.rooms.insert({ _id: room.room, status: "normal", active: true, invaderGoal: 1000000 });
            await db["rooms.terrain"].insert(room);
        }

        const userIds = new Set();
        for (const user of scenario.users) {
            userIds.add(user._id);
            if (user._id === primaryUserId) {
                await db.users.insert({
                    _id: user._id,
                    username: user.username,
                    cpu: user.cpu || 100,
                    cpuAvailable: 10000,
                    active: 10000,
                    gcl: user.gcl || 0,
                    power: user.power || 0,
                    money: user.money || 0
                });
            } else {
                await db.users.insert({
                    _id: user._id,
                    username: user.username || "User_" + user._id,
                    cpu: 0,
                    cpuAvailable: 0,
                    active: 0,
                    gcl: 0,
                    power: 0,
                    money: 0
                });
            }
        }
        if (!userIds.has(primaryUserId)) {
            await db.users.insert({
                _id: primaryUserId,
                username: "PrimaryUser",
                cpu: 100,
                cpuAvailable: 10000,
                active: 10000,
                gcl: 0,
                power: 0,
                money: 0
            });
        }

        let botFile = process.env.LAB_BOT_FILE;
        if (!botFile || !fs.existsSync(botFile)) {
            botFile = scenario.source === "synthetic" ? path.join(__dirname, "fixture.js") : path.join(__dirname, "console-bot.js");
        }
        const botCode = fs.readFileSync(botFile, "utf8");
        await db["users.code"].insert({
            user: primaryUserId,
            branch: "default",
            activeWorld: true,
            activeSim: false,
            modules: { main: botCode },
            timestamp: 1
        });

        for (const obj of scenario.objects) {
            const { meta, $loki, ...physical } = obj;
            await db["rooms.objects"].insert(physical);
            if (physical.type === "powerCreep") {
                await db["users.power_creeps"].insert(physical);
            }
        }

        await env.set(env.keys.GAMETIME, String(initialTick));
        await env.set(env.keys.MAIN_LOOP_PAUSED, "0");
        await env.set(env.keys.MEMORY + primaryUserId, JSON.stringify(scenario.memory || {}));
        await env.set(env.keys.TERRAIN_DATA, zlib.deflateSync(JSON.stringify(scenario.rooms)).toString("base64"));
        await env.set(env.keys.ACCESSIBLE_ROOMS, JSON.stringify(scenario.rooms.map(r => r.room)));
        await env.set(env.keys.ROOM_STATUS_DATA, JSON.stringify({ novice: {}, respawn: {}, closed: {} }));
        await env.set(env.keys.ACTIVE_ROOMS, []);
        await env.sadd(env.keys.ACTIVE_ROOMS, scenario.rooms.map(r => r.room));
    } else {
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
    }

    if (process.env.LAB_COMMANDS) {
        try {
            const commands = JSON.parse(process.env.LAB_COMMANDS);
            const user = process.env.LAB_USER || "lab";
            const initTick = Number(process.env.LAB_INITIAL_TICK || "1000");
            for (const cmd of commands) {
                if (cmd.tick === 0 || cmd.tick === initTick) {
                    await db["users.console"].insert({
                        user,
                        expression: cmd.expression
                    });
                }
            }
        } catch (err) {
            console.error("Error inserting initial console commands:", err);
        }
    }

    if (process.send) process.send({ seeded: true });
}
seed().catch(err => { console.error(err.stack); process.exit(1); });
