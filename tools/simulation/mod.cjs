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
        const memory = JSON.parse(await storage.env.get(storage.env.keys.MEMORY + "lab"));
        fs.appendFileSync(path.join(dir, "frames.jsonl"), JSON.stringify({ tick, objects, memory }) + "\n");
        if (tick >= initial + limit) {
            await storage.env.set(storage.env.keys.MAIN_LOOP_PAUSED, "1");
            if (process.send) process.send({ labDone: true, tick });
        }
    };
};
