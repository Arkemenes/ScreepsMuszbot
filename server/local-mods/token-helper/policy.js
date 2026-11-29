'use strict';

const read = ['GET /api/user/memory', 'GET /api/user/memory-segment'];
const profiles = {
  read,
  write: [...read, 'POST /api/user/memory', 'POST /api/user/memory-segment']
};

// Returns the endpoint scope map for a fixed profile, or null if unknown (including "full").
function profileEndpoints(profile) {
  if (typeof profile !== 'string' || !Object.hasOwn(profiles, profile)) return null;
  return Object.fromEntries(profiles[profile].map((scope) => [scope, true]));
}

// Classifies a stored token record as "read", "write" or "existing" (anything else).
function tokenProfile(record) {
  if (!record || record.full) return 'existing';
  const scopes = Object.keys(record.endpoints || {}).filter((scope) => record.endpoints[scope]);
  return Object.keys(profiles).find((key) =>
    profiles[key].length === scopes.length &&
    profiles[key].every((scope) => scopes.includes(scope))
  ) || 'existing';
}

module.exports = { profileEndpoints, tokenProfile };
