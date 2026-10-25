const config = require("../utils/config");
const resourceTiers = require("../utils/resourceTiers");
const roomCache = require("../utils/roomCache");
const structureActive = require("../utils/structureActive");

// Multiple collector links in the same room run independently within the
// same tick and each sees the same (not-yet-applied) free capacity on a
// shared target - intents don't mutate store synchronously, so a second
// collector can issue a transferEnergy() the engine will reject once the
// first one's intent lands, wasting that link's cooldown for nothing. One
// send per room per tick avoids the race entirely; same Game.time-keyed
// reset pattern as utils/roomCache.js.
let sendClaimTick = -1;
let claimedRooms = {};

function claimRoomSend(roomName) {
    if (sendClaimTick !== Game.time) {
        sendClaimTick = Game.time;
        claimedRooms = {};
    }
    if (claimedRooms[roomName]) return false;
    claimedRooms[roomName] = true;
    return true;
}

// Non-consuming look at the claim: a second collector in the room returns before it
// builds any candidate list.
function roomClaimed(roomName) {
    return sendClaimTick === Game.time && claimedRooms[roomName] === true;
}

// Tick of each collector's last successful send, heap only (a reset just reads as
// "never sent", which flushes once).
const lastSendById = {};

function flushDue(link) {
    const last = lastSendById[link.id];
    if (last === undefined || last > Game.time) return true;
    // link.flushTicks (default 20): a collector below link.sendMin still empties after this long
    return Game.time - last >= config.get("link.flushTicks", 20);
}

// A collector below link.sendMin sends anyway when the receiving side cannot wait: the
// controller is about to downgrade, the storage sits at its reserve floor, or the room
// economy is critical (the candidate list that follows only holds links below the receive
// fill ratio).
function receivingUrgent(room) {
    if (resourceTiers.controllerCritical(room)) return true;
    if (room.storage && !resourceTiers.aboveReserve(room)) return true;
    return resourceTiers.getEconomyState(room) === "critical";
}

// Split the non-collector links into "the one near the controller" (range 3,
// same geometric pattern utils/energy.js's receivingLink() already uses) and
// "everything else" - the base/storage link. With more than 2 non-collector
// links this just lumps every extra one in with the storage link, same as
// treating it as the generic fallback.
function classify(nonCollectorLinks, room) {
    let controllerLink = null;
    if (room.controller) {
        controllerLink = nonCollectorLinks.find((s) =>
            s.pos.inRangeTo(room.controller, 3)
        );
    }
    const storageLink = nonCollectorLinks.find((s) => s !== controllerLink);
    return { controllerLink: controllerLink || null, storageLink: storageLink || null };
}

// ROADMAP 0054 "Link tiers": with both a controller and a storage link
// built, decide between them instead of just picking whichever has more
// free capacity. In order: (1) controller at real risk of downgrade always
// wins, even over an empty storage link; (2) storage below its own reserve
// is the symmetric emergency; (3) a comfortable storage with the
// controller still short of RCL8 (real RCL to gain) favors the
// controller; (4) default to the storage link, the base priority.
function pickTarget(nonCollectorLinks, room) {
    const { controllerLink, storageLink } = classify(nonCollectorLinks, room);

    // fallback: RCL too low for one of the two yet, or more than 2 links -
    // same behavior as before this feature existed
    if (!controllerLink || !storageLink) {
        return _.sortBy(
            nonCollectorLinks,
            (s) => -s.store.getFreeCapacity(RESOURCE_ENERGY)
        )[0];
    }

    const rcl = room.controller.level;
    if (resourceTiers.controllerCritical(room)) {
        return controllerLink;
    }

    if (!resourceTiers.aboveReserve(room)) {
        return storageLink;
    }

    const storageCapacity = room.storage
        ? room.storage.store.getCapacity(RESOURCE_ENERGY)
        : 0;
    const storageFillRatio = storageCapacity
        ? room.storage.store.energy / storageCapacity
        : 0;
    if (
        storageFillRatio >= config.get("logistics.storageSatisfactoryRatio", 0.5) &&
        rcl < 8
    ) {
        return controllerLink;
    }

    return storageLink;
}

var link = {
    /** @param {Structure} link **/
    run: function (link) {
        if (!link.isCollector()) return;
        const energy = link.store["energy"];
        if (energy < 50 || link.cooldown !== 0) return;
        const roomName = link.room.name;
        // one send per room per tick: the loser of the claim skips the candidate scan too
        if (roomClaimed(roomName)) return;
        // link.sendMin (default 400): smaller loads wait for the flush, each send is a 0.2 CPU intent
        if (
            energy < config.get("link.sendMin", 400) &&
            !flushDue(link) &&
            !receivingUrgent(link.room)
        ) {
            return;
        }
        if (structureActive.isActive(link)) {
            // ROADMAP: don't burn the collector's cooldown topping off a
            // non-collector link that's already nearly full - only consider
            // one below the configured fill ratio, not merely "has any free
            // capacity at all" (a 799/800 link used to still qualify).
            const receiveFillRatio = config.get("logistics.linkReceiveFillRatio", 0.95);
            const nonCollectorLinks = _.filter(
                roomCache.structuresByType(link.room, STRUCTURE_LINK),
                (s) => {
                    if (s.isCollector()) return false;
                    const capacity = s.store.getCapacity(RESOURCE_ENERGY);
                    if (!capacity || s.store.getFreeCapacity(RESOURCE_ENERGY) <= 0) return false;
                    return s.store[RESOURCE_ENERGY] / capacity < receiveFillRatio;
                }
            );
            const target = pickTarget(nonCollectorLinks, link.room);

            if (target) {
                // The engine rejects transferEnergy() with ERR_FULL when the
                // requested amount exceeds the target's free capacity - that
                // check is against the raw amount, not the amount left after
                // LINK_LOSS_RATIO is applied, so amount must never exceed
                // freeCapacity (a previous version tried to compensate for
                // the loss by requesting more than freeCapacity and always
                // hit ERR_FULL instead - every collector send silently
                // failed).
                const transferAmount = Math.min(
                    link.store[RESOURCE_ENERGY],
                    target.store.getFreeCapacity(RESOURCE_ENERGY)
                );
                if (transferAmount > 0 && claimRoomSend(roomName)) {
                    if (link.transferEnergy(target, transferAmount) === OK) {
                        lastSendById[link.id] = Game.time;
                    }
                }
            }
        }
    },
};

module.exports = link;
