/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { AeroPosture, RiderState } from '../types.ts';
import { STAGE_RACE_JERSEY_META } from '../stageRace.ts';
import { CourseSpline3D, createRoadFrame3D, type RoadFrame3D } from './courseSpline3d.ts';
import type { Render3DStylePreset } from './roadMeshBuilder.ts';

export const MAX_PELOTON_INSTANCES = 180;
// Compress 2D laneOffset [-1..+1] into a ~4.6m usable peloton corridor centered on 7.5m tarmac
export const PELOTON_LANE_OFFSET_TO_METERS = 2.3;

// Steering inertia, deadzone, longitudinal filter, lean & standing bike-rock constants
const LANE_DEADZONE_METERS = 0.10;
const MAX_LATERAL_VEL_MPS = 1.1;
const LANE_SMOOTH_RATE = 2.8;
const DIST_SMOOTH_RATE = 14.0;
const DIST_SNAP_THRESHOLD_METERS = 8.0;
const LEAN_SMOOTH_RATE = 3.2;
const MAX_CORNER_LEAN_RAD = 0.38;
const MAX_STEER_YAW_RAD = 0.14;
const STANDING_CLIMB_ROCK_RAD = (3.0 * Math.PI) / 180; // ±3.0 deg
const SPRINT_THROW_ROCK_RAD = (6.5 * Math.PI) / 180;   // ±6.5 deg

// True-to-life 700c metric road bike constants (origin = road contact point between wheels)
const WHEEL_RADIUS_M = 0.35;
const REAR_HUB_Z = -0.50;
const FRONT_HUB_Z = 0.50;
const HUB_Y = WHEEL_RADIUS_M; // 0.35m
const BB_Z = -0.06;
const BB_Y = 0.28;
const CRANK_LEN_M = 0.175;
const ANKLE_ABOVE_PEDAL_M = 0.055;

const THIGH_LEN_M = 0.48;
const CALF_LEN_M = 0.47;
const UPPER_ARM_LEN_M = 0.31;
const FOREARM_LEN_M = 0.30;

const UP_Y = new THREE.Vector3(0, 1, 0);
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);

export interface RiderVisualState {
  buildScale: number;
  smoothDistM: number;
  smoothLaneM: number;
  laneVelMps: number;
  currentLean: number;
  prevTargetLaneM: number;
}

interface RiderKitColors {
  jersey: THREE.Color;
  accent: THREE.Color;
  sleeve: THREE.Color;
  bib: THREE.Color;
  helmet: THREE.Color;
  skin: THREE.Color;
  sock: THREE.Color;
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

function safeSetColor(target: THREE.Color, hex: string | undefined, fallback: string): void {
  try {
    target.set(hex || fallback);
  } catch {
    target.set(fallback);
  }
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
function createSpokeDiscTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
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

function createBlobShadowTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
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
  const geom = new THREE.CylinderGeometry(0.184, 0.158, 0.34, 8, 1, false);
  geom.translate(0, 0.62, 0);

  const pos = geom.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const backArch = Math.sin(y * Math.PI) * 0.045;
    pos.setXYZ(i, x * 1.175, y, z * 0.775 - backArch);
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
 * Resolves exact kit colors matching cyclistRendererV2 / stageRace leader jerseys
 * into pre-allocated THREE.Color objects (zero allocations).
 */
function resolveRiderKitColors(rider: RiderState, out: RiderKitColors): void {
  const skinFallback = '#e5b899';
  safeSetColor(out.skin, rider.skinTone, skinFallback);

  if (rider.activeJersey && STAGE_RACE_JERSEY_META[rider.activeJersey]) {
    const meta = STAGE_RACE_JERSEY_META[rider.activeJersey];
    safeSetColor(out.jersey, meta.color, '#facc15');
    safeSetColor(out.accent, meta.strokeColor, '#0f172a');
    out.sleeve.copy(out.jersey);
    safeSetColor(out.helmet, rider.helmetColor || meta.color, meta.color);
    out.bib.setHex(0x1b202b);
    out.sock.setHex(0xf8fafc);
    return;
  }

  const teamKey = rider.team || rider.jerseyColor || 'default';
  const teamHash = hashStringFNV1a(teamKey);

  safeSetColor(out.jersey, rider.jerseyColor, '#38bdf8');
  safeSetColor(out.accent, rider.accentColor, '#f8fafc');

  // Match cyclistRendererV2 decoupled team helmet variety (team / pro white / stealth charcoal)
  const helmetVariant = (teamHash >>> 3) % 3;
  if (helmetVariant === 1) {
    out.helmet.setHex(0xf1f5f9);
  } else if (helmetVariant === 2) {
    out.helmet.setHex(0x262b38);
  } else {
    safeSetColor(out.helmet, rider.helmetColor || rider.jerseyColor, '#f1f5f9');
  }

  // Sleeve matches jersey or accent for yoke kits
  const sleeveVariant = teamHash % 5;
  if (sleeveVariant === 2) {
    out.sleeve.copy(out.accent);
  } else {
    out.sleeve.copy(out.jersey);
  }

  // Dark charcoal / navy bib shorts with subtle team tint
  const bibVariant = (teamHash >>> 5) % 3;
  if (bibVariant === 1) {
    out.bib.setHex(0x172033);
  } else if (bibVariant === 2) {
    out.bib.setHex(0x21242c);
  } else {
    out.bib.setHex(0x1b1e26);
  }

  // Pro high-sock color (crisp white or stealth charcoal)
  const sockVariant = (teamHash >>> 6) % 4;
  if (sockVariant === 2) {
    out.sock.setHex(0x232938);
  } else {
    out.sock.setHex(0xf8fafc);
  }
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
  private readonly spokeTex: THREE.CanvasTexture;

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

  // Per-rider smoothed visual kinematics & deterministic build scale (zero per-frame allocations)
  private readonly riderStateMap = new Map<string, RiderVisualState>();

  // Pre-allocated zero-GC scratch objects
  private readonly tmpFrame: RoadFrame3D = createRoadFrame3D();
  private readonly tmpLeftAxis = new THREE.Vector3();
  private readonly tmpUpAxis = new THREE.Vector3();
  private readonly tmpFwdAxis = new THREE.Vector3();
  private readonly tmpRootPos = new THREE.Vector3();
  private readonly tmpRootQuat = new THREE.Quaternion();
  private readonly tmpYawQuat = new THREE.Quaternion();
  private readonly tmpLeanQuat = new THREE.Quaternion();
  private readonly tmpRockQuat = new THREE.Quaternion();
  private readonly tmpHeadRollQuat = new THREE.Quaternion();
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
  private pulseClockSec = 0;

  constructor(maxRiders = MAX_PELOTON_INSTANCES) {
    this.root = new THREE.Group();
    this.root.name = 'peloton-3d-root';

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
    this.textures.push(shadowTex);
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
    this.textures.push(this.spokeTex);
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
      makeLambert({ color: 0xffffff }),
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

  public getRiderVisualState(riderId: string): Readonly<RiderVisualState> | undefined {
    return this.riderStateMap.get(riderId);
  }

  public resetState(): void {
    this.riderStateMap.clear();
  }

  public update(
    riders: RiderState[],
    spline: CourseSpline3D,
    selectedRiderId: string | null | undefined,
    dtSeconds: number
  ): void {
    const safeDt = clamp(Number.isFinite(dtSeconds) ? dtSeconds : 1 / 60, 0.001, 0.1);
    this.pulseClockSec += safeDt;

    const alphaDist = 1 - Math.exp(-DIST_SMOOTH_RATE * safeDt);
    const alphaLane = 1 - Math.exp(-LANE_SMOOTH_RATE * safeDt);
    const alphaLaneVel = 1 - Math.exp(-10.0 * safeDt);
    const laneVelDecay = Math.exp(-12.0 * safeDt);
    const alphaLean = 1 - Math.exp(-LEAN_SMOOTH_RATE * safeDt);

    const count = Math.min(riders.length, this.bikeFrameMesh.instanceMatrix.count);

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
      const rawDistM = Number.isFinite(rider.distance) ? rider.distance : 0;
      const targetLaneM = clamp(rider.laneOffset || 0, -1.0, 1.0) * PELOTON_LANE_OFFSET_TO_METERS;
      const state = this.getOrInitRiderState(riderKey, rawDistM, targetLaneM);

      // 1. Longitudinal micro-surge smoothing (snap on >8m teleports/resets)
      const distDelta = rawDistM - state.smoothDistM;
      const didSnap = Math.abs(distDelta) > DIST_SNAP_THRESHOLD_METERS;
      if (didSnap) {
        state.smoothDistM = rawDistM;
        state.smoothLaneM = targetLaneM;
        state.laneVelMps = 0;
        state.currentLean = 0;
      } else {
        state.smoothDistM += distDelta * alphaDist;
      }

      // 2. Lateral deadzone (0.10m) + critically damped steering with ±1.1 m/s velocity cap
      if (!didSnap) {
        const laneDelta = targetLaneM - state.smoothLaneM;
        if (Math.abs(laneDelta) >= LANE_DEADZONE_METERS) {
          const desiredStep = laneDelta * alphaLane;
          const clampedVel = clamp(desiredStep / safeDt, -MAX_LATERAL_VEL_MPS, MAX_LATERAL_VEL_MPS);
          state.laneVelMps += (clampedVel - state.laneVelMps) * alphaLaneVel;
          state.laneVelMps = clamp(state.laneVelMps, -MAX_LATERAL_VEL_MPS, MAX_LATERAL_VEL_MPS);
          const nextLane = state.smoothLaneM + state.laneVelMps * safeDt;
          if ((laneDelta > 0 && nextLane > targetLaneM) || (laneDelta < 0 && nextLane < targetLaneM)) {
            state.smoothLaneM = targetLaneM;
            state.laneVelMps = 0;
          } else {
            state.smoothLaneM = nextLane;
          }
        } else {
          state.laneVelMps *= laneVelDecay;
        }
      }
      state.prevTargetLaneM = targetLaneM;

      spline.sampleRoadFrame(state.smoothDistM, state.smoothLaneM, this.tmpFrame);

      const f = this.tmpFrame;
      // Right-handed basis aligned to CourseSpline3D:
      // local +Z = forward (tangent), local +Y = road normal (up), local +X = -right (rider-left; det = +1)
      this.tmpLeftAxis.set(-f.right.x, -f.right.y, -f.right.z).normalize();
      this.tmpUpAxis.set(f.up.x, f.up.y, f.up.z).normalize();
      this.tmpFwdAxis.set(f.tangent.x, f.tangent.y, f.tangent.z).normalize();

      this.tmpBasisMat.makeBasis(this.tmpLeftAxis, this.tmpUpAxis, this.tmpFwdAxis);
      this.tmpRootQuat.setFromRotationMatrix(this.tmpBasisMat);

      // Subtle forward-looking steering yaw so lane changes arc naturally instead of crab-walking
      const speed = Math.max(0, rider.speed || 0);
      const steerYaw = clamp(
        state.laneVelMps / Math.max(4.5, speed),
        -MAX_STEER_YAW_RAD,
        MAX_STEER_YAW_RAD
      );
      if (Math.abs(steerYaw) > 0.0005) {
        // Positive laneVelMps moves toward road-right (-X), which is negative rotation around +Y
        this.tmpYawQuat.setFromAxisAngle(UP_Y, -steerYaw);
        this.tmpRootQuat.multiply(this.tmpYawQuat);
      }

      // 3. Contact blob shadow & player highlight ring flush on road plane (follows steering yaw, un-leaned)
      this.tmpPosA.set(
        f.position.x + this.tmpUpAxis.x * 0.025,
        f.position.y + this.tmpUpAxis.y * 0.025,
        f.position.z + this.tmpUpAxis.z * 0.025
      );
      this.tmpLocalMat.makeRotationFromQuaternion(this.tmpRootQuat).multiply(this.tmpLayFlat);
      this.tmpQuat.setFromRotationMatrix(this.tmpLocalMat);
      this.tmpScale.set(1, 1, 1);
      this.tmpWorldMat.compose(this.tmpPosA, this.tmpQuat, this.tmpScale);
      this.shadowMesh.setMatrixAt(i, this.tmpWorldMat);

      const isFocusRider = selectedRiderId ? rider.id === selectedRiderId : rider.isPlayer;
      if (isFocusRider && !ringShown) {
        this.playerRingMesh.visible = true;
        this.playerRingMesh.position.set(
          f.position.x + this.tmpUpAxis.x * 0.04,
          f.position.y + this.tmpUpAxis.y * 0.04,
          f.position.z + this.tmpUpAxis.z * 0.04
        );
        this.playerRingMesh.quaternion.copy(this.tmpQuat);
        const pulse = 1.0 + 0.065 * Math.sin(this.pulseClockSec * 4.5);
        this.playerRingMesh.scale.set(pulse, pulse, 1);
        (this.playerRingMesh.material as THREE.MeshBasicMaterial).opacity =
          0.76 + 0.16 * Math.sin(this.pulseClockSec * 4.5);
        ringShown = true;
      }

      // 4. Heavily damped macro-curvature corner lean (inward around +Z, clamped to ±0.38 rad)
      const targetLean = clamp(
        f.curvature * speed * speed * 0.036,
        -MAX_CORNER_LEAN_RAD,
        MAX_CORNER_LEAN_RAD
      );
      state.currentLean += (targetLean - state.currentLean) * alphaLean;
      if (Math.abs(state.currentLean) > 0.0005) {
        this.tmpLeanQuat.setFromAxisAngle(AXIS_Z, state.currentLean);
        this.tmpRootQuat.multiply(this.tmpLeanQuat);
      }

      const buildScale = state.buildScale;
      const pedalAngle = Number.isFinite(rider.pedalAngle) ? rider.pedalAngle : 0;
      const posture: AeroPosture = rider.posture || 'hoods';
      const isStanding = posture === 'standing';
      const isSuperTuck = posture === 'super-tuck';

      // Tamed out-of-the-saddle bike rock (±3.0° standing climb, ±6.5° sprint throw) pivoting around y = 0
      const isSprintThrow =
        isStanding &&
        ((rider.sprintElapsedSeconds ?? 0) > 0 ||
          speed > 13.5 ||
          (rider.power || 0) >= Math.max(550, (rider.criticalPower || 300) * 1.45));
      const rockAmplitude = isSprintThrow ? SPRINT_THROW_ROCK_RAD : STANDING_CLIMB_ROCK_RAD;
      const bikeRockAngle = isStanding ? -rockAmplitude * Math.sin(pedalAngle) : 0;
      // Keep upper torso noticeably steadier than the bike rocking beneath it
      const bodySwayAngle = isStanding ? 0.16 * bikeRockAngle : 0;

      // Rider root transform (pinned strictly to tire contact point (0,0,0))
      this.tmpRootPos.set(f.position.x, f.position.y, f.position.z);
      this.tmpRootScale.set(buildScale, buildScale, buildScale);
      if (Math.abs(bodySwayAngle) > 0.0005) {
        this.tmpRockQuat.setFromAxisAngle(AXIS_Z, bodySwayAngle);
        this.tmpQuatB.copy(this.tmpRootQuat).multiply(this.tmpRockQuat);
        this.tmpRiderRootMat.compose(this.tmpRootPos, this.tmpQuatB, this.tmpRootScale);
      } else {
        this.tmpRiderRootMat.compose(this.tmpRootPos, this.tmpRootQuat, this.tmpRootScale);
      }

      // Bike root transform (pivots strictly around road contact line y = 0)
      if (Math.abs(bikeRockAngle) > 0.0005) {
        this.tmpRockQuat.setFromAxisAngle(AXIS_Z, bikeRockAngle);
        this.tmpQuatB.copy(this.tmpRootQuat).multiply(this.tmpRockQuat);
        this.tmpBikeRootMat.compose(this.tmpRootPos, this.tmpQuatB, this.tmpRootScale);
      } else {
        this.tmpBikeRootMat.copy(this.tmpRiderRootMat);
      }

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

      // Resolve dynamic kit & skin colors
      resolveRiderKitColors(rider, this.kitColors);

      // 8–13. Core Posture Geometry (Pelvis, Torso, Chest Band, Head, Helmet, Sunglasses)
      const doubleBob = Math.cos(pedalAngle * 2);
      const effortBob = isStanding ? 0.014 * doubleBob : 0.004 * doubleBob;

      let handX = 0.20;
      let handY = 0.96;
      let handZ = 0.46;
      let elbowFlare = 0.032;

      if (isStanding) {
        this.vHipCenter.set(0, 1.13 + effortBob, -0.11);
        this.vShoulderCenter.set(0, 1.46 + effortBob * 0.65, 0.25);
        this.vHeadCenter.set(0, 1.58 + effortBob * 0.4, 0.36);
        if (speed > 13.5) {
          handY = 0.83;
          handZ = 0.43;
        }
      } else if (isSuperTuck) {
        this.vHipCenter.set(0, 0.89, -0.05);
        this.vShoulderCenter.set(0, 1.08, 0.30);
        this.vHeadCenter.set(0, 1.18, 0.43);
        handX = 0.14;
        handY = 0.94;
        handZ = 0.43;
        elbowFlare = 0.008;
      } else if (posture === 'aero-tuck') {
        this.vHipCenter.set(0, 1.02, -0.21);
        this.vShoulderCenter.set(0, 1.22 + effortBob, 0.23);
        this.vHeadCenter.set(0, 1.32 + effortBob * 0.6, 0.36);
        handX = 0.16;
        handY = 0.95;
        handZ = 0.47;
        elbowFlare = 0.010;
      } else if (posture === 'drops') {
        this.vHipCenter.set(0, 1.03, -0.22);
        this.vShoulderCenter.set(0, 1.25 + effortBob, 0.21);
        this.vHeadCenter.set(0, 1.36 + effortBob * 0.6, 0.33);
        handX = 0.20;
        handY = 0.82;
        handZ = 0.43;
        elbowFlare = 0.024;
      } else {
        // Default 'hoods' posture
        this.vHipCenter.set(0, 1.03, -0.24);
        this.vShoulderCenter.set(0, 1.37 + effortBob, 0.16);
        this.vHeadCenter.set(0, 1.49 + effortBob * 0.6, 0.27);
      }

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

      // Head, Aero Helmet, Sunglasses (counter-rolled against bodySway so head stays level & steady)
      const headPitch = isSuperTuck ? -0.14 : posture === 'drops' || posture === 'aero-tuck' ? -0.10 : -0.04;
      this.tmpQuat.setFromAxisAngle(AXIS_X, headPitch);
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
      const effectivePedalPhase = isSuperTuck ? Math.PI * 0.5 : pedalAngle;
      const relBikeRock = bikeRockAngle - bodySwayAngle;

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
        const pedalY = BB_Y + CRANK_LEN_M * Math.cos(legPhase);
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

        // --- ARM 2-BONE IK (Shoulder -> Elbow -> Handlebar Grip) ---
        this.vShoulder.set(
          this.vShoulderCenter.x + side * 0.175,
          this.vShoulderCenter.y - 0.02,
          this.vShoulderCenter.z
        );
        const barRockX = -Math.sin(relBikeRock) * handY;
        this.vHand.set(side * handX + barRockX, handY, handZ);

        this.solveTwoBoneElbow(this.vShoulder, this.vHand, side, elbowFlare, this.vElbow);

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
        buildScale: 0.96 + (h % 81) / 1000,
        smoothDistM: initialDistM,
        smoothLaneM: initialLaneM,
        laneVelMps: 0,
        currentLean: 0,
        prevTargetLaneM: initialLaneM,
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
    const dz = hand.z - shoulder.z;
    const dy = hand.y - shoulder.y;
    const rawDist = Math.hypot(dz, dy);
    const maxReach = UPPER_ARM_LEN_M + FOREARM_LEN_M - 0.005;
    const d = clamp(rawDist, 0.10, maxReach);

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
