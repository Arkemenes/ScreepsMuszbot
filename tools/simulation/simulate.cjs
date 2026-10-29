#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

function toWslPath(windowsPath) {
    const resolved = path.resolve(windowsPath);
    if (process.platform === "win32") {
        const drive = resolved[0].toLowerCase();
        return `/mnt/${drive}${resolved.slice(2).replace(/\\/g, "/")}`;
    }
    return resolved;
}

async function main() {
    const args = process.argv.slice(2);
    const opt = (name, fallback) => {
        const idx = args.indexOf(name);
        return idx < 0 ? fallback : args[idx + 1];
    };

    const roomsArg = opt("--rooms");
    const scenarioArg = opt("--scenario");
    const consoleArg = opt("--console");
    const consoleTickArg = opt("--console-tick", "0");
    const consoleFileArg = opt("--console-file");
    const ticksArg = opt("--ticks", roomsArg || scenarioArg ? "10" : "20");
    const botArg = opt("--bot", roomsArg || scenarioArg ? "console" : "fixture");
    const replayOut = opt("--out", path.join(__dirname, "artifacts/replay.json"));
    const gifOut = opt("--gif", path.join(__dirname, "artifacts/simulation.gif"));
    const aaArg = args.includes("--aa") || args.includes("--compare");
    const noGif = args.includes("--no-gif");

    let scenarioPath = scenarioArg ? path.resolve(scenarioArg) : null;
    if (!scenarioPath && roomsArg) {
        const potential = path.join(__dirname, "artifacts", `scenario-${roomsArg.replace(/,/g, "_")}.json`);
        if (fs.existsSync(potential)) {
            scenarioPath = potential;
            console.log(`Using existing scenario: ${scenarioPath}`);
        } else {
            console.log(`Capturing scenario for room(s): ${roomsArg}...`);
            const { capture } = require("./capture.cjs");
            await capture(roomsArg, potential);
            scenarioPath = potential;
        }
    }

    if (botArg === "muszbot") {
        const bundlePath = path.join(__dirname, "artifacts/muszbot-bundle.js");
        if (!fs.existsSync(bundlePath)) {
            console.log("Building Muszbot bundle for simulation...");
            const { build } = require("./build.cjs");
            await build(bundlePath);
        }
    }

    const runCjs = path.join(__dirname, "run.cjs");
    const wslArgs = [
        toWslPath(runCjs),
        "--ticks", String(ticksArg),
        "--out", toWslPath(replayOut)
    ];

    if (scenarioPath) {
        wslArgs.push("--scenario", toWslPath(scenarioPath));
    }
    if (botArg) {
        wslArgs.push("--bot", botArg === "muszbot" ? toWslPath(path.join(__dirname, "artifacts/muszbot-bundle.js")) : botArg);
    }
    let commandsTempFile = null;
    if (consoleArg) {
        commandsTempFile = path.join(__dirname, "artifacts/.tmp-console.json");
        fs.mkdirSync(path.dirname(commandsTempFile), { recursive: true });
        fs.writeFileSync(commandsTempFile, JSON.stringify([
            { tick: Number(consoleTickArg), expression: consoleArg }
        ]), "utf8");
        wslArgs.push("--console-file", toWslPath(commandsTempFile));
    } else if (consoleFileArg) {
        wslArgs.push("--console-file", toWslPath(consoleFileArg));
    }
    if (aaArg) {
        wslArgs.push("--aa");
    } else if (scenarioPath) {
        wslArgs.push("--single-run");
    }

    console.log("Running simulation in official engine...");
    let runResult;
    if (process.platform === "win32") {
        runResult = spawnSync("wsl", ["-d", "Ubuntu-24.04", "--", "node", "--no-node-snapshot", ...wslArgs], { stdio: "inherit" });
    } else {
        runResult = spawnSync("node", ["--no-node-snapshot", ...wslArgs], { stdio: "inherit" });
    }

    if (runResult.status !== 0) {
        console.error(`Simulation failed with exit code ${runResult.status}`);
        process.exit(runResult.status || 1);
    }

    if (!noGif && fs.existsSync(replayOut)) {
        console.log(`Rendering GIF to ${gifOut}...`);
        const renderPy = path.join(__dirname, "render.py");
        const pyResult = spawnSync("python", [renderPy, replayOut, gifOut], { stdio: "inherit" });
        if (pyResult.status === 0) {
            console.log(`GIF rendered successfully: ${gifOut}`);
        } else {
            console.warn(`GIF rendering returned status ${pyResult.status}`);
        }
    }
}

if (require.main === module) {
    main().catch(err => {
        console.error(err.stack || err);
        process.exit(1);
    });
}

module.exports = { toWslPath };
