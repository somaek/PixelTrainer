/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  sanitizeStravaActivityUrl,
  uploadFitToStrava,
  type StravaUploadStage,
} from './stravaService.ts';

test('sanitizeStravaActivityUrl only allows canonical Strava activity URLs', () => {
  assert.equal(
    sanitizeStravaActivityUrl('https://www.strava.com/activities/123456789'),
    'https://www.strava.com/activities/123456789'
  );
  assert.equal(
    sanitizeStravaActivityUrl('javascript:alert(1)', '998877'),
    'https://www.strava.com/activities/998877'
  );
  assert.equal(
    sanitizeStravaActivityUrl('https://evil.example/activities/123'),
    'https://www.strava.com/athlete/training'
  );
});

test('uploadFitToStrava polls /api/strava/uploads/:idStr and handles ready response', async () => {
  const originalFetch = globalThis.fetch;
  const stages: StravaUploadStage[] = [];
  let pollCalls = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    assert.equal(init?.credentials, 'include');
    if (url.startsWith('/api/strava/upload?')) {
      return new Response(
        JSON.stringify({
          ok: true,
          idStr: 'strava_job_77',
          activityId: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url === '/api/strava/uploads/strava_job_77') {
      pollCalls++;
      if (pollCalls === 1) {
        return new Response(
          JSON.stringify({
            idStr: 'strava_job_77',
            activityId: null,
            status: 'Your activity is still being processed.',
            error: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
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
      maxPollAttempts: 5,
      onStageChange: (stage) => stages.push(stage),
    });

    assert.deepEqual(stages, ['uploading', 'processing']);
    assert.equal(pollCalls, 2);
    assert.equal(res.status, 'ready');
    assert.equal(res.activityId, '555444333');
    assert.equal(res.activityUrl, 'https://www.strava.com/activities/555444333');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('uploadFitToStrava surfaces duplicate errors and clean processing timeouts', async () => {
  const originalFetch = globalThis.fetch;
  const fitBytes = new Uint8Array([14, 16, 0, 0, 0, 0, 0, 0, 46, 70, 73, 84, 0, 0]);

  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/strava/upload?')) {
        return new Response(
          JSON.stringify({ ok: true, idStr: 'dup_job_1', activityId: null }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          idStr: 'dup_job_1',
          activityId: null,
          error: 'alpe-dhuez.fit duplicate of activity 888777666',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    await assert.rejects(
      () =>
        uploadFitToStrava({
          bytes: fitBytes,
          filename: 'dup.fit',
          name: 'Dup Ride',
          pollIntervalMs: 0,
          maxPollAttempts: 3,
        }),
      /Duplicate activity detected on Strava/i
    );

    let pollCount = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/strava/upload?')) {
        return new Response(
          JSON.stringify({ ok: true, idStr: 'slow_job_9', activityId: null }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      pollCount++;
      return new Response(
        JSON.stringify({
          idStr: 'slow_job_9',
          activityId: null,
          status: 'Your activity is still being processed.',
          error: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const timeoutRes = await uploadFitToStrava({
      bytes: fitBytes,
      filename: 'slow.fit',
      name: 'Slow Ride',
      pollIntervalMs: 0,
      maxPollAttempts: 3,
    });

    assert.equal(pollCount, 3);
    assert.equal(timeoutRes.status, 'processing_timeout');
    assert.equal(timeoutRes.activityId, null);
    assert.match(timeoutRes.message || '', /still processing on Strava/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
