#!/usr/bin/env node
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fork } = require("child_process");
const { createRequire } = require("module");
const crypto = require("crypto");
const assert = require("assert");

let cancelled = false;
function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (!value || typeof value !== "object") return value;
    const result = {};
    Object.keys(value).sort().forEach(key => {
        result[key] = canonical(value[key]);
    });
    return result;
}
function canonicalFrame(frame) {
    // Only database-record metadata is excluded; user Memory is never filtered.
    return canonical({ ...frame, objects: frame.objects.map(record => {
        const { meta, $loki, ...physical } = record;
        return physical;
    }) });
}
function stopChild(child) {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise((resolve, reject) => {
        let killTimer;
        const failTimer = setTimeout(() => finish(new Error("Child did not confirm exit: " + child.pid)), 4000);
        function finish(error) {
            clearTimeout(killTimer); clearTimeout(failTimer);
            child.off("exit", exited);
            error ? reject(error) : resolve();
        }
        function exited() { finish(); }
        child.once("exit", exited);
        child.kill("SIGTERM");
        killTimer = setTimeout(() => child.kill("SIGKILL"), 1500);
    });
}
function validate(options) {
    if (options.scenarioFile || options.console || (options.commands && options.commands.length)) {
        if (!Number.isInteger(options.ticks) || options.ticks < 1 || options.ticks > 500) throw new Error("ticks must be 1..500");
    } else {
        if (!Number.isInteger(options.ticks) || options.ticks < 12 || options.ticks > 500) throw new Error("ticks must be 12..500");
        if (options.command !== "labTravel") throw new Error("Unknown fixture command");
    }
}
function terrain() {
    return ["E0S0", "E1S0"].map(room => {
        let data = "";
        for (let y = 0; y < 50; y++) for (let x = 0; x < 50; x++) {
            const shared = y === 25 && ((room === "E0S0" && x === 49) || (room === "E1S0" && x === 0));
            data += (!shared && (x === 0 || x === 49 || y === 0 || y === 49)) ? "1" : "0";
        }
        return { room, terrain: data };
    });
}
function waitMessage(child, predicate, timeout = 30000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error("Child readiness timeout")), timeout);
        function message(data) { if (predicate(data)) finish(null, data); }
        function exited(code) { finish(new Error("Child exited before completion: " + code)); }
        function finish(error, data) {
            clearTimeout(timer); child.off("message", message); child.off("exit", exited);
            error ? reject(error) : resolve(data);
        }
        child.on("message", message); child.on("exit", exited);
    });
}
async function runOne(options) {
    const runtime = options.runtime;
    const req = createRequire(path.join(runtime, "package.json"));
    const dir = fs.mkdtempSync(path.join(options.workRoot, "run-"));
    const initial = options.initialTick || 1000;
    const socket = path.join(dir, "s.sock");
    // Unix sockets have a short path limit; runs use a short isolated /tmp path.
    if (socket.length > 100) throw new Error("Run path too long for Unix socket");
    const mods = path.join(dir, "mods.json");
    fs.writeFileSync(mods, JSON.stringify({ mods: [path.join(__dirname, "mod.cjs")] }));
    fs.copyFileSync(req.resolve("@screeps/storage/db.original.json"), path.join(dir, "db.json"));
    const env = {
        PATH: process.env.PATH, HOME: os.homedir(), NODE_PATH: path.join(runtime, "node_modules"),
        STORAGE_PORT: socket, MODFILE: mods, DB_PATH: path.join(dir, "db.json"),
        DRIVER_MODULE: "@screeps/driver", RUNNER_THREADS: "1", LAB_RUN_DIR: dir,
        LAB_INITIAL_TICK: String(initial), LAB_TICKS: String(options.ticks),
        LAB_USER: options.primaryUser || "lab",
        LAB_SCENARIO: options.scenarioFile || "",
        LAB_BOT_FILE: options.botFile || "",
        LAB_COMMANDS: JSON.stringify(options.commands || [])
    };
    const children = [];
    const fds = [];
    const cancel = () => {
        cancelled = true;
        children.forEach(child => { if (child.exitCode === null) child.kill("SIGTERM"); });
    };
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    const spawn = (name, filename) => {
        const fd = fs.openSync(path.join(dir, name + ".log"), "w");
        fds.push(fd);
        const child = fork(filename, [], { cwd: dir, env, execArgv: ["--no-node-snapshot"], stdio: ["ignore", fd, fd, "ipc"] });
        children.push(child);
        return child;
    };
    try {
        const storage = spawn("storage", path.join(path.dirname(req.resolve("@screeps/storage")), "../bin/start.js"));
        await waitMessage(storage, msg => msg === "storageLaunched");
        const seed = spawn("seed", path.join(__dirname, "seed.cjs"));
        await waitMessage(seed, msg => msg && msg.seeded);
        spawn("runner", path.join(path.dirname(req.resolve("@screeps/engine")), "runner.js"));
        spawn("processor", path.join(path.dirname(req.resolve("@screeps/engine")), "processor.js"));
        // Queues can wait for workers; starting main last avoids an unseeded tick.
        const main = spawn("main", path.join(path.dirname(req.resolve("@screeps/engine")), "main.js"));
        await waitMessage(main, msg => msg && msg.labDone, 90000);
        const frames = fs.readFileSync(path.join(dir, "frames.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
        assert.strictEqual(frames.length, options.ticks, "exact completed tick count");
        frames.forEach((frame, i) => assert.strictEqual(frame.tick, initial + i + 1));
        const intents = fs.readFileSync(path.join(dir, "intents.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
        assert.strictEqual(intents.length, options.ticks, "one runtime result per tick");
        frames.forEach((frame, i) => { frame.runtime = intents[i]; });
        frames.forEach(frame => {
            if (frame.runtime && frame.runtime.error) {
                if (options.commands && options.commands.length && String(frame.runtime.error).includes("_console")) {
                    frame.runtime.consoleError = frame.runtime.error;
                } else {
                    assert(!frame.runtime.error, "runtime error at tick " + frame.tick + ": " + frame.runtime.error);
                }
            }
        });
        if (options.command === "labTravel") {
            const last = frames[frames.length - 1];
            const creep = last.objects.find(o => o._id === "probe");
            assert(creep && creep.room === "E1S0" && creep.x === 6, "official inter-room crossing");
            assert.strictEqual(last.memory.commandCount, 1, "command exactly once");
            assert.strictEqual(last.memory.receipt.result, "scheduled");
        }
        const errors = ["runner", "processor", "main"].flatMap(name => {
            const log = fs.readFileSync(path.join(dir, name + ".log"), "utf8");
            return log.split("\n").filter(line => /Error|error while|terminated|timed out/.test(line));
        });
        assert.deepStrictEqual(errors, [], "engine logs must have no errors");
        return { dir, frames: frames.map(f => ({ tick: f.tick, objects: f.objects.sort((a,b) => a._id.localeCompare(b._id)), memory: f.memory, runtime: f.runtime })) };
    } catch (error) {
        error.message += " (logs: " + dir + ")";
        throw error;
    } finally {
        process.off("SIGINT", cancel);
        process.off("SIGTERM", cancel);
        try { await Promise.all(children.map(stopChild)); }
        finally { fds.forEach(fd => fs.closeSync(fd)); }
    }
}
async function main() {
    if (process.platform !== "linux") throw new Error("Run the official backend on Linux/WSL2; see README");
    const args = process.argv.slice(2);
    const opt = (name, fallback) => { const i = args.indexOf(name); return i < 0 ? fallback : args[i + 1]; };
    const scenarioArg = opt("--scenario");
    const roomsArg = opt("--rooms");
    const consoleArg = opt("--console");
    const consoleTickArg = opt("--console-tick", "0");
    const consoleFileArg = opt("--console-file");
    const botArg = opt("--bot");
    const compareArg = args.includes("--aa") || args.includes("--compare");
    const singleRunArg = args.includes("--single-run") || args.includes("--no-compare");

    let scenarioFile = scenarioArg ? path.resolve(scenarioArg) : null;
    let scenario = null;
    if (!scenarioFile && roomsArg) {
        const potential = path.resolve(__dirname, "artifacts", `scenario-${roomsArg.replace(/,/g, "_")}.json`);
        if (fs.existsSync(potential)) scenarioFile = potential;
        else {
            const { capture } = require("./capture.cjs");
            await capture(roomsArg, potential);
            scenarioFile = potential;
        }
    }
    if (scenarioFile && fs.existsSync(scenarioFile)) {
        scenario = JSON.parse(fs.readFileSync(scenarioFile, "utf8"));
    }

    const commandArg = opt("--command", scenarioFile || consoleArg ? null : "labTravel");
    const options = {
        runtime: path.resolve(opt("--runtime", process.env.SCREEPS_LAB_RUNTIME || path.join(os.homedir(), ".local/share/screepsmuszbot-lab/runtime"))),
        ticks: Number(opt("--ticks", scenarioFile ? "10" : "20")),
        command: commandArg,
        scenarioFile,
        scenario,
        initialTick: scenario ? scenario.initialTick : 1000,
        primaryUser: scenario ? scenario.primaryUser : "lab",
        rooms: scenario ? scenario.rooms : terrain(),
        workRoot: fs.mkdtempSync(path.join(os.tmpdir(), "scl-"))
    };

    let commands = [];
    if (consoleArg) {
        commands.push({ tick: Number(consoleTickArg), expression: consoleArg });
    }
    if (consoleFileArg) {
        const fileCmds = JSON.parse(fs.readFileSync(consoleFileArg, "utf8"));
        commands.push(...fileCmds);
    }
    if (scenario && scenario.commands) {
        commands.push(...scenario.commands);
    }
    if (commands.length) {
        const { validateCommands } = require("./scenario.cjs");
        validateCommands(commands, options.ticks);
        options.commands = commands;
    }

    let botKind = "infrastructure-fixture";
    let botFile = path.join(__dirname, "fixture.js");
    if (botArg === "muszbot" || (!botArg && scenario && !options.command)) {
        botFile = path.join(__dirname, "artifacts/muszbot-bundle.js");
        if (!fs.existsSync(botFile)) {
            const { build } = require("./build.cjs");
            await build(botFile);
        }
        botKind = "muszbot-bundle";
    } else if (botArg === "console") {
        botFile = path.join(__dirname, "console-bot.js");
        botKind = "console-bot";
    } else if (botArg === "fixture") {
        botFile = path.join(__dirname, "fixture.js");
        botKind = "infrastructure-fixture";
    } else if (botArg) {
        botFile = path.resolve(botArg);
        botKind = "custom-bot";
    }
    options.botFile = botFile;
    options.botKind = botKind;

    validate(options);
    const out = path.resolve(opt("--out", path.join(__dirname, "artifacts/replay.json")));
    fs.mkdirSync(path.dirname(out), { recursive: true });

    const shouldCompare = compareArg || (options.command === "labTravel" && !singleRunArg);
    const first = await runOne(options);
    let second = null;
    if (shouldCompare) {
        second = await runOne(options);
        assert.deepStrictEqual(first.frames.map(canonicalFrame), second.frames.map(canonicalFrame), "fresh runtime A/A state equality");
    }

    const consoleEvents = [];
    first.frames.forEach((frame, i) => {
        if (frame.runtime) {
            const c = frame.runtime.console || {};
            const log = c.log || [];
            const results = c.results || [];
            const error = frame.runtime.consoleError || null;
            if (log.length || results.length || error) {
                consoleEvents.push({ tick: frame.tick, offset: i, log, results, error });
            }
        }
    });

    const req = createRequire(path.join(options.runtime, "package.json"));
    const replay = {
        schemaVersion: 1, backend: "official-standalone-components", botKind: options.botKind,
        versions: Object.fromEntries(["screeps", "@screeps/engine", "@screeps/driver"].map(p => [p, req(p + "/package.json").version])),
        scenario: options.scenario ? { source: options.scenario.source, shard: options.scenario.shard, initialTick: options.scenario.initialTick, primaryUser: options.scenario.primaryUser, rooms: options.scenario.rooms.map(r => r.room) } : null,
        command: options.command ? { name: options.command, args: ["Probe", "E1S0", 6], tick: 1000, phase: "start-of-fixture-loop" } : null,
        commands: options.commands || [],
        consoleEvents,
        rooms: options.rooms, initialTick: options.initialTick, frames: first.frames.map(canonicalFrame),
        fixtureSha256: fs.existsSync(botFile) ? crypto.createHash("sha256").update(fs.readFileSync(botFile)).digest("hex") : undefined,
        checks: {
            exactTicks: true,
            freshRunEquality: shouldCompare ? true : "single-run",
            ...(options.command === "labTravel" ? { interRoomCrossing: true, commandExactlyOnce: true } : {})
        },
        assumptions: options.scenario ? options.scenario.provenance.assumptions : ["Synthetic rooms; fixture bot, not Muszbot", "No hostiles, market or outside-room simulation", "CPU wall measurements excluded; physical state and Memory compared"],
        logs: { firstRun: first.dir, secondRun: second ? second.dir : undefined }
    };
    fs.writeFileSync(out, JSON.stringify(replay, null, 2));
    console.log(JSON.stringify({
        replay: out,
        checks: replay.checks,
        ticks: options.ticks,
        rooms: replay.rooms.map(r => r.room),
        consoleEvents: consoleEvents.length ? consoleEvents : undefined,
        versions: replay.versions
    }));
    if (consoleEvents.length) {
        console.log("Console events:");
        for (const ev of consoleEvents) {
            if (ev.results && ev.results.length) console.log(`  [Tick ${ev.tick}] Result:`, ev.results.join(", "));
            if (ev.log && ev.log.length) {
                const lines = ev.log.map(item => (item && typeof item === "object" && item.message) ? item.message : String(item));
                console.log(`  [Tick ${ev.tick}] Log:\n    ` + lines.join("\n    "));
            }
            if (ev.error) console.log(`  [Tick ${ev.tick}] Error:`, ev.error);
        }
    }
}
if (require.main === module) main().then(() => process.exit(0), err => { console.error(err.stack); process.exit(cancelled ? 130 : 1); });
module.exports = { canonical, canonicalFrame, validate, terrain, stopChild };
