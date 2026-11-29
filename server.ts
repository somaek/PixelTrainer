/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  extractIntervalsPerformanceEstimates,
  normalizeIntervalsCurveWindow,
} from './src/game/intervalsParser.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const INTERVALS_ORIGIN = 'https://intervals.icu';
const INTERVALS_OAUTH_SCOPES = 'ACTIVITY:WRITE,SETTINGS:READ';
const SESSION_COOKIE_NAME = 'chasse_intervals_session';
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 30; // 30 days
const MAX_PENDING_STATES = 500;
const MAX_FIT_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB

interface IntervalsAthleteInfo {
  id: string;
  name: string;
}

interface IntervalsServerSession {
  sessionToken: string;
  accessToken: string;
  scope: string;
  athlete: IntervalsAthleteInfo;
  createdAt: number;
}

interface PendingOAuthState {
  createdAt: number;
}

const sessionStore = new Map<string, IntervalsServerSession>();
const pendingOAuthStates = new Map<string, PendingOAuthState>();
const fallbackEphemeralSecret = crypto.randomBytes(32);

function getIntervalsConfig(): {
  clientId: string;
  clientSecret: string;
  configured: boolean;
} {
  const clientId = (process.env.INTERVALS_CLIENT_ID || '').trim();
  const clientSecret = (process.env.INTERVALS_CLIENT_SECRET || '').trim();
  return {
    clientId,
    clientSecret,
    configured: Boolean(clientId && clientSecret),
  };
}

function getAppBaseUrl(): string {
  const configured = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured) {
    return configured;
  }
  return `http://localhost:${PORT}`;
}

function getCallbackUrl(): string {
  return `${getAppBaseUrl()}/auth/intervals/callback`;
}

function getCookieEncryptionKey(): Buffer {
  const seed =
    (process.env.INTERVALS_SESSION_SECRET || '').trim() ||
    (process.env.INTERVALS_CLIENT_SECRET || '').trim();
  if (seed) {
    return crypto.createHash('sha256').update(`chasse-patate-intervals:${seed}`).digest();
  }
  return fallbackEphemeralSecret;
}

function sealSessionCookie(session: IntervalsServerSession): string {
  const key = getCookieEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify({
    st: session.sessionToken,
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

function unsealSessionCookie(rawValue: string): IntervalsServerSession | null {
  try {
    const buf = Buffer.from(rawValue, 'base64url');
    if (buf.length < 29) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ciphertext = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', getCookieEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(decrypted) as {
      st?: string;
      at?: string;
      sc?: string;
      ai?: string;
      an?: string;
      ca?: number;
    };
    if (!parsed.st || !parsed.at || !parsed.ai) return null;
    return {
      sessionToken: String(parsed.st),
      accessToken: String(parsed.at),
      scope: String(parsed.sc || INTERVALS_OAUTH_SCOPES),
      athlete: {
        id: String(parsed.ai),
        name: String(parsed.an || parsed.ai),
      },
      createdAt: typeof parsed.ca === 'number' ? parsed.ca : Date.now(),
    };
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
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

function isSecureContext(req: Request): boolean {
  const appUrl = getAppBaseUrl();
  if (appUrl.startsWith('https://')) return true;
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return proto.includes('https');
}

function setSessionCookieHeader(res: Response, req: Request, value: string, maxAgeSec: number): void {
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

function clearSessionCookieHeader(res: Response, req: Request): void {
  setSessionCookieHeader(res, req, '', 0);
}

function resolveSessionFromRequest(req: Request): IntervalsServerSession | null {
  const authHeader = req.get('authorization') || '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    if (bearerToken && sessionStore.has(bearerToken)) {
      return sessionStore.get(bearerToken) || null;
    }
  }

  const cookies = parseCookies(req.headers.cookie);
  const sealed = cookies[SESSION_COOKIE_NAME];
  if (!sealed) return null;

  const restored = unsealSessionCookie(sealed);
  if (!restored) return null;

  if (!sessionStore.has(restored.sessionToken)) {
    sessionStore.set(restored.sessionToken, restored);
  }
  return restored;
}

function prunePendingOAuthStates(): void {
  const now = Date.now();
  for (const [state, info] of pendingOAuthStates.entries()) {
    if (now - info.createdAt > OAUTH_STATE_TTL_MS) {
      pendingOAuthStates.delete(state);
    }
  }
  if (pendingOAuthStates.size > MAX_PENDING_STATES) {
    const excess = pendingOAuthStates.size - MAX_PENDING_STATES;
    let removed = 0;
    for (const key of pendingOAuthStates.keys()) {
      pendingOAuthStates.delete(key);
      removed++;
      if (removed >= excess) break;
    }
  }
}

function verifyCsrfAndOrigin(req: Request, res: Response, next: NextFunction): void {
  const requestedWith = req.get('x-requested-with');
  if (requestedWith !== 'ChassePatate') {
    res.status(403).json({ error: 'Missing required request verification header.' });
    return;
  }

  const origin = req.get('origin');
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const allowedHosts = new Set<string>();
      try {
        allowedHosts.add(new URL(getAppBaseUrl()).host.toLowerCase());
      } catch {
        // Ignore malformed APP_URL
      }
      const reqHost = (req.get('host') || '').toLowerCase();
      if (reqHost) allowedHosts.add(reqHost);
      allowedHosts.add(`localhost:${PORT}`);
      allowedHosts.add(`127.0.0.1:${PORT}`);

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

function escapeJsonForInlineScript(payload: unknown): string {
  return JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function renderOAuthCallbackHtml(payload: {
  type: 'INTERVALS_OAUTH_SUCCESS' | 'INTERVALS_OAUTH_ERROR';
  sessionToken?: string;
  athlete?: IntervalsAthleteInfo;
  error?: string;
}): string {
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
          window.opener.postMessage(message, '*');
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

function sanitizeFitFilename(raw: unknown): string {
  const base = String(raw || 'chasse-patate-ride.fit')
    .replace(/[/\\]/g, '_')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 120);
  if (!base || base === '.fit') return 'chasse-patate-ride.fit';
  return base.toLowerCase().endsWith('.fit') ? base : `${base}.fit`;
}

function sanitizeTextParam(raw: unknown, maxLength: number): string {
  return String(raw || '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .trim()
    .slice(0, maxLength);
}

async function fetchIntervalsJson(
  urlPath: string,
  accessToken: string
): Promise<{ status: number; ok: boolean; data: unknown; errorText?: string }> {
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

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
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
      callbackUrl: getCallbackUrl(),
    });
  });

  // 2. Generate Intervals.icu OAuth 2.0 authorization URL (opens directly in popup)
  app.get('/api/intervals/auth/url', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = getIntervalsConfig();
    const callbackUrl = getCallbackUrl();

    if (!cfg.configured) {
      res.status(503).json({
        configured: false,
        callbackUrl,
        error:
          'Intervals.icu OAuth is not configured on this server yet. Add INTERVALS_CLIENT_ID and INTERVALS_CLIENT_SECRET in environment settings.',
      });
      return;
    }

    prunePendingOAuthStates();
    const state = crypto.randomBytes(32).toString('hex');
    pendingOAuthStates.set(state, { createdAt: Date.now() });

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

    prunePendingOAuthStates();
    if (!state || !pendingOAuthStates.has(state)) {
      res.status(400).send(
        renderOAuthCallbackHtml({
          type: 'INTERVALS_OAUTH_ERROR',
          error: 'OAuth sign-in state expired or was invalid. Please try connecting again.',
        })
      );
      return;
    }
    pendingOAuthStates.delete(state);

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
        console.error('[Intervals OAuth] Token exchange failed:', tokenRes.status, errBody.slice(0, 200));
        res.status(502).send(
          renderOAuthCallbackHtml({
            type: 'INTERVALS_OAUTH_ERROR',
            error: 'Could not complete Intervals.icu token exchange. Check OAuth client credentials and redirect URI.',
          })
        );
        return;
      }

      const tokenJson = (await tokenRes.json().catch(() => null)) as {
        access_token?: string;
        scope?: string;
        athlete?: { id?: string | number; name?: string };
      } | null;

      if (!tokenJson?.access_token || !tokenJson.athlete?.id) {
        res.status(502).send(
          renderOAuthCallbackHtml({
            type: 'INTERVALS_OAUTH_ERROR',
            error: 'Intervals.icu returned an incomplete sign-in response.',
          })
        );
        return;
      }

      const athlete: IntervalsAthleteInfo = {
        id: String(tokenJson.athlete.id),
        name: String(tokenJson.athlete.name || `Athlete ${tokenJson.athlete.id}`),
      };

      const sessionToken = crypto.randomBytes(32).toString('hex');
      const session: IntervalsServerSession = {
        sessionToken,
        accessToken: tokenJson.access_token,
        scope: String(tokenJson.scope || INTERVALS_OAUTH_SCOPES),
        athlete,
        createdAt: Date.now(),
      };

      sessionStore.set(sessionToken, session);
      setSessionCookieHeader(res, req, sealSessionCookie(session), SESSION_MAX_AGE_SEC);

      res.status(200).send(
        renderOAuthCallbackHtml({
          type: 'INTERVALS_OAUTH_SUCCESS',
          sessionToken,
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
      sessionStore.delete(session.sessionToken);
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
        sessionStore.delete(session.sessionToken);
        clearSessionCookieHeader(res, req);
        res.status(401).json({
          error: 'Your Intervals.icu authorization expired or was revoked. Please reconnect.',
          reconnectRequired: true,
        });
        return;
      }

      let athletePayload: unknown = null;
      const initialEstimate = extractIntervalsPerformanceEstimates({
        window,
        powerCurvesPayload: curvesResult.ok ? curvesResult.data : null,
        mmpModelPayload: mmpResult.ok ? mmpResult.data : null,
      });

      // Only fetch athlete sportSettings.mmp_model as a secondary performance-model fallback if any metric is still missing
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
    express.raw({
      type: 'application/octet-stream',
      limit: MAX_FIT_UPLOAD_BYTES,
    }),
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
          sessionStore.delete(session.sessionToken);
          clearSessionCookieHeader(res, req);
          res.status(401).json({
            error: 'Intervals.icu authorization expired or lacks upload scope. Please reconnect.',
            reconnectRequired: true,
          });
          return;
        }

        const responseText = await upstream.text().catch(() => '');
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = responseText ? (JSON.parse(responseText) as Record<string, unknown>) : null;
        } catch {
          parsed = null;
        }

        if (!upstream.ok) {
          const upstreamMsg =
            (parsed && typeof parsed.error === 'string' && parsed.error) ||
            (parsed && typeof parsed.message === 'string' && parsed.message) ||
            responseText.slice(0, 200) ||
            `HTTP ${upstream.status}`;
          res.status(upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502).json({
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
              typeof (parsed.activities[0] as Record<string, unknown>).id !== 'undefined'
            ? String((parsed.activities[0] as Record<string, unknown>).id)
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
          error: 'Network error while uploading FIT file to Intervals.icu. Your local backup is safe—retry anytime.',
        });
      }
    }
  );

  // Express error handler (including payload too large)
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status =
      typeof err === 'object' && err !== null && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
        ? (err as { status: number }).status
        : 500;
    if (status === 413) {
      res.status(413).json({ error: 'FIT file exceeds the 15 MB upload size limit.' });
      return;
    }
    res.status(status).json({ error: 'Unexpected server error.' });
  });

  // Standalone Privacy Policy route (for direct linking & OAuth registration)
  app.get(['/privacy', '/privacy/'], (_req, res) => {
    const filePath =
      process.env.NODE_ENV === 'production'
        ? path.resolve(__dirname, 'dist', 'privacy.html')
        : path.resolve(__dirname, 'public', 'privacy.html');
    res.sendFile(filePath);
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Chasse Patate] Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[Chasse Patate] Fatal startup error:', err);
  process.exit(1);
});
