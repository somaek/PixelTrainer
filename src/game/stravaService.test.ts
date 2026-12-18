/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STRAVA_CONFIG_STORAGE_KEY,
  clearStravaTokens,
  extractStravaAuthCode,
  getStravaAuthUrl,
  getValidStravaAccessToken,
  isStravaConnected,
  loadStravaConfig,
  saveStravaConfig,
  uploadFitDirectToStrava,
  uploadFitToStrava,
  type StravaStorageLike,
  type StravaUploadStage,
} from './stravaService.ts';

function createMemoryStorage(): StravaStorageLike {
  const store = new Map<string, string>();
  return {
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
}

test('extractStravaAuthCode parses full redirect URLs, query strings, and bare code strings', () => {
  assert.equal(
    extractStravaAuthCode(
      'https://chasse-patate.app/auth/strava/callback?state=xyz&code=strava_code_12345&scope=read,activity:write'
    ),
    'strava_code_12345'
  );
  assert.equal(
    extractStravaAuthCode('?code=query_only_abc999&scope=activity:write'),
    'query_only_abc999'
  );
  assert.equal(extractStravaAuthCode('  bare_auth_code_777  '), 'bare_auth_code_777');
  assert.equal(
    extractStravaAuthCode('https://chasse-patate.app/auth/strava/callback?error=access_denied'),
    null
  );
  assert.equal(extractStravaAuthCode('   '), null);
});

test('getStravaAuthUrl builds Strava authorize URL with activity:write scope and force approval prompt', () => {
  const raw = getStravaAuthUrl('98765', 'https://chasse-patate.app/auth/strava/callback', 'state123');
  const parsed = new URL(raw);
  assert.equal(parsed.origin, 'https://www.strava.com');
  assert.equal(parsed.pathname, '/oauth/authorize');
  assert.equal(parsed.searchParams.get('client_id'), '98765');
  assert.equal(parsed.searchParams.get('response_type'), 'code');
  assert.equal(parsed.searchParams.get('redirect_uri'), 'https://chasse-patate.app/auth/strava/callback');
  assert.equal(parsed.searchParams.get('approval_prompt'), 'force');
  assert.equal(parsed.searchParams.get('scope'), 'activity:write');
  assert.equal(parsed.searchParams.get('state'), 'state123');
});

test('getValidStravaAccessToken refreshes within 300s of expiry and persists rotated refresh_token', async () => {
  const storage = createMemoryStorage();
  const nowSec = 1_750_000_000;

  saveStravaConfig(
    {
      clientId: 'dev-client-id',
      clientSecret: 'dev-client-secret',
      accessToken: 'old-access-token',
      refreshToken: 'old-refresh-token',
      expiresAt: nowSec + 250, // inside 300s refresh window
      athleteName: 'Sophie Laurent',
    },
    storage
  );
  assert.equal(isStravaConnected(storage), true);

  let tokenRefreshCalls = 0;
  const capturedBodyHolder: { value: Record<string, unknown> | null } = { value: null };

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    assert.equal(url, 'https://www.strava.com/api/v3/oauth/token');
    assert.equal(init?.method, 'POST');
    tokenRefreshCalls++;
    capturedBodyHolder.value = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        access_token: 'rotated-access-token',
        refresh_token: 'rotated-refresh-token',
        expires_at: nowSec + 21600,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const token = await getValidStravaAccessToken({
    storage,
    fetchImpl: mockFetch,
    nowEpochSec: nowSec,
  });

  assert.equal(token, 'rotated-access-token');
  assert.equal(tokenRefreshCalls, 1);
  assert.equal(capturedBodyHolder.value?.grant_type, 'refresh_token');
  assert.equal(capturedBodyHolder.value?.refresh_token, 'old-refresh-token');

  const persisted = loadStravaConfig(storage);
  assert.equal(persisted.accessToken, 'rotated-access-token');
  assert.equal(persisted.refreshToken, 'rotated-refresh-token');
  assert.equal(persisted.expiresAt, nowSec + 21600);
  assert.ok(storage.getItem(STRAVA_CONFIG_STORAGE_KEY)?.includes('rotated-refresh-token'));

  // Subsequent call outside refresh window uses cached token with zero network requests
  const cachedToken = await getValidStravaAccessToken({
    storage,
    fetchImpl: async () => {
      throw new Error('Should not refresh when expiry is > 300s away');
    },
    nowEpochSec: nowSec + 100,
  });
  assert.equal(cachedToken, 'rotated-access-token');

  clearStravaTokens(storage);
  assert.equal(isStravaConnected(storage), false);
});

test('uploadFitDirectToStrava sends sport_type=VirtualRide, omits trainer, and polls id_str until ready', async () => {
  const storage = createMemoryStorage();
  const nowSec = 1_750_000_000;
  saveStravaConfig(
    {
      clientId: 'dev-client-id',
      clientSecret: 'dev-client-secret',
      accessToken: 'valid-token-abc',
      refreshToken: 'valid-refresh-abc',
      expiresAt: nowSec + 3600,
      athleteName: 'Marc Virenque',
    },
    storage
  );

  const stages: StravaUploadStage[] = [];
  const capturedFormHolder: { value: FormData | null } = { value: null };
  let pollAttempt = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url === 'https://www.strava.com/api/v3/uploads') {
      assert.equal(init?.method, 'POST');
      assert.ok(init?.body instanceof FormData);
      capturedFormHolder.value = init.body;
      return new Response(
        JSON.stringify({
          id: 999999999999, // intentionally differs from id_str precision
          id_str: '999999999999888777',
          activity_id: null,
          status: 'Your activity is still being processed.',
          error: null,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url === 'https://www.strava.com/api/v3/uploads/999999999999888777') {
      pollAttempt++;
      if (pollAttempt === 1) {
        return new Response(
          JSON.stringify({
            id_str: '999999999999888777',
            activity_id: null,
            status: 'Your activity is still being processed.',
            error: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          id_str: '999999999999888777',
          activity_id: 1414141414,
          status: 'Your activity is ready.',
          error: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const fitBlob = new Blob([new Uint8Array([14, 16, 0, 0, 0, 0, 0, 0, 46, 70, 73, 84, 0, 0])], {
    type: 'application/octet-stream',
  });

  const result = await uploadFitDirectToStrava(
    {
      fitBlob,
      filename: 'alpe-dhuez.fit',
      name: 'Chasse Patate — Alpe d’Huez',
      description: 'Virtual Peloton Race · 285W NP',
      externalId: 'chasse-patate-race-1.fit',
      pollIntervalMs: 0,
      maxPollAttempts: 5,
      onStageChange: (stage) => stages.push(stage),
    },
    {
      storage,
      fetchImpl: mockFetch,
      nowEpochSec: nowSec,
    }
  );

  assert.deepEqual(stages, ['uploading', 'processing']);
  const capturedFormData = capturedFormHolder.value;
  assert.ok(capturedFormData);
  assert.equal(capturedFormData.get('data_type'), 'fit');
  assert.equal(capturedFormData.get('sport_type'), 'VirtualRide');
  assert.equal(capturedFormData.get('trainer'), null); // critical: trainer=1 must NOT be sent
  assert.equal(capturedFormData.get('name'), 'Chasse Patate — Alpe d’Huez');
  assert.equal(capturedFormData.get('external_id'), 'chasse-patate-race-1.fit');

  assert.equal(pollAttempt, 2);
  assert.equal(result.status, 'ready');
  assert.equal(result.activityId, '1414141414');
  assert.equal(result.activityUrl, 'https://www.strava.com/activities/1414141414');
});

test('uploadFitDirectToStrava surfaces explicit duplicate activity errors and clean processing timeouts', async () => {
  const storage = createMemoryStorage();
  const nowSec = 1_750_000_000;
  saveStravaConfig(
    {
      clientId: 'dev-client-id',
      clientSecret: 'dev-client-secret',
      accessToken: 'valid-token-abc',
      refreshToken: 'valid-refresh-abc',
      expiresAt: nowSec + 3600,
    },
    storage
  );

  const fitBlob = new Blob([new Uint8Array(20)], { type: 'application/octet-stream' });

  // 1. Duplicate error during polling
  await assert.rejects(
    () =>
      uploadFitDirectToStrava(
        {
          fitBlob,
          filename: 'dup.fit',
          name: 'Dup Ride',
          pollIntervalMs: 0,
          maxPollAttempts: 3,
        },
        {
          storage,
          nowEpochSec: nowSec,
          fetchImpl: async (input) => {
            const url = typeof input === 'string' ? input : input.toString();
            if (url.endsWith('/uploads')) {
              return new Response(
                JSON.stringify({ id_str: 'dup_upload_1', activity_id: null, error: null }),
                { status: 201, headers: { 'Content-Type': 'application/json' } }
              );
            }
            return new Response(
              JSON.stringify({
                id_str: 'dup_upload_1',
                activity_id: null,
                error: 'alpe-dhuez.fit duplicate of activity 888777666',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          },
        }
      ),
    /Duplicate activity detected on Strava/i
  );

  // 2. Clean timeout when polling exceeds maxPollAttempts
  let pollCalls = 0;
  const timeoutRes = await uploadFitDirectToStrava(
    {
      fitBlob,
      filename: 'slow.fit',
      name: 'Slow Ride',
      pollIntervalMs: 0,
      maxPollAttempts: 3,
    },
    {
      storage,
      nowEpochSec: nowSec,
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/uploads')) {
          return new Response(
            JSON.stringify({ id_str: 'slow_upload_9', activity_id: null, error: null }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          );
        }
        pollCalls++;
        return new Response(
          JSON.stringify({
            id_str: 'slow_upload_9',
            activity_id: null,
            status: 'Your activity is still being processed.',
            error: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    }
  );

  assert.equal(pollCalls, 3);
  assert.equal(timeoutRes.status, 'processing_timeout');
  assert.equal(timeoutRes.activityId, null);
  assert.match(timeoutRes.message || '', /still processing on Strava/i);
});

test('uploadFitToStrava (server proxy client) polls /api/strava/uploads/:idStr and handles ready response', async () => {
  const originalFetch = globalThis.fetch;
  const stages: StravaUploadStage[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.startsWith('/api/strava/upload?')) {
      return new Response(
        JSON.stringify({
          ok: true,
          idStr: 'strava_job_77',
          activityId: null,
          refreshedSessionToken: 'sealed_token_refreshed',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url === '/api/strava/uploads/strava_job_77') {
      return new Response(
        JSON.stringify({
          idStr: 'strava_job_77',
          activityId: '555444333',
          activityUrl: 'https://www.strava.com/activities/555444333',
          error: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  try {
    const res = await uploadFitToStrava({
      bytes: new Uint8Array([14, 16, 0, 0, 0, 0, 0, 0, 46, 70, 73, 84, 0, 0]),
      filename: 'test-stage.fit',
      name: 'Chasse Patate — Stage 1',
      description: '10km · 300W NP',
      externalId: 'stage-1.fit',
      pollIntervalMs: 0,
      maxPollAttempts: 3,
      onStageChange: (stage) => stages.push(stage),
    });

    assert.deepEqual(stages, ['uploading', 'processing']);
    assert.equal(res.status, 'ready');
    assert.equal(res.activityId, '555444333');
    assert.equal(res.activityUrl, 'https://www.strava.com/activities/555444333');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
