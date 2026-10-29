"use strict";
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { parseRooms, validateScenario, redact } = require("./scenario.cjs");
function settings() {
    const file = path.join(__dirname, "../../.env");
    const config = { ...process.env };
    if (fs.existsSync(file)) for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
        if (m && config[m[1]] === undefined) config[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
    return config;
}
async function capture(names, output, options = {}) {
    names = parseRooms(names);
    const config = settings();
    if (!config.SCREEPS_TOKEN) throw new Error("SCREEPS_TOKEN missing in .env");
    const shard = options.shard || config.SCREEPS_SHARD || "shard3";
    const host = config.SCREEPS_HOST || "screeps.com";
    const get = async (endpoint, params = {}) => {
        const url = new URL(endpoint, "https://" + host);
        for (const [k,v] of Object.entries(params)) url.searchParams.set(k,v);
        const response = await fetch(url, { headers: { "X-Token": config.SCREEPS_TOKEN }, signal: AbortSignal.timeout(20000) });
        if (!response.ok) throw new Error("Capture " + endpoint + ": HTTP " + response.status + (response.status === 429 ? " — rate limited, no retry" : ""));
        const data = await response.json();
        if (data.error || data.ok === 0) throw new Error("Capture " + endpoint + " failed");
        return data;
    };
    let me = { _id: options.primaryUser || "58b96003d3b788111e697ec8", username: "Arkemenes", cpu: 100 };
    try {
        me = await get("/api/auth/me");
    } catch (_) {
        // Auth token may not have access to /api/auth/me; fallback to default primaryUser
    }
    const start = await get("/api/game/time", { shard });
    const rooms = [], objects = [], users = new Map();
    const cache = path.join(__dirname, "artifacts/terrain-cache");
    fs.mkdirSync(cache, { recursive: true });
    for (const room of names) {
        const response = await get("/api/game/room-objects", { room, shard });
        if (!Array.isArray(response.objects) || !response.objects.length) throw new Error("Room unavailable or not visible: " + room);
        let data;
        const filename = path.join(cache, shard.replace(/[^\w-]/g,"_") + "-" + room + ".json");
        if (fs.existsSync(filename)) data = JSON.parse(fs.readFileSync(filename,"utf8"));
        else { data = await get("/api/game/room-terrain", { room, shard, encoded: 1 }); fs.writeFileSync(filename, JSON.stringify(data)); }
        const terrain = data.terrain && data.terrain.find(r => r.room === room);
        if (!terrain || !/^[0-3]{2500}$/.test(terrain.terrain)) throw new Error("Terrain unavailable: " + room);
        rooms.push({ room, terrain: terrain.terrain });
        objects.push(...response.objects);
        for (const user of Object.values(response.users || {})) users.set(user._id, { _id:user._id, username:user.username });
    }
    // One Memory read per capture, never polling; only sanitized game state is persisted.
    let memory = {};
    if (!options.noMemory) {
        try {
            const mem = await get("/api/user/memory", { shard });
            let raw = mem.data;
            if (typeof raw === "string" && raw.startsWith("gz:")) raw = zlib.gunzipSync(Buffer.from(raw.slice(3),"base64")).toString();
            memory = typeof raw === "string" ? JSON.parse(raw) : (raw || {});
        } catch (err) {
            console.warn("Memory read skipped: " + err.message);
        }
    }
    const end = await get("/api/game/time", { shard });
    users.set(me._id, { _id:me._id, username:me.username, cpu:me.cpu || 100, gcl:me.gcl || 0, power:me.power || 0, money:me.money || me.credits || 0 });
    const redactions = [];
    const scenario = validateScenario({ schemaVersion:1, source:"official-api", shard, initialTick:end.time,
        primaryUser:me._id, users:[...users.values()], rooms, objects, memory:redact(memory || {},redactions,"Memory"),
        segments:{}, provenance:{ capturedAt:new Date().toISOString(), tickRange:[start.time,end.time], redactions,
            assumptions:["Cold start; heap unavailable", "No opponent scripts or external rooms", "Segments and market orderbook not captured", "Object API has no snapshot tick; capture tick range is approximate"] } });
    fs.mkdirSync(path.dirname(output), { recursive:true });
    fs.writeFileSync(output,JSON.stringify(scenario,null,2));
    console.log(JSON.stringify({ scenario:output, rooms:names, objects:objects.length, tickRange:scenario.provenance.tickRange, redactions:redactions.length }));
    return scenario;
}

async function captureFromProbe(probePath, terrainPath, output, options = {}) {
    let raw;
    try {
        raw = fs.readFileSync(probePath, "utf8");
        if (raw.includes("\u0000")) raw = fs.readFileSync(probePath, "utf16le");
    } catch (_) {
        raw = fs.readFileSync(probePath, "utf16le");
    }
    raw = raw.replace(/^\ufeff/, "");
    const probe = JSON.parse(raw);
    const shard = options.shard || "shard3";
    const primaryUser = options.primaryUser || "58b96003d3b788111e697ec8";
    const terrainData = JSON.parse(fs.readFileSync(terrainPath, "utf8"));
    const rooms = terrainData.terrain.map(t => ({ room: t.room, terrain: t.terrain }));
    const users = Object.values(probe.users || {});
    if (!users.some(u => u._id === primaryUser)) {
        users.push({ _id: primaryUser, username: "Arkemenes", cpu: 100 });
    }
    const redactions = [];
    const scenario = validateScenario({
        schemaVersion: 1,
        source: "official-probe",
        shard,
        initialTick: options.initialTick || 1000,
        primaryUser,
        users,
        rooms,
        objects: probe.objects,
        memory: redact(options.memory || {}, redactions, "Memory"),
        segments: {},
        provenance: {
            capturedAt: new Date().toISOString(),
            tickRange: [options.initialTick || 1000, options.initialTick || 1000],
            redactions,
            assumptions: ["Offline probe source", "Cold start; heap unavailable", "Segments not captured"]
        }
    });
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, JSON.stringify(scenario, null, 2));
    console.log(JSON.stringify({ scenario: output, rooms: scenario.rooms.map(r => r.room), objects: scenario.objects.length, redactions: redactions.length }));
    return scenario;
}

if (require.main === module) {
    const args = process.argv.slice(2);
    if (!args.length) {
        console.error("Usage: node capture.cjs <rooms> [output.json] [--shard shard3] [--from-probe probe.json --terrain terrain.json]");
        process.exit(1);
    }
    const rooms = args[0];
    const out = args[1] && !args[1].startsWith("--") ? args[1] : path.join(__dirname, "artifacts", `scenario-${rooms.replace(/,/g, "_")}.json`);
    const probeIdx = args.indexOf("--from-probe");
    const terrainIdx = args.indexOf("--terrain");
    if (probeIdx >= 0 && terrainIdx >= 0) {
        captureFromProbe(args[probeIdx + 1], args[terrainIdx + 1], out).catch(err => {
            console.error(err);
            process.exit(1);
        });
    } else {
        capture(rooms, out).catch(err => {
            console.error(err);
            process.exit(1);
        });
    }
}

module.exports = { capture, captureFromProbe };
