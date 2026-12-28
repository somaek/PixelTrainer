/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CourseRoute, CourseSector, GpxTrackPoint, RiderState } from '../game/types.ts';
import { createConfiguredPeloton } from '../game/roster.ts';
import { CourseSpline3D } from '../game/render3d/courseSpline3d.ts';
import { sampleRoadProfileAtDistance } from '../game/render3d/roadMeshBuilder.ts';

export type PackLabSituationId =
  | 'straight-flat'
  | 'tight-bend'
  | 's-curve'
  | 'road-narrowing'
  | 'boxed-in-sprint';

export interface PackLabSituationMeta {
  id: PackLabSituationId;
  label: string;
  description: string;
  initialSpeedMps: number;
  startDistanceM: number;
}

export const PACK_LAB_SITUATIONS: readonly PackLabSituationMeta[] = [
  {
    id: 'straight-flat',
    label: 'Straight flat',
    description: 'Flat 4.5 km boulevard for steady drafting, wheel-locks, and pack envelope stability.',
    initialSpeedMps: 12.4,
    startDistanceM: 45,
  },
  {
    id: 'tight-bend',
    label: 'Tight bend',
    description: 'Fast approach into sharp 100°/115° hairpins (R=16–18 m) to test braking, racing lines, and stringing out.',
    initialSpeedMps: 13.2,
    startDistanceM: 45,
  },
  {
    id: 's-curve',
    label: 'S-curve',
    description: 'Linked right-left-right-left sweeping chicanes (R=26–34 m) for apex-to-apex transitions.',
    initialSpeedMps: 12.8,
    startDistanceM: 35,
  },
  {
    id: 'road-narrowing',
    label: 'Road narrowing',
    description: 'Wide 7.5 m tarmac pinching into a 4.4 m cobble funnel and 3.8 m choke corridor.',
    initialSpeedMps: 12.2,
    startDistanceM: 35,
  },
  {
    id: 'boxed-in-sprint',
    label: 'Boxed-in sprint',
    description: 'Faster sprinter starts boxed mid-pack inside the finale to test blocked governor and Surge-to-Slip.',
    initialSpeedMps: 13.4,
    startDistanceM: 520,
  },
] as const;

export function getSituationMeta(id: PackLabSituationId): PackLabSituationMeta {
  return PACK_LAB_SITUATIONS.find((s) => s.id === id) ?? PACK_LAB_SITUATIONS[0];
}

export interface SeededRng {
  next(): number;
  getState(): number;
  setState(state: number): void;
}

export function createSeededRng(seed: number): SeededRng {
  let state = (Math.floor(Number.isFinite(seed) ? seed : 1) >>> 0) || 1;
  return {
    next(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    getState(): number {
      return state;
    },
    setState(nextState: number): void {
      state = nextState >>> 0;
    },
  };
}

const METERS_PER_DEGREE_LAT = 111194.92664455873;

interface PathSegment {
  kind: 'straight' | 'arc';
  lengthM: number;
  /** Signed radius in meters for 'arc': +R = right turn, -R = left turn */
  signedRadiusM?: number;
}

function buildGpxTrackFromSegments(segments: readonly PathSegment[], stepM = 4.0): {
  trackPoints: GpxTrackPoint[];
  totalLengthM: number;
} {
  const trackPoints: GpxTrackPoint[] = [];
  let x = 0;
  let z = 0;
  let heading = 0;
  let cumDist = 0;

  const pushPoint = () => {
    trackPoints.push({
      lat: -z / METERS_PER_DEGREE_LAT,
      lon: x / METERS_PER_DEGREE_LAT,
      ele: 100,
      cumulativeDistanceMeters: cumDist,
    });
  };

  pushPoint();

  for (const seg of segments) {
    const steps = Math.max(2, Math.ceil(seg.lengthM / stepM));
    const ds = seg.lengthM / steps;
    if (seg.kind === 'straight' || !seg.signedRadiusM || Math.abs(seg.signedRadiusM) < 1e-3) {
      const dx = Math.sin(heading) * ds;
      const dz = -Math.cos(heading) * ds;
      for (let i = 0; i < steps; i++) {
        x += dx;
        z += dz;
        cumDist += ds;
        pushPoint();
      }
    } else {
      const R = seg.signedRadiusM;
      const dTheta = ds / R;
      for (let i = 0; i < steps; i++) {
        const midHeading = heading + dTheta * 0.5;
        x += Math.sin(midHeading) * ds;
        z -= Math.cos(midHeading) * ds;
        heading += dTheta;
        cumDist += ds;
        pushPoint();
      }
    }
  }

  return { trackPoints, totalLengthM: cumDist };
}

export function buildSyntheticCourse(situation: PackLabSituationId): CourseRoute {
  let segments: PathSegment[];
  let sectors: CourseSector[];
  let name: string;

  switch (situation) {
    case 'tight-bend': {
      segments = [
        { kind: 'straight', lengthM: 185 },
        { kind: 'arc', lengthM: (100 * Math.PI / 180) * 18, signedRadiusM: 18 },
        { kind: 'straight', lengthM: 125 },
        { kind: 'arc', lengthM: (115 * Math.PI / 180) * 16, signedRadiusM: -16 },
        { kind: 'straight', lengthM: 135 },
        { kind: 'arc', lengthM: (85 * Math.PI / 180) * 24, signedRadiusM: 24 },
        { kind: 'straight', lengthM: 1800 },
      ];
      name = 'Pack Lab — Tight Bend';
      sectors = [];
      break;
    }

    case 's-curve': {
      segments = [
        { kind: 'straight', lengthM: 145 },
        { kind: 'arc', lengthM: (75 * Math.PI / 180) * 30, signedRadiusM: 30 },
        { kind: 'straight', lengthM: 18 },
        { kind: 'arc', lengthM: (115 * Math.PI / 180) * 26, signedRadiusM: -26 },
        { kind: 'straight', lengthM: 18 },
        { kind: 'arc', lengthM: (110 * Math.PI / 180) * 26, signedRadiusM: 26 },
        { kind: 'straight', lengthM: 18 },
        { kind: 'arc', lengthM: (95 * Math.PI / 180) * 28, signedRadiusM: -28 },
        { kind: 'straight', lengthM: 22 },
        { kind: 'arc', lengthM: (65 * Math.PI / 180) * 34, signedRadiusM: 34 },
        { kind: 'straight', lengthM: 1800 },
      ];
      name = 'Pack Lab — S-Curve';
      sectors = [];
      break;
    }

    case 'road-narrowing': {
      segments = [
        { kind: 'straight', lengthM: 260 },
        { kind: 'arc', lengthM: (22 * Math.PI / 180) * 85, signedRadiusM: 85 },
        { kind: 'straight', lengthM: 420 },
        { kind: 'arc', lengthM: (22 * Math.PI / 180) * 85, signedRadiusM: -85 },
        { kind: 'straight', lengthM: 2400 },
      ];
      name = 'Pack Lab — Road Narrowing';
      sectors = [
        {
          id: 'pl-wide-1',
          name: 'Wide Approach (7.5m)',
          description: 'Wide 7.5m tarmac approach',
          startKm: 0,
          endKm: 0.175,
          avgGradient: 0,
          maxGradient: 0,
          terrainStyle: 'steady',
          roadType: 'tarmac',
        },
        {
          id: 'pl-narrow-cobble',
          name: 'Bottleneck Funnel (4.4m)',
          description: 'Narrowing 4.4m cobble bottleneck',
          startKm: 0.175,
          endKm: 0.46,
          avgGradient: 0,
          maxGradient: 0,
          terrainStyle: 'steady',
          roadType: 'cobbles',
        },
        {
          id: 'pl-choke-ribinou',
          name: 'Narrow Chute (3.8m)',
          description: 'Tight 3.8m narrow chute',
          startKm: 0.46,
          endKm: 0.78,
          avgGradient: 0,
          maxGradient: 0,
          terrainStyle: 'steady',
          roadType: 'ribinou',
        },
        {
          id: 'pl-wide-2',
          name: 'Wide Exit Boulevard (7.5m)',
          description: 'Wide 7.5m tarmac exit',
          startKm: 0.78,
          endKm: 3.5,
          avgGradient: 0,
          maxGradient: 0,
          terrainStyle: 'steady',
          roadType: 'tarmac',
        },
      ];
      break;
    }

    case 'boxed-in-sprint': {
      segments = [{ kind: 'straight', lengthM: 1800 }];
      name = 'Pack Lab — Boxed-In Sprint';
      sectors = [];
      break;
    }

    case 'straight-flat':
    default: {
      segments = [{ kind: 'straight', lengthM: 4500 }];
      name = 'Pack Lab — Straight Flat';
      sectors = [];
      break;
    }
  }

  const { trackPoints, totalLengthM } = buildGpxTrackFromSegments(segments, 3.5);
  const totalDistanceKm = Math.max(0.5, totalLengthM / 1000);

  if (sectors.length === 0) {
    sectors = [
      {
        id: 'pl-flat-main',
        name,
        description: getSituationMeta(situation).description,
        startKm: 0,
        endKm: totalDistanceKm,
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
        roadType: 'tarmac',
      },
    ];
  } else {
    sectors[sectors.length - 1].endKm = totalDistanceKm;
  }

  return {
    id: `pack-lab-${situation}`,
    name,
    description: getSituationMeta(situation).description,
    totalDistanceKm,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors,
    isCustom: true,
    theme: 'classic',
    gpxTrackPoints: trackPoints,
  };
}

export interface ScenarioSpawnResult {
  riders: RiderState[];
  featuredRiderId: string | null;
}

export function createScenarioRiders(
  situation: PackLabSituationId,
  riderCount: number,
  seed: number,
  course: CourseRoute,
  _spline: CourseSpline3D
): ScenarioSpawnResult {
  const safeCount = Math.max(4, Math.min(80, Math.round(riderCount)));
  const rng = createSeededRng(seed);
  const meta = getSituationMeta(situation);

  const origRandom = Math.random;
  let peloton: RiderState[];
  try {
    Math.random = () => rng.next();
    peloton = createConfiguredPeloton({
      pelotonSize: Math.max(8, safeCount),
      makeup: 'rivals',
      division: 'mens',
    }).slice(0, safeCount);
  } finally {
    Math.random = origRandom;
  }

  for (let i = peloton.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    const tmp = peloton[i];
    peloton[i] = peloton[j];
    peloton[j] = tmp;
  }

  const baseDistM = meta.startDistanceM;
  const baseSpeed = meta.initialSpeedMps;
  const roadProf = sampleRoadProfileAtDistance(baseDistM, course);
  const usableHalfW = Math.min(2.65, roadProf.usableHalfWidthM - 0.35);

  const cols =
    situation === 'road-narrowing'
      ? Math.min(5, Math.max(3, Math.ceil(Math.sqrt(safeCount) * 1.1)))
      : situation === 'boxed-in-sprint'
      ? 4
      : Math.min(4, Math.max(2, Math.round(Math.sqrt(safeCount) * 0.85)));

  const rowSpacingM = situation === 'boxed-in-sprint' ? 2.25 : 2.55;
  let featuredRiderId: string | null = null;

  for (let i = 0; i < peloton.length; i++) {
    const r = peloton[i];
    r.isPlayer = false;
    r.isTrainerControlled = false;
    r.controlMode = 'tactical';
    r.raceMode = 'rivals';
    r.hasFinished = false;
    r.finishTime = undefined;
    r.isBonked = false;
    r.bonkTimer = 0;
    r.wPrimeBal = r.wPrimeMax;
    r.glycogenPercent = 96;

    const row = Math.floor(i / cols);
    const col = i % cols;
    const colsInRow = Math.min(cols, peloton.length - row * cols);
    const colFrac = colsInRow > 1 ? col / (colsInRow - 1) - 0.5 : 0;

    const jitterLong = (rng.next() - 0.5) * 0.38;
    const jitterLat = (rng.next() - 0.5) * 0.18;

    const spanWidth =
      situation === 'road-narrowing'
        ? usableHalfW * 1.85
        : situation === 'boxed-in-sprint'
        ? Math.min(3.0, usableHalfW * 1.25)
        : Math.min(3.4, usableHalfW * 1.35);

    const dist = Math.max(8, baseDistM - row * rowSpacingM + jitterLong);
    const lane = Math.max(-usableHalfW, Math.min(usableHalfW, colFrac * spanWidth + jitterLat));

    r.distance = dist;
    r.dist3dM = dist;
    r.lane3dM = lane;
    r.laneVel3dMps = 0;
    r.speed = baseSpeed + (rng.next() - 0.5) * 0.35;
    r.power = Math.round(r.criticalPower * (0.78 + rng.next() * 0.12));
    r.targetPower = r.power;
    r.desiredPowerWatts = r.power;
    r.targetRole = row === 0 ? 'pull' : 'draft';
    r.posture = 'drops';
    r.draftBenefit = row === 0 ? 0.04 : 0.45;
    r.cadence = 92;
    r.pedalAngle = rng.next() * Math.PI * 2;
    r.isBraking = false;
    r.brakeIntensity = 0;
    r.wheelLockLeaderId = null;
    r.wheelLockGapM = 0;
    r.wheelLockDwellSec = 0;
    r.surgeSlipSide = 0;
    r.surgeSlipTimerSec = 0;
    r.surgeSlipBlockerId = null;
    r.isBoxedIn = false;
    r.isBlockedPowerGoverned = false;
    r.isMovingUp = false;
  }

  if (situation === 'boxed-in-sprint' && peloton.length >= 6) {
    const midIdx = Math.min(peloton.length - 2, Math.max(4, Math.floor(peloton.length * 0.55)));
    const sprinter = peloton[midIdx];
    featuredRiderId = sprinter.id;

    const pocketDist = baseDistM - 5.0;
    sprinter.distance = pocketDist;
    sprinter.dist3dM = pocketDist;
    sprinter.lane3dM = 0.0;
    sprinter.speed = baseSpeed + 0.6;
    sprinter.criticalPower = Math.max(440, sprinter.criticalPower);
    sprinter.maxSprintPower = Math.max(1550, sprinter.maxSprintPower);
    sprinter.wPrimeMax = Math.max(26000, sprinter.wPrimeMax);
    sprinter.wPrimeBal = sprinter.wPrimeMax;
    sprinter.targetRole = 'attack';
    sprinter.isMovingUp = true;
    sprinter.posture = 'standing';
    sprinter.power = 980;
    sprinter.targetPower = 1150;
    sprinter.desiredPowerWatts = 1150;

    const aheadWall = peloton[0];
    aheadWall.distance = pocketDist + 2.3;
    aheadWall.dist3dM = aheadWall.distance;
    aheadWall.lane3dM = 0.02;
    aheadWall.speed = baseSpeed - 0.35;

    const leftWall = peloton[1];
    leftWall.distance = pocketDist + 0.65;
    leftWall.dist3dM = leftWall.distance;
    leftWall.lane3dM = -0.82;
    leftWall.speed = baseSpeed - 0.15;

    const rightWall = peloton[2];
    rightWall.distance = pocketDist + 0.75;
    rightWall.dist3dM = rightWall.distance;
    rightWall.lane3dM = 0.84;
    rightWall.speed = baseSpeed - 0.15;

    const frontLeftWall = peloton[3];
    frontLeftWall.distance = pocketDist + 2.85;
    frontLeftWall.dist3dM = frontLeftWall.distance;
    frontLeftWall.lane3dM = -0.95;
    frontLeftWall.speed = baseSpeed - 0.2;
  }

  return { riders: peloton, featuredRiderId };
}
