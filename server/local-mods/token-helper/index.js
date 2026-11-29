'use strict';

const { profileEndpoints, tokenProfile } = require('./policy');

const MAX_NAME = 80;
const MAX_ID = 100;

const fail = (error) => ({ ok: false, error });

function maskToken(value) {
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  return typeof value === 'string' && uuid.test(value)
    ? value.slice(0, 8) + '-****-****-****-************'
    : '********-****-****-****-************';
}

function validUserId(userId) {
  return typeof userId === 'string' && userId.length > 0 && userId.length <= MAX_ID;
}

function install(config) {
  const tokenHelper = {
    // Creates a limited-scope token; the account is authorized by the Operator.
    async create(userId, profile, name) {
      if (!validUserId(userId)) return fail('invalid_user_id');
      const endpoints = profileEndpoints(profile);
      if (!endpoints) return fail('invalid_profile');
      if (name !== undefined && name !== null && (typeof name !== 'string' || name.length > MAX_NAME)) {
        return fail('invalid_name');
      }
      try {
        const token = await config.auth.createToken(userId, {
          full: false,
          endpoints,
          description: (typeof name === 'string' && name.trim()) || null
        });
        if (typeof token !== 'string' || !token) return fail('token_operation_failed');
        return { ok: true, token };
      } catch (_error) {
        return fail('token_operation_failed');
      }
    },

    async list(userId) {
      if (!validUserId(userId)) return fail('invalid_user_id');
      try {
        const records = await config.auth.getUserTokens(userId);
        return {
          ok: true,
          tokens: records.map((record) => ({
            id: String(record._id),
            token: maskToken(record.token),
            profile: tokenProfile(record),
            name: record.description || null
          }))
        };
      } catch (_error) {
        return fail('token_operation_failed');
      }
    },

    async revoke(userId, tokenId) {
      if (!validUserId(userId)) return fail('invalid_user_id');
      if (typeof tokenId !== 'string' || !tokenId || tokenId.length > MAX_ID) return fail('invalid_token_id');
      try {
        const records = await config.auth.getUserTokens(userId);
        // Only this owner's list is searched; the stored _id keeps its original type.
        const record = records.find((item) => String(item._id) === tokenId);
        if (!record) return fail('token_not_found');
        const collection = config.common.storage.db['users.tokens'];
        await collection.removeWhere({ _id: record._id, user: userId });
        const after = await config.auth.getUserTokens(userId);
        if (after.some((item) => String(item._id) === tokenId)) return fail('token_operation_failed');
        return { ok: true };
      } catch (_error) {
        return fail('token_operation_failed');
      }
    }
  };
  return tokenHelper;
}

module.exports = function enableTokenHelper(config) {
  // Without a CLI there is nothing to register (e.g. non-CLI processes).
  if (!config || !config.cli || typeof config.cli.on !== 'function') return;
  const tokenHelper = install(config);
  config.cli.on('cliSandbox', (sandbox) => Object.assign(sandbox, { tokenHelper }));
};
