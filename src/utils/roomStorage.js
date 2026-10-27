"use strict";

// The room's visible storage is the canonical base store, regardless of owner.
function roomStorage(room) {
    return room && room.storage || null;
}

module.exports = roomStorage;
