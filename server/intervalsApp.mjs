/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import express from 'express';
import {
  extractIntervalsPerformanceEstimates,
  normalizeIntervalsCurveWindow,
} from '../src/game/intervalsParserCore.mjs';

const DEFAULT_PORT = Number(process.env.PORT) || 3000;
const INTERVALS_ORIGIN = 'https://intervals.icu';
export const REQUIRED_WORKOUT_SCOPES = [
  'ACTIVITY:WRITE',
  'SETTINGS:READ',
  'CALENDAR:READ',
  'LIBRARY:READ',
];
export const INTERVALS_OAUTH_SCOPES = REQUIRED_WORKOUT_SCOPES.join(',');
const SESSION_COOKIE_NAME = 'chasse_intervals_session';
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const OAUTH_STATE_FUTURE_SKEW_MS = 60 * 1000;
const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 30; // 30 days
const MAX_TRACKED_STATES = 1000;
const MAX_REVOKED_SESSIONS = 1000;
const MAX_FIT_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB

const HOST_HEADER_PATTERN = /^[a-z0-9.-]+(?::\d{1,5})?$/i;

// Warm-instance caches (all auth & OAuth state validation also works statelessly across serverless cold starts)
const sessionStore = new Map();
const consumedOAuthNonces = new Map();
const revokedSessionIds = new Map();
const fallbackEphemeralSecret = crypto.randomBytes(32);

export function getIntervalsConfig() {
  const clientId = (process.env.INTERVALS_CLIENT_ID || '').trim();
  const clientSecret = (process.env.INTERVALS_CLIENT_SECRET || '').trim();
  return {
    clientId,
    clientSecret,
    configured: Boolean(clientId && clientSecret),
  };
}

function getHeaderValue(req, name) {
  if (!req || !req.headers) return '';
  const raw = req.headers[name.toLowerCase()];
  if (Array.isArray(raw)) return String(raw[0] || '');
  return typeof raw === 'string' ? raw : '';
}

function sanitizeHostHeader(rawHost) {
  const first = String(rawHost || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (!first || first.length > 253) return null;
  if (!HOST_HEADER_PATTERN.test(first)) return null;
  return first;
}

export function getAppBaseUrl(req) {
  const configured = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      // Ignore malformed APP_URL
    }
  }

  const forwardedHost = sanitizeHostHeader(getHeaderValue(req, 'x-forwarded-host'));
  const directHost = sanitizeHostHeader(getHeaderValue(req, 'host'));
  const reqHost = forwardedHost || directHost;
  if (reqHost) {
    const forwardedProto = getHeaderValue(req, 'x-forwarded-proto')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const isLocalHost =
      reqHost.startsWith('localhost') ||
      reqHost.startsWith('127.0.0.1') ||
      reqHost.startsWith('[::1]');
    const proto =
      forwardedProto === 'http' || forwardedProto === 'https'
        ? forwardedProto
        : process.env.VERCEL || !isLocalHost
        ? 'https'
        : 'http';
    return `${proto}://${reqHost}`;
  }

  const vercelHost = sanitizeHostHeader(
    process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || ''
  );
  if (vercelHost) {
    return `https://${vercelHost}`;
  }

  return `http://localhost:${DEFAULT_PORT}`;
}

export function getCallbackUrl(req) {
  const explicit = (process.env.INTERVALS_REDIRECT_URI || '').trim();
  if (explicit) {
    try {
      const parsed = new URL(explicit);
      if (
        (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
        !parsed.username &&
        !parsed.password
      ) {
        parsed.hash = '';
        return parsed.toString().replace(/\/+$/, '');
      }
    } catch {
      // Fall back to request/APP_URL-derived callback if INTERVALS_REDIRECT_URI is malformed
    }
  }
  return `${getAppBaseUrl(req)}/auth/intervals/callback`;
}

function getSecretSeed() {
  return (
    (process.env.INTERVALS_SESSION_SECRET || '').trim() ||
    (process.env.INTERVALS_CLIENT_SECRET || '').trim()
  );
}

function getCookieEncryptionKey() {
  const seed = getSecretSeed();
  if (seed) {
    return crypto.createHash('sha256').update(`chasse-patate-intervals:${seed}`).digest();
  }
  return fallbackEphemeralSecret;
}

function getOAuthStateSigningKey() {
  const seed = getSecretSeed();
  if (seed) {
    return crypto.createHash('sha256').update(`chasse-patate-intervals-oauth-state:${seed}`).digest();
  }
  return fallbackEphemeralSecret;
}

function pruneTimestampMap(map, ttlMs, maxSize, now = Date.now()) {
  for (const [k, ts] of map.entries()) {
    if (now - ts > ttlMs) {
      map.delete(k);
    }
  }
  if (map.size > maxSize) {
    const excess = map.size - maxSize;
    let removed = 0;
    for (const k of map.keys()) {
      map.delete(k);
      removed++;
      if (removed >= excess) break;
    }
  }
}

/**
 * Stateless HMAC-SHA256 signed OAuth state token (`<nonce>.<timestampMs>.<sig>`).
 * Works across cold-started Vercel serverless Lambdas and cross-origin iframe popups.
 */
export function createOAuthStateToken(nowMs = Date.now()) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const payload = `${nonce}.${Math.floor(nowMs)}`;
  const sig = crypto
    .createHmac('sha256', getOAuthStateSigningKey())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyAndConsumeOAuthState(rawState, nowMs = Date.now()) {
  if (typeof rawState !== 'string') return false;
  const trimmed = rawState.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3) return false;
  const [nonce, tsStr, providedSig] = parts;
  if (!/^[a-f0-9]{32}$/i.test(nonce) || !/^\d{10,16}$/.test(tsStr) || !providedSig) {
    return false;
  }

  const ts = Number(tsStr);
  if (!Number.isFinite(ts)) return false;
  if (nowMs - ts > OAUTH_STATE_TTL_MS || ts - nowMs > OAUTH_STATE_FUTURE_SKEW_MS) {
    return false;
  }

  const expectedSig = crypto
    .createHmac('sha256', getOAuthStateSigningKey())
    .update(`${nonce}.${tsStr}`)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return false;
  }

  pruneTimestampMap(consumedOAuthNonces, OAUTH_STATE_TTL_MS, MAX_TRACKED_STATES, nowMs);
  if (consumedOAuthNonces.has(nonce)) {
    return false;
  }
  consumedOAuthNonces.set(nonce, nowMs);
  return true;
}

export function sealSessionCookie(session) {
  const key = getCookieEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify({
    st: session.sessionId,
    at: session.accessToken,
    sc: session.scope,
    ai: session.athlete.id,
    an: session.athlete.name,
    ca: session.createdAt,
  });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64url');
}

export function unsealSessionCookie(rawValue) {
  try {
    if (typeof rawValue !== 'string' || rawValue.length < 32) return null;
    const buf = Buffer.from(rawValue, 'base64url');
    if (buf.length < 29) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ciphertext = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', getCookieEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(decrypted);
    if (!parsed || !parsed.st || !parsed.at || !parsed.ai) return null;
    const createdAt = typeof parsed.ca === 'number' ? parsed.ca : Date.now();
    if (Date.now() - createdAt > SESSION_MAX_AGE_SEC * 1000) {
      return null;
    }
    return {
      sessionId: String(parsed.st),
      accessToken: String(parsed.at),
      scope: String(parsed.sc || INTERVALS_OAUTH_SCOPES),
      athlete: {
        id: String(parsed.ai),
        name: String(parsed.an || parsed.ai),
      },
      createdAt,
    };
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      out[key] = val;
    }
  }
  return out;
}

function isSecureContext(req) {
  const appUrl = getAppBaseUrl(req);
  if (appUrl.startsWith('https://')) return true;
  if (req && req.secure) return true;
  const proto = getHeaderValue(req, 'x-forwarded-proto').toLowerCase();
  return proto.includes('https');
}

function setSessionCookieHeader(res, req, value, maxAgeSec) {
  const secure = isSecureContext(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${value}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
  ];
  if (secure) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookieHeader(res, req) {
  setSessionCookieHeader(res, req, '', 0);
}

function revokeSession(session) {
  if (!session) return;
  sessionStore.delete(session.sessionId);
  pruneTimestampMap(revokedSessionIds, SESSION_MAX_AGE_SEC * 1000, MAX_REVOKED_SESSIONS);
  revokedSessionIds.set(session.sessionId, Date.now());
}

export function resolveSessionFromRequest(req) {
  const authHeader = getHeaderValue(req, 'authorization');
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    if (bearerToken) {
      if (sessionStore.has(bearerToken)) {
        const cached = sessionStore.get(bearerToken);
        if (cached && !revokedSessionIds.has(cached.sessionId)) {
          return cached;
        }
      }
      const unsealedBearer = unsealSessionCookie(bearerToken);
      if (unsealedBearer && !revokedSessionIds.has(unsealedBearer.sessionId)) {
        sessionStore.set(unsealedBearer.sessionId, unsealedBearer);
        return unsealedBearer;
      }
    }
  }

  const cookies = parseCookies(getHeaderValue(req, 'cookie'));
  const sealed = cookies[SESSION_COOKIE_NAME];
  if (!sealed) return null;

  const restored = unsealSessionCookie(sealed);
  if (!restored || revokedSessionIds.has(restored.sessionId)) return null;

  if (!sessionStore.has(restored.sessionId)) {
    sessionStore.set(restored.sessionId, restored);
  }
  return restored;
}

function verifyCsrfAndOrigin(req, res, next) {
  const requestedWith = getHeaderValue(req, 'x-requested-with');
  if (requestedWith !== 'ChassePatate') {
    res.status(403).json({ error: 'Missing required request verification header.' });
    return;
  }

  const origin = getHeaderValue(req, 'origin');
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const allowedHosts = new Set();
      try {
        allowedHosts.add(new URL(getAppBaseUrl(req)).host.toLowerCase());
      } catch {
        // Ignore malformed URL
      }
      const reqHost = sanitizeHostHeader(getHeaderValue(req, 'host'));
      if (reqHost) allowedHosts.add(reqHost);
      const fwdHost = sanitizeHostHeader(getHeaderValue(req, 'x-forwarded-host'));
      if (fwdHost) allowedHosts.add(fwdHost);
      const vercelHost = sanitizeHostHeader(process.env.VERCEL_URL || '');
      if (vercelHost) allowedHosts.add(vercelHost);
      const vercelProdHost = sanitizeHostHeader(process.env.VERCEL_PROJECT_PRODUCTION_URL || '');
      if (vercelProdHost) allowedHosts.add(vercelProdHost);
      allowedHosts.add(`localhost:${DEFAULT_PORT}`);
      allowedHosts.add(`127.0.0.1:${DEFAULT_PORT}`);

      if (!allowedHosts.has(originHost)) {
        res.status(403).json({ error: 'Cross-origin request rejected.' });
        return;
      }
    } catch {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }
  }

  next();
}

function escapeJsonForInlineScript(payload) {
  return JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function renderOAuthCallbackHtml(payload) {
  const safePayload = escapeJsonForInlineScript(payload);
  const heading =
    payload.type === 'INTERVALS_OAUTH_SUCCESS'
      ? 'Intervals.icu Connected'
      : 'Intervals.icu Sign-In Incomplete';
  const detail =
    payload.type === 'INTERVALS_OAUTH_SUCCESS'
      ? 'Returning to Chasse Patate... You can close this window if it stays open.'
      : 'Returning to Chasse Patate... You can close this window and try again.';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${heading}</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #0B0F1A;
      color: #E2E8F0;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      padding: 24px;
      text-align: center;
    }
    .box {
      max-width: 420px;
      background: #121824;
      border: 2px solid #2C3B59;
      padding: 24px;
    }
    h1 {
      margin: 0 0 10px 0;
      font-size: 16px;
      color: #FFD700;
      text-transform: uppercase;
      letter-spacing: 0.08em;
    }
    p {
      margin: 0;
      font-size: 13px;
      line-height: 1.5;
      color: #94A3B8;
    }
  </style>
</head>
<body>
  <div class="box">
    <h1>${heading}</h1>
    <p>${detail}</p>
  </div>
  <script>
    (function () {
      var message = ${safePayload};
      try {
        if (window.opener && !window.opener.closed) {
          var targetOrigin = window.location.origin && window.location.origin !== 'null'
            ? window.location.origin
            : '*';
          window.opener.postMessage(message, targetOrigin);
        }
      } catch (e) {}
      setTimeout(function () {
        try { window.close(); } catch (e) {}
      }, 200);
    })();
  </script>
</body>
</html>`;
}

function sanitizeFitFilename(raw) {
  const base = String(raw || 'chasse-patate-ride.fit')
    .replace(/[/\\]/g, '_')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 120);
  if (!base || base === '.fit') return 'chasse-patate-ride.fit';
  return base.toLowerCase().endsWith('.fit') ? base : `${base}.fit`;
}

function sanitizeTextParam(raw, maxLength) {
  return String(raw || '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .trim()
    .slice(0, maxLength);
}

async function fetchIntervalsJson(urlPath, accessToken) {
  const targetUrl = new URL(urlPath, INTERVALS_ORIGIN);
  if (targetUrl.origin !== INTERVALS_ORIGIN) {
    throw new Error('Blocked invalid upstream URL.');
  }

  const response = await fetch(targetUrl.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    return {
      status: response.status,
      ok: false,
      data: null,
      errorText: errText.slice(0, 300),
    };
  }

  const data = await response.json().catch(() => null);
  return { status: response.status, ok: true, data };
}

const CYCLING_WORKOUT_TYPES = new Set([
  'ride',
  'virtualride',
  'gravelride',
  'mountainbikeride',
  'ebikeride',
  'handcycle',
  'velomobile',
]);

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function formatUtcIsoDate(date) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function resolveDefaultCalendarDateRange(rawOldest, rawNewest, now = new Date()) {
  const defaultOldest = formatUtcIsoDate(now);
  const plus7 = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const defaultNewest = formatUtcIsoDate(plus7);
  const oldest =
    typeof rawOldest === 'string' && ISO_DATE_PATTERN.test(rawOldest.trim())
      ? rawOldest.trim()
      : defaultOldest;
  const newest =
    typeof rawNewest === 'string' && ISO_DATE_PATTERN.test(rawNewest.trim())
      ? rawNewest.trim()
      : defaultNewest;
  return { oldest, newest };
}

export function isCyclingWorkoutType(rawType, hasWorkoutDoc) {
  const normalized = String(rawType || '').trim().toLowerCase();
  if (!normalized) {
    return Boolean(hasWorkoutDoc);
  }
  return CYCLING_WORKOUT_TYPES.has(normalized);
}

export function buildWorkoutReauthResponse() {
  return {
    ok: false,
    needsReauth: true,
    requiredScopes: [...REQUIRED_WORKOUT_SCOPES],
    error: 'Reconnect Intervals.icu to grant Calendar and Library workout read access.',
  };
}

export function normalizeIntervalsCalendarEvents(rawEvents) {
  if (!Array.isArray(rawEvents)) return [];
  const out = [];
  for (const ev of rawEvents) {
    if (!ev || typeof ev !== 'object') continue;
    const workoutDoc =
      ev.workout_doc && typeof ev.workout_doc === 'object' ? ev.workout_doc : null;
    if (!isCyclingWorkoutType(ev.type, Boolean(workoutDoc))) continue;
    const hasDescription = typeof ev.description === 'string' && ev.description.trim().length > 0;
    if (!workoutDoc && !hasDescription) continue;

    out.push({
      id: ev.id !== undefined && ev.id !== null ? String(ev.id) : '',
      name: String(ev.name || 'Planned Workout'),
      start_date_local: String(ev.start_date_local || ''),
      description: typeof ev.description === 'string' ? ev.description : '',
      moving_time:
        typeof ev.moving_time === 'number' && Number.isFinite(ev.moving_time)
          ? ev.moving_time
          : null,
      icu_training_load:
        typeof ev.icu_training_load === 'number' && Number.isFinite(ev.icu_training_load)
          ? ev.icu_training_load
          : null,
      workout_doc: workoutDoc,
      type: String(ev.type || ''),
    });
  }
  return out;
}

export function normalizeIntervalsLibraryWorkout(raw, folderName) {
  if (!raw || typeof raw !== 'object') return null;
  const workoutDoc =
    raw.workout_doc && typeof raw.workout_doc === 'object' ? raw.workout_doc : null;
  if (!isCyclingWorkoutType(raw.type, Boolean(workoutDoc))) return null;
  return {
    id: raw.id !== undefined && raw.id !== null ? String(raw.id) : '',
    name: String(raw.name || 'Workout'),
    description: typeof raw.description === 'string' ? raw.description : '',
    moving_time:
      typeof raw.moving_time === 'number' && Number.isFinite(raw.moving_time)
        ? raw.moving_time
        : null,
    icu_training_load:
      typeof raw.icu_training_load === 'number' && Number.isFinite(raw.icu_training_load)
        ? raw.icu_training_load
        : null,
    workout_doc: workoutDoc,
    type: String(raw.type || ''),
    folder_id:
      raw.folder_id !== undefined && raw.folder_id !== null ? String(raw.folder_id) : null,
    ...(folderName ? { folder_name: folderName } : {}),
  };
}

export function groupIntervalsLibraryWorkouts(rawFolders, rawWorkouts) {
  const folderMap = new Map();
  if (Array.isArray(rawFolders)) {
    for (const f of rawFolders) {
      if (!f || typeof f !== 'object' || f.id === undefined || f.id === null) continue;
      const id = String(f.id);
      const name = String(f.name || 'Folder');
      const fType = String(f.type || 'FOLDER');
      const shared = Boolean(
        f.shared_with_count > 0 ||
          f.visibility === 'PUBLIC' ||
          fType === 'PLAN' ||
          (Array.isArray(f.shared_with) && f.shared_with.length > 0) ||
          f.owner_id
      );
      folderMap.set(id, {
        id,
        name,
        type: fType,
        shared,
        workouts: [],
      });
    }
  }

  const unfiled = {
    id: '__unfiled__',
    name: 'Unfiled',
    type: 'FOLDER',
    shared: false,
    workouts: [],
  };

  if (Array.isArray(rawWorkouts)) {
    for (const w of rawWorkouts) {
      const fid =
        w && typeof w === 'object' && w.folder_id !== undefined && w.folder_id !== null
          ? String(w.folder_id)
          : null;
      const bucket = fid && folderMap.has(fid) ? folderMap.get(fid) : unfiled;
      const normalized = normalizeIntervalsLibraryWorkout(w, bucket.name);
      if (normalized) {
        bucket.workouts.push(normalized);
      }
    }
  }

  const folders = [];
  for (const folder of folderMap.values()) {
    if (folder.workouts.length > 0) {
      folders.push(folder);
    }
  }
  if (unfiled.workouts.length > 0) {
    folders.push(unfiled);
  }
  return folders;
}

/**
 * Restores the original route path when Vercel rewrites `/api/intervals/*` or
 * `/auth/intervals/callback` to `/api/index?__route=...`.
 * Only accepts allowlisted Intervals routes to prevent arbitrary path rewriting.
 */
export function normalizeVercelRewrittenUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/api/index')) {
    return rawUrl;
  }
  const qIdx = rawUrl.indexOf('?');
  if (qIdx < 0) return rawUrl;

  const params = new URLSearchParams(rawUrl.slice(qIdx + 1));
  const targetRoute = (params.get('__route') || '').trim();
  const isAllowed =
    targetRoute === '/auth/intervals/callback' ||
    targetRoute === '/auth/intervals/callback/' ||
    targetRoute === '/auth/strava/callback' ||
    targetRoute === '/auth/strava/callback/' ||
    (targetRoute.startsWith('/api/intervals/') && !targetRoute.includes('..')) ||
    (targetRoute.startsWith('/api/strava/') && !targetRoute.includes('..'));

  if (!isAllowed) {
    return rawUrl;
  }

  params.delete('__route');
  const remainingQuery = params.toString();
  return remainingQuery ? `${targetRoute}?${remainingQuery}` : targetRoute;
}

function parseRawBinaryMiddleware(req, res, next) {
  if (Buffer.isBuffer(req.body)) {
    next();
    return;
  }
  if (req.body instanceof Uint8Array) {
    req.body = Buffer.from(req.body);
    next();
    return;
  }
  if (req.body instanceof ArrayBuffer) {
    req.body = Buffer.from(req.body);
    next();
    return;
  }
  express.raw({
    type: 'application/octet-stream',
    limit: MAX_FIT_UPLOAD_BYTES,
  })(req, res, next);
}

export function registerIntervalsRoutes(app) {
  app.use((req, res, next) => {
    req.url = normalizeVercelRewrittenUrl(req.url);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // 1. Intervals.icu connection & configuration status
  app.get('/api/intervals/status', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = getIntervalsConfig();
    const session = resolveSessionFromRequest(req);
    res.json({
      configured: cfg.configured,
      connected: Boolean(session),
      athlete: session ? session.athlete : null,
      scope: session ? session.scope : null,
      callbackUrl: getCallbackUrl(req),
    });
  });

  // 2. Generate Intervals.icu OAuth 2.0 authorization URL (opens directly in popup)
  app.get('/api/intervals/auth/url', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = getIntervalsConfig();
    const callbackUrl = getCallbackUrl(req);

    if (!cfg.configured) {
      res.status(503).json({
        configured: false,
        callbackUrl,
        error:
          'Intervals.icu OAuth is not configured on this server yet. Add INTERVALS_CLIENT_ID and INTERVALS_CLIENT_SECRET in environment settings.',
      });
      return;
    }

    const state = createOAuthStateToken();

    const authUrl = new URL('/oauth/authorize', INTERVALS_ORIGIN);
    authUrl.searchParams.set('client_id', cfg.clientId);
    authUrl.searchParams.set('redirect_uri', callbackUrl);
    authUrl.searchParams.set('scope', INTERVALS_OAUTH_SCOPES);
    authUrl.searchParams.set('state', state);

    res.json({
      url: authUrl.toString(),
      callbackUrl,
    });
  });

  // 3. Intervals.icu OAuth 2.0 callback (register both with and without trailing slash)
  app.get(['/auth/intervals/callback', '/auth/intervals/callback/'], async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');

    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
    if (oauthError) {
      const desc =
        typeof req.query.error_description === 'string' && req.query.error_description
          ? req.query.error_description
          : oauthError;
      res.status(200).send(
        renderOAuthCallbackHtml({
          type: 'INTERVALS_OAUTH_ERROR',
          error: `Intervals.icu authorization declined: ${desc}`,
        })
      );
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';

    if (!verifyAndConsumeOAuthState(state)) {
      res.status(400).send(
        renderOAuthCallbackHtml({
          type: 'INTERVALS_OAUTH_ERROR',
          error: 'OAuth sign-in state expired or was invalid. Please try connecting again.',
        })
      );
      return;
    }

    if (!code) {
      res.status(400).send(
        renderOAuthCallbackHtml({
          type: 'INTERVALS_OAUTH_ERROR',
          error: 'Intervals.icu did not return an authorization code.',
        })
      );
      return;
    }

    const cfg = getIntervalsConfig();
    if (!cfg.configured) {
      res.status(503).send(
        renderOAuthCallbackHtml({
          type: 'INTERVALS_OAUTH_ERROR',
          error: 'Intervals.icu OAuth credentials are not configured on the server.',
        })
      );
      return;
    }

    try {
      const tokenBody = new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code,
      });

      const tokenRes = await fetch(`${INTERVALS_ORIGIN}/api/oauth/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: tokenBody.toString(),
      });

      if (!tokenRes.ok) {
        const errBody = await tokenRes.text().catch(() => '');
        console.error(
          '[Intervals OAuth] Token exchange failed:',
          tokenRes.status,
          errBody.slice(0, 200)
        );
        res.status(502).send(
          renderOAuthCallbackHtml({
            type: 'INTERVALS_OAUTH_ERROR',
            error:
              'Could not complete Intervals.icu token exchange. Check OAuth client credentials and redirect URI.',
          })
        );
        return;
      }

      const tokenJson = await tokenRes.json().catch(() => null);

      if (!tokenJson?.access_token || !tokenJson.athlete?.id) {
        res.status(502).send(
          renderOAuthCallbackHtml({
            type: 'INTERVALS_OAUTH_ERROR',
            error: 'Intervals.icu returned an incomplete sign-in response.',
          })
        );
        return;
      }

      const athlete = {
        id: String(tokenJson.athlete.id),
        name: String(tokenJson.athlete.name || `Athlete ${tokenJson.athlete.id}`),
      };

      const sessionId = crypto.randomBytes(24).toString('hex');
      const session = {
        sessionId,
        accessToken: tokenJson.access_token,
        scope: String(tokenJson.scope || INTERVALS_OAUTH_SCOPES),
        athlete,
        createdAt: Date.now(),
      };

      const sealedToken = sealSessionCookie(session);
      sessionStore.set(sessionId, session);
      setSessionCookieHeader(res, req, sealedToken, SESSION_MAX_AGE_SEC);

      res.status(200).send(
        renderOAuthCallbackHtml({
          type: 'INTERVALS_OAUTH_SUCCESS',
          sessionToken: sealedToken,
          athlete,
        })
      );
    } catch (err) {
      console.error('[Intervals OAuth] Callback exception:', err);
      res.status(500).send(
        renderOAuthCallbackHtml({
          type: 'INTERVALS_OAUTH_ERROR',
          error: 'Unexpected network error while connecting to Intervals.icu.',
        })
      );
    }
  });

  // 4. Disconnect Intervals.icu session
  app.post('/api/intervals/disconnect', verifyCsrfAndOrigin, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = resolveSessionFromRequest(req);
    if (session) {
      revokeSession(session);
    }
    clearSessionCookieHeader(res, req);
    res.json({ ok: true, connected: false });
  });

  // 5. Pull performance-derived estimated FTP (eFTP), estimated W', and estimated Pmax
  app.get('/api/intervals/estimates', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = resolveSessionFromRequest(req);
    if (!session) {
      res.status(401).json({
        error: 'Not connected to Intervals.icu. Please connect your account first.',
        reconnectRequired: true,
      });
      return;
    }

    const window = normalizeIntervalsCurveWindow(req.query.window);
    const athleteId = encodeURIComponent(session.athlete.id);

    try {
      const [curvesResult, mmpResult] = await Promise.all([
        fetchIntervalsJson(
          `/api/v1/athlete/${athleteId}/power-curves.json?type=Ride&curves=${encodeURIComponent(window)}`,
          session.accessToken
        ),
        fetchIntervalsJson(
          `/api/v1/athlete/${athleteId}/mmp-model?type=Ride`,
          session.accessToken
        ),
      ]);

      if (curvesResult.status === 401 || curvesResult.status === 403) {
        revokeSession(session);
        clearSessionCookieHeader(res, req);
        res.status(401).json({
          error: 'Your Intervals.icu authorization expired or was revoked. Please reconnect.',
          reconnectRequired: true,
        });
        return;
      }

      let athletePayload = null;
      const initialEstimate = extractIntervalsPerformanceEstimates({
        window,
        powerCurvesPayload: curvesResult.ok ? curvesResult.data : null,
        mmpModelPayload: mmpResult.ok ? mmpResult.data : null,
      });

      if (
        initialEstimate.eFtpWatts === null ||
        initialEstimate.wPrimeJoules === null ||
        initialEstimate.pMaxWatts === null
      ) {
        const athleteResult = await fetchIntervalsJson(
          `/api/v1/athlete/${athleteId}`,
          session.accessToken
        );
        if (athleteResult.ok) {
          athletePayload = athleteResult.data;
        }
      }

      const finalEstimate =
        athletePayload !== null
          ? extractIntervalsPerformanceEstimates({
              window,
              powerCurvesPayload: curvesResult.ok ? curvesResult.data : null,
              mmpModelPayload: mmpResult.ok ? mmpResult.data : null,
              athletePayload,
            })
          : initialEstimate;

      res.json({
        athlete: session.athlete,
        ...finalEstimate,
      });
    } catch (err) {
      console.error('[Intervals Estimates] Failed:', err);
      res.status(502).json({
        error: 'Unable to reach Intervals.icu right now. Please try again in a moment.',
      });
    }
  });

  // 6. Upload a binary Garmin .FIT file to Intervals.icu
  app.post(
    '/api/intervals/upload',
    verifyCsrfAndOrigin,
    parseRawBinaryMiddleware,
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const session = resolveSessionFromRequest(req);
      if (!session) {
        res.status(401).json({
          error: 'Not connected to Intervals.icu. Connect your account to upload this ride.',
          reconnectRequired: true,
        });
        return;
      }

      const rawBody = req.body;
      if (!Buffer.isBuffer(rawBody) || rawBody.length < 14) {
        res.status(400).json({ error: 'Invalid or empty FIT file payload.' });
        return;
      }

      // Verify canonical Garmin FIT header signature (".FIT" at byte offset 8..11)
      const signature = rawBody.subarray(8, 12).toString('ascii');
      if (signature !== '.FIT') {
        res.status(400).json({ error: 'Uploaded file does not have a valid Garmin FIT header.' });
        return;
      }

      const filename = sanitizeFitFilename(req.query.filename);
      const activityName = sanitizeTextParam(req.query.name, 140);
      const description = sanitizeTextParam(req.query.description, 400);
      const externalId = sanitizeTextParam(req.query.externalId, 120);

      const athleteId = encodeURIComponent(session.athlete.id);
      const uploadUrl = new URL(`/api/v1/athlete/${athleteId}/activities`, INTERVALS_ORIGIN);
      if (activityName) uploadUrl.searchParams.set('name', activityName);
      if (description) uploadUrl.searchParams.set('description', description);
      if (externalId) uploadUrl.searchParams.set('external_id', externalId);

      try {
        const formData = new FormData();
        const bytesCopy = new Uint8Array(rawBody.byteLength);
        bytesCopy.set(rawBody);
        const fitBlob = new Blob([bytesCopy.buffer], { type: 'application/octet-stream' });
        formData.append('file', fitBlob, filename);

        const upstream = await fetch(uploadUrl.toString(), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session.accessToken}`,
            Accept: 'application/json',
          },
          body: formData,
        });

        if (upstream.status === 401 || upstream.status === 403) {
          revokeSession(session);
          clearSessionCookieHeader(res, req);
          res.status(401).json({
            error: 'Intervals.icu authorization expired or lacks upload scope. Please reconnect.',
            reconnectRequired: true,
          });
          return;
        }

        const responseText = await upstream.text().catch(() => '');
        let parsed = null;
        try {
          parsed = responseText ? JSON.parse(responseText) : null;
        } catch {
          parsed = null;
        }

        if (!upstream.ok) {
          const upstreamMsg =
            (parsed && typeof parsed.error === 'string' && parsed.error) ||
            (parsed && typeof parsed.message === 'string' && parsed.message) ||
            responseText.slice(0, 200) ||
            `HTTP ${upstream.status}`;
          res
            .status(upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502)
            .json({
              error: `Intervals.icu upload failed: ${upstreamMsg}`,
            });
          return;
        }

        const activityId =
          parsed && (typeof parsed.id === 'string' || typeof parsed.id === 'number')
            ? String(parsed.id)
            : parsed &&
              Array.isArray(parsed.activities) &&
              parsed.activities[0] &&
              typeof parsed.activities[0].id !== 'undefined'
            ? String(parsed.activities[0].id)
            : null;

        const activityUrl = activityId
          ? `${INTERVALS_ORIGIN}/activities/${encodeURIComponent(activityId)}`
          : `${INTERVALS_ORIGIN}/`;

        res.json({
          ok: true,
          activityId,
          activityUrl,
          name:
            (parsed && typeof parsed.name === 'string' && parsed.name) ||
            activityName ||
            filename,
        });
      } catch (err) {
        console.error('[Intervals Upload] Exception:', err);
        res.status(502).json({
          error:
            'Network error while uploading FIT file to Intervals.icu. Your local backup is safe—retry anytime.',
        });
      }
    }
  );

  // 7. Read-only Intervals.icu planned workout calendar (defaults today -> +7 days)
  app.get('/api/intervals/workouts/calendar', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = resolveSessionFromRequest(req);
    if (!session) {
      res.status(401).json({
        ok: false,
        error: 'Not connected to Intervals.icu. Please connect your account first.',
        reconnectRequired: true,
      });
      return;
    }

    const { oldest, newest } = resolveDefaultCalendarDateRange(req.query.oldest, req.query.newest);
    try {
      const upstream = await fetchIntervalsJson(
        `/api/v1/athlete/0/events?oldest=${encodeURIComponent(oldest)}&newest=${encodeURIComponent(newest)}&category=WORKOUT&resolve=true`,
        session.accessToken
      );

      // Do NOT revoke/clear the session cookie so existing FIT upload sessions keep working.
      if (upstream.status === 401 || upstream.status === 403) {
        res.status(403).json(buildWorkoutReauthResponse());
        return;
      }

      if (!upstream.ok) {
        res
          .status(upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502)
          .json({
            ok: false,
            needsReauth: false,
            error: `Could not load planned workouts from Intervals.icu (HTTP ${upstream.status}).`,
          });
        return;
      }

      res.json({
        ok: true,
        oldest,
        newest,
        events: normalizeIntervalsCalendarEvents(upstream.data),
      });
    } catch (err) {
      console.error('[Intervals Calendar Workouts] Failed:', err);
      res.status(502).json({
        ok: false,
        needsReauth: false,
        error: 'Unable to reach Intervals.icu right now. Please try again in a moment.',
      });
    }
  });

  // 8. Read-only Intervals.icu workout library grouped by personal/shared/plan folders
  app.get('/api/intervals/workouts/library', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = resolveSessionFromRequest(req);
    if (!session) {
      res.status(401).json({
        ok: false,
        error: 'Not connected to Intervals.icu. Please connect your account first.',
        reconnectRequired: true,
      });
      return;
    }

    try {
      const [foldersRes, workoutsRes] = await Promise.all([
        fetchIntervalsJson('/api/v1/athlete/0/folders', session.accessToken),
        fetchIntervalsJson('/api/v1/athlete/0/workouts', session.accessToken),
      ]);

      if (
        foldersRes.status === 401 ||
        foldersRes.status === 403 ||
        workoutsRes.status === 401 ||
        workoutsRes.status === 403
      ) {
        res.status(403).json(buildWorkoutReauthResponse());
        return;
      }

      if (!workoutsRes.ok) {
        res
          .status(workoutsRes.status >= 400 && workoutsRes.status < 500 ? workoutsRes.status : 502)
          .json({
            ok: false,
            needsReauth: false,
            error: `Could not load workout library from Intervals.icu (HTTP ${workoutsRes.status}).`,
          });
        return;
      }

      const rawFolders = foldersRes.ok && Array.isArray(foldersRes.data) ? foldersRes.data : [];
      const folders = groupIntervalsLibraryWorkouts(rawFolders, workoutsRes.data);
      res.json({ ok: true, folders });
    } catch (err) {
      console.error('[Intervals Library Workouts] Failed:', err);
      res.status(502).json({
        ok: false,
        needsReauth: false,
        error: 'Unable to reach Intervals.icu right now. Please try again in a moment.',
      });
    }
  });

  // 9. Read-only single library workout lookup (loads full workout_doc on demand)
  app.get('/api/intervals/workouts/library/:id', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = resolveSessionFromRequest(req);
    if (!session) {
      res.status(401).json({
        ok: false,
        error: 'Not connected to Intervals.icu. Please connect your account first.',
        reconnectRequired: true,
      });
      return;
    }

    const workoutId = String(req.params.id || '').trim();
    if (!workoutId || !/^[a-zA-Z0-9_-]{1,64}$/.test(workoutId)) {
      res.status(400).json({ ok: false, needsReauth: false, error: 'Invalid workout ID.' });
      return;
    }

    try {
      const upstream = await fetchIntervalsJson(
        `/api/v1/athlete/0/workouts/${encodeURIComponent(workoutId)}`,
        session.accessToken
      );

      if (upstream.status === 401 || upstream.status === 403) {
        res.status(403).json(buildWorkoutReauthResponse());
        return;
      }

      if (!upstream.ok) {
        res
          .status(upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502)
          .json({
            ok: false,
            needsReauth: false,
            error: `Could not load workout ${workoutId} from Intervals.icu (HTTP ${upstream.status}).`,
          });
        return;
      }

      const normalized = normalizeIntervalsLibraryWorkout(upstream.data);
      if (!normalized) {
        res.status(404).json({
          ok: false,
          needsReauth: false,
          error: 'Workout not found or is not a cycling workout.',
        });
        return;
      }

      res.json({ ok: true, workout: normalized });
    } catch (err) {
      console.error('[Intervals Library Workout Detail] Failed:', err);
      res.status(502).json({
        ok: false,
        needsReauth: false,
        error: 'Unable to reach Intervals.icu right now. Please try again in a moment.',
      });
    }
  });

  // Express error handler (including payload too large)
  app.use((err, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status =
      typeof err === 'object' && err !== null && typeof err.status === 'number' ? err.status : 500;
    if (status === 413) {
      res.status(413).json({ error: 'FIT file exceeds the 15 MB upload size limit.' });
      return;
    }
    res.status(status).json({ error: 'Unexpected server error.' });
  });
}

export function createIntervalsApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  registerIntervalsRoutes(app);
  return app;
}
