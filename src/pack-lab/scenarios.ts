/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CourseRoute, CourseSector, GpxTrackPoint, RiderState } from '../game/types.ts';
import { createConfiguredPeloton } from '../game/roster.ts';
import { CourseSpline3D } from '../game/render3d/courseSpline3d.ts';
import { sampleRoadProfileAtDistance } from '../game/render3d/roadMeshBuilder.ts';

export type PackLabSituationId =
  | 'descent-hairpin'
  | 'straight-flat'
  | 'tight-bend'
  | 's-curve'
  | 'road-narrowing'
  | 'boxed-in-sprint'
  | 'trainer-z2-wheel-hold'
  | 'trainer-climb-punch-moveup'
  | 'trainer-bias-and-command';

export type PackLabSurfaceOverride = 'preset' | 'tarmac' | 'cobbles' | 'sterrato';

export interface PackLabRoadConfig {
  /** Multiplier on road width (1.0 = preset default 7.5m tarmac) */
  roadWidthScale: number;
  /** Multiplier on bend radii (1.0 = preset default; <1 tighter, >1 wider) */
  bendRadiusScale: number;
  /** Road surface override ('preset' preserves scenario sectors) */
  surface: PackLabSurfaceOverride;
  /** Wet road toggle (reduces tire grip and max braking decel) */
  isWet: boolean;
}

export const DEFAULT_PACK_LAB_ROAD_CONFIG: Readonly<PackLabRoadConfig> = Object.freeze({
  roadWidthScale: 1.0,
  bendRadiusScale: 1.0,
  surface: 'preset',
  isWet: false,
});

export interface PlacedRiderOverride {
  index: number;
  /** Offset relative to scenario startDistanceM (m) */
  distOffsetM: number;
  /** Lateral lane coordinate (m) */
  laneM: number;
}

export interface PackLabSituationMeta {
  id: PackLabSituationId;
  label: string;
  description: string;
  initialSpeedMps: number;
  startDistanceM: number;
  hasBends: boolean;
}

export const PACK_LAB_SITUATIONS: readonly PackLabSituationMeta[] = [
  {
    id: 'descent-hairpin',
    label: 'Descent, hairpin',
    description: 'Fast -10% alpine descent (~80 km/h) into a sharp 180° hairpin (R=13 m) to test straight-line braking, parallel corner arcs, and clean exit stretch.',
    initialSpeedMps: 19.5,
    startDistanceM: 210,
    hasBends: true,
  },
  {
    id: 'straight-flat',
    label: 'Straight flat',
    description: 'Flat 4.5 km boulevard for steady drafting, wheel-locks, and pack envelope stability.',
    initialSpeedMps: 12.4,
    startDistanceM: 45,
    hasBends: false,
  },
  {
    id: 'tight-bend',
    label: 'Tight bend',
    description: 'Fast approach into sharp 100°/115° hairpins (R=16–18 m) to test braking, racing lines, and stringing out.',
    initialSpeedMps: 13.2,
    startDistanceM: 45,
    hasBends: true,
  },
  {
    id: 's-curve',
    label: 'S-curve',
    description: 'Linked right-left-right-left sweeping chicanes (R=26–34 m) for apex-to-apex transitions.',
    initialSpeedMps: 12.8,
    startDistanceM: 35,
    hasBends: true,
  },
  {
    id: 'road-narrowing',
    label: 'Road narrowing',
    description: 'Wide 7.5 m tarmac pinching into a 4.4 m cobble funnel and 3.8 m choke corridor.',
    initialSpeedMps: 12.2,
    startDistanceM: 35,
    hasBends: true,
  },
  {
    id: 'boxed-in-sprint',
    label: 'Boxed-in sprint',
    description: 'Faster sprinter starts boxed mid-pack inside the finale to test blocked governor and Surge-to-Slip.',
    initialSpeedMps: 13.4,
    startDistanceM: 520,
    hasBends: false,
  },
] as const;

export const TRAINER_FEEL_SITUATIONS: readonly PackLabSituationMeta[] = [
  {
    id: 'trainer-z2-wheel-hold',
    label: 'Trainer Z2 wheel hold',
    description: 'Mid-pack human on a rolling road holding steady 0.72x CP with low-pass power jitter to measure draft retention and phantom braking.',
    initialSpeedMps: 11.4,
    startDistanceM: 45,
    hasBends: false,
  },
  {
    id: 'trainer-climb-punch-moveup',
    label: 'Trainer climb punch',
    description: '48-rider pack on a 6% climb where the mid-pack player cruises, punches 1.45x CP for 12s to move up, then settles.',
    initialSpeedMps: 6.2,
    startDistanceM: 45,
    hasBends: false,
  },
  {
    id: 'trainer-bias-and-command',
    label: 'Trainer bias & command',
    description: 'Mid-pack player toggles road-side bias (Left -> Right -> Center) with a tactical move-up approaching a sweeping bend.',
    initialSpeedMps: 11.6,
    startDistanceM: 45,
    hasBends: true,
  },
] as const;

export const ALL_PACK_LAB_SITUATIONS: readonly PackLabSituationMeta[] = [
  ...PACK_LAB_SITUATIONS,
  ...TRAINER_FEEL_SITUATIONS,
] as const;

export function isTrainerFeelSituation(id: PackLabSituationId): boolean {
  return (
    id === 'trainer-z2-wheel-hold' ||
    id === 'trainer-climb-punch-moveup' ||
    id === 'trainer-bias-and-command'
  );
}

export function getSituationMeta(id: PackLabSituationId): PackLabSituationMeta {
  return ALL_PACK_LAB_SITUATIONS.find((s) => s.id === id) ?? PACK_LAB_SITUATIONS[0];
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

export interface HumanPowerJitterState {
  rngState: number;
  stage1: number;
  stage2: number;
}

/**
 * Deterministic 2-pole low-pass-filtered human smart-trainer power jitter.
 * Cutoff ~0.75 Hz, strictly clamped to [-maxWatts, +maxWatts] (default +-12 W).
 */
export class HumanPowerJitterFilter {
  private readonly rng: SeededRng;
  private readonly cutoffHz: number;
  private readonly maxWatts: number;
  private stage1 = 0;
  private stage2 = 0;

  constructor(seed: number, maxWatts = 12, cutoffHz = 0.75) {
    this.rng = createSeededRng((seed ^ 0x9e3779b9) >>> 0);
    this.maxWatts = maxWatts;
    this.cutoffHz = cutoffHz;
  }

  public next(dtSeconds: number): number {
    const dt = Math.max(1 / 240, Math.min(0.05, dtSeconds));
    const u1 = Math.max(1e-7, this.rng.next());
    const u2 = this.rng.next();
    // Box-Muller unit normal sample
    const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    // Cascaded 1-pole low-pass at ~0.75 Hz (smooth human pedal torque wobble)
    const alpha = 1 - Math.exp(-2 * Math.PI * this.cutoffHz * dt);
    // Scale normal white noise so steady-state RMS is ~5.5 W with natural excursions near +-12 W
    const input = z * 42.0;
    this.stage1 += (input - this.stage1) * alpha;
    this.stage2 += (this.stage1 - this.stage2) * alpha;
    if (this.stage2 > this.maxWatts) return this.maxWatts;
    if (this.stage2 < -this.maxWatts) return -this.maxWatts;
    return this.stage2;
  }

  public getState(): HumanPowerJitterState {
    return {
      rngState: this.rng.getState(),
      stage1: this.stage1,
      stage2: this.stage2,
    };
  }

  public setState(state: HumanPowerJitterState): void {
    this.rng.setState(state.rngState);
    this.stage1 = state.stage1;
    this.stage2 = state.stage2;
  }

  public reset(seed: number): void {
    this.rng.setState(((Math.floor(Number.isFinite(seed) ? seed : 1) ^ 0x9e3779b9) >>> 0) || 1);
    this.stage1 = 0;
    this.stage2 = 0;
  }
}

const METERS_PER_DEGREE_LAT = 111194.92664455873;

interface PathSegment {
  kind: 'straight' | 'arc';
  lengthM: number;
  /** Signed radius in meters for 'arc': +R = right turn, -R = left turn */
  signedRadiusM?: number;
  /** Optional fractional road gradient (e.g. -0.10 for a -10% descent) */
  grade?: number;
}

function buildGpxTrackFromSegments(
  segments: readonly PathSegment[],
  stepM = 4.0,
  startEleM = 600
): {
  trackPoints: GpxTrackPoint[];
  totalLengthM: number;
} {
  const trackPoints: GpxTrackPoint[] = [];
  let x = 0;
  let z = 0;
  let heading = 0;
  let cumDist = 0;
  let ele = startEleM;

  const pushPoint = () => {
    trackPoints.push({
      lat: -z / METERS_PER_DEGREE_LAT,
      lon: x / METERS_PER_DEGREE_LAT,
      ele,
      cumulativeDistanceMeters: cumDist,
    });
  };

  pushPoint();

  for (const seg of segments) {
    const steps = Math.max(2, Math.ceil(seg.lengthM / stepM));
    const ds = seg.lengthM / steps;
    const segGrade = seg.grade ?? 0;
    if (seg.kind === 'straight' || !seg.signedRadiusM || Math.abs(seg.signedRadiusM) < 1e-3) {
      const dx = Math.sin(heading) * ds;
      const dz = -Math.cos(heading) * ds;
      for (let i = 0; i < steps; i++) {
        x += dx;
        z += dz;
        cumDist += ds;
        ele += ds * segGrade;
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
        ele += ds * segGrade;
        pushPoint();
      }
    }
  }

  return { trackPoints, totalLengthM: cumDist };
}

export function buildSyntheticCourse(
  situation: PackLabSituationId,
  roadConfig: PackLabRoadConfig = DEFAULT_PACK_LAB_ROAD_CONFIG
): CourseRoute {
  const rScale = Math.max(0.55, Math.min(2.2, roadConfig.bendRadiusScale || 1.0));
  const arcSeg = (deg: number, baseSignedR: number): PathSegment => {
    const signedR = baseSignedR * rScale;
    return {
      kind: 'arc',
      lengthM: (deg * Math.PI / 180) * Math.abs(signedR),
      signedRadiusM: signedR,
    };
  };

  let segments: PathSegment[];
  let sectors: CourseSector[];
  let name: string;

  switch (situation) {
    case 'descent-hairpin': {
      const descentGrade = -0.10;
      const hairpinArc = arcSeg(180, -13);
      hairpinArc.grade = descentGrade;
      segments = [
        { kind: 'straight', lengthM: 540, grade: descentGrade },
        hairpinArc,
        { kind: 'straight', lengthM: 3600, grade: descentGrade },
      ];
      name = 'Pack Lab — Descent, hairpin';
      sectors = [
        {
          id: 'pl-descent-hairpin',
          name: 'Alpine Descent (-10%)',
          startKm: 0,
          endKm: 4.5,
          description: 'Steep -10% alpine descent into a tight 180° hairpin.',
          avgGradient: descentGrade,
          maxGradient: descentGrade,
          terrainStyle: 'steady',
          roadType: 'tarmac',
        },
      ];
      break;
    }

    case 'tight-bend': {
      segments = [
        { kind: 'straight', lengthM: 185 },
        arcSeg(100, 18),
        { kind: 'straight', lengthM: 125 },
        arcSeg(115, -16),
        { kind: 'straight', lengthM: 135 },
        arcSeg(85, 24),
        { kind: 'straight', lengthM: 3600 },
      ];
      name = 'Pack Lab — Tight Bend';
      sectors = [];
      break;
    }

    case 's-curve': {
      segments = [
        { kind: 'straight', lengthM: 145 },
        arcSeg(75, 30),
        { kind: 'straight', lengthM: 18 },
        arcSeg(115, -26),
        { kind: 'straight', lengthM: 18 },
        arcSeg(110, 26),
        { kind: 'straight', lengthM: 18 },
        arcSeg(95, -28),
        { kind: 'straight', lengthM: 22 },
        arcSeg(65, 34),
        { kind: 'straight', lengthM: 3600 },
      ];
      name = 'Pack Lab — S-Curve';
      sectors = [];
      break;
    }

    case 'road-narrowing': {
      segments = [
        { kind: 'straight', lengthM: 260 },
        arcSeg(22, 85),
        { kind: 'straight', lengthM: 420 },
        arcSeg(22, -85),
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

    case 'trainer-z2-wheel-hold': {
      // Smooth rolling road (+-2.5% rollers) on a straight tarmac boulevard
      segments = [
        { kind: 'straight', lengthM: 100, grade: 0.0 },
        { kind: 'straight', lengthM: 110, grade: 0.025 },
        { kind: 'straight', lengthM: 100, grade: -0.02 },
        { kind: 'straight', lengthM: 110, grade: 0.02 },
        { kind: 'straight', lengthM: 120, grade: -0.015 },
        { kind: 'straight', lengthM: 3200, grade: 0.0 },
      ];
      name = 'Pack Lab — Trainer Z2 Wheel Hold';
      sectors = [
        {
          id: 'pl-trainer-z2',
          name: 'Rolling Z2 Boulevard',
          description: 'Gentle rolling terrain for steady mid-pack Z2 wheel holding.',
          startKm: 0,
          endKm: 4.0,
          avgGradient: 0.005,
          maxGradient: 0.025,
          terrainStyle: 'undulated',
          roadType: 'tarmac',
        },
      ];
      break;
    }

    case 'trainer-climb-punch-moveup': {
      const climbGrade = 0.06;
      segments = [{ kind: 'straight', lengthM: 2400, grade: climbGrade }];
      name = 'Pack Lab — Trainer Climb Punch Move-Up';
      sectors = [
        {
          id: 'pl-trainer-climb',
          name: 'Steady 6% Climb',
          description: 'Sustained 6% tarmac climb for mid-pack punch & move-up testing.',
          startKm: 0,
          endKm: 2.5,
          avgGradient: climbGrade,
          maxGradient: climbGrade,
          terrainStyle: 'steady',
          roadType: 'tarmac',
        },
      ];
      break;
    }

    case 'trainer-bias-and-command': {
      segments = [
        { kind: 'straight', lengthM: 220 },
        arcSeg(70, 52),
        { kind: 'straight', lengthM: 2600 },
      ];
      name = 'Pack Lab — Trainer Bias & Command';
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

  const overrideSurface = roadConfig.surface !== 'preset' ? roadConfig.surface : null;

  if (sectors.length === 0 || overrideSurface !== null) {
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
        roadType: overrideSurface ?? 'tarmac',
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
  _spline: CourseSpline3D,
  placedOverrides?: readonly PlacedRiderOverride[]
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
  const usableHalfW = Math.min(2.65, Math.max(1.1, roadProf.usableHalfWidthM - 0.3));

  const cols =
    situation === 'descent-hairpin'
      ? 2
      : situation === 'road-narrowing'
      ? Math.min(5, Math.max(3, Math.ceil(Math.sqrt(safeCount) * 1.1)))
      : situation === 'boxed-in-sprint' || situation === 'trainer-climb-punch-moveup'
      ? 4
      : situation === 'trainer-z2-wheel-hold' || situation === 'trainer-bias-and-command'
      ? 4
      : Math.min(4, Math.max(2, Math.round(Math.sqrt(safeCount) * 0.85)));

  const rowSpacingM =
    situation === 'descent-hairpin'
      ? 2.75
      : situation === 'boxed-in-sprint'
      ? 2.25
      : situation === 'trainer-climb-punch-moveup'
      ? 2.45
      : 2.55;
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
      situation === 'descent-hairpin'
        ? 1.15
        : situation === 'road-narrowing'
        ? usableHalfW * 1.85
        : situation === 'boxed-in-sprint'
        ? Math.min(3.0, usableHalfW * 1.25)
        : Math.min(3.4, usableHalfW * 1.35);

    const laneCenterBias = situation === 'descent-hairpin' ? 0.55 : 0;
    const dist = Math.max(8, baseDistM - row * rowSpacingM + jitterLong);
    const lane = Math.max(
      -usableHalfW,
      Math.min(usableHalfW, laneCenterBias + colFrac * spanWidth + jitterLat)
    );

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

  // Configure mid-pack human smart-trainer rider for Trainer-Feel scenarios
  if (isTrainerFeelSituation(situation) && peloton.length >= 16) {
    // Deterministic start rank: P14-P18 (0-based 13..17) for 32-rider scenarios, P24-P28 (23..27) for 48-rider climb
    const seedOffset = ((Math.floor(Math.abs(seed)) % 5) + 5) % 5;
    const targetIdx =
      situation === 'trainer-climb-punch-moveup'
        ? Math.min(peloton.length - 4, 23 + seedOffset)
        : Math.min(peloton.length - 4, 13 + seedOffset);
    const player = peloton[targetIdx];
    featuredRiderId = player.id;
    player.isPlayer = true;
    player.isTrainerControlled = true;
    player.controlMode = 'tactical';
    player.playerLaneSide = null;
    player.playerLaneSideTimer = 0;
    player.wPrimeMax = Math.max(22000, player.wPrimeMax);
    player.wPrimeBal = player.wPrimeMax;
    const initFrac =
      situation === 'trainer-z2-wheel-hold'
        ? 0.72
        : situation === 'trainer-climb-punch-moveup'
        ? 0.75
        : 0.80;
    const initWatts = Math.round(player.criticalPower * initFrac);
    player.power = initWatts;
    player.targetPower = initWatts;
    player.desiredPowerWatts = initWatts;
    player.unclampedPowerWatts = initWatts;
    player.targetRole = 'draft';
    player.posture = 'hoods';
    player.isMovingUp = false;
    if (situation === 'trainer-bias-and-command') {
      player.lane3dM = 0.0;
    }
    if (situation === 'trainer-climb-punch-moveup') {
      // Give the climbing bunch consistent aerobic pacing so the climb speed stays realistic
      for (let i = 0; i < peloton.length; i++) {
        if (i === targetIdx) continue;
        const r = peloton[i];
        const climbW = Math.round(r.criticalPower * 0.82);
        r.power = climbW;
        r.targetPower = climbW;
        r.desiredPowerWatts = climbW;
        r.unclampedPowerWatts = climbW;
        r.posture = 'hoods';
      }
    }
  }

  // Apply custom user drag placements (from Place riders tool or URL ?placed=...)
  if (placedOverrides && placedOverrides.length > 0) {
    for (const ov of placedOverrides) {
      if (ov.index >= 0 && ov.index < peloton.length) {
        const r = peloton[ov.index];
        const nextDist = Math.max(4, baseDistM + ov.distOffsetM);
        const nextLane = Math.max(-usableHalfW - 0.3, Math.min(usableHalfW + 0.3, ov.laneM));
        r.distance = nextDist;
        r.dist3dM = nextDist;
        r.lane3dM = nextLane;
      }
    }
  }

  return { riders: peloton, featuredRiderId };
}
