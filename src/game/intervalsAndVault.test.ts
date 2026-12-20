/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractIntervalsPerformanceEstimates,
  normalizeIntervalsCurveWindow,
} from './intervalsParser.ts';
import { encodeFitSessionToBytes, type FitRideSession } from './fitRecorder.ts';
import {
  MAX_FIT_BACKUPS,
  buildIntervalsActivityMetadata,
  createMemoryFitBackupAdapter,
  deleteFitBackup,
  getFitBackupById,
  listFitBackups,
  saveFitBackupToVault,
  updateFitBackupStravaUploadState,
  updateFitBackupUploadState,
} from './fitBackupVault.ts';
import { sanitizeUserPowerProfile } from './powerScaling.ts';

function makeSampleSession(index: number): FitRideSession {
  const startMs = 1730000000000 + index * 3600_000;
  return {
    version: 1,
    routeId: `route-${index}`,
    routeName: `Alpine Stage ${index}`,
    routeTotalDistanceMeters: 12000,
    riderName: 'Test Rider',
    ftpWatts: 280,
    serialNumber: 100000 + index,
    startTimestampMs: startMs,
    endTimestampMs: startMs + 60_000,
    totalElapsedSeconds: 60,
    sensors: [],
    manualLapEndIndices: [],
    records: Array.from({ length: 20 }, (_, i) => ({
      elapsedSec: i + 1,
      timestampMs: startMs + i * 1000,
      distanceMeters: (i + 1) * 10,
      speedMps: 10,
      powerWatts: 260 + (i % 4) * 10,
      cadenceRpm: 90,
      altitudeMeters: 500 + i * 0.5,
      gradePercent: 3.0,
    })),
  };
}

test('normalizeIntervalsCurveWindow enforces allowlist and defaults to 42d', () => {
  assert.equal(normalizeIntervalsCurveWindow(undefined), '42d');
  assert.equal(normalizeIntervalsCurveWindow('84d'), '84d');
  assert.equal(normalizeIntervalsCurveWindow('S0'), 's0');
  assert.equal(normalizeIntervalsCurveWindow('1Y'), '1y');
  assert.equal(normalizeIntervalsCurveWindow('all'), 'all');
  assert.equal(normalizeIntervalsCurveWindow('999d'), '42d');
  assert.equal(normalizeIntervalsCurveWindow('../../etc/passwd'), '42d');
});

test('extractIntervalsPerformanceEstimates parses FFT + Morton 3P models and normalizes W prime', () => {
  const res = extractIntervalsPerformanceEstimates({
    window: '42d',
    powerCurvesPayload: {
      list: [
        {
          id: '42d',
          label: 'Last 42 days',
          secs: [1, 5, 60, 300, 1200],
          values: [1180, 1020, 520, 380, 315],
          powerModels: [
            { type: 'FFT_CURVES', ftp: 304.6 },
            { type: 'MORTON_3P', criticalPower: 301, wPrime: 21.4, pMax: 1215.2 },
          ],
        },
      ],
    },
    nowMs: 1730000000000,
  });

  assert.equal(res.hasEstimates, true);
  assert.equal(res.eFtpWatts, 305);
  assert.equal(res.wPrimeJoules, 21400);
  assert.equal(res.pMaxWatts, 1215);
  assert.equal(res.modelType, 'FFT Curves + Morton 3P');
  assert.equal(res.warnings.length, 0);
});

test('extractIntervalsPerformanceEstimates falls back to 1s curve peak for Pmax and warns on empty window', () => {
  const partial = extractIntervalsPerformanceEstimates({
    window: '84d',
    powerCurvesPayload: {
      list: [
        {
          id: '84d',
          secs: [1, 10, 60],
          values: [1045, 820, 480],
          powerModels: [{ type: 'MS_2P', criticalPower: 290, wPrime: 19200 }],
        },
      ],
    },
  });

  assert.equal(partial.eFtpWatts, 290);
  assert.equal(partial.wPrimeJoules, 19200);
  assert.equal(partial.pMaxWatts, 1045);

  const empty = extractIntervalsPerformanceEstimates({
    window: '42d',
    powerCurvesPayload: { list: [] },
  });
  assert.equal(empty.hasEstimates, false);
  assert.equal(empty.eFtpWatts, null);
  assert.equal(empty.wPrimeJoules, null);
  assert.equal(empty.pMaxWatts, null);
  assert.ok(empty.warnings.length > 0);
});

test('sanitizeUserPowerProfile preserves Intervals estimates alongside manual user overrides', () => {
  const profile = sanitizeUserPowerProfile({
    enabled: true,
    userCpWatts: 315,
    userMaxSprintWatts: 1120,
    userWPrimeJoules: 22500,
    intervalsEstimate: {
      window: '42d',
      eFtpWatts: 305,
      wPrimeJoules: 21400,
      pMaxWatts: 1215,
      modelType: 'Morton 3P',
      syncedAt: 1730000000000,
    },
  });

  assert.equal(profile.userCpWatts, 315);
  assert.equal(profile.userMaxSprintWatts, 1120);
  assert.equal(profile.userWPrimeJoules, 22500);
  assert.equal(profile.intervalsEstimate?.eFtpWatts, 305);
  assert.equal(profile.intervalsEstimate?.wPrimeJoules, 21400);
  assert.equal(profile.intervalsEstimate?.pMaxWatts, 1215);
});

test('rolling FIT backup vault caps at 5 newest files, deduplicates by session, and tracks upload status', async () => {
  const adapter = createMemoryFitBackupAdapter();

  for (let i = 1; i <= 7; i++) {
    const saved = await saveFitBackupToVault(
      {
        session: makeSampleSession(i),
        rideMode: i % 2 === 0 ? 'stage_race' : 'single_race',
        createdAt: 1730000000000 + i * 1000,
      },
      adapter
    );
    assert.ok(saved);
  }

  const list = await listFitBackups(adapter);
  assert.equal(list.length, MAX_FIT_BACKUPS);
  assert.equal(list.length, 5);
  assert.deepEqual(
    list.map((b) => b.routeName),
    ['Alpine Stage 7', 'Alpine Stage 6', 'Alpine Stage 5', 'Alpine Stage 4', 'Alpine Stage 3']
  );

  // Verify FIT header signature matches server validation (".FIT" at bytes 8..11)
  const latestFull = await getFitBackupById(list[0].id, adapter);
  assert.ok(latestFull);
  assert.ok(latestFull.bytes.byteLength > 14);
  const sig = Buffer.from(latestFull.bytes.subarray(8, 12)).toString('ascii');
  assert.equal(sig, '.FIT');

  // Verify upload state tracking survives re-saving same session (deduplication)
  await updateFitBackupUploadState(
    list[0].id,
    {
      intervalsUploadStatus: 'uploaded',
      intervalsActivityId: 'i123456',
      intervalsActivityUrl: 'https://intervals.icu/activities/i123456',
      intervalsUploadedAt: 1730009999000,
    },
    adapter
  );

  await updateFitBackupStravaUploadState(
    list[0].id,
    {
      stravaUploadStatus: 'uploaded',
      stravaActivityId: '987654321',
      stravaActivityUrl: 'https://www.strava.com/activities/987654321',
      stravaUploadedAt: 1730009999500,
    },
    adapter
  );

  const reSaved = await saveFitBackupToVault(
    {
      session: makeSampleSession(7),
      rideMode: 'single_race',
      createdAt: 1730000099999,
    },
    adapter
  );
  assert.equal(reSaved?.intervalsUploadStatus, 'uploaded');
  assert.equal(reSaved?.intervalsActivityId, 'i123456');
  assert.equal(reSaved?.stravaUploadStatus, 'uploaded');
  assert.equal(reSaved?.stravaActivityId, '987654321');
  assert.equal(reSaved?.stravaActivityUrl, 'https://www.strava.com/activities/987654321');

  const afterDedupe = await listFitBackups(adapter);
  assert.equal(afterDedupe.length, 5);

  const meta = buildIntervalsActivityMetadata(afterDedupe[0]);
  assert.match(meta.name, /Chasse Patate/);
  assert.ok(meta.externalId.startsWith('chasse-patate-'));

  // Delete one entry
  await deleteFitBackup(afterDedupe[0].id, adapter);
  const afterDelete = await listFitBackups(adapter);
  assert.equal(afterDelete.length, 4);

  // Confirm raw encoder produces valid FIT header directly
  const encoded = encodeFitSessionToBytes(makeSampleSession(99));
  assert.equal(Buffer.from(encoded.subarray(8, 12)).toString('ascii'), '.FIT');
});

test('Intervals serverless helpers: stateless OAuth state, Bearer unseal, Vercel URL rewrite, and callback host', async () => {
  const prevSecret = process.env.INTERVALS_CLIENT_SECRET;
  const prevAppUrl = process.env.APP_URL;
  const prevRedirect = process.env.INTERVALS_REDIRECT_URI;
  process.env.INTERVALS_CLIENT_SECRET = 'unit-test-intervals-secret-value';
  delete process.env.APP_URL;
  delete process.env.INTERVALS_REDIRECT_URI;

  try {
    const mod = await import('../../server/intervalsApp.mjs');

    // 1. Stateless HMAC-signed OAuth state works and rejects tampering & replay
    const state = mod.createOAuthStateToken(1_700_000_000_000);
    assert.equal(mod.verifyAndConsumeOAuthState(state, 1_700_000_005_000), true);
    assert.equal(mod.verifyAndConsumeOAuthState(state, 1_700_000_006_000), false); // replay blocked
    assert.equal(mod.verifyAndConsumeOAuthState(`${state}x`, 1_700_000_005_000), false); // tamper blocked
    const expiredState = mod.createOAuthStateToken(1_700_000_000_000);
    assert.equal(mod.verifyAndConsumeOAuthState(expiredState, 1_700_000_700_000), false); // >10m expired

    // 2. Stateless AES-256-GCM sealed session works via both Bearer and Cookie across cold starts
    const sealed = mod.sealSessionCookie({
      sessionId: 'cold-start-sess-1',
      accessToken: 'intervals-access-xyz',
      scope: 'ACTIVITY:WRITE,SETTINGS:READ',
      athlete: { id: 'i999', name: 'Test Cyclist' },
      createdAt: Date.now(),
    });
    const fromBearer = mod.resolveSessionFromRequest({
      headers: { authorization: `Bearer ${sealed}` },
    });
    assert.equal(fromBearer?.athlete.id, 'i999');
    assert.equal(fromBearer?.accessToken, 'intervals-access-xyz');

    const fromCookie = mod.resolveSessionFromRequest({
      headers: { cookie: `chasse_intervals_session=${sealed}` },
    });
    assert.equal(fromCookie?.athlete.name, 'Test Cyclist');

    // 3. Vercel rewrite URL normalization restores route + preserves query params, blocks disallowed routes
    assert.equal(
      mod.normalizeVercelRewrittenUrl('/api/index?__route=/api/intervals/estimates&window=84d'),
      '/api/intervals/estimates?window=84d'
    );
    assert.equal(
      mod.normalizeVercelRewrittenUrl('/api/index?__route=/auth/intervals/callback&code=abc&state=123'),
      '/auth/intervals/callback?code=abc&state=123'
    );
    assert.equal(
      mod.normalizeVercelRewrittenUrl('/api/index?__route=/auth/strava/callback&code=xyz&state=456'),
      '/auth/strava/callback?code=xyz&state=456'
    );
    assert.equal(
      mod.normalizeVercelRewrittenUrl('/api/index?__route=/api/strava/uploads/999'),
      '/api/strava/uploads/999'
    );
    assert.equal(
      mod.normalizeVercelRewrittenUrl('/api/index?__route=/etc/passwd'),
      '/api/index?__route=/etc/passwd'
    );

    // 4. Request-aware callback URL automatically detects Vercel deployment domain
    const cb = mod.getCallbackUrl({
      headers: {
        'x-forwarded-host': 'chasse-patate.vercel.app',
        'x-forwarded-proto': 'https',
      },
    });
    assert.equal(cb, 'https://chasse-patate.vercel.app/auth/intervals/callback');
  } finally {
    if (prevSecret === undefined) delete process.env.INTERVALS_CLIENT_SECRET;
    else process.env.INTERVALS_CLIENT_SECRET = prevSecret;
    if (prevAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = prevAppUrl;
    if (prevRedirect === undefined) delete process.env.INTERVALS_REDIRECT_URI;
    else process.env.INTERVALS_REDIRECT_URI = prevRedirect;
  }
});

test('Intervals OAuth workout scopes, proxy routes, 403 needsReauth cookie preservation, and workoutTitle metadata', async () => {
  const prevSecret = process.env.INTERVALS_CLIENT_SECRET;
  const origFetch = globalThis.fetch;
  process.env.INTERVALS_CLIENT_SECRET = 'unit-test-intervals-workout-secret';

  try {
    const mod = await import('../../server/intervalsApp.mjs');
    assert.equal(
      mod.INTERVALS_OAUTH_SCOPES,
      'ACTIVITY:WRITE,SETTINGS:READ,CALENDAR:READ,LIBRARY:READ'
    );
    const scopeAreas = mod.INTERVALS_OAUTH_SCOPES.split(',').map((s: string) => s.split(':')[0]);
    assert.equal(new Set(scopeAreas).size, scopeAreas.length, 'must keep strictly one scope per area');

    // Verify workoutTitle preference in buildIntervalsActivityMetadata
    const adapter = createMemoryFitBackupAdapter();
    const withTitle = await saveFitBackupToVault(
      {
        session: { ...makeSampleSession(1), workoutTitle: 'Threshold 2x20' },
        rideMode: 'single_race',
        createdAt: 1730001000000,
      },
      adapter
    );
    assert.ok(withTitle);
    assert.equal(buildIntervalsActivityMetadata(withTitle).name, 'Threshold 2x20');

    const withoutTitle = await saveFitBackupToVault(
      {
        session: makeSampleSession(2),
        rideMode: 'single_race',
        createdAt: 1730001001000,
      },
      adapter
    );
    assert.ok(withoutTitle);
    assert.match(buildIntervalsActivityMetadata(withoutTitle).name, /^Chasse Patate — Alpine Stage 2/);

    // Spin up express app on ephemeral local port with mocked fetch
    const app = mod.createIntervalsApp();
    const server = await new Promise<import('node:http').Server>((resolve, reject) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
      s.on('error', reject);
    });

    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const sealed = mod.sealSessionCookie({
        sessionId: 'workout-proxy-sess-1',
        accessToken: 'tok-workout-test',
        scope: mod.INTERVALS_OAUTH_SCOPES,
        athlete: { id: 'i777', name: 'Workout Tester' },
        createdAt: Date.now(),
      });
      const cookieHeader = `chasse_intervals_session=${sealed}`;

      // Case 1: Calendar & Library 200 OK
      globalThis.fetch = (async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes('/events?')) {
          return new Response(
            JSON.stringify([
              {
                id: 101,
                name: 'VO2 Builders',
                start_date_local: '2026-12-21T07:00:00',
                type: 'VirtualRide',
                moving_time: 3600,
                workout_doc: { steps: [{ duration: 600, power: { units: '%ftp', value: 70 } }] },
              },
              {
                id: 102,
                name: 'Morning Run',
                start_date_local: '2026-12-21T08:00:00',
                type: 'Run',
                moving_time: 1800,
              },
            ]),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (u.endsWith('/folders')) {
          return new Response(
            JSON.stringify([{ id: 7, name: 'Winter Base', type: 'FOLDER' }]),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (u.endsWith('/workouts')) {
          return new Response(
            JSON.stringify([
              {
                id: 501,
                folder_id: 7,
                name: 'Z2 Aerobic 60',
                type: 'Ride',
                moving_time: 3600,
                workout_doc: { steps: [{ duration: 3600, power: { units: '%ftp', value: 65 } }] },
              },
            ]),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch;

      const calRes = await origFetch(
        `${baseUrl}/api/intervals/workouts/calendar?oldest=2026-12-20&newest=2026-12-27`,
        { headers: { cookie: cookieHeader } }
      );
      assert.equal(calRes.status, 200);
      const calJson = (await calRes.json()) as { ok: boolean; events: Array<{ id: number; name: string }> };
      assert.equal(calJson.ok, true);
      assert.equal(calJson.events.length, 1); // Run filtered out
      assert.equal(calJson.events[0].name, 'VO2 Builders');

      const libRes = await origFetch(`${baseUrl}/api/intervals/workouts/library`, {
        headers: { cookie: cookieHeader },
      });
      assert.equal(libRes.status, 200);
      const libJson = (await libRes.json()) as {
        ok: boolean;
        folders: Array<{ name: string; workouts: Array<{ name: string }> }>;
      };
      assert.equal(libJson.ok, true);
      assert.equal(libJson.folders[0].name, 'Winter Base');
      assert.equal(libJson.folders[0].workouts[0].name, 'Z2 Aerobic 60');

      // Case 2: Upstream 403 -> HTTP 403 needsReauth: true WITHOUT clearing session cookie
      globalThis.fetch = (async () =>
        new Response('Forbidden', { status: 403 })) as typeof fetch;

      const reauthRes = await origFetch(`${baseUrl}/api/intervals/workouts/calendar`, {
        headers: { cookie: cookieHeader },
      });
      assert.equal(reauthRes.status, 403);
      const setCookie = reauthRes.headers.get('set-cookie') || '';
      assert.equal(setCookie.includes('chasse_intervals_session=;'), false, 'must NOT clear session cookie');
      const reauthJson = (await reauthRes.json()) as {
        ok: boolean;
        needsReauth: boolean;
        requiredScopes: string[];
      };
      assert.equal(reauthJson.ok, false);
      assert.equal(reauthJson.needsReauth, true);
      assert.deepEqual(reauthJson.requiredScopes, [
        'ACTIVITY:WRITE',
        'SETTINGS:READ',
        'CALENDAR:READ',
        'LIBRARY:READ',
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    globalThis.fetch = origFetch;
    if (prevSecret === undefined) delete process.env.INTERVALS_CLIENT_SECRET;
    else process.env.INTERVALS_CLIENT_SECRET = prevSecret;
  }
});


