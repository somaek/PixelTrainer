/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Decoder, Stream } from '@garmin/fitsdk';
import {
  parseGpx,
  precomputeGpxTrackPoints,
  getInterpolatedGpxPoint,
} from './gpxParser.ts';
import { SAMPLE_GPX_VENTOUX } from './sampleGpx.ts';
import {
  FitRecorder,
  buildFitFilename,
  clearFitBackupFromStorage,
  computeNormalizedPower,
  computeSummaryFromRecords,
  degreesToSemicircles,
  encodeFitSessionToBytes,
  loadFitBackupFromStorage,
  saveFitBackupToStorage,
} from './fitRecorder.ts';
import type { BluetoothTelemetryState } from './types.ts';

function makeMockStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

function makeBleState(overrides: Partial<BluetoothTelemetryState> = {}): BluetoothTelemetryState {
  return {
    supported: true,
    trainerStatus: 'disconnected',
    trainerName: null,
    trainerError: null,
    supportsSimControl: true,
    hrStatus: 'disconnected',
    hrName: null,
    hrError: null,
    rawPowerWatts: 0,
    cadenceRpm: null,
    trainerSpeedKph: null,
    heartRateBpm: null,
    lastPowerPacketMs: 0,
    lastHrPacketMs: 0,
    simTelemetry: undefined,
    ...overrides,
  };
}

test('precomputeGpxTrackPoints & getInterpolatedGpxPoint interpolate lat/lon/ele and wrap loops', () => {
  const track = precomputeGpxTrackPoints([
    { lat: 45.0, lon: 6.0, ele: 100 },
    { lat: 45.01, lon: 6.0, ele: 200 },
    { lat: 45.02, lon: 6.0, ele: 300 },
  ]);

  assert.equal(track.length, 3);
  const totalDist = track[2].cumulativeDistanceMeters;
  assert.ok(totalDist > 2000 && totalDist < 2400, `Expected ~2223m, got ${totalDist}`);

  // Start boundary
  const atStart = getInterpolatedGpxPoint(-5, track)!;
  assert.equal(atStart.lat, 45.0);
  assert.equal(atStart.ele, 100);

  // Exact midpoint
  const atMid = getInterpolatedGpxPoint(totalDist / 2, track)!;
  assert.ok(Math.abs(atMid.lat - 45.01) < 1e-4, `Expected ~45.01, got ${atMid.lat}`);
  assert.ok(Math.abs(atMid.ele - 200) < 1.0, `Expected ~200m, got ${atMid.ele}`);

  // Exact end boundary preserves final endpoint
  const atEnd = getInterpolatedGpxPoint(totalDist, track)!;
  assert.equal(atEnd.lat, 45.02);
  assert.equal(atEnd.ele, 300);

  // Exceeding course length wraps modulo totalDist
  const wrapped = getInterpolatedGpxPoint(totalDist + totalDist * 0.5, track)!;
  assert.ok(Math.abs(wrapped.lat - 45.01) < 1e-4, `Expected wrapped midpoint ~45.01, got ${wrapped.lat}`);
});

test('parseGpx populates cumulativeDistanceMeters matching GPX coordinates', () => {
  const parsed = parseGpx(SAMPLE_GPX_VENTOUX);
  assert.ok(parsed.points.length >= 10);
  assert.equal(parsed.points[0].cumulativeDistanceMeters, 0);
  const last = parsed.points[parsed.points.length - 1];
  assert.ok((last.cumulativeDistanceMeters ?? 0) > 15000);
});

test('computeNormalizedPower & computeSummaryFromRecords compute NP, work, ascent, IF, TSS', () => {
  // 60 seconds alternating 200W and 400W => avg = 300W, NP should be close to 300W because 30s rolling averages smooth 1s alternation,
  // whereas 30s at 400W then 30s at 200W lifts 4th-power average above mean.
  const samples = [
    ...Array.from({ length: 30 }, (_, i) => ({
      elapsedSec: i + 1,
      timestampMs: 1700000000000 + i * 1000,
      distanceMeters: (i + 1) * 10,
      speedMps: 10,
      powerWatts: 400,
      cadenceRpm: 95,
      heartRateBpm: 165,
      altitudeMeters: 100 + i,
      gradePercent: 4.5,
    })),
    ...Array.from({ length: 30 }, (_, i) => ({
      elapsedSec: 31 + i,
      timestampMs: 1700000030000 + i * 1000,
      distanceMeters: 300 + (i + 1) * 10,
      speedMps: 10,
      powerWatts: 200,
      cadenceRpm: 85,
      heartRateBpm: 145,
      altitudeMeters: 129 - i * 0.5,
      gradePercent: -2.0,
    })),
  ];

  const np = computeNormalizedPower(samples.map((s) => s.powerWatts));
  assert.ok(np > 300 && np < 360, `Expected NP between 300 and 360 for two 30s blocks, got ${np}`);

  const summary = computeSummaryFromRecords(samples, {
    startDistanceMeters: 0,
    ftpWatts: 300,
    lapCount: 2,
  });

  assert.equal(summary.sampleCount, 60);
  assert.equal(summary.lapCount, 2);
  assert.equal(summary.avgPowerWatts, 300);
  assert.equal(summary.totalWorkJoules, 30 * 400 + 30 * 200);
  assert.equal(summary.totalAscentMeters, 29);
  assert.equal(summary.totalDescentMeters, 15);
  assert.equal(summary.avgHeartRateBpm, 155);
  assert.equal(summary.maxHeartRateBpm, 165);
  assert.ok((summary.intensityFactor ?? 0) > 1.0);
  assert.ok((summary.trainingStressScore ?? 0) > 1.5);
});

test('buildFitFilename formats YYYY-MM-DD-HH-MM-SS-[CourseName].fit safely', () => {
  const ts = new Date(2026, 4, 15, 9, 5, 7).getTime(); // 2026-05-15 09:05:07 local
  const filename = buildFitFilename('Arctic Tour Norway S1.gpx', ts);
  assert.equal(filename, '2026-05-15-09-05-07-Arctic_Tour_Norway_S1.fit');
});

test('FitRecorder encodes a valid Garmin FIT binary with @garmin/fitsdk, manual laps, GPS coordinates, and virtualActivity metadata', () => {
  const track = precomputeGpxTrackPoints([
    { lat: 44.1200, lon: 5.1800, ele: 310 },
    { lat: 44.1400, lon: 5.2000, ele: 460 },
  ]);

  const recorder = new FitRecorder();
  const startMs = Date.UTC(2026, 6, 14, 10, 0, 0);
  recorder.start({
    routeId: 'ventoux-test',
    routeName: 'Mont Ventoux Stage',
    routeTotalDistanceMeters: 15000,
    trackPoints: track,
    ftpWatts: 320,
    riderName: 'Tadej Pogacar',
    startTimestampMs: startMs,
    bleState: makeBleState({
      trainerStatus: 'connected',
      trainerName: 'Wahoo KICKR',
      hrStatus: 'connected',
      hrName: 'Garmin HRM-Pro',
    }),
  });

  // Record 40 simulated seconds at 1Hz (step by 0.5s; should capture strictly 40 samples at >= 1.0, 2.0, ..., 40.0)
  for (let tick = 1; tick <= 80; tick++) {
    const simSec = tick * 0.5;
    recorder.stepAndMaybeRecord({
      elapsedSimSeconds: simSec,
      distanceMeters: simSec * 10,
      speedMps: 10.0,
      powerWatts: simSec <= 20 ? 350 : 280,
      cadenceRpm: 92,
      heartRateBpm: 158,
      fallbackAltitudeMeters: 310 + simSec * 2,
      gradePercent: 6.5,
    });
    if (tick === 40) {
      const lapRes = recorder.triggerManualLap();
      assert.deepEqual(lapRes, {
        completedLapNumber: 1,
        totalLapsNow: 2,
        completedLapAvgPowerWatts: 350,
        completedLapDurationSeconds: 20,
      });
    }
  }

  const exported = recorder.exportFitBinary(startMs + 40_000);
  assert.ok(exported, 'Should export valid binary buffer');
  assert.match(exported.filename, /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}-Mont_Ventoux_Stage\.fit$/);

  const stream = Stream.fromByteArray(exported.bytes);
  const decoder = new Decoder(stream);
  assert.equal(decoder.isFIT(), true, 'Must carry valid .FIT header');
  assert.equal(decoder.checkIntegrity(), true, 'FIT CRC checksum & size must pass checkIntegrity()');

  const { messages, errors } = decoder.read();
  assert.equal(errors.length, 0, `Expected 0 FIT decoder errors, got ${JSON.stringify(errors)}`);

  const fileIdMesgs = messages.fileIdMesgs ?? [];
  assert.equal(fileIdMesgs.length, 1);
  assert.equal(fileIdMesgs[0].type, 'activity');

  // Creator + BLE Power Meter (bikePower) + BLE Trainer (bikeTrainer) + BLE HRM = 4 device_info entries
  const deviceInfoMesgs = messages.deviceInfoMesgs ?? [];
  assert.equal(deviceInfoMesgs.length, 4);
  assert.equal(deviceInfoMesgs[0].deviceIndex, 'creator');
  const powerMeterDevice = deviceInfoMesgs.find((d) => d.bleDeviceType === 'bikePower');
  assert.ok(powerMeterDevice, 'Must declare a BLE bikePower power-meter device_info entry');
  assert.equal(powerMeterDevice.manufacturer, 'wahooFitness');
  assert.ok(Number(powerMeterDevice.serialNumber) > 0);
  const trainerDevice = deviceInfoMesgs.find((d) => d.bleDeviceType === 'bikeTrainer');
  assert.ok(trainerDevice, 'Must declare a BLE bikeTrainer device_info entry');
  const hrmDevice = deviceInfoMesgs.find((d) => d.bleDeviceType === 'heartRate');
  assert.ok(hrmDevice, 'Must declare a BLE heartRate device_info entry');
  assert.equal(hrmDevice.manufacturer, 'garmin');

  // Start & StopAll timer events
  const eventMesgs = messages.eventMesgs ?? [];
  assert.equal(eventMesgs.length, 2);
  assert.equal(eventMesgs[0].eventType, 'start');
  assert.equal(eventMesgs[1].eventType, 'stopAll');

  // 40 1Hz records
  const recordMesgs = messages.recordMesgs ?? [];
  assert.equal(recordMesgs.length, 40);
  const firstRec = recordMesgs[0];
  const lastRec = recordMesgs[39];
  assert.equal(firstRec.power, 350);
  assert.equal(firstRec.accumulatedPower, 350);
  assert.equal(lastRec.accumulatedPower, 20 * 350 + 20 * 280);
  assert.equal(firstRec.heartRate, 158);
  assert.equal(firstRec.cadence, 92);
  assert.ok(Math.abs((firstRec.distance ?? 0) - 10) < 0.05);
  assert.ok(Math.abs((lastRec.distance ?? 0) - 400) < 0.05);
  assert.ok(Math.abs((firstRec.grade ?? 0) - 6.5) < 0.05);
  assert.ok(firstRec.positionLat !== undefined && lastRec.positionLat !== undefined);
  assert.ok(
    Math.abs(firstRec.positionLat - degreesToSemicircles(44.12)) < 200000,
    'First GPS lat semicircle should interpolate near start'
  );
  assert.ok(lastRec.positionLat > firstRec.positionLat, 'Latitude should advance along track');

  // Sport message
  const sportMesgs = messages.sportMesgs ?? [];
  assert.equal(sportMesgs.length, 1);
  assert.equal(sportMesgs[0].sport, 'cycling');
  assert.equal(sportMesgs[0].subSport, 'virtualActivity');

  // 2 laps (1 manual at 20s + 1 final at 40s)
  const lapMesgs = messages.lapMesgs ?? [];
  assert.equal(lapMesgs.length, 2);
  assert.equal(lapMesgs[0].sport, 'cycling');
  assert.equal(lapMesgs[0].subSport, 'virtualActivity');
  assert.equal(lapMesgs[0].lapTrigger, 'manual');
  assert.equal(lapMesgs[0].avgPower, 350);
  assert.equal(lapMesgs[0].totalWork, 20 * 350);
  assert.equal(lapMesgs[1].sport, 'cycling');
  assert.equal(lapMesgs[1].subSport, 'virtualActivity');
  assert.equal(lapMesgs[1].lapTrigger, 'sessionEnd');
  assert.equal(lapMesgs[1].avgPower, 280);
  assert.equal(lapMesgs[1].totalWork, 20 * 280);
  assert.ok(lapMesgs[0].startPositionLat !== undefined);
  assert.ok(lapMesgs[0].endPositionLong !== undefined);

  // Session message
  const sessionMesgs = messages.sessionMesgs ?? [];
  assert.equal(sessionMesgs.length, 1);
  const sess = sessionMesgs[0];
  assert.equal(sess.sport, 'cycling');
  assert.equal(sess.subSport, 'virtualActivity');
  assert.equal(sess.numLaps, 2);
  assert.equal(sess.totalElapsedTime, 40);
  assert.equal(sess.totalWork, 20 * 350 + 20 * 280);
  assert.equal(sess.thresholdPower, 320);
  assert.ok((sess.normalizedPower ?? 0) > 0);
  assert.ok((sess.intensityFactor ?? 0) > 0);
  assert.ok((sess.trainingStressScore ?? 0) > 0);

  // Activity message
  const activityMesgs = messages.activityMesgs ?? [];
  assert.equal(activityMesgs.length, 1);
  assert.equal(activityMesgs[0].numSessions, 1);
  assert.equal(activityMesgs[0].type, 'manual');
  assert.ok(activityMesgs[0].timestamp !== undefined);
  assert.ok(typeof activityMesgs[0].localTimestamp === 'number' && activityMesgs[0].localTimestamp > 0);

  // Raw binary FIT verification: assert session (global mesg 18) literally encodes field 5 (sport=2) and field 6 (sub_sport=58)
  const rawSessionFields = extractRawFitMessageFields(exported.bytes, 18);
  assert.ok(rawSessionFields, 'Raw binary FIT must contain a session (mesg 18) record');
  assert.equal(rawSessionFields.get(5), 2, 'FIT session field 5 (sport) must equal 2 (cycling)');
  assert.equal(
    rawSessionFields.get(6),
    58,
    'FIT session field 6 (sub_sport) must equal 58 (virtual_activity)'
  );
});

/**
 * Minimal binary FIT record scanner to verify exact numeric enum bytes written for a global message number.
 */
function extractRawFitMessageFields(
  bytes: Uint8Array,
  targetGlobalMesgNum: number
): Map<number, number> | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerSize = bytes[0];
  const dataSize = view.getUint32(4, true);
  const dataEnd = headerSize + dataSize;
  const defs = new Map<
    number,
    {
      arch: number;
      globalMesgNum: number;
      fields: Array<{ defNum: number; size: number }>;
    }
  >();

  let offset = headerSize;
  while (offset < dataEnd) {
    const header = bytes[offset++];
    if ((header & 0x80) !== 0) {
      // Compressed timestamp header
      const localMesg = (header >> 5) & 0x03;
      const def = defs.get(localMesg);
      if (!def) return null;
      for (const f of def.fields) offset += f.size;
      continue;
    }

    const isDefinition = (header & 0x40) !== 0;
    const hasDevFields = (header & 0x20) !== 0;
    const localMesg = header & 0x0f;

    if (isDefinition) {
      offset += 1; // reserved
      const arch = bytes[offset++];
      const littleEndian = arch === 0;
      const globalMesgNum = view.getUint16(offset, littleEndian);
      offset += 2;
      const fieldCount = bytes[offset++];
      const fields: Array<{ defNum: number; size: number }> = [];
      for (let i = 0; i < fieldCount; i++) {
        const defNum = bytes[offset++];
        const size = bytes[offset++];
        offset += 1; // baseType
        fields.push({ defNum, size });
      }
      if (hasDevFields) {
        const devCount = bytes[offset++];
        offset += devCount * 3;
      }
      defs.set(localMesg, { arch, globalMesgNum, fields });
    } else {
      const def = defs.get(localMesg);
      if (!def) return null;
      const littleEndian = def.arch === 0;
      const fieldValues = new Map<number, number>();
      for (const f of def.fields) {
        if (f.size === 1) {
          fieldValues.set(f.defNum, bytes[offset]);
        } else if (f.size === 2) {
          fieldValues.set(f.defNum, view.getUint16(offset, littleEndian));
        } else if (f.size === 4) {
          fieldValues.set(f.defNum, view.getUint32(offset, littleEndian));
        }
        offset += f.size;
      }
      if (def.globalMesgNum === targetGlobalMesgNum) {
        return fieldValues;
      }
    }
  }
  return null;
}

test('FitRecorder strictly omits heart_rate from FIT records & session when no HRM is connected', () => {
  const recorder = new FitRecorder();
  const startMs = Date.UTC(2026, 6, 14, 11, 0, 0);
  recorder.start({
    routeId: 'no-hrm',
    routeName: 'No HRM Ride',
    routeTotalDistanceMeters: 5000,
    ftpWatts: 0, // Test unconfigured FTP branch as well
    startTimestampMs: startMs,
    bleState: makeBleState({ trainerStatus: 'disconnected', hrStatus: 'disconnected' }),
  });

  for (let s = 1; s <= 5; s++) {
    recorder.stepAndMaybeRecord({
      elapsedSimSeconds: s,
      distanceMeters: s * 9,
      speedMps: 9,
      powerWatts: 240,
      cadenceRpm: 88,
      heartRateBpm: undefined, // Must be omitted!
      fallbackAltitudeMeters: 150,
      gradePercent: 0,
    });
  }

  const session = recorder.getSession()!;
  const bytes = encodeFitSessionToBytes(session);
  const dec = new Decoder(Stream.fromByteArray(bytes));
  assert.equal(dec.isFIT(), true);
  assert.equal(dec.checkIntegrity(), true);
  const { messages, errors } = dec.read();
  assert.equal(errors.length, 0);
  const recordMesgs = messages.recordMesgs ?? [];
  assert.equal(recordMesgs.length, 5);
  for (const rec of recordMesgs) {
    assert.equal(rec.heartRate, undefined, 'heartRate must be omitted when no HRM connected');
  }
  const sessionMesgs = messages.sessionMesgs ?? [];
  assert.equal(sessionMesgs[0]?.avgHeartRate, undefined);
  assert.equal(sessionMesgs[0]?.thresholdPower, undefined);
});

test('FIT backup save/load/clear preserves ride session across simulated tab reload', () => {
  const storage = makeMockStorage();
  const recorder = new FitRecorder();
  recorder.start({
    routeId: 'backup-test',
    routeName: 'Backup Route',
    routeTotalDistanceMeters: 10000,
    ftpWatts: 300,
  });
  recorder.stepAndMaybeRecord({
    elapsedSimSeconds: 1.0,
    distanceMeters: 10,
    speedMps: 10,
    powerWatts: 300,
    cadenceRpm: 90,
    fallbackAltitudeMeters: 200,
    gradePercent: 1.0,
  });

  const snap = recorder.getSession()!;
  assert.equal(saveFitBackupToStorage(snap, storage), true);

  const loaded = loadFitBackupFromStorage(storage);
  assert.ok(loaded);
  assert.equal(loaded.routeName, 'Backup Route');
  assert.equal(loaded.records.length, 1);

  clearFitBackupFromStorage(storage);
  assert.equal(loadFitBackupFromStorage(storage), null);
});

test('FitRecorder records exact real trainer watts at strict 1Hz even when paired mid-ride and syncs FTP', () => {
  const recorder = new FitRecorder();
  const startMs = Date.UTC(2026, 6, 14, 12, 0, 0);
  recorder.start({
    routeId: 'mid-ride-pair',
    routeName: 'Mid Ride Pair Test',
    routeTotalDistanceMeters: 20000,
    ftpWatts: 280,
    startTimestampMs: startMs,
    bleState: makeBleState({ trainerStatus: 'connected', trainerName: 'Tacx NEO 2T' }),
  });

  // Update FTP mid-ride
  recorder.setFtpWatts(245);

  // Simulate pairing/resuming at sim second 300.0 and stepping at 10Hz for 3.2 seconds
  for (let i = 0; i <= 32; i++) {
    const simSec = 300.0 + i * 0.1;
    recorder.stepAndMaybeRecord({
      elapsedSimSeconds: simSec,
      distanceMeters: 3000 + i * 1.25,
      speedMps: 12.5, // Pro peloton speed (~45 km/h)
      powerWatts: 195, // User's actual unscaled trainer watts
      cadenceRpm: 88,
      fallbackAltitudeMeters: 400,
      gradePercent: 1.5,
    });
  }

  const exported = recorder.exportFitBinary();
  assert.ok(exported);
  const dec = new Decoder(Stream.fromByteArray(exported.bytes));
  assert.equal(dec.isFIT(), true);
  assert.equal(dec.checkIntegrity(), true);
  const { messages, errors } = dec.read();
  assert.equal(errors.length, 0);

  // Strictly 4 samples (at 300.0, 301.0, 302.0, 303.0) — no burst backfill of 300 samples
  const records = messages.recordMesgs ?? [];
  assert.equal(records.length, 4);
  assert.ok(Math.abs((records[0].distance ?? 999) - 0) < 0.05, 'mid-ride pair record 0 distance starts at 0');
  assert.ok(Math.abs((records[3].distance ?? 0) - 37.5) < 0.05, 'mid-ride pair distance tracks only recorded session');
  for (const r of records) {
    assert.equal(r.power, 195, 'FIT record must preserve exact user trainer watts');
  }
  assert.equal(records[3].accumulatedPower, 195 * 4);

  const sess = messages.sessionMesgs?.[0];
  assert.equal(sess?.avgPower, 195);
  assert.equal(sess?.thresholdPower, 245);
  assert.ok(Math.abs((sess?.totalDistance ?? 0) - 37.5) < 0.05);
  assert.equal(sess?.totalElapsedTime, 4);
  assert.equal(sess?.totalTimerTime, 4);
  assert.ok(
    (messages.deviceInfoMesgs ?? []).some(
      (d) => d.bleDeviceType === 'bikePower' && d.manufacturer === 'tacx'
    ),
    'Must declare BLE bikePower sensor with Tacx manufacturer'
  );
});

test('FitRecorder records only resumed-session distance & duration while keeping real course GPX coordinates', () => {
  // ~60 km north-south track: lat 45.00 -> 45.54 (~60.04 km)
  const track = precomputeGpxTrackPoints([
    { lat: 45.0, lon: 6.0, ele: 500 },
    { lat: 45.27, lon: 6.0, ele: 900 },
    { lat: 45.54, lon: 6.0, ele: 1400 },
  ]);
  const expectedResumeGeo = getInterpolatedGpxPoint(35012.5, track)!;

  const recorder = new FitRecorder();
  const startMs = Date.UTC(2026, 7, 1, 8, 30, 0);
  // Start WITHOUT trackPoints first to verify async setTrackPoints() backfill also uses course distance
  recorder.start({
    routeId: 'alpine-60k',
    routeName: 'Alpine 60km Stage',
    routeTotalDistanceMeters: 60000,
    initialDistanceMeters: 35000,
    initialElapsedSimSeconds: 3000,
    ftpWatts: 300,
    startTimestampMs: startMs,
    bleState: makeBleState({ trainerStatus: 'connected', trainerName: 'Wahoo KICKR' }),
  });

  // Ride 20 seconds at 12.5 m/s = 250 m in the resumed session (course 35,000m -> 35,250m)
  for (let s = 1; s <= 20; s++) {
    recorder.stepAndMaybeRecord({
      elapsedSimSeconds: 3000 + s,
      distanceMeters: 35000 + s * 12.5,
      speedMps: 12.5,
      powerWatts: 260,
      cadenceRpm: 90,
      fallbackAltitudeMeters: 950 + s * 0.5,
      gradePercent: 4.0,
    });
    if (s === 5) {
      // Async GPX track resolves after 5 samples have already been recorded
      recorder.setTrackPoints(track);
    }
    if (s === 10) {
      recorder.triggerManualLap();
    }
  }

  const summary = recorder.getSummary();
  assert.ok(Math.abs(summary.distanceMeters - 250) < 0.05, `Expected 250m session distance, got ${summary.distanceMeters}`);
  assert.equal(summary.durationSeconds, 20);

  const exported = recorder.exportFitBinary(startMs + 20_000);
  assert.ok(exported);
  const dec = new Decoder(Stream.fromByteArray(exported.bytes));
  assert.equal(dec.isFIT(), true);
  assert.equal(dec.checkIntegrity(), true);
  const { messages, errors } = dec.read();
  assert.equal(errors.length, 0);

  const records = messages.recordMesgs ?? [];
  assert.equal(records.length, 20);
  assert.ok(Math.abs((records[0].distance ?? 0) - 12.5) < 0.05, 'First record distance should be 12.5m, not 35012.5m');
  assert.ok(Math.abs((records[19].distance ?? 0) - 250) < 0.05, 'Last record distance should be 250m, not 35250m');

  // Verify GPS lat/lon was backfilled at km 35.0125 (NOT km 0.0125!)
  assert.ok(records[0].positionLat !== undefined, 'Backfilled first record must have positionLat');
  assert.ok(
    Math.abs(records[0].positionLat - degreesToSemicircles(expectedResumeGeo.lat)) < 5000,
    'Resumed FIT GPS trace must stay positioned at km 35 on the course'
  );

  // Verify laps & session reflect only the 250m / 20s resumed session
  const laps = messages.lapMesgs ?? [];
  assert.equal(laps.length, 2);
  assert.ok(Math.abs((laps[0].totalDistance ?? 0) - 125) < 0.05);
  assert.ok(Math.abs((laps[1].totalDistance ?? 0) - 125) < 0.05);

  const sess = messages.sessionMesgs?.[0];
  assert.ok(Math.abs((sess?.totalDistance ?? 0) - 250) < 0.05);
  assert.equal(sess?.totalElapsedTime, 20);
  assert.equal(sess?.totalTimerTime, 20);
});

test('encodeFitSessionToBytes & loadFitBackupFromStorage normalize legacy resumed-race backups to session distance', () => {
  const storage = makeMockStorage();
  const startMs = Date.UTC(2026, 7, 2, 9, 0, 0);
  const legacySession = {
    version: 1 as const,
    routeId: 'legacy-resume',
    routeName: 'Legacy Resumed Stage',
    routeTotalDistanceMeters: 60000,
    ftpWatts: 280,
    serialNumber: 424242,
    startTimestampMs: startMs,
    endTimestampMs: startMs + 20_000,
    totalElapsedSeconds: 3020, // Old bug: polluted by pre-resume race clock
    sensors: [],
    manualLapEndIndices: [],
    records: Array.from({ length: 20 }, (_, i) => ({
      elapsedSec: 3001 + i,
      timestampMs: startMs + i * 1000,
      distanceMeters: 35000 + i * 10, // Old bug: raw course distance
      speedMps: 10,
      powerWatts: 250,
      cadenceRpm: 88,
      altitudeMeters: 800,
      gradePercent: 2,
    })),
  };

  assert.equal(saveFitBackupToStorage(legacySession, storage), true);
  const loaded = loadFitBackupFromStorage(storage);
  assert.ok(loaded);
  assert.equal(loaded.records[0].distanceMeters, 0);
  assert.equal(loaded.records[19].distanceMeters, 190);
  assert.equal(loaded.totalElapsedSeconds, 20);

  // Direct encoding of un-normalized legacy session also strips pre-resume offset
  const bytes = encodeFitSessionToBytes(legacySession);
  const dec = new Decoder(Stream.fromByteArray(bytes));
  assert.equal(dec.checkIntegrity(), true);
  const { messages, errors } = dec.read();
  assert.equal(errors.length, 0);
  assert.equal(messages.recordMesgs?.[0]?.distance, 0);
  assert.equal(messages.recordMesgs?.[19]?.distance, 190);
  assert.equal(messages.sessionMesgs?.[0]?.totalDistance, 190);
  assert.equal(messages.sessionMesgs?.[0]?.totalElapsedTime, 20);
});

test('FitRecorder encodes mixed time (auto workout step) and manual laps with accurate live active-lap summary', () => {
  const recorder = new FitRecorder();
  const startMs = Date.UTC(2026, 11, 28, 8, 0, 0);
  recorder.start({
    routeId: 'workout-laps',
    routeName: 'Workout Lap Test',
    routeTotalDistanceMeters: 10000,
    ftpWatts: 280,
    startTimestampMs: startMs,
    bleState: makeBleState({ trainerStatus: 'connected', trainerName: 'Stages SB200' }),
  });

  // Lap 1 (10s @ 180W) -> auto 'time' step transition
  for (let s = 1; s <= 10; s++) {
    recorder.stepAndMaybeRecord({
      elapsedSimSeconds: s,
      distanceMeters: s * 8,
      speedMps: 8,
      powerWatts: 180,
      cadenceRpm: 85,
      fallbackAltitudeMeters: 100,
      gradePercent: 0,
    });
  }
  const lap1 = recorder.triggerLap('time');
  assert.deepEqual(lap1, {
    completedLapNumber: 1,
    totalLapsNow: 2,
    completedLapAvgPowerWatts: 180,
    completedLapDurationSeconds: 10,
  });

  // Lap 2 (first 5s @ 300W) -> check live active-lap summary before closing
  for (let s = 11; s <= 15; s++) {
    recorder.stepAndMaybeRecord({
      elapsedSimSeconds: s,
      distanceMeters: s * 8,
      speedMps: 8,
      powerWatts: 300,
      cadenceRpm: 95,
      fallbackAltitudeMeters: 100,
      gradePercent: 0,
    });
  }
  const midSummary = recorder.getSummary();
  assert.equal(midSummary.currentLapNumber, 2);
  assert.equal(midSummary.currentLapDurationSeconds, 5);
  assert.equal(midSummary.currentLapAvgPowerWatts, 300);

  // Close Lap 2 with 'manual' trigger (e.g., user pressed Next interval)
  const lap2 = recorder.triggerLap('manual');
  assert.deepEqual(lap2, {
    completedLapNumber: 2,
    totalLapsNow: 3,
    completedLapAvgPowerWatts: 300,
    completedLapDurationSeconds: 5,
  });

  // Lap 3 (10s @ 150W) -> closed by sessionEnd on export
  for (let s = 16; s <= 25; s++) {
    recorder.stepAndMaybeRecord({
      elapsedSimSeconds: s,
      distanceMeters: s * 8,
      speedMps: 8,
      powerWatts: 150,
      cadenceRpm: 80,
      fallbackAltitudeMeters: 100,
      gradePercent: 0,
    });
  }
  const finalSummary = recorder.getSummary();
  assert.equal(finalSummary.currentLapNumber, 3);
  assert.equal(finalSummary.currentLapDurationSeconds, 10);
  assert.equal(finalSummary.currentLapAvgPowerWatts, 150);

  const exported = recorder.exportFitBinary(startMs + 25_000);
  assert.ok(exported);
  const dec = new Decoder(Stream.fromByteArray(exported.bytes));
  assert.equal(dec.checkIntegrity(), true);
  const { messages, errors } = dec.read();
  assert.equal(errors.length, 0);

  const laps = messages.lapMesgs ?? [];
  assert.equal(laps.length, 3);
  assert.equal(laps[0].lapTrigger, 'time');
  assert.equal(laps[0].avgPower, 180);
  assert.equal(laps[0].totalElapsedTime, 10);
  assert.equal(laps[1].lapTrigger, 'manual');
  assert.equal(laps[1].avgPower, 300);
  assert.equal(laps[1].totalElapsedTime, 5);
  assert.equal(laps[2].lapTrigger, 'sessionEnd');
  assert.equal(laps[2].avgPower, 150);
  assert.equal(laps[2].totalElapsedTime, 10);
});

