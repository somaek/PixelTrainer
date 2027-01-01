/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { CourseRoute, RiderState } from '../types.ts';
import { computeRiderPhysiqueScales, type RiderPhysiqueScales } from '../riderPhysique.ts';
import { resolveRiderKitColors3D, type RiderKitColors } from './teamKitPalette3d.ts';
import {
  CourseSpline3D,
  createRoadFrame3D,
  createTurnCurvatureSample3D,
  type RoadFrame3D,
  type TurnCurvatureSample3D,
} from './courseSpline3d.ts';
import type { PackRiderPlacement3D } from './packPositioning3d.ts';
import {
  createPackPositioning,
  type IPackPositioning,
  type PackSolverVersion,
} from './packPositioningTypes.ts';
import {
  createGuidanceScratch,
  type RacingLineGuidance,
} from '../../engine/racingLineSolver.ts';
import { applySteerVelocityDeadband } from '../pelotonPositioningConfig.ts';
export { applySteerVelocityDeadband };
import {
  createRoadProfileSample3D,
  sampleRoadCrownElevationOffset,
  sampleRoadProfileAtDistance,
  type RoadProfileSample3D,
} from './roadMeshBuilder.ts';
import { getGraphicsPresetConfig, type GraphicsPresetTier } from './graphicsPresets.ts';
import {
  BIKE_SHOE_BALL_Z_M,
  BIKE_SHOE_SOLE_DROP_Y_M,
  createAeroCranksetGeometry,
  createConsolidatedBikeGeometry,
  createConsolidatedHeadHelmetGeometry,
  createConsolidatedLowerLegAndSockGeometry,
  createConsolidatedTorsoGeometry,
  createDeepSectionWheelGeometry,
  createSculptedForearmGeometry,
  createSculptedJerseyBackPatchGeometry,
  createSculptedPelvisGeometry,
  createSculptedSockAndShoeGeometry,
  createSculptedThighGeometry,
  createSculptedUpperArmGeometry,
  createWheelSpokeBlurDiscGeometry,
} from './cyclistGeometry3d.ts';
import {
  JerseyBackAtlas3D,
  createInstancedJerseyBackMaterial,
} from './jerseyBackAtlas3d.ts';
import {
  CRANK_EASE_OUT_ARC_RAD,
  CRANK_GRACE_BACK_RAD,
  CRANK_STRAIGHT_BRAKE_DEBOUNCE_SEC,
  CrankCaptureMode,
  CrankTargetKind,
  LEVEL_CRANK_TARGET_A_RAD,
  LEVEL_CRANK_TARGET_B_RAD,
  createCrankCaptureState,
  resetCrankCaptureState,
  selectCrankTargetAndMode,
  stepCornerCrankCaptureScalar,
  stepCrankCapture,
  type CrankCaptureInput,
  type CrankCaptureState,
} from './crankCapture3d.ts';

export {
  CRANK_EASE_OUT_ARC_RAD,
  CRANK_GRACE_BACK_RAD,
  CRANK_STRAIGHT_BRAKE_DEBOUNCE_SEC,
  CrankCaptureMode,
  CrankTargetKind,
  LEVEL_CRANK_TARGET_A_RAD,
  LEVEL_CRANK_TARGET_B_RAD,
  createCrankCaptureState,
  selectCrankTargetAndMode,
  stepCrankCapture,
  type CrankCaptureInput,
  type CrankCaptureState,
};

export type FirstPersonHideMode3D = 'full' | 'body-only';

/** Distance threshold (m) where non-focus riders transition to Tier-1 fast mid-LOD limb placement & skip alpha spoke blur. */
export const PELOTON_MID_LOD_DIST_M = 110;
/** Max visible distance (m) for chase/first-person/rear/side cameras before culling. */
export const PELOTON_MAX_CULL_DIST_M = 180;
/** Max visible distance (m) for helicopter camera far silhouettes. */
export const PELOTON_HELI_MAX_CULL_DIST_M = 420;
/** Base rider bounding-sphere radius (m) for 6-plane frustum culling. */
export const PELOTON_FRUSTUM_SPHERE_RADIUS_M = 3.2;

const PELOTON_MID_LOD_DIST_SQ = PELOTON_MID_LOD_DIST_M * PELOTON_MID_LOD_DIST_M;
const PELOTON_MAX_CULL_DIST_SQ = PELOTON_MAX_CULL_DIST_M * PELOTON_MAX_CULL_DIST_M;
const PELOTON_HELI_MAX_CULL_DIST_SQ = PELOTON_HELI_MAX_CULL_DIST_M * PELOTON_HELI_MAX_CULL_DIST_M;

export interface RiderSurfaceRattle3D {
  bikeLiftM: number;
  riderLiftM: number;
  bikePitchRad: number;
  bikeRollRad: number;
}

export interface DustEmitterSample3D {
  x: number;
  y: number;
  z: number;
  fwdX: number;
  fwdY: number;
  fwdZ: number;
  speedMps: number;
  dirtWeight: number;
  riderSeed: number;
}

export interface PelotonCameraCullingInfo3D {
  posX: number;
  posY: number;
  posZ: number;
  fwdX: number;
  fwdY: number;
  fwdZ: number;
  mode: 'chase' | 'first-person' | 'rear-view' | 'side-view' | 'helicopter';
  active: boolean;
  /** Optional pre-allocated 6-plane camera frustum for exact zero-GC frustum culling. */
  frustum?: THREE.Frustum | null;
  /** False on camera cuts/teleports to skip 1-frame frustum test and prevent edge pop-in. */
  frustumValid?: boolean;
  /** Extra sphere radius padding (m) accounting for 1-frame camera velocity. */
  camSpeedPadM?: number;
}

export interface PelotonUpdateTimings3D {
  packMs: number;
  pelotonMs: number;
  visibleCount?: number;
  tier0Count?: number;
  tier1Count?: number;
  tier2Count?: number;
  pass3Overlaps?: number;
  pass4bCorrections?: number;
  pass4bCapHits?: number;
  maxLatJumpM?: number;
  maxLongJumpM?: number;
}

/**
 * Pure deterministic per-rider cobble chatter and subtle gravel washboard vibration.
 * Spatial-frequency driven so vibration scales naturally with ground speed, stops at rest,
 * and varies independently per rider via `riderSeed`.
 */
export function computeSurfaceRattle3D(
  distM: number,
  speedMps: number,
  cobbleWeight: number,
  dirtWeight: number,
  riderSeed: number,
  out: RiderSurfaceRattle3D,
  ribinouWeight = 0
): RiderSurfaceRattle3D {
  const safeSpeed = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  const speedScale = clamp((safeSpeed - 0.8) / 8.5, 0, 1.25);
  const cw = clamp(cobbleWeight, 0, 1);
  const dw = clamp(dirtWeight, 0, 1);
  const rw = clamp(ribinouWeight, 0, 1);

  if (speedScale <= 0.001 || (cw <= 0.001 && dw <= 0.001 && rw <= 0.001)) {
    out.bikeLiftM = 0;
    out.riderLiftM = 0;
    out.bikePitchRad = 0;
    out.bikeRollRad = 0;
    return out;
  }

  const p1 = (riderSeed & 1023) * 0.00614;
  const p2 = ((riderSeed >>> 10) & 1023) * 0.00614;
  const p3 = ((riderSeed >>> 20) & 1023) * 0.00614;

  let bikeLiftM = 0;
  let riderLiftM = 0;
  let bikePitchRad = 0;
  let bikeRollRad = 0;

  if (cw > 0.001) {
    const sFront = Math.sin(distM * 12.375 + p1) * 0.55 + Math.sin(distM * 21.9 + p2) * 0.45;
    const rearD = distM - 1.0;
    const sRear = Math.sin(rearD * 12.375 + p1) * 0.55 + Math.sin(rearD * 21.9 + p2) * 0.45;
    const undulation = Math.sin(distM * 3.225 + p3) * 0.5 + 0.5;
    const env = 0.55 + 0.45 * undulation;

    const frontHop = Math.max(0, sFront) * env;
    const rearHop = Math.max(0, sRear) * env;
    const cScale = cw * speedScale * 0.75;

    bikeLiftM += (0.5 * (frontHop + rearHop) * 0.052 + 0.010 * undulation) * cScale;
    riderLiftM += (0.38 * (frontHop + rearHop) * 0.044 + 0.008 * undulation) * cScale;
    bikePitchRad += (frontHop - rearHop) * 0.036 * cScale;
    bikeRollRad += Math.sin(distM * 14.775 + p3) * 0.034 * cScale;
  }

  if (dw > 0.001) {
    const dScale = dw * speedScale;
    const gravelHop = Math.max(0, Math.sin(distM * 11.4 + p2)) * 0.009 * dScale;
    bikeLiftM += gravelHop;
    riderLiftM += gravelHop * 0.55;
    bikePitchRad += Math.sin(distM * 14.2 + p1) * 0.004 * dScale;
    bikeRollRad += Math.sin(distM * 12.6 + p3) * 0.004 * dScale;
  }

  // Narrow rutted double-track / ribinou: rougher uneven turf & sandy track bounce than sterrato, below cobbles
  if (rw > 0.001) {
    const rScale = rw * speedScale;
    const ribHop =
      (Math.max(0, Math.sin(distM * 9.8 + p1)) * 0.6 +
        Math.max(0, Math.sin(distM * 16.5 + p2)) * 0.4) *
      0.019 *
      rScale;
    bikeLiftM += ribHop;
    riderLiftM += ribHop * 0.65;
    bikePitchRad += Math.sin(distM * 12.9 + p2) * 0.011 * rScale;
    bikeRollRad += Math.sin(distM * 11.1 + p3) * 0.013 * rScale;
  }

  out.bikeLiftM = bikeLiftM;
  out.riderLiftM = riderLiftM;
  out.bikePitchRad = bikePitchRad;
  out.bikeRollRad = bikeRollRad;
  return out;
}

export const MAX_PELOTON_INSTANCES = 256;

// Corner lean, heading yaw, front-wheel steer, and render-framerate wheel spin smoothing constants
const TWO_PI = Math.PI * 2;
const DEG_TO_RAD = Math.PI / 180;
const YAW_SMOOTH_RATE = 22.0;
const STEER_SMOOTH_RATE = 7.5;
const SPEED_SMOOTH_RATE = 10.0;
const LANE_VISUAL_SPRING_OMEGA = 13.5;
const MAX_WHEEL_SPIN_DT_SEC = 0.05;
const TURN_CURVATURE_LOOKAHEAD_M = 6.5;
const GRAVITY_MPS2 = 9.81;
export const MAX_CORNER_LEAN_RAD = 42.0 * DEG_TO_RAD; // ~0.7330 rad (~42°)
export const MAX_VISUAL_YAW_RAD = 10.0 * DEG_TO_RAD; // Velocity-aligned lane-change heading yaw cap (±10°)
export const MAX_LAT_ACCEL_LEAN_RAD = 6.0 * DEG_TO_RAD; // Lateral-acceleration lean coupling cap (±6°)
export const LAT_ACCEL_ROLL_SMOOTH_RATE = 6.0; // Calm damping on lateral-accel roll coupling against pack micro-steps
export const CORNER_COAST_LEAN_JITTER_MAX_RAD = 1.5 * DEG_TO_RAD; // ±1.5° per-rider coasting threshold jitter
export const CORNER_COAST_TAU_JITTER_MAX_SEC = 0.04; // ±0.04 s per-rider crank-park tau jitter

// Curvature-lookahead lean, low-speed hairpin floor, and asymmetric exponential damping tuning
export interface RiderLeanTuning {
  leanLookaheadSec: number;
  leanTauIn: number;
  leanTauOut: number;
}

export const DEFAULT_RIDER_LEAN_TUNING: Readonly<RiderLeanTuning> = Object.freeze({
  leanLookaheadSec: 0.30,
  leanTauIn: 0.28,
  leanTauOut: 0.14,
});

const LEAN_LOOKAHEAD_MIN_M = 2.5;
const LEAN_LOOKAHEAD_MAX_M = 10.0;
const LOW_SPEED_LEAN_FLOOR_MAX_RAD = 11.0 * DEG_TO_RAD; // ~0.1920 rad (11°)
const LOW_SPEED_LEAN_FLOOR_DEADZONE = 0.006;            // rad/m (R >= 167m stays 0°)
const LOW_SPEED_LEAN_FLOOR_GAIN = 3.7;                  // rad / (rad/m): R=20m -> ~9.3°, R<=17m -> 11°

// Exit-lean alignment constants: prevent sustained lean opposite lateral exit unwind on straights
export const EXIT_LEAN_STRAIGHT_DEADZONE = LOW_SPEED_LEAN_FLOOR_DEADZONE; // 0.006 rad/m
export const EXIT_LEAN_UNWIND_VEL_MIN_MPS = 0.15;
export const EXIT_LEAN_UNWIND_VEL_FULL_MPS = 0.85;
export const EXIT_LEAN_TAU_OUT_MIN_SEC = 0.060; // Smooth upright settle during straight exit unwind (no snap)

// Outside-foot-down corner coasting posture (player + AI, instanced with zero extra draw calls)
export const CORNER_COAST_MIN_SPEED_MPS = 2.0;
export const CORNER_COAST_ENTER_LEAN_RAD = 14.0 * DEG_TO_RAD; // ~0.2443 rad (14°)
export const CORNER_COAST_EXIT_LEAN_RAD = 10.0 * DEG_TO_RAD;  // ~0.1745 rad (10°)
export const CORNER_COAST_BRAKE_CURV_RAD_PER_M = 0.015;       // |κ_local| > 0.015 rad/m while braking
export const CORNER_COAST_CRANK_TAU_SEC = 0.12;               // Exponential shortest-path BDC settle
export const CORNER_COAST_BLEND_IN_RATE = 7.5;
export const CORNER_COAST_BLEND_OUT_RATE = 9.5;
export const CORNER_COAST_HEAD_YAW_MIN_RAD = 8.0 * DEG_TO_RAD;
export const CORNER_COAST_HEAD_YAW_MAX_RAD = 14.0 * DEG_TO_RAD;
export const CORNER_COAST_RIGHT_TURN_CRANK_RAD = 0;           // Right turn (+κ): left foot at 6 o'clock (BDC)
export const CORNER_COAST_LEFT_TURN_CRANK_RAD = Math.PI;      // Left turn (-κ): right foot at 6 o'clock (BDC)

// High-speed tight-cornering tuck state (descending/cornering coasting overlay)
export const CORNER_TUCK_LOOKAHEAD_M = 12.5;
export const CORNER_TUCK_ENTER_LEAN_RAD = 22.0 * DEG_TO_RAD; // ~0.3840 rad (~22.0°, nudged up from 19.0°)
export const CORNER_TUCK_EXIT_LEAN_RAD = 17.5 * DEG_TO_RAD; // ~0.3054 rad (~17.5°, nudged up from 14.0°)
export const CORNER_TUCK_MIN_SPEED_MPS = 6.5; // ~23.4 km/h
export const CORNER_TUCK_EXIT_SPEED_MPS = 5.6; // ~20.2 km/h (hysteresis)
export const CORNER_TUCK_MAX_ENTER_GRADIENT = 0.02; // Disable tight-cornering tuck on climbs >= +2.0% grade
export const CORNER_TUCK_FORCE_EXIT_GRADIENT = 0.028; // Hysteresis exit when entering a climb >= +2.8% grade
export const CORNER_TUCK_BLEND_IN_RATE = 6.5;
export const CORNER_TUCK_BLEND_OUT_RATE = 9.0; // Snappy exit blend-out (down from lingering 4.5)
export const CRANK_PARK_DAMP_RATE = 10.0;
export const CORNER_HIP_SHIFT_MAX_M = 0.050; // 5.0 cm lateral hip shift toward outside of turn
export const CORNER_TORSO_COUNTER_ROLL_RATIO = 0.25; // 25% of bikeLeanAngle back toward vertical
export const CORNER_CROUCH_TORSO_PITCH_RAD = 12.5 * DEG_TO_RAD;
export const CORNER_OUTSIDE_HEEL_DROP_RAD = -6.5 * DEG_TO_RAD; // 6.5° heel below toe on outside 6 o'clock pedal
export const CORNER_INSIDE_KNEE_FLARE_M = 0.15; // 15 cm inside knee apex flare
export const CORNER_DROPS_HAND_X = 0.196;
export const CORNER_DROPS_HAND_Y = 0.772;
export const CORNER_DROPS_HAND_Z = 0.508;
export const CORNER_SHOULDER_YAW_RAD = 5.0 * DEG_TO_RAD; // 5° shoulder rotation toward turn
export const CORNER_HEAD_YAW_MIN_RAD = 15.0 * DEG_TO_RAD;
export const CORNER_HEAD_YAW_MAX_RAD = 25.0 * DEG_TO_RAD;
export const CORNER_HEAD_COUNTER_ROLL_RATIO = 0.55; // 55% of bikeLeanAngle horizon leveling

// Feathered corner braking pose coupling (triggers at brakeIntensity > 0.15 before apex tuck)
export const BRAKE_POSE_THRESHOLD = 0.15;
export const BRAKE_SMOOTH_RATE = 9.0;
export const BRAKE_HAND_X = 0.194;
export const BRAKE_HAND_Y = 0.818;
export const BRAKE_HAND_Z = 0.522;
export const BRAKE_PELVIS_SHIFT_Z_M = -0.042; // 4.2 cm rearward weight shift under braking
export const BRAKE_PELVIS_DROP_Y_M = -0.010;
export const BRAKE_TORSO_BRACE_PITCH_RAD = 0.08;

// Pose state machine hysteresis, telemetry smoothing, & micro-gesture tuning
const TELEMETRY_SMOOTH_RATE = 2.2;
const POSE_DWELL_MIN_SEC = 1.35;
const SUPER_TUCK_ENTRY_DWELL_SEC = 0.85;
const SUPER_TUCK_HOLD_MIN_SEC = 1.8;
const SPRINT_COMMIT_SEC = 0.55;
const EASY_GESTURE_DELAY_SEC = 3.0;
const EASY_HEAD_GLANCE_MAX_RAD = 14.0 * DEG_TO_RAD;
const ACTIVE_HEAD_GLANCE_MAX_RAD = 11.0 * DEG_TO_RAD;
const EFFORT_HEAD_DIP_MAX_RAD = 7.5 * DEG_TO_RAD;
const LANE_HEAD_GLANCE_MAX_RAD = 10.0 * DEG_TO_RAD;
const BIKE_ROCK_PHASE_LAG_RAD = 0.28;

export type PelotonGraphicsQualityTier = GraphicsPresetTier;

export interface CorneringDetailScales {
  readonly kneeFlareScale: number;
  readonly heelDropScale: number;
  readonly headCounterRollScale: number;
  readonly shoulderAsymScale: number;
  readonly headYawScale: number;
}

const CORNERING_DETAIL_LEVEL_2: Readonly<CorneringDetailScales> = Object.freeze({
  kneeFlareScale: 1.0,
  heelDropScale: 1.0,
  headCounterRollScale: 1.0,
  shoulderAsymScale: 1.0,
  headYawScale: 1.0,
});

const CORNERING_DETAIL_LEVEL_1: Readonly<CorneringDetailScales> = Object.freeze({
  kneeFlareScale: 0.65,
  heelDropScale: 0.5,
  headCounterRollScale: 0.65,
  shoulderAsymScale: 0.5,
  headYawScale: 0.85,
});

const CORNERING_DETAIL_LEVEL_0: Readonly<CorneringDetailScales> = Object.freeze({
  kneeFlareScale: 0.0,
  heelDropScale: 0.0,
  headCounterRollScale: 0.0,
  shoulderAsymScale: 0.0,
  headYawScale: 0.0,
});

/**
 * Normalizes any angle in radians into `[0, 2π)`.
 */
export function normalizeAngleRad(angleRad: number): number {
  if (!Number.isFinite(angleRad)) return 0;
  let a = angleRad % TWO_PI;
  if (a < 0) a += TWO_PI;
  return a;
}

/**
 * Wraps an angular delta in radians to the shortest signed path `(-π, π]`.
 */
export function wrapShortestAngleDelta(deltaRad: number): number {
  if (!Number.isFinite(deltaRad)) return 0;
  let d = (deltaRad + Math.PI) % TWO_PI;
  if (d < 0) d += TWO_PI;
  return d - Math.PI;
}

/**
 * Physics-based steady-state bicycle corner lean angle `atan2(v^2 * curvature, g)` clamped to `±42°`.
 * Positive curvature = right turn -> positive lean around local `+Z` (leaning into `-X` rider-right).
 */
export function computePhysicsTargetLeanRad(speedMps: number, curvatureRadPerM: number): number {
  const v = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  const k = Number.isFinite(curvatureRadPerM) ? curvatureRadPerM : 0;
  const rawLean = Math.atan2(v * v * k, GRAVITY_MPS2);
  return clamp(rawLean, -MAX_CORNER_LEAN_RAD, MAX_CORNER_LEAN_RAD);
}

/**
 * Combines physics lean `atan2(v^2 * κ, g)` with a curvature-driven low-speed hairpin floor
 * (up to ±11° on tight switchbacks of R ≈ 12–20m, ~0° on straight/gentle curves), takes the
 * larger magnitude preserving the sign of `κ`, fades smoothly to 0 below 1.0 m/s, and clamps
 * to `±maxLeanRad`.
 */
export function computeTargetLeanWithFloorRad(
  speedMps: number,
  curvatureRadPerM: number,
  maxLeanRad = MAX_CORNER_LEAN_RAD
): number {
  const v = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  const k = Number.isFinite(curvatureRadPerM) ? curvatureRadPerM : 0;
  if (v <= 1e-4 || Math.abs(k) <= 1e-6) return 0;

  const thetaPhys = Math.atan2(v * v * k, GRAVITY_MPS2);
  const absK = Math.abs(k);
  const effectiveFloorK =
    absK > LOW_SPEED_LEAN_FLOOR_DEADZONE ? absK - LOW_SPEED_LEAN_FLOOR_DEADZONE : 0;
  const floorMag = Math.min(
    LOW_SPEED_LEAN_FLOOR_MAX_RAD,
    effectiveFloorK * LOW_SPEED_LEAN_FLOOR_GAIN
  );

  const combinedMag = Math.max(Math.abs(thetaPhys), floorMag);
  const speedFade = v < 1.0 ? v * v * (3 - 2 * v) : 1.0;
  const sign = k > 0 ? 1 : -1;
  return clamp(sign * combinedMag * speedFade, -maxLeanRad, maxLeanRad);
}

/**
 * Asymmetric framerate-independent exponential damping for bike lean:
 * - Lean-in (same sign as current lean and `|target| > |current|`): `tauIn` (default 0.28 s)
 * - Recovery upright or S-curve sign-flip: `tauOut` (default 0.14 s)
 */
/**
 * Computes a lightly smoothed, bounded lateral path curvature term (+d2(renderLaneM)/ds2)
 * matching PixelTrainer's coordinate convention (+laneM = right, +curvature = right turn,
 * so kappaPath = kappaRoad + d2(renderLaneM)/ds2). Includes a straight-road deadband to
 * suppress micro-jostle wobble while letting deliberate pre-turn carve arcs lean early.
 */
export function stepRiderPathCurvatureRadPerM(
  state: Pick<
    RiderVisualState,
    | 'pathCurvInit'
    | 'prevPathDistM'
    | 'prevPathLaneM'
    | 'prevPathSlopeDyDs'
    | 'hasPrevPathSlope'
    | 'smoothPathCurvRadPerM'
  >,
  distM: number,
  laneM: number,
  speedMps: number,
  roadCurvNow: number,
  roadCurvLook: number,
  dtSec: number
): number {
  if (!state.pathCurvInit || Math.abs(distM - state.prevPathDistM) > 6.0) {
    state.prevPathDistM = distM;
    state.prevPathLaneM = laneM;
    state.prevPathSlopeDyDs = 0;
    state.hasPrevPathSlope = false;
    state.smoothPathCurvRadPerM = 0;
    state.pathCurvInit = true;
    return 0;
  }
  if (dtSec <= 1e-5) {
    return state.smoothPathCurvRadPerM;
  }
  if (speedMps < 2.5) {
    state.smoothPathCurvRadPerM *= Math.exp(-dtSec / 0.15);
    if (Math.abs(state.smoothPathCurvRadPerM) < 1e-5) state.smoothPathCurvRadPerM = 0;
    return state.smoothPathCurvRadPerM;
  }

  const ds = distM - state.prevPathDistM;
  if (ds >= Math.max(0.85, speedMps * 0.08)) {
    const rawSlope = clamp((laneM - state.prevPathLaneM) / ds, -0.35, 0.35);
    const slopeAlpha = 1 - Math.exp(-ds / 1.4);
    const nextSlope = state.hasPrevPathSlope
      ? state.prevPathSlopeDyDs + (rawSlope - state.prevPathSlopeDyDs) * slopeAlpha
      : rawSlope;
    const rawD2yDs2 = state.hasPrevPathSlope
      ? clamp((nextSlope - state.prevPathSlopeDyDs) / ds, -0.028, 0.028)
      : 0;
    state.prevPathDistM = distM;
    state.prevPathLaneM = laneM;
    state.prevPathSlopeDyDs = nextSlope;
    state.hasPrevPathSlope = true;

    const deadband =
      Math.abs(roadCurvNow) < 0.003 && Math.abs(roadCurvLook) < 0.003 ? 0.0022 : 0.0006;
    const absD2 = Math.abs(rawD2yDs2);
    const effD2 = absD2 <= deadband ? 0 : Math.sign(rawD2yDs2) * (absD2 - deadband);
    const alpha = 1 - Math.exp(-dtSec / 0.14);
    state.smoothPathCurvRadPerM = clamp(
      state.smoothPathCurvRadPerM + (effD2 - state.smoothPathCurvRadPerM) * alpha,
      -0.024,
      0.024
    );
    if (Math.abs(state.smoothPathCurvRadPerM) < 1e-5 && effD2 === 0) {
      state.smoothPathCurvRadPerM = 0;
    }
  }
  return state.smoothPathCurvRadPerM;
}

export function stepAsymmetricLeanRad(
  currentLeanRad: number,
  targetLeanRad: number,
  dtSec: number,
  tauInSec = DEFAULT_RIDER_LEAN_TUNING.leanTauIn,
  tauOutSec = DEFAULT_RIDER_LEAN_TUNING.leanTauOut
): number {
  if (!(dtSec > 0)) return currentLeanRad;
  const isLeaningIn =
    currentLeanRad * targetLeanRad >= 0 && Math.abs(targetLeanRad) > Math.abs(currentLeanRad);
  const tau = Math.max(1e-4, isLeaningIn ? tauInSec : tauOutSec);
  const alpha = 1 - Math.exp(-dtSec / tau);
  return currentLeanRad + (targetLeanRad - currentLeanRad) * alpha;
}

function smoothstep01Unit(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * Aligns target lean angle with lateral exit unwinding so bikes never sustain lean opposite
 * their outward exit sweep on a straight segment (`|κ(s)| < 0.006 rad/m`), while preserving the
 * low-speed hairpin lean floor inside active turns (`|κ(s)| >= 0.026 rad/m`).
 */
export function computeExitAlignedTargetLeanRad(
  speedMps: number,
  leanTargetCurvature: number,
  roadCurvNow: number,
  roadCurvLook: number,
  laneVelMps: number,
  maxLeanRad = MAX_CORNER_LEAN_RAD
): number {
  const rawTarget = computeTargetLeanWithFloorRad(speedMps, leanTargetCurvature, maxLeanRad);
  if (Math.abs(rawTarget) <= 1e-5) return 0;

  const absLaneVel = Math.abs(laneVelMps);
  // Lateral unwind opposing lean: e.g., right turn (+lean) sweeping back left (laneVelMps < 0)
  if (laneVelMps * rawTarget < 0 && absLaneVel > EXIT_LEAN_UNWIND_VEL_MIN_MPS) {
    const absNow = Math.abs(roadCurvNow);
    const absLook = Math.abs(roadCurvLook);
    if (absNow < EXIT_LEAN_STRAIGHT_DEADZONE && absLook < EXIT_LEAN_STRAIGHT_DEADZONE) {
      return 0;
    }
    const isCurvDecaying = absLook < absNow * 0.85 || absNow < EXIT_LEAN_STRAIGHT_DEADZONE;
    if (isCurvDecaying) {
      const straightness = 1 - smoothstep01Unit((absNow - EXIT_LEAN_STRAIGHT_DEADZONE) / 0.020);
      const unwindStrength = smoothstep01Unit(
        (absLaneVel - EXIT_LEAN_UNWIND_VEL_MIN_MPS) /
          (EXIT_LEAN_UNWIND_VEL_FULL_MPS - EXIT_LEAN_UNWIND_VEL_MIN_MPS)
      );
      return rawTarget * (1 - straightness * unwindStrength);
    }
  }
  return rawTarget;
}

/**
 * Smoothly tightens upright recovery time constant `tauOut` (from default 0.14s down to 0.060s)
 * when a rider is unwinding laterally back toward the outside on a straightening exit while
 * still carrying residual opposite lean, eliminating crabby/sideways exit drift with zero snap.
 */
export function computeExitAlignedTauOutSec(
  baseTauOutSec: number,
  currentLeanRad: number,
  roadCurvNow: number,
  roadCurvLook: number,
  laneVelMps: number
): number {
  const absLaneVel = Math.abs(laneVelMps);
  if (
    currentLeanRad * laneVelMps < 0 &&
    absLaneVel > EXIT_LEAN_UNWIND_VEL_MIN_MPS &&
    Math.abs(roadCurvLook) < EXIT_LEAN_STRAIGHT_DEADZONE
  ) {
    const straightness =
      1 - smoothstep01Unit((Math.abs(roadCurvNow) - EXIT_LEAN_STRAIGHT_DEADZONE) / 0.018);
    const unwindFactor = smoothstep01Unit(
      (absLaneVel - EXIT_LEAN_UNWIND_VEL_MIN_MPS) /
        (EXIT_LEAN_UNWIND_VEL_FULL_MPS - EXIT_LEAN_UNWIND_VEL_MIN_MPS)
    );
    const tighten = straightness * unwindFactor;
    const minTau = Math.min(baseTauOutSec, EXIT_LEAN_TAU_OUT_MIN_SEC);
    return baseTauOutSec + (minTau - baseTauOutSec) * tighten;
  }
  return baseTauOutSec;
}

export interface RiderCoastJitter {
  readonly enterLeanRad: number;
  readonly exitLeanRad: number;
  readonly crankTauSec: number;
}

/**
 * Velocity-aligned heading yaw offset `clamp(atan2(latVelMps, max(speedMps, 2.0)), -10°, +10°)`.
 * Positive `latVelMps` (drifting road-right) yields positive `deltaYaw`, which maps to `-deltaYaw`
 * around bike-local `+Y` (`+X` = left, `-X` = right, `+Z` = forward).
 */
export function computeVelocityAlignedYawRad(latVelMps: number, speedMps: number): number {
  const vLat = Number.isFinite(latVelMps) ? latVelMps : 0;
  const vFwd = Number.isFinite(speedMps) ? Math.max(speedMps, 2.0) : 2.0;
  return clamp(Math.atan2(vLat, vFwd), -MAX_VISUAL_YAW_RAD, MAX_VISUAL_YAW_RAD);
}

/**
 * Lateral-acceleration roll coupling `clamp(atan2(latAccelMps2, g), -6°, +6°)`.
 * Positive `latAccelMps2` (accelerating road-right) yields positive roll around local `+Z` (leaning right),
 * matching the exact sign convention of curvature lean.
 */
export function computeLateralAccelRollRad(latAccelMps2: number): number {
  const aLat = Number.isFinite(latAccelMps2) ? latAccelMps2 : 0;
  return clamp(Math.atan2(aLat, GRAVITY_MPS2), -MAX_LAT_ACCEL_LEAN_RAD, MAX_LAT_ACCEL_LEAN_RAD);
}

/**
 * Deterministic per-rider coasting threshold & crank-park timing jitter seeded from rider ID hash:
 * - `±1.5°` around the `14° / 10°` entry/exit lean thresholds (preserving the 4° hysteresis band)
 * - `±0.04 s` around the `0.12 s` crank-park damping `tau`
 */
export function computeRiderCoastJitter(riderId: string): RiderCoastJitter {
  const h1 = hashStringFNV1a(riderId);
  const h2 = Math.imul(h1 ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  const uLean = ((h1 & 0xffff) / 0xffff) * 2 - 1;
  const uTau = ((h2 & 0xffff) / 0xffff) * 2 - 1;
  const leanOffsetRad = uLean * CORNER_COAST_LEAN_JITTER_MAX_RAD;
  const tauOffsetSec = uTau * CORNER_COAST_TAU_JITTER_MAX_SEC;
  return {
    enterLeanRad: CORNER_COAST_ENTER_LEAN_RAD + leanOffsetRad,
    exitLeanRad: CORNER_COAST_EXIT_LEAN_RAD + leanOffsetRad,
    crankTauSec: clamp(CORNER_COAST_CRANK_TAU_SEC + tauOffsetSec, 0.06, 0.20),
  };
}

/**
 * Per-rider outside-foot-down corner coasting hysteresis gate:
 * - Enter when `speedMps > 2.0` and (`|currentLeanRad| > enterLeanRad` or `isBraking && |κ_local| > 0.015`).
 * - Exit when `speedMps <= 2.0` or (`|currentLeanRad| < exitLeanRad` and not hard corner braking).
 */
export function stepCornerCoastHysteresis(
  wasCoasting: boolean,
  speedMps: number,
  currentLeanRad: number,
  isBraking: boolean,
  localCurvatureRadPerM: number,
  climbGrade = 0,
  enterLeanRad = CORNER_COAST_ENTER_LEAN_RAD,
  exitLeanRad = CORNER_COAST_EXIT_LEAN_RAD
): boolean {
  if (!(speedMps > CORNER_COAST_MIN_SPEED_MPS)) return false;
  const absLean = Math.abs(currentLeanRad);
  const isHardCornerBraking =
    isBraking && Math.abs(localCurvatureRadPerM) > CORNER_COAST_BRAKE_CURV_RAD_PER_M;
  if (climbGrade >= CORNER_TUCK_MAX_ENTER_GRADIENT && !isHardCornerBraking) {
    return false;
  }
  if (wasCoasting) {
    return !(absLean < exitLeanRad && !isHardCornerBraking);
  }
  return absLean > enterLeanRad || isHardCornerBraking;
}

/**
 * Target crank phase for outside-foot-down corner coasting:
 * - Right turn (`turnDir > 0`, `+κ`): `0 rad` (left/outside foot at 6 o'clock BDC, right knee raised 12 o'clock).
 * - Left turn (`turnDir < 0`, `-κ`): `π rad` (right/outside foot at 6 o'clock BDC, left knee raised 12 o'clock).
 */
export function getCornerCoastTargetCrankRad(turnDir: number): number {
  return turnDir >= 0 ? CORNER_COAST_RIGHT_TURN_CRANK_RAD : CORNER_COAST_LEFT_TURN_CRANK_RAD;
}

/**
 * Smoothly rotates the rider's crank angle along the shortest angular path toward the target
 * outside-foot-down BDC phase using framerate-independent exponential damping (`tau ≈ 0.12 s`).
 */
export function stepCornerCoastCrankRad(
  currentAngleRad: number,
  turnDir: number,
  dtSec: number,
  tauSec = CORNER_COAST_CRANK_TAU_SEC
): number {
  const cur = normalizeAngleRad(currentAngleRad);
  if (!(dtSec > 0) || turnDir === 0) return cur;
  const target = getCornerCoastTargetCrankRad(turnDir);
  const shortestDelta = wrapShortestAngleDelta(target - cur);
  const alpha = 1 - Math.exp(-dtSec / Math.max(1e-4, tauSec));
  return normalizeAngleRad(cur + shortestDelta * alpha);
}

/**
 * Steps the visual crankset phase with smooth forward-pedal capture (plus a <=10° backward grace
 * settle) during tight cornering (`cornerTuckWeight > 0.1`):
 * - Right turn (`turnDir = +1`): parks phase at `0` (left/outside at 6 o'clock, right/inside at 12 o'clock).
 * - Left turn (`turnDir = -1`): parks phase at `π` (right/outside at 6 o'clock, left/inside at 12 o'clock).
 * On exit (`cornerTuckWeight <= 0.1`), resumes forward cadence directly from the current angle.
 */
export function stepCornerCrankAngle(
  currentAngleRad: number,
  simDeltaRad: number,
  cornerTuckWeight: number,
  turnDir: number,
  dtSec: number
): number {
  return stepCornerCrankCaptureScalar(
    currentAngleRad,
    simDeltaRad,
    cornerTuckWeight,
    turnDir,
    dtSec
  );
}

/**
 * Gates fine tight-cornering animation details (inside knee apex flare, outside heel drop,
 * shoulder asymmetry, head look-through & horizon counter-roll) by `resolveRiderAnimationDetailLevel`.
 * Core bike lean and outside-foot-down crank parking remain active at all detail levels (0, 1, 2).
 */
export function resolveCorneringDetailScales(
  detailLevel: 0 | 1 | 2
): Readonly<CorneringDetailScales> {
  if (detailLevel === 2) return CORNERING_DETAIL_LEVEL_2;
  if (detailLevel === 1) return CORNERING_DETAIL_LEVEL_1;
  return CORNERING_DETAIL_LEVEL_0;
}

// Road surface layering & wheel grounding clearance (zero tarmac clipping)
export const SHADOW_SURFACE_OFFSET_M = 0.008;
export const TIRE_CONTACT_SHADOW_NORMAL_OFFSET_M = 0.02;
export const TIRE_CONTACT_SHADOW_WIDTH_M = 0.44;
export const TIRE_CONTACT_SHADOW_LENGTH_M = 1.78;
export const BIKE_GROUND_CLEARANCE_Y_M = 0.022;

// Dynamic crank-phase ankling parameters (positive = toe-down)
const ANKLING_BASE_RAD = 12.0 * DEG_TO_RAD;
const ANKLING_AMP_RAD = 10.0 * DEG_TO_RAD;
const ANKLING_PHASE_SHIFT_RAD = 110.0 * DEG_TO_RAD;

// High-speed spoke motion blur crossfade thresholds (~21 -> 33 km/h)
const WHEEL_BLUR_START_MPS = 21 / 3.6;
const WHEEL_BLUR_END_MPS = 33 / 3.6;

/**
 * Pure crank-phase dynamic ankling angle in radians (positive = toe-down).
 * Maintains ~15–25° toe-down from 5 o'clock through 9 o'clock and flattens toward ~0–5°
 * neutral over top dead center (11 o'clock to 2 o'clock).
 */
export function computeDynamicAnklingRad(legPhaseRad: number): number {
  return ANKLING_BASE_RAD + ANKLING_AMP_RAD * Math.sin(legPhaseRad - ANKLING_PHASE_SHIFT_RAD);
}

/**
 * Smoothstep crossfade [0..1] for wheel spoke motion blur above ~21 km/h.
 */
export function computeWheelSpokeBlurFactor(speedMps: number): number {
  const safeSpeed = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  const t = clamp(
    (safeSpeed - WHEEL_BLUR_START_MPS) / (WHEEL_BLUR_END_MPS - WHEEL_BLUR_START_MPS),
    0,
    1
  );
  return t * t * (3 - 2 * t);
}

/**
 * Gates secondary motion fidelity by camera distance and graphics preset:
 * - 2 (Full): full secondary motion (micro head dips/glances, seated shoulder roll, opposing elbow flex, dynamic ankling)
 * - 1 (Medium): simplified cadence shoulder roll + dynamic ankling (no micro head movements)
 * - 0 (Low): basic crank/leg cycle only (distant or Low preset riders)
 */
export function resolveRiderAnimationDetailLevel(
  camDistSq: number,
  qualityTier: GraphicsPresetTier,
  useCulling: boolean,
  isFocusRider: boolean
): 0 | 1 | 2 {
  const cfg = getGraphicsPresetConfig(qualityTier);
  const fullDistSq = cfg.riderFullAnimDistM * cfg.riderFullAnimDistM;
  const midDistSq = cfg.riderMidAnimDistM * cfg.riderMidAnimDistM;

  if (!useCulling) {
    if (cfg.riderFullAnimDistM > 0) return 2;
    if (qualityTier === 'medium') return 1;
    return isFocusRider ? 1 : 0;
  }
  if (cfg.riderFullAnimDistM > 0) {
    if (isFocusRider || camDistSq <= fullDistSq) return 2;
    if (camDistSq <= midDistSq) return 1;
    return 0;
  }
  if (qualityTier === 'medium') {
    return isFocusRider || camDistSq <= midDistSq ? 1 : 0;
  }
  return isFocusRider && camDistSq <= midDistSq ? 1 : 0;
}

// True-to-life 700c metric WorldTour road bike constants (origin = tire road contact midpoint)
const WHEEL_RADIUS_M = 0.35;
const BIKE_HALF_WHEELBASE_M = 0.55;
const REAR_HUB_Z = -0.50;
const FRONT_HUB_Z = 0.50;
const BIKE_WHEELBASE_M = FRONT_HUB_Z - REAR_HUB_Z;
const FRONT_STEER_LANE_GAIN = 0.42;
const MAX_FRONT_STEER_RAD = 24.0 * DEG_TO_RAD; // ~0.4189 rad (±24°)
const HUB_Y = WHEEL_RADIUS_M; // 0.35m
const BB_Z = -0.06;
const BB_Y = 0.28;
const CRANK_LEN_M = 0.175;

const SEATED_HIP_Y = 1.096;
const SEATED_HIP_Z = -0.198;
const HIP_SOCKET_FWD_OFFSET_M = 0.015;
const TORSO_LEN_M = 0.505;

const THIGH_LEN_M = 0.452;
const CALF_LEN_M = 0.442;
export const LEG_IK_MAX_REACH_RATIO = 0.985;
const UPPER_ARM_LEN_M = 0.340;
const FOREARM_LEN_M = 0.312;

// Fixed bike-local arm IK pole vector pointing down & back (decoupled from torso roll)
export const ARM_IK_POLE_X = 0.08;
export const ARM_IK_POLE_Y = -1.0;
export const ARM_IK_POLE_Z = -0.45;

const UP_Y = new THREE.Vector3(0, 1, 0);
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);

// Module-level zero-GC scratch objects for arm IK & orthonormal limb basis construction
const _armSpan = new THREE.Vector3();
const _armDir = new THREE.Vector3();
const _armBendAxis = new THREE.Vector3();
const _planeUpper = new THREE.Vector3();
const _planeFore = new THREE.Vector3();
const _planeSpan = new THREE.Vector3();
const _segBone = new THREE.Vector3();
const _segFront = new THREE.Vector3();
const _segRight = new THREE.Vector3();
const _segBasis = new THREE.Matrix4();
const _limbQuat = new THREE.Quaternion();
const _limbScale = new THREE.Vector3();
const _limbLocalMat = new THREE.Matrix4();
const _limbWorldMat = new THREE.Matrix4();

// Module-level zero-GC scratch objects for 3D analytical 2-bone leg IK with apex knee flare
const _legSpan = new THREE.Vector3();
const _legDir = new THREE.Vector3();
const _legFwdOrtho = new THREE.Vector3();
const _legLatOrtho = new THREE.Vector3();

// Module-level zero-GC scratch objects for strict parent-child forkSteerPivot -> wheelSpin composition
const _forkPivotPos = new THREE.Vector3();
const _forkPivotQuat = new THREE.Quaternion();
const _forkPivotMat = new THREE.Matrix4();
const _wheelSpinQuat = new THREE.Quaternion();
const _wheelSpinMat = new THREE.Matrix4();
const _wheelLocalMat = new THREE.Matrix4();
const _wheelUnitScale = new THREE.Vector3(1, 1, 1);
const _wheelOrigin = new THREE.Vector3(0, 0, 0);

/**
 * Analytical 3D 2-bone leg IK solver (hip -> knee -> ankle) clamped slightly below full
 * extension (`<= LEG_IK_MAX_REACH_RATIO * totalLegLen`) to prevent hyperextension or NaN/zero-angle
 * knee snaps during standing climbs & sprints. Knee-bend hint points strictly forward (+Z) in the
 * bike's sagittal plane unless `apexFlareM > 0` explicitly opens an inside cornering knee.
 * Allocation-free per frame.
 */
export function solveLegTwoBoneIK(
  hip: THREE.Vector3,
  ankle: THREE.Vector3,
  side: number,
  thighLen: number,
  calfLen: number,
  apexFlareM: number,
  outKnee: THREE.Vector3
): void {
  _legSpan.subVectors(ankle, hip);
  const rawDist = _legSpan.length();
  const totalLegLen = Math.max(0.16, thighLen + calfLen);
  const minReach = Math.max(0.14, Math.abs(thighLen - calfLen) + 0.015);
  const maxReach = Math.max(minReach + 0.01, totalLegLen * LEG_IK_MAX_REACH_RATIO);
  const d = clamp(rawDist, minReach, maxReach);

  if (rawDist > 1e-5) {
    _legDir.copy(_legSpan).divideScalar(rawDist);
  } else {
    _legDir.set(0, -1, 0);
  }

  const cosAlpha = clamp(
    (thighLen * thighLen + d * d - calfLen * calfLen) / (2 * thighLen * d),
    -1,
    1
  );
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));
  const kneePerpReach = thighLen * sinAlpha;

  // Orthonormal forward (+Z) and lateral (toward `side`) bend axes perpendicular to hip->ankle
  _legFwdOrtho.set(0, 0, 1).addScaledVector(_legDir, -_legDir.z);
  if (_legFwdOrtho.lengthSq() < 1e-8) {
    _legFwdOrtho.set(0, 1, 0).addScaledVector(_legDir, -_legDir.y);
    if (_legFwdOrtho.lengthSq() < 1e-8) {
      _legFwdOrtho.set(0, 0, 1);
    }
  }
  _legFwdOrtho.normalize();

  _legLatOrtho.crossVectors(_legFwdOrtho, _legDir);
  if (_legLatOrtho.lengthSq() < 1e-8) {
    _legLatOrtho.set(side >= 0 ? 1 : -1, 0, 0);
  } else {
    _legLatOrtho.normalize();
    if (_legLatOrtho.x * side < 0) {
      _legLatOrtho.negate();
    }
  }

  const desiredLatM = Math.max(0, apexFlareM);
  const sinFlare = kneePerpReach > 1e-4 ? clamp(desiredLatM / kneePerpReach, 0, 0.72) : 0;
  const cosFlare = Math.sqrt(Math.max(0, 1 - sinFlare * sinFlare));

  outKnee
    .copy(hip)
    .addScaledVector(_legDir, thighLen * cosAlpha)
    .addScaledVector(_legFwdOrtho, kneePerpReach * cosFlare)
    .addScaledVector(_legLatOrtho, kneePerpReach * sinFlare);
}

/**
 * Analytical 3D 2-bone arm IK solver driven by an explicit pole vector in rider-local space.
 * Locks elbow bending onto the plane defined by `shoulder -> hand` and `poleDir` so elbows track
 * smoothly downward and back toward the ribs without lateral flaring. Allocation-free per frame.
 */
export function solveArmTwoBoneIK(
  shoulder: THREE.Vector3,
  hand: THREE.Vector3,
  poleDir: THREE.Vector3,
  upperArmLen: number,
  forearmLen: number,
  outElbow: THREE.Vector3
): void {
  _armSpan.subVectors(hand, shoulder);
  const rawDist = _armSpan.length();
  const maxReach = Math.max(0.16, upperArmLen + forearmLen - 0.008);
  const minReach = Math.max(0.14, Math.abs(upperArmLen - forearmLen) + 0.015);

  if (rawDist > maxReach && rawDist > 1e-6) {
    const scale = maxReach / rawDist;
    hand.set(
      shoulder.x + _armSpan.x * scale,
      shoulder.y + _armSpan.y * scale,
      shoulder.z + _armSpan.z * scale
    );
  }

  const clampedDist = clamp(rawDist, minReach, maxReach);
  if (rawDist > 1e-5) {
    _armDir.copy(_armSpan).divideScalar(rawDist);
  } else {
    _armDir.set(0, 0, 1);
  }

  _armBendAxis.copy(poleDir).addScaledVector(_armDir, -poleDir.dot(_armDir));
  if (_armBendAxis.lengthSq() < 1e-8) {
    _armBendAxis.set(0, -1, 0).addScaledVector(_armDir, _armDir.y);
    if (_armBendAxis.lengthSq() < 1e-8) {
      _armBendAxis.set(0, 0, -1).addScaledVector(_armDir, _armDir.z);
    }
  }
  _armBendAxis.normalize();

  const cosAlpha = clamp(
    (upperArmLen * upperArmLen + clampedDist * clampedDist - forearmLen * forearmLen) /
      (2 * upperArmLen * clampedDist),
    -1,
    1
  );
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

  outElbow
    .copy(shoulder)
    .addScaledVector(_armDir, upperArmLen * cosAlpha)
    .addScaledVector(_armBendAxis, upperArmLen * sinAlpha);
}

/**
 * Computes a shared unit plane normal for an articulated arm (`shoulder -> elbow -> hand`).
 * Oriented so both upper arm and forearm share an identical lateral axis (`+X` on a down/back bend),
 * falling back cleanly when straight so limbs never snap or twist around their length axis.
 */
export function computeArmPlaneNormal(
  shoulder: THREE.Vector3,
  elbow: THREE.Vector3,
  hand: THREE.Vector3,
  fallbackPoleDir: THREE.Vector3 | null,
  outPlaneNormal: THREE.Vector3
): THREE.Vector3 {
  _planeUpper.subVectors(elbow, shoulder);
  _planeFore.subVectors(hand, elbow);
  // Equivalent to normalize(-cross(shoulderToElbow, elbowToHand)) so +X aligns consistently with rider-left
  outPlaneNormal.crossVectors(_planeFore, _planeUpper);
  if (outPlaneNormal.lengthSq() > 1e-8) {
    return outPlaneNormal.normalize();
  }

  if (fallbackPoleDir) {
    _planeSpan.subVectors(hand, shoulder);
    outPlaneNormal.crossVectors(_planeSpan, fallbackPoleDir);
    if (outPlaneNormal.lengthSq() > 1e-8) {
      return outPlaneNormal.normalize();
    }
  }

  return outPlaneNormal.set(1, 0, 0);
}

/**
 * Builds an allocation-free orthonormal rotation quaternion (`local +Y = startPos -> endPos`,
 * `local +Z = normalize(cross(lateralAxis, boneAxis))`, `local +X = cross(boneAxis, localZ)`)
 * using a fixed/stable lateral reference axis so vertical `-Y` segments never flip or twist.
 * Returns the clamped segment length (`>= 0.02`).
 */
export function computeLimbSegmentQuaternion(
  startPos: THREE.Vector3,
  endPos: THREE.Vector3,
  lateralAxis: THREE.Vector3,
  outQuat: THREE.Quaternion
): number {
  _segBone.subVectors(endPos, startPos);
  const rawLen = _segBone.length();
  const len = Math.max(0.02, rawLen);
  if (rawLen > 1e-6) {
    _segBone.divideScalar(rawLen);
  } else {
    _segBone.set(0, -1, 0);
  }

  _segFront.crossVectors(lateralAxis, _segBone);
  if (_segFront.lengthSq() < 1e-8) {
    _segFront.crossVectors(AXIS_X, _segBone);
    if (_segFront.lengthSq() < 1e-8) {
      _segFront.crossVectors(AXIS_Z, _segBone);
    }
  }
  _segFront.normalize();

  _segRight.crossVectors(_segBone, _segFront).normalize();
  _segBasis.makeBasis(_segRight, _segBone, _segFront);
  outQuat.setFromRotationMatrix(_segBasis);
  return len;
}

/**
 * Shared singularity-free limb orientation helper for thighs, calves, upper arms, and forearms.
 * Reuses module-level scratch math (zero per-frame heap allocations) and supports both standalone
 * `THREE.Object3D` meshes and consolidated `THREE.InstancedMesh` slots.
 */
export function orientLimbSegment(
  mesh: THREE.InstancedMesh,
  startPos: THREE.Vector3,
  endPos: THREE.Vector3,
  lateralAxis: THREE.Vector3,
  slot: number,
  parentWorldMat: THREE.Matrix4,
  girthScale?: number
): number;
export function orientLimbSegment(
  mesh: THREE.Object3D,
  startPos: THREE.Vector3,
  endPos: THREE.Vector3,
  lateralAxis: THREE.Vector3,
  girthScale?: number
): number;
export function orientLimbSegment(
  mesh: THREE.Object3D | THREE.InstancedMesh,
  startPos: THREE.Vector3,
  endPos: THREE.Vector3,
  lateralAxis: THREE.Vector3,
  slotOrGirthScale?: number,
  parentWorldMat?: THREE.Matrix4,
  girthScale: number = 1
): number {
  const len = computeLimbSegmentQuaternion(startPos, endPos, lateralAxis, _limbQuat);
  if (parentWorldMat !== undefined && slotOrGirthScale !== undefined) {
    _limbScale.set(girthScale, len, girthScale);
    _limbLocalMat.compose(startPos, _limbQuat, _limbScale);
    _limbWorldMat.multiplyMatrices(parentWorldMat, _limbLocalMat);
    (mesh as THREE.InstancedMesh).setMatrixAt(slotOrGirthScale, _limbWorldMat);
  } else {
    const scaleXZ = slotOrGirthScale ?? 1;
    mesh.position.copy(startPos);
    mesh.quaternion.copy(_limbQuat);
    mesh.scale.set(scaleXZ, len, scaleXZ);
  }
  return len;
}

/**
 * Backward-compatible alias delegating to `computeLimbSegmentQuaternion`.
 */
export function computeArmSegmentQuaternion(
  a: THREE.Vector3,
  b: THREE.Vector3,
  planeNormal: THREE.Vector3,
  outQuat: THREE.Quaternion
): number {
  return computeLimbSegmentQuaternion(a, b, planeNormal, outQuat);
}

/**
 * Composes a bike-local `forkSteerPivot` matrix at the front axle anchor `(0, hubY, frontHubZ)`,
 * rotating strictly around the local steering axis (`+Y`) by `-steerAngleRad` (positive steer = right turn)
 * with zero wheel-spin mixing. Allocation-free per frame.
 */
export function composeForkSteerPivotMatrix(
  hubY: number,
  frontHubZ: number,
  steerAngleRad: number,
  outMat: THREE.Matrix4
): THREE.Matrix4 {
  _forkPivotPos.set(0, hubY, frontHubZ);
  _forkPivotQuat.setFromAxisAngle(UP_Y, -steerAngleRad);
  return outMat.compose(_forkPivotPos, _forkPivotQuat, _wheelUnitScale);
}

/**
 * Composes the world matrix for the front wheel via strict parent-child decoupling:
 * `world = bikeRoot * forkSteerPivot(steerAngle around +Y) * frontWheel(spinAngle around local +X axle)`.
 * Guarantees zero off-axis rim wobble at any steer angle or spin phase. Allocation-free per frame.
 */
export function composeFrontWheelWorldMatrix(
  bikeRootMat: THREE.Matrix4,
  hubY: number,
  frontHubZ: number,
  steerAngleRad: number,
  spinAngleRad: number,
  outWorldMat: THREE.Matrix4
): THREE.Matrix4 {
  composeForkSteerPivotMatrix(hubY, frontHubZ, steerAngleRad, _forkPivotMat);
  _wheelSpinQuat.setFromAxisAngle(AXIS_X, spinAngleRad);
  _wheelSpinMat.compose(_wheelOrigin, _wheelSpinQuat, _wheelUnitScale);
  _wheelLocalMat.multiplyMatrices(_forkPivotMat, _wheelSpinMat);
  return outWorldMat.multiplyMatrices(bikeRootMat, _wheelLocalMat);
}

/**
 * Composes the world matrix for the rear wheel rotating strictly on its local `+X` axle with zero steer yaw.
 */
export function composeRearWheelWorldMatrix(
  bikeRootMat: THREE.Matrix4,
  hubY: number,
  rearHubZ: number,
  spinAngleRad: number,
  outWorldMat: THREE.Matrix4
): THREE.Matrix4 {
  _forkPivotPos.set(0, hubY, rearHubZ);
  _wheelSpinQuat.setFromAxisAngle(AXIS_X, spinAngleRad);
  _wheelLocalMat.compose(_forkPivotPos, _wheelSpinQuat, _wheelUnitScale);
  return outWorldMat.multiplyMatrices(bikeRootMat, _wheelLocalMat);
}

export type RiderPoseStateId =
  | 'sprint'
  | 'standingClimb'
  | 'superTuck'
  | 'hardPull'
  | 'drafting'
  | 'easy'
  | 'steady';

export interface RiderPoseDescriptor {
  pelvisOffsetY: number;
  pelvisOffsetZ: number;
  torsoPitchRad: number;
  headPitchOffsetRad: number;
  neckUpOffsetM: number;
  neckFwdOffsetM: number;
  handAnchorX: number;
  handAnchorY: number;
  handAnchorZ: number;
  elbowFlare: number;
  bikeRockAmpRad: number;
  torsoCounterRockRatio: number;
  verticalHeaveAmpM: number;
  shoulderPumpAmpM: number;
  torsoRollAmpRad: number;
  elbowFlexAmpM: number;
  blendSpeed: number;
}

const POSE_DESCRIPTORS: Record<RiderPoseStateId, Readonly<RiderPoseDescriptor>> = {
  // 1. All-Out Sprinting: hands locked in drops, hips forward, flat back (~11.5°), explosive ±7.5° bike throw
  sprint: {
    pelvisOffsetY: 0.052,
    pelvisOffsetZ: 0.170,
    torsoPitchRad: 11.5 * DEG_TO_RAD,
    headPitchOffsetRad: -0.18,
    neckUpOffsetM: 0.072,
    neckFwdOffsetM: 0.086,
    handAnchorX: 0.196,
    handAnchorY: 0.772,
    handAnchorZ: 0.508,
    elbowFlare: 0,
    bikeRockAmpRad: 7.5 * DEG_TO_RAD,
    torsoCounterRockRatio: 0.68,
    verticalHeaveAmpM: 0.035,
    shoulderPumpAmpM: 0.025,
    torsoRollAmpRad: 2.4 * DEG_TO_RAD,
    elbowFlexAmpM: 0.016,
    blendSpeed: 5.2,
  },
  // 2. Standing Climb: hands on hoods, hips lifted forward, athletic climb (~34°), rhythmic ±3.8° sway
  standingClimb: {
    pelvisOffsetY: 0.045,
    pelvisOffsetZ: 0.130,
    torsoPitchRad: 34.0 * DEG_TO_RAD,
    headPitchOffsetRad: -0.08,
    neckUpOffsetM: 0.100,
    neckFwdOffsetM: 0.066,
    handAnchorX: 0.184,
    handAnchorY: 0.920,
    handAnchorZ: 0.550,
    elbowFlare: 0,
    bikeRockAmpRad: 3.8 * DEG_TO_RAD,
    torsoCounterRockRatio: 0.60,
    verticalHeaveAmpM: 0.028,
    shoulderPumpAmpM: 0.016,
    torsoRollAmpRad: 1.8 * DEG_TO_RAD,
    elbowFlexAmpM: 0.012,
    blendSpeed: 2.4,
  },
  // 3. Super-Tuck: fast steep descent, level pedals (3 & 9 o'clock), tucked ~11.5° over top tube
  superTuck: {
    pelvisOffsetY: -0.095,
    pelvisOffsetZ: 0.070,
    torsoPitchRad: 11.5 * DEG_TO_RAD,
    headPitchOffsetRad: -0.19,
    neckUpOffsetM: 0.066,
    neckFwdOffsetM: 0.086,
    handAnchorX: 0.140,
    handAnchorY: 0.896,
    handAnchorZ: 0.495,
    elbowFlare: 0,
    bikeRockAmpRad: 0,
    torsoCounterRockRatio: 0,
    verticalHeaveAmpM: 0,
    shoulderPumpAmpM: 0,
    torsoRollAmpRad: 0,
    elbowFlexAmpM: 0,
    blendSpeed: 2.2,
  },
  // 4. Hard Pulling / Attacking / Threshold: athletic pro hoods (~22° back, bent elbows, clear gaze over bars)
  hardPull: {
    pelvisOffsetY: 0.0,
    pelvisOffsetZ: 0.015,
    torsoPitchRad: 22.0 * DEG_TO_RAD,
    headPitchOffsetRad: -0.11,
    neckUpOffsetM: 0.088,
    neckFwdOffsetM: 0.074,
    handAnchorX: 0.180,
    handAnchorY: 0.920,
    handAnchorZ: 0.542,
    elbowFlare: 0,
    bikeRockAmpRad: 1.0 * DEG_TO_RAD,
    torsoCounterRockRatio: 0.35,
    verticalHeaveAmpM: 0.008,
    shoulderPumpAmpM: 0.015,
    torsoRollAmpRad: 1.8 * DEG_TO_RAD,
    elbowFlexAmpM: 0.008,
    blendSpeed: 2.6,
  },
  // 5. Drafting / Sitting In: relaxed hoods (~27° torso, slightly straighter arms, calm cadence motion)
  drafting: {
    pelvisOffsetY: 0.0,
    pelvisOffsetZ: -0.008,
    torsoPitchRad: 27.0 * DEG_TO_RAD,
    headPitchOffsetRad: -0.10,
    neckUpOffsetM: 0.094,
    neckFwdOffsetM: 0.070,
    handAnchorX: 0.184,
    handAnchorY: 0.920,
    handAnchorZ: 0.548,
    elbowFlare: 0,
    bikeRockAmpRad: 0.2 * DEG_TO_RAD,
    torsoCounterRockRatio: 0.30,
    verticalHeaveAmpM: 0.003,
    shoulderPumpAmpM: 0.003,
    torsoRollAmpRad: 1.0 * DEG_TO_RAD,
    elbowFlexAmpM: 0.005,
    blendSpeed: 2.2,
  },
  // 6. Super Easy / Recovery / Neutralized: sitting up on tops (~38° torso), relaxed glances
  easy: {
    pelvisOffsetY: 0.0,
    pelvisOffsetZ: -0.010,
    torsoPitchRad: 38.0 * DEG_TO_RAD,
    headPitchOffsetRad: -0.03,
    neckUpOffsetM: 0.104,
    neckFwdOffsetM: 0.062,
    handAnchorX: 0.144,
    handAnchorY: 0.896,
    handAnchorZ: 0.484,
    elbowFlare: 0,
    bikeRockAmpRad: 0,
    torsoCounterRockRatio: 0,
    verticalHeaveAmpM: 0.002,
    shoulderPumpAmpM: 0,
    torsoRollAmpRad: 0.6 * DEG_TO_RAD,
    elbowFlexAmpM: 0.003,
    blendSpeed: 2.0,
  },
  // 7. Steady Cruising (Default): WorldTour aero hoods (~20.5° torso, ~95° elbows, horizontal forearms)
  steady: {
    pelvisOffsetY: 0.0,
    pelvisOffsetZ: 0.0,
    torsoPitchRad: 20.5 * DEG_TO_RAD,
    headPitchOffsetRad: -0.14,
    neckUpOffsetM: 0.084,
    neckFwdOffsetM: 0.078,
    handAnchorX: 0.182,
    handAnchorY: 0.922,
    handAnchorZ: 0.554,
    elbowFlare: 0,
    bikeRockAmpRad: 0.35 * DEG_TO_RAD,
    torsoCounterRockRatio: 0.30,
    verticalHeaveAmpM: 0.003,
    shoulderPumpAmpM: 0.006,
    torsoRollAmpRad: 1.5 * DEG_TO_RAD,
    elbowFlexAmpM: 0.008,
    blendSpeed: 2.3,
  },
};

function copyPoseDescriptorInPlace(
  dst: RiderPoseDescriptor,
  src: Readonly<RiderPoseDescriptor>
): void {
  dst.pelvisOffsetY = src.pelvisOffsetY;
  dst.pelvisOffsetZ = src.pelvisOffsetZ;
  dst.torsoPitchRad = src.torsoPitchRad;
  dst.headPitchOffsetRad = src.headPitchOffsetRad;
  dst.neckUpOffsetM = src.neckUpOffsetM;
  dst.neckFwdOffsetM = src.neckFwdOffsetM;
  dst.handAnchorX = src.handAnchorX;
  dst.handAnchorY = src.handAnchorY;
  dst.handAnchorZ = src.handAnchorZ;
  dst.elbowFlare = src.elbowFlare;
  dst.bikeRockAmpRad = src.bikeRockAmpRad;
  dst.torsoCounterRockRatio = src.torsoCounterRockRatio;
  dst.verticalHeaveAmpM = src.verticalHeaveAmpM;
  dst.shoulderPumpAmpM = src.shoulderPumpAmpM;
  dst.torsoRollAmpRad = src.torsoRollAmpRad;
  dst.elbowFlexAmpM = src.elbowFlexAmpM;
  dst.blendSpeed = src.blendSpeed;
}

function createPoseDescriptorCopy(src: Readonly<RiderPoseDescriptor>): RiderPoseDescriptor {
  return {
    pelvisOffsetY: src.pelvisOffsetY,
    pelvisOffsetZ: src.pelvisOffsetZ,
    torsoPitchRad: src.torsoPitchRad,
    headPitchOffsetRad: src.headPitchOffsetRad,
    neckUpOffsetM: src.neckUpOffsetM,
    neckFwdOffsetM: src.neckFwdOffsetM,
    handAnchorX: src.handAnchorX,
    handAnchorY: src.handAnchorY,
    handAnchorZ: src.handAnchorZ,
    elbowFlare: src.elbowFlare,
    bikeRockAmpRad: src.bikeRockAmpRad,
    torsoCounterRockRatio: src.torsoCounterRockRatio,
    verticalHeaveAmpM: src.verticalHeaveAmpM,
    shoulderPumpAmpM: src.shoulderPumpAmpM,
    torsoRollAmpRad: src.torsoRollAmpRad,
    elbowFlexAmpM: src.elbowFlexAmpM,
    blendSpeed: src.blendSpeed,
  };
}

function dampPoseInPlace(
  cur: RiderPoseDescriptor,
  target: Readonly<RiderPoseDescriptor>,
  dt: number
): void {
  const alpha = 1 - Math.exp(-target.blendSpeed * dt);
  cur.pelvisOffsetY += (target.pelvisOffsetY - cur.pelvisOffsetY) * alpha;
  cur.pelvisOffsetZ += (target.pelvisOffsetZ - cur.pelvisOffsetZ) * alpha;
  cur.torsoPitchRad += (target.torsoPitchRad - cur.torsoPitchRad) * alpha;
  cur.headPitchOffsetRad += (target.headPitchOffsetRad - cur.headPitchOffsetRad) * alpha;
  cur.neckUpOffsetM += (target.neckUpOffsetM - cur.neckUpOffsetM) * alpha;
  cur.neckFwdOffsetM += (target.neckFwdOffsetM - cur.neckFwdOffsetM) * alpha;
  cur.handAnchorX += (target.handAnchorX - cur.handAnchorX) * alpha;
  cur.handAnchorY += (target.handAnchorY - cur.handAnchorY) * alpha;
  cur.handAnchorZ += (target.handAnchorZ - cur.handAnchorZ) * alpha;
  cur.elbowFlare += (target.elbowFlare - cur.elbowFlare) * alpha;
  cur.bikeRockAmpRad += (target.bikeRockAmpRad - cur.bikeRockAmpRad) * alpha;
  cur.torsoCounterRockRatio += (target.torsoCounterRockRatio - cur.torsoCounterRockRatio) * alpha;
  cur.verticalHeaveAmpM += (target.verticalHeaveAmpM - cur.verticalHeaveAmpM) * alpha;
  cur.shoulderPumpAmpM += (target.shoulderPumpAmpM - cur.shoulderPumpAmpM) * alpha;
  cur.torsoRollAmpRad += (target.torsoRollAmpRad - cur.torsoRollAmpRad) * alpha;
  cur.elbowFlexAmpM += (target.elbowFlexAmpM - cur.elbowFlexAmpM) * alpha;
  cur.blendSpeed = target.blendSpeed;
}

export interface RiderVisualState {
  riderSeed: number;
  buildScale: number;
  physique: RiderPhysiqueScales;
  cachedRawHeightCm: number;
  cachedRawWeightKg: number;
  smoothDistM: number;
  smoothLaneM: number;
  smoothRibbonU: number;
  ribbonUVelMps: number;
  laneVelMps: number;
  currentLean: number;
  leanVelRadPerSec: number;
  visualYawRad: number;
  smoothLatAccelRollRad: number;
  coastEnterLeanRad: number;
  coastExitLeanRad: number;
  coastCrankTauSec: number;
  cornerTuckActive: boolean;
  pedalStrikeCoastActive: boolean;
  cornerTuckWeight: number;
  cornerTurnDir: number;
  cornerCoastActive: boolean;
  cornerCoastWeight: number;
  cornerCoastDir: number;
  smoothBrakeIntensity: number;
  pathCurvInit: boolean;
  prevPathDistM: number;
  prevPathLaneM: number;
  prevPathSlopeDyDs: number;
  hasPrevPathSlope: boolean;
  smoothPathCurvRadPerM: number;
  packCoastEntrySec: number;
  packCoastHoldSec: number;
  packCoastActive: boolean;
  packCoastBlend: number;
  visualCrankAngle: number;
  prevSimPedalAngle: number;
  crankAngleInit: boolean;
  crankCapture: CrankCaptureState;
  smoothBaseQuat: THREE.Quaternion;
  headingInit: boolean;
  hasWorldPos: boolean;
  prevWorldX: number;
  prevWorldZ: number;
  hasTravelDir: boolean;
  smoothTravelDirX: number;
  smoothTravelDirZ: number;
  smoothRealizedCurvature: number;
  steerInit: boolean;
  smoothSteerAngleRad: number;
  smoothSpeedMps: number;
  wheelSpinAngle: number;
  prevTargetLaneM: number;
  activePoseState: RiderPoseStateId;
  poseHoldTimerS: number;
  superTuckCandidateTimerS: number;
  telemetryInit: boolean;
  smoothPowerW: number;
  smoothGradePct: number;
  smoothCadenceRpm: number;
  standingClimbActive: boolean;
  aiStandTimerSec: number;
  easyDurationSec: number;
  casualSitUpTimerSec: number;
  casualSitUpCooldownSec: number;
  casualSitUpBlend: number;
  headGlancePhase: number;
  headDipPhase: number;
  smoothHeadYawRad: number;
  smoothHeadDipRad: number;
  currentPose: RiderPoseDescriptor;
  /** Pre-allocated cached rider-local IK joints for mid-distance LOD throttling (2 sides x 19 floats). */
  ikCache: Float32Array;
  ikCacheValid: boolean;
}

export interface RiderHeadAnchor3D {
  rider: RiderState | null;
  x: number;
  y: number;
  z: number;
}

export interface CameraRiderTelemetry3D {
  eyeHeightM: number;
  leanRad: number;
  found: boolean;
}

function hashStringFNV1a(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function hashKitColors(c: RiderKitColors): number {
  let h = 0x811c9dc5;
  const mix = (col: THREE.Color): void => {
    const r = (col.r * 255) | 0;
    const g = (col.g * 255) | 0;
    const b = (col.b * 255) | 0;
    h ^= (r << 16) | (g << 8) | b;
    h = Math.imul(h, 0x01000193);
  };
  mix(c.jersey);
  mix(c.accent);
  mix(c.sleeve);
  mix(c.bib);
  mix(c.helmet);
  mix(c.skin);
  mix(c.sock);
  const res = h >>> 0;
  return res === 0xffffffff ? 0xfffffffe : res;
}

/**
 * Patches a flat-shaded vertex-colored MeshLambertMaterial so consolidated multi-part geometries
 * carrying `aPartMask` (0/1/2) and an instanced `aAltColor` attribute render multiple independently
 * tinted sub-parts in a single InstancedMesh draw call.
 */
function attachPartMaskColorShader(
  mat: THREE.MeshLambertMaterial,
  mode: 'bike' | 'dual' | 'head'
): void {
  mat.customProgramCacheKey = () => `peloton-partmask-${mode}-v2`;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      `#include <common>
      attribute float aPartMask;
      attribute vec3 aAltColor;`
    );

    let colorChunk = '';
    if (mode === 'bike') {
      colorChunk = `
      #if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA ) || defined( USE_INSTANCING_COLOR ) || defined( USE_BATCHING_COLOR )
        vColor = vec4( 1.0 );
      #endif
      #if defined( USE_COLOR_ALPHA )
        vColor *= color;
        vColor.rgb *= mix( vec3( 1.0 ), aAltColor, step( 0.5, aPartMask ) );
      #elif defined( USE_COLOR )
        vColor.rgb = color.rgb * mix( vec3( 1.0 ), aAltColor, step( 0.5, aPartMask ) );
      #endif`;
    } else if (mode === 'dual') {
      colorChunk = `
      #if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA ) || defined( USE_INSTANCING_COLOR ) || defined( USE_BATCHING_COLOR )
        vColor = vec4( 1.0 );
      #endif
      #if defined( USE_COLOR_ALPHA ) || defined( USE_COLOR )
        vec3 partTint = vec3( 1.0 );
        #ifdef USE_INSTANCING_COLOR
          partTint = instanceColor.rgb;
        #endif
        partTint = mix( partTint, aAltColor, step( 0.5, aPartMask ) );
        #ifdef USE_COLOR_ALPHA
          vColor = vec4( color.rgb * partTint, color.a );
        #else
          vColor.rgb = color.rgb * partTint;
        #endif
      #endif`;
    } else {
      colorChunk = `
      #if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA ) || defined( USE_INSTANCING_COLOR ) || defined( USE_BATCHING_COLOR )
        vColor = vec4( 1.0 );
      #endif
      #if defined( USE_COLOR_ALPHA ) || defined( USE_COLOR )
        vec3 partTint = vec3( 1.0 );
        #ifdef USE_INSTANCING_COLOR
          partTint = instanceColor.rgb;
        #endif
        partTint = mix( partTint, aAltColor, step( 0.5, aPartMask ) );
        partTint = mix( partTint, vec3( 1.0 ), step( 1.5, aPartMask ) );
        #ifdef USE_COLOR_ALPHA
          vColor = vec4( color.rgb * partTint, color.a );
        #else
          vColor.rgb = color.rgb * partTint;
        #endif
      #endif`;
    }

    shader.vertexShader = shader.vertexShader.replace('#include <color_vertex>', colorChunk);
  };
}

/**
 * Patches a transparent MeshBasicMaterial for the 2x-per-rider wheel spoke disc so discrete
 * spokes smoothly crossfade into a low-opacity radial blur disc above ~25 km/h while preserving fog.
 */
function attachWheelSpokeBlurShader(mat: THREE.MeshBasicMaterial): void {
  mat.customProgramCacheKey = () => 'peloton-wheel-spoke-blur-v2';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aSpokeBlur;
        varying vec2 vWheelLocalYZ;
        varying float vSpokeBlur;
        varying vec3 vWheelNormalView;
        varying vec3 vWheelViewDir;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vWheelLocalYZ = position.yz;
        vSpokeBlur = aSpokeBlur;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec3 wheelAxleDir = vec3( 1.0, 0.0, 0.0 );
        #ifdef USE_INSTANCING
          wheelAxleDir = mat3( instanceMatrix ) * wheelAxleDir;
        #endif
        vWheelNormalView = normalize( ( modelViewMatrix * vec4( wheelAxleDir, 0.0 ) ).xyz );
        vWheelViewDir = normalize( -mvPosition.xyz );`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec2 vWheelLocalYZ;
        varying float vSpokeBlur;
        varying vec3 vWheelNormalView;
        varying vec3 vWheelViewDir;`
      )
      .replace(
        '#include <alphamap_fragment>',
        `#include <alphamap_fragment>
        float wheelR = length( vWheelLocalYZ );
        float spokeAngle = atan( vWheelLocalYZ.y, vWheelLocalYZ.x );
        float spokePeriod = 6.28318530718 / 10.0;
        float sectorPhase = mod( spokeAngle + 3.14159265359, spokePeriod ) - 0.5 * spokePeriod;
        float arcDist = abs( sectorPhase ) * max( 0.030, wheelR );
        float aaWidth = max( 0.0014, fwidth( arcDist ) * 1.15 );
        float energyPreserve = clamp( 0.0022 / aaWidth, 0.28, 1.0 );
        float spokeLine = ( 1.0 - smoothstep( 0.0012, 0.0012 + aaWidth * 1.6, arcDist ) ) * energyPreserve;
        float spokeMask = spokeLine * smoothstep( 0.030, 0.040, wheelR ) * ( 1.0 - smoothstep( 0.258, 0.268, wheelR ) );
        float ndotv = abs( dot( normalize( vWheelNormalView ), normalize( vWheelViewDir ) ) );
        float obliqueSpokeAtten = smoothstep( 0.14, 0.62, ndotv );
        float radialT = clamp( ( wheelR - 0.030 ) / ( 0.268 - 0.030 ), 0.0, 1.0 );
        float innerRimSheen = 0.05 * smoothstep( 0.215, 0.260, wheelR ) * ( 1.0 - smoothstep( 0.262, 0.268, wheelR ) );
        float blurDiscAlpha = ( ( 0.16 - 0.06 * radialT ) * smoothstep( 0.030, 0.055, wheelR ) * ( 1.0 - smoothstep( 0.240, 0.268, wheelR ) ) + innerRimSheen );
        float blurBlend = clamp( vSpokeBlur, 0.0, 1.0 );
        float spokeFade = pow( 1.0 - blurBlend, 1.75 ) * mix( 0.22, 1.0, obliqueSpokeAtten );
        float combinedAlpha = clamp( spokeMask * 0.88 * spokeFade + blurDiscAlpha * smoothstep( 0.08, 0.85, blurBlend ), 0.0, 1.0 );
        if ( combinedAlpha < 0.01 ) discard;
        diffuseColor.rgb = mix( vec3( 0.64, 0.69, 0.76 ), vec3( 0.52, 0.58, 0.67 ), blurBlend );
        diffuseColor.a *= combinedAlpha;`
      );
  };
}

function createBlobShadowTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2 - 2);
  grad.addColorStop(0.0, 'rgba(8, 12, 20, 0.72)');
  grad.addColorStop(0.55, 'rgba(8, 12, 20, 0.40)');
  grad.addColorStop(1.0, 'rgba(8, 12, 20, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural soft radial-elliptical dark tire contact shadow texture created once at renderer init.
 * Anchors front/rear tire patches and bottom-bracket undercarriage to the asphalt with clean zero-alpha edges.
 */
function createTireContactShadowTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = size * 0.5;
  const cy = size * 0.5;
  ctx.clearRect(0, 0, size, size);

  // Primary soft elliptical undercarriage shadow fading strictly to alpha 0 before quad edges
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(0.88, 0.94);
  const outer = ctx.createRadialGradient(0, 0, size * 0.04, 0, 0, size * 0.48);
  outer.addColorStop(0.0, 'rgba(4, 7, 13, 0.68)');
  outer.addColorStop(0.38, 'rgba(4, 7, 13, 0.44)');
  outer.addColorStop(0.72, 'rgba(4, 7, 13, 0.14)');
  outer.addColorStop(1.0, 'rgba(4, 7, 13, 0.0)');
  ctx.fillStyle = outer;
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.48, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Tight dark spine directly under narrow 700c wheel track + front/rear tire contact cores
  const paintTireCore = (normY: number, rx: number, ry: number, peakAlpha: number): void => {
    ctx.save();
    ctx.translate(cx, size * normY);
    ctx.scale(rx, ry);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0.0, `rgba(2, 4, 9, ${peakAlpha})`);
    g.addColorStop(0.55, `rgba(2, 4, 9, ${(peakAlpha * 0.48).toFixed(3)})`);
    g.addColorStop(1.0, 'rgba(2, 4, 9, 0.0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  paintTireCore(0.50, size * 0.16, size * 0.36, 0.52); // central wheel-track spine
  paintTireCore(0.24, size * 0.14, size * 0.14, 0.46); // front tire contact patch
  paintTireCore(0.76, size * 0.14, size * 0.14, 0.46); // rear tire contact patch

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * High-performance consolidated InstancedMesh 3D peloton renderer (15 InstancedMesh draw calls for up to 256 riders,
 * including the road-projected tire contact shadow instancer).
 * Strictly zero per-frame heap allocations inside `update()`, with static color buffer dirty-tracking and distance LOD.
 */
export class PelotonRenderer3D {
  public readonly root: THREE.Group;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly lambertMaterials: THREE.MeshLambertMaterial[] = [];
  private readonly textures: THREE.Texture[] = [];

  // Consolidated InstancedMeshes (15 total InstancedMeshes)
  private readonly shadowMesh: THREE.InstancedMesh;
  private readonly shadowMat: THREE.MeshBasicMaterial;
  private readonly tireContactShadowMesh: THREE.InstancedMesh;
  private prevTireShadowCount = 0;
  private readonly bikeFrameMesh: THREE.InstancedMesh;
  private readonly bikeAccentColors: Float32Array;
  private readonly bikeAccentAttr: THREE.InstancedBufferAttribute;
  private readonly cranksetMesh: THREE.InstancedMesh;
  private readonly wheelRimMesh: THREE.InstancedMesh;
  private readonly wheelSpokeBlurMesh: THREE.InstancedMesh;
  private readonly wheelBlurValues: Float32Array;
  private readonly wheelBlurAttr: THREE.InstancedBufferAttribute;

  private readonly pelvisMesh: THREE.InstancedMesh;
  private readonly torsoMesh: THREE.InstancedMesh;
  private readonly torsoAccentColors: Float32Array;
  private readonly torsoAccentAttr: THREE.InstancedBufferAttribute;
  private readonly jerseyBackMesh: THREE.InstancedMesh;
  private readonly jerseyBackAtlas: JerseyBackAtlas3D;
  private readonly jerseyAtlasOffsets: Float32Array;
  private readonly jerseyAtlasOffsetAttr: THREE.InstancedBufferAttribute;
  private readonly headMesh: THREE.InstancedMesh;
  private readonly headHelmetColors: Float32Array;
  private readonly headHelmetAttr: THREE.InstancedBufferAttribute;
  private readonly upperArmMesh: THREE.InstancedMesh;
  private readonly forearmMesh: THREE.InstancedMesh;
  private readonly thighMesh: THREE.InstancedMesh;
  private readonly calfMesh: THREE.InstancedMesh;
  private readonly calfSockColors: Float32Array;
  private readonly calfSockAttr: THREE.InstancedBufferAttribute;
  private readonly sockShoeMesh: THREE.InstancedMesh;

  // Dense per-group slot color & atlas dirty tracking (keeps compacted slots aligned with zero steady-state uploads)
  private readonly bikeSlotHashes: Uint32Array;
  private readonly upperSlotHashes: Uint32Array;
  private readonly detailSlotHashes: Uint32Array;
  private readonly lastJerseyAtlasOffsets: Float32Array;
  private frameCounter = 0;
  private graphicsPreset: GraphicsPresetTier = 'high';
  private firstPersonHideMode: FirstPersonHideMode3D = 'full';

  // Per-rider smoothed visual kinematics & spatial positioning solver (zero per-frame allocations)
  private readonly riderStateMap = new Map<string, RiderVisualState>();
  private packSolverVersion: PackSolverVersion = 'v2';
  private packPositioning: IPackPositioning = createPackPositioning('v2');
  private externalPackPositioningRef: IPackPositioning | null = null;
  private readonly tmpCullSphere = new THREE.Sphere();
  private readonly tmpCrankInput: CrankCaptureInput = {
    dtSec: 0,
    simPedalAngleRad: 0,
    cadenceRpm: null,
    isCornerCrankParked: false,
    cornerTurnDir: 0,
    isSuperTuck: false,
    isStraightBraking: false,
    isZeroCadenceCoast: false,
  };

  // Pre-allocated zero-GC scratch objects
  private readonly tmpFrame: RoadFrame3D = createRoadFrame3D();
  private readonly tmpFrontFrame: RoadFrame3D = createRoadFrame3D();
  private readonly tmpRearFrame: RoadFrame3D = createRoadFrame3D();
  private readonly tmpHeadingFrontFrame: RoadFrame3D = createRoadFrame3D();
  private readonly tmpHeadingRearFrame: RoadFrame3D = createRoadFrame3D();
  private readonly tmpTurnCurv: TurnCurvatureSample3D = createTurnCurvatureSample3D();
  private readonly tmpRacingGuidance: RacingLineGuidance = createGuidanceScratch();
  private readonly tmpLeftAxis = new THREE.Vector3();
  private readonly tmpUpAxis = new THREE.Vector3();
  private readonly tmpFwdAxis = new THREE.Vector3();
  private readonly tmpRootPos = new THREE.Vector3();
  private readonly tmpRootQuat = new THREE.Quaternion();
  private readonly tmpTargetRootQuat = new THREE.Quaternion();
  private readonly tmpShadowQuat = new THREE.Quaternion();
  private readonly tmpYawQuat = new THREE.Quaternion();
  private readonly tmpLeanQuat = new THREE.Quaternion();
  private readonly tmpRockQuat = new THREE.Quaternion();
  private readonly tmpPitchQuat = new THREE.Quaternion();
  private readonly tmpTorsoRollQuat = new THREE.Quaternion();
  private readonly tmpBaseTorsoQuat = new THREE.Quaternion();
  private readonly tmpPelvisRollQuat = new THREE.Quaternion();
  private readonly tmpHeadRollQuat = new THREE.Quaternion();
  private readonly tmpHeadYawQuat = new THREE.Quaternion();
  private readonly tmpRootScale = new THREE.Vector3();
  private readonly tmpBasisMat = new THREE.Matrix4();
  private readonly tmpRiderRootMat = new THREE.Matrix4();
  private readonly tmpBikeRootMat = new THREE.Matrix4();
  private readonly tmpLocalMat = new THREE.Matrix4();
  private readonly tmpWorldMat = new THREE.Matrix4();
  private readonly zeroScaleMat = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly tmpPosA = new THREE.Vector3();
  private readonly tmpPosB = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpTorsoDir = new THREE.Vector3();
  private readonly tmpTorsoRight = new THREE.Vector3();
  private readonly tmpTorsoAnt = new THREE.Vector3();
  private readonly tmpCollarSocket = new THREE.Vector3();
  private readonly tmpHeadOffset = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpQuatB = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpLayFlat = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
  private readonly tmpTargetPose: RiderPoseDescriptor = createPoseDescriptorCopy(
    POSE_DESCRIPTORS.steady
  );

  // Configurable rider lean lookahead & asymmetric damping tuning
  private readonly leanTuning: RiderLeanTuning = {
    leanLookaheadSec: DEFAULT_RIDER_LEAN_TUNING.leanLookaheadSec,
    leanTauIn: DEFAULT_RIDER_LEAN_TUNING.leanTauIn,
    leanTauOut: DEFAULT_RIDER_LEAN_TUNING.leanTauOut,
  };

  // Zero-GC surface profile & rattle scratch state
  private activeCourse: CourseRoute | null = null;
  private readonly tmpPackProfile: RoadProfileSample3D = createRoadProfileSample3D();
  private readonly tmpRoadProfile: RoadProfileSample3D = createRoadProfileSample3D();
  private readonly tmpRattle: RiderSurfaceRattle3D = {
    bikeLiftM: 0,
    riderLiftM: 0,
    bikePitchRad: 0,
    bikeRollRad: 0,
  };
  private readonly boundUsableHalfWidthSampler: (distM: number) => number;

  // Reusable anatomical joint scratch vectors in rider-local space
  private readonly vHipCenter = new THREE.Vector3();
  private readonly vShoulderCenter = new THREE.Vector3();
  private readonly vHeadCenter = new THREE.Vector3();
  private readonly vHip = new THREE.Vector3();
  private readonly vKnee = new THREE.Vector3();
  private readonly vAnkle = new THREE.Vector3();
  private readonly vShoulder = new THREE.Vector3();
  private readonly vElbow = new THREE.Vector3();
  private readonly vHand = new THREE.Vector3();
  private readonly vArmPole = new THREE.Vector3();
  private readonly vArmPlaneNormal = new THREE.Vector3();
  private readonly vLegLateralAxis = new THREE.Vector3();
  private readonly vCalfMid = new THREE.Vector3();

  private readonly kitColors: RiderKitColors = {
    jersey: new THREE.Color(),
    accent: new THREE.Color(),
    sleeve: new THREE.Color(),
    bib: new THREE.Color(),
    helmet: new THREE.Color(),
    skin: new THREE.Color(),
    sock: new THREE.Color(),
  };

  private readonly tmpHeadAnchor = new THREE.Vector3();
  private readonly headAnchors: RiderHeadAnchor3D[] = [];
  private readonly headAnchorsView: { anchors: readonly RiderHeadAnchor3D[]; count: number };
  private readonly dustEmitters: DustEmitterSample3D[] = [];
  private readonly dustEmittersView: { emitters: readonly DustEmitterSample3D[]; count: number };
  private readonly cameraRiderTelemetry: CameraRiderTelemetry3D = {
    eyeHeightM: 1.38,
    leanRad: 0,
    found: false,
  };
  private pulseClockSec = 0;

  constructor(maxRiders = MAX_PELOTON_INSTANCES) {
    this.root = new THREE.Group();
    this.root.name = 'peloton-3d-root';

    this.bikeSlotHashes = new Uint32Array(maxRiders);
    this.bikeSlotHashes.fill(0xffffffff);
    this.upperSlotHashes = new Uint32Array(maxRiders);
    this.upperSlotHashes.fill(0xffffffff);
    this.detailSlotHashes = new Uint32Array(maxRiders);
    this.detailSlotHashes.fill(0xffffffff);
    this.lastJerseyAtlasOffsets = new Float32Array(maxRiders * 2);
    this.lastJerseyAtlasOffsets.fill(-1);

    this.boundUsableHalfWidthSampler = (distM: number) =>
      sampleRoadProfileAtDistance(distM, this.activeCourse, this.tmpPackProfile).usableHalfWidthM;

    for (let i = 0; i < maxRiders; i++) {
      this.headAnchors.push({ rider: null, x: 0, y: 0, z: 0 });
      this.dustEmitters.push({
        x: 0,
        y: 0,
        z: 0,
        fwdX: 0,
        fwdY: 0,
        fwdZ: 1,
        speedMps: 0,
        dirtWeight: 0,
        riderSeed: 0,
      });
    }
    this.headAnchorsView = { anchors: this.headAnchors, count: 0 };
    this.dustEmittersView = { emitters: this.dustEmitters, count: 0 };

    const makeLambert = (params: THREE.MeshLambertMaterialParameters): THREE.MeshLambertMaterial => {
      const mat = new THREE.MeshLambertMaterial({ ...params, fog: true });
      this.materials.push(mat);
      this.lambertMaterials.push(mat);
      return mat;
    };

    const makeInstanced = (
      geom: THREE.BufferGeometry,
      mat: THREE.Material,
      capacity: number,
      name: string
    ): THREE.InstancedMesh => {
      this.geometries.push(geom);
      const mesh = new THREE.InstancedMesh(geom, mat, capacity);
      mesh.name = name;
      mesh.count = 0;
      mesh.frustumCulled = false;
      // Riders & bikes use lightweight instanced ground blob shadows instead of 11 shadow-map passes
      mesh.castShadow = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.root.add(mesh);
      return mesh;
    };

    // 1. Contact Blob Shadow (1x per rider)
    const shadowTex = createBlobShadowTexture();
    if (shadowTex) this.textures.push(shadowTex);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      fog: true,
    });
    this.shadowMat = shadowMat;
    this.materials.push(shadowMat);
    this.shadowMesh = makeInstanced(
      new THREE.PlaneGeometry(0.95, 1.85),
      shadowMat,
      maxRiders,
      'peloton-shadows'
    );
    this.shadowMesh.receiveShadow = false;
    this.shadowMesh.renderOrder = 1;

    // 1b. Road-Projected Tire Contact Shadow (1x per rider, +1 draw call, strictly road-normal aligned)
    const tireShadowTex = createTireContactShadowTexture();
    if (tireShadowTex) this.textures.push(tireShadowTex);
    const tireShadowMat = new THREE.MeshBasicMaterial({
      map: tireShadowTex,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      fog: true,
    });
    this.materials.push(tireShadowMat);
    this.tireContactShadowMesh = makeInstanced(
      new THREE.PlaneGeometry(TIRE_CONTACT_SHADOW_WIDTH_M, TIRE_CONTACT_SHADOW_LENGTH_M),
      tireShadowMat,
      maxRiders,
      'peloton-tire-contact-shadows'
    );
    this.tireContactShadowMesh.castShadow = false;
    this.tireContactShadowMesh.receiveShadow = false;
    this.tireContactShadowMesh.renderOrder = 2;

    // 2. Consolidated Aero Road Bike (Carbon Frame + Team Paint Accents + Bidon, 1x per rider)
    this.bikeAccentColors = new Float32Array(maxRiders * 3);
    this.bikeAccentAttr = new THREE.InstancedBufferAttribute(this.bikeAccentColors, 3);
    this.bikeAccentAttr.setUsage(THREE.StaticDrawUsage);
    const bikeGeom = createConsolidatedBikeGeometry();
    bikeGeom.setAttribute('aAltColor', this.bikeAccentAttr);
    const bikeMat = makeLambert({ color: 0xffffff, vertexColors: true, flatShading: true });
    attachPartMaskColorShader(bikeMat, 'bike');
    this.bikeFrameMesh = makeInstanced(bikeGeom, bikeMat, maxRiders, 'peloton-bike-frames');

    // 3b. Synchronized 180°-Opposed Spinning Crankset (1x per rider)
    const crankMat = makeLambert({ color: 0xffffff, vertexColors: true, flatShading: true });
    this.cranksetMesh = makeInstanced(
      createAeroCranksetGeometry(CRANK_LEN_M),
      crankMat,
      maxRiders,
      'peloton-cranksets'
    );

    // 4. Consolidated Spinning 700c Deep-Section Carbon Wheels + Tires + Hubs + Disc Rotors (2x per rider)
    const wheelRimMat = makeLambert({ color: 0xffffff, vertexColors: true, flatShading: true });
    this.wheelRimMesh = makeInstanced(
      createDeepSectionWheelGeometry({ includeSpokes: false }),
      wheelRimMat,
      maxRiders * 2,
      'peloton-wheel-rims'
    );

    // 4b. High-Speed Spoke & Radial Motion-Blur Disc (2x per rider, crossfades > ~25 km/h)
    this.wheelBlurValues = new Float32Array(maxRiders * 2);
    this.wheelBlurAttr = new THREE.InstancedBufferAttribute(this.wheelBlurValues, 1);
    this.wheelBlurAttr.setUsage(THREE.DynamicDrawUsage);
    const wheelSpokeGeom = createWheelSpokeBlurDiscGeometry();
    wheelSpokeGeom.setAttribute('aSpokeBlur', this.wheelBlurAttr);
    const wheelSpokeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: true,
    });
    attachWheelSpokeBlurShader(wheelSpokeMat);
    this.materials.push(wheelSpokeMat);
    this.wheelSpokeBlurMesh = makeInstanced(
      wheelSpokeGeom,
      wheelSpokeMat,
      maxRiders * 2,
      'peloton-wheel-spokes'
    );
    this.wheelSpokeBlurMesh.renderOrder = 3;

    // 5. Sculpted Pelvis / Glutes in Bib Shorts (1x per rider)
    this.pelvisMesh = makeInstanced(
      createSculptedPelvisGeometry(),
      makeLambert({ color: 0xffffff, vertexColors: true, flatShading: true }),
      maxRiders,
      'peloton-pelvis'
    );

    // 6. Consolidated Athletic Torso / Jersey + Chest/Back Accent Band (1x per rider)
    this.torsoAccentColors = new Float32Array(maxRiders * 3);
    this.torsoAccentAttr = new THREE.InstancedBufferAttribute(this.torsoAccentColors, 3);
    this.torsoAccentAttr.setUsage(THREE.StaticDrawUsage);
    const torsoGeom = createConsolidatedTorsoGeometry();
    torsoGeom.setAttribute('aAltColor', this.torsoAccentAttr);
    const torsoMat = makeLambert({ color: 0xffffff, vertexColors: true, flatShading: true });
    attachPartMaskColorShader(torsoMat, 'dual');
    this.torsoMesh = makeInstanced(torsoGeom, torsoMat, maxRiders, 'peloton-torso');

    // 7. Instanced Jersey-Back Team Name, Rider Surname & Twin UCI Pocket Bibs (1x per rider)
    this.jerseyBackAtlas = new JerseyBackAtlas3D();
    this.jerseyAtlasOffsets = new Float32Array(maxRiders * 2);
    this.jerseyAtlasOffsetAttr = new THREE.InstancedBufferAttribute(this.jerseyAtlasOffsets, 2);
    this.jerseyAtlasOffsetAttr.setUsage(THREE.StaticDrawUsage);
    const jerseyBackGeom = createSculptedJerseyBackPatchGeometry();
    jerseyBackGeom.setAttribute('aAtlasOffset', this.jerseyAtlasOffsetAttr);
    const jerseyBackMat = createInstancedJerseyBackMaterial(this.jerseyBackAtlas.texture);
    this.materials.push(jerseyBackMat);
    this.lambertMaterials.push(jerseyBackMat);
    this.jerseyBackMesh = makeInstanced(
      jerseyBackGeom,
      jerseyBackMat,
      maxRiders,
      'peloton-jersey-backs'
    );

    // 8. Consolidated Head + Neck + Vented Aero Helmet + Wrap-Around Sunglasses & Chin Strap (1x per rider)
    this.headHelmetColors = new Float32Array(maxRiders * 3);
    this.headHelmetAttr = new THREE.InstancedBufferAttribute(this.headHelmetColors, 3);
    this.headHelmetAttr.setUsage(THREE.StaticDrawUsage);
    const headGeom = createConsolidatedHeadHelmetGeometry();
    headGeom.setAttribute('aAltColor', this.headHelmetAttr);
    const headMat = makeLambert({ color: 0xffffff, vertexColors: true, flatShading: true });
    attachPartMaskColorShader(headMat, 'head');
    this.headMesh = makeInstanced(headGeom, headMat, maxRiders, 'peloton-head');

    // 9. Sculpted Upper Arms + Aero Jersey Sleeves (2x per rider)
    this.upperArmMesh = makeInstanced(
      createSculptedUpperArmGeometry(),
      makeLambert({ color: 0xffffff, vertexColors: true, flatShading: true }),
      maxRiders * 2,
      'peloton-upper-arms'
    );

    // 10. Sculpted Forearms + Elbow Caps + Fingerless Cycling Gloves (2x per rider)
    this.forearmMesh = makeInstanced(
      createSculptedForearmGeometry(),
      makeLambert({ color: 0xffffff, vertexColors: true, flatShading: true }),
      maxRiders * 2,
      'peloton-forearms'
    );

    // 11. Sculpted Muscular Thighs + Bib Leg-Grippers (2x per rider)
    this.thighMesh = makeInstanced(
      createSculptedThighGeometry(),
      makeLambert({ color: 0xffffff, vertexColors: true, flatShading: true }),
      maxRiders * 2,
      'peloton-thighs'
    );

    // 12. Consolidated Lower Legs (Knee Cap + Calf) + Shin-Aligned Pro Cycling Socks (2x per rider)
    this.calfSockColors = new Float32Array(maxRiders * 2 * 3);
    this.calfSockAttr = new THREE.InstancedBufferAttribute(this.calfSockColors, 3);
    this.calfSockAttr.setUsage(THREE.StaticDrawUsage);
    const calfGeom = createConsolidatedLowerLegAndSockGeometry();
    calfGeom.setAttribute('aAltColor', this.calfSockAttr);
    const calfMat = makeLambert({ color: 0xffffff, vertexColors: true, flatShading: true });
    attachPartMaskColorShader(calfMat, 'dual');
    this.calfMesh = makeInstanced(calfGeom, calfMat, maxRiders * 2, 'peloton-calves');

    // 13. Sculpted Aero Road Shoes + Low Ankle Collars (2x per rider)
    this.sockShoeMesh = makeInstanced(
      createSculptedSockAndShoeGeometry(),
      makeLambert({ color: 0xffffff, vertexColors: true, flatShading: true }),
      maxRiders * 2,
      'peloton-socks-shoes'
    );
  }

  public setMaxAnisotropy(maxAnisotropy: number): void {
    const atlasTex = this.jerseyBackAtlas.texture;
    if (atlasTex) {
      atlasTex.anisotropy = Math.min(4, Math.max(1, maxAnisotropy));
      atlasTex.needsUpdate = true;
    }
  }

  public setGraphicsPreset(tier: GraphicsPresetTier): void {
    const changed = this.graphicsPreset !== tier;
    this.graphicsPreset = tier;
    this.shadowMat.opacity = tier === 'low' ? 1.0 : 0.78;
    if (changed) {
      this.riderStateMap.forEach((st) => {
        st.ikCacheValid = false;
      });
    }
  }

  public getGraphicsPreset(): GraphicsPresetTier {
    return this.graphicsPreset;
  }

  public setFirstPersonHideMode(mode: FirstPersonHideMode3D): void {
    this.firstPersonHideMode = mode;
  }

  public getFirstPersonHideMode(): FirstPersonHideMode3D {
    return this.firstPersonHideMode;
  }

  public getRiderVisualState(riderId: string): Readonly<RiderVisualState> | undefined {
    return this.riderStateMap.get(riderId);
  }

  public getRiderPlacement(riderId: string): Readonly<PackRiderPlacement3D> | undefined {
    return (this.externalPackPositioningRef ?? this.packPositioning).getPlacement(riderId);
  }

  public getRiderSpatialState(riderId: string) {
    return (this.externalPackPositioningRef ?? this.packPositioning).getRiderSpatialState(riderId);
  }

  public getPackSolver(): PackSolverVersion {
    return this.packSolverVersion;
  }

  public setPackSolver(solver: PackSolverVersion): void {
    if (this.packSolverVersion === solver) return;
    this.packSolverVersion = solver;
    this.packPositioning.reset();
    this.packPositioning = createPackPositioning(solver);
  }

  public getHeadAnchors(): { anchors: readonly RiderHeadAnchor3D[]; count: number } {
    return this.headAnchorsView;
  }

  public getDustEmitters(): { emitters: readonly DustEmitterSample3D[]; count: number } {
    return this.dustEmittersView;
  }

  public getCameraRiderTelemetry(): Readonly<CameraRiderTelemetry3D> {
    return this.cameraRiderTelemetry;
  }

  public getLeanTuning(): Readonly<RiderLeanTuning> {
    return this.leanTuning;
  }

  public setLeanTuning(partial: Partial<RiderLeanTuning>): void {
    if (typeof partial.leanLookaheadSec === 'number' && Number.isFinite(partial.leanLookaheadSec)) {
      this.leanTuning.leanLookaheadSec = clamp(partial.leanLookaheadSec, 0.0, 1.0);
    }
    if (typeof partial.leanTauIn === 'number' && Number.isFinite(partial.leanTauIn)) {
      this.leanTuning.leanTauIn = clamp(partial.leanTauIn, 0.04, 1.0);
    }
    if (typeof partial.leanTauOut === 'number' && Number.isFinite(partial.leanTauOut)) {
      this.leanTuning.leanTauOut = clamp(partial.leanTauOut, 0.04, 1.0);
    }
  }

  public resetLeanTuning(): void {
    this.leanTuning.leanLookaheadSec = DEFAULT_RIDER_LEAN_TUNING.leanLookaheadSec;
    this.leanTuning.leanTauIn = DEFAULT_RIDER_LEAN_TUNING.leanTauIn;
    this.leanTuning.leanTauOut = DEFAULT_RIDER_LEAN_TUNING.leanTauOut;
  }

  public resetState(): void {
    this.riderStateMap.clear();
    this.packPositioning.reset();
    this.activeCourse = null;
    this.headAnchorsView.count = 0;
    this.dustEmittersView.count = 0;
    this.cameraRiderTelemetry.found = false;
    this.cameraRiderTelemetry.eyeHeightM = 1.38;
    this.cameraRiderTelemetry.leanRad = 0;
    this.bikeSlotHashes.fill(0xffffffff);
    this.upperSlotHashes.fill(0xffffffff);
    this.detailSlotHashes.fill(0xffffffff);
    this.lastJerseyAtlasOffsets.fill(-1);
    this.wheelBlurValues.fill(0);
    this.frameCounter = 0;
    for (let i = 0; i < this.headAnchors.length; i++) {
      this.headAnchors[i].rider = null;
    }
  }

  public update(
    riders: RiderState[],
    spline: CourseSpline3D,
    selectedRiderId: string | null | undefined,
    dtSeconds: number,
    isNeutralized?: boolean,
    hideRiderId?: string | null,
    courseLengthM?: number,
    bannerDistsM?: readonly number[],
    syncedDistancesM?: Float64Array | null,
    course?: CourseRoute | null,
    cameraCulling?: PelotonCameraCullingInfo3D | null,
    timingsOut?: PelotonUpdateTimings3D | null,
    crosswindSkew?: number,
    externalPackPositioning?: IPackPositioning | null
  ): void {
    const rawDtFinite = Number.isFinite(dtSeconds) ? dtSeconds : 1 / 60;
    const isPaused = rawDtFinite <= 0;
    const safeDt = isPaused ? 0 : clamp(rawDtFinite, 0.001, 0.1);
    if (safeDt > 0) {
      this.pulseClockSec += safeDt;
      this.frameCounter++;
    }

    const wheelDt = isPaused ? 0 : Math.min(safeDt, MAX_WHEEL_SPIN_DT_SEC);
    const alphaYaw = safeDt > 0 ? 1 - Math.exp(-YAW_SMOOTH_RATE * safeDt) : 0;
    const alphaSteer = safeDt > 0 ? 1 - Math.exp(-STEER_SMOOTH_RATE * safeDt) : 0;
    const alphaSpeed = safeDt > 0 ? 1 - Math.exp(-SPEED_SMOOTH_RATE * safeDt) : 0;
    const neutralEndMeters = Math.min(2500, spline.totalDistanceM * 0.05);
    this.activeCourse = course ?? null;
    this.externalPackPositioningRef = externalPackPositioning ?? null;
    const activePackPos = this.externalPackPositioningRef ?? this.packPositioning;

    const tPackStart = timingsOut ? performance.now() : 0;
    if (!this.externalPackPositioningRef) {
      this.packPositioning.update(
        riders,
        spline,
        safeDt,
        courseLengthM ?? spline.totalDistanceM,
        isNeutralized,
        bannerDistsM,
        hideRiderId,
        syncedDistancesM,
        this.activeCourse ? this.boundUsableHalfWidthSampler : null,
        crosswindSkew ?? 0,
        this.activeCourse
      );
    }
    const tPelotonStart = timingsOut ? performance.now() : 0;
    if (timingsOut) {
      timingsOut.packMs = tPelotonStart - tPackStart;
      const pStats = activePackPos.getDebugStats();
      timingsOut.pass3Overlaps = pStats.pass3Overlaps;
      timingsOut.pass4bCorrections = pStats.pass4bCorrections;
      timingsOut.pass4bCapHits = pStats.pass4bCapHits;
      timingsOut.maxLatJumpM = pStats.maxLatJumpM;
      timingsOut.maxLongJumpM = pStats.maxLongJumpM;
    }

    const count = Math.min(riders.length, this.bikeFrameMesh.instanceMatrix.count);
    this.headAnchorsView.count = count;
    let dustEmitterCount = 0;
    this.cameraRiderTelemetry.found = false;

    this.jerseyBackAtlas.syncRoster(riders);

    // Dense visible-instance write counters (zero sparse zero-scale slots)
    let shadowCount = 0;
    let tireShadowCount = 0;
    let bikeCount = 0;
    let upperCount = 0;
    let jerseyBackCount = 0;
    let wheelRimCount = 0;
    let wheelSpokeCount = 0;
    let detailCount = 0;
    let visibleCount = 0;
    let tier0Count = 0;
    let tier1Count = 0;
    let tier2Count = 0;

    let bikeColorsDirty = false;
    let upperColorsDirty = false;
    let detailColorsDirty = false;
    let atlasOffsetsDirty = false;
    let wheelBlurDirty = false;

    const useCulling = Boolean(cameraCulling && cameraCulling.active);
    const camPosX = useCulling ? cameraCulling!.posX : 0;
    const camPosY = useCulling ? cameraCulling!.posY : 0;
    const camPosZ = useCulling ? cameraCulling!.posZ : 0;
    const camFwdX = useCulling ? cameraCulling!.fwdX : 0;
    const camFwdY = useCulling ? cameraCulling!.fwdY : 0;
    const camFwdZ = useCulling ? cameraCulling!.fwdZ : 1;
    const isHelicopter = useCulling && cameraCulling!.mode === 'helicopter';
    const activeFrustum =
      useCulling && cameraCulling!.frustum && cameraCulling!.frustumValid !== false
        ? cameraCulling!.frustum
        : null;
    const camSpeedPadM =
      useCulling &&
      typeof cameraCulling!.camSpeedPadM === 'number' &&
      Number.isFinite(cameraCulling!.camSpeedPadM)
        ? Math.max(0, cameraCulling!.camSpeedPadM)
        : 0;
    const cullSphereRadius = PELOTON_FRUSTUM_SPHERE_RADIUS_M + camSpeedPadM;
    const rootPosX = this.root.position.x;
    const rootPosY = this.root.position.y;
    const rootPosZ = this.root.position.z;
    const presetCfg = getGraphicsPresetConfig(this.graphicsPreset);
    const skipDistantWheelSpin = presetCfg.skipDistantWheelSpin;
    const ikUpdateStride = presetCfg.riderIkUpdateStride;
    const distantIkStride = presetCfg.riderDistantIkStride;

    for (let i = 0; i < count; i++) {
      const rider = riders[i];
      const riderKey = rider.id || rider.name || `r-${i}`;
      const rawDistM =
        syncedDistancesM && i < syncedDistancesM.length && Number.isFinite(syncedDistancesM[i])
          ? syncedDistancesM[i]
          : Number.isFinite(rider.distance)
          ? rider.distance
          : 0;
      const fallbackLaneM =
        typeof rider.lane3dM === 'number' && Number.isFinite(rider.lane3dM) ? rider.lane3dM : 0;
      const placement = activePackPos.getPlacementByIndex(i);
      const targetLaneM = placement ? placement.laneM : fallbackLaneM;
      const visualDistM = placement ? placement.visualDistM : rawDistM;
      const idealLineOffsetM =
        placement && typeof placement.idealLineOffsetM === 'number' && Number.isFinite(placement.idealLineOffsetM)
          ? placement.idealLineOffsetM
          : typeof spline.sampleIdealLateralOffset === 'function'
          ? spline.sampleIdealLateralOffset(visualDistM)
          : 0;
      const targetU = targetLaneM - idealLineOffsetM;
      const state = this.getOrInitRiderState(rider, riderKey, visualDistM, targetLaneM, targetU);
      const pedalAngle = Number.isFinite(rider.pedalAngle) ? rider.pedalAngle : 0;

      const speed = Math.max(0, rider.speed || 0);
      if (Math.abs(visualDistM - state.smoothDistM) > 8.0) {
        state.currentLean = 0;
        state.leanVelRadPerSec = 0;
        state.visualYawRad = 0;
        state.smoothLatAccelRollRad = 0;
        state.cornerTuckActive = false;
        state.pedalStrikeCoastActive = false;
        state.cornerTuckWeight = 0;
        state.cornerTurnDir = 0;
        state.cornerCoastActive = false;
        state.cornerCoastWeight = 0;
        state.cornerCoastDir = 0;
        state.smoothBrakeIntensity = 0;
        resetCrankCaptureState(state.crankCapture, pedalAngle);
        state.visualCrankAngle = state.crankCapture.angleRad;
        state.prevSimPedalAngle = pedalAngle;
        state.crankAngleInit = false;
        state.headingInit = false;
        state.hasWorldPos = false;
        state.hasTravelDir = false;
        state.smoothRealizedCurvature = 0;
        state.steerInit = false;
        state.smoothSteerAngleRad = 0;
        state.wheelSpinAngle = (((visualDistM / WHEEL_RADIUS_M) % TWO_PI) + TWO_PI) % TWO_PI;
        state.smoothRibbonU = targetU;
        state.ribbonUVelMps = 0;
        state.smoothLaneM = targetLaneM;
        state.laneVelMps = 0;
      } else if (!state.headingInit) {
        state.smoothRibbonU = targetU;
        state.ribbonUVelMps = 0;
        state.smoothLaneM = targetLaneM;
        state.laneVelMps = placement ? placement.laneVelMps : 0;
        state.visualYawRad = 0;
        state.smoothLatAccelRollRad = 0;
      } else if (safeDt > 0) {
        // Critically damped lateral visual filter operates strictly on ribbon-relative u
        // so solo/pack leaders track dFast with zero phase lag while pack rubs stay smooth.
        const uErr = state.smoothRibbonU - targetU;
        const springExp = Math.exp(-LANE_VISUAL_SPRING_OMEGA * safeDt);
        const springTmp = (state.ribbonUVelMps + LANE_VISUAL_SPRING_OMEGA * uErr) * safeDt;
        state.ribbonUVelMps = clamp(
          (state.ribbonUVelMps - LANE_VISUAL_SPRING_OMEGA * springTmp) * springExp,
          -2.5,
          2.5
        );
        state.smoothRibbonU = targetU + (uErr + springTmp) * springExp;
        state.smoothLaneM = idealLineOffsetM + state.smoothRibbonU;
        state.laneVelMps = placement ? placement.laneVelMps : state.ribbonUVelMps;
      }
      state.smoothDistM = visualDistM;
      state.prevTargetLaneM = targetLaneM;

      // Align bike heading with the true world-space tire trajectory:
      // combine exact geometric ribbon crossing angle atan2(idealLineSlope, arcFwdSpeed)
      // with capped (±10°) residual pack-perturbation yaw so bikes never crab sideways.
      const rollingSpeedMps = speed;
      const speedBlend = clamp(speed / 2.0, 0, 1);
      const roadCurvNow = spline.sampleRoadCurvature(state.smoothDistM);
      const placementIdealSlopeMps =
        placement && typeof placement.idealLineSlopeMps === 'number' && Number.isFinite(placement.idealLineSlopeMps)
          ? placement.idealLineSlopeMps
          : 0;
      const effectiveLatVelMps = placement ? placement.laneVelMps : state.laneVelMps;
      const deadbandedLaneVel = applySteerVelocityDeadband(effectiveLatVelMps);
      const arcFwdSpeed = Math.max(
        2.0,
        speed * Math.max(0.35, 1.0 - roadCurvNow * state.smoothLaneM)
      );
      const ribbonYawRad = Math.atan2(placementIdealSlopeMps, arcFwdSpeed) * speedBlend;
      // Tight deadband (0.06..0.16 m/s) suppresses 1-frame pack micro-separation yaw twitch
      // while preserving smooth pre-turn and full velocity-aligned heading yaw on real lane changes.
      const residualLatVelMps = state.ribbonUVelMps;
      const absResLatVel = Math.abs(residualLatVelMps);
      const yawVelRamp =
        absResLatVel <= 0.06
          ? 0
          : absResLatVel >= 0.16
          ? 1
          : (() => {
              const u = (absResLatVel - 0.06) / 0.10;
              return u * u * (3 - 2 * u);
            })();
      const deadbandedResidualVel = residualLatVelMps * yawVelRamp;
      const residualYawRad =
        computeVelocityAlignedYawRad(deadbandedResidualVel, speed) * speedBlend;
      const deltaYawRad = clamp(
        ribbonYawRad + residualYawRad,
        -28.0 * DEG_TO_RAD,
        28.0 * DEG_TO_RAD
      );
      state.visualYawRad = deltaYawRad;

      spline.sampleRoadFrame(state.smoothDistM, state.smoothLaneM, this.tmpFrame);
      spline.sampleRoadFrame(
        state.smoothDistM + BIKE_HALF_WHEELBASE_M,
        state.smoothLaneM,
        this.tmpFrontFrame
      );
      spline.sampleRoadFrame(
        state.smoothDistM - BIKE_HALF_WHEELBASE_M,
        state.smoothLaneM,
        this.tmpRearFrame
      );

      const f = this.tmpFrame;
      const ff = this.tmpFrontFrame;
      const rf = this.tmpRearFrame;

      const midX = 0.5 * (ff.position.x + rf.position.x);
      const midY = 0.5 * (ff.position.y + rf.position.y);
      const midZ = 0.5 * (ff.position.z + rf.position.z);

      // Right-handed road-tangent wheelbase basis:
      // Keep vertical pitch & tire grounding strictly on the ±0.50m wheelbase (ff/rf) so tires
      // stay glued to crests, while computing horizontal XZ heading across a compact speed-scaled
      // symmetric centered chord (±0.50m..±2.0m) along the centerline (laneOffsetM = 0) so
      // inside-lane positions can never fold backwards or spin 180° through tight bends.
      const fwdDx = ff.position.x - rf.position.x;
      const fwdDy = ff.position.y - rf.position.y;
      const fwdDz = ff.position.z - rf.position.z;
      const chordLen = Math.hypot(fwdDx, fwdDy, fwdDz);
      const pitchY =
        chordLen >= 0.25 * BIKE_WHEELBASE_M
          ? clamp(fwdDy / chordLen, -0.35, 0.35)
          : clamp(f.tangent.y, -0.35, 0.35);

      const headingHalfSpanM = clamp(
        BIKE_HALF_WHEELBASE_M + speed * 0.10,
        BIKE_HALF_WHEELBASE_M,
        2.0
      );
      let hFwdX = fwdDx;
      let hFwdZ = fwdDz;
      if (headingHalfSpanM > BIKE_HALF_WHEELBASE_M + 0.05) {
        spline.sampleRoadFrame(
          state.smoothDistM + headingHalfSpanM,
          0,
          this.tmpHeadingFrontFrame
        );
        spline.sampleRoadFrame(
          state.smoothDistM - headingHalfSpanM,
          0,
          this.tmpHeadingRearFrame
        );
        const arcDx = this.tmpHeadingFrontFrame.position.x - this.tmpHeadingRearFrame.position.x;
        const arcDz = this.tmpHeadingFrontFrame.position.z - this.tmpHeadingRearFrame.position.z;
        if (arcDx * arcDx + arcDz * arcDz > 1e-4) {
          hFwdX = arcDx;
          hFwdZ = arcDz;
        }
      }
      let horizChordLen = Math.hypot(hFwdX, hFwdZ);
      if (
        horizChordLen <= 1e-4 ||
        hFwdX * f.tangent.x + hFwdZ * f.tangent.z <= 0.25 * horizChordLen
      ) {
        hFwdX = f.tangent.x;
        hFwdZ = f.tangent.z;
        horizChordLen = Math.hypot(hFwdX, hFwdZ);
      }
      if (horizChordLen > 1e-4) {
        const horizScale = Math.sqrt(Math.max(1e-6, 1 - pitchY * pitchY));
        this.tmpFwdAxis.set(
          (hFwdX / horizChordLen) * horizScale,
          pitchY,
          (hFwdZ / horizChordLen) * horizScale
        );
      } else if (chordLen > 1e-4) {
        this.tmpFwdAxis.set(fwdDx / chordLen, fwdDy / chordLen, fwdDz / chordLen);
      } else {
        this.tmpFwdAxis.set(f.tangent.x, f.tangent.y, f.tangent.z).normalize();
      }

      this.tmpUpAxis.set(ff.up.x + rf.up.x, ff.up.y + rf.up.y, ff.up.z + rf.up.z);
      if (this.tmpUpAxis.lengthSq() > 1e-8) {
        this.tmpUpAxis.normalize();
      } else {
        this.tmpUpAxis.set(f.up.x, f.up.y, f.up.z).normalize();
      }

      this.tmpLeftAxis.crossVectors(this.tmpUpAxis, this.tmpFwdAxis);
      if (this.tmpLeftAxis.lengthSq() > 1e-8) {
        this.tmpLeftAxis.normalize();
      } else {
        this.tmpLeftAxis.set(-f.right.x, -f.right.y, -f.right.z).normalize();
      }
      this.tmpUpAxis.crossVectors(this.tmpFwdAxis, this.tmpLeftAxis).normalize();

      this.tmpBasisMat.makeBasis(this.tmpLeftAxis, this.tmpUpAxis, this.tmpFwdAxis);
      this.tmpTargetRootQuat.setFromRotationMatrix(this.tmpBasisMat);
      // Apply velocity-aligned yaw around road normal (+Y): +latVelMps (right) -> -Y yaw (turns nose toward -X rider-right)
      if (Math.abs(deltaYawRad) > 1e-5) {
        this.tmpYawQuat.setFromAxisAngle(AXIS_Y, -deltaYawRad);
        this.tmpTargetRootQuat.multiply(this.tmpYawQuat);
      }
      // Snapshot road-normal + heading-yaw frame BEFORE bike roll for grounded tire contact shadow
      this.tmpShadowQuat.copy(this.tmpTargetRootQuat);

      state.prevWorldX = midX;
      state.prevWorldZ = midZ;
      state.hasWorldPos = true;
      state.smoothTravelDirX = this.tmpFwdAxis.x;
      state.smoothTravelDirZ = this.tmpFwdAxis.z;
      state.hasTravelDir = true;
      state.smoothRealizedCurvature = 0;

      // Front-wheel fork steering yaw reference
      const smoothedLaneYaw = clamp(
        (deadbandedLaneVel / Math.max(4.5, speed)) * speedBlend,
        -0.20,
        0.20
      );
      const steerYaw = placement
        ? 0.60 * smoothedLaneYaw + 0.40 * placement.steerYawRad
        : smoothedLaneYaw;

      // Exponentially smooth visual heading quaternion and integrate wheel spin at render framerate.
      // At higher speeds, ease yaw rate gently (22 -> 16) so the bike nose turns smoothly with the
      // path without lagging 4°-5° behind tires through tight crit bends.
      if (!state.headingInit) {
        state.smoothBaseQuat.copy(this.tmpTargetRootQuat);
        state.smoothSpeedMps = rollingSpeedMps;
        state.headingInit = true;
      } else if (safeDt > 0) {
        const speedYawEase = clamp((speed - 11.0) / 11.0, 0, 1);
        const effYawRate = YAW_SMOOTH_RATE - 6.0 * speedYawEase;
        const riderAlphaYaw = 1 - Math.exp(-effYawRate * safeDt);
        state.smoothBaseQuat.slerp(this.tmpTargetRootQuat, riderAlphaYaw);
        state.smoothBaseQuat.normalize();
        state.smoothSpeedMps += (rollingSpeedMps - state.smoothSpeedMps) * alphaSpeed;
      }
      this.tmpRootQuat.copy(state.smoothBaseQuat);

      const profile = sampleRoadProfileAtDistance(
        state.smoothDistM,
        this.activeCourse,
        this.tmpRoadProfile
      );
      const crownY = sampleRoadCrownElevationOffset(
        state.smoothLaneM,
        profile.halfWidthM,
        profile.crownHeightM
      );
      const crossingLift = spline.getCrossingSecondaryLiftAtDistance(state.smoothDistM);
      const crestLift = Math.max(0, f.position.y - midY);
      const groundMidX = midX + this.tmpUpAxis.x * crownY;
      const groundMidY = midY + crestLift + crossingLift + this.tmpUpAxis.y * crownY;
      const groundMidZ = midZ + this.tmpUpAxis.z * crownY;

      const riderGroundX = groundMidX + this.tmpUpAxis.x * BIKE_GROUND_CLEARANCE_Y_M;
      const riderGroundY = groundMidY + this.tmpUpAxis.y * BIKE_GROUND_CLEARANCE_Y_M;
      const riderGroundZ = groundMidZ + this.tmpUpAxis.z * BIKE_GROUND_CLEARANCE_Y_M;

      const isFocusRider = selectedRiderId ? rider.id === selectedRiderId : rider.isPlayer;
      const hideThisRider = Boolean(
        hideRiderId && (rider.id === hideRiderId || riderKey === hideRiderId)
      );

      // Update lookahead corner-tuck & braking state for ALL riders (even off-camera) before culling
      // so simulation 0W power cutoff stays in frame-exact sync with the parked-crank animation.
      const hasEffectiveKappa =
        typeof rider.effectiveCurvatureRadPerM === 'number' &&
        Number.isFinite(rider.effectiveCurvatureRadPerM);
      const hasRacingGuidance =
        typeof spline.sampleRacingLineGuidance === 'function' && speed > 1.5;
      const guidance = hasRacingGuidance
        ? spline.sampleRacingLineGuidance(
            state.smoothDistM,
            speed,
            1.0,
            this.tmpRacingGuidance,
            CORNER_TUCK_ENTER_LEAN_RAD
          )
        : null;

      let turnCurvature: number;
      let aheadCurvature: number;
      if (hasEffectiveKappa) {
        turnCurvature = rider.effectiveCurvatureRadPerM!;
        aheadCurvature =
          typeof rider.effectiveCurvatureAheadRadPerM === 'number' &&
          Number.isFinite(rider.effectiveCurvatureAheadRadPerM)
            ? rider.effectiveCurvatureAheadRadPerM
            : turnCurvature;
      } else {
        spline.sampleAnticipatedTurnCurvature(
          state.smoothDistM,
          CORNER_TUCK_LOOKAHEAD_M,
          TURN_CURVATURE_LOOKAHEAD_M,
          this.tmpTurnCurv
        );
        turnCurvature = this.tmpTurnCurv.current;
        aheadCurvature = this.tmpTurnCurv.ahead;
        if (guidance) {
          const v2 = speed * speed;
          const guidanceCurv = (Math.tan(guidance.targetLeanRad) * GRAVITY_MPS2) / Math.max(2.25, v2);
          turnCurvature = turnCurvature * 0.35 + guidanceCurv * 0.65;
        }
      }

      const rawBrakeIntensity =
        typeof rider.brakeIntensity === 'number' && Number.isFinite(rider.brakeIntensity)
          ? clamp(rider.brakeIntensity, 0, 1)
          : 0;
      if (safeDt > 0) {
        const alphaBrake = 1 - Math.exp(-BRAKE_SMOOTH_RATE * safeDt);
        state.smoothBrakeIntensity += (rawBrakeIntensity - state.smoothBrakeIntensity) * alphaBrake;
        if (state.smoothBrakeIntensity < 0.002 && rawBrakeIntensity <= 0.001) {
          state.smoothBrakeIntensity = 0;
        }
      } else {
        state.smoothBrakeIntensity = rawBrakeIntensity;
      }

      // Curvature-lookahead lean target: drive lean from smoothed turn curvature over a
      // speed-scaled window (up to ±12.5m at high descent speed) so localized angular GPX
      // vertices roll into realistic progressive lean instead of MotoGP knee-dragger spikes.
      // Keep lookahead compact (<= 8.5m) and blend current + lookahead smoothed curvature so
      // lean builds smoothly into the turn, peaks AT the apex, and avoids phantom exit counter-lean.
      const leanLookaheadMaxM =
        speed > 13.0 ? 8.5 : LEAN_LOOKAHEAD_MAX_M;
      const leanLookaheadDist = clamp(
        speed * this.leanTuning.leanLookaheadSec,
        LEAN_LOOKAHEAD_MIN_M,
        leanLookaheadMaxM
      );
      const rawRoadCurvLook = spline.sampleRoadCurvature(state.smoothDistM + leanLookaheadDist);
      const smoothHalfWindowM = clamp(4.5 + Math.max(0, speed - 9.0) * 0.65, 4.5, 12.5);
      const smoothRoadCurvNow = spline.sampleSmoothedTurnCurvature(
        state.smoothDistM,
        smoothHalfWindowM
      );
      const smoothRoadCurvLook = spline.sampleSmoothedTurnCurvature(
        state.smoothDistM + leanLookaheadDist,
        smoothHalfWindowM
      );
      const smoothBlend = clamp((speed - 6.0) / 7.0, 0, 1);
      const apexBalancedSmooth =
        speed > 10.0
          ? smoothRoadCurvNow * 0.38 + smoothRoadCurvLook * 0.62
          : smoothRoadCurvLook;
      const rawBlendedLook =
        rawRoadCurvLook * (1 - smoothBlend) + apexBalancedSmooth * smoothBlend;
      // Gently suppress tiny Catmull-Rom opposite-sign ringing (< 0.002 rad/m, R > 500m)
      // on fast straightaways so riders don't twitch ±4° leaving an angular bend.
      const roadCurvLook =
        speed > 11.0 && Math.abs(rawBlendedLook) < 0.0022
          ? rawBlendedLook * smoothstep01Unit((Math.abs(rawBlendedLook) - 0.0008) / 0.0014)
          : rawBlendedLook;
      // Detect straight-lined wiggly corridors (small world-space racing-line curvature |κ_path| < ~0.002
      // despite nonzero road centerline curvature) so lean & steer reflect true world-space path curvature.
      const idealPathCurvNow =
        placement && typeof placement.idealPathCurvRadPerM === 'number'
          ? placement.idealPathCurvRadPerM
          : typeof spline.sampleIdealCurvature === 'function'
          ? spline.sampleIdealCurvature(state.smoothDistM)
          : roadCurvNow;
      const idealPathCurvLook =
        typeof spline.sampleIdealCurvature === 'function'
          ? spline.sampleIdealCurvature(state.smoothDistM + leanLookaheadDist)
          : idealPathCurvNow;
      const peakIdealPathCurv = Math.max(Math.abs(idealPathCurvNow), Math.abs(idealPathCurvLook));
      const straightRibbonCancel =
        1 - smoothstep01Unit((peakIdealPathCurv - 0.0012) / 0.0028);
      const slopeTrackErrMps = Math.abs(effectiveLatVelMps - placementIdealSlopeMps);
      const ribbonTrackMatch =
        Math.abs(placementIdealSlopeMps) >= 0.04 ||
        Math.abs(roadCurvNow) > 0.0015 ||
        Math.abs(roadCurvLook) > 0.0015
          ? 1 - smoothstep01Unit((slopeTrackErrMps - 0.25) / 0.65)
          : 0;
      const straightRibbonTrack = straightRibbonCancel * ribbonTrackMatch;

      let leanTargetCurvature: number;
      if (hasEffectiveKappa) {
        const roadCurvAhead = spline.sampleRoadCurvature(state.smoothDistM + CORNER_TUCK_LOOKAHEAD_M);
        const absNow = Math.abs(roadCurvNow);
        const absAhead = Math.abs(roadCurvAhead);
        if (Math.abs(roadCurvLook) > 1e-4 || absNow > 1e-4) {
          // Only scale by effectiveCurvature / roadCurvature when genuinely inside a turn
          // (never divide by near-zero entry/overshoot curvature or amplify an upcoming peak).
          const hasReliableNow = absNow >= 0.008 && turnCurvature * roadCurvNow > 0;
          const hasReliableAhead = absAhead >= 0.008 && aheadCurvature * roadCurvAhead > 0;
          const effScaleMin = 0.35 * (1 - straightRibbonTrack);
          let effScale = 1.0;
          if (hasReliableNow) {
            effScale = clamp(turnCurvature / roadCurvNow, effScaleMin, 1.55);
          } else if (hasReliableAhead) {
            effScale = clamp(aheadCurvature / roadCurvAhead, effScaleMin, 1.40);
          }
          // Avoid multiplying a sharp upcoming peak by >1.0 when still entering the bend
          if (effScale > 1.0 && Math.abs(roadCurvLook) > absNow * 1.15) {
            effScale = 1.0;
          }
          // On fast wide bends (>13 m/s), prevent localized centerline spikes from multiplying
          // above the rider's actual effective racing-line curvature.
          if (speed > 13.0 && effScale > 1.0 && smoothBlend >= 0.99) {
            const maxSensibleScale = 1.0 + 0.30 * clamp((absNow - 0.015) / 0.025, 0, 1);
            if (effScale > maxSensibleScale) effScale = maxSensibleScale;
          }
          leanTargetCurvature = roadCurvLook * effScale;
        } else {
          const u = clamp(leanLookaheadDist / CORNER_TUCK_LOOKAHEAD_M, 0, 1);
          leanTargetCurvature = turnCurvature + (aheadCurvature - turnCurvature) * u;
        }
      } else {
        leanTargetCurvature = roadCurvLook;
      }

      const pathCurvTerm = stepRiderPathCurvatureRadPerM(
        state,
        state.smoothDistM,
        state.smoothLaneM,
        speed,
        roadCurvNow,
        roadCurvLook,
        safeDt
      );
      const pathCurvWeight = hasEffectiveKappa
        ? 1 - 0.65 * smoothstep01Unit((Math.abs(roadCurvNow) - 0.008) / 0.016)
        : 1.0;
      const roadCurvBack =
        Math.abs(spline.sampleRoadCurvature(Math.max(0, state.smoothDistM - 16.0))) >= 0.003
          ? spline.sampleRoadCurvature(Math.max(0, state.smoothDistM - 16.0))
          : spline.sampleRoadCurvature(Math.max(0, state.smoothDistM - 28.0));
      const roadCurvFar =
        Math.abs(spline.sampleRoadCurvature(state.smoothDistM + 20.0)) >= 0.003
          ? spline.sampleRoadCurvature(state.smoothDistM + 20.0)
          : spline.sampleRoadCurvature(state.smoothDistM + 55.0);
      const refBendCurv =
        Math.abs(roadCurvLook) >= 0.002
          ? roadCurvLook
          : Math.abs(roadCurvFar) >= 0.003
          ? roadCurvFar
          : Math.abs(roadCurvBack) >= 0.003
          ? roadCurvBack
          : 0;
      const opposesBend = refBendCurv !== 0 && pathCurvTerm * refBendCurv < 0;
      // Allow a subtle setup-arc lean (<= 8°) when sweeping wide onto the outside entry curb
      // ahead of turn-in (never counter-leaning inside the apex or on straight exits).
      const isCornerEntrySetup =
        Math.abs(roadCurvNow) < 0.004 &&
        Math.abs(roadCurvBack) < 0.003 &&
        Math.abs(roadCurvFar) >= 0.003;
      const maxSetupCurvRadPerM =
        (Math.tan(8.0 * DEG_TO_RAD) * GRAVITY_MPS2) / Math.max(4.0, speed * speed);
      let effPathCurv: number;
      if (opposesBend) {
        // When straight-lining through a wiggly corridor, allow opposing d²(renderLaneM)/ds²
        // to cancel road curvature cleanly toward 0 (never overshooting into wrong-side lean).
        if (straightRibbonCancel > 0.05 && leanTargetCurvature * pathCurvTerm < 0) {
          const maxCancel = Math.abs(leanTargetCurvature);
          effPathCurv =
            Math.sign(pathCurvTerm) *
            Math.min(maxCancel, Math.abs(pathCurvTerm) * straightRibbonCancel);
        } else if (isCornerEntrySetup) {
          effPathCurv =
            Math.sign(pathCurvTerm) *
            Math.min(Math.abs(pathCurvTerm) * pathCurvWeight, maxSetupCurvRadPerM);
        } else {
          effPathCurv = 0;
        }
      } else {
        effPathCurv = pathCurvTerm * pathCurvWeight;
      }
      const rawCombinedCurv = clamp(
        leanTargetCurvature + effPathCurv,
        -0.095,
        0.095
      );
      // When actively tracking a straight-lined world-space ribbon (|κ_path| ≈ 0), use true
      // world-space ribbon curvature directly so finite-difference lag between roadCurv and
      // d²l/ds² cannot inject phantom lean/roll oscillations at wiggle crests or crossings.
      const trueWorldPathCurv = clamp(idealPathCurvLook, -0.095, 0.095);
      leanTargetCurvature =
        rawCombinedCurv * (1 - straightRibbonTrack) + trueWorldPathCurv * straightRibbonTrack;

      // Drive lean from true blended world-space path curvature when tracking the racing ribbon
      // so bike roll follows the actual parabolic out-in-out arc seamlessly through setup and apex.
      const absSmoothRibbonU = Math.abs(state.smoothRibbonU);
      if (absSmoothRibbonU < 0.75) {
        const ribbonTrackWeight = 1 - smoothstep01Unit((absSmoothRibbonU - 0.35) / 0.65);
        const worldPathCurvNow =
          guidance && typeof spline.sampleBlendedRacingCurvature === 'function'
            ? spline.sampleBlendedRacingCurvature(state.smoothDistM, guidance.blendLambda)
            : idealPathCurvNow;
        const worldPathCurvLook =
          guidance && typeof spline.sampleBlendedRacingCurvature === 'function'
            ? spline.sampleBlendedRacingCurvature(
                state.smoothDistM + leanLookaheadDist,
                guidance.blendLambda
              )
            : idealPathCurvLook;
        let blendedWorldCurv = clamp(
          0.45 * worldPathCurvNow + 0.55 * worldPathCurvLook,
          -0.095,
          0.095
        );
        // Cap setup-arc counter-lean to <= 8° and suppress post-exit opposite-sign overshoot
        if (refBendCurv !== 0 && blendedWorldCurv * refBendCurv < 0) {
          blendedWorldCurv = isCornerEntrySetup
            ? Math.sign(blendedWorldCurv) *
              Math.min(Math.abs(blendedWorldCurv), maxSetupCurvRadPerM)
            : 0;
        }
        leanTargetCurvature =
          leanTargetCurvature * (1 - ribbonTrackWeight) +
          blendedWorldCurv * ribbonTrackWeight;
      }

      const rawLatAccelMps2 = placement ? placement.latAccelMps2 : 0;
      // On wiggly straights, road-relative latAccelMps2 ≈ -v²*κ_road cancels centerline curvature
      // to keep world-space lateral acceleration near 0; cancel that geometric component and
      // suppress the small velocity-filter phase-beat residual when tightly tracking the ribbon
      // (real lane changes/bumps spike slopeTrackErrMps, dropping straightRibbonTrack toward 0).
      const effLatAccelForRollMps2 =
        (rawLatAccelMps2 + speed * speed * roadCurvNow * straightRibbonTrack) *
        (1 - straightRibbonTrack * 0.85);
      const absCornerK = Math.max(
        Math.abs(roadCurvNow) * (1 - straightRibbonTrack),
        Math.abs(leanTargetCurvature)
      );
      const pathRollAtten = 1 - 0.70 * clamp(Math.abs(effPathCurv) / 0.008, 0, 1);
      const straightRollWeight =
        (1 - 0.8 * smoothstep01Unit((absCornerK - 0.008) / 0.02)) * pathRollAtten;
      const targetLatAccelRoll =
        computeLateralAccelRollRad(effLatAccelForRollMps2) * speedBlend * straightRollWeight;
      if (safeDt > 0) {
        const alphaLatRoll = 1 - Math.exp(-LAT_ACCEL_ROLL_SMOOTH_RATE * safeDt);
        state.smoothLatAccelRollRad +=
          (targetLatAccelRoll - state.smoothLatAccelRollRad) * alphaLatRoll;
        if (Math.abs(state.smoothLatAccelRollRad) < 1e-4 && Math.abs(targetLatAccelRoll) < 1e-4) {
          state.smoothLatAccelRollRad = 0;
        }
      } else {
        state.smoothLatAccelRollRad = targetLatAccelRoll;
      }

      const residualLatVelForLean =
        effectiveLatVelMps - placementIdealSlopeMps * straightRibbonTrack;
      const curvTargetLean = computeExitAlignedTargetLeanRad(
        speed,
        leanTargetCurvature,
        roadCurvNow * (1 - straightRibbonTrack),
        roadCurvLook * (1 - straightRibbonTrack),
        residualLatVelForLean
      );
      const targetLean = clamp(
        curvTargetLean + state.smoothLatAccelRollRad,
        -MAX_CORNER_LEAN_RAD,
        MAX_CORNER_LEAN_RAD
      );
      const nowLean = computePhysicsTargetLeanRad(speed, turnCurvature);
      const aheadLean = computePhysicsTargetLeanRad(speed, aheadCurvature);
      const isUnwinding = Math.abs(aheadLean) < Math.abs(nowLean) * 0.90;
      const triggerLean =
        Math.abs(aheadLean) > Math.abs(nowLean)
          ? 0.35 * nowLean + 0.65 * aheadLean
          : isUnwinding
          ? 0.70 * aheadLean + 0.30 * nowLean
          : nowLean;
      const absTriggerLean = Math.abs(triggerLean);

      const simGrade =
        typeof rider.currentGradient === 'number' && Number.isFinite(rider.currentGradient)
          ? rider.currentGradient
          : 0;
      const climbGrade = Math.max(simGrade, this.tmpFwdAxis.y);
      const guidanceOutsideFootDown =
        !hasEffectiveKappa && guidance !== null && guidance.outsideFootDown;

      // Hysteresis gate: enter tight-corner tuck above ~22° (>6.5 m/s) on flats/descents only (< +2.0% climb),
      // exit below ~17.5° (<5.6 m/s), immediately on unwinding exit as bike starts standing up, or on climbs (>= +2.8% grade).
      if (state.cornerTuckActive) {
        if (
          speed < CORNER_TUCK_EXIT_SPEED_MPS ||
          (absTriggerLean < CORNER_TUCK_EXIT_LEAN_RAD && !guidanceOutsideFootDown) ||
          (isUnwinding && Math.abs(targetLean) < CORNER_TUCK_EXIT_LEAN_RAD + 0.035) ||
          climbGrade >= CORNER_TUCK_FORCE_EXIT_GRADIENT
        ) {
          state.cornerTuckActive = false;
        }
      } else if (
        speed > CORNER_TUCK_MIN_SPEED_MPS &&
        (absTriggerLean >= CORNER_TUCK_ENTER_LEAN_RAD || (guidanceOutsideFootDown && !isUnwinding)) &&
        climbGrade < CORNER_TUCK_MAX_ENTER_GRADIENT
      ) {
        state.cornerTuckActive = true;
      }

      if (state.cornerTuckActive) {
        if (!hasEffectiveKappa && guidance && guidance.turnDirection !== 0) {
          state.cornerTurnDir = guidance.turnDirection;
        } else {
          const dirSource = Math.abs(triggerLean) > 0.02 ? triggerLean : targetLean;
          if (dirSource > 0.005) state.cornerTurnDir = 1;
          else if (dirSource < -0.005) state.cornerTurnDir = -1;
          else if (guidance && guidance.turnDirection !== 0) {
            state.cornerTurnDir = guidance.turnDirection;
          }
        }
      }

      const targetCornerTuckWeight = state.cornerTuckActive ? 1 : 0;
      if (safeDt > 0) {
        const tuckRate =
          targetCornerTuckWeight > state.cornerTuckWeight
            ? CORNER_TUCK_BLEND_IN_RATE
            : CORNER_TUCK_BLEND_OUT_RATE;
        const alphaTuck = 1 - Math.exp(-tuckRate * safeDt);
        state.cornerTuckWeight += (targetCornerTuckWeight - state.cornerTuckWeight) * alphaTuck;
        if (state.cornerTuckWeight < 0.001 && targetCornerTuckWeight === 0) {
          state.cornerTuckWeight = 0;
          state.cornerTurnDir = 0;
        }
      }

      // Pedal-strike lean gate for 0W coasting (25.0° enter / 23.5° exit hysteresis, zero lingering exit timer):
      // Power resumes the instant the rider is unwinding past peak |κ| and leaned back below 23.5°.
      const pedalStrikeEnterRad = 25.0 * DEG_TO_RAD;
      const pedalStrikeExitRad = 23.5 * DEG_TO_RAD;
      const absNowLeanRad = Math.abs(nowLean);
      const absVisualLeanRad = Math.abs(state.currentLean);
      if (climbGrade >= CORNER_TUCK_FORCE_EXIT_GRADIENT || speed <= CORNER_TUCK_EXIT_SPEED_MPS) {
        state.pedalStrikeCoastActive = false;
      } else if (state.pedalStrikeCoastActive) {
        if (absVisualLeanRad < pedalStrikeExitRad && absNowLeanRad < pedalStrikeExitRad) {
          state.pedalStrikeCoastActive = false;
        }
      } else if (
        speed > CORNER_TUCK_MIN_SPEED_MPS &&
        climbGrade < CORNER_TUCK_MAX_ENTER_GRADIENT &&
        Math.max(absVisualLeanRad, absNowLeanRad) > pedalStrikeEnterRad
      ) {
        state.pedalStrikeCoastActive = true;
      }
      const isCornerCrankParked = state.pedalStrikeCoastActive;
      const isBrakeCoasting =
        rawBrakeIntensity > BRAKE_POSE_THRESHOLD ||
        state.smoothBrakeIntensity > BRAKE_POSE_THRESHOLD;
      rider.isCornerCoasting = isCornerCrankParked;

      // Always tick cheap scalar kinematics (lean, steer, wheel spin, pose weights, crank capture)
      // BEFORE frustum culling or first-person hiding so culled/FP riders re-enter view with zero pops.
      // Front wheel steers via existing articulated forkSteerPivot (atan(1.0 * κ_target), ±24° cap;
      // fork blades/handlebars stay merged in instanced bikeFrameMesh with zero extra draw calls).
      const residualForkLatVelMps =
        effectiveLatVelMps - placementIdealSlopeMps * straightRibbonTrack;
      const residualForkYaw = clamp(
        (applySteerVelocityDeadband(residualForkLatVelMps) / Math.max(4.5, speed)) * speedBlend,
        -0.20,
        0.20
      );
      const effSteerYaw =
        steerYaw * (1 - straightRibbonTrack) + residualForkYaw * straightRibbonTrack;
      const targetSteerAngle = clamp(
        Math.atan(BIKE_WHEELBASE_M * leanTargetCurvature) + effSteerYaw * FRONT_STEER_LANE_GAIN,
        -MAX_FRONT_STEER_RAD,
        MAX_FRONT_STEER_RAD
      );
      if (safeDt > 0) {
        const effectiveTauOut = computeExitAlignedTauOutSec(
          this.leanTuning.leanTauOut,
          state.currentLean,
          roadCurvNow,
          roadCurvLook,
          effectiveLatVelMps
        );
        state.currentLean = stepAsymmetricLeanRad(
          state.currentLean,
          targetLean,
          safeDt,
          this.leanTuning.leanTauIn,
          effectiveTauOut
        );
        state.leanVelRadPerSec = 0;
      }

      // Per-rider outside-foot-down corner coasting hysteresis (player + AI) with deterministic jitter:
      // Enter when speed > 2.0 m/s and (|currentLean| > 14°±1.5° or (isBraking && |κ_local| > 0.015));
      // exit when |currentLean| < 10°±1.5° and not hard corner braking.
      const localCornerCurv =
        Math.abs(roadCurvNow) >= Math.abs(turnCurvature) ? roadCurvNow : turnCurvature;
      state.cornerCoastActive = stepCornerCoastHysteresis(
        state.cornerCoastActive,
        speed,
        state.currentLean,
        isBrakeCoasting,
        localCornerCurv,
        climbGrade,
        state.coastEnterLeanRad,
        state.coastExitLeanRad
      );
      if (state.cornerCoastActive) {
        if (Math.abs(state.currentLean) > 0.02) {
          state.cornerCoastDir = state.currentLean > 0 ? 1 : -1;
        } else if (Math.abs(localCornerCurv) > 0.004) {
          state.cornerCoastDir = localCornerCurv > 0 ? 1 : -1;
        } else if (state.cornerTurnDir !== 0) {
          state.cornerCoastDir = state.cornerTurnDir;
        }
      }
      const targetCoastWeight = state.cornerCoastActive ? 1 : 0;
      if (safeDt > 0) {
        const coastRate =
          targetCoastWeight > state.cornerCoastWeight
            ? CORNER_COAST_BLEND_IN_RATE
            : CORNER_COAST_BLEND_OUT_RATE;
        const alphaCoast = 1 - Math.exp(-coastRate * safeDt);
        state.cornerCoastWeight += (targetCoastWeight - state.cornerCoastWeight) * alphaCoast;
        if (state.cornerCoastWeight < 0.001 && targetCoastWeight === 0) {
          state.cornerCoastWeight = 0;
          state.cornerCoastDir = 0;
        }
      } else {
        state.cornerCoastWeight = targetCoastWeight;
        if (!state.cornerCoastActive) state.cornerCoastDir = 0;
      }

      if (!state.steerInit) {
        state.smoothSteerAngleRad = targetSteerAngle;
        state.steerInit = true;
      } else if (safeDt > 0) {
        state.smoothSteerAngleRad += (targetSteerAngle - state.smoothSteerAngleRad) * alphaSteer;
      }

      if (wheelDt > 0) {
        let skipWheelSpin = false;
        if (skipDistantWheelSpin && useCulling && !isFocusRider) {
          const dxW = groundMidX + rootPosX - camPosX;
          const dyW = groundMidY + rootPosY - camPosY;
          const dzW = groundMidZ + rootPosZ - camPosZ;
          if (dxW * dxW + dyW * dyW + dzW * dzW > 1600) {
            skipWheelSpin = true;
          }
        }
        if (!skipWheelSpin) {
          state.wheelSpinAngle =
            (state.wheelSpinAngle + (state.smoothSpeedMps / WHEEL_RADIUS_M) * wheelDt) % TWO_PI;
          if (state.wheelSpinAngle < 0) state.wheelSpinAngle += TWO_PI;
        }
      }

      const grade = Number.isFinite(rider.currentGradient) ? rider.currentGradient : f.grade;
      const riderIsNeutralized =
        Boolean(isNeutralized) ||
        (rider.raceMode !== 'group-ride' &&
          neutralEndMeters > 100 &&
          rawDistM < neutralEndMeters &&
          (rider.sprintElapsedSeconds ?? 0) <= 0 &&
          rider.targetRole !== 'attack');

      if (!isPaused || !state.telemetryInit) {
        this.updateRiderPoseState(
          rider,
          state,
          grade,
          speed,
          riderIsNeutralized,
          safeDt > 0 ? safeDt : 0.001
        );
      }

      const pose = state.currentPose;
      const isSuperTuck = state.activePoseState === 'superTuck';
      const tuckW = state.cornerTuckWeight;
      const cornerTurnDir = state.cornerTurnDir;
      const brakePoseW =
        clamp((state.smoothBrakeIntensity - 0.10) / 0.55, 0, 1) * (1 - tuckW * 0.55);
      const sitUpBlend = state.casualSitUpBlend * (1 - tuckW) * (1 - brakePoseW);

      // Hysteresis-gated 0-RPM coasting under Stage 1/2 pack air-braking or caliper braking
      const forceExitPackCoast =
        state.activePoseState === 'sprint' ||
        (rider.sprintElapsedSeconds ?? 0) > 0 ||
        rider.targetRole === 'attack' ||
        Boolean(rider.isMovingUp) ||
        (rider.surgeSlipTimerSec ?? 0) > 0 ||
        rider.hasFinished ||
        speed < 3.5;
      const airBrakeRaw = Math.max(
        rider.packAirBrakeIntensity ?? 0,
        clamp((rider.packFeatherBrakeDecelMps2 ?? 0) / 0.55, 0, 1)
      );
      if (forceExitPackCoast) {
        state.packCoastActive = false;
        state.packCoastEntrySec = 0;
        state.packCoastHoldSec = 0;
      } else {
        const wantsPackAirCoast =
          speed > 4.2 &&
          grade <= 0.025 &&
          (airBrakeRaw >= 0.22 || isBrakeCoasting);
        if (!state.packCoastActive) {
          if (wantsPackAirCoast) {
            state.packCoastEntrySec += safeDt;
            if (
              state.packCoastEntrySec >= 0.22 ||
              (isBrakeCoasting && rawBrakeIntensity > 0.30)
            ) {
              state.packCoastActive = true;
              state.packCoastHoldSec = 0.26;
            }
          } else {
            state.packCoastEntrySec = Math.max(0, state.packCoastEntrySec - safeDt * 2.0);
          }
        } else {
          const holdsPackAirCoast =
            speed > 4.0 &&
            grade <= 0.025 &&
            (wantsPackAirCoast || airBrakeRaw >= 0.12);
          if (holdsPackAirCoast) {
            state.packCoastHoldSec = 0.26;
          } else {
            state.packCoastHoldSec -= safeDt;
            if (state.packCoastHoldSec <= 0) {
              state.packCoastActive = false;
              state.packCoastEntrySec = 0;
              state.packCoastHoldSec = 0;
            }
          }
        }
      }
      const targetPackCoastBlend = state.packCoastActive
        ? clamp(Math.max(airBrakeRaw, isBrakeCoasting ? 0.65 : 0.45), 0, 1)
        : 0;
      if (safeDt > 0) {
        const coastBlendAlpha = 1 - Math.exp(-safeDt / 0.14);
        state.packCoastBlend += (targetPackCoastBlend - state.packCoastBlend) * coastBlendAlpha;
        if (state.packCoastBlend < 0.001 && targetPackCoastBlend === 0) {
          state.packCoastBlend = 0;
        }
      } else {
        state.packCoastBlend = targetPackCoastBlend;
      }

      const hasExplicitCadence = typeof rider.cadence === 'number' && Number.isFinite(rider.cadence);
      const isZeroCadenceCoast =
        state.packCoastActive ||
        (speed > 2.5 &&
          !rider.hasFinished &&
          hasExplicitCadence &&
          rider.cadence <= 1 &&
          (rider.power ?? 0) <= 2);

      if (state.cornerCoastActive && state.cornerCoastDir !== 0 && !isSuperTuck) {
        // Smooth shortest-angular-path crank rotation toward outside-foot-down BDC
        // (0 rad right turn = left foot 6 o'clock; π rad left turn = right foot 6 o'clock).
        state.visualCrankAngle = stepCornerCoastCrankRad(
          state.visualCrankAngle,
          state.cornerCoastDir,
          safeDt,
          state.coastCrankTauSec
        );
        // Keep crankCapture synchronized so exiting coasting resumes cadence with zero visual snap.
        state.crankCapture.angleRad = state.visualCrankAngle;
        state.crankCapture.prevSimPedalAngle = pedalAngle;
        state.crankCapture.initialized = true;
        state.crankCapture.mode = CrankCaptureMode.Pedaling;
        state.crankCapture.targetKind = CrankTargetKind.None;
        state.crankCapture.straightBrakeTimerSec = 0;
        state.prevSimPedalAngle = pedalAngle;
        state.crankAngleInit = true;
      } else {
        const crankIn = this.tmpCrankInput;
        crankIn.dtSec = safeDt;
        crankIn.simPedalAngleRad = pedalAngle;
        crankIn.cadenceRpm = hasExplicitCadence ? rider.cadence : null;
        crankIn.isCornerCrankParked = isCornerCrankParked;
        crankIn.cornerTurnDir = cornerTurnDir;
        crankIn.isSuperTuck = isSuperTuck;
        crankIn.isStraightBraking = isBrakeCoasting && !isCornerCrankParked;
        crankIn.isZeroCadenceCoast = isZeroCadenceCoast;

        state.visualCrankAngle = stepCrankCapture(state.crankCapture, crankIn);
        state.prevSimPedalAngle = state.crankCapture.prevSimPedalAngle;
        state.crankAngleInit = state.crankCapture.initialized;
      }

      // Single continuous phase drives crankset, legs, bike rock, and vertical heave (no superTuck snap)
      const effectivePedalPhase = state.visualCrankAngle;

      const physique = state.physique;
      const heightScale = physique.heightScale;
      const girthScale = physique.girthScale;
      const headScale = physique.headScale;
      const frameHeightScale = physique.frameHeightScale;
      const frameReachScale = physique.frameReachScale;
      const thighGirthScale = physique.thighGirthScale;
      const armGirthScale = physique.armGirthScale;
      const shoeLengthScale = physique.shoeLengthScale;

      // Scaled seated saddle/hip anchor relative to the fixed bottom bracket (BB_Y, BB_Z)
      const hipHeightScale = 0.3 * frameHeightScale + 0.7 * heightScale;
      const scaledSeatedHipY = BB_Y + (SEATED_HIP_Y - BB_Y) * hipHeightScale;
      const scaledSeatedHipZ = BB_Z + (SEATED_HIP_Z - BB_Z) * frameReachScale;
      const basePelvisOffsetY =
        pose.pelvisOffsetY * heightScale + BRAKE_PELVIS_DROP_Y_M * heightScale * brakePoseW;
      const basePelvisOffsetZ =
        pose.pelvisOffsetZ * heightScale + BRAKE_PELVIS_SHIFT_Z_M * heightScale * brakePoseW;
      const cornerPelvisY = Math.min(basePelvisOffsetY, -0.014 * heightScale);
      const cornerPelvisZ = 0.010 * heightScale;
      const scaledPelvisOffsetY = basePelvisOffsetY + (cornerPelvisY - basePelvisOffsetY) * tuckW;
      const scaledPelvisOffsetZ = basePelvisOffsetZ + (cornerPelvisZ - basePelvisOffsetZ) * tuckW;
      const scaledTorsoLen = TORSO_LEN_M * heightScale;

      // Subtle deterministic per-rider torso/head variation so riders pulling hard don't look copy-pasted
      const postureVarW =
        state.activePoseState === 'superTuck'
          ? 0
          : state.activePoseState === 'sprint'
            ? 0.35
            : 1.0 - tuckW;
      const riderPitchVarRad =
        (((state.riderSeed & 255) / 255) - 0.5) * 3.6 * DEG_TO_RAD * postureVarW;
      const riderHeadVarRad =
        ((((state.riderSeed >>> 8) & 255) / 255) - 0.5) * 0.036 * postureVarW;

      const airBrakeLiftW = state.packCoastBlend * (1 - tuckW) * (1 - brakePoseW);
      const baseTorsoPitch =
        pose.torsoPitchRad +
        riderPitchVarRad +
        sitUpBlend * 0.20 +
        airBrakeLiftW * 0.11 +
        BRAKE_TORSO_BRACE_PITCH_RAD * brakePoseW;
      const cornerCrouchPitch = Math.min(baseTorsoPitch, CORNER_CROUCH_TORSO_PITCH_RAD);
      const effectiveTorsoPitch = baseTorsoPitch + (cornerCrouchPitch - baseTorsoPitch) * tuckW;
      const cornerHeadPitchTarget = Math.min(pose.headPitchOffsetRad, -0.18);
      const blendedHeadPitchOffset =
        pose.headPitchOffsetRad + (cornerHeadPitchTarget - pose.headPitchOffsetRad) * tuckW;
      const effectiveHeadPitch = blendedHeadPitchOffset + riderHeadVarRad + 0.055;
      const effectiveNeckUp =
        pose.neckUpOffsetM +
        (0.072 - pose.neckUpOffsetM) * tuckW +
        state.packCoastBlend * (1 - tuckW) * 0.016;
      const effectiveNeckFwd = pose.neckFwdOffsetM + (0.086 - pose.neckFwdOffsetM) * tuckW;

      // Publish steady posture eye height & corner lean for first-person camera tracking (zero bob)
      if (isFocusRider || (!this.cameraRiderTelemetry.found && i === 0)) {
        const steadySin = Math.sin(effectiveTorsoPitch);
        const steadyCos = Math.cos(effectiveTorsoPitch);
        const steadyCollarY =
          scaledSeatedHipY +
          scaledPelvisOffsetY +
          steadySin * (scaledTorsoLen * 0.97) -
          steadyCos * (0.036 * girthScale);
        const steadyHeadY =
          steadyCollarY +
          (effectiveNeckUp * Math.cos(effectiveHeadPitch) -
            effectiveNeckFwd * Math.sin(effectiveHeadPitch)) *
            headScale;
        const headTuckDrop = Math.max(0, -blendedHeadPitchOffset) * 0.25 * headScale;
        this.cameraRiderTelemetry.eyeHeightM = clamp(
          BIKE_GROUND_CLEARANCE_Y_M + steadyHeadY - 0.02 * headScale - headTuckDrop,
          1.04,
          1.72
        );
        this.cameraRiderTelemetry.leanRad = state.currentLean;
        this.cameraRiderTelemetry.found = isFocusRider;
      }

      // 6-plane camera frustum & distance culling (zero GPU slots emitted for culled riders)
      let camDistSq = 0;
      let isSilhouetteLod = false;
      let isMidLod = false;
      if (useCulling) {
        const worldX = groundMidX + rootPosX;
        const worldY = groundMidY + rootPosY;
        const worldZ = groundMidZ + rootPosZ;
        const dxCam = worldX - camPosX;
        const dyCam = worldY - camPosY;
        const dzCam = worldZ - camPosZ;
        camDistSq = dxCam * dxCam + dyCam * dyCam + dzCam * dzCam;

        if (!isFocusRider && !hideThisRider) {
          const maxDistSq = isHelicopter ? PELOTON_HELI_MAX_CULL_DIST_SQ : PELOTON_MAX_CULL_DIST_SQ;
          if (camDistSq > maxDistSq) {
            this.headAnchors[i].rider = null;
            continue;
          }

          if (activeFrustum) {
            this.tmpCullSphere.center.set(worldX, worldY + 0.9, worldZ);
            this.tmpCullSphere.radius = cullSphereRadius;
            if (!activeFrustum.intersectsSphere(this.tmpCullSphere)) {
              this.headAnchors[i].rider = null;
              continue;
            }
          } else if (!isHelicopter) {
            const camDot = dxCam * camFwdX + dyCam * camFwdY + dzCam * camFwdZ;
            if (camDot < -12) {
              this.headAnchors[i].rider = null;
              continue;
            }
          }

          if (isHelicopter && camDistSq > PELOTON_MAX_CULL_DIST_SQ) {
            isSilhouetteLod = true;
          } else if (camDistSq > PELOTON_MID_LOD_DIST_SQ) {
            isMidLod = true;
          }
        }
      }

      // First-person self-hide: skip full rider (default, prevents near-plane clipping at +0.58m / near=0.45m)
      if (hideThisRider && this.firstPersonHideMode === 'full') {
        this.headAnchors[i].rider = null;
        continue;
      }

      // Publish rear-wheel dust emitter telemetry for moving visible riders on dirt/sterrato & ribinou sectors
      const dustIntensity = Math.min(1, profile.dirtWeight + profile.ribinouWeight * 0.85);
      if (
        dustIntensity > 0.05 &&
        speed > 2.2 &&
        !rider.hasFinished &&
        dustEmitterCount < this.dustEmitters.length
      ) {
        const em = this.dustEmitters[dustEmitterCount++];
        em.x = groundMidX - this.tmpFwdAxis.x * 0.62 + rootPosX;
        em.y = groundMidY - this.tmpFwdAxis.y * 0.62 + rootPosY + 0.07;
        em.z = groundMidZ - this.tmpFwdAxis.z * 0.62 + rootPosZ;
        em.fwdX = this.tmpFwdAxis.x;
        em.fwdY = this.tmpFwdAxis.y;
        em.fwdZ = this.tmpFwdAxis.z;
        em.speedMps = speed;
        em.dirtWeight = dustIntensity;
        em.riderSeed = state.riderSeed;
      }

      visibleCount++;
      if (isSilhouetteLod) tier2Count++;
      else if (isMidLod) tier1Count++;
      else tier0Count++;

      // 3. Contact blob shadow, road-projected tire contact shadow & player ring flush on road surface
      if (!isSilhouetteLod) {
        this.tmpPosA.set(
          groundMidX + this.tmpUpAxis.x * SHADOW_SURFACE_OFFSET_M,
          groundMidY + this.tmpUpAxis.y * SHADOW_SURFACE_OFFSET_M,
          groundMidZ + this.tmpUpAxis.z * SHADOW_SURFACE_OFFSET_M
        );
        this.tmpLocalMat.makeRotationFromQuaternion(this.tmpRootQuat).multiply(this.tmpLayFlat);
        this.tmpQuat.setFromRotationMatrix(this.tmpLocalMat);
        this.tmpScale.set(1, 1, 1);
        this.tmpWorldMat.compose(this.tmpPosA, this.tmpQuat, this.tmpScale);
        const shadowSlot = shadowCount++;
        this.shadowMesh.setMatrixAt(shadowSlot, this.tmpWorldMat);

        // Grounded tire contact shadow at +0.02m along road surface normal, aligned strictly to
        // road normal + bike heading yaw (`roadTangent + deltaYaw`), independent of bike roll.
        this.tmpPosA.set(
          groundMidX + this.tmpUpAxis.x * TIRE_CONTACT_SHADOW_NORMAL_OFFSET_M,
          groundMidY + this.tmpUpAxis.y * TIRE_CONTACT_SHADOW_NORMAL_OFFSET_M,
          groundMidZ + this.tmpUpAxis.z * TIRE_CONTACT_SHADOW_NORMAL_OFFSET_M
        );
        this.tmpLocalMat.makeRotationFromQuaternion(this.tmpShadowQuat).multiply(this.tmpLayFlat);
        this.tmpQuatB.setFromRotationMatrix(this.tmpLocalMat);
        this.tmpWorldMat.compose(this.tmpPosA, this.tmpQuatB, this.tmpScale);
        const tireShadowSlot = tireShadowCount++;
        this.tireContactShadowMesh.setMatrixAt(tireShadowSlot, this.tmpWorldMat);
      }

      if (Math.abs(state.currentLean) > 0.0005) {
        this.tmpLeanQuat.setFromAxisAngle(AXIS_Z, state.currentLean);
        this.tmpRootQuat.multiply(this.tmpLeanQuat);
      }

      const detailLevel = isMidLod
        ? 0
        : resolveRiderAnimationDetailLevel(
            camDistSq,
            this.graphicsPreset,
            useCulling,
            isFocusRider
          );
      const cornerDetail = resolveCorneringDetailScales(detailLevel);
      const cp = Math.max(120, Number.isFinite(rider.criticalPower) ? rider.criticalPower : 300);
      const smoothEffort = state.smoothPowerW / cp;

      const sinPedal = Math.sin(effectivePedalPhase);
      const cos2Pedal = Math.cos(effectivePedalPhase * 2);

      // Bike rolls around tire contact line (y = 0) by currentLean + attenuated bikeRockAngle
      const bikeRockAngle =
        -pose.bikeRockAmpRad * (1 - tuckW) * Math.sin(effectivePedalPhase - BIKE_ROCK_PHASE_LAG_RAD);
      const bodySwayAngle = bikeRockAngle * (1 - pose.torsoCounterRockRatio);

      // Steady rider root transform pinned cleanly above road surface with 1:1 scale
      // so 700c wheel diameter, bottom bracket height, and crank length stay 100% invariant
      this.tmpRootPos.set(riderGroundX, riderGroundY, riderGroundZ);
      this.tmpRootScale.set(1, 1, 1);
      if (Math.abs(bodySwayAngle) > 0.0005) {
        this.tmpRockQuat.setFromAxisAngle(AXIS_Z, bodySwayAngle);
        this.tmpQuatB.copy(this.tmpRootQuat).multiply(this.tmpRockQuat);
        this.tmpRiderRootMat.compose(this.tmpRootPos, this.tmpQuatB, this.tmpRootScale);
      } else {
        this.tmpRiderRootMat.compose(this.tmpRootPos, this.tmpRootQuat, this.tmpRootScale);
      }

      // Per-rider visual cobble bounce & gravel washboard chatter (isolated strictly from cameras & HUD)
      computeSurfaceRattle3D(
        state.smoothDistM,
        speed,
        profile.cobbleWeight,
        profile.dirtWeight,
        state.riderSeed,
        this.tmpRattle,
        profile.ribinouWeight
      );
      const rattleBikeLift = this.tmpRattle.bikeLiftM;
      const rattleRiderLift = this.tmpRattle.riderLiftM;
      const rattlePitch = this.tmpRattle.bikePitchRad;
      const rattleRoll = this.tmpRattle.bikeRollRad;
      const hasRattle =
        rattleBikeLift > 1e-5 || Math.abs(rattlePitch) > 1e-5 || Math.abs(rattleRoll) > 1e-5;

      // Bike root transform (pivots around tire contact with full bikeLeanAngle + cobble wheel/frame hop)
      const totalBikeRoll = bikeRockAngle + rattleRoll;
      if (hasRattle || Math.abs(totalBikeRoll) > 0.0005) {
        this.tmpRootPos.set(
          riderGroundX + this.tmpUpAxis.x * rattleBikeLift,
          riderGroundY + this.tmpUpAxis.y * rattleBikeLift,
          riderGroundZ + this.tmpUpAxis.z * rattleBikeLift
        );
        this.tmpQuatB.copy(this.tmpRootQuat);
        if (Math.abs(totalBikeRoll) > 0.0005) {
          this.tmpRockQuat.setFromAxisAngle(AXIS_Z, totalBikeRoll);
          this.tmpQuatB.multiply(this.tmpRockQuat);
        }
        if (Math.abs(rattlePitch) > 0.0005) {
          this.tmpPitchQuat.setFromAxisAngle(AXIS_X, rattlePitch);
          this.tmpQuatB.multiply(this.tmpPitchQuat);
        }
        this.tmpBikeRootMat.compose(this.tmpRootPos, this.tmpQuatB, this.tmpRootScale);
      } else {
        this.tmpBikeRootMat.copy(this.tmpRiderRootMat);
      }

      // Resolve rider team/leader kit colors once per visible rider
      resolveRiderKitColors3D(rider, this.kitColors);
      const colorHash = hashKitColors(this.kitColors);

      // 5. Consolidated Carbon Bike Frame + Team Paint Accents + Bidon (1x per visible rider, BB-anchored scaling)
      this.tmpPosA.set(0, BB_Y * (1 - frameHeightScale), BB_Z * (1 - frameReachScale));
      this.tmpQuat.identity();
      this.tmpScale.set(1.0, frameHeightScale, frameReachScale);
      this.tmpLocalMat.compose(this.tmpPosA, this.tmpQuat, this.tmpScale);
      this.tmpWorldMat.multiplyMatrices(this.tmpBikeRootMat, this.tmpLocalMat);
      const bikeSlot = bikeCount++;
      this.bikeFrameMesh.setMatrixAt(bikeSlot, this.tmpWorldMat);
      if (colorHash !== this.bikeSlotHashes[bikeSlot]) {
        this.bikeSlotHashes[bikeSlot] = colorHash;
        const bc3 = bikeSlot * 3;
        this.bikeAccentColors[bc3] = this.kitColors.accent.r;
        this.bikeAccentColors[bc3 + 1] = this.kitColors.accent.g;
        this.bikeAccentColors[bc3 + 2] = this.kitColors.accent.b;
        bikeColorsDirty = true;
      }

      // 8. Consolidated Front & Rear 700c Spinning Deep-Section Wheels (+ Spokes in Tier 0 only)
      // Strict hierarchy: rear wheel spins strictly on local +X axle before bike pitch/lean/yaw;
      // front wheel nests under forkSteerPivot (+Y yaw only) -> child spin (+X axle only).
      const wheelSpin = state.wheelSpinAngle;
      const scaledRearHubZ = BB_Z + (REAR_HUB_Z - BB_Z) * frameReachScale;
      const scaledFrontHubZ = BB_Z + (FRONT_HUB_Z - BB_Z) * frameReachScale;
      const emitWheelSpokes = !isSilhouetteLod && !isMidLod;
      const rimRearSlot = wheelRimCount;
      const rimFrontSlot = rimRearSlot + 1;
      wheelRimCount += 2;
      const spokeRearSlot = emitWheelSpokes ? wheelSpokeCount : -1;
      const spokeFrontSlot = emitWheelSpokes ? spokeRearSlot + 1 : -1;
      if (emitWheelSpokes) {
        wheelSpokeCount += 2;
      }

      composeRearWheelWorldMatrix(
        this.tmpBikeRootMat,
        HUB_Y,
        scaledRearHubZ,
        wheelSpin,
        this.tmpWorldMat
      );
      this.wheelRimMesh.setMatrixAt(rimRearSlot, this.tmpWorldMat);
      if (emitWheelSpokes) {
        this.wheelSpokeBlurMesh.setMatrixAt(spokeRearSlot, this.tmpWorldMat);
      }

      composeFrontWheelWorldMatrix(
        this.tmpBikeRootMat,
        HUB_Y,
        scaledFrontHubZ,
        state.smoothSteerAngleRad,
        wheelSpin,
        this.tmpWorldMat
      );
      this.wheelRimMesh.setMatrixAt(rimFrontSlot, this.tmpWorldMat);
      if (emitWheelSpokes) {
        this.wheelSpokeBlurMesh.setMatrixAt(spokeFrontSlot, this.tmpWorldMat);
        const blurFactor = computeWheelSpokeBlurFactor(speed);
        if (
          this.wheelBlurValues[spokeRearSlot] !== blurFactor ||
          this.wheelBlurValues[spokeFrontSlot] !== blurFactor
        ) {
          this.wheelBlurValues[spokeRearSlot] = blurFactor;
          this.wheelBlurValues[spokeFrontSlot] = blurFactor;
          wheelBlurDirty = true;
        }
      }

      // First-person body-only mode: keep shadow + bike frame + wheels, skip all body/limb/highlight meshes
      if (hideThisRider) {
        this.headAnchors[i].rider = null;
        continue;
      }

      // Compute rider posture centers & counter-angled torso frame so HUD head anchor tracks helmet crown
      const cadenceActiveBlend =
        (isSuperTuck ? 0 : clamp((state.smoothCadenceRpm - 18) / 35, 0, 1)) * (1 - tuckW);
      const effortRollScale = clamp(0.75 + (smoothEffort - 0.55) * 0.65, 0.65, 1.35);
      const rollDetailScale = detailLevel === 2 ? 1.0 : detailLevel === 1 ? 0.55 : 0.0;
      const cadenceTorsoRollRad =
        pose.torsoRollAmpRad * cadenceActiveBlend * effortRollScale * rollDetailScale * sinPedal;
      const cornerTorsoCounterRollRad = -CORNER_TORSO_COUNTER_ROLL_RATIO * state.currentLean * tuckW;
      const totalTorsoRollRad = cadenceTorsoRollRad + cornerTorsoCounterRollRad;

      const verticalHeave = -pose.verticalHeaveAmpM * (1 - tuckW) * heightScale * cos2Pedal;
      const pelvisCounterX = sinPedal * pose.bikeRockAmpRad * (1 - tuckW) * 0.22 * heightScale;
      const cornerHipShiftX = cornerTurnDir * CORNER_HIP_SHIFT_MAX_M * tuckW;
      const hipX = pelvisCounterX + cornerHipShiftX;
      const hipY = scaledSeatedHipY + scaledPelvisOffsetY + verticalHeave;
      const hipZ = scaledSeatedHipZ + scaledPelvisOffsetZ + sitUpBlend * 0.025 * heightScale;
      this.vHipCenter.set(hipX, hipY, hipZ);

      const torsoSin = Math.sin(effectiveTorsoPitch);
      const torsoCos = Math.cos(effectiveTorsoPitch);
      const rawSpineX = pelvisCounterX * 0.45 - pelvisCounterX;
      const rawSpineY = torsoSin * scaledTorsoLen - verticalHeave * 0.25;
      const rawSpineZ = torsoCos * scaledTorsoLen;
      const torsoLen = Math.max(0.32, Math.hypot(rawSpineX, rawSpineY, rawSpineZ));
      this.tmpDir.set(rawSpineX / torsoLen, rawSpineY / torsoLen, rawSpineZ / torsoLen);
      this.tmpBaseTorsoQuat.setFromUnitVectors(UP_Y, this.tmpDir);

      if (Math.abs(totalTorsoRollRad) > 0.0002) {
        this.tmpTorsoRollQuat.setFromAxisAngle(AXIS_Z, totalTorsoRollRad);
        this.tmpBaseTorsoQuat.premultiply(this.tmpTorsoRollQuat);
      }

      this.tmpTorsoRight.set(1, 0, 0).applyQuaternion(this.tmpBaseTorsoQuat);
      this.tmpTorsoDir.set(0, 1, 0).applyQuaternion(this.tmpBaseTorsoQuat);
      this.tmpTorsoAnt.set(0, 0, 1).applyQuaternion(this.tmpBaseTorsoQuat);

      this.vShoulderCenter
        .copy(this.vHipCenter)
        .addScaledVector(this.tmpTorsoDir, torsoLen);

      this.tmpCollarSocket
        .copy(this.vHipCenter)
        .addScaledVector(this.tmpTorsoDir, scaledTorsoLen * 0.97)
        .addScaledVector(this.tmpTorsoAnt, 0.036 * girthScale);

      const headPitchCos = Math.cos(effectiveHeadPitch);
      const headPitchSin = Math.sin(effectiveHeadPitch);
      this.tmpHeadOffset.set(
        0,
        (effectiveNeckUp * headPitchCos - effectiveNeckFwd * headPitchSin) * headScale,
        (effectiveNeckUp * headPitchSin + effectiveNeckFwd * headPitchCos) * headScale
      );
      if (Math.abs(cornerTorsoCounterRollRad) > 0.0002) {
        this.tmpPelvisRollQuat.setFromAxisAngle(AXIS_Z, cornerTorsoCounterRollRad);
        this.tmpHeadOffset.applyQuaternion(this.tmpPelvisRollQuat);
      }
      this.vHeadCenter.copy(this.tmpCollarSocket).add(this.tmpHeadOffset);

      // Expose smoothed world-space helmet-crown anchor (+0.185m * headScale above head center)
      this.tmpHeadAnchor
        .set(this.vHeadCenter.x, this.vHeadCenter.y + 0.185 * headScale, this.vHeadCenter.z)
        .applyMatrix4(this.tmpRiderRootMat);
      const anchor = this.headAnchors[i];
      anchor.rider = rider;
      anchor.x = this.tmpHeadAnchor.x + rootPosX;
      anchor.y = this.tmpHeadAnchor.y + rootPosY;
      anchor.z = this.tmpHeadAnchor.z + rootPosZ;

      // Apply damped cobble absorption to visual rider root matrix (after steady HUD anchor)
      if (hasRattle) {
        this.tmpRootPos.set(
          riderGroundX + this.tmpUpAxis.x * rattleRiderLift,
          riderGroundY + this.tmpUpAxis.y * rattleRiderLift,
          riderGroundZ + this.tmpUpAxis.z * rattleRiderLift
        );
        const riderRoll = bodySwayAngle + rattleRoll * 0.45;
        this.tmpQuatB.copy(this.tmpRootQuat);
        if (Math.abs(riderRoll) > 0.0005) {
          this.tmpRockQuat.setFromAxisAngle(AXIS_Z, riderRoll);
          this.tmpQuatB.multiply(this.tmpRockQuat);
        }
        if (Math.abs(rattlePitch) > 0.0005) {
          this.tmpPitchQuat.setFromAxisAngle(AXIS_X, rattlePitch * 0.35);
          this.tmpQuatB.multiply(this.tmpPitchQuat);
        }
        this.tmpRiderRootMat.compose(this.tmpRootPos, this.tmpQuatB, this.tmpRootScale);
      }

      const relRattleBikeY = rattleBikeLift - rattleRiderLift;

      // 6. Core Posture Geometry (Pelvis, Torso + Chest Band, Head + Helmet + Sunglasses)
      const upperSlot = upperCount++;
      if (colorHash !== this.upperSlotHashes[upperSlot]) {
        this.upperSlotHashes[upperSlot] = colorHash;
        upperColorsDirty = true;

        const uc3 = upperSlot * 3;
        this.torsoAccentColors[uc3] = this.kitColors.accent.r;
        this.torsoAccentColors[uc3 + 1] = this.kitColors.accent.g;
        this.torsoAccentColors[uc3 + 2] = this.kitColors.accent.b;

        this.headHelmetColors[uc3] = this.kitColors.helmet.r;
        this.headHelmetColors[uc3 + 1] = this.kitColors.helmet.g;
        this.headHelmetColors[uc3 + 2] = this.kitColors.helmet.b;

        this.pelvisMesh.setColorAt(upperSlot, this.kitColors.bib);
        this.torsoMesh.setColorAt(upperSlot, this.kitColors.jersey);
        this.headMesh.setColorAt(upperSlot, this.kitColors.skin);
      }

      const torsoLeanFromVertical = Math.acos(clamp(this.tmpDir.y, -1, 1));
      const pelvisLeanRad = torsoLeanFromVertical * 0.70;
      const sinPelvisLean = Math.sin(pelvisLeanRad);
      const cosPelvisLean = Math.cos(pelvisLeanRad);
      const torsoHorizLen = Math.hypot(this.tmpDir.x, this.tmpDir.z);
      if (torsoHorizLen > 1e-5) {
        const invHoriz = sinPelvisLean / torsoHorizLen;
        this.tmpPosB.set(this.tmpDir.x * invHoriz, cosPelvisLean, this.tmpDir.z * invHoriz);
      } else {
        this.tmpPosB.set(0, 1, 0);
      }
      this.tmpQuatB.setFromUnitVectors(UP_Y, this.tmpPosB);
      if (Math.abs(cornerTorsoCounterRollRad) > 0.0002) {
        this.tmpPelvisRollQuat.setFromAxisAngle(AXIS_Z, cornerTorsoCounterRollRad * 0.40);
        this.tmpQuatB.premultiply(this.tmpPelvisRollQuat);
        this.tmpPosB.set(0, 1, 0).applyQuaternion(this.tmpQuatB);
      }

      const torsoWaistPivotDist = 0.132 * torsoLen;
      const pelvisWaistPivotY = 0.066 * heightScale;
      this.tmpPosA.set(
        this.vHipCenter.x + this.tmpTorsoDir.x * torsoWaistPivotDist - this.tmpPosB.x * pelvisWaistPivotY,
        this.vHipCenter.y + this.tmpTorsoDir.y * torsoWaistPivotDist - this.tmpPosB.y * pelvisWaistPivotY,
        this.vHipCenter.z + this.tmpTorsoDir.z * torsoWaistPivotDist - this.tmpPosB.z * pelvisWaistPivotY
      );
      this.tmpScale.set(girthScale, heightScale, girthScale);
      this.tmpLocalMat.compose(this.tmpPosA, this.tmpQuatB, this.tmpScale);
      this.tmpWorldMat.multiplyMatrices(this.tmpRiderRootMat, this.tmpLocalMat);
      this.pelvisMesh.setMatrixAt(upperSlot, this.tmpWorldMat);

      // Consolidated Torso / Primary Jersey + Secondary Accent Band
      this.tmpScale.set(girthScale, torsoLen, girthScale);
      this.tmpLocalMat.compose(this.vHipCenter, this.tmpBaseTorsoQuat, this.tmpScale);
      this.tmpWorldMat.multiplyMatrices(this.tmpRiderRootMat, this.tmpLocalMat);
      this.torsoMesh.setMatrixAt(upperSlot, this.tmpWorldMat);

      if (!isSilhouetteLod) {
        const jerseySlot = jerseyBackCount++;
        this.jerseyBackMesh.setMatrixAt(jerseySlot, this.tmpWorldMat);
        const tileUv = this.jerseyBackAtlas.getTileOffset(rider.id);
        const uvIdx = jerseySlot * 2;
        if (
          this.lastJerseyAtlasOffsets[uvIdx] !== tileUv.u ||
          this.lastJerseyAtlasOffsets[uvIdx + 1] !== tileUv.v
        ) {
          this.jerseyAtlasOffsets[uvIdx] = tileUv.u;
          this.jerseyAtlasOffsets[uvIdx + 1] = tileUv.v;
          this.lastJerseyAtlasOffsets[uvIdx] = tileUv.u;
          this.lastJerseyAtlasOffsets[uvIdx + 1] = tileUv.v;
          atlasOffsetsDirty = true;
        }
      }

      // Consolidated Head + Neck + Vented Aero Helmet + Sunglasses + Chin Strap
      let targetHeadDipRad = 0;
      let targetHeadYawRad = 0;
      const idleGlanceScale = 1 - tuckW;
      if (detailLevel === 2 && idleGlanceScale > 0.01) {
        const effortDipStrength = clamp((smoothEffort - 0.72) / 0.45, 0, 1);
        if (effortDipStrength > 0.01) {
          const dipWave = Math.sin(this.pulseClockSec * 0.43 + state.headDipPhase);
          const dipEnv = Math.max(0, Math.sin(this.pulseClockSec * 0.19 + state.headDipPhase * 1.3));
          if (dipWave > 0.35 && dipEnv > 0.01) {
            targetHeadDipRad =
              ((dipWave - 0.35) / 0.65) * dipEnv * effortDipStrength * EFFORT_HEAD_DIP_MAX_RAD * idleGlanceScale;
          }
        }

        if (state.activePoseState === 'easy' || sitUpBlend > 0.01) {
          const glanceWave = Math.sin(this.pulseClockSec * 0.62 + state.headGlancePhase);
          const glanceEnv = Math.max(0, Math.sin(this.pulseClockSec * 0.23 + state.headGlancePhase * 1.7));
          targetHeadYawRad += glanceWave * glanceEnv * EASY_HEAD_GLANCE_MAX_RAD * idleGlanceScale;
        } else {
          const checkWave = Math.sin(this.pulseClockSec * 0.52 + state.headGlancePhase);
          const checkEnv = Math.max(0, Math.sin(this.pulseClockSec * 0.17 + state.headGlancePhase * 2.1) - 0.35) / 0.65;
          targetHeadYawRad += checkWave * checkEnv * ACTIVE_HEAD_GLANCE_MAX_RAD * idleGlanceScale;
        }

        if (Math.abs(state.laneVelMps) > 0.12) {
          targetHeadYawRad +=
            clamp(-state.laneVelMps * 0.22, -LANE_HEAD_GLANCE_MAX_RAD, LANE_HEAD_GLANCE_MAX_RAD) *
            idleGlanceScale;
        }
      } else if (
        detailLevel === 1 &&
        idleGlanceScale > 0.01 &&
        (state.activePoseState === 'easy' || sitUpBlend > 0.01)
      ) {
        const glanceWave = Math.sin(this.pulseClockSec * 0.62 + state.headGlancePhase);
        const glanceEnv = Math.max(0, Math.sin(this.pulseClockSec * 0.23 + state.headGlancePhase * 1.7));
        targetHeadYawRad = glanceWave * glanceEnv * EASY_HEAD_GLANCE_MAX_RAD * idleGlanceScale;
      }

      const coastW = state.cornerCoastWeight;
      const coastDir = state.cornerCoastDir;
      if ((tuckW > 0.001 || coastW > 0.001) && cornerDetail.headYawScale > 0) {
        let cornerHeadYawRad = 0;
        if (tuckW > 0.001 && cornerTurnDir !== 0) {
          const leanSeverity = clamp(Math.abs(state.currentLean) / MAX_CORNER_LEAN_RAD, 0.35, 1.0);
          const cornerYawMag =
            CORNER_HEAD_YAW_MIN_RAD + (CORNER_HEAD_YAW_MAX_RAD - CORNER_HEAD_YAW_MIN_RAD) * leanSeverity;
          cornerHeadYawRad += -cornerTurnDir * cornerYawMag * tuckW;
        }
        const residualCoastW = coastW * (1 - tuckW);
        if (residualCoastW > 0.001 && coastDir !== 0) {
          const coastSeverity = clamp(
            (Math.abs(state.currentLean) - CORNER_COAST_EXIT_LEAN_RAD) /
              Math.max(1e-4, CORNER_TUCK_ENTER_LEAN_RAD - CORNER_COAST_EXIT_LEAN_RAD),
            0,
            1
          );
          const coastYawMag =
            CORNER_COAST_HEAD_YAW_MIN_RAD +
            (CORNER_COAST_HEAD_YAW_MAX_RAD - CORNER_COAST_HEAD_YAW_MIN_RAD) * coastSeverity;
          cornerHeadYawRad += -coastDir * coastYawMag * residualCoastW;
        }
        targetHeadYawRad += cornerHeadYawRad * cornerDetail.headYawScale;
      }

      if (safeDt > 0) {
        const headRate = tuckW > 0.05 || coastW > 0.05 ? 8.5 : 5.0;
        const headMotionAlpha = 1 - Math.exp(-headRate * safeDt);
        state.smoothHeadDipRad += (targetHeadDipRad - state.smoothHeadDipRad) * headMotionAlpha;
        state.smoothHeadYawRad += (targetHeadYawRad - state.smoothHeadYawRad) * headMotionAlpha;
      } else if (detailLevel < 2) {
        state.smoothHeadDipRad = 0;
        state.smoothHeadYawRad = targetHeadYawRad;
      }

      const finalHeadPitch = effectiveHeadPitch + state.smoothHeadDipRad;
      this.tmpQuat.setFromAxisAngle(AXIS_X, finalHeadPitch);
      if (Math.abs(state.smoothHeadYawRad) > 0.001) {
        this.tmpHeadYawQuat.setFromAxisAngle(AXIS_Y, state.smoothHeadYawRad);
        this.tmpQuat.premultiply(this.tmpHeadYawQuat);
      }
      const cornerHeadCounterRollRad =
        -CORNER_HEAD_COUNTER_ROLL_RATIO * state.currentLean * tuckW * cornerDetail.headCounterRollScale;
      const headCounterRoll =
        -(bodySwayAngle + cadenceTorsoRollRad * 0.7) + cornerHeadCounterRollRad;
      if (Math.abs(headCounterRoll) > 0.0005) {
        this.tmpHeadRollQuat.setFromAxisAngle(AXIS_Z, headCounterRoll);
        this.tmpQuat.premultiply(this.tmpHeadRollQuat);
      }
      this.tmpScale.set(headScale, headScale, headScale);
      this.tmpLocalMat.compose(this.vHeadCenter, this.tmpQuat, this.tmpScale);
      this.tmpWorldMat.multiplyMatrices(this.tmpRiderRootMat, this.tmpLocalMat);
      this.headMesh.setMatrixAt(upperSlot, this.tmpWorldMat);

      // Tier 2 (Far Helicopter Silhouette LOD > 180m): keep bike + wheel rims + pelvis + torso + head
      if (isSilhouetteLod) {
        continue;
      }

      // 7. Synchronized 180°-Opposed Spinning Crankset (1x per detail rider, invariant 175mm crank)
      const detailSlot = detailCount++;
      const limbBaseSlot = detailSlot * 2;
      this.tmpPosA.set(0, BB_Y, BB_Z);
      this.tmpQuat.setFromAxisAngle(AXIS_X, effectivePedalPhase);
      this.tmpScale.set(1, 1, 1);
      this.tmpLocalMat.compose(this.tmpPosA, this.tmpQuat, this.tmpScale);
      this.tmpWorldMat.multiplyMatrices(this.tmpBikeRootMat, this.tmpLocalMat);
      this.cranksetMesh.setMatrixAt(detailSlot, this.tmpWorldMat);

      if (colorHash !== this.detailSlotHashes[detailSlot]) {
        this.detailSlotHashes[detailSlot] = colorHash;
        detailColorsDirty = true;

        const ls0 = limbBaseSlot;
        const ls1 = limbBaseSlot + 1;
        this.upperArmMesh.setColorAt(ls0, this.kitColors.sleeve);
        this.upperArmMesh.setColorAt(ls1, this.kitColors.sleeve);
        this.forearmMesh.setColorAt(ls0, this.kitColors.skin);
        this.forearmMesh.setColorAt(ls1, this.kitColors.skin);
        this.thighMesh.setColorAt(ls0, this.kitColors.bib);
        this.thighMesh.setColorAt(ls1, this.kitColors.bib);
        this.calfMesh.setColorAt(ls0, this.kitColors.skin);
        this.calfMesh.setColorAt(ls1, this.kitColors.skin);
        this.sockShoeMesh.setColorAt(ls0, this.kitColors.sock);
        this.sockShoeMesh.setColorAt(ls1, this.kitColors.sock);

        const cs0 = ls0 * 3;
        const cs1 = ls1 * 3;
        this.calfSockColors[cs0] = this.kitColors.sock.r;
        this.calfSockColors[cs0 + 1] = this.kitColors.sock.g;
        this.calfSockColors[cs0 + 2] = this.kitColors.sock.b;
        this.calfSockColors[cs1] = this.kitColors.sock.r;
        this.calfSockColors[cs1 + 1] = this.kitColors.sock.g;
        this.calfSockColors[cs1 + 2] = this.kitColors.sock.b;
      }

      // 9. Articulated Left (+1) and Right (-1) Limbs:
      //    Tier 0 (<= 110m): Full analytical 2-bone IK + corner flare + dynamic ankling
      //    Tier 1 (110m–180m): Fast simplified closed-form limb placement (continuous crank motion, zero IK overhead)
      const relBikeRock = bikeRockAngle - bodySwayAngle;
      const cosRelBikeRock = Math.cos(relBikeRock);
      const sinRelBikeRock = Math.sin(relBikeRock);
      this.vLegLateralAxis.set(-cosRelBikeRock, -sinRelBikeRock, 0);

      const brakeHandX = pose.handAnchorX + (BRAKE_HAND_X - pose.handAnchorX) * brakePoseW;
      const brakeHandY = pose.handAnchorY + (BRAKE_HAND_Y - pose.handAnchorY) * brakePoseW;
      const brakeHandZ = pose.handAnchorZ + (BRAKE_HAND_Z - pose.handAnchorZ) * brakePoseW;
      const handX = brakeHandX + (CORNER_DROPS_HAND_X - brakeHandX) * tuckW;
      const handY = brakeHandY + (CORNER_DROPS_HAND_Y - brakeHandY) * tuckW;
      const handZ = brakeHandZ + (CORNER_DROPS_HAND_Z - brakeHandZ) * tuckW;
      const baseGripX = clamp(handX, 0.125, 0.21);
      const baseGripY = clamp(handY, 0.74, 0.96);
      const baseGripZ = clamp(handZ, 0.42, 0.565);
      const scaledHandY = BB_Y + (baseGripY - BB_Y) * frameHeightScale;
      const scaledHandZ = BB_Z + (baseGripZ - BB_Z) * frameReachScale;
      const barRockX = -Math.sin(relBikeRock) * scaledHandY;
      const levelFootBlend = state.crankCapture.levelFootBlend;

      const scaledThighLen = THIGH_LEN_M * heightScale;
      const scaledCalfLen = CALF_LEN_M * heightScale;
      const scaledUpperArmLen = UPPER_ARM_LEN_M * heightScale;
      const scaledForearmLen = FOREARM_LEN_M * heightScale;

      if (isMidLod) {
        // Tier-1 fast mid-distance limb placement (110m–180m): skips 2-bone IK, micro-sway, and sit-up gestures
        const avgLegLen = 0.5 * (scaledThighLen + scaledCalfLen);
        const avgLegLenSq = avgLegLen * avgLegLen;
        const ballZ = BIKE_SHOE_BALL_Z_M * shoeLengthScale;

        for (let s = 0; s < 2; s++) {
          const side = s === 0 ? 1 : -1;
          const limbSlot = limbBaseSlot + s;
          const legPhase = s === 0 ? effectivePedalPhase + Math.PI : effectivePedalPhase;

          this.vHip.set(
            this.vHipCenter.x + side * 0.105 * girthScale,
            this.vHipCenter.y - 0.03 * heightScale,
            this.vHipCenter.z + HIP_SOCKET_FWD_OFFSET_M * heightScale
          );

          const pedalZ = BB_Z + CRANK_LEN_M * Math.sin(legPhase);
          const pedalY = BB_Y + CRANK_LEN_M * Math.cos(legPhase) + relRattleBikeY;
          const pedalX = side * 0.115 - Math.sin(relBikeRock) * pedalY;

          const levelTargetPitch = side === 1 ? 10 * DEG_TO_RAD : 4 * DEG_TO_RAD;
          const footPitch = ANKLING_BASE_RAD + (levelTargetPitch - ANKLING_BASE_RAD) * levelFootBlend;
          const cosFp = Math.cos(footPitch);
          const sinFp = Math.sin(footPitch);
          this.vAnkle.set(
            pedalX,
            pedalY + BIKE_SHOE_SOLE_DROP_Y_M * cosFp + ballZ * sinFp,
            pedalZ + BIKE_SHOE_SOLE_DROP_Y_M * sinFp - ballZ * cosFp
          );

          // Closed-form midpoint + forward sagitta knee (within ~1-2cm of 2-bone IK, <0.1px at 110m)
          const dxLeg = this.vAnkle.x - this.vHip.x;
          const dyLeg = this.vAnkle.y - this.vHip.y;
          const dzLeg = this.vAnkle.z - this.vHip.z;
          const halfDistSq = 0.25 * (dxLeg * dxLeg + dyLeg * dyLeg + dzLeg * dzLeg);
          const kneeSagitta = Math.sqrt(Math.max(0.0025, avgLegLenSq - halfDistSq));
          this.vKnee.set(
            0.5 * (this.vHip.x + this.vAnkle.x),
            0.5 * (this.vHip.y + this.vAnkle.y) + kneeSagitta * 0.12,
            0.5 * (this.vHip.z + this.vAnkle.z) + kneeSagitta
          );

          orientLimbSegment(
            this.thighMesh,
            this.vHip,
            this.vKnee,
            this.vLegLateralAxis,
            limbSlot,
            this.tmpRiderRootMat,
            thighGirthScale
          );
          orientLimbSegment(
            this.calfMesh,
            this.vKnee,
            this.vAnkle,
            this.vLegLateralAxis,
            limbSlot,
            this.tmpRiderRootMat,
            girthScale
          );

          this.tmpQuat.setFromAxisAngle(AXIS_X, footPitch);
          this.tmpScale.set(1, 1, shoeLengthScale);
          this.tmpLocalMat.compose(this.vAnkle, this.tmpQuat, this.tmpScale);
          this.tmpWorldMat.multiplyMatrices(this.tmpRiderRootMat, this.tmpLocalMat);
          this.sockShoeMesh.setMatrixAt(limbSlot, this.tmpWorldMat);

          // Fast mid-LOD arm bend from shoulder to scaled handlebar anchor
          const sxLocal = side * 0.144 * armGirthScale;
          const syLocal = 0.825 * torsoLen;
          this.vShoulder.set(
            this.vHipCenter.x + this.tmpTorsoRight.x * sxLocal + this.tmpTorsoDir.x * syLocal,
            this.vHipCenter.y + this.tmpTorsoRight.y * sxLocal + this.tmpTorsoDir.y * syLocal,
            this.vHipCenter.z + this.tmpTorsoRight.z * sxLocal + this.tmpTorsoDir.z * syLocal
          );
          this.vHand.set(side * baseGripX + barRockX, scaledHandY + relRattleBikeY, scaledHandZ);
          this.vElbow.set(
            0.5 * (this.vShoulder.x + this.vHand.x) + side * 0.025 * heightScale,
            0.5 * (this.vShoulder.y + this.vHand.y) - 0.055 * heightScale,
            0.5 * (this.vShoulder.z + this.vHand.z) - 0.055 * heightScale
          );
          this.vArmPlaneNormal.set(-side, 0, 0);

          orientLimbSegment(
            this.upperArmMesh,
            this.vShoulder,
            this.vElbow,
            this.vArmPlaneNormal,
            limbSlot,
            this.tmpRiderRootMat,
            armGirthScale
          );
          orientLimbSegment(
            this.forearmMesh,
            this.vElbow,
            this.vHand,
            this.vArmPlaneNormal,
            limbSlot,
            this.tmpRiderRootMat,
            armGirthScale
          );
        }
      } else {
        // Tier-0 Full 2-Bone Analytical IK (0m–110m or focus rider)
        const shouldSolveIk =
          !useCulling ||
          isFocusRider ||
          !state.ikCacheValid ||
          (detailLevel === 2
            ? ikUpdateStride <= 1 || (i % ikUpdateStride) === (this.frameCounter % ikUpdateStride)
            : detailLevel === 1
              ? distantIkStride <= 1 || camDistSq <= 35 * 35 || (i % 2) === (this.frameCounter % 2)
              : distantIkStride <= 1 || (i % distantIkStride) === (this.frameCounter % distantIkStride));

        const shoulderPump =
          detailLevel === 0 ? 0 : pose.shoulderPumpAmpM * heightScale * cadenceActiveBlend * sinPedal;
        const shoulderYawRad =
          -cornerTurnDir * CORNER_SHOULDER_YAW_RAD * tuckW * cornerDetail.shoulderAsymScale;
        const cosShoulderYaw = Math.cos(shoulderYawRad);
        const sinShoulderYaw = Math.sin(shoulderYawRad);
        const ikBuf = state.ikCache;

        for (let s = 0; s < 2; s++) {
          const side = s === 0 ? 1 : -1;
          const limbSlot = limbBaseSlot + s;
          const baseOff = s * 19;
          const isOutsideLeg = cornerTurnDir !== 0 && side === cornerTurnDir;
          const isInsideLeg = cornerTurnDir !== 0 && side === -cornerTurnDir;
          let footPitch: number;

          const cornerPoleTuck = 1 - 0.85 * tuckW;
          const sitUpArmW = side === -1 ? sitUpBlend : 0;
          const poleBikeX =
            side * (ARM_IK_POLE_X * cornerPoleTuck + 0.34 * sitUpArmW);
          const poleBikeY = ARM_IK_POLE_Y + (0.25 - ARM_IK_POLE_Y) * sitUpArmW;
          const poleBikeZ = ARM_IK_POLE_Z + (-1.0 - ARM_IK_POLE_Z) * sitUpArmW;
          this.vArmPole.set(
            poleBikeX * cosRelBikeRock - poleBikeY * sinRelBikeRock,
            poleBikeX * sinRelBikeRock + poleBikeY * cosRelBikeRock,
            poleBikeZ
          );

          if (shouldSolveIk) {
            const legPhase = s === 0 ? effectivePedalPhase + Math.PI : effectivePedalPhase;

            this.vHip.set(
              this.vHipCenter.x + side * 0.105 * girthScale,
              this.vHipCenter.y - 0.03 * heightScale,
              this.vHipCenter.z + HIP_SOCKET_FWD_OFFSET_M * heightScale
            );

            const pedalZ = BB_Z + CRANK_LEN_M * Math.sin(legPhase);
            const pedalY = BB_Y + CRANK_LEN_M * Math.cos(legPhase) + relRattleBikeY;
            const pedalX = side * 0.115 - Math.sin(relBikeRock) * pedalY;

            // Smoothly blend ankling pitch into horizontal level-crank pitch (zero 1-frame superTuck ankle pop)
            const baseAnkling =
              detailLevel >= 1 ? computeDynamicAnklingRad(legPhase) : ANKLING_BASE_RAD;
            const levelTargetPitch = side === 1 ? 10 * DEG_TO_RAD : 4 * DEG_TO_RAD;
            footPitch = baseAnkling + (levelTargetPitch - baseAnkling) * levelFootBlend;

            if (isOutsideLeg && tuckW > 0.001 && cornerDetail.heelDropScale > 0) {
              footPitch +=
                (CORNER_OUTSIDE_HEEL_DROP_RAD - footPitch) * (tuckW * cornerDetail.heelDropScale);
            }

            const cosFp = Math.cos(footPitch);
            const sinFp = Math.sin(footPitch);
            const ballZ = BIKE_SHOE_BALL_Z_M * shoeLengthScale;
            this.vAnkle.set(
              pedalX,
              pedalY + BIKE_SHOE_SOLE_DROP_Y_M * cosFp + ballZ * sinFp,
              pedalZ + BIKE_SHOE_SOLE_DROP_Y_M * sinFp - ballZ * cosFp
            );

            const kneeApexFlareM =
              isInsideLeg && tuckW > 0.001 && cornerDetail.kneeFlareScale > 0
                ? CORNER_INSIDE_KNEE_FLARE_M * tuckW * cornerDetail.kneeFlareScale
                : 0;
            solveLegTwoBoneIK(
              this.vHip,
              this.vAnkle,
              side,
              scaledThighLen,
              scaledCalfLen,
              kneeApexFlareM,
              this.vKnee
            );

            const elbowFlexDropY =
              detailLevel === 2
                ? -side * pose.elbowFlexAmpM * 0.4 * cadenceActiveBlend * effortRollScale * sinPedal
                : 0;
            const sidePumpY = side * shoulderPump + elbowFlexDropY;
            const sidePumpZ = -side * shoulderPump * 0.35;
            const baseSx = side * 0.144 * armGirthScale;
            const sxLocal = baseSx * cosShoulderYaw;
            const syLocal = 0.825 * torsoLen - baseSx * sinShoulderYaw;
            const szLocal = 0.002 * girthScale;
            this.vShoulder.set(
              this.vHipCenter.x +
                this.tmpTorsoRight.x * sxLocal +
                this.tmpTorsoDir.x * syLocal +
                this.tmpTorsoAnt.x * szLocal,
              this.vHipCenter.y +
                this.tmpTorsoRight.y * sxLocal +
                this.tmpTorsoDir.y * syLocal +
                this.tmpTorsoAnt.y * szLocal +
                sidePumpY,
              this.vHipCenter.z +
                this.tmpTorsoRight.z * sxLocal +
                this.tmpTorsoDir.z * syLocal +
                this.tmpTorsoAnt.z * szLocal +
                sidePumpZ
            );

            let targetHandX = side * baseGripX + barRockX;
            let targetHandY = scaledHandY + relRattleBikeY;
            let targetHandZ = scaledHandZ - (side === 1 ? 0.025 * sitUpBlend : 0);

            if (side === -1 && sitUpBlend > 0.001) {
              const hipHandX = this.vHipCenter.x - 0.19 * girthScale;
              const hipHandY = this.vHipCenter.y + 0.085 * heightScale;
              const hipHandZ = this.vHipCenter.z - 0.01 * girthScale;
              targetHandX += (hipHandX - targetHandX) * sitUpBlend;
              targetHandY += (hipHandY - targetHandY) * sitUpBlend;
              targetHandZ += (hipHandZ - targetHandZ) * sitUpBlend;
            }

            this.vHand.set(targetHandX, targetHandY, targetHandZ);
            solveArmTwoBoneIK(
              this.vShoulder,
              this.vHand,
              this.vArmPole,
              scaledUpperArmLen,
              scaledForearmLen,
              this.vElbow
            );

            ikBuf[baseOff] = this.vHip.x;
            ikBuf[baseOff + 1] = this.vHip.y;
            ikBuf[baseOff + 2] = this.vHip.z;
            ikBuf[baseOff + 3] = this.vKnee.x;
            ikBuf[baseOff + 4] = this.vKnee.y;
            ikBuf[baseOff + 5] = this.vKnee.z;
            ikBuf[baseOff + 6] = this.vAnkle.x;
            ikBuf[baseOff + 7] = this.vAnkle.y;
            ikBuf[baseOff + 8] = this.vAnkle.z;
            ikBuf[baseOff + 9] = this.vShoulder.x;
            ikBuf[baseOff + 10] = this.vShoulder.y;
            ikBuf[baseOff + 11] = this.vShoulder.z;
            ikBuf[baseOff + 12] = this.vElbow.x;
            ikBuf[baseOff + 13] = this.vElbow.y;
            ikBuf[baseOff + 14] = this.vElbow.z;
            ikBuf[baseOff + 15] = this.vHand.x;
            ikBuf[baseOff + 16] = this.vHand.y;
            ikBuf[baseOff + 17] = this.vHand.z;
            ikBuf[baseOff + 18] = footPitch;
          } else {
            this.vHip.set(ikBuf[baseOff], ikBuf[baseOff + 1], ikBuf[baseOff + 2]);
            this.vKnee.set(ikBuf[baseOff + 3], ikBuf[baseOff + 4], ikBuf[baseOff + 5]);
            this.vAnkle.set(ikBuf[baseOff + 6], ikBuf[baseOff + 7], ikBuf[baseOff + 8]);
            this.vShoulder.set(ikBuf[baseOff + 9], ikBuf[baseOff + 10], ikBuf[baseOff + 11]);
            this.vElbow.set(ikBuf[baseOff + 12], ikBuf[baseOff + 13], ikBuf[baseOff + 14]);
            this.vHand.set(ikBuf[baseOff + 15], ikBuf[baseOff + 16], ikBuf[baseOff + 17]);
            footPitch = ikBuf[baseOff + 18];
          }

          orientLimbSegment(
            this.thighMesh,
            this.vHip,
            this.vKnee,
            this.vLegLateralAxis,
            limbSlot,
            this.tmpRiderRootMat,
            thighGirthScale
          );

          orientLimbSegment(
            this.calfMesh,
            this.vKnee,
            this.vAnkle,
            this.vLegLateralAxis,
            limbSlot,
            this.tmpRiderRootMat,
            girthScale
          );

          this.tmpQuat.setFromAxisAngle(AXIS_X, footPitch);
          this.tmpScale.set(1, 1, shoeLengthScale);
          this.tmpLocalMat.compose(this.vAnkle, this.tmpQuat, this.tmpScale);
          this.tmpWorldMat.multiplyMatrices(this.tmpRiderRootMat, this.tmpLocalMat);
          this.sockShoeMesh.setMatrixAt(limbSlot, this.tmpWorldMat);

          computeArmPlaneNormal(
            this.vShoulder,
            this.vElbow,
            this.vHand,
            this.vArmPole,
            this.vArmPlaneNormal
          );

          orientLimbSegment(
            this.upperArmMesh,
            this.vShoulder,
            this.vElbow,
            this.vArmPlaneNormal,
            limbSlot,
            this.tmpRiderRootMat,
            armGirthScale
          );

          orientLimbSegment(
            this.forearmMesh,
            this.vElbow,
            this.vHand,
            this.vArmPlaneNormal,
            limbSlot,
            this.tmpRiderRootMat,
            armGirthScale
          );
        }

        if (shouldSolveIk) {
          state.ikCacheValid = true;
        }
      }
    }

    // Hide any trailing previously active tire contact shadow slots cleanly
    const clearedTrailingTireShadows = this.prevTireShadowCount > tireShadowCount;
    for (let s = tireShadowCount; s < this.prevTireShadowCount; s++) {
      this.tireContactShadowMesh.setMatrixAt(s, this.zeroScaleMat);
    }
    this.prevTireShadowCount = tireShadowCount;

    // Apply compact visible counts across all 15 InstancedMeshes (frustumCulled remains false)
    this.shadowMesh.count = shadowCount;
    this.tireContactShadowMesh.count = tireShadowCount;
    this.bikeFrameMesh.count = bikeCount;
    this.cranksetMesh.count = detailCount;
    this.wheelRimMesh.count = wheelRimCount;
    this.wheelSpokeBlurMesh.count = wheelSpokeCount;
    this.pelvisMesh.count = upperCount;
    this.torsoMesh.count = upperCount;
    this.jerseyBackMesh.count = jerseyBackCount;
    this.headMesh.count = upperCount;
    this.upperArmMesh.count = detailCount * 2;
    this.forearmMesh.count = detailCount * 2;
    this.thighMesh.count = detailCount * 2;
    this.calfMesh.count = detailCount * 2;
    this.sockShoeMesh.count = detailCount * 2;

    this.dustEmittersView.count = dustEmitterCount;

    this.markBuffersDirty(
      bikeColorsDirty,
      upperColorsDirty,
      detailColorsDirty,
      atlasOffsetsDirty,
      wheelBlurDirty,
      clearedTrailingTireShadows
    );

    if (timingsOut) {
      timingsOut.pelotonMs = performance.now() - tPelotonStart;
      timingsOut.visibleCount = visibleCount;
      timingsOut.tier0Count = tier0Count;
      timingsOut.tier1Count = tier1Count;
      timingsOut.tier2Count = tier2Count;
    }
  }

  public dispose(): void {
    this.shadowMesh.count = 0;
    this.tireContactShadowMesh.count = 0;
    this.prevTireShadowCount = 0;
    this.bikeFrameMesh.count = 0;
    this.cranksetMesh.count = 0;
    this.wheelRimMesh.count = 0;
    this.wheelSpokeBlurMesh.count = 0;
    this.pelvisMesh.count = 0;
    this.torsoMesh.count = 0;
    this.jerseyBackMesh.count = 0;
    this.headMesh.count = 0;
    this.upperArmMesh.count = 0;
    this.forearmMesh.count = 0;
    this.thighMesh.count = 0;
    this.calfMesh.count = 0;
    this.sockShoeMesh.count = 0;
    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].dispose();
    }
    for (let i = 0; i < this.textures.length; i++) {
      this.textures[i].dispose();
    }
    this.jerseyBackAtlas.dispose();
    this.riderStateMap.clear();
    this.packPositioning.reset();
  }

  /**
   * Resolves the rider's target riding style across 7 states (sprint, standingClimb, superTuck,
   * hardPull, drafting, easy, steady) using pre-filtered telemetry (`smoothPowerW`, `smoothGradePct`),
   * `0.85s`/`1.8s` superTuck entry/exit gating, `1.35s` global non-sprint dwell lock (immediate
   * preemption only for sprint), and smooth exponential blending with zero allocations.
   */
  private updateRiderPoseState(
    rider: RiderState,
    state: RiderVisualState,
    grade: number,
    speed: number,
    isNeutralized: boolean,
    dt: number
  ): void {
    const cp = Math.max(120, Number.isFinite(rider.criticalPower) ? rider.criticalPower : 300);
    const rawPower = Math.max(0, Number.isFinite(rider.power) ? rider.power : 0);
    const rawGradePct = grade * 100;

    const hasCadence = typeof rider.cadence === 'number' && Number.isFinite(rider.cadence);
    const rawCadence = hasCadence ? Math.max(0, rider.cadence) : 85;

    if (!state.telemetryInit) {
      state.smoothPowerW = rawPower;
      state.smoothGradePct = rawGradePct;
      state.smoothCadenceRpm = rawCadence;
      state.telemetryInit = true;
    } else {
      const telAlpha = 1 - Math.exp(-TELEMETRY_SMOOTH_RATE * dt);
      state.smoothPowerW += (rawPower - state.smoothPowerW) * telAlpha;
      state.smoothGradePct += (rawGradePct - state.smoothGradePct) * telAlpha;
      state.smoothCadenceRpm += (rawCadence - state.smoothCadenceRpm) * telAlpha;
    }

    const smoothGrade = state.smoothGradePct * 0.01;
    const smoothEffort = state.smoothPowerW / cp;
    const rawEffort = rawPower / cp;
    const cadence = state.smoothCadenceRpm;
    const curState = state.activePoseState;

    // Update standing-climb eligibility against smoothed grade & cadence so 1-frame flickers
    // or steep-grade aero posture flags never override seated high-cadence climbing (~80+ RPM).
    if (rider.isPlayer) {
      if (hasCadence) {
        if (state.standingClimbActive) {
          if (smoothGrade < 0.025 || cadence >= 79 || cadence <= 18) {
            state.standingClimbActive = false;
          }
        } else if (smoothGrade > 0.03 && cadence > 20 && cadence < 75) {
          state.standingClimbActive = true;
        }
      } else {
        // Fallback only when no cadence telemetry exists at all
        if (state.standingClimbActive) {
          if (smoothGrade < 0.025 || rider.posture !== 'standing') {
            state.standingClimbActive = false;
          }
        } else if (rider.posture === 'standing' && smoothGrade > 0.028) {
          state.standingClimbActive = true;
        }
      }
    } else {
      if (smoothGrade >= 0.04 && cadence > 20) {
        state.aiStandTimerSec -= dt;
        if (state.aiStandTimerSec <= 0) {
          const steepFactor = clamp((smoothGrade - 0.04) / 0.06, 0, 1);
          const seedRoll = ((state.riderSeed ^ Math.imul(Math.floor(this.pulseClockSec * 10), 2654435761)) >>> 0) / 4294967296;
          if (state.standingClimbActive) {
            state.standingClimbActive = false;
            // Seated recovery bout: shorter on steeper climbs (8–22s)
            state.aiStandTimerSec = 20 - steepFactor * 10 + seedRoll * 6;
          } else {
            // Higher probability & longer standing bouts (6–16s) on steeper gradients
            const standProb = 0.28 + steepFactor * 0.42;
            if (seedRoll < standProb) {
              state.standingClimbActive = true;
              state.aiStandTimerSec = 6 + (seedRoll / Math.max(0.01, standProb)) * (6 + steepFactor * 4);
            } else {
              state.aiStandTimerSec = 5 + seedRoll * 7;
            }
          }
        }
      } else if (smoothGrade < 0.032 || cadence <= 18) {
        state.standingClimbActive = false;
        state.aiStandTimerSec = Math.max(state.aiStandTimerSec, 2.0);
      }
    }

    const isGovernedInWheels = Boolean(rider.isBlockedPowerGoverned);

    // Priority 1: All-Out Sprinting (instant override — bypasses global dwell lock)
    const isSprinting =
      !isGovernedInWheels &&
      ((rider.sprintElapsedSeconds ?? 0) > 0 ||
        (Boolean(rider.contestingBannerId) && speed > 13.0 && rawEffort > 1.25) ||
        rawEffort > 1.65 ||
        (curState === 'sprint' && rawEffort > 1.40));

    // Tick global dwell timer down
    state.poseHoldTimerS = Math.max(0, state.poseHoldTimerS - dt);

    // Priority 2: Standing While Climbing
    const isStandingClimb = !isSprinting && state.standingClimbActive;

    // Priority 3: Super-Tuck (strictly pre-filtered gate: 0.85s continuous qualify, 1.8s minimum hold)
    const superTuckEnterCond =
      state.smoothGradePct <= -5.5 &&
      speed >= 14.5 &&
      (state.smoothPowerW <= 0.15 * cp || cadence < 20);
    let shouldExitSuperTuck = false;
    if (curState === 'superTuck') {
      state.superTuckCandidateTimerS = 0;
      shouldExitSuperTuck =
        state.smoothGradePct >= -3.6 ||
        speed < 13.0 ||
        state.smoothPowerW >= 0.35 * cp;
    } else if (!isSprinting && !isStandingClimb && superTuckEnterCond) {
      state.superTuckCandidateTimerS += dt;
    } else {
      state.superTuckCandidateTimerS = 0;
    }

    const isSuperTuck =
      !isSprinting &&
      !isStandingClimb &&
      (curState === 'superTuck'
        ? state.poseHoldTimerS > 0 || !shouldExitSuperTuck
        : state.superTuckCandidateTimerS >= SUPER_TUCK_ENTRY_DWELL_SEC);

    // Priority 4: Hard Pulling / Aero Threshold (evaluated against smoothed power)
    const isPullingOrAttacking =
      !isGovernedInWheels &&
      (rider.pacelinePhase === 'pulling' ||
        rider.targetRole === 'pull' ||
        rider.targetRole === 'attack' ||
        rider.targetRole === 'bridge' ||
        rider.targetRole === 'follow-attack' ||
        (rider.attackCommitTimer ?? 0) > 0 ||
        (rider.chaseCommitTimer ?? 0) > 0 ||
        (rider.groupPosition === 1 && smoothEffort >= 0.78 && !isNeutralized));
    const isHardPull =
      !isSprinting &&
      !isStandingClimb &&
      !isSuperTuck &&
      (isPullingOrAttacking ||
        (curState === 'hardPull' ? smoothEffort >= 0.80 : smoothEffort >= 0.88));

    // Priority 5: Super Easy / Recovery / Neutralized (very light recovery or neutralized cruise)
    const isEasyEffort = curState === 'easy' ? smoothEffort <= 0.44 : smoothEffort < 0.38;
    const isEasy =
      !isSprinting &&
      !isStandingClimb &&
      !isSuperTuck &&
      !isHardPull &&
      (isNeutralized || rider.targetRole === 'recover' || isEasyEffort);

    // Priority 6: Drafting / Sitting In (relaxed hoods on wheels)
    const isDrafting =
      !isSprinting &&
      !isStandingClimb &&
      !isSuperTuck &&
      !isHardPull &&
      !isEasy &&
      (isGovernedInWheels || (rider.draftBenefit ?? 0) >= 0.22 || rider.targetRole === 'draft');

    let desiredState: RiderPoseStateId = 'steady';
    if (isSprinting) desiredState = 'sprint';
    else if (isStandingClimb) desiredState = 'standingClimb';
    else if (isSuperTuck) desiredState = 'superTuck';
    else if (isHardPull) desiredState = 'hardPull';
    else if (isEasy) desiredState = 'easy';
    else if (isDrafting) desiredState = 'drafting';

    // Enforce global non-sprint 1.35s dwell lock (1.8s minimum hold for superTuck; sprint preempts at once)
    if (desiredState === 'sprint') {
      if (curState !== 'sprint') {
        state.activePoseState = 'sprint';
        state.superTuckCandidateTimerS = 0;
      }
      state.poseHoldTimerS = SPRINT_COMMIT_SEC;
    } else if (desiredState !== curState && state.poseHoldTimerS <= 0) {
      state.activePoseState = desiredState;
      state.poseHoldTimerS =
        desiredState === 'superTuck' ? SUPER_TUCK_HOLD_MIN_SEC : POSE_DWELL_MIN_SEC;
      if (desiredState === 'superTuck') {
        state.superTuckCandidateTimerS = 0;
      }
    }

    // Track Easy duration & casual sit-up right-hand-on-hip micro-gesture (~35% of riders)
    const canCasualSitUp =
      state.activePoseState === 'easy' &&
      Math.abs(smoothGrade) < 0.03 &&
      speed > 3.5 &&
      speed < 13.5;

    if (canCasualSitUp) {
      state.easyDurationSec += dt;
      const eligibleForGesture = state.riderSeed % 100 < 35;
      if (eligibleForGesture && state.easyDurationSec > EASY_GESTURE_DELAY_SEC) {
        if (state.casualSitUpTimerSec > 0) {
          state.casualSitUpTimerSec = Math.max(0, state.casualSitUpTimerSec - dt);
          if (state.casualSitUpTimerSec === 0) {
            state.casualSitUpCooldownSec = 9 + (state.riderSeed % 12);
          }
        } else {
          state.casualSitUpCooldownSec -= dt;
          if (state.casualSitUpCooldownSec <= 0) {
            // Sit tall with right hand on hip for 3–6 seconds
            state.casualSitUpTimerSec = 3.0 + ((state.riderSeed >>> 8) % 31) * 0.1;
          }
        }
      }
    } else {
      state.easyDurationSec = 0;
      state.casualSitUpTimerSec = 0;
    }

    const sitUpTarget = state.casualSitUpTimerSec > 0 ? 1 : 0;
    const sitUpAlpha = 1 - Math.exp(-3.6 * dt);
    state.casualSitUpBlend += (sitUpTarget - state.casualSitUpBlend) * sitUpAlpha;
    if (state.casualSitUpBlend < 0.0005 && sitUpTarget === 0) {
      state.casualSitUpBlend = 0;
    }

    // Smoothly damp continuous pose descriptor toward the active state's target (athletic hoods vs drops pull)
    if (state.activePoseState === 'hardPull' && rider.posture === 'drops' && speed > 9.5) {
      copyPoseDescriptorInPlace(this.tmpTargetPose, POSE_DESCRIPTORS.hardPull);
      this.tmpTargetPose.torsoPitchRad = 20.0 * DEG_TO_RAD;
      this.tmpTargetPose.headPitchOffsetRad = -0.13;
      this.tmpTargetPose.neckUpOffsetM = 0.084;
      this.tmpTargetPose.neckFwdOffsetM = 0.076;
      this.tmpTargetPose.handAnchorX = 0.195;
      this.tmpTargetPose.handAnchorY = 0.772;
      this.tmpTargetPose.handAnchorZ = 0.508;
      this.tmpTargetPose.elbowFlare = 0;
      dampPoseInPlace(state.currentPose, this.tmpTargetPose, dt);
    } else {
      dampPoseInPlace(state.currentPose, POSE_DESCRIPTORS[state.activePoseState], dt);
    }
  }

  private getOrInitRiderState(
    rider: RiderState,
    riderId: string,
    initialDistM: number,
    initialLaneM: number,
    initialRibbonU: number = initialLaneM
  ): RiderVisualState {
    let state = this.riderStateMap.get(riderId);
    const rawHeightCm = typeof rider.heightCm === 'number' && Number.isFinite(rider.heightCm) ? rider.heightCm : -1;
    const rawWeightKg = typeof rider.weightKg === 'number' && Number.isFinite(rider.weightKg) ? rider.weightKg : -1;
    if (!state) {
      const h = hashStringFNV1a(riderId);
      const coastJitter = computeRiderCoastJitter(riderId);
      const physique = computeRiderPhysiqueScales(rider);
      const initSpeed = Math.max(0, Number.isFinite(rider.speed) ? rider.speed : 0);
      const initWheelSpin = (((initialDistM / WHEEL_RADIUS_M) % TWO_PI) + TWO_PI) % TWO_PI;
      state = {
        riderSeed: h,
        buildScale: physique.heightScale,
        physique,
        cachedRawHeightCm: rawHeightCm,
        cachedRawWeightKg: rawWeightKg,
        smoothDistM: initialDistM,
        smoothLaneM: initialLaneM,
        smoothRibbonU: initialRibbonU,
        ribbonUVelMps: 0,
        laneVelMps: 0,
        currentLean: 0,
        leanVelRadPerSec: 0,
        visualYawRad: 0,
        smoothLatAccelRollRad: 0,
        coastEnterLeanRad: coastJitter.enterLeanRad,
        coastExitLeanRad: coastJitter.exitLeanRad,
        coastCrankTauSec: coastJitter.crankTauSec,
        cornerTuckActive: false,
        pedalStrikeCoastActive: false,
        cornerTuckWeight: 0,
        cornerTurnDir: 0,
        cornerCoastActive: false,
        cornerCoastWeight: 0,
        cornerCoastDir: 0,
        smoothBrakeIntensity: 0,
        pathCurvInit: false,
        prevPathDistM: initialDistM,
        prevPathLaneM: initialLaneM,
        prevPathSlopeDyDs: 0,
        hasPrevPathSlope: false,
        smoothPathCurvRadPerM: 0,
        packCoastEntrySec: 0,
        packCoastHoldSec: 0,
        packCoastActive: false,
        packCoastBlend: 0,
        visualCrankAngle: normalizeAngleRad(Number.isFinite(rider.pedalAngle) ? rider.pedalAngle : 0),
        prevSimPedalAngle: Number.isFinite(rider.pedalAngle) ? rider.pedalAngle : 0,
        crankAngleInit: false,
        crankCapture: createCrankCaptureState(Number.isFinite(rider.pedalAngle) ? rider.pedalAngle : 0),
        smoothBaseQuat: new THREE.Quaternion(),
        headingInit: false,
        hasWorldPos: false,
        prevWorldX: 0,
        prevWorldZ: 0,
        hasTravelDir: false,
        smoothTravelDirX: 0,
        smoothTravelDirZ: -1,
        smoothRealizedCurvature: 0,
        steerInit: false,
        smoothSteerAngleRad: 0,
        smoothSpeedMps: initSpeed,
        wheelSpinAngle: initWheelSpin,
        prevTargetLaneM: initialLaneM,
        activePoseState: 'steady',
        poseHoldTimerS: 0,
        superTuckCandidateTimerS: 0,
        telemetryInit: false,
        smoothPowerW: 0,
        smoothGradePct: 0,
        smoothCadenceRpm: 85,
        standingClimbActive: false,
        aiStandTimerSec: 2 + (h % 14),
        easyDurationSec: 0,
        casualSitUpTimerSec: 0,
        casualSitUpCooldownSec: 2 + ((h >>> 4) % 9),
        casualSitUpBlend: 0,
        headGlancePhase: ((h >>> 12) % 628) * 0.01,
        headDipPhase: ((h >>> 20) % 628) * 0.01,
        smoothHeadYawRad: 0,
        smoothHeadDipRad: 0,
        currentPose: createPoseDescriptorCopy(POSE_DESCRIPTORS.steady),
        ikCache: new Float32Array(38),
        ikCacheValid: false,
      };
      this.riderStateMap.set(riderId, state);
    } else if (
      state.cachedRawHeightCm !== rawHeightCm ||
      state.cachedRawWeightKg !== rawWeightKg
    ) {
      computeRiderPhysiqueScales(rider, state.physique);
      state.buildScale = state.physique.heightScale;
      state.cachedRawHeightCm = rawHeightCm;
      state.cachedRawWeightKg = rawWeightKg;
      state.ikCacheValid = false;
    }
    return state;
  }

  private markBuffersDirty(
    bikeColorsDirty: boolean,
    upperColorsDirty: boolean,
    detailColorsDirty: boolean,
    atlasOffsetsDirty: boolean,
    wheelBlurDirty: boolean,
    tireShadowCleared = false
  ): void {
    if (this.shadowMesh.count > 0) this.shadowMesh.instanceMatrix.needsUpdate = true;
    if (this.tireContactShadowMesh.count > 0 || tireShadowCleared) {
      this.tireContactShadowMesh.instanceMatrix.needsUpdate = true;
    }
    if (this.bikeFrameMesh.count > 0) this.bikeFrameMesh.instanceMatrix.needsUpdate = true;
    if (this.cranksetMesh.count > 0) this.cranksetMesh.instanceMatrix.needsUpdate = true;
    if (this.jerseyBackMesh.count > 0) this.jerseyBackMesh.instanceMatrix.needsUpdate = true;
    if (this.wheelRimMesh.count > 0) this.wheelRimMesh.instanceMatrix.needsUpdate = true;
    if (this.wheelSpokeBlurMesh.count > 0) this.wheelSpokeBlurMesh.instanceMatrix.needsUpdate = true;

    if (wheelBlurDirty && this.wheelSpokeBlurMesh.count > 0) {
      this.wheelBlurAttr.needsUpdate = true;
    }

    if (atlasOffsetsDirty && this.jerseyBackMesh.count > 0) {
      this.jerseyAtlasOffsetAttr.needsUpdate = true;
    }

    if (bikeColorsDirty) {
      this.bikeAccentAttr.needsUpdate = true;
    }

    if (this.pelvisMesh.count > 0) this.pelvisMesh.instanceMatrix.needsUpdate = true;
    if (this.torsoMesh.count > 0) this.torsoMesh.instanceMatrix.needsUpdate = true;
    if (this.headMesh.count > 0) this.headMesh.instanceMatrix.needsUpdate = true;
    if (upperColorsDirty) {
      if (this.pelvisMesh.instanceColor) this.pelvisMesh.instanceColor.needsUpdate = true;
      if (this.torsoMesh.instanceColor) this.torsoMesh.instanceColor.needsUpdate = true;
      if (this.headMesh.instanceColor) this.headMesh.instanceColor.needsUpdate = true;
      this.torsoAccentAttr.needsUpdate = true;
      this.headHelmetAttr.needsUpdate = true;
    }

    if (this.upperArmMesh.count > 0) this.upperArmMesh.instanceMatrix.needsUpdate = true;
    if (this.forearmMesh.count > 0) this.forearmMesh.instanceMatrix.needsUpdate = true;
    if (this.thighMesh.count > 0) this.thighMesh.instanceMatrix.needsUpdate = true;
    if (this.calfMesh.count > 0) this.calfMesh.instanceMatrix.needsUpdate = true;
    if (this.sockShoeMesh.count > 0) this.sockShoeMesh.instanceMatrix.needsUpdate = true;
    if (detailColorsDirty) {
      if (this.upperArmMesh.instanceColor) this.upperArmMesh.instanceColor.needsUpdate = true;
      if (this.forearmMesh.instanceColor) this.forearmMesh.instanceColor.needsUpdate = true;
      if (this.thighMesh.instanceColor) this.thighMesh.instanceColor.needsUpdate = true;
      if (this.calfMesh.instanceColor) this.calfMesh.instanceColor.needsUpdate = true;
      if (this.sockShoeMesh.instanceColor) this.sockShoeMesh.instanceColor.needsUpdate = true;
      this.calfSockAttr.needsUpdate = true;
    }
  }
}
