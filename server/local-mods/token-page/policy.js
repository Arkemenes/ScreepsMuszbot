'use strict';

const { isIP } = require('node:net');

const read = ['GET /api/user/memory', 'GET /api/user/memory-segment'];
const profiles = {
  read,
  write: [...read, 'POST /api/user/memory', 'POST /api/user/memory-segment']
};

function profileEndpoints(profile) {
  if (typeof profile !== 'string' || !Object.hasOwn(profiles, profile)) return null;
  return Object.fromEntries(profiles[profile].map((scope) => [scope, true]));
}

function tokenProfile(record) {
  if (record.full) return 'existing';
  const scopes = Object.keys(record.endpoints || {}).filter((scope) => record.endpoints[scope]);
  return Object.keys(profiles).find((key) =>
    profiles[key].length === scopes.length &&
    profiles[key].every((scope) => scopes.includes(scope))
  ) || 'existing';
}

function isSecureRequest(request, trustedProxy) {
  if (request.socket.encrypted) return true;
  const peer = request.socket.remoteAddress?.replace(/^::ffff:/, '');
  return Boolean(isIP(trustedProxy || '') && peer === trustedProxy &&
    request.get('X-Forwarded-Proto') === 'https');
}

function isPlayerSession(request) {
  return Boolean(request.user?._id && !request.user.banned && !request.apiToken);
}

module.exports = { profileEndpoints, tokenProfile, isSecureRequest, isPlayerSession };
