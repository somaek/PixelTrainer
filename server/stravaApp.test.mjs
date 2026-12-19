/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  createStravaApp,
  createStravaOAuthState,
  hasRequiredStravaWriteScope,
  renderStravaOAuthCallbackHtml,
  sealStravaSessionCookie,
  unsealStravaSessionCookie,
  verifyAndConsumeStravaOAuthState,
} from './stravaApp.mjs';

function startTestServer() {
  const app = createStravaApp();
  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

function extractCookiesFromResponse(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return raw;
}

function cookieHeaderFromSetCookies(setCookies) {
  const pairs = [];
  for (const sc of setCookies) {
    const first = sc.split(';')[0];
    const [k, v] = first.split('=');
    if (k && v) {
      pairs.push(`${k.trim()}=${v.trim()}`);
    }
  }
  return pairs.join('; ');
}

test('createStravaOAuthState & verifyAndConsumeStravaOAuthState enforce browser-bound single-use state', () => {
  const prevSecret = process.env['STRAVA_CLIENT_SECRET'];
  process.env['STRAVA_CLIENT_SECRET'] = 'test_strava_secret_123456';
  try {
    const now = 1_750_000_000_000;
    const { state, nonce } = createStravaOAuthState(now);

    // Wrong or missing cookie nonce is rejected (blocks Login CSRF)
    assert.equal(verifyAndConsumeStravaOAuthState(state, '', now + 1000), false);
    assert.equal(verifyAndConsumeStravaOAuthState(state, 'a'.repeat(64), now + 1000), false);

    // Expired state is rejected
    assert.equal(verifyAndConsumeStravaOAuthState(state, nonce, now + 11 * 60 * 1000), false);

    // Matching state + cookie nonce succeeds once
    assert.equal(verifyAndConsumeStravaOAuthState(state, nonce, now + 5000), true);

    // Replay of same state is rejected
    assert.equal(verifyAndConsumeStravaOAuthState(state, nonce, now + 6000), false);
  } finally {
    if (prevSecret === undefined) delete process.env['STRAVA_CLIENT_SECRET'];
    else process.env['STRAVA_CLIENT_SECRET'] = prevSecret;
  }
});

test('hasRequiredStravaWriteScope rejects read-only consent grants', () => {
  assert.equal(hasRequiredStravaWriteScope('activity:write'), true);
  assert.equal(hasRequiredStravaWriteScope('read,activity:write'), true);
  assert.equal(hasRequiredStravaWriteScope('read'), false);
  assert.equal(hasRequiredStravaWriteScope('read,profile:read_all'), false);
});

test('sealStravaSessionCookie & unsealStravaSessionCookie round-trip and reject tampering', () => {
  const prevSecret = process.env['STRAVA_CLIENT_SECRET'];
  process.env['STRAVA_CLIENT_SECRET'] = 'test_strava_secret_987654';
  try {
    const sealed = sealStravaSessionCookie({
      sessionId: 'sess_abc',
      accessToken: 'at_123',
      refreshToken: 'rt_456',
      expiresAt: 1_900_000_000,
      scope: 'read,activity:write',
      athlete: { id: '42', name: 'Marianne Vos' },
      createdAt: Date.now(),
    });
    const restored = unsealStravaSessionCookie(sealed);
    assert.ok(restored);
    assert.equal(restored.sessionId, 'sess_abc');
    assert.equal(restored.accessToken, 'at_123');
    assert.equal(restored.refreshToken, 'rt_456');
    assert.equal(restored.athlete.name, 'Marianne Vos');

    assert.equal(unsealStravaSessionCookie(`${sealed}tampered`), null);
  } finally {
    if (prevSecret === undefined) delete process.env['STRAVA_CLIENT_SECRET'];
    else process.env['STRAVA_CLIENT_SECRET'] = prevSecret;
  }
});

test('renderStravaOAuthCallbackHtml never uses wildcard origin and includes same-tab redirect fallback', () => {
  const html = renderStravaOAuthCallbackHtml({
    type: 'STRAVA_OAUTH_SUCCESS',
    athlete: { id: '42', name: 'Marianne Vos' },
  });
  assert.ok(html.includes('window.opener.postMessage(message, window.location.origin)'));
  assert.ok(!html.includes("'*'"));
  assert.ok(html.includes('/?strava_auth=connected'));
  assert.ok(!html.includes('sessionToken'));
});

test('Strava Express routes complete OAuth with non-Partitioned HttpOnly cookie and upload FIT', async () => {
  const prevId = process.env['STRAVA_CLIENT_ID'];
  const prevSecret = process.env['STRAVA_CLIENT_SECRET'];
  const prevAppUrl = process.env['APP_URL'];
  const originalFetch = globalThis.fetch;

  process.env['STRAVA_CLIENT_ID'] = '12345';
  process.env['STRAVA_CLIENT_SECRET'] = 'super_secret_strava_key';
  delete process.env['APP_URL'];

  const { server, baseUrl } = await startTestServer();

  try {
    // 1. /api/strava/status reports configured=true, connected=false, no callbackUrl leaked
    const statusRes = await fetch(`${baseUrl}/api/strava/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.configured, true);
    assert.equal(statusJson.connected, false);
    assert.equal('callbackUrl' in statusJson, false);

    // 2. /api/strava/auth/url sets browser-bound state cookie (NO Partitioned) and returns Strava URL
    const urlRes = await fetch(`${baseUrl}/api/strava/auth/url`, {
      headers: {
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'my-cycling-app.vercel.app',
      },
    });
    assert.equal(urlRes.status, 200);
    const setCookiesFromAuthUrl = extractCookiesFromResponse(urlRes);
    assert.equal(setCookiesFromAuthUrl.length, 1);
    assert.ok(setCookiesFromAuthUrl[0].includes('chasse_strava_oauth_state='));
    assert.ok(setCookiesFromAuthUrl[0].includes('HttpOnly'));
    assert.ok(setCookiesFromAuthUrl[0].includes('SameSite=None'));
    assert.ok(setCookiesFromAuthUrl[0].includes('Secure'));
    assert.ok(!setCookiesFromAuthUrl[0].includes('Partitioned'));

    const urlJson = await urlRes.json();
    const authUrl = new URL(urlJson.url);
    assert.equal(authUrl.origin, 'https://www.strava.com');
    assert.equal(authUrl.pathname, '/oauth/authorize');
    assert.equal(
      authUrl.searchParams.get('redirect_uri'),
      'https://my-cycling-app.vercel.app/auth/strava/callback'
    );
    const stateParam = authUrl.searchParams.get('state');
    assert.ok(stateParam);

    // 3. Callback without state cookie fails (Login CSRF protection)
    const csrfRes = await fetch(
      `${baseUrl}/auth/strava/callback?code=abc&state=${encodeURIComponent(stateParam)}&scope=read,activity:write`
    );
    assert.equal(csrfRes.status, 400);

    // 4. Mock Strava token exchange + upload + poll
    const stateCookieHeader = cookieHeaderFromSetCookies(setCookiesFromAuthUrl);
    let capturedUploadForm = null;

    globalThis.fetch = async (input, init) => {
      const target = typeof input === 'string' ? input : input.toString();
      if (target === 'https://www.strava.com/oauth/token') {
        return new Response(
          JSON.stringify({
            access_token: 'strava_access_tok_1',
            refresh_token: 'strava_refresh_tok_1',
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            athlete: { id: 777, firstname: 'Tadej', lastname: 'Tester' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (target === 'https://www.strava.com/api/v3/uploads') {
        capturedUploadForm = init?.body;
        return new Response(
          JSON.stringify({
            id_str: 'upload_9988',
            activity_id: null,
            status: 'Your activity is still being processed.',
            error: null,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (target === 'https://www.strava.com/api/v3/uploads/upload_9988') {
        return new Response(
          JSON.stringify({
            id_str: 'upload_9988',
            activity_id: 12345678,
            status: 'Your activity is ready.',
            error: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input, init);
    };

    const callbackRes = await fetch(
      `${baseUrl}/auth/strava/callback?code=valid_code&state=${encodeURIComponent(stateParam)}&scope=read,activity:write`,
      {
        headers: {
          Cookie: stateCookieHeader,
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-Host': 'my-cycling-app.vercel.app',
        },
      }
    );
    assert.equal(callbackRes.status, 200);
    const callbackCookies = extractCookiesFromResponse(callbackRes);
    const sessionCookie = callbackCookies.find((c) => c.startsWith('chasse_strava_session='));
    assert.ok(sessionCookie);
    assert.ok(sessionCookie.includes('HttpOnly'));
    assert.ok(sessionCookie.includes('SameSite=None'));
    assert.ok(sessionCookie.includes('Secure'));
    assert.ok(!sessionCookie.includes('Partitioned'));

    const sessionCookieHeader = cookieHeaderFromSetCookies([sessionCookie]);

    // 5. Status is now connected with athlete info
    const connectedStatus = await fetch(`${baseUrl}/api/strava/status`, {
      headers: { Cookie: sessionCookieHeader },
    }).then((r) => r.json());
    assert.equal(connectedStatus.connected, true);
    assert.equal(connectedStatus.athlete.name, 'Tadej Tester');

    // 6. Upload valid .FIT binary via proxy
    const validFit = Buffer.from([14, 16, 0, 0, 0, 0, 0, 0, 46, 70, 73, 84, 0, 0]);
    const uploadRes = await fetch(
      `${baseUrl}/api/strava/upload?filename=ride.fit&name=Stage%201&externalId=stage-1.fit`,
      {
        method: 'POST',
        headers: {
          Cookie: sessionCookieHeader,
          'X-Requested-With': 'ChassePatate',
          'Content-Type': 'application/octet-stream',
        },
        body: validFit,
      }
    );
    assert.equal(uploadRes.status, 200);
    const uploadJson = await uploadRes.json();
    assert.equal(uploadJson.idStr, 'upload_9988');
    assert.ok(capturedUploadForm instanceof FormData);
    assert.equal(capturedUploadForm.get('sport_type'), 'VirtualRide');
    assert.equal(capturedUploadForm.get('trainer'), null);

    // 7. Poll upload status
    const pollRes = await fetch(`${baseUrl}/api/strava/uploads/upload_9988`, {
      headers: { Cookie: sessionCookieHeader },
    });
    assert.equal(pollRes.status, 200);
    const pollJson = await pollRes.json();
    assert.equal(pollJson.activityId, '12345678');
    assert.equal(pollJson.activityUrl, 'https://www.strava.com/activities/12345678');

    // 8. Disconnect revokes session and clears cookie
    const discRes = await fetch(`${baseUrl}/api/strava/disconnect`, {
      method: 'POST',
      headers: {
        Cookie: sessionCookieHeader,
        'X-Requested-With': 'ChassePatate',
      },
    });
    assert.equal(discRes.status, 200);
    const afterDisc = await fetch(`${baseUrl}/api/strava/status`, {
      headers: { Cookie: sessionCookieHeader },
    }).then((r) => r.json());
    assert.equal(afterDisc.connected, false);
  } finally {
    globalThis.fetch = originalFetch;
    server.close();
    if (prevId === undefined) delete process.env['STRAVA_CLIENT_ID'];
    else process.env['STRAVA_CLIENT_ID'] = prevId;
    if (prevSecret === undefined) delete process.env['STRAVA_CLIENT_SECRET'];
    else process.env['STRAVA_CLIENT_SECRET'] = prevSecret;
    if (prevAppUrl === undefined) delete process.env['APP_URL'];
    else process.env['APP_URL'] = prevAppUrl;
  }
});
