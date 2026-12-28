/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  Encoder,
  Profile,
  Utils,
  type ActivityMesg,
  type DeviceInfoMesg,
  type EventMesg,
  type FileIdMesg,
  type LapMesg,
  type RecordMesg,
  type SessionMesg,
  type SportMesg,
} from '@garmin/fitsdk';
import { getInterpolatedGpxPoint } from './gpxParser.ts';
import { BluetoothTelemetryState, GpxTrackPoint } from './types.ts';
import { appHeavyStorage, type StorageLike } from './appStorage.ts';

export const FIT_BACKUP_STORAGE_KEY = 'velopixel_fit_backup_v1';

export interface FitDeviceSensorInfo {
  role: 'trainer' | 'hrm' | 'power_meter';
  name: string;
  batteryPercent?: number;
  batteryStatus?: 'new' | 'good' | 'ok' | 'low' | 'critical' | 'charging' | 'unknown';
}

export interface FitRecordSample {
  elapsedSec: number; // Session elapsed seconds from recording start
  timestampMs: number; // UTC wall-clock ms
  distanceMeters: number; // Session-relative cumulative distance in meters (starts at 0)
  courseDistanceMeters?: number; // Absolute course road distance in meters for GPX interpolation
  speedMps: number;
  powerWatts: number;
  cadenceRpm: number;
  heartRateBpm?: number; // Undefined if no HRM is connected
  altitudeMeters: number;
  gradePercent: number;
  latDegrees?: number;
  lonDegrees?: number;
  leftRightBalance?: number;
  temperatureC?: number;
}

export interface FitLapRange {
  lapIndex: number;
  startSampleIndex: number;
  endSampleIndex: number; // Exclusive
  trigger: 'manual' | 'time' | 'sessionEnd';
  endTimestampMs: number;
}

export interface FitRideSession {
  version: 1;
  routeId: string;
  routeName: string;
  workoutTitle?: string;
  routeTotalDistanceMeters: number;
  courseStartDistanceMeters?: number; // Absolute course road distance when this FIT session started
  riderName?: string;
  ftpWatts: number;
  serialNumber: number;
  startTimestampMs: number;
  endTimestampMs: number;
  totalElapsedSeconds: number;
  sensors: FitDeviceSensorInfo[];
  records: FitRecordSample[];
  manualLapEndIndices: number[]; // Sample indices where manual or workout-step lap splits occurred
  lapTriggersByEndIndex?: Record<number, 'manual' | 'time'>;
}

export interface FitSummaryStats {
  sampleCount: number;
  lapCount: number;
  durationSeconds: number;
  distanceMeters: number;
  avgSpeedMps: number;
  maxSpeedMps: number;
  avgPowerWatts: number;
  maxPowerWatts: number;
  normalizedPowerWatts: number;
  avgCadenceRpm: number;
  maxCadenceRpm: number;
  avgHeartRateBpm?: number;
  maxHeartRateBpm?: number;
  totalAscentMeters: number;
  totalDescentMeters: number;
  totalWorkJoules: number;
  totalCalories: number;
  intensityFactor?: number;
  trainingStressScore?: number;
  currentLapNumber?: number;
  currentLapDurationSeconds?: number;
  currentLapAvgPowerWatts?: number;
}

export type { StorageLike };


/**
 * Converts latitude or longitude in decimal degrees to Garmin FIT semicircles
 * (32-bit signed integer representation: deg * 2^31 / 180).
 */
export function degreesToSemicircles(degrees: number): number {
  return Math.round(degrees * (Math.pow(2, 31) / 180));
}

/**
 * Converts UTC epoch milliseconds to Garmin FIT DateTime (integer seconds since 1989-12-31T00:00:00Z).
 */
export function toFitTimestamp(utcMs: number): number {
  return Math.round(Utils.convertDateToDateTime(new Date(utcMs)));
}

/**
 * Converts UTC epoch milliseconds to FIT LocalDateTime (adjusted for local timezone offset).
 */
export function toFitLocalTimestamp(utcMs: number): number {
  const date = new Date(utcMs);
  const utcFitSec = toFitTimestamp(utcMs);
  const tzOffsetSec = date.getTimezoneOffset() * 60;
  return Math.max(0, Math.round(utcFitSec - tzOffsetSec));
}

/**
 * Computes Coggan Normalized Power (NP) from 1Hz power samples using a 30-second
 * rolling average raised to the 4th power.
 */
export function computeNormalizedPower(powerSamples1Hz: number[]): number {
  if (!powerSamples1Hz || powerSamples1Hz.length === 0) return 0;
  const n = powerSamples1Hz.length;
  if (n < 30) {
    const mean = powerSamples1Hz.reduce((acc, p) => acc + Math.max(0, p), 0) / n;
    return Math.round(mean);
  }

  let windowSum = 0;
  let fourthPowerSum = 0;
  let windowCount = 0;

  for (let i = 0; i < n; i++) {
    windowSum += Math.max(0, powerSamples1Hz[i]);
    if (i >= 30) {
      windowSum -= Math.max(0, powerSamples1Hz[i - 30]);
    }
    if (i >= 29) {
      const avg30 = windowSum / 30;
      fourthPowerSum += Math.pow(avg30, 4);
      windowCount++;
    }
  }

  if (windowCount === 0) return 0;
  return Math.round(Math.pow(fourthPowerSum / windowCount, 0.25));
}

/**
 * Computes lap or session summary metrics over a slice of 1Hz FIT record samples.
 */
export function computeSummaryFromRecords(
  records: FitRecordSample[],
  options: {
    startDistanceMeters?: number;
    ftpWatts?: number;
    totalElapsedSecondsOverride?: number;
    lapCount?: number;
  } = {}
): FitSummaryStats {
  const count = records.length;
  const lapCount = options.lapCount ?? 1;
  if (count === 0) {
    return {
      sampleCount: 0,
      lapCount,
      durationSeconds: 0,
      distanceMeters: 0,
      avgSpeedMps: 0,
      maxSpeedMps: 0,
      avgPowerWatts: 0,
      maxPowerWatts: 0,
      normalizedPowerWatts: 0,
      avgCadenceRpm: 0,
      maxCadenceRpm: 0,
      totalAscentMeters: 0,
      totalDescentMeters: 0,
      totalWorkJoules: 0,
      totalCalories: 0,
    };
  }

  const first = records[0];
  const last = records[count - 1];
  const timerSeconds = count;
  const durationSeconds = Math.max(
    timerSeconds,
    options.totalElapsedSecondsOverride ??
      Math.max(1, Math.round((last.timestampMs - first.timestampMs) / 1000) + 1)
  );

  const baselineDistance = options.startDistanceMeters ?? first.distanceMeters;
  const distanceMeters = Math.max(0, last.distanceMeters - baselineDistance);

  let speedSum = 0;
  let maxSpeed = 0;
  let powerSum = 0;
  let maxPower = 0;
  let cadSum = 0;
  let cadCount = 0;
  let maxCad = 0;
  let hrSum = 0;
  let hrCount = 0;
  let maxHr = 0;
  let totalAscent = 0;
  let totalDescent = 0;
  const powers: number[] = [];

  for (let i = 0; i < count; i++) {
    const r = records[i];
    const spd = Math.max(0, r.speedMps);
    const pwr = Math.max(0, r.powerWatts);
    const cad = Math.max(0, r.cadenceRpm);

    speedSum += spd;
    if (spd > maxSpeed) maxSpeed = spd;

    powerSum += pwr;
    if (pwr > maxPower) maxPower = pwr;
    powers.push(pwr);

    if (cad > 0) {
      cadSum += cad;
      cadCount++;
    }
    if (cad > maxCad) maxCad = cad;

    if (r.heartRateBpm !== undefined && r.heartRateBpm > 0) {
      hrSum += r.heartRateBpm;
      hrCount++;
      if (r.heartRateBpm > maxHr) maxHr = r.heartRateBpm;
    }

    if (i > 0) {
      const altDelta = r.altitudeMeters - records[i - 1].altitudeMeters;
      if (altDelta > 0) {
        totalAscent += altDelta;
      } else if (altDelta < 0) {
        totalDescent += Math.abs(altDelta);
      }
    }
  }

  const avgSpeedMps = speedSum / count;
  const avgPowerWatts = Math.round(powerSum / count);
  const normalizedPowerWatts = computeNormalizedPower(powers);
  const totalWorkJoules = Math.round(powerSum); // 1Hz sampling: sum(watts * 1s)
  const totalCalories = Math.round(totalWorkJoules / 1000); // ~24% human efficiency => 1 kJ ≈ 1 kcal

  const ftp = options.ftpWatts ?? 0;
  let intensityFactor: number | undefined;
  let trainingStressScore: number | undefined;
  if (ftp > 0 && timerSeconds > 0) {
    intensityFactor = Math.round((normalizedPowerWatts / ftp) * 1000) / 1000;
    const rawTss = ((timerSeconds * normalizedPowerWatts * intensityFactor) / (ftp * 3600)) * 100;
    trainingStressScore = Math.round(rawTss * 10) / 10;
  }

  return {
    sampleCount: count,
    lapCount,
    durationSeconds,
    distanceMeters,
    avgSpeedMps,
    maxSpeedMps: maxSpeed,
    avgPowerWatts,
    maxPowerWatts: Math.round(maxPower),
    normalizedPowerWatts,
    avgCadenceRpm: cadCount > 0 ? Math.round(cadSum / cadCount) : 0,
    maxCadenceRpm: Math.round(maxCad),
    ...(hrCount > 0
      ? {
          avgHeartRateBpm: Math.round(hrSum / hrCount),
          maxHeartRateBpm: Math.round(maxHr),
        }
      : {}),
    totalAscentMeters: Math.round(totalAscent),
    totalDescentMeters: Math.round(totalDescent),
    totalWorkJoules,
    totalCalories,
    ...(intensityFactor !== undefined ? { intensityFactor } : {}),
    ...(trainingStressScore !== undefined ? { trainingStressScore } : {}),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function inferSensorManufacturer(sensorName: string): DeviceInfoMesg['manufacturer'] {
  const n = (sensorName || '').toLowerCase();
  if (n.includes('wahoo') || n.includes('kickr') || n.includes('tickr')) return 'wahooFitness';
  if (n.includes('tacx') || n.includes('neo') || n.includes('flux')) return 'tacx';
  if (n.includes('elite') || n.includes('direto') || n.includes('suito') || n.includes('justo')) {
    return 'elite';
  }
  if (n.includes('saris') || n.includes('hammer') || n.includes('cycleops')) return 'saris';
  if (n.includes('stages')) return 'stagesCycling';
  if (n.includes('favero') || n.includes('assioma')) return 'faveroElectronics';
  if (n.includes('garmin') || n.includes('rally') || n.includes('vector') || n.includes('hrm-')) {
    return 'garmin';
  }
  if (n.includes('zwift')) return 'zwift';
  if (n.includes('wattbike')) return 'wattbike';
  if (n.includes('quarq')) return 'quarq';
  if (n.includes('srm')) return 'srm';
  if (n.includes('bkool')) return 'bkool';
  if (n.includes('kinetic')) return 'kinetic';
  return 'development';
}

function buildLapRanges(session: FitRideSession): FitLapRange[] {
  const n = session.records.length;
  if (n === 0) return [];

  const splitPoints = Array.from(
    new Set(
      (session.manualLapEndIndices || []).filter((idx) => Number.isInteger(idx) && idx > 0 && idx < n)
    )
  ).sort((a, b) => a - b);

  const ranges: FitLapRange[] = [];
  let start = 0;

  for (let i = 0; i < splitPoints.length; i++) {
    const end = splitPoints[i];
    if (end > start) {
      const explicitTrigger = session.lapTriggersByEndIndex?.[end];
      ranges.push({
        lapIndex: ranges.length,
        startSampleIndex: start,
        endSampleIndex: end,
        trigger: explicitTrigger === 'time' ? 'time' : 'manual',
        endTimestampMs: session.records[end - 1].timestampMs + 1000,
      });
      start = end;
    }
  }

  ranges.push({
    lapIndex: ranges.length,
    startSampleIndex: start,
    endSampleIndex: n,
    trigger: 'sessionEnd',
    endTimestampMs: Math.max(session.endTimestampMs, session.records[n - 1].timestampMs + 1000),
  });

  return ranges;
}

/**
 * Normalizes legacy FIT sessions (e.g. saved backups from resumed races recorded before
 * session-relative distance tracking) so record distances, lap/session totalDistance,
 * and totalElapsedSeconds reflect only the recorded session rather than cumulative event totals.
 */
export function normalizeFitSessionForExport(session: FitRideSession): FitRideSession {
  if (!session || session.records.length === 0) return session;
  if (session.courseStartDistanceMeters !== undefined) return session;

  const first = session.records[0];
  const last = session.records[session.records.length - 1];
  const legacyOffsetThreshold = Math.max(100, Math.max(0, first.speedMps) * 5);
  if (first.distanceMeters <= legacyOffsetThreshold) {
    return session;
  }

  const distOffset = first.distanceMeters;
  let prevDist = 0;
  const normalizedRecords = session.records.map((r, idx) => {
    const shifted = Math.max(prevDist, Math.max(0, r.distanceMeters - distOffset));
    prevDist = shifted;
    const wallElapsed = Math.max(idx, Math.round((r.timestampMs - first.timestampMs) / 1000));
    return {
      ...r,
      elapsedSec: wallElapsed,
      distanceMeters: shifted,
      courseDistanceMeters: r.courseDistanceMeters ?? r.distanceMeters,
    };
  });

  const wallDurationSec = Math.max(
    normalizedRecords.length,
    Math.round((last.timestampMs - first.timestampMs) / 1000) + 1
  );
  const normalizedElapsed =
    session.totalElapsedSeconds > wallDurationSec + 60
      ? wallDurationSec
      : Math.max(normalizedRecords.length, session.totalElapsedSeconds);

  return {
    ...session,
    courseStartDistanceMeters: distOffset,
    totalElapsedSeconds: normalizedElapsed,
    records: normalizedRecords,
  };
}

/**
 * Compiles a recorded ride session into a compliant binary Garmin FIT activity file
 * using @garmin/fitsdk's Encoder in the exact canonical message sequence:
 *   1. file_id
 *   2. device_info (game + connected sensors)
 *   3. event (timer start)
 *   4. record (1Hz samples)
 *   5. event (timer stopAll)
 *   6. lap (manual & final laps)
 *   7. session (sport='cycling', subSport='virtualActivity')
 *   8. activity
 */
export function encodeFitSessionToBytes(rawSession: FitRideSession): Uint8Array {
  const session = normalizeFitSessionForExport(rawSession);
  const encoder = new Encoder();
  const records = session.records;
  const startMs = records[0]?.timestampMs ?? session.startTimestampMs;
  const endMs = Math.max(
    startMs + records.length * 1000,
    session.endTimestampMs,
    records.length > 0 ? records[records.length - 1].timestampMs + 1000 : session.startTimestampMs
  );

  const startFitTime = toFitTimestamp(startMs);
  const endFitTime = toFitTimestamp(endMs);
  const serialNumber = (session.serialNumber >>> 0) || 100001;

  // 1. FILE_ID
  const fileIdMesg: FileIdMesg = {
    type: 'activity',
    manufacturer: 'development',
    product: 1,
    serialNumber,
    timeCreated: startFitTime,
    productName: 'VeloPixel Sim',
  };
  encoder.onMesg(Profile.MesgNum.FILE_ID, fileIdMesg);

  // 2. DEVICE_INFO (creator/game + connected BLE sensors)
  const creatorDeviceMesg: DeviceInfoMesg = {
    deviceIndex: 'creator',
    manufacturer: 'development',
    product: 1,
    serialNumber,
    softwareVersion: 1.0,
    sourceType: 'local',
    productName: 'VeloPixel Sim',
    timestamp: startFitTime,
  };
  encoder.onMesg(Profile.MesgNum.DEVICE_INFO, creatorDeviceMesg);

  // Ensure a dedicated BLE bikePower (power_meter) sensor is always declared alongside
  // any smart trainer (or whenever power samples are present) so platforms like Strava
  // and Garmin Connect trust the recorded real power stream instead of estimating watts
  // from pro-scaled speed/distance/grade.
  const effectiveSensors: FitDeviceSensorInfo[] = [...(session.sensors || [])];
  const hasPowerMeterSensor = effectiveSensors.some((s) => s.role === 'power_meter');
  if (!hasPowerMeterSensor) {
    const trainerSensor = effectiveSensors.find((s) => s.role === 'trainer');
    const hasRecordedPower = records.some((r) => r.powerWatts > 0);
    if (trainerSensor) {
      effectiveSensors.unshift({
        role: 'power_meter',
        name: trainerSensor.name,
        batteryPercent: trainerSensor.batteryPercent,
        batteryStatus: trainerSensor.batteryStatus,
      });
    } else if (hasRecordedPower) {
      effectiveSensors.unshift({
        role: 'power_meter',
        name: 'BLE Power Meter',
      });
    }
  }

  const seenSensorKeys = new Set<string>();
  let nextSensorIndex = 1;
  for (const sensor of effectiveSensors) {
    const key = `${sensor.role}:${sensor.name}`;
    if (seenSensorKeys.has(key)) continue;
    seenSensorKeys.add(key);

    const sensorIndex = nextSensorIndex++;
    const bleDeviceTypeNum =
      sensor.role === 'hrm' ? 1 : sensor.role === 'power_meter' ? 2 : 7; // 1=heartRate, 2=bikePower, 7=bikeTrainer
    const sensorSerial = ((serialNumber + sensorIndex) >>> 0) || sensorIndex;
    const sensorDeviceMesg: DeviceInfoMesg = {
      deviceIndex: sensorIndex,
      deviceType: bleDeviceTypeNum,
      manufacturer: inferSensorManufacturer(sensor.name),
      serialNumber: sensorSerial,
      sourceType: 'bluetoothLowEnergy',
      productName: sensor.name.slice(0, 24),
      ...(sensor.batteryStatus ? { batteryStatus: sensor.batteryStatus } : {}),
      ...(sensor.batteryPercent !== undefined
        ? { batteryLevel: clamp(Math.round(sensor.batteryPercent), 0, 100) }
        : {}),
      timestamp: startFitTime,
    };
    encoder.onMesg(Profile.MesgNum.DEVICE_INFO, sensorDeviceMesg);
  }

  // 2b. SPORT message (cycling + virtualActivity = sport 2, sub_sport 58)
  const sportMesg: SportMesg = {
    sport: 'cycling',
    subSport: 'virtualActivity',
    name: 'Virtual Ride',
  };
  encoder.onMesg(Profile.MesgNum.SPORT, sportMesg);

  // 3. EVENT (Timer Start)
  const startEventMesg: EventMesg = {
    timestamp: startFitTime,
    event: 'timer',
    eventType: 'start',
    eventGroup: 0,
  };
  encoder.onMesg(Profile.MesgNum.EVENT, startEventMesg);

  // 4. RECORD messages (1Hz telemetry)
  let accumulatedPower = 0;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const recTime = toFitTimestamp(r.timestampMs);
    const speedClamped = clamp(r.speedMps, 0, 65.0);
    const altClamped = clamp(r.altitudeMeters, -490, 12000);
    const gradeClamped = clamp(r.gradePercent, -99.9, 99.9);
    const powerClamped = clamp(Math.round(r.powerWatts), 0, 65000);
    const cadenceClamped = clamp(Math.round(r.cadenceRpm), 0, 254);
    accumulatedPower = (accumulatedPower + powerClamped) >>> 0;

    const mesg: RecordMesg = {
      timestamp: recTime,
      distance: Math.max(0, Math.round(r.distanceMeters * 100) / 100),
      speed: Math.round(speedClamped * 1000) / 1000,
      enhancedSpeed: Math.round(Math.max(0, r.speedMps) * 1000) / 1000,
      power: powerClamped,
      accumulatedPower,
      cadence: cadenceClamped,
      altitude: Math.round(altClamped * 10) / 10,
      enhancedAltitude: Math.round(altClamped * 10) / 10,
      grade: Math.round(gradeClamped * 100) / 100,
    };

    if (r.heartRateBpm !== undefined && r.heartRateBpm > 0) {
      mesg.heartRate = clamp(Math.round(r.heartRateBpm), 1, 254);
    }
    if (
      r.latDegrees !== undefined &&
      r.lonDegrees !== undefined &&
      Number.isFinite(r.latDegrees) &&
      Number.isFinite(r.lonDegrees)
    ) {
      mesg.positionLat = degreesToSemicircles(r.latDegrees);
      mesg.positionLong = degreesToSemicircles(r.lonDegrees);
    }
    if (r.leftRightBalance !== undefined && Number.isFinite(r.leftRightBalance)) {
      mesg.leftRightBalance = clamp(Math.round(r.leftRightBalance), 0, 255);
    }
    if (r.temperatureC !== undefined && Number.isFinite(r.temperatureC)) {
      mesg.temperature = clamp(Math.round(r.temperatureC), -127, 127);
    }

    encoder.onMesg(Profile.MesgNum.RECORD, mesg);
  }

  // 5. EVENT (Timer Stop All)
  const stopEventMesg: EventMesg = {
    timestamp: endFitTime,
    event: 'timer',
    eventType: 'stopAll',
    eventGroup: 0,
  };
  encoder.onMesg(Profile.MesgNum.EVENT, stopEventMesg);

  // 6. LAP message(s)
  const lapRanges = buildLapRanges(session);
  for (const lap of lapRanges) {
    const slice = records.slice(lap.startSampleIndex, lap.endSampleIndex);
    const prevEndDist =
      lap.startSampleIndex > 0 ? records[lap.startSampleIndex - 1].distanceMeters : 0;
    const lapStartMs = slice[0]?.timestampMs ?? startMs;
    const lapEndMs = lap.endTimestampMs;
    const lapElapsedSec = Math.max(slice.length, (lapEndMs - lapStartMs) / 1000);
    const lapStats = computeSummaryFromRecords(slice, {
      startDistanceMeters: prevEndDist,
      ftpWatts: session.ftpWatts,
      totalElapsedSecondsOverride: lapElapsedSec,
      lapCount: 1,
    });

    const firstCoord = slice.find((s) => s.latDegrees !== undefined && s.lonDegrees !== undefined);
    const lastCoord = [...slice]
      .reverse()
      .find((s) => s.latDegrees !== undefined && s.lonDegrees !== undefined);

    const lapMesg: LapMesg = {
      messageIndex: lap.lapIndex,
      timestamp: toFitTimestamp(lapEndMs),
      startTime: toFitTimestamp(lapStartMs),
      event: 'lap',
      eventType: 'stop',
      lapTrigger: lap.trigger,
      sport: 'cycling',
      subSport: 'virtualActivity',
      totalElapsedTime: Math.round(lapElapsedSec * 1000) / 1000,
      totalTimerTime: slice.length,
      totalDistance: Math.round(lapStats.distanceMeters * 100) / 100,
      totalWork: lapStats.totalWorkJoules,
      totalCalories: clamp(lapStats.totalCalories, 0, 65534),
      avgSpeed: Math.round(clamp(lapStats.avgSpeedMps, 0, 65) * 1000) / 1000,
      enhancedAvgSpeed: Math.round(Math.max(0, lapStats.avgSpeedMps) * 1000) / 1000,
      maxSpeed: Math.round(clamp(lapStats.maxSpeedMps, 0, 65) * 1000) / 1000,
      enhancedMaxSpeed: Math.round(Math.max(0, lapStats.maxSpeedMps) * 1000) / 1000,
      avgPower: clamp(lapStats.avgPowerWatts, 0, 65534),
      maxPower: clamp(lapStats.maxPowerWatts, 0, 65534),
      normalizedPower: clamp(lapStats.normalizedPowerWatts, 0, 65534),
      avgCadence: clamp(lapStats.avgCadenceRpm, 0, 254),
      maxCadence: clamp(lapStats.maxCadenceRpm, 0, 254),
      totalAscent: clamp(lapStats.totalAscentMeters, 0, 65534),
      totalDescent: clamp(lapStats.totalDescentMeters, 0, 65534),
    };

    if (lapStats.avgHeartRateBpm !== undefined && lapStats.maxHeartRateBpm !== undefined) {
      lapMesg.avgHeartRate = clamp(lapStats.avgHeartRateBpm, 1, 254);
      lapMesg.maxHeartRate = clamp(lapStats.maxHeartRateBpm, 1, 254);
    }
    if (firstCoord?.latDegrees !== undefined && firstCoord?.lonDegrees !== undefined) {
      lapMesg.startPositionLat = degreesToSemicircles(firstCoord.latDegrees);
      lapMesg.startPositionLong = degreesToSemicircles(firstCoord.lonDegrees);
    }
    if (lastCoord?.latDegrees !== undefined && lastCoord?.lonDegrees !== undefined) {
      lapMesg.endPositionLat = degreesToSemicircles(lastCoord.latDegrees);
      lapMesg.endPositionLong = degreesToSemicircles(lastCoord.lonDegrees);
    }

    encoder.onMesg(Profile.MesgNum.LAP, lapMesg);
  }

  // 7. SESSION message
  const totalElapsedSec = Math.max(
    records.length,
    session.totalElapsedSeconds,
    (endMs - startMs) / 1000
  );
  const totalTimerSec = records.length;
  const overallStats = computeSummaryFromRecords(records, {
    startDistanceMeters: 0,
    ftpWatts: session.ftpWatts,
    totalElapsedSecondsOverride: totalElapsedSec,
    lapCount: Math.max(1, lapRanges.length),
  });

  const firstGeo = records.find((s) => s.latDegrees !== undefined && s.lonDegrees !== undefined);
  const lastGeo = [...records]
    .reverse()
    .find((s) => s.latDegrees !== undefined && s.lonDegrees !== undefined);

  const sessionMesg: SessionMesg = {
    messageIndex: 0,
    timestamp: endFitTime,
    startTime: startFitTime,
    event: 'session',
    eventType: 'stop',
    trigger: 'activityEnd',
    sport: 'cycling',
    subSport: 'virtualActivity',
    firstLapIndex: 0,
    numLaps: Math.max(1, lapRanges.length),
    totalElapsedTime: Math.round(totalElapsedSec * 1000) / 1000,
    totalTimerTime: totalTimerSec,
    totalDistance: Math.round(overallStats.distanceMeters * 100) / 100,
    totalWork: overallStats.totalWorkJoules,
    totalCalories: clamp(overallStats.totalCalories, 0, 65534),
    avgSpeed: Math.round(clamp(overallStats.avgSpeedMps, 0, 65) * 1000) / 1000,
    enhancedAvgSpeed: Math.round(Math.max(0, overallStats.avgSpeedMps) * 1000) / 1000,
    maxSpeed: Math.round(clamp(overallStats.maxSpeedMps, 0, 65) * 1000) / 1000,
    enhancedMaxSpeed: Math.round(Math.max(0, overallStats.maxSpeedMps) * 1000) / 1000,
    avgPower: clamp(overallStats.avgPowerWatts, 0, 65534),
    maxPower: clamp(overallStats.maxPowerWatts, 0, 65534),
    normalizedPower: clamp(overallStats.normalizedPowerWatts, 0, 65534),
    avgCadence: clamp(overallStats.avgCadenceRpm, 0, 254),
    maxCadence: clamp(overallStats.maxCadenceRpm, 0, 254),
    totalAscent: clamp(overallStats.totalAscentMeters, 0, 65534),
    totalDescent: clamp(overallStats.totalDescentMeters, 0, 65534),
  };

  if (session.ftpWatts > 0) {
    sessionMesg.thresholdPower = clamp(Math.round(session.ftpWatts), 1, 65534);
    if (overallStats.intensityFactor !== undefined) {
      sessionMesg.intensityFactor = clamp(overallStats.intensityFactor, 0, 60);
    }
    if (overallStats.trainingStressScore !== undefined) {
      sessionMesg.trainingStressScore = clamp(overallStats.trainingStressScore, 0, 6000);
    }
  }
  if (overallStats.avgHeartRateBpm !== undefined && overallStats.maxHeartRateBpm !== undefined) {
    sessionMesg.avgHeartRate = clamp(overallStats.avgHeartRateBpm, 1, 254);
    sessionMesg.maxHeartRate = clamp(overallStats.maxHeartRateBpm, 1, 254);
  }
  if (firstGeo?.latDegrees !== undefined && firstGeo?.lonDegrees !== undefined) {
    sessionMesg.startPositionLat = degreesToSemicircles(firstGeo.latDegrees);
    sessionMesg.startPositionLong = degreesToSemicircles(firstGeo.lonDegrees);
  }
  if (lastGeo?.latDegrees !== undefined && lastGeo?.lonDegrees !== undefined) {
    sessionMesg.endPositionLat = degreesToSemicircles(lastGeo.latDegrees);
    sessionMesg.endPositionLong = degreesToSemicircles(lastGeo.lonDegrees);
  }

  encoder.onMesg(Profile.MesgNum.SESSION, sessionMesg);

  // 8. ACTIVITY message
  const activityMesg: ActivityMesg = {
    timestamp: endFitTime,
    totalTimerTime: totalTimerSec,
    numSessions: 1,
    type: 'manual',
    event: 'activity',
    eventType: 'stop',
    localTimestamp: toFitLocalTimestamp(endMs),
  };
  encoder.onMesg(Profile.MesgNum.ACTIVITY, activityMesg);

  return encoder.close();
}

/**
 * Formats filename strictly as YYYY-MM-DD-HH-MM-SS-[CourseName].fit
 */
export function buildFitFilename(routeName: string, startTimestampMs: number): string {
  const d = new Date(startTimestampMs);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const datePart = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(
    d.getHours()
  )}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`;

  const cleanCourse = (routeName || 'VeloPixel_Ride')
    .replace(/\.gpx$/i, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'VeloPixel_Ride';

  return `${datePart}-${cleanCourse}.fit`;
}

/**
 * Triggers a standard browser Blob download (application/octet-stream) for a FIT file.
 */
export function triggerFitFileDownload(bytes: Uint8Array, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => {
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  }, 1500);
}

/**
 * Persists the current/latest ride session to localStorage so telemetry survives
 * accidental tab reloads or closures.
 */
export function saveFitBackupToStorage(
  session: FitRideSession,
  storageArg?: StorageLike | null
): boolean {
  const storage = storageArg ?? appHeavyStorage;
  if (!storage || session.records.length === 0) return false;
  try {
    storage.setItem(FIT_BACKUP_STORAGE_KEY, JSON.stringify(session));
    return true;
  } catch {
    return false;
  }
}

export function loadFitBackupFromStorage(
  storageArg?: StorageLike | null
): FitRideSession | null {
  const storage = storageArg ?? appHeavyStorage;
  if (!storage) return null;
  try {
    const raw = storage.getItem(FIT_BACKUP_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as FitRideSession;
    if (
      parsed &&
      parsed.version === 1 &&
      typeof parsed.routeName === 'string' &&
      Array.isArray(parsed.records)
    ) {
      const validRecords = parsed.records.filter(
        (r) =>
          Boolean(r) &&
          typeof r.timestampMs === 'number' &&
          Number.isFinite(r.timestampMs) &&
          typeof r.distanceMeters === 'number' &&
          Number.isFinite(r.distanceMeters) &&
          typeof r.speedMps === 'number' &&
          Number.isFinite(r.speedMps) &&
          typeof r.powerWatts === 'number' &&
          Number.isFinite(r.powerWatts) &&
          typeof r.cadenceRpm === 'number' &&
          Number.isFinite(r.cadenceRpm) &&
          typeof r.altitudeMeters === 'number' &&
          Number.isFinite(r.altitudeMeters)
      );
      if (validRecords.length > 0) {
        return normalizeFitSessionForExport({
          ...parsed,
          records: validRecords,
        });
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function clearFitBackupFromStorage(storageArg?: StorageLike | null): void {
  const storage = storageArg ?? appHeavyStorage;
  if (!storage) return;
  try {
    if (storage.removeItem) {
      storage.removeItem(FIT_BACKUP_STORAGE_KEY);
    } else {
      storage.setItem(FIT_BACKUP_STORAGE_KEY, '');
    }
  } catch {}
}

/**
 * Stateful 1Hz FIT Activity Recorder service used during active rides.
 */
export class FitRecorder {
  private session: FitRideSession | null = null;
  private trackPoints: GpxTrackPoint[] | undefined = undefined;
  private nextSampleSimSec = 0;
  private sessionStartDistanceMeters = 0;
  private sessionStartElapsedSimSec = 0;

  public start(params: {
    routeId: string;
    routeName: string;
    workoutTitle?: string;
    routeTotalDistanceMeters: number;
    initialDistanceMeters?: number;
    initialElapsedSimSeconds?: number;
    trackPoints?: GpxTrackPoint[];
    ftpWatts: number;
    riderName?: string;
    startTimestampMs?: number;
    bleState?: BluetoothTelemetryState;
  }): void {
    const startMs = params.startTimestampMs ?? Date.now();
    const randomSerial =
      Math.floor(100000000 + Math.random() * 3900000000) >>> 0;
    const initialDist =
      typeof params.initialDistanceMeters === 'number' && Number.isFinite(params.initialDistanceMeters)
        ? Math.max(0, params.initialDistanceMeters)
        : 0;
    const initialElapsed =
      typeof params.initialElapsedSimSeconds === 'number' &&
      Number.isFinite(params.initialElapsedSimSeconds)
        ? Math.max(0, params.initialElapsedSimSeconds)
        : 0;

    this.trackPoints =
      params.trackPoints && params.trackPoints.length >= 2 ? params.trackPoints : undefined;
    this.sessionStartDistanceMeters = initialDist;
    this.sessionStartElapsedSimSec = initialElapsed;
    this.nextSampleSimSec = initialElapsed + 1.0;

    this.session = {
      version: 1,
      routeId: params.routeId,
      routeName: params.routeName,
      ...(params.workoutTitle ? { workoutTitle: params.workoutTitle } : {}),
      routeTotalDistanceMeters: params.routeTotalDistanceMeters,
      courseStartDistanceMeters: initialDist,
      riderName: params.riderName,
      ftpWatts: Math.max(0, Math.round(params.ftpWatts)),
      serialNumber: randomSerial,
      startTimestampMs: startMs,
      endTimestampMs: startMs,
      totalElapsedSeconds: 0,
      sensors: [],
      records: [],
      manualLapEndIndices: [],
    };

    if (params.bleState) {
      this.syncSensors(params.bleState);
    }
  }

  public isActive(): boolean {
    return this.session !== null;
  }

  public setTrackPoints(trackPoints: GpxTrackPoint[] | undefined): void {
    if (!trackPoints || trackPoints.length < 2) return;
    this.trackPoints = trackPoints;

    // Backfill lat/lon on any initial seconds collected while the async GPX fetch was resolving
    if (this.session) {
      const courseStartOffset = this.session.courseStartDistanceMeters ?? 0;
      for (const rec of this.session.records) {
        if (rec.latDegrees === undefined || rec.lonDegrees === undefined) {
          const courseDist = rec.courseDistanceMeters ?? courseStartOffset + rec.distanceMeters;
          const interp = getInterpolatedGpxPoint(courseDist, trackPoints);
          if (interp) {
            rec.latDegrees = interp.lat;
            rec.lonDegrees = interp.lon;
          }
        }
      }
    }
  }

  public setFtpWatts(ftpWatts: number): void {
    if (!this.session || !Number.isFinite(ftpWatts)) return;
    this.session.ftpWatts = Math.max(0, Math.round(ftpWatts));
  }

  public syncSensors(bleState: BluetoothTelemetryState): void {
    if (!this.session) return;
    if (bleState.trainerStatus === 'connected') {
      const trainerName = bleState.trainerName || 'BLE Smart Trainer';
      this.addOrKeepSensor({
        role: 'power_meter',
        name: trainerName,
      });
      this.addOrKeepSensor({
        role: 'trainer',
        name: trainerName,
      });
    }
    if (bleState.hrStatus === 'connected') {
      this.addOrKeepSensor({
        role: 'hrm',
        name: bleState.hrName || 'BLE Heart Rate Monitor',
      });
    }
  }

  private addOrKeepSensor(sensor: FitDeviceSensorInfo): void {
    if (!this.session) return;
    const exists = this.session.sensors.some(
      (s) => s.role === sensor.role && s.name === sensor.name
    );
    if (!exists) {
      this.session.sensors.push(sensor);
    }
  }

  /**
   * Checks whether the simulation clock has crossed the next 1.0-second interval.
   * When triggered while riding/timer active, logs a 1Hz FIT record sample.
   */
  public stepAndMaybeRecord(params: {
    elapsedSimSeconds: number;
    distanceMeters: number;
    speedMps: number;
    powerWatts: number;
    cadenceRpm: number;
    heartRateBpm?: number;
    fallbackAltitudeMeters: number;
    gradePercent: number;
    leftRightBalance?: number;
    temperatureC?: number;
  }): boolean {
    if (!this.session) return false;
    if (params.elapsedSimSeconds < this.nextSampleSimSec) return false;

    const sampleIndex = this.session.records.length;
    const courseDistMeters = Math.max(0, params.distanceMeters);

    // If the trainer was paired mid-ride (or after resuming without an explicit baseline),
    // anchor the session origin at the first recorded point so FIT distance & duration
    // strictly reflect this session rather than earlier unrecorded distance.
    if (
      sampleIndex === 0 &&
      (params.elapsedSimSeconds - this.sessionStartElapsedSimSec > 2.5 ||
        courseDistMeters - this.sessionStartDistanceMeters >
          Math.max(100, Math.max(0, params.speedMps) * 5))
    ) {
      this.sessionStartElapsedSimSec = Math.max(0, params.elapsedSimSeconds);
      this.sessionStartDistanceMeters = courseDistMeters;
      this.session.courseStartDistanceMeters = courseDistMeters;
    }

    const prevSessionDist =
      sampleIndex > 0 ? this.session.records[sampleIndex - 1].distanceMeters : 0;
    const sessionDistMeters = Math.max(
      prevSessionDist,
      Math.max(0, courseDistMeters - this.sessionStartDistanceMeters)
    );
    const sessionElapsedSec = Math.max(
      0,
      Math.round(params.elapsedSimSeconds - this.sessionStartElapsedSimSec)
    );

    const timestampMs = this.session.startTimestampMs + sampleIndex * 1000;
    const gpxPoint = getInterpolatedGpxPoint(courseDistMeters, this.trackPoints);
    const altitudeMeters = gpxPoint ? gpxPoint.ele : params.fallbackAltitudeMeters;

    this.session.records.push({
      elapsedSec: sessionElapsedSec,
      timestampMs,
      distanceMeters: sessionDistMeters,
      courseDistanceMeters: courseDistMeters,
      speedMps: Math.max(0, params.speedMps),
      powerWatts: Math.max(0, Math.round(params.powerWatts)),
      cadenceRpm: Math.max(0, Math.round(params.cadenceRpm)),
      ...(params.heartRateBpm !== undefined && params.heartRateBpm > 0
        ? { heartRateBpm: Math.round(params.heartRateBpm) }
        : {}),
      altitudeMeters: Math.round(altitudeMeters * 10) / 10,
      gradePercent: Math.round(params.gradePercent * 100) / 100,
      ...(gpxPoint
        ? {
            latDegrees: gpxPoint.lat,
            lonDegrees: gpxPoint.lon,
          }
        : {}),
      ...(params.leftRightBalance !== undefined
        ? { leftRightBalance: params.leftRightBalance }
        : {}),
      ...(params.temperatureC !== undefined ? { temperatureC: params.temperatureC } : {}),
    });

    this.session.totalElapsedSeconds = Math.max(
      this.session.records.length,
      sessionElapsedSec
    );
    this.session.endTimestampMs = Math.max(this.session.endTimestampMs, timestampMs + 1000);
    // Avoid burst-backfilling duplicate samples when pairing mid-ride or resuming a saved ride
    if (sampleIndex === 0 || params.elapsedSimSeconds - this.nextSampleSimSec > 1.5) {
      this.nextSampleSimSec = Math.floor(params.elapsedSimSeconds) + 1.0;
    } else {
      this.nextSampleSimSec += 1.0;
    }
    return true;
  }

  /**
   * Triggers a lap split at the current sample position with either a 'manual' or 'time' trigger.
   * Returns the completed lap metadata or null if no new samples exist in the current lap.
   */
  public triggerLap(trigger: 'manual' | 'time' = 'manual'): {
    completedLapNumber: number;
    totalLapsNow: number;
    completedLapAvgPowerWatts: number;
    completedLapDurationSeconds: number;
  } | null {
    if (!this.session) return null;
    const currentIdx = this.session.records.length;
    const prevSplit =
      this.session.manualLapEndIndices.length > 0
        ? this.session.manualLapEndIndices[this.session.manualLapEndIndices.length - 1]
        : 0;

    if (currentIdx <= prevSplit) {
      return null;
    }

    const lapSlice = this.session.records.slice(prevSplit, currentIdx);
    const lapStats = computeSummaryFromRecords(lapSlice, {
      startDistanceMeters: prevSplit > 0 ? this.session.records[prevSplit - 1].distanceMeters : 0,
      ftpWatts: this.session.ftpWatts,
      lapCount: 1,
    });

    this.session.manualLapEndIndices.push(currentIdx);
    if (!this.session.lapTriggersByEndIndex) {
      this.session.lapTriggersByEndIndex = {};
    }
    this.session.lapTriggersByEndIndex[currentIdx] = trigger;
    const completedLapNumber = this.session.manualLapEndIndices.length;
    return {
      completedLapNumber,
      totalLapsNow: completedLapNumber + 1,
      completedLapAvgPowerWatts: lapStats.avgPowerWatts,
      completedLapDurationSeconds: lapSlice.length,
    };
  }

  /**
   * Triggers a manual lap split at the current sample position.
   * Returns the new completed lap number (1-based) or null if no samples exist yet in the current lap.
   */
  public triggerManualLap(): {
    completedLapNumber: number;
    totalLapsNow: number;
    completedLapAvgPowerWatts: number;
    completedLapDurationSeconds: number;
  } | null {
    return this.triggerLap('manual');
  }

  public getSession(): FitRideSession | null {
    if (!this.session) return null;
    return {
      ...this.session,
      sensors: [...this.session.sensors],
      records: [...this.session.records],
      manualLapEndIndices: [...this.session.manualLapEndIndices],
      ...(this.session.lapTriggersByEndIndex
        ? { lapTriggersByEndIndex: { ...this.session.lapTriggersByEndIndex } }
        : {}),
    };
  }

  public getSummary(): FitSummaryStats {
    if (!this.session) {
      return {
        ...computeSummaryFromRecords([], { lapCount: 0 }),
        currentLapNumber: 1,
        currentLapDurationSeconds: 0,
        currentLapAvgPowerWatts: 0,
      };
    }
    const lapRanges = buildLapRanges(this.session);
    const baseSummary = computeSummaryFromRecords(this.session.records, {
      startDistanceMeters: 0,
      ftpWatts: this.session.ftpWatts,
      totalElapsedSecondsOverride: this.session.totalElapsedSeconds,
      lapCount: lapRanges.length,
    });
    const lastLap = lapRanges.length > 0 ? lapRanges[lapRanges.length - 1] : null;
    if (!lastLap || lastLap.endSampleIndex <= lastLap.startSampleIndex) {
      return {
        ...baseSummary,
        currentLapNumber: this.session.manualLapEndIndices.length + 1,
        currentLapDurationSeconds: 0,
        currentLapAvgPowerWatts: 0,
      };
    }
    const activeLapSlice = this.session.records.slice(
      lastLap.startSampleIndex,
      lastLap.endSampleIndex
    );
    const activeLapStats = computeSummaryFromRecords(activeLapSlice, {
      startDistanceMeters:
        lastLap.startSampleIndex > 0
          ? this.session.records[lastLap.startSampleIndex - 1].distanceMeters
          : 0,
      ftpWatts: this.session.ftpWatts,
      lapCount: 1,
    });
    return {
      ...baseSummary,
      currentLapNumber: lastLap.lapIndex + 1,
      currentLapDurationSeconds: activeLapSlice.length,
      currentLapAvgPowerWatts: activeLapStats.avgPowerWatts,
    };
  }

  public exportFitBinary(endTimestampMs?: number): { bytes: Uint8Array; filename: string } | null {
    if (!this.session || this.session.records.length === 0) return null;
    const finalized: FitRideSession = {
      ...this.session,
      endTimestampMs: endTimestampMs ?? this.session.endTimestampMs,
    };
    const bytes = encodeFitSessionToBytes(finalized);
    const filename = buildFitFilename(finalized.routeName, finalized.startTimestampMs);
    return { bytes, filename };
  }
}
