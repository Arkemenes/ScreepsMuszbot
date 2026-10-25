let roomLogic = {
    spawning: require("./spawning"),
    getIntel: require("./intel"),
    hasKnownHostiles: require("./intel").hasKnownHostiles,
    shouldRunIntel: require("./intel").shouldRun,
    planCity: require("./architect"),
    remotes: require("./remotes"), // also registers global.reserveRoom/unreserveRoom/claimRoom
    raiding: require("./raiding"), // also registers global.raidRoom/raidSquad/raidRemote
    checkSafeMode: require("./defense").checkSafeMode, // ROADMAP 0032 D6
};
// registers global.setLabReaction/cancelLabReaction/boostCreep/
// setFactoryProduct/cancelFactoryProduct (ROADMAP 0051) - no per-tick
// entry point, structures/lab.js|factory.js read Memory.rooms[x] directly
require("./refining");
// registers global.lootRoom/cancelLoot/lootStatus (ROADMAP 0177)
require("./looting");

module.exports = roomLogic;
