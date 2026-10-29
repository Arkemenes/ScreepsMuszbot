"use strict";
// Integration check: real Linux processes, including a child ignoring SIGTERM.
const assert = require("assert");
const { spawn } = require("child_process");
const { once } = require("events");
const { stopChild } = require("./run.cjs");
async function main() {
    if (process.platform !== "linux") throw new Error("Lifecycle check requires Linux/WSL2");
    for (const ignoreTerm of [false, true]) {
        const script = (ignoreTerm ? 'process.on("SIGTERM", () => {});' : "") + 'process.send("ready"); setInterval(() => {}, 1000);';
        const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
        const guard = setTimeout(() => child.kill("SIGKILL"), 8000);
        try {
            await once(child, "message");
            await stopChild(child);
            assert(child.exitCode !== null || child.signalCode !== null, "confirmed child exit");
            assert.strictEqual(child.signalCode, ignoreTerm ? "SIGKILL" : "SIGTERM");
        } finally {
            clearTimeout(guard);
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        }
    }
    console.log("0215 lifecycle: SIGTERM and SIGKILL escalation confirmed");
}
main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
