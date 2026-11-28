'use strict';

const path = require('node:path');
const { profileEndpoints, tokenProfile, isSecureRequest, isPlayerSession } = require('./policy');

const page = '/account/tokens';
const endpoint = page + '/api';
const assets = path.join(__dirname, 'public');
const MAX_JSON_BYTES = 2048;

function tokenView(record) {
  const masked = typeof record.token === 'string'
    ? record.token.slice(0, 8) + '-****-****-****-************'
    : '********-****-****-****-************';
  return {
    id: String(record._id),
    token: masked,
    description: record.description,
    profile: tokenProfile(record)
  };
}

function jsonError(response, status, error) {
  return response.status(status).json({ ok: 0, error });
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function requirePlayerSession(authRoute, request, response, next) {
  if (!request.get('X-Token') || Object.hasOwn(request.query || {}, '_token')) {
    return jsonError(response, 401, 'session_required');
  }
  return authRoute.tokenAuth(request, response, () => {
    if (!isPlayerSession(request)) {
      return jsonError(response, 403, 'session_required');
    }
    return next();
  });
}

function requireJson(request, response, next) {
  const contentType = request.get('Content-Type') || '';
  const mediaType = contentType.split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json' && !mediaType.endsWith('+json')) {
    return jsonError(response, 415, 'json_required');
  }
  if (request.body !== undefined) {
    if (!isPlainObject(request.body)) return jsonError(response, 400, 'invalid_json');
    return next();
  }
  const chunks = [];
  let total = 0;
  let settled = false;
  request.on('data', (chunk) => {
    if (settled) return;
    total += chunk.length;
    if (total > MAX_JSON_BYTES) {
      settled = true;
      response.set('Connection', 'close');
      jsonError(response, 413, 'invalid_json');
      return;
    }
    chunks.push(chunk);
  });
  request.on('end', () => {
    if (settled) return;
    settled = true;
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!isPlainObject(parsed)) return jsonError(response, 400, 'invalid_json');
      request.body = parsed;
      return next();
    } catch (_err) {
      return jsonError(response, 400, 'invalid_json');
    }
  });
  request.on('aborted', () => {
    settled = true;
  });
  request.on('error', () => {
    if (settled) return;
    settled = true;
    jsonError(response, 400, 'invalid_json');
  });
}

function withErrorHandling(handler) {
  return (request, response) => handler(request, response).catch(() =>
    jsonError(response, 500, 'request_failed')
  );
}

module.exports = function enableTokenPage(config) {
  if (!config.backend) return;
  config.backend.once('expressPreConfig', () => {
    const auth = config.auth;
    const router = auth?.router;
    if (!router || typeof auth.createToken !== 'function') {
      throw new Error('Token page requires screepsmod-auth');
    }
    const authRoute = require('@screeps/backend/lib/game/api/auth');
    const requireSession = requirePlayerSession.bind(null, authRoute);
    const trustedProxy = process.env.SCREEPS_TOKEN_PAGE_TRUSTED_PROXY;
    router.use(page, (request, response, next) => {
      response.set({
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff'
      });
      if (!isSecureRequest(request, trustedProxy)) return jsonError(response, 426, 'https_required');
      return next();
    });

    router.get(page, (_request, response) => response.sendFile('index.html', { root: assets }));
    router.get(page + '/ui.js', (_request, response) => response.sendFile('ui.js', { root: assets }));
    router.get(page + '/ui.css', (_request, response) => response.sendFile('ui.css', { root: assets }));

    router.get(endpoint, requireSession, withErrorHandling(async (request, response) => {
      const records = await auth.getUserTokens(request.user._id);
      return response.json({ ok: 1, tokens: records.map(tokenView) });
    }));

    router.post(endpoint, requireSession, requireJson, withErrorHandling(async (request, response) => {
      const { profile, description } = request.body;
      const endpoints = profileEndpoints(profile);
      if (!endpoints || (description !== undefined && (typeof description !== 'string' || description.length > 80))) {
        return jsonError(response, 400, 'invalid_profile_or_description');
      }
      const token = await auth.createToken(request.user._id, {
        full: false,
        description: description?.trim() || null,
        endpoints
      });
      return response.json({ ok: 1, token });
    }));

    router.post(endpoint + '/revoke', requireSession, requireJson, withErrorHandling(async (request, response) => {
      if (typeof request.body.id !== 'string' || request.body.id.length > 100) {
        return jsonError(response, 400, 'invalid_token_id');
      }
      const records = await auth.getUserTokens(request.user._id);
      const record = records.find((item) => String(item._id) === request.body.id);
      if (!record) return jsonError(response, 404, 'token_not_found');
      await auth.deleteToken(request.user._id, record._id);
      return response.json({ ok: 1 });
    }));
  });
};
