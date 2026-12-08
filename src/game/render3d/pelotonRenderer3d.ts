/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { CourseRoute, RiderState } from '../types.ts';
import { resolveRiderKitColors3D, type RiderKitColors } from './teamKitPalette3d.ts';
import { CourseSpline3D, createRoadFrame3D, type RoadFrame3D } from './courseSpline3d.ts';
import { PackPositioning3D, type PackRiderPlacement3D } from './packPositioning3d.ts';
import {
  createRoadProfileSample3D,
  sampleRoadCrownElevationOffset,
  sampleRoadProfileAtDistance,
  type Render3DStylePreset,
  type RoadProfileSample3D,
} from './roadMeshBuilder.ts';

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
  out: RiderSurfaceRattle3D
): RiderSurfaceRattle3D {
  const safeSpeed = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  const speedScale = clamp((safeSpeed - 0.8) / 8.5, 0, 1.25);
  const cw = clamp(cobbleWeight, 0, 1);
  const dw = clamp(dirtWeight, 0, 1);

  if (speedScale <= 0.001 || (cw <= 0.001 && dw <= 0.001)) {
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
    const sFront = Math.sin(distM * 16.5 + p1) * 0.55 + Math.sin(distM * 29.2 + p2) * 0.45;
    const rearD = distM - 1.0;
    const sRear = Math.sin(rearD * 16.5 + p1) * 0.55 + Math.sin(rearD * 29.2 + p2) * 0.45;
    const undulation = Math.sin(distM * 4.3 + p3) * 0.5 + 0.5;
    const env = 0.55 + 0.45 * undulation;

    const frontHop = Math.max(0, sFront) * env;
    const rearHop = Math.max(0, sRear) * env;
    const cScale = cw * speedScale;

    bikeLiftM += (0.5 * (frontHop + rearHop) * 0.052 + 0.010 * undulation) * cScale;
    riderLiftM += (0.38 * (frontHop + rearHop) * 0.044 + 0.008 * undulation) * cScale;
    bikePitchRad += (frontHop - rearHop) * 0.036 * cScale;
    bikeRollRad += Math.sin(distM * 19.7 + p3) * 0.034 * cScale;
  }

  if (dw > 0.001) {
    const dScale = dw * speedScale;
    const gravelHop = Math.max(0, Math.sin(distM * 11.4 + p2)) * 0.009 * dScale;
    bikeLiftM += gravelHop;
    riderLiftM += gravelHop * 0.55;
    bikePitchRad += Math.sin(distM * 14.2 + p1) * 0.004 * dScale;
    bikeRollRad += Math.sin(distM * 12.6 + p3) * 0.004 * dScale;
  }

  out.bikeLiftM = bikeLiftM;
  out.riderLiftM = riderLiftM;
  out.bikePitchRad = bikePitchRad;
  out.bikeRollRad = bikeRollRad;
  return out;
}

export const MAX_PELOTON_INSTANCES = 180;
// Fallback compression mapping 2D laneOffset [-1..+1] to meters
export const PELOTON_LANE_OFFSET_TO_METERS = 2.3;

// Corner lean smoothing constants
const LEAN_SMOOTH_RATE = 3.2;
const MAX_CORNER_LEAN_RAD = 0.38;

// Pose state machine hysteresis, telemetry smoothing, & micro-gesture tuning
const TELEMETRY_SMOOTH_RATE = 2.2;
const POSE_DWELL_MIN_SEC = 1.35;
const SUPER_TUCK_ENTRY_DWELL_SEC = 0.85;
const SUPER_TUCK_HOLD_MIN_SEC = 1.8;
const SPRINT_COMMIT_SEC = 0.55;
const EASY_GESTURE_DELAY_SEC = 3.0;
const EASY_HEAD_GLANCE_MAX_RAD = (14.0 * Math.PI) / 180; // ±14 deg
const DEG_TO_RAD = Math.PI / 180;

// True-to-life 700c metric road bike constants (origin = road contact point between wheels)
const WHEEL_RADIUS_M = 0.35;
const BIKE_HALF_WHEELBASE_M = 0.55;
const REAR_HUB_Z = -0.50;
const FRONT_HUB_Z = 0.50;
const HUB_Y = WHEEL_RADIUS_M; // 0.35m
const BB_Z = -0.06;
const BB_Y = 0.28;
const CRANK_LEN_M = 0.175;
const ANKLE_ABOVE_PEDAL_M = 0.055;

const SEATED_HIP_Y = 1.03;
const SEATED_HIP_Z = -0.24;
const TORSO_LEN_M = 0.495;
const NECK_OFFSET_Y = 0.125;
const NECK_OFFSET_Z = 0.105;

const THIGH_LEN_M = 0.48;
const CALF_LEN_M = 0.47;
const UPPER_ARM_LEN_M = 0.32;
const FOREARM_LEN_M = 0.31;

const UP_Y = new THREE.Vector3(0, 1, 0);
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);

export type RiderPoseStateId =
  | 'sprint'
  | 'standingClimb'
  | 'superTuck'
  | 'hardPull'
  | 'easy'
  | 'steady';

export interface RiderPoseDescriptor {
  pelvisOffsetY: number;
  pelvisOffsetZ: number;
  torsoPitchRad: number;
  headPitchOffsetRad: number;
  handAnchorX: number;
  handAnchorY: number;
  handAnchorZ: number;
  elbowFlare: number;
  bikeRockAmpRad: number;
  torsoCounterRockRatio: number;
  verticalHeaveAmpM: number;
  shoulderPumpAmpM: number;
  blendSpeed: number;
}

const POSE_DESCRIPTORS: Record<RiderPoseStateId, Readonly<RiderPoseDescriptor>> = {
  // 1. All-Out Sprinting: hands locked in drops, hips high & forward, flat back (~12°), explosive ±7.5° bike throw
  sprint: {
    pelvisOffsetY: 0.19,
    pelvisOffsetZ: 0.18,
    torsoPitchRad: 0.21,
    headPitchOffsetRad: -0.14,
    handAnchorX: 0.205,
    handAnchorY: 0.82,
    handAnchorZ: 0.44,
    elbowFlare: 0.056,
    bikeRockAmpRad: 7.5 * DEG_TO_RAD,
    torsoCounterRockRatio: 0.68,
    verticalHeaveAmpM: 0.045,
    shoulderPumpAmpM: 0.032,
    blendSpeed: 5.2,
  },
  // 2. Standing Climb: hands on hoods, hips lifted cleanly, tall buoyant torso (~46°), rhythmic ±3.2° sway
  standingClimb: {
    pelvisOffsetY: 0.13,
    pelvisOffsetZ: 0.11,
    torsoPitchRad: 0.80,
    headPitchOffsetRad: -0.02,
    handAnchorX: 0.205,
    handAnchorY: 0.96,
    handAnchorZ: 0.46,
    elbowFlare: 0.034,
    bikeRockAmpRad: 3.2 * DEG_TO_RAD,
    torsoCounterRockRatio: 0.56,
    verticalHeaveAmpM: 0.032,
    shoulderPumpAmpM: 0.015,
    blendSpeed: 2.4,
  },
  // 3. Super-Tuck: fast steep descent, level pedals (3 & 9 o'clock), athletic ~14° aero tuck over top tube
  superTuck: {
    pelvisOffsetY: -0.09,
    pelvisOffsetZ: 0.06,
    torsoPitchRad: 0.24,
    headPitchOffsetRad: -0.14,
    handAnchorX: 0.14,
    handAnchorY: 0.955,
    handAnchorZ: 0.44,
    elbowFlare: -0.036,
    bikeRockAmpRad: 0,
    torsoCounterRockRatio: 0,
    verticalHeaveAmpM: 0,
    shoulderPumpAmpM: 0,
    blendSpeed: 2.2,
  },
  // 4. Hard Pulling / Aero Threshold: hands in drops, narrow tucked elbows, flat low back (~19°), rhythmic grind
  hardPull: {
    pelvisOffsetY: -0.01,
    pelvisOffsetZ: 0.03,
    torsoPitchRad: 0.33,
    headPitchOffsetRad: -0.11,
    handAnchorX: 0.195,
    handAnchorY: 0.82,
    handAnchorZ: 0.44,
    elbowFlare: -0.028,
    bikeRockAmpRad: 0.9 * DEG_TO_RAD,
    torsoCounterRockRatio: 0.35,
    verticalHeaveAmpM: 0.009,
    shoulderPumpAmpM: 0.018,
    blendSpeed: 2.5,
  },
  // 5. Super Easy / Sitting Up: upright (~60°), hands on narrow high bar tops, zero bike rock, relaxed glances
  easy: {
    pelvisOffsetY: 0.0,
    pelvisOffsetZ: 0.02,
    torsoPitchRad: 1.05,
    headPitchOffsetRad: 0.03,
    handAnchorX: 0.135,
    handAnchorY: 0.98,
    handAnchorZ: 0.39,
    elbowFlare: 0.014,
    bikeRockAmpRad: 0,
    torsoCounterRockRatio: 0,
    verticalHeaveAmpM: 0.002,
    shoulderPumpAmpM: 0,
    blendSpeed: 2.0,
  },
  // 6. Steady Effort (Default): hands on hoods, classic endurance torso (~41°), quiet shoulders
  steady: {
    pelvisOffsetY: 0.0,
    pelvisOffsetZ: 0.0,
    torsoPitchRad: 0.72,
    headPitchOffsetRad: -0.03,
    handAnchorX: 0.20,
    handAnchorY: 0.96,
    handAnchorZ: 0.46,
    elbowFlare: 0.020,
    bikeRockAmpRad: 0,
    torsoCounterRockRatio: 0,
    verticalHeaveAmpM: 0.004,
    shoulderPumpAmpM: 0.003,
    blendSpeed: 2.3,
  },
};

function createPoseDescriptorCopy(src: Readonly<RiderPoseDescriptor>): RiderPoseDescriptor {
  return {
    pelvisOffsetY: src.pelvisOffsetY,
    pelvisOffsetZ: src.pelvisOffsetZ,
    torsoPitchRad: src.torsoPitchRad,
    headPitchOffsetRad: src.headPitchOffsetRad,
    handAnchorX: src.handAnchorX,
    handAnchorY: src.handAnchorY,
    handAnchorZ: src.handAnchorZ,
    elbowFlare: src.elbowFlare,
    bikeRockAmpRad: src.bikeRockAmpRad,
    torsoCounterRockRatio: src.torsoCounterRockRatio,
    verticalHeaveAmpM: src.verticalHeaveAmpM,
    shoulderPumpAmpM: src.shoulderPumpAmpM,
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
  cur.handAnchorX += (target.handAnchorX - cur.handAnchorX) * alpha;
  cur.handAnchorY += (target.handAnchorY - cur.handAnchorY) * alpha;
  cur.handAnchorZ += (target.handAnchorZ - cur.handAnchorZ) * alpha;
  cur.elbowFlare += (target.elbowFlare - cur.elbowFlare) * alpha;
  cur.bikeRockAmpRad += (target.bikeRockAmpRad - cur.bikeRockAmpRad) * alpha;
  cur.torsoCounterRockRatio += (target.torsoCounterRockRatio - cur.torsoCounterRockRatio) * alpha;
  cur.verticalHeaveAmpM += (target.verticalHeaveAmpM - cur.verticalHeaveAmpM) * alpha;
  cur.shoulderPumpAmpM += (target.shoulderPumpAmpM - cur.shoulderPumpAmpM) * alpha;
  cur.blendSpeed = target.blendSpeed;
}

export interface RiderVisualState {
  riderSeed: number;
  buildScale: number;
  smoothDistM: number;
  smoothLaneM: number;
  laneVelMps: number;
  currentLean: number;
  prevTargetLaneM: number;
  activePoseState: RiderPoseStateId;
  poseHoldTimerS: number;
  superTuckCandidateTimerS: number;
  telemetryInit: boolean;
  smoothPowerW: number;
  smoothGradePct: number;
  standingClimbActive: boolean;
  aiStandTimerSec: number;
  easyDurationSec: number;
  casualSitUpTimerSec: number;
  casualSitUpCooldownSec: number;
  casualSitUpBlend: number;
  headGlancePhase: number;
  currentPose: RiderPoseDescriptor;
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

/**
 * Merges an array of non-indexed or indexed BufferGeometries (with optional uniform per-part RGB vertex colors)
 * into a single BufferGeometry so multi-tube bike frames and rim+tire wheels render in 1 draw call each.
 */
function mergePartGeometries(
  parts: Array<{ geom: THREE.BufferGeometry; color?: number }>
): THREE.BufferGeometry {
  const expanded: Array<{ pos: Float32Array; norm: Float32Array; col: Float32Array }> = [];
  let totalVerts = 0;
  const tmpColor = new THREE.Color();

  for (let i = 0; i < parts.length; i++) {
    const src = parts[i].geom.index ? parts[i].geom.toNonIndexed() : parts[i].geom;
    if (!src.getAttribute('normal')) {
      src.computeVertexNormals();
    }
    const posAttr = src.getAttribute('position');
    const normAttr = src.getAttribute('normal');
    const count = posAttr.count;
    const pos = new Float32Array(count * 3);
    const norm = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);

    const existingCol = src.getAttribute('color');
    tmpColor.setHex(parts[i].color ?? 0xffffff);

    for (let v = 0; v < count; v++) {
      const k = v * 3;
      pos[k] = posAttr.getX(v);
      pos[k + 1] = posAttr.getY(v);
      pos[k + 2] = posAttr.getZ(v);

      norm[k] = normAttr.getX(v);
      norm[k + 1] = normAttr.getY(v);
      norm[k + 2] = normAttr.getZ(v);

      if (existingCol) {
        col[k] = existingCol.getX(v);
        col[k + 1] = existingCol.getY(v);
        col[k + 2] = existingCol.getZ(v);
      } else {
        col[k] = tmpColor.r;
        col[k + 1] = tmpColor.g;
        col[k + 2] = tmpColor.b;
      }
    }

    expanded.push({ pos, norm, col });
    totalVerts += count;

    if (src !== parts[i].geom) {
      src.dispose();
    }
    parts[i].geom.dispose();
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outCol = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (let i = 0; i < expanded.length; i++) {
    outPos.set(expanded[i].pos, offset);
    outNorm.set(expanded[i].norm, offset);
    outCol.set(expanded[i].col, offset);
    offset += expanded[i].pos.length;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Creates a low-poly tube cylinder positioned directly from point A to point B.
 */
function makeTubeBetween(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  radiusTop: number,
  radiusBottom: number,
  radialSegments = 5
): THREE.BufferGeometry {
  const a = new THREE.Vector3(ax, ay, az);
  const b = new THREE.Vector3(bx, by, bz);
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = Math.max(0.005, dir.length());
  dir.divideScalar(len);

  const geom = new THREE.CylinderGeometry(radiusTop, radiusBottom, len, radialSegments, 1, false);
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  const quat = new THREE.Quaternion().setFromUnitVectors(UP_Y, dir);
  const mat = new THREE.Matrix4().compose(mid, quat, new THREE.Vector3(1, 1, 1));
  geom.applyMatrix4(mat);
  return geom;
}

/**
 * Builds the merged low-poly 700c carbon road bike geometry (diamond frame, twin stays, fork,
 * seatpost, saddle, stem, drop handlebars, and chainring) pinned to metric road coordinates.
 */
function createRoadBikeFrameGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  const carbon = 0x2c313d;
  const carbonDark = 0x1e222b;
  const accentMetal = 0x64748b;
  const saddleCol = 0x181b22;

  const seatClampY = 0.86;
  const seatClampZ = -0.20;
  const headTopY = 0.89;
  const headTopZ = 0.36;
  const headBotY = 0.73;
  const headBotZ = 0.40;

  // Main front triangle (seat tube, down tube, top tube, head tube)
  parts.push({ geom: makeTubeBetween(0, BB_Y, BB_Z, 0, seatClampY, seatClampZ, 0.019, 0.021, 5), color: carbon });
  parts.push({ geom: makeTubeBetween(0, BB_Y, BB_Z, 0, headBotY, headBotZ, 0.024, 0.024, 5), color: carbon });
  parts.push({ geom: makeTubeBetween(0, seatClampY - 0.02, seatClampZ, 0, headTopY - 0.02, headTopZ, 0.017, 0.018, 5), color: carbon });
  parts.push({ geom: makeTubeBetween(0, headBotY, headBotZ, 0, headTopY, headTopZ, 0.022, 0.022, 6), color: carbonDark });

  // Twin chainstays & seatstays
  for (const side of [-1, 1]) {
    const rearX = side * 0.055;
    parts.push({ geom: makeTubeBetween(rearX, HUB_Y, REAR_HUB_Z, side * 0.025, BB_Y, BB_Z, 0.011, 0.013, 4), color: carbonDark });
    parts.push({ geom: makeTubeBetween(rearX, HUB_Y, REAR_HUB_Z, side * 0.018, seatClampY - 0.04, seatClampZ, 0.009, 0.010, 4), color: carbon });
    // Twin fork blades
    parts.push({ geom: makeTubeBetween(side * 0.048, HUB_Y, FRONT_HUB_Z, side * 0.022, headBotY, headBotZ, 0.012, 0.014, 4), color: carbon });
  }

  // Seatpost + low-poly racing saddle at (0, 1.00, -0.24)
  parts.push({ geom: makeTubeBetween(0, seatClampY, seatClampZ, 0, 0.99, -0.23, 0.014, 0.014, 5), color: carbonDark });
  const saddle = new THREE.BoxGeometry(0.135, 0.035, 0.25);
  saddle.translate(0, 1.00, -0.24);
  parts.push({ geom: saddle, color: saddleCol });

  // Stem + drop handlebars (hoods around z = +0.46, y = 0.96; drops around y = 0.82)
  parts.push({ geom: makeTubeBetween(0, headTopY, headTopZ, 0, 0.955, 0.44, 0.016, 0.016, 5), color: carbonDark });
  parts.push({ geom: makeTubeBetween(-0.20, 0.955, 0.44, 0.20, 0.955, 0.44, 0.014, 0.014, 5), color: carbonDark });
  for (const side of [-1, 1]) {
    const bx = side * 0.20;
    // Hood reach + lever horn
    parts.push({ geom: makeTubeBetween(bx, 0.955, 0.44, bx, 0.96, 0.51, 0.014, 0.014, 4), color: saddleCol });
    parts.push({ geom: makeTubeBetween(bx, 0.96, 0.50, bx, 1.01, 0.51, 0.012, 0.011, 4), color: saddleCol });
    // Curved drop hook
    parts.push({ geom: makeTubeBetween(bx, 0.955, 0.50, bx, 0.84, 0.49, 0.012, 0.012, 4), color: saddleCol });
    parts.push({ geom: makeTubeBetween(bx, 0.84, 0.49, bx, 0.82, 0.40, 0.012, 0.012, 4), color: saddleCol });
  }

  // Chainring & crank spider detail on right drivetrain side (-X in rider-left +X basis)
  const chainring = new THREE.CylinderGeometry(0.095, 0.095, 0.012, 8);
  chainring.rotateZ(Math.PI / 2);
  chainring.translate(-0.045, BB_Y, BB_Z);
  parts.push({ geom: chainring, color: accentMetal });

  return mergePartGeometries(parts);
}

/**
 * Builds the 700c wheel tire + deep-section aero rim geometry centered at (0, 0, 0) in the YZ plane
 * (rotation axis along +X, outer tire radius strictly 0.35m).
 */
function createWheelRimAndTireGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];

  // Outer rubber tire: major 0.326 + tube 0.024 = 0.350m exact outer radius
  const tire = new THREE.TorusGeometry(0.326, 0.024, 6, 14);
  tire.rotateY(Math.PI / 2);
  parts.push({ geom: tire, color: 0x1a1e26 });

  // Inner carbon aero rim ring
  const rim = new THREE.TorusGeometry(0.288, 0.019, 5, 14);
  rim.rotateY(Math.PI / 2);
  parts.push({ geom: rim, color: 0x454f63 });

  // Hub axle cylinder
  const hub = new THREE.CylinderGeometry(0.026, 0.026, 0.095, 6);
  hub.rotateZ(Math.PI / 2);
  parts.push({ geom: hub, color: 0x94a3b8 });

  // Tiny valve / rim glint tab so wheel rotation is unmistakably legible
  const glint = new THREE.BoxGeometry(0.026, 0.048, 0.035);
  glint.translate(0, 0.285, 0);
  parts.push({ geom: glint, color: 0xe2e8f0 });

  return mergePartGeometries(parts);
}

/**
 * Procedural 64x64 semi-transparent spoked hub disc texture with radial spokes and bright rim glint.
 */
function createSpokeDiscTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const half = size / 2;

  ctx.clearRect(0, 0, size, size);

  // Faint aero wheel fill
  ctx.beginPath();
  ctx.arc(half, half, half - 2, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(200, 215, 235, 0.06)';
  ctx.fill();

  // Crisp radial spokes
  const spokeCount = 12;
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.58)';
  ctx.lineWidth = 1.25;
  for (let i = 0; i < spokeCount; i++) {
    const a = (i / spokeCount) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(half + Math.cos(a) * 4, half + Math.sin(a) * 4);
    ctx.lineTo(half + Math.cos(a) * (half - 2), half + Math.sin(a) * (half - 2));
    ctx.stroke();
  }

  // Bright rim glint arc on one quadrant to sell rotational velocity
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(half, half, half - 3.5, -0.35, 0.35);
  ctx.stroke();

  // Inner hub flange
  ctx.beginPath();
  ctx.arc(half, half, 5.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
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
 * Unit-length cylinder along +Y from y=0 to y=1 so scaling by (1, segLen, 1) connects joints cleanly.
 */
function createUnitLimbGeometry(radiusBottom: number, radiusTop: number, radialSegments = 6): THREE.BufferGeometry {
  const geom = new THREE.CylinderGeometry(radiusTop, radiusBottom, 1.0, radialSegments, 1, false);
  geom.translate(0, 0.5, 0);
  return geom;
}

/**
 * Builds the low-poly arched cyclist torso geometry centered at pelvis-to-shoulder spine (y: 0 -> 1).
 */
function createTorsoGeometry(): THREE.BufferGeometry {
  // 8-sided tapered athletic chest/back prism (wider across shoulders, trimmer at waist)
  const geom = new THREE.CylinderGeometry(0.185, 0.135, 1.0, 8, 2, false);
  geom.translate(0, 0.5, 0);

  const pos = geom.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    // Flatten front-to-back slightly & add subtle arched pro-cyclist back curve along -Z
    const backArch = Math.sin(y * Math.PI) * 0.045;
    pos.setXYZ(i, x * 1.12, y, z * 0.72 - backArch);
  }
  geom.computeVertexNormals();
  return geom;
}

/**
 * Slightly expanded chest/back accent band wrapping cleanly over the mid-upper torso (zero z-fighting).
 */
function createChestBandGeometry(): THREE.BufferGeometry {
  // Match torso's 2 height segments so the curved back arch stays uniformly offset (zero z-fighting)
  const geom = new THREE.CylinderGeometry(0.184, 0.158, 0.36, 8, 2, false);
  geom.translate(0, 0.61, 0);

  const pos = geom.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const backArch = Math.sin(y * Math.PI) * 0.045;
    pos.setXYZ(i, x * 1.195, y, z * 0.795 - backArch);
  }
  geom.computeVertexNormals();
  return geom;
}

/**
 * Low-poly swept-back aero road helmet shell centered on head origin.
 */
function createAeroHelmetGeometry(): THREE.BufferGeometry {
  const geom = new THREE.IcosahedronGeometry(0.112, 1);
  const pos = geom.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    // Flatten underside so helmet sits snugly above eyes/brow
    if (y < -0.015) {
      y = -0.015 + (y + 0.015) * 0.25;
    }
    // Sweep rear tail backward (-Z) and taper gently for pro aero silhouette
    if (z < 0) {
      z *= 1.48;
      x *= 0.88;
      y += 0.015 * (-z / 0.16);
    } else {
      z *= 1.14;
    }
    pos.setXYZ(i, x * 0.96, y * 0.92 + 0.025, z);
  }
  geom.computeVertexNormals();
  return geom;
}

/**
 * Low-poly sunglasses / visor band wrapped across the front (+Z) of the rider's head.
 */
function createSunglassesGeometry(): THREE.BufferGeometry {
  const geom = new THREE.BoxGeometry(0.165, 0.036, 0.065);
  geom.translate(0, 0.006, 0.072);
  return geom;
}

/**
 * Low-poly high aero sock + forward-pointing cycling shoe anchored at ankle (0, 0, 0) extending down to pedal.
 */
function createSockAndShoeGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];

  // High aero sock cuff (from y = 0.0 up to y = 0.145 along calf axis)
  const sock = new THREE.CylinderGeometry(0.043, 0.036, 0.15, 6);
  sock.translate(0, 0.075, 0);
  parts.push({ geom: sock, color: 0xffffff });

  // Sculpted road cycling shoe extending forward (+Z) from ankle down to cleat
  const shoe = new THREE.BoxGeometry(0.088, 0.062, 0.23);
  shoe.translate(0, -0.032, 0.055);
  parts.push({ geom: shoe, color: 0xf1f5f9 });

  // Carbon sole plate
  const sole = new THREE.BoxGeometry(0.086, 0.016, 0.235);
  sole.translate(0, -0.066, 0.055);
  parts.push({ geom: sole, color: 0x1e293b });

  return mergePartGeometries(parts);
}

/**
 * High-performance part-based InstancedMesh 3D peloton renderer (~16 draw calls for up to 180 riders).
 * Strictly zero per-frame heap allocations inside `update()`.
 */
export class PelotonRenderer3D {
  public readonly root: THREE.Group;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly lambertMaterials: THREE.MeshLambertMaterial[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly coloredMeshes: THREE.InstancedMesh[] = [];

  // Instanced meshes (15 InstancedMeshes + 1 player ring = 16 total draw calls)
  private readonly shadowMesh: THREE.InstancedMesh;
  private readonly playerRingMesh: THREE.Mesh;
  private readonly bikeFrameMesh: THREE.InstancedMesh;
  private readonly wheelRimMesh: THREE.InstancedMesh;
  private readonly wheelSpokeMesh: THREE.InstancedMesh;
  private readonly spokeTex: THREE.CanvasTexture | null;

  private readonly pelvisMesh: THREE.InstancedMesh;
  private readonly torsoMesh: THREE.InstancedMesh;
  private readonly chestBandMesh: THREE.InstancedMesh;
  private readonly headMesh: THREE.InstancedMesh;
  private readonly helmetMesh: THREE.InstancedMesh;
  private readonly sunglassesMesh: THREE.InstancedMesh;
  private readonly upperArmMesh: THREE.InstancedMesh;
  private readonly forearmMesh: THREE.InstancedMesh;
  private readonly thighMesh: THREE.InstancedMesh;
  private readonly calfMesh: THREE.InstancedMesh;
  private readonly sockShoeMesh: THREE.InstancedMesh;

  // Per-rider smoothed visual kinematics & spatial positioning solver (zero per-frame allocations)
  private readonly riderStateMap = new Map<string, RiderVisualState>();
  private readonly packPositioning = new PackPositioning3D();

  // Pre-allocated zero-GC scratch objects
  private readonly tmpFrame: RoadFrame3D = createRoadFrame3D();
  private readonly tmpFrontFrame: RoadFrame3D = createRoadFrame3D();
  private readonly tmpRearFrame: RoadFrame3D = createRoadFrame3D();
  private readonly tmpLeftAxis = new THREE.Vector3();
  private readonly tmpUpAxis = new THREE.Vector3();
  private readonly tmpFwdAxis = new THREE.Vector3();
  private readonly tmpRootPos = new THREE.Vector3();
  private readonly tmpRootQuat = new THREE.Quaternion();
  private readonly tmpYawQuat = new THREE.Quaternion();
  private readonly tmpLeanQuat = new THREE.Quaternion();
  private readonly tmpRockQuat = new THREE.Quaternion();
  private readonly tmpPitchQuat = new THREE.Quaternion();
  private readonly tmpHeadRollQuat = new THREE.Quaternion();
  private readonly tmpHeadYawQuat = new THREE.Quaternion();
  private readonly tmpRootScale = new THREE.Vector3();
  private readonly tmpBasisMat = new THREE.Matrix4();
  private readonly tmpRiderRootMat = new THREE.Matrix4();
  private readonly tmpBikeRootMat = new THREE.Matrix4();
  private readonly tmpLocalMat = new THREE.Matrix4();
  private readonly tmpWorldMat = new THREE.Matrix4();
  private readonly tmpPosA = new THREE.Vector3();
  private readonly tmpPosB = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpQuatB = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpLayFlat = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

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

  private readonly sunglassesColor = new THREE.Color(0x111827);
  private readonly zeroMat4 = new THREE.Matrix4().makeScale(0, 0, 0);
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
      const mat = new THREE.MeshLambertMaterial(params);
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
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.materials.push(shadowMat);
    this.shadowMesh = makeInstanced(
      new THREE.PlaneGeometry(0.95, 1.85),
      shadowMat,
      maxRiders,
      'peloton-shadows'
    );

    // 2. Player Highlight Ring (1 single pulsing mesh)
    const ringGeom = new THREE.RingGeometry(0.56, 0.78, 20);
    this.geometries.push(ringGeom);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.materials.push(ringMat);
    this.playerRingMesh = new THREE.Mesh(ringGeom, ringMat);
    this.playerRingMesh.name = 'player-highlight-ring';
    this.playerRingMesh.visible = false;
    this.playerRingMesh.frustumCulled = false;
    this.root.add(this.playerRingMesh);

    // 3. Muted Carbon Bike Frame (1x per rider)
    const bikeMat = makeLambert({ vertexColors: true });
    this.bikeFrameMesh = makeInstanced(
      createRoadBikeFrameGeometry(),
      bikeMat,
      maxRiders,
      'peloton-bike-frames'
    );

    // 4. Spinning 700c Wheels: Tires & Rims (2x per rider)
    const wheelRimMat = makeLambert({ vertexColors: true });
    this.wheelRimMesh = makeInstanced(
      createWheelRimAndTireGeometry(),
      wheelRimMat,
      maxRiders * 2,
      'peloton-wheel-rims'
    );

    // 5. Spinning 700c Wheels: Semi-transparent Spoked Hub Discs (2x per rider)
    this.spokeTex = createSpokeDiscTexture();
    if (this.spokeTex) this.textures.push(this.spokeTex);
    const spokeGeom = new THREE.CircleGeometry(0.278, 12);
    spokeGeom.rotateY(Math.PI / 2);
    const spokeMat = new THREE.MeshBasicMaterial({
      map: this.spokeTex,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.materials.push(spokeMat);
    this.wheelSpokeMesh = makeInstanced(
      spokeGeom,
      spokeMat,
      maxRiders * 2,
      'peloton-wheel-spokes'
    );

    // 6. Pelvis / Bib Shorts (1x per rider)
    const pelvisGeom = new THREE.CylinderGeometry(0.145, 0.135, 0.21, 7);
    pelvisGeom.scale(1.08, 1.0, 0.88);
    this.pelvisMesh = makeInstanced(
      pelvisGeom,
      makeLambert({ color: 0xffffff }),
      maxRiders,
      'peloton-pelvis'
    );

    // 7. Torso / Jersey (1x per rider)
    this.torsoMesh = makeInstanced(
      createTorsoGeometry(),
      makeLambert({ color: 0xffffff }),
      maxRiders,
      'peloton-torso'
    );

    // 8. Chest Band / Accent Sash (1x per rider)
    this.chestBandMesh = makeInstanced(
      createChestBandGeometry(),
      makeLambert({
        color: 0xffffff,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      }),
      maxRiders,
      'peloton-chest-band'
    );

    // 9. Head (1x per rider)
    const headGeom = new THREE.IcosahedronGeometry(0.095, 1);
    headGeom.scale(0.92, 1.08, 1.0);
    this.headMesh = makeInstanced(
      headGeom,
      makeLambert({ color: 0xffffff }),
      maxRiders,
      'peloton-head'
    );

    // 10. Aero Helmet (1x per rider)
    this.helmetMesh = makeInstanced(
      createAeroHelmetGeometry(),
      makeLambert({ color: 0xffffff }),
      maxRiders,
      'peloton-helmet'
    );

    // 11. Sunglasses Strip (1x per rider)
    this.sunglassesMesh = makeInstanced(
      createSunglassesGeometry(),
      makeLambert({ color: 0xffffff }),
      maxRiders,
      'peloton-sunglasses'
    );

    // 12. Upper Arms (2x per rider)
    this.upperArmMesh = makeInstanced(
      createUnitLimbGeometry(0.048, 0.039, 6),
      makeLambert({ color: 0xffffff }),
      maxRiders * 2,
      'peloton-upper-arms'
    );

    // 13. Forearms (2x per rider)
    this.forearmMesh = makeInstanced(
      createUnitLimbGeometry(0.038, 0.028, 6),
      makeLambert({ color: 0xffffff }),
      maxRiders * 2,
      'peloton-forearms'
    );

    // 14. Thighs (2x per rider)
    this.thighMesh = makeInstanced(
      createUnitLimbGeometry(0.073, 0.056, 6),
      makeLambert({ color: 0xffffff }),
      maxRiders * 2,
      'peloton-thighs'
    );

    // 15. Calves (2x per rider)
    this.calfMesh = makeInstanced(
      createUnitLimbGeometry(0.052, 0.037, 6),
      makeLambert({ color: 0xffffff }),
      maxRiders * 2,
      'peloton-calves'
    );

    // 16. High Socks + Shoes (2x per rider)
    this.sockShoeMesh = makeInstanced(
      createSockAndShoeGeometry(),
      makeLambert({ color: 0xffffff, vertexColors: true }),
      maxRiders * 2,
      'peloton-socks-shoes'
    );

    this.coloredMeshes.push(
      this.pelvisMesh,
      this.torsoMesh,
      this.chestBandMesh,
      this.headMesh,
      this.helmetMesh,
      this.sunglassesMesh,
      this.upperArmMesh,
      this.forearmMesh,
      this.thighMesh,
      this.calfMesh,
      this.sockShoeMesh
    );
  }

  public setStylePreset(preset: Render3DStylePreset, maxAnisotropy: number): void {
    const isN64 = preset === 'n64';

    for (let i = 0; i < this.lambertMaterials.length; i++) {
      const mat = this.lambertMaterials[i];
      if (mat.flatShading !== isN64) {
        mat.flatShading = isN64;
        mat.needsUpdate = true;
      }
    }

    if (this.spokeTex) {
      if (isN64) {
        this.spokeTex.magFilter = THREE.NearestFilter;
        this.spokeTex.minFilter = THREE.NearestFilter;
        this.spokeTex.generateMipmaps = false;
        this.spokeTex.anisotropy = 1;
      } else {
        this.spokeTex.magFilter = THREE.LinearFilter;
        this.spokeTex.minFilter = THREE.LinearMipmapLinearFilter;
        this.spokeTex.generateMipmaps = true;
        this.spokeTex.anisotropy = Math.min(4, Math.max(1, maxAnisotropy));
      }
      this.spokeTex.needsUpdate = true;
    }
  }

  public getRiderVisualState(riderId: string): Readonly<RiderVisualState> | undefined {
    return this.riderStateMap.get(riderId);
  }

  public getRiderPlacement(riderId: string): Readonly<PackRiderPlacement3D> | undefined {
    return this.packPositioning.getPlacement(riderId);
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

  public resetState(): void {
    this.riderStateMap.clear();
    this.packPositioning.reset();
    this.activeCourse = null;
    this.headAnchorsView.count = 0;
    this.dustEmittersView.count = 0;
    this.cameraRiderTelemetry.found = false;
    this.cameraRiderTelemetry.eyeHeightM = 1.38;
    this.cameraRiderTelemetry.leanRad = 0;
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
    course?: CourseRoute | null
  ): void {
    const rawDtFinite = Number.isFinite(dtSeconds) ? dtSeconds : 1 / 60;
    const isPaused = rawDtFinite <= 0;
    const safeDt = isPaused ? 0 : clamp(rawDtFinite, 0.001, 0.1);
    if (safeDt > 0) {
      this.pulseClockSec += safeDt;
    }

    const alphaLean = safeDt > 0 ? 1 - Math.exp(-LEAN_SMOOTH_RATE * safeDt) : 0;
    const neutralEndMeters = Math.min(2500, spline.totalDistanceM * 0.05);
    this.activeCourse = course ?? null;

    this.packPositioning.update(
      riders,
      spline,
      safeDt,
      courseLengthM ?? spline.totalDistanceM,
      isNeutralized,
      bannerDistsM,
      hideRiderId,
      syncedDistancesM,
      this.activeCourse ? this.boundUsableHalfWidthSampler : null
    );

    const count = Math.min(riders.length, this.bikeFrameMesh.instanceMatrix.count);
    this.headAnchorsView.count = count;
    let dustEmitterCount = 0;
    this.cameraRiderTelemetry.found = false;

    this.shadowMesh.count = count;
    this.bikeFrameMesh.count = count;
    this.wheelRimMesh.count = count * 2;
    this.wheelSpokeMesh.count = count * 2;
    this.pelvisMesh.count = count;
    this.torsoMesh.count = count;
    this.chestBandMesh.count = count;
    this.headMesh.count = count;
    this.helmetMesh.count = count;
    this.sunglassesMesh.count = count;
    this.upperArmMesh.count = count * 2;
    this.forearmMesh.count = count * 2;
    this.thighMesh.count = count * 2;
    this.calfMesh.count = count * 2;
    this.sockShoeMesh.count = count * 2;

    let ringShown = false;

    for (let i = 0; i < count; i++) {
      const rider = riders[i];
      const riderKey = rider.id || rider.name || `r-${i}`;
      const rawDistM =
        syncedDistancesM && i < syncedDistancesM.length && Number.isFinite(syncedDistancesM[i])
          ? syncedDistancesM[i]
          : Number.isFinite(rider.distance)
          ? rider.distance
          : 0;
      const fallbackLaneM = clamp(rider.laneOffset || 0, -1.0, 1.0) * PELOTON_LANE_OFFSET_TO_METERS;
      const placement = this.packPositioning.getPlacementByIndex(i);
      const targetLaneM = placement ? placement.laneM : fallbackLaneM;
      const visualDistM = placement ? placement.visualDistM : rawDistM;
      const state = this.getOrInitRiderState(riderKey, visualDistM, targetLaneM);

      if (Math.abs(visualDistM - state.smoothDistM) > 8.0) {
        state.currentLean = 0;
      }
      state.smoothDistM = visualDistM;
      state.smoothLaneM = targetLaneM;
      state.laneVelMps = placement ? placement.laneVelMps : 0;
      state.prevTargetLaneM = targetLaneM;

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

      // Right-handed 1.1m wheelbase basis aligned across front & rear tire contact points:
      // local +Z = forward (front - rear), local +Y = averaged road normal, local +X = rider-left
      this.tmpFwdAxis.set(
        ff.position.x - rf.position.x,
        ff.position.y - rf.position.y,
        ff.position.z - rf.position.z
      );
      if (this.tmpFwdAxis.lengthSq() > 1e-8) {
        this.tmpFwdAxis.normalize();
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
      this.tmpRootQuat.setFromRotationMatrix(this.tmpBasisMat);

      // Subtle forward-looking steering yaw from PackPositioning3D so lane changes arc naturally
      const speed = Math.max(0, rider.speed || 0);
      const steerYaw = placement ? placement.steerYawRad : 0;
      if (Math.abs(steerYaw) > 0.0005) {
        // Positive laneVelMps moves toward road-right (-X), which is negative rotation around +Y
        this.tmpYawQuat.setFromAxisAngle(UP_Y, -steerYaw);
        this.tmpRootQuat.multiply(this.tmpYawQuat);
      }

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
      const groundMidX = midX + this.tmpUpAxis.x * crownY;
      const groundMidY = midY + this.tmpUpAxis.y * crownY;
      const groundMidZ = midZ + this.tmpUpAxis.z * crownY;

      const isFocusRider = selectedRiderId ? rider.id === selectedRiderId : rider.isPlayer;
      const hideThisRider = Boolean(
        hideRiderId && (rider.id === hideRiderId || riderKey === hideRiderId)
      );

      // Publish rear-wheel dust emitter telemetry for moving riders on dirt/sterrato sectors
      if (profile.dirtWeight > 0.05 && speed > 2.2 && !rider.hasFinished && dustEmitterCount < this.dustEmitters.length) {
        const em = this.dustEmitters[dustEmitterCount++];
        em.x = groundMidX - this.tmpFwdAxis.x * 0.62 + this.root.position.x;
        em.y = groundMidY - this.tmpFwdAxis.y * 0.62 + this.root.position.y + 0.07;
        em.z = groundMidZ - this.tmpFwdAxis.z * 0.62 + this.root.position.z;
        em.fwdX = this.tmpFwdAxis.x;
        em.fwdY = this.tmpFwdAxis.y;
        em.fwdZ = this.tmpFwdAxis.z;
        em.speedMps = speed;
        em.dirtWeight = profile.dirtWeight;
        em.riderSeed = state.riderSeed;
      }

      // 3. Contact blob shadow & player highlight ring flush on crowned road surface (follows steering yaw, un-leaned)
      if (!hideThisRider) {
        this.tmpPosA.set(
          groundMidX + this.tmpUpAxis.x * 0.025,
          groundMidY + this.tmpUpAxis.y * 0.025,
          groundMidZ + this.tmpUpAxis.z * 0.025
        );
        this.tmpLocalMat.makeRotationFromQuaternion(this.tmpRootQuat).multiply(this.tmpLayFlat);
        this.tmpQuat.setFromRotationMatrix(this.tmpLocalMat);
        this.tmpScale.set(1, 1, 1);
        this.tmpWorldMat.compose(this.tmpPosA, this.tmpQuat, this.tmpScale);
        this.shadowMesh.setMatrixAt(i, this.tmpWorldMat);

        if (isFocusRider && !ringShown) {
          this.playerRingMesh.visible = true;
          this.playerRingMesh.position.set(
            groundMidX + this.tmpUpAxis.x * 0.04,
            groundMidY + this.tmpUpAxis.y * 0.04,
            groundMidZ + this.tmpUpAxis.z * 0.04
          );
          this.playerRingMesh.quaternion.copy(this.tmpQuat);
          const pulse = 1.0 + 0.065 * Math.sin(this.pulseClockSec * 4.5);
          this.playerRingMesh.scale.set(pulse, pulse, 1);
          (this.playerRingMesh.material as THREE.MeshBasicMaterial).opacity =
            0.76 + 0.16 * Math.sin(this.pulseClockSec * 4.5);
          ringShown = true;
        }
      }

      // 4. Heavily damped macro-curvature corner lean (inward around +Z, clamped to ±0.38 rad)
      const targetLean = clamp(
        f.curvature * speed * speed * 0.036,
        -MAX_CORNER_LEAN_RAD,
        MAX_CORNER_LEAN_RAD
      );
      if (safeDt > 0) {
        state.currentLean += (targetLean - state.currentLean) * alphaLean;
      }
      if (Math.abs(state.currentLean) > 0.0005) {
        this.tmpLeanQuat.setFromAxisAngle(AXIS_Z, state.currentLean);
        this.tmpRootQuat.multiply(this.tmpLeanQuat);
      }

      const buildScale = state.buildScale;
      const pedalAngle = Number.isFinite(rider.pedalAngle) ? rider.pedalAngle : 0;
      const grade = Number.isFinite(rider.currentGradient) ? rider.currentGradient : f.grade;
      const riderIsNeutralized =
        Boolean(isNeutralized) ||
        (rider.raceMode !== 'group-ride' &&
          neutralEndMeters > 100 &&
          rawDistM < neutralEndMeters &&
          (rider.sprintElapsedSeconds ?? 0) <= 0 &&
          rider.targetRole !== 'attack');

      // 4b. Continuous pose state machine with hysteresis + exponential descriptor damping (zero GC)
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
      const sitUpBlend = state.casualSitUpBlend;

      // Publish steady posture eye height & corner lean for first-person camera tracking (zero bob)
      if (isFocusRider || (!this.cameraRiderTelemetry.found && i === 0)) {
        const steadyTorsoPitch = pose.torsoPitchRad + sitUpBlend * 0.13;
        const steadySin = Math.sin(steadyTorsoPitch);
        const steadyHeadY =
          SEATED_HIP_Y +
          pose.pelvisOffsetY +
          steadySin * TORSO_LEN_M +
          NECK_OFFSET_Y * (0.62 + 0.50 * steadySin);
        const headTuckDrop = Math.max(0, -pose.headPitchOffsetRad) * 0.55;
        this.cameraRiderTelemetry.eyeHeightM = clamp(
          (steadyHeadY - 0.06 - headTuckDrop) * buildScale,
          1.16,
          1.54
        );
        this.cameraRiderTelemetry.leanRad = state.currentLean;
        this.cameraRiderTelemetry.found = isFocusRider;
      }

      // Pedals level (3 & 9 o'clock) during super-tuck; live crank phase otherwise
      const effectivePedalPhase = isSuperTuck ? Math.PI * 0.5 : pedalAngle;
      const sinPedal = Math.sin(effectivePedalPhase);
      const cos2Pedal = Math.cos(effectivePedalPhase * 2);

      // Bike rolls around tire contact line (y = 0) by currentLean + bikeRockAngle,
      // while upper torso & head counter-stabilize via torsoCounterRockRatio
      const bikeRockAngle = -pose.bikeRockAmpRad * sinPedal;
      const bodySwayAngle = bikeRockAngle * (1 - pose.torsoCounterRockRatio);

      // Steady rider root transform pinned strictly to road crown contact midpoint
      // Used first to record steady HUD head anchors (zero cobble jitter on nameplates or cameras)
      this.tmpRootPos.set(groundMidX, groundMidY, groundMidZ);
      this.tmpRootScale.set(buildScale, buildScale, buildScale);
      if (Math.abs(bodySwayAngle) > 0.0005) {
        this.tmpRockQuat.setFromAxisAngle(AXIS_Z, bodySwayAngle);
        this.tmpQuatB.copy(this.tmpRootQuat).multiply(this.tmpRockQuat);
        this.tmpRiderRootMat.compose(this.tmpRootPos, this.tmpQuatB, this.tmpRootScale);
      } else {
        this.tmpRiderRootMat.compose(this.tmpRootPos, this.tmpRootQuat, this.tmpRootScale);
      }

      // Expose smoothed world-space head anchor (~2.05m above road contact along leaned rider up) for 3D HUD tags
      this.tmpHeadAnchor.set(0, 2.05 / Math.max(0.75, buildScale), 0.08).applyMatrix4(this.tmpRiderRootMat);
      const anchor = this.headAnchors[i];
      anchor.rider = rider;
      anchor.x = this.tmpHeadAnchor.x + this.root.position.x;
      anchor.y = this.tmpHeadAnchor.y + this.root.position.y;
      anchor.z = this.tmpHeadAnchor.z + this.root.position.z;

      // First-person self-hide: scale all instance matrices for the active camera rider to 0
      if (hideThisRider) {
        this.writeHiddenRiderInstances(i);
        continue;
      }

      // Per-rider visual cobble bounce & gravel washboard chatter (isolated strictly from cameras & HUD)
      computeSurfaceRattle3D(
        state.smoothDistM,
        speed,
        profile.cobbleWeight,
        profile.dirtWeight,
        state.riderSeed,
        this.tmpRattle
      );
      const rattleBikeLift = this.tmpRattle.bikeLiftM;
      const rattleRiderLift = this.tmpRattle.riderLiftM;
      const rattlePitch = this.tmpRattle.bikePitchRad;
      const rattleRoll = this.tmpRattle.bikeRollRad;
      const hasRattle =
        rattleBikeLift > 1e-5 || Math.abs(rattlePitch) > 1e-5 || Math.abs(rattleRoll) > 1e-5;

      // Apply damped cobble absorption to visual rider root matrix
      if (hasRattle) {
        this.tmpRootPos.set(
          groundMidX + this.tmpUpAxis.x * rattleRiderLift,
          groundMidY + this.tmpUpAxis.y * rattleRiderLift,
          groundMidZ + this.tmpUpAxis.z * rattleRiderLift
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

      // Bike root transform (pivots around tire contact with full cobble wheel/frame hop + pitch/roll chatter)
      const totalBikeRoll = bikeRockAngle + rattleRoll;
      if (hasRattle || Math.abs(totalBikeRoll) > 0.0005) {
        this.tmpRootPos.set(
          groundMidX + this.tmpUpAxis.x * rattleBikeLift,
          groundMidY + this.tmpUpAxis.y * rattleBikeLift,
          groundMidZ + this.tmpUpAxis.z * rattleBikeLift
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

      const relRattleBikeY = (rattleBikeLift - rattleRiderLift) / Math.max(0.75, buildScale);

      // 5. Carbon Bike Frame (1x per rider)
      this.bikeFrameMesh.setMatrixAt(i, this.tmpBikeRootMat);

      // 6 & 7. Front & Rear 700c Spinning Wheels (2x per rider, locked to smoothDistM / 0.35)
      const wheelSpin = state.smoothDistM / WHEEL_RADIUS_M;
      this.tmpQuat.setFromAxisAngle(AXIS_X, wheelSpin);
      this.tmpScale.set(1, 1, 1);

      const rearSlot = i * 2;
      const frontSlot = rearSlot + 1;

      this.tmpPosA.set(0, HUB_Y, REAR_HUB_Z);
      this.tmpLocalMat.compose(this.tmpPosA, this.tmpQuat, this.tmpScale);
      this.tmpWorldMat.multiplyMatrices(this.tmpBikeRootMat, this.tmpLocalMat);
      this.wheelRimMesh.setMatrixAt(rearSlot, this.tmpWorldMat);
      this.wheelSpokeMesh.setMatrixAt(rearSlot, this.tmpWorldMat);

      this.tmpPosA.set(0, HUB_Y, FRONT_HUB_Z);
      this.tmpLocalMat.compose(this.tmpPosA, this.tmpQuat, this.tmpScale);
      this.tmpWorldMat.multiplyMatrices(this.tmpBikeRootMat, this.tmpLocalMat);
      this.wheelRimMesh.setMatrixAt(frontSlot, this.tmpWorldMat);
      this.wheelSpokeMesh.setMatrixAt(frontSlot, this.tmpWorldMat);

      // Resolve dynamic kit & skin colors (zero-allocation cached 3D team palette)
      resolveRiderKitColors3D(rider, this.kitColors);

      // 8–13. Core Posture Geometry driven continuously by blended RiderPoseDescriptor
      // Rhythmic 2x cadence heave (dips at power stroke TDC/BDC, rebounds mid-stroke)
      const verticalHeave = -pose.verticalHeaveAmpM * cos2Pedal;
      // Small counter-phase lateral pelvis balance shift as the bike throws beneath the rider
      const pelvisCounterX = sinPedal * pose.bikeRockAmpRad * 0.22;

      // Casual sit-up micro-gesture lifts torso slightly taller (~67-70 deg) while right hand rests on hip
      const effectiveTorsoPitch = pose.torsoPitchRad + sitUpBlend * 0.13;
      const hipY = SEATED_HIP_Y + pose.pelvisOffsetY + verticalHeave;
      const hipZ = SEATED_HIP_Z + pose.pelvisOffsetZ + sitUpBlend * 0.025;
      this.vHipCenter.set(pelvisCounterX, hipY, hipZ);

      const torsoSin = Math.sin(effectiveTorsoPitch);
      const torsoCos = Math.cos(effectiveTorsoPitch);
      const shoulderY = hipY + torsoSin * TORSO_LEN_M - verticalHeave * 0.25;
      const shoulderZ = hipZ + torsoCos * TORSO_LEN_M;
      this.vShoulderCenter.set(pelvisCounterX * 0.45, shoulderY, shoulderZ);

      // Head sits cleanly forward/up from shoulders along neck extension (chin tucked down in low aero/sprint)
      const neckForwardScale = 0.72 + 0.42 * torsoCos;
      const neckUpScale = 0.62 + 0.50 * torsoSin;
      const headY = shoulderY + NECK_OFFSET_Y * neckUpScale - verticalHeave * 0.20;
      const headZ = shoulderZ + NECK_OFFSET_Z * neckForwardScale;
      this.vHeadCenter.set(pelvisCounterX * 0.2, headY, headZ);

      // Spine direction (pelvis -> shoulders)
      this.tmpDir.subVectors(this.vShoulderCenter, this.vHipCenter);
      const torsoLen = Math.max(0.32, this.tmpDir.length());
      this.tmpDir.divideScalar(torsoLen);
      this.tmpQuat.setFromUnitVectors(UP_Y, this.tmpDir);

      // Pelvis / Bib Shorts
      this.tmpScale.set(1, 1, 1);
      this.tmpLocalMat.compose(this.vHipCenter, this.tmpQuat, this.tmpScale);
      this.tmpWorldMat.multiplyMatrices(this.tmpRiderRootMat, this.tmpLocalMat);
      this.pelvisMesh.setMatrixAt(i, this.tmpWorldMat);
      this.pelvisMesh.setColorAt(i, this.kitColors.bib);

      // Torso / Primary Jersey + Secondary Accent Band
      this.tmpScale.set(1, torsoLen, 1);
      this.tmpLocalMat.compose(this.vHipCenter, this.tmpQuat, this.tmpScale);
      this.tmpWorldMat.multiplyMatrices(this.tmpRiderRootMat, this.tmpLocalMat);
      this.torsoMesh.setMatrixAt(i, this.tmpWorldMat);
      this.torsoMesh.setColorAt(i, this.kitColors.jersey);

      this.chestBandMesh.setMatrixAt(i, this.tmpWorldMat);
      this.chestBandMesh.setColorAt(i, this.kitColors.accent);

      // Head, Aero Helmet, Sunglasses (counter-rolled level + relaxed easy-riding left/right glances)
      this.tmpQuat.setFromAxisAngle(AXIS_X, pose.headPitchOffsetRad);
      if (state.activePoseState === 'easy' || sitUpBlend > 0.01) {
        const glanceWave = Math.sin(this.pulseClockSec * 0.62 + state.headGlancePhase);
        const glanceEnv = Math.max(0, Math.sin(this.pulseClockSec * 0.23 + state.headGlancePhase * 1.7));
        const glanceYaw = glanceWave * glanceEnv * EASY_HEAD_GLANCE_MAX_RAD;
        if (Math.abs(glanceYaw) > 0.002) {
          this.tmpHeadYawQuat.setFromAxisAngle(AXIS_Y, glanceYaw);
          this.tmpQuat.premultiply(this.tmpHeadYawQuat);
        }
      }
      if (Math.abs(bodySwayAngle) > 0.0005) {
        this.tmpHeadRollQuat.setFromAxisAngle(AXIS_Z, -bodySwayAngle);
        this.tmpQuat.premultiply(this.tmpHeadRollQuat);
      }
      this.tmpScale.set(1, 1, 1);
      this.tmpLocalMat.compose(this.vHeadCenter, this.tmpQuat, this.tmpScale);
      this.tmpWorldMat.multiplyMatrices(this.tmpRiderRootMat, this.tmpLocalMat);

      this.headMesh.setMatrixAt(i, this.tmpWorldMat);
      this.headMesh.setColorAt(i, this.kitColors.skin);

      this.helmetMesh.setMatrixAt(i, this.tmpWorldMat);
      this.helmetMesh.setColorAt(i, this.kitColors.helmet);

      this.sunglassesMesh.setMatrixAt(i, this.tmpWorldMat);
      this.sunglassesMesh.setColorAt(i, this.sunglassesColor);

      // 14–18. Articulated Left (+1) and Right (-1) Limbs via Analytical 2-Bone IK
      const relBikeRock = bikeRockAngle - bodySwayAngle;
      const shoulderPump = pose.shoulderPumpAmpM * sinPedal;
      const handX = pose.handAnchorX;
      const handY = pose.handAnchorY;
      const handZ = pose.handAnchorZ;
      const baseElbowFlare = pose.elbowFlare;

      for (let s = 0; s < 2; s++) {
        const side = s === 0 ? 1 : -1; // +1 = rider-left (+X), -1 = rider-right (-X)
        const limbSlot = i * 2 + s;
        const legPhase = s === 0 ? effectivePedalPhase + Math.PI : effectivePedalPhase;

        // --- LEG 2-BONE IK (Hip -> Knee -> Ankle) ---
        this.vHip.set(
          this.vHipCenter.x + side * 0.105,
          this.vHipCenter.y - 0.03,
          this.vHipCenter.z
        );

        const pedalZ = BB_Z + CRANK_LEN_M * Math.sin(legPhase);
        const pedalY = BB_Y + CRANK_LEN_M * Math.cos(legPhase) + relRattleBikeY;
        // Apply relative bike-rock lateral shift around tire contact y=0 so feet stay locked to pedals
        const pedalX = side * 0.115 - Math.sin(relBikeRock) * pedalY;
        this.vAnkle.set(pedalX, pedalY + ANKLE_ABOVE_PEDAL_M, pedalZ);

        this.solveTwoBoneKnee(this.vHip, this.vAnkle, side, this.vKnee);

        // Thigh (Hip -> Knee) in bib color
        this.writeLimbInstance(
          this.thighMesh,
          limbSlot,
          this.vHip,
          this.vKnee,
          this.kitColors.bib
        );

        // Calf (Knee -> Lower Shin above high sock) in skin tone
        this.vCalfMid.lerpVectors(this.vKnee, this.vAnkle, 0.72);
        this.writeLimbInstance(
          this.calfMesh,
          limbSlot,
          this.vKnee,
          this.vCalfMid,
          this.kitColors.skin
        );

        // High Sock + Shoe anchored at Ankle pointing forward (+Z), lightly pitched with pedal stroke
        const footPitch = 0.14 - 0.12 * Math.sin(legPhase);
        this.tmpQuat.setFromAxisAngle(AXIS_X, footPitch);
        this.tmpScale.set(1, 1, 1);
        this.tmpLocalMat.compose(this.vAnkle, this.tmpQuat, this.tmpScale);
        this.tmpWorldMat.multiplyMatrices(this.tmpRiderRootMat, this.tmpLocalMat);
        this.sockShoeMesh.setMatrixAt(limbSlot, this.tmpWorldMat);
        this.sockShoeMesh.setColorAt(limbSlot, this.kitColors.sock);

        // --- ARM 2-BONE IK (Shoulder -> Elbow -> Handlebar Grip or Right-Hip Sit-Up Target) ---
        // Alternating left/right shoulder strain synced to heavy downstrokes in hardPull & sprint
        const sidePumpY = -side * shoulderPump;
        const sidePumpZ = side * shoulderPump * 0.45;
        this.vShoulder.set(
          this.vShoulderCenter.x + side * 0.175,
          this.vShoulderCenter.y - 0.02 + sidePumpY,
          this.vShoulderCenter.z + sidePumpZ
        );

        const barRockX = -Math.sin(relBikeRock) * handY;
        const clampedGripX = clamp(handX, 0.13, 0.21);
        const clampedGripY = clamp(handY, 0.81, 0.985) + relRattleBikeY;
        const clampedGripZ = clamp(handZ, 0.385, 0.47);
        let targetHandX = side * clampedGripX + barRockX;
        let targetHandY = clampedGripY;
        let targetHandZ = clampedGripZ;
        let activeFlare = baseElbowFlare;

        // Casual sit-up micro-gesture: right arm (side === -1) smoothly rests down near right hip/lower back
        if (side === -1 && sitUpBlend > 0.001) {
          const hipHandX = this.vHipCenter.x - 0.185;
          const hipHandY = this.vHipCenter.y + 0.05;
          const hipHandZ = this.vHipCenter.z + 0.04;
          targetHandX += (hipHandX - targetHandX) * sitUpBlend;
          targetHandY += (hipHandY - targetHandY) * sitUpBlend;
          targetHandZ += (hipHandZ - targetHandZ) * sitUpBlend;
          activeFlare += (0.045 - activeFlare) * sitUpBlend;
        }

        this.vHand.set(targetHandX, targetHandY, targetHandZ);
        this.solveTwoBoneElbow(this.vShoulder, this.vHand, side, activeFlare, this.vElbow);

        // Upper Arm (Shoulder -> Elbow) in jersey sleeve color
        this.writeLimbInstance(
          this.upperArmMesh,
          limbSlot,
          this.vShoulder,
          this.vElbow,
          this.kitColors.sleeve
        );

        // Forearm (Elbow -> Hand) in rider skin tone
        this.writeLimbInstance(
          this.forearmMesh,
          limbSlot,
          this.vElbow,
          this.vHand,
          this.kitColors.skin
        );
      }
    }

    this.dustEmittersView.count = dustEmitterCount;

    if (!ringShown) {
      this.playerRingMesh.visible = false;
    }

    this.markAllBuffersDirty();
  }

  public dispose(): void {
    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].dispose();
    }
    for (let i = 0; i < this.textures.length; i++) {
      this.textures[i].dispose();
    }
    this.riderStateMap.clear();
    this.packPositioning.reset();
  }

  /**
   * Resolves the rider's target riding style across 6 states (sprint, standingClimb, superTuck,
   * hardPull, easy, steady) using pre-filtered telemetry (`smoothPowerW`, `smoothGradePct`),
   * `0.85s`/`1.8s` superTuck entry/exit gating, `1.35s` global non-sprint dwell lock (immediate
   * preemption only for sprint), and slow natural exponential blending with zero allocations.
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

    if (!state.telemetryInit) {
      state.smoothPowerW = rawPower;
      state.smoothGradePct = rawGradePct;
      state.telemetryInit = true;
    } else {
      const telAlpha = 1 - Math.exp(-TELEMETRY_SMOOTH_RATE * dt);
      state.smoothPowerW += (rawPower - state.smoothPowerW) * telAlpha;
      state.smoothGradePct += (rawGradePct - state.smoothGradePct) * telAlpha;
    }

    const smoothGrade = state.smoothGradePct * 0.01;
    const smoothEffort = state.smoothPowerW / cp;
    const rawEffort = rawPower / cp;
    const cadence = Number.isFinite(rider.cadence) ? rider.cadence : 85;
    const curState = state.activePoseState;

    // Update standing-climb eligibility against smoothed grade so 1-frame flickers never trigger standing
    if (rider.isPlayer) {
      if (state.standingClimbActive) {
        if (smoothGrade < 0.025 || cadence >= 79 || cadence <= 18) {
          state.standingClimbActive = false;
        }
      } else if (
        (smoothGrade > 0.03 && cadence > 20 && cadence < 75) ||
        (rider.posture === 'standing' && smoothGrade > 0.028)
      ) {
        state.standingClimbActive = true;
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

    // Priority 1: All-Out Sprinting (instant override — bypasses global dwell lock)
    const isSprinting =
      (rider.sprintElapsedSeconds ?? 0) > 0 ||
      (Boolean(rider.contestingBannerId) && speed > 13.0 && rawEffort > 1.25) ||
      rawEffort > 1.65 ||
      (curState === 'sprint' && rawEffort > 1.40);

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
      rider.pacelinePhase === 'pulling' ||
      rider.targetRole === 'pull' ||
      rider.targetRole === 'attack' ||
      rider.targetRole === 'bridge' ||
      rider.targetRole === 'follow-attack' ||
      (rider.attackCommitTimer ?? 0) > 0 ||
      (rider.chaseCommitTimer ?? 0) > 0 ||
      (rider.groupPosition === 1 && smoothEffort >= 0.78 && !isNeutralized);
    const isHardPull =
      !isSprinting &&
      !isStandingClimb &&
      !isSuperTuck &&
      (isPullingOrAttacking ||
        (curState === 'hardPull' ? smoothEffort >= 0.80 : smoothEffort >= 0.88));

    // Priority 5: Super Easy / Sitting Up (evaluated against smoothed power & grade)
    const isEasyEffort = curState === 'easy' ? smoothEffort <= 0.52 : smoothEffort < 0.45;
    const isLightDraftCruise =
      (rider.draftBenefit ?? 0) >= 0.25 &&
      Math.abs(smoothGrade) < 0.03 &&
      (curState === 'easy' ? smoothEffort <= 0.65 : smoothEffort < 0.58);
    const isEasy =
      !isSprinting &&
      !isStandingClimb &&
      !isSuperTuck &&
      !isHardPull &&
      (isNeutralized || rider.targetRole === 'recover' || isEasyEffort || isLightDraftCruise);

    let desiredState: RiderPoseStateId = 'steady';
    if (isSprinting) desiredState = 'sprint';
    else if (isStandingClimb) desiredState = 'standingClimb';
    else if (isSuperTuck) desiredState = 'superTuck';
    else if (isHardPull) desiredState = 'hardPull';
    else if (isEasy) desiredState = 'easy';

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

    // Smoothly damp continuous pose descriptor toward the active state's target
    dampPoseInPlace(state.currentPose, POSE_DESCRIPTORS[state.activePoseState], dt);
  }

  private getOrInitRiderState(
    riderId: string,
    initialDistM: number,
    initialLaneM: number
  ): RiderVisualState {
    let state = this.riderStateMap.get(riderId);
    if (!state) {
      // Deterministic ±4% variation [0.96 .. 1.04]; initialize directly to actual position (no fly-in)
      const h = hashStringFNV1a(riderId);
      state = {
        riderSeed: h,
        buildScale: 0.96 + (h % 81) / 1000,
        smoothDistM: initialDistM,
        smoothLaneM: initialLaneM,
        laneVelMps: 0,
        currentLean: 0,
        prevTargetLaneM: initialLaneM,
        activePoseState: 'steady',
        poseHoldTimerS: 0,
        superTuckCandidateTimerS: 0,
        telemetryInit: false,
        smoothPowerW: 0,
        smoothGradePct: 0,
        standingClimbActive: false,
        aiStandTimerSec: 2 + (h % 14),
        easyDurationSec: 0,
        casualSitUpTimerSec: 0,
        casualSitUpCooldownSec: 2 + ((h >>> 4) % 9),
        casualSitUpBlend: 0,
        headGlancePhase: ((h >>> 12) % 628) * 0.01,
        currentPose: createPoseDescriptorCopy(POSE_DESCRIPTORS.steady),
      };
      this.riderStateMap.set(riderId, state);
    }
    return state;
  }

  /**
   * Analytical 2-bone leg IK in sagittal (Y-Z) plane bending knee cleanly forward (+Z).
   */
  private solveTwoBoneKnee(
    hip: THREE.Vector3,
    ankle: THREE.Vector3,
    side: number,
    outKnee: THREE.Vector3
  ): void {
    const dz = ankle.z - hip.z;
    const dy = ankle.y - hip.y;
    const rawDist = Math.hypot(dz, dy);
    const maxReach = THIGH_LEN_M + CALF_LEN_M - 0.005;
    const d = clamp(rawDist, 0.14, maxReach);

    const invD = rawDist > 1e-5 ? 1 / rawDist : 1;
    const uz = dz * invD;
    const uy = dy * invD;

    const cosAlpha = clamp(
      (THIGH_LEN_M * THIGH_LEN_M + d * d - CALF_LEN_M * CALF_LEN_M) / (2 * THIGH_LEN_M * d),
      -1,
      1
    );
    const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

    // Forward perpendicular to downward hip->ankle vector is (-uy, uz) in (z, y)
    const kz = hip.z + (uz * cosAlpha - uy * sinAlpha) * THIGH_LEN_M;
    const ky = hip.y + (uy * cosAlpha + uz * sinAlpha) * THIGH_LEN_M;
    const kx = (hip.x + ankle.x) * 0.5 + side * 0.016;

    outKnee.set(kx, ky, kz);
  }

  /**
   * Analytical 2-bone arm IK in sagittal (Y-Z) plane bending elbow cleanly downward & back.
   */
  private solveTwoBoneElbow(
    shoulder: THREE.Vector3,
    hand: THREE.Vector3,
    side: number,
    flareX: number,
    outElbow: THREE.Vector3
  ): void {
    const maxReach = UPPER_ARM_LEN_M + FOREARM_LEN_M - 0.015;
    const dx3 = hand.x - shoulder.x;
    const dy3 = hand.y - shoulder.y;
    const dz3 = hand.z - shoulder.z;
    const dist3Sq = dx3 * dx3 + dy3 * dy3 + dz3 * dz3;
    if (dist3Sq > maxReach * maxReach) {
      const scale3 = maxReach / Math.sqrt(dist3Sq);
      hand.set(
        shoulder.x + dx3 * scale3,
        shoulder.y + dy3 * scale3,
        shoulder.z + dz3 * scale3
      );
    }

    const dz = hand.z - shoulder.z;
    const dy = hand.y - shoulder.y;
    const rawDist = Math.hypot(dz, dy);
    const d = clamp(rawDist, 0.14, maxReach);

    const invD = rawDist > 1e-5 ? 1 / rawDist : 1;
    const uz = dz * invD;
    const uy = dy * invD;

    const cosAlpha = clamp(
      (UPPER_ARM_LEN_M * UPPER_ARM_LEN_M + d * d - FOREARM_LEN_M * FOREARM_LEN_M) /
        (2 * UPPER_ARM_LEN_M * d),
      -1,
      1
    );
    const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

    // Backward-downward perpendicular to forward-down shoulder->hand vector is (uy, -uz) in (z, y)
    const ez = shoulder.z + (uz * cosAlpha + uy * sinAlpha) * UPPER_ARM_LEN_M;
    const ey = shoulder.y + (uy * cosAlpha - uz * sinAlpha) * UPPER_ARM_LEN_M;
    const ex = (shoulder.x + hand.x) * 0.5 + side * flareX;

    outElbow.set(ex, ey, ez);
  }

  /**
   * Positions a unit-Y limb InstancedMesh slot strictly from joint A to joint B in rider-local space.
   */
  private writeLimbInstance(
    mesh: THREE.InstancedMesh,
    slot: number,
    a: THREE.Vector3,
    b: THREE.Vector3,
    color: THREE.Color
  ): void {
    this.tmpDir.subVectors(b, a);
    const len = Math.max(0.02, this.tmpDir.length());
    this.tmpDir.divideScalar(len);
    this.tmpQuat.setFromUnitVectors(UP_Y, this.tmpDir);
    this.tmpScale.set(1, len, 1);

    this.tmpLocalMat.compose(a, this.tmpQuat, this.tmpScale);
    this.tmpWorldMat.multiplyMatrices(this.tmpRiderRootMat, this.tmpLocalMat);
    mesh.setMatrixAt(slot, this.tmpWorldMat);
    mesh.setColorAt(slot, color);
  }

  private writeHiddenRiderInstances(i: number): void {
    const z = this.zeroMat4;
    const s0 = i * 2;
    const s1 = s0 + 1;

    this.shadowMesh.setMatrixAt(i, z);
    this.bikeFrameMesh.setMatrixAt(i, z);
    this.pelvisMesh.setMatrixAt(i, z);
    this.torsoMesh.setMatrixAt(i, z);
    this.chestBandMesh.setMatrixAt(i, z);
    this.headMesh.setMatrixAt(i, z);
    this.helmetMesh.setMatrixAt(i, z);
    this.sunglassesMesh.setMatrixAt(i, z);

    this.wheelRimMesh.setMatrixAt(s0, z);
    this.wheelRimMesh.setMatrixAt(s1, z);
    this.wheelSpokeMesh.setMatrixAt(s0, z);
    this.wheelSpokeMesh.setMatrixAt(s1, z);
    this.upperArmMesh.setMatrixAt(s0, z);
    this.upperArmMesh.setMatrixAt(s1, z);
    this.forearmMesh.setMatrixAt(s0, z);
    this.forearmMesh.setMatrixAt(s1, z);
    this.thighMesh.setMatrixAt(s0, z);
    this.thighMesh.setMatrixAt(s1, z);
    this.calfMesh.setMatrixAt(s0, z);
    this.calfMesh.setMatrixAt(s1, z);
    this.sockShoeMesh.setMatrixAt(s0, z);
    this.sockShoeMesh.setMatrixAt(s1, z);
  }

  private markAllBuffersDirty(): void {
    this.shadowMesh.instanceMatrix.needsUpdate = true;
    this.bikeFrameMesh.instanceMatrix.needsUpdate = true;
    this.wheelRimMesh.instanceMatrix.needsUpdate = true;
    this.wheelSpokeMesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < this.coloredMeshes.length; i++) {
      const mesh = this.coloredMeshes[i];
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
      }
    }
  }
}
