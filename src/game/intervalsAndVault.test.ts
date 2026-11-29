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
