/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import express from 'express';
import { getAppBaseUrl, normalizeVercelRewrittenUrl } from './intervalsApp.mjs';

const DEFAULT_PORT = Number(process.env.PORT) || 3000;
const STRAVA_WWW_ORIGIN = 'https://www.strava.com';
const STRAVA_API_BASE = 'https://www.strava.com/api/v3';
const STRAVA_OAUTH_SCOPES = 'activity:write';
const SESSION_COOKIE_NAME = 'chasse_strava_session';
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const OAUTH_STATE_FUTURE_SKEW_MS = 60 * 1000;
const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 30; // 30 days
const TOKEN_REFRESH_WINDOW_SEC = 300; // Refresh within 5 minutes of expiry
const MAX_TRACKED_STATES = 1000;
const MAX_REVOKED_SESSIONS = 1000;
const MAX_FIT_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB

const HOST_HEADER_PATTERN = /^[a-z0-9.-]+(?::\d{1,5})?$/i;
const UPLOAD_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

const sessionStore = new Map();
const consumedOAuthNonces = new Map();
const revokedSessionIds = new Map();
const fallbackEphemeralSecret = crypto.randomBytes(32);

export function getStravaConfig() {
  const clientId = (process.env.STRAVA_CLIENT_ID || '').trim();
  const clientSecret = (process.env.STRAVA_CLIENT_SECRET || '').trim();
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

export function getStravaCallbackUrl(req) {
  const explicit = (process.env.STRAVA_REDIRECT_URI || '').trim();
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
      // Fall back to request/APP_URL-derived callback
    }
  }
  return `${getAppBaseUrl(req)}/auth/strava/callback`;
}

function getSecretSeed() {
  return (
    (process.env.STRAVA_SESSION_SECRET || '').trim() ||
    (process.env.STRAVA_CLIENT_SECRET || '').trim()
  );
}

function getCookieEncryptionKey() {
  const seed = getSecretSeed();
  if (seed) {
    return crypto.createHash('sha256').update(`chasse-patate-strava:${seed}`).digest();
  }
  return fallbackEphemeralSecret;
}

function getOAuthStateSigningKey() {
  const seed = getSecretSeed();
  if (seed) {
    return crypto.createHash('sha256').update(`chasse-patate-strava-oauth-state:${seed}`).digest();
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

export function createStravaOAuthStateToken(nowMs = Date.now()) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const payload = `${nonce}.${Math.floor(nowMs)}`;
  const sig = crypto
    .createHmac('sha256', getOAuthStateSigningKey())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyAndConsumeStravaOAuthState(rawState, nowMs = Date.now()) {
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

export function sealStravaSessionCookie(session) {
  const key = getCookieEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify({
    st: session.sessionId,
    at: session.accessToken,
    rt: session.refreshToken,
    ea: session.expiresAt,
    sc: session.scope,
    ai: session.athlete.id,
    an: session.athlete.name,
    ca: session.createdAt,
  });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64url');
}

export function unsealStravaSessionCookie(rawValue) {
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
      refreshToken: typeof parsed.rt === 'string' ? parsed.rt : '',
      expiresAt: typeof parsed.ea === 'number' && Number.isFinite(parsed.ea) ? parsed.ea : 0,
      scope: String(parsed.sc || STRAVA_OAUTH_SCOPES),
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

export function resolveStravaSessionFromRequest(req) {
  const authHeader = getHeaderValue(req, 'authorization');
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    if (bearerToken) {
      const unsealedBearer = unsealStravaSessionCookie(bearerToken);
      if (unsealedBearer && !revokedSessionIds.has(unsealedBearer.sessionId)) {
        const cached = sessionStore.get(unsealedBearer.sessionId);
        if (cached && cached.expiresAt >= unsealedBearer.expiresAt) {
          return cached;
        }
        sessionStore.set(unsealedBearer.sessionId, unsealedBearer);
        return unsealedBearer;
      }
    }
  }

  const cookies = parseCookies(getHeaderValue(req, 'cookie'));
  const sealed = cookies[SESSION_COOKIE_NAME];
  if (!sealed) return null;

  const restored = unsealStravaSessionCookie(sealed);
  if (!restored || revokedSessionIds.has(restored.sessionId)) return null;

  const cached = sessionStore.get(restored.sessionId);
  if (cached && cached.expiresAt >= restored.expiresAt) {
    return cached;
  }
  sessionStore.set(restored.sessionId, restored);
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
    payload.type === 'STRAVA_OAUTH_SUCCESS'
      ? 'Strava Connected'
      : 'Strava Sign-In Incomplete';
  const detail =
    payload.type === 'STRAVA_OAUTH_SUCCESS'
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
      color: #FC4C02;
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

function formatStravaAthlete(rawAthlete) {
  if (!rawAthlete || typeof rawAthlete !== 'object') {
    return null;
  }
  const id = rawAthlete.id != null ? String(rawAthlete.id) : '';
  if (!id) return null;
  const fullName = [rawAthlete.firstname, rawAthlete.lastname]
    .filter((part) => typeof part === 'string' && part.trim().length > 0)
    .join(' ')
    .trim();
  const name =
    fullName ||
    (typeof rawAthlete.username === 'string' && rawAthlete.username.trim()) ||
    `Athlete ${id}`;
  return { id, name };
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

async function exchangeStravaAuthorizationCode(cfg, code) {
  const tokenRes = await fetch(`${STRAVA_API_BASE}/oauth/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      grant_type: 'authorization_code',
    }).toString(),
  });

  const tokenJson = await tokenRes.json().catch(() => null);
  return { ok: tokenRes.ok, status: tokenRes.status, data: tokenJson };
}

async function ensureValidStravaSession(session, res, req) {
  const nowSec = Math.floor(Date.now() / 1000);
  if (
    !session.refreshToken ||
    (session.expiresAt > 0 && session.expiresAt - nowSec > TOKEN_REFRESH_WINDOW_SEC)
  ) {
    return { session, refreshedSessionToken: null, authExpired: false };
  }

  const cfg = getStravaConfig();
  if (!cfg.configured) {
    return { session, refreshedSessionToken: null, authExpired: false };
  }

  const refreshRes = await fetch(`${STRAVA_API_BASE}/oauth/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: session.refreshToken,
    }).toString(),
  });

  if (refreshRes.status === 400 || refreshRes.status === 401) {
    revokeSession(session);
    clearSessionCookieHeader(res, req);
    return { session: null, refreshedSessionToken: null, authExpired: true };
  }

  const refreshJson = await refreshRes.json().catch(() => null);
  if (!refreshRes.ok || !refreshJson?.access_token) {
    throw new Error('Could not refresh Strava access token.');
  }

  const updatedSession = {
    ...session,
    accessToken: String(refreshJson.access_token),
    refreshToken: String(refreshJson.refresh_token || session.refreshToken),
    expiresAt:
      typeof refreshJson.expires_at === 'number' && Number.isFinite(refreshJson.expires_at)
        ? refreshJson.expires_at
        : nowSec + Number(refreshJson.expires_in || 21600),
  };

  const sealed = sealStravaSessionCookie(updatedSession);
  sessionStore.set(updatedSession.sessionId, updatedSession);
  setSessionCookieHeader(res, req, sealed, SESSION_MAX_AGE_SEC);

  return { session: updatedSession, refreshedSessionToken: sealed, authExpired: false };
}

function formatStravaUploadError(rawError) {
  const errText = sanitizeTextParam(rawError || '', 300);
  if (!errText) return null;
  const isDuplicate = errText.toLowerCase().includes('duplicate');
  return {
    message: isDuplicate
      ? `Duplicate activity detected on Strava (${errText}).`
      : errText,
    isDuplicate,
  };
}

export function registerStravaRoutes(app) {
  app.use((req, res, next) => {
    req.url = normalizeVercelRewrittenUrl(req.url);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // 1. Strava connection & configuration status
  app.get('/api/strava/status', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = getStravaConfig();
    const session = resolveStravaSessionFromRequest(req);
    res.json({
      configured: cfg.configured,
      connected: Boolean(session),
      athlete: session ? session.athlete : null,
      scope: session ? session.scope : null,
      callbackUrl: getStravaCallbackUrl(req),
    });
  });

  // 2. Generate Strava OAuth 2.0 authorization URL
  app.get('/api/strava/auth/url', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = getStravaConfig();
    const callbackUrl = getStravaCallbackUrl(req);

    if (!cfg.configured) {
      res.status(503).json({
        configured: false,
        callbackUrl,
        error:
          'Strava OAuth is not configured on this server yet. Add STRAVA_CLIENT_ID and STRAVA_CLIENT_SECRET in environment settings.',
      });
      return;
    }

    const state = createStravaOAuthStateToken();
    const authUrl = new URL('/oauth/authorize', STRAVA_WWW_ORIGIN);
    authUrl.searchParams.set('client_id', cfg.clientId);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('redirect_uri', callbackUrl);
    authUrl.searchParams.set('approval_prompt', 'force');
    authUrl.searchParams.set('scope', STRAVA_OAUTH_SCOPES);
    authUrl.searchParams.set('state', state);

    res.json({
      url: authUrl.toString(),
      callbackUrl,
    });
  });

  // 3. Strava OAuth 2.0 callback
  app.get(
    [
      '/auth/strava/callback',
      '/auth/strava/callback/',
      '/api/strava/callback',
      '/api/strava/callback/',
    ],
    async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');

    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
    if (oauthError) {
      res.status(200).send(
        renderOAuthCallbackHtml({
          type: 'STRAVA_OAUTH_ERROR',
          error: `Strava authorization declined: ${sanitizeTextParam(oauthError, 120)}`,
        })
      );
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    const grantedScope = typeof req.query.scope === 'string' ? req.query.scope.trim() : STRAVA_OAUTH_SCOPES;

    if (!verifyAndConsumeStravaOAuthState(state)) {
      res.status(400).send(
        renderOAuthCallbackHtml({
          type: 'STRAVA_OAUTH_ERROR',
          error: 'Strava OAuth sign-in state expired or was invalid. Please try connecting again.',
        })
      );
      return;
    }

    if (!code) {
      res.status(400).send(
        renderOAuthCallbackHtml({
          type: 'STRAVA_OAUTH_ERROR',
          error: 'Strava did not return an authorization code.',
        })
      );
      return;
    }

    const cfg = getStravaConfig();
    if (!cfg.configured) {
      res.status(503).send(
        renderOAuthCallbackHtml({
          type: 'STRAVA_OAUTH_ERROR',
          error: 'Strava OAuth credentials are not configured on the server.',
        })
      );
      return;
    }

    try {
      const exchanged = await exchangeStravaAuthorizationCode(cfg, code);
      const athlete = formatStravaAthlete(exchanged.data?.athlete);

      if (!exchanged.ok || !exchanged.data?.access_token || !athlete) {
        res.status(502).send(
          renderOAuthCallbackHtml({
            type: 'STRAVA_OAUTH_ERROR',
            error: 'Could not complete Strava token exchange. Check OAuth credentials and Authorization Callback Domain.',
          })
        );
        return;
      }

      const sessionId = crypto.randomBytes(24).toString('hex');
      const session = {
        sessionId,
        accessToken: String(exchanged.data.access_token),
        refreshToken: String(exchanged.data.refresh_token || ''),
        expiresAt:
          typeof exchanged.data.expires_at === 'number' && Number.isFinite(exchanged.data.expires_at)
            ? exchanged.data.expires_at
            : Math.floor(Date.now() / 1000) + Number(exchanged.data.expires_in || 21600),
        scope: grantedScope,
        athlete,
        createdAt: Date.now(),
      };

      const sealedToken = sealStravaSessionCookie(session);
      sessionStore.set(sessionId, session);
      setSessionCookieHeader(res, req, sealedToken, SESSION_MAX_AGE_SEC);

      res.status(200).send(
        renderOAuthCallbackHtml({
          type: 'STRAVA_OAUTH_SUCCESS',
          sessionToken: sealedToken,
          athlete,
        })
      );
    } catch (err) {
      console.error('[Strava OAuth] Callback exception:', err);
      res.status(500).send(
        renderOAuthCallbackHtml({
          type: 'STRAVA_OAUTH_ERROR',
          error: 'Unexpected network error while connecting to Strava.',
        })
      );
    }
  });

  // 4. Fallback code exchange for direct ?code= redirects
  app.post(
    '/api/strava/auth/exchange',
    verifyCsrfAndOrigin,
    express.json({ limit: '16kb' }),
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const cfg = getStravaConfig();
      if (!cfg.configured) {
        res.status(503).json({
          error: 'Strava OAuth credentials are not configured on the server.',
        });
        return;
      }

      const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
      if (!code || code.length > 256) {
        res.status(400).json({ error: 'Missing or invalid Strava authorization code.' });
        return;
      }

      try {
        const exchanged = await exchangeStravaAuthorizationCode(cfg, code);
        const athlete = formatStravaAthlete(exchanged.data?.athlete);
        if (!exchanged.ok || !exchanged.data?.access_token || !athlete) {
          res.status(502).json({
            error: 'Could not exchange Strava authorization code. Please try connecting again.',
          });
          return;
        }

        const sessionId = crypto.randomBytes(24).toString('hex');
        const session = {
          sessionId,
          accessToken: String(exchanged.data.access_token),
          refreshToken: String(exchanged.data.refresh_token || ''),
          expiresAt:
            typeof exchanged.data.expires_at === 'number' && Number.isFinite(exchanged.data.expires_at)
              ? exchanged.data.expires_at
              : Math.floor(Date.now() / 1000) + Number(exchanged.data.expires_in || 21600),
          scope: STRAVA_OAUTH_SCOPES,
          athlete,
          createdAt: Date.now(),
        };

        const sealedToken = sealStravaSessionCookie(session);
        sessionStore.set(sessionId, session);
        setSessionCookieHeader(res, req, sealedToken, SESSION_MAX_AGE_SEC);

        res.json({
          ok: true,
          sessionToken: sealedToken,
          athlete,
        });
      } catch (err) {
        console.error('[Strava OAuth] Code exchange exception:', err);
        res.status(502).json({ error: 'Network error while completing Strava sign-in.' });
      }
    }
  );

  // 5. Disconnect Strava session
  app.post('/api/strava/disconnect', verifyCsrfAndOrigin, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = resolveStravaSessionFromRequest(req);
    if (session) {
      revokeSession(session);
    }
    clearSessionCookieHeader(res, req);
    res.json({ ok: true, connected: false });
  });

  // 6. Upload a binary Garmin .FIT file to Strava as VirtualRide (without trainer=1)
  app.post(
    '/api/strava/upload',
    verifyCsrfAndOrigin,
    parseRawBinaryMiddleware,
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const existingSession = resolveStravaSessionFromRequest(req);
      if (!existingSession) {
        res.status(401).json({
          error: 'Not connected to Strava. Connect your account to upload this ride.',
          reconnectRequired: true,
        });
        return;
      }

      const rawBody = req.body;
      if (!Buffer.isBuffer(rawBody) || rawBody.length < 14) {
        res.status(400).json({ error: 'Invalid or empty FIT file payload.' });
        return;
      }

      const signature = rawBody.subarray(8, 12).toString('ascii');
      if (signature !== '.FIT') {
        res.status(400).json({ error: 'Uploaded file does not have a valid Garmin FIT header.' });
        return;
      }

      let validSession;
      let refreshedSessionToken = null;
      try {
        const refreshed = await ensureValidStravaSession(existingSession, res, req);
        if (refreshed.authExpired || !refreshed.session) {
          res.status(401).json({
            error: 'Strava authorization expired. Please reconnect your Strava account.',
            reconnectRequired: true,
          });
          return;
        }
        validSession = refreshed.session;
        refreshedSessionToken = refreshed.refreshedSessionToken;
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Failed to refresh Strava authorization.',
        });
        return;
      }

      const filename = sanitizeFitFilename(req.query.filename);
      const activityName = sanitizeTextParam(req.query.name, 140);
      const description = sanitizeTextParam(req.query.description, 400);
      const externalId =
        sanitizeTextParam(req.query.externalId, 120) || `chasse-patate-${Date.now()}.fit`;

      try {
        const formData = new FormData();
        const bytesCopy = new Uint8Array(rawBody.byteLength);
        bytesCopy.set(rawBody);
        const fitBlob = new Blob([bytesCopy.buffer], { type: 'application/octet-stream' });

        formData.append('file', fitBlob, filename);
        formData.append('data_type', 'fit');
        formData.append('sport_type', 'VirtualRide');
        if (activityName) formData.append('name', activityName);
        if (description) formData.append('description', description);
        formData.append('external_id', externalId);

        const upstream = await fetch(`${STRAVA_API_BASE}/uploads`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${validSession.accessToken}`,
            Accept: 'application/json',
          },
          body: formData,
        });

        if (upstream.status === 401 || upstream.status === 403) {
          revokeSession(validSession);
          clearSessionCookieHeader(res, req);
          res.status(401).json({
            error: 'Strava authorization expired or lacks upload scope. Please reconnect.',
            reconnectRequired: true,
          });
          return;
        }

        const parsed = await upstream.json().catch(() => null);
        if (!upstream.ok) {
          const formattedErr = formatStravaUploadError(
            parsed?.error || parsed?.message || `HTTP ${upstream.status}`
          );
          res
            .status(upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502)
            .json({
              error: `Strava upload failed: ${formattedErr?.message || `HTTP ${upstream.status}`}`,
              isDuplicate: Boolean(formattedErr?.isDuplicate),
            });
          return;
        }

        const idStr =
          typeof parsed?.id_str === 'string' && parsed.id_str
            ? parsed.id_str
            : parsed?.id != null
            ? String(parsed.id)
            : null;
        const activityId = parsed?.activity_id != null ? String(parsed.activity_id) : null;
        const errInfo = formatStravaUploadError(parsed?.error);

        if (errInfo) {
          res.status(422).json({
            error: errInfo.message,
            isDuplicate: errInfo.isDuplicate,
            idStr,
            refreshedSessionToken,
          });
          return;
        }

        res.json({
          ok: true,
          idStr,
          status:
            typeof parsed?.status === 'string'
              ? parsed.status
              : 'Your activity is still being processed.',
          activityId,
          activityUrl: activityId
            ? `${STRAVA_WWW_ORIGIN}/activities/${encodeURIComponent(activityId)}`
            : null,
          name: activityName || filename,
          refreshedSessionToken,
        });
      } catch (err) {
        console.error('[Strava Upload] Exception:', err);
        res.status(502).json({
          error: 'Network error while uploading FIT file to Strava. Your local backup is safe—retry anytime.',
        });
      }
    }
  );

  // 7. Poll Strava upload status by id_str
  app.get('/api/strava/uploads/:idStr', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const existingSession = resolveStravaSessionFromRequest(req);
    if (!existingSession) {
      res.status(401).json({
        error: 'Not connected to Strava.',
        reconnectRequired: true,
      });
      return;
    }

    const idStr = typeof req.params.idStr === 'string' ? req.params.idStr.trim() : '';
    if (!UPLOAD_ID_PATTERN.test(idStr)) {
      res.status(400).json({ error: 'Invalid Strava upload ID.' });
      return;
    }

    let validSession;
    let refreshedSessionToken = null;
    try {
      const refreshed = await ensureValidStravaSession(existingSession, res, req);
      if (refreshed.authExpired || !refreshed.session) {
        res.status(401).json({
          error: 'Strava authorization expired. Please reconnect.',
          reconnectRequired: true,
        });
        return;
      }
      validSession = refreshed.session;
      refreshedSessionToken = refreshed.refreshedSessionToken;
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to refresh Strava token.',
      });
      return;
    }

    try {
      const upstream = await fetch(`${STRAVA_API_BASE}/uploads/${encodeURIComponent(idStr)}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${validSession.accessToken}`,
          Accept: 'application/json',
        },
      });

      if (upstream.status === 401 || upstream.status === 403) {
        revokeSession(validSession);
        clearSessionCookieHeader(res, req);
        res.status(401).json({
          error: 'Strava authorization expired. Please reconnect.',
          reconnectRequired: true,
        });
        return;
      }

      const parsed = await upstream.json().catch(() => null);
      if (!upstream.ok || !parsed) {
        res.status(upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502).json({
          error: parsed?.message || `Failed to check Strava upload status (HTTP ${upstream.status}).`,
        });
        return;
      }

      const activityId = parsed.activity_id != null ? String(parsed.activity_id) : null;
      const errInfo = formatStravaUploadError(parsed.error);

      res.json({
        idStr:
          typeof parsed.id_str === 'string' && parsed.id_str
            ? parsed.id_str
            : idStr,
        status: typeof parsed.status === 'string' ? parsed.status : '',
        error: errInfo?.message || null,
        isDuplicate: Boolean(errInfo?.isDuplicate),
        activityId,
        activityUrl: activityId
          ? `${STRAVA_WWW_ORIGIN}/activities/${encodeURIComponent(activityId)}`
          : null,
        refreshedSessionToken,
      });
    } catch (err) {
      console.error('[Strava Poll] Exception:', err);
      res.status(502).json({
        error: 'Network error while checking Strava upload status.',
      });
    }
  });
}

export function createStravaApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  registerStravaRoutes(app);
  return app;
}
