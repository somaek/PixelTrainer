/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CourseRoute, CourseSector, GpxTrackPoint, UrbanZone } from './types.ts';

export type CooldownPhase = 'none' | 'prompt' | 'active';
export type CooldownOrigin = 'race' | 'training';
export type CooldownMode = 'team-bus-erg' | 'reverse-course' | 'continue-forward';
export type TeamBusCameraPreset = 'bus-awning' | 'rider-side' | 'paddock-wide';

export const TEAM_BUS_CAMERA_PRESET_ORDER: readonly TeamBusCameraPreset[] = [
  'bus-awning',
  'rider-side',
  'paddock-wide',
];

export const TEAM_BUS_CAMERA_PRESET_LABELS: Record<TeamBusCameraPreset, string> = {
  'bus-awning': 'Bus & Awning',
  'rider-side': 'Rider Side',
  'paddock-wide': 'Paddock Wide',
};

export const DEFAULT_TEAM_BUS_ERG_CP_RATIO = 0.45;
export const TEAM_BUS_ERG_MIN_WATTS = 40;
export const TEAM_BUS_ERG_MAX_WATTS = 600;
export const TEAM_BUS_ERG_PRESET_PCTS: readonly number[] = [40, 45, 55, 65];
export const MIN_CONTINUE_FORWARD_METERS = 500;

export interface CooldownFinishSummary {
  origin: CooldownOrigin;
  routeName: string;
  stageDistanceKm: number;
  finishRank?: number;
  totalRiders?: number;
  finishTimeSec: number;
  deltaText?: string;
  workoutTitle?: string;
  remainingCourseMeters: number;
  isGroupRide?: boolean;
}

export interface CooldownSessionState {
  phase: CooldownPhase;
  origin: CooldownOrigin;
  mode: CooldownMode | null;
  elapsedSec: number;
  ergTargetWatts: number;
  referenceCpWatts: number;
  cameraPreset: TeamBusCameraPreset;
  turnaroundCount: number;
  finishSummary: CooldownFinishSummary | null;
}

export function createIdleCooldownState(referenceCpWatts = 250): CooldownSessionState {
  return {
    phase: 'none',
    origin: 'race',
    mode: null,
    elapsedSec: 0,
    ergTargetWatts: resolveDefaultTeamBusErgWatts(referenceCpWatts),
    referenceCpWatts: Math.max(80, Math.round(referenceCpWatts)),
    cameraPreset: 'bus-awning',
    turnaroundCount: 0,
    finishSummary: null,
  };
}

export function clampCooldownErgWatts(watts: number): number {
  if (!Number.isFinite(watts)) return 110;
  return Math.max(TEAM_BUS_ERG_MIN_WATTS, Math.min(TEAM_BUS_ERG_MAX_WATTS, Math.round(watts)));
}

export function resolveDefaultTeamBusErgWatts(referenceCpWatts: number): number {
  const safeCp = Number.isFinite(referenceCpWatts) && referenceCpWatts > 0 ? referenceCpWatts : 250;
  return clampCooldownErgWatts(Math.round(safeCp * DEFAULT_TEAM_BUS_ERG_CP_RATIO));
}

export function canContinueForwardOnCourse(remainingCourseMeters: number): boolean {
  return Number.isFinite(remainingCourseMeters) && remainingCourseMeters > MIN_CONTINUE_FORWARD_METERS;
}

export function cycleTeamBusCameraPreset(current: TeamBusCameraPreset): TeamBusCameraPreset {
  const idx = TEAM_BUS_CAMERA_PRESET_ORDER.indexOf(current);
  if (idx < 0) return 'bus-awning';
  return TEAM_BUS_CAMERA_PRESET_ORDER[(idx + 1) % TEAM_BUS_CAMERA_PRESET_ORDER.length];
}

/**
 * Estimates a realistic flat-road virtual roller speed (m/s) from pedaling wattage
 * so stationary Team Bus ERG cooldowns record smooth virtual speed & distance
 * in 1Hz FIT logs without zero-speed auto-pause dropouts.
 */
export function estimateStationaryRollerSpeedMps(
  powerWatts: number,
  riderWeightKg = 72
): number {
  if (!Number.isFinite(powerWatts) || powerWatts <= 2) return 0;
  const p = Math.max(5, Math.min(1800, powerWatts));
  const mass = Math.max(45, Math.min(130, riderWeightKg)) + 8;
  const crr = 0.004;
  const g = 9.81;
  const halfRhoCdA = 0.5 * 1.225 * 0.34;
  // Solve 0.5*rho*CdA*v^3 + Crr*m*g*v = P via 6 Newton iterations
  let v = Math.cbrt(p / halfRhoCdA);
  for (let i = 0; i < 6; i++) {
    const f = halfRhoCdA * v * v * v + crr * mass * g * v - p;
    const df = 3 * halfRhoCdA * v * v + crr * mass * g;
    if (df <= 1e-6) break;
    v = Math.max(0.5, v - f / df);
  }
  return Math.min(20, Math.max(0, v));
}

export function formatCooldownTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function normalizeZero(v: number): number {
  return Math.abs(v) < 1e-9 ? 0 : v;
}

/**
 * Generates a true reversed CourseRoute running backwards from `turnaroundDistanceMeters`
 * (defaults to full course finish) back to KM 0.
 * - Mirrors sectors and negates gradients (climbs become descents and vice versa)
 * - Reverses geoPoints, urbanZones, gpxTrackPoints, and gpxProfile
 * - Strips race banners & feed stations for clean cooldown riding
 */
export function buildReversedCourseRoute(
  route: CourseRoute,
  turnaroundDistanceMeters?: number
): CourseRoute {
  const origTotalMeters = Math.max(200, route.totalDistanceKm * 1000);
  const clampedTurnaroundM =
    typeof turnaroundDistanceMeters === 'number' && Number.isFinite(turnaroundDistanceMeters)
      ? Math.max(200, Math.min(origTotalMeters, turnaroundDistanceMeters))
      : origTotalMeters;
  const newTotalKm = Math.max(0.2, Number((clampedTurnaroundM / 1000).toFixed(3)));
  const fractionOfOriginal = Math.min(1, clampedTurnaroundM / origTotalMeters);

  // 1. Mirror overlapping sectors into [0, newTotalKm] with negated gradients
  const clippedSectors: CourseSector[] = [];
  for (let idx = 0; idx < route.sectors.length; idx++) {
    const sector = route.sectors[idx];
    const segStart = Math.max(0, Math.min(newTotalKm, sector.startKm));
    const segEnd = Math.max(0, Math.min(newTotalKm, sector.endKm));
    if (segEnd - segStart <= 1e-5) continue;

    const revStart = Math.max(0, Number((newTotalKm - segEnd).toFixed(4)));
    const revEnd = Math.min(newTotalKm, Number((newTotalKm - segStart).toFixed(4)));
    if (revEnd - revStart <= 1e-5) continue;

    const revAvgGradient = normalizeZero(-sector.avgGradient);
    const revMaxGradient = normalizeZero(-(sector.maxGradient ?? sector.avgGradient));

    clippedSectors.push({
      ...sector,
      id: `${sector.id || `sec-${idx}`}-rev`,
      startKm: revStart,
      endKm: revEnd,
      lengthKm: Number((revEnd - revStart).toFixed(4)),
      avgGradient: revAvgGradient,
      maxGradient: revMaxGradient,
      category: undefined,
    });
  }

  clippedSectors.sort((a, b) => a.startKm - b.startKm);
  if (clippedSectors.length === 0) {
    clippedSectors.push({
      id: 'cooldown-return-0',
      name: 'Cooldown Return',
      description: 'Flat cooldown return road.',
      startKm: 0,
      endKm: newTotalKm,
      lengthKm: newTotalKm,
      avgGradient: 0,
      maxGradient: 0,
      roadType: 'tarmac',
    });
  } else {
    // Ensure seamless boundaries from 0 to newTotalKm
    clippedSectors[0].startKm = 0;
    for (let i = 1; i < clippedSectors.length; i++) {
      clippedSectors[i].startKm = clippedSectors[i - 1].endKm;
      clippedSectors[i].lengthKm = Number(
        Math.max(0, clippedSectors[i].endKm - clippedSectors[i].startKm).toFixed(4)
      );
    }
    clippedSectors[clippedSectors.length - 1].endKm = newTotalKm;
    clippedSectors[0].lengthKm = Number(
      Math.max(0, clippedSectors[0].endKm - clippedSectors[0].startKm).toFixed(4)
    );
    const last = clippedSectors[clippedSectors.length - 1];
    last.lengthKm = Number(Math.max(0, last.endKm - last.startKm).toFixed(4));
  }

  let totalAscentMeters = 0;
  let maxGradient = 0;
  for (const s of clippedSectors) {
    const lenM = Math.max(0, (s.endKm - s.startKm) * 1000);
    if (s.avgGradient > 0) {
      totalAscentMeters += lenM * s.avgGradient;
    }
    const peak = Math.max(s.avgGradient, s.maxGradient);
    if (peak > maxGradient) {
      maxGradient = peak;
    }
  }

  // 2. Mirror geoPoints spine
  let reversedGeoPoints: [number, number][] | undefined;
  if (route.geoPoints && route.geoPoints.length >= 2) {
    const lastIdx = Math.max(
      1,
      Math.min(
        route.geoPoints.length - 1,
        Math.round((route.geoPoints.length - 1) * fractionOfOriginal)
      )
    );
    reversedGeoPoints = route.geoPoints.slice(0, lastIdx + 1).reverse();
  }

  // 3. Mirror urbanZones
  let reversedUrbanZones: UrbanZone[] | undefined;
  if (route.urbanZones && route.urbanZones.length > 0) {
    reversedUrbanZones = [];
    for (const z of route.urbanZones) {
      const zStart = Math.max(0, Math.min(clampedTurnaroundM, z.startM));
      const zEnd = Math.max(0, Math.min(clampedTurnaroundM, z.endM));
      if (zEnd - zStart <= 1) continue;
      reversedUrbanZones.push({
        startM: Math.max(0, clampedTurnaroundM - zEnd),
        endM: Math.min(clampedTurnaroundM, clampedTurnaroundM - zStart),
        density: z.density,
        name: z.name,
      });
    }
    reversedUrbanZones.sort((a, b) => a.startM - b.startM);
  }

  // 4. Mirror gpxTrackPoints
  let reversedTrackPoints: GpxTrackPoint[] | undefined;
  if (route.gpxTrackPoints && route.gpxTrackPoints.length >= 2) {
    const kept = route.gpxTrackPoints.filter(
      (pt) => pt.cumulativeDistanceMeters <= clampedTurnaroundM + 5
    );
    const source = kept.length >= 2 ? kept : route.gpxTrackPoints.slice(0, 2);
    const maxPtDist = Math.max(
      clampedTurnaroundM,
      source[source.length - 1]?.cumulativeDistanceMeters ?? clampedTurnaroundM
    );
    reversedTrackPoints = source
      .slice()
      .reverse()
      .map((pt) => ({
        ...pt,
        cumulativeDistanceMeters: Math.max(0, maxPtDist - pt.cumulativeDistanceMeters),
      }));
  }

  // 5. Mirror gpxProfile
  let reversedGpxProfile: CourseRoute['gpxProfile'];
  if (route.gpxProfile && route.gpxProfile.points.length >= 2) {
    const kept = route.gpxProfile.points.filter((pt) => pt.distanceKm <= newTotalKm + 0.05);
    const source = kept.length >= 2 ? kept : route.gpxProfile.points.slice(0, 2);
    const maxKm = Math.max(newTotalKm, source[source.length - 1]?.distanceKm ?? newTotalKm);
    reversedGpxProfile = {
      ...route.gpxProfile,
      points: source
        .slice()
        .reverse()
        .map((pt) => ({
          ...pt,
          distanceKm: Math.max(0, Number((maxKm - pt.distanceKm).toFixed(4))),
          gradient: normalizeZero(-pt.gradient),
        })),
    };
  }

  // 6. Mirror bridges/tunnels structureSpans
  let reversedStructureSpans: CourseRoute['structureSpans'];
  if (route.structureSpans && route.structureSpans.length > 0) {
    reversedStructureSpans = [];
    for (const span of route.structureSpans) {
      const sStart = Math.max(0, Math.min(clampedTurnaroundM, span.startM));
      const sEnd = Math.max(0, Math.min(clampedTurnaroundM, span.endM));
      if (sEnd - sStart <= 1) continue;
      reversedStructureSpans.push({
        ...span,
        startM: Math.max(0, clampedTurnaroundM - sEnd),
        endM: Math.min(clampedTurnaroundM, clampedTurnaroundM - sStart),
      });
    }
    reversedStructureSpans.sort((a, b) => a.startM - b.startM);
  }

  const baseName = route.name.replace(/\s*\(Reverse\)\s*$/i, '').trim();
  const isAlreadyReversed = /\(Reverse\)\s*$/i.test(route.name);

  return {
    ...route,
    id: `${route.id}-rev-${Math.round(clampedTurnaroundM)}`,
    name: isAlreadyReversed ? baseName : `${baseName} (Reverse)`,
    description: `Cooldown return along ${baseName}.`,
    totalDistanceKm: newTotalKm,
    totalAscentMeters: Math.round(totalAscentMeters),
    maxGradient: Number(maxGradient.toFixed(4)),
    sectors: clippedSectors,
    feedStationsKm: [],
    banners: [],
    urbanZones: reversedUrbanZones,
    geoPoints: reversedGeoPoints,
    gpxTrackPoints: reversedTrackPoints,
    gpxProfile: reversedGpxProfile,
    structureSpans: reversedStructureSpans,
    startLocation: route.finishLocation ?? route.startLocation,
    finishLocation: route.startLocation ?? route.finishLocation,
    startCoord: route.finishCoord ?? route.startCoord,
    finishCoord: route.startCoord ?? route.finishCoord,
    isLoop: false,
    lapCount: 1,
    singleLapDistanceKm: newTotalKm,
  };
}
