"use strict";
const fs = require("fs");
const path = require("path");
module.exports = function (config) {
    if (!config.engine) return;
    const common = require("@screeps/common");
    const storage = common.storage;
    const dir = process.env.LAB_RUN_DIR;
    const initial = Number(process.env.LAB_INITIAL_TICK);
    const limit = Number(process.env.LAB_TICKS);
    const userId = process.env.LAB_USER || "lab";
    let commands = [];
    if (process.env.LAB_COMMANDS) {
        try { commands = JSON.parse(process.env.LAB_COMMANDS); } catch (_) {}
    }
    config.engine.mainLoopMinDuration = 10;
    config.engine.cpuMaxPerTick = 500;
    config.engine.mainLoopResetInterval = 30000;
    config.engine.on("runnerLoopStage", (stage, result) => {
        if (stage === "saveResultStart") {
            fs.appendFileSync(path.join(dir, "intents.jsonl"), JSON.stringify({
                console: result.console || null, error: result.error || null, intents: result.intents || {}
            }) + "\n");
        }
    });
    // This awaited hook runs after room and global commits and time increment.
    config.engine.mainLoopCustomStage = async function () {
        const tick = await common.getGametime();
        const objects = await storage.db["rooms.objects"].find({});
        let memory = {};
        try {
            const raw = await storage.env.get(storage.env.keys.MEMORY + userId);
            if (raw) memory = JSON.parse(raw);
        } catch (_) {}
        fs.appendFileSync(path.join(dir, "frames.jsonl"), JSON.stringify({ tick, objects, memory }) + "\n");
        if (tick >= initial + limit) {
            await storage.env.set(storage.env.keys.MAIN_LOOP_PAUSED, "1");
            if (process.send) process.send({ labDone: true, tick });
        } else {
            // Next tick to run is 'tick' (offset from initial: tick - initial)
            const nextOffset = tick - initial;
            const nextCmds = commands.filter(c => c.tick === nextOffset || c.tick === tick);
            for (const cmd of nextCmds) {
                await storage.db["users.console"].insert({
                    user: userId,
                    expression: cmd.expression
                });
            }
        }
    };
};
