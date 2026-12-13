/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { NeutralPaceCarState } from '../types.ts';
import { CourseSpline3D, createRoadFrame3D, type RoadFrame3D } from './courseSpline3d.ts';
import type { Render3DStylePreset } from './roadMeshBuilder.ts';

/**
 * Center the 4.20m estate car slightly ahead of paceCar.distance so its rear bumper
 * (at local z = -2.05m -> distance + PACE_CAR_CENTER_AHEAD_M - 2.05 = distance - 1.20m)
 * maintains ~0.95m crisp daylight gap ahead of a lead cyclist's front tire at bumper ceiling (distance - 2.15m).
 */
export const PACE_CAR_CENTER_AHEAD_M = 0.85;
export const PACE_CAR_HALF_WHEELBASE_M = 1.45;
export const PACE_CAR_LANE_OFFSET_TO_METERS = 3.5;
export const PACE_CAR_WHEEL_RADIUS_M = 0.33;
export const PACE_CAR_BEACON_PERIOD_SEC = 0.24;

const UP_Y = new THREE.Vector3(0, 1, 0);

const BEACON_COLOR_BRIGHT = 0xfef08a;
const BEACON_COLOR_AMBER = 0xf59e0b;
const FLAG_COLOR_ACTIVE = 0xef4444;
const FLAG_COLOR_RELEASED = 0xf8fafc;

export interface PaceCarHudAnchor3D {
  visible: boolean;
  active: boolean;
  powerWatts: number;
  fadeAlpha: number;
  x: number;
  y: number;
  z: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function mergeColoredParts(
  parts: Array<{ geom: THREE.BufferGeometry; color: number }>
): THREE.BufferGeometry {
  const expanded: Array<{ pos: Float32Array; norm: Float32Array; col: Float32Array }> = [];
  let totalVerts = 0;
  const c = new THREE.Color();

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
    c.setHex(parts[i].color);

    for (let v = 0; v < count; v++) {
      const k = v * 3;
      pos[k] = posAttr.getX(v);
      pos[k + 1] = posAttr.getY(v);
      pos[k + 2] = posAttr.getZ(v);
      norm[k] = normAttr.getX(v);
      norm[k + 1] = normAttr.getY(v);
      norm[k + 2] = normAttr.getZ(v);
      col[k] = c.r;
      col[k + 1] = c.g;
      col[k + 2] = c.b;
    }

    expanded.push({ pos, norm, col });
    totalVerts += count;
    if (src !== parts[i].geom) src.dispose();
    parts[i].geom.dispose();
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outCol = new Float32Array(totalVerts * 3);
  let off = 0;
  for (let i = 0; i < expanded.length; i++) {
    outPos.set(expanded[i].pos, off);
    outNorm.set(expanded[i].norm, off);
    outCol.set(expanded[i].col, off);
    off += expanded[i].pos.length;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  merged.computeBoundingSphere();
  return merged;
}

function addBoxPart(
  parts: Array<{ geom: THREE.BufferGeometry; color: number }>,
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  color: number,
  rotX = 0
): void {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rotX !== 0) g.rotateX(rotX);
  g.translate(x, y, z);
  parts.push({ geom: g, color });
}

function createPaceCarBodyGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];

  const trimDark = 0x991b1b;
  const crimsonMain = 0xdc2626;
  const hoodHighlight = 0xef4444;
  const cabinRed = 0xb91c1c;
  const stripeWhite = 0xf8fafc;
  const underDark = 0x1e293b;
  const grilleDark = 0x0f172a;
  const alloySilver = 0xcbd5e1;
  const flagpoleWhite = 0xe2e8f0;

  // Inner underbody spine recessed inside wheel wells (|x| <= 0.56)
  addBoxPart(parts, 1.12, 0.24, 4.10, 0, 0.34, 0.04, underDark);

  // Lower crimson rocker trim between axles + front/rear valances (clear of wheel cutouts)
  addBoxPart(parts, 1.84, 0.20, 1.78, 0, 0.34, 0.02, trimDark);
  addBoxPart(parts, 1.84, 0.22, 0.28, 0, 0.33, -1.91, trimDark); // rear bumper apron
  addBoxPart(parts, 1.84, 0.22, 0.30, 0, 0.33, 1.98, trimDark); // front splitter bumper
  addBoxPart(parts, 1.86, 0.09, 0.14, 0, 0.31, -2.04, trimDark);
  addBoxPart(parts, 1.86, 0.09, 0.14, 0, 0.31, 2.10, trimDark);

  // Wheel arch brow fenders above wheel cutouts
  for (const side of [-1, 1]) {
    addBoxPart(parts, 0.14, 0.14, 0.88, side * 0.84, 0.72, -1.32, trimDark);
    addBoxPart(parts, 0.14, 0.14, 0.88, side * 0.84, 0.72, 1.36, trimDark);
  }

  // Main Tour Direttore crimson lower & upper waist body
  addBoxPart(parts, 1.82, 0.42, 4.14, 0, 0.67, 0.04, crimsonMain);
  addBoxPart(parts, 1.76, 0.16, 4.02, 0, 0.94, 0.02, crimsonMain);

  // Gently sloped bright crimson hood crown
  addBoxPart(parts, 1.66, 0.10, 1.24, 0, 0.99, 1.36, hoodHighlight, 0.075);

  // Official White Racing Door Stripes + Hood Center Accent + Tailgate Trim
  for (const side of [-1, 1]) {
    addBoxPart(parts, 0.03, 0.08, 4.02, side * 0.915, 0.69, 0.04, stripeWhite);
  }
  addBoxPart(parts, 0.28, 0.02, 1.18, 0, 1.045, 1.37, stripeWhite, 0.075);
  addBoxPart(parts, 1.46, 0.06, 0.03, 0, 0.69, -2.045, stripeWhite);

  // Estate / Wagon Cabin Frame, Pillars & Roof
  addBoxPart(parts, 1.48, 0.08, 2.28, 0, 1.40, -0.56, cabinRed); // roof cap
  addBoxPart(parts, 1.40, 0.03, 2.04, 0, 1.445, -0.58, hoodHighlight); // roof crown
  addBoxPart(parts, 1.46, 0.40, 0.24, 0, 1.18, -1.60, cabinRed); // D-pillar estate rear
  addBoxPart(parts, 1.48, 0.40, 0.18, 0, 1.18, -0.34, cabinRed); // B-pillar center
  for (const side of [-1, 1]) {
    // A-pillar rake + C-pillar + door mirrors
    addBoxPart(parts, 0.12, 0.44, 0.14, side * 0.68, 1.18, 0.56, cabinRed, -0.36);
    addBoxPart(parts, 0.12, 0.40, 0.16, side * 0.69, 1.18, -1.04, cabinRed);
    addBoxPart(parts, 0.18, 0.09, 0.12, side * 0.93, 0.99, 0.54, trimDark);
  }

  // Rear sporty estate roof spoiler
  addBoxPart(parts, 1.46, 0.06, 0.20, 0, 1.44, -1.78, trimDark, 0.12);

  // Front grille + chrome crossbar + European license plates + twin exhausts
  addBoxPart(parts, 0.96, 0.24, 0.05, 0, 0.64, 2.11, grilleDark);
  addBoxPart(parts, 0.90, 0.03, 0.06, 0, 0.66, 2.12, alloySilver);
  addBoxPart(parts, 0.52, 0.12, 0.025, 0, 0.49, 2.13, stripeWhite); // front plate
  addBoxPart(parts, 0.52, 0.13, 0.025, 0, 0.54, -2.05, stripeWhite); // rear plate
  for (const side of [-1, 1]) {
    const ex = new THREE.CylinderGeometry(0.036, 0.036, 0.14, 6);
    ex.rotateX(Math.PI / 2);
    ex.translate(side * 0.50, 0.25, -2.06);
    parts.push({ geom: ex, color: alloySilver });
  }

  // Roof Beacon Lightbar Mounting Rail
  addBoxPart(parts, 1.14, 0.05, 0.26, 0, 1.47, -0.04, underDark);
  addBoxPart(parts, 0.36, 0.10, 0.22, 0, 1.54, -0.04, underDark);

  // Rear-left Commissaire Flagpole Mast (matches 2D rear-left roof mast)
  const mast = new THREE.CylinderGeometry(0.016, 0.020, 0.58, 6);
  mast.translate(0.52, 1.71, -1.56);
  parts.push({ geom: mast, color: flagpoleWhite });

  return mergeColoredParts(parts);
}

function createPaceCarGlassGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  const tintDark = 0x0f172a;
  const glareBlue = 0x38bdf8;

  // Slightly inset dark glass core inside cabin + raked windshield + rear tailgate glass
  addBoxPart(parts, 1.40, 0.36, 2.10, 0, 1.18, -0.56, tintDark);
  addBoxPart(parts, 1.34, 0.38, 0.14, 0, 1.18, 0.57, tintDark, -0.36);
  addBoxPart(parts, 1.30, 0.32, 0.10, 0, 1.19, -1.70, tintDark, 0.24);

  // Crisp cyan sky reflection streak on front windshield & right-side glass
  addBoxPart(parts, 0.30, 0.22, 0.03, 0.26, 1.21, 0.64, glareBlue, -0.36);
  addBoxPart(parts, 0.02, 0.18, 0.42, -0.71, 1.21, 0.12, glareBlue);

  return mergeColoredParts(parts);
}

function createPaceCarLightsGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  const headlightCol = 0xfef08a;
  const taillightCol = 0xff3b3b;
  const taillightInner = 0xfca5a5;

  for (const side of [-1, 1]) {
    // Front twin warm headlights
    addBoxPart(parts, 0.32, 0.12, 0.04, side * 0.68, 0.72, 2.11, headlightCol);
    // Rear glowing crimson taillight housings + inner reverse/bright accent
    addBoxPart(parts, 0.30, 0.13, 0.04, side * 0.70, 0.74, -2.04, taillightCol);
    addBoxPart(parts, 0.12, 0.07, 0.045, side * 0.64, 0.74, -2.045, taillightInner);
  }
  // High-mount third brake light inside spoiler edge
  addBoxPart(parts, 0.42, 0.045, 0.03, 0, 1.41, -1.87, taillightCol);

  return mergeColoredParts(parts);
}

function createPaceCarWheelGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  const rubberBlack = 0x09090b;
  const alloySilver = 0xcbd5e1;
  const spokeSlate = 0x475569;

  const tire = new THREE.CylinderGeometry(
    PACE_CAR_WHEEL_RADIUS_M,
    PACE_CAR_WHEEL_RADIUS_M,
    0.24,
    14
  );
  tire.rotateZ(Math.PI / 2);
  parts.push({ geom: tire, color: rubberBlack });

  const rim = new THREE.CylinderGeometry(0.19, 0.19, 0.25, 10);
  rim.rotateZ(Math.PI / 2);
  parts.push({ geom: rim, color: alloySilver });

  // 2 crossed alloy spoke bars protruding slightly so spinning rotation is clearly visible
  for (let k = 0; k < 2; k++) {
    const bar = new THREE.BoxGeometry(0.26, 0.045, 0.34);
    bar.rotateX((k * Math.PI) / 2);
    parts.push({ geom: bar, color: spokeSlate });
  }

  return mergeColoredParts(parts);
}

function createContactShadowTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const grad = ctx.createRadialGradient(64, 64, 8, 64, 64, 60);
  grad.addColorStop(0.0, 'rgba(9, 13, 22, 0.90)');
  grad.addColorStop(0.55, 'rgba(9, 13, 22, 0.55)');
  grad.addColorStop(1.0, 'rgba(9, 13, 22, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Articulated low-poly Tour Direttore / Commissaire Pace Car renderer.
 * Mirrors the 2D car geometry, alternating beacon lightbar, rear roof flag,
 * bumper gap clearance, left-shoulder KM 0 exit, and 3s post-KM 0 fade.
 */
export class PaceCarRenderer3D {
  public readonly root: THREE.Group;

  private readonly carGroup: THREE.Group;
  private readonly bodyMesh: THREE.Mesh;
  private readonly glassMesh: THREE.Mesh;
  private readonly lightsMesh: THREE.Mesh;
  private readonly beaconLeftMesh: THREE.Mesh;
  private readonly beaconRightMesh: THREE.Mesh;
  private readonly flagPivot: THREE.Group;
  private readonly flagMesh: THREE.Mesh;
  private readonly shadowMesh: THREE.Mesh;

  private readonly frontLeftSteerPivot: THREE.Group;
  private readonly frontRightSteerPivot: THREE.Group;
  private readonly wheelMeshes: THREE.Mesh[];

  private readonly bodyMat: THREE.MeshLambertMaterial;
  private readonly glassMat: THREE.MeshLambertMaterial;
  private readonly lightsMat: THREE.MeshBasicMaterial;
  private readonly beaconLeftMat: THREE.MeshBasicMaterial;
  private readonly beaconRightMat: THREE.MeshBasicMaterial;
  private readonly flagMat: THREE.MeshLambertMaterial;
  private readonly wheelMat: THREE.MeshLambertMaterial;
  private readonly shadowMat: THREE.MeshBasicMaterial;
  private readonly fadeMaterials: Array<THREE.MeshLambertMaterial | THREE.MeshBasicMaterial>;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly shadowTexture: THREE.CanvasTexture | null;

  // Smoothing & telemetry state
  private initialized = false;
  private smoothLaneM = 0;
  private prevDistM = 0;
  private lastFlashState: boolean | null = null;
  private lastFlagActive: boolean | null = null;
  private lastFadeAlpha = 1;
  private wasFading = false;
  private disposed = false;

  // Zero-GC scratch objects
  private readonly tmpFrontFrame: RoadFrame3D = createRoadFrame3D();
  private readonly tmpRearFrame: RoadFrame3D = createRoadFrame3D();
  private readonly tmpMidPos = new THREE.Vector3();
  private readonly tmpLeft = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpBasisMat = new THREE.Matrix4();
  private readonly tmpYawQuat = new THREE.Quaternion();
  private readonly tmpTargetQuat = new THREE.Quaternion();
  private readonly tmpHudLocal = new THREE.Vector3(0, 2.38, -0.20);
  private readonly tmpHudWorld = new THREE.Vector3();

  private readonly hudAnchor: PaceCarHudAnchor3D = {
    visible: false,
    active: false,
    powerWatts: 250,
    fadeAlpha: 0,
    x: 0,
    y: 0,
    z: 0,
  };

  constructor() {
    this.root = new THREE.Group();
    this.root.name = 'pace-car-3d-root';

    this.carGroup = new THREE.Group();
    this.carGroup.name = 'pace-car-3d-vehicle';
    this.carGroup.visible = false;
    this.root.add(this.carGroup);

    const bodyGeom = createPaceCarBodyGeometry();
    const glassGeom = createPaceCarGlassGeometry();
    const lightsGeom = createPaceCarLightsGeometry();
    const wheelGeom = createPaceCarWheelGeometry();
    const beaconGeom = new THREE.BoxGeometry(0.36, 0.11, 0.22);
    const flagGeom = new THREE.PlaneGeometry(0.42, 0.25, 2, 1);
    flagGeom.rotateY(Math.PI / 2);
    flagGeom.translate(0, 0, -0.21);
    const shadowGeom = new THREE.PlaneGeometry(2.35, 4.85, 1, 1);
    shadowGeom.rotateX(-Math.PI / 2);

    this.geometries.push(
      bodyGeom,
      glassGeom,
      lightsGeom,
      wheelGeom,
      beaconGeom,
      flagGeom,
      shadowGeom
    );

    this.bodyMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      fog: true,
    });
    this.glassMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      fog: true,
    });
    this.lightsMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      fog: true,
    });
    this.beaconLeftMat = new THREE.MeshBasicMaterial({
      color: BEACON_COLOR_BRIGHT,
      fog: true,
    });
    this.beaconRightMat = new THREE.MeshBasicMaterial({
      color: BEACON_COLOR_AMBER,
      fog: true,
    });
    this.flagMat = new THREE.MeshLambertMaterial({
      color: FLAG_COLOR_ACTIVE,
      side: THREE.DoubleSide,
      fog: true,
    });
    this.wheelMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      fog: true,
    });

    this.shadowTexture = createContactShadowTexture();
    this.shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTexture,
      color: 0x090d16,
      transparent: true,
      opacity: this.shadowTexture ? 0.50 : 0.35,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      fog: true,
    });

    this.fadeMaterials = [
      this.bodyMat,
      this.glassMat,
      this.lightsMat,
      this.beaconLeftMat,
      this.beaconRightMat,
      this.flagMat,
      this.wheelMat,
    ];
    this.materials.push(...this.fadeMaterials, this.shadowMat);

    this.bodyMesh = new THREE.Mesh(bodyGeom, this.bodyMat);
    this.bodyMesh.name = 'pace-car-body';
    this.bodyMesh.castShadow = true;
    this.glassMesh = new THREE.Mesh(glassGeom, this.glassMat);
    this.glassMesh.name = 'pace-car-glass';
    this.glassMesh.castShadow = true;
    this.lightsMesh = new THREE.Mesh(lightsGeom, this.lightsMat);
    this.lightsMesh.name = 'pace-car-lights';

    this.beaconLeftMesh = new THREE.Mesh(beaconGeom, this.beaconLeftMat);
    this.beaconLeftMesh.name = 'pace-car-beacon-left';
    this.beaconLeftMesh.position.set(0.35, 1.54, -0.04);

    this.beaconRightMesh = new THREE.Mesh(beaconGeom, this.beaconRightMat);
    this.beaconRightMesh.name = 'pace-car-beacon-right';
    this.beaconRightMesh.position.set(-0.35, 1.54, -0.04);

    this.flagPivot = new THREE.Group();
    this.flagPivot.name = 'pace-car-flag-pivot';
    this.flagPivot.position.set(0.52, 1.85, -1.56);
    this.flagMesh = new THREE.Mesh(flagGeom, this.flagMat);
    this.flagMesh.name = 'pace-car-flag';
    this.flagMesh.castShadow = true;
    this.flagPivot.add(this.flagMesh);

    this.shadowMesh = new THREE.Mesh(shadowGeom, this.shadowMat);
    this.shadowMesh.name = 'pace-car-shadow';
    this.shadowMesh.position.set(0, 0.025, 0.02);

    this.carGroup.add(
      this.shadowMesh,
      this.bodyMesh,
      this.glassMesh,
      this.lightsMesh,
      this.beaconLeftMesh,
      this.beaconRightMesh,
      this.flagPivot
    );

    // 4 wheels: front pair nested under steering pivots
    this.frontLeftSteerPivot = new THREE.Group();
    this.frontLeftSteerPivot.name = 'pace-car-steer-fl';
    this.frontLeftSteerPivot.position.set(0.78, PACE_CAR_WHEEL_RADIUS_M, 1.36);

    this.frontRightSteerPivot = new THREE.Group();
    this.frontRightSteerPivot.name = 'pace-car-steer-fr';
    this.frontRightSteerPivot.position.set(-0.78, PACE_CAR_WHEEL_RADIUS_M, 1.36);

    const wheelFL = new THREE.Mesh(wheelGeom, this.wheelMat);
    wheelFL.name = 'pace-car-wheel-fl';
    wheelFL.castShadow = true;
    this.frontLeftSteerPivot.add(wheelFL);

    const wheelFR = new THREE.Mesh(wheelGeom, this.wheelMat);
    wheelFR.name = 'pace-car-wheel-fr';
    wheelFR.castShadow = true;
    this.frontRightSteerPivot.add(wheelFR);

    const wheelRL = new THREE.Mesh(wheelGeom, this.wheelMat);
    wheelRL.name = 'pace-car-wheel-rl';
    wheelRL.castShadow = true;
    wheelRL.position.set(0.78, PACE_CAR_WHEEL_RADIUS_M, -1.32);

    const wheelRR = new THREE.Mesh(wheelGeom, this.wheelMat);
    wheelRR.name = 'pace-car-wheel-rr';
    wheelRR.castShadow = true;
    wheelRR.position.set(-0.78, PACE_CAR_WHEEL_RADIUS_M, -1.32);

    this.wheelMeshes = [wheelFL, wheelFR, wheelRL, wheelRR];
    this.carGroup.add(this.frontLeftSteerPivot, this.frontRightSteerPivot, wheelRL, wheelRR);
  }

  public update(
    paceCar: NeutralPaceCarState | null | undefined,
    spline: CourseSpline3D,
    dt: number,
    clockSec: number,
    overrideDistM?: number
  ): void {
    if (this.disposed) return;

    if (!paceCar || !paceCar.visible) {
      this.hideCar();
      return;
    }

    const fadeAlpha = paceCar.active
      ? 1
      : Math.max(0, Math.min(1, 1 - Math.max(0, paceCar.exitElapsedSec - 1.9) / 1.1));
    if (fadeAlpha <= 0.02) {
      this.hideCar();
      return;
    }

    const rawDtFinite = Number.isFinite(dt) ? dt : 1 / 60;
    const safeDt = rawDtFinite <= 0 ? 0 : clamp(rawDtFinite, 0, 0.1);
    const rawDistM =
      typeof overrideDistM === 'number' && Number.isFinite(overrideDistM)
        ? overrideDistM
        : Number.isFinite(paceCar.distance)
        ? paceCar.distance
        : 0;
    const targetLaneM = clamp(paceCar.laneOffset || 0, -1, 1) * PACE_CAR_LANE_OFFSET_TO_METERS;

    const isSnap = !this.initialized || Math.abs(rawDistM - this.prevDistM) > 20;
    let laneVelMps = 0;
    if (isSnap) {
      this.smoothLaneM = targetLaneM;
      this.initialized = true;
    } else if (safeDt > 0) {
      const alpha = 1 - Math.exp(-7.0 * safeDt);
      const prevLane = this.smoothLaneM;
      this.smoothLaneM = prevLane + (targetLaneM - prevLane) * alpha;
      laneVelMps = (this.smoothLaneM - prevLane) / Math.max(0.001, safeDt);
    }
    this.prevDistM = rawDistM;

    const speed = Math.max(4, Number.isFinite(paceCar.speed) ? paceCar.speed : 8.5);
    const steerYawRad = clamp(laneVelMps / speed, -0.22, 0.22);

    // Two-axle sampling (±1.45m wheelbase centered ahead of peloton bumper gap)
    const centerDistM = rawDistM + PACE_CAR_CENTER_AHEAD_M;
    spline.sampleRoadFrame(
      centerDistM + PACE_CAR_HALF_WHEELBASE_M,
      this.smoothLaneM,
      this.tmpFrontFrame
    );
    spline.sampleRoadFrame(
      centerDistM - PACE_CAR_HALF_WHEELBASE_M,
      this.smoothLaneM,
      this.tmpRearFrame
    );
    const ff = this.tmpFrontFrame;
    const rf = this.tmpRearFrame;

    this.tmpMidPos.set(
      0.5 * (ff.position.x + rf.position.x),
      0.5 * (ff.position.y + rf.position.y),
      0.5 * (ff.position.z + rf.position.z)
    );

    // Right-handed wheelbase basis: +Z = forward (front - rear), +Y = averaged normal, +X = driver-left
    this.tmpFwd.set(
      ff.position.x - rf.position.x,
      ff.position.y - rf.position.y,
      ff.position.z - rf.position.z
    );
    if (this.tmpFwd.lengthSq() > 1e-8) {
      this.tmpFwd.normalize();
    } else {
      this.tmpFwd.set(ff.tangent.x, ff.tangent.y, ff.tangent.z).normalize();
    }

    this.tmpUp.set(ff.up.x + rf.up.x, ff.up.y + rf.up.y, ff.up.z + rf.up.z);
    if (this.tmpUp.lengthSq() > 1e-8) {
      this.tmpUp.normalize();
    } else {
      this.tmpUp.set(ff.up.x, ff.up.y, ff.up.z).normalize();
    }

    this.tmpLeft.crossVectors(this.tmpUp, this.tmpFwd);
    if (this.tmpLeft.lengthSq() > 1e-8) {
      this.tmpLeft.normalize();
    } else {
      this.tmpLeft.set(-ff.right.x, -ff.right.y, -ff.right.z).normalize();
    }
    this.tmpUp.crossVectors(this.tmpFwd, this.tmpLeft).normalize();

    this.tmpBasisMat.makeBasis(this.tmpLeft, this.tmpUp, this.tmpFwd);
    this.tmpTargetQuat.setFromRotationMatrix(this.tmpBasisMat);
    if (Math.abs(steerYawRad) > 0.0005) {
      this.tmpYawQuat.setFromAxisAngle(UP_Y, -steerYawRad);
      this.tmpTargetQuat.multiply(this.tmpYawQuat);
    }

    if (isSnap) {
      this.carGroup.quaternion.copy(this.tmpTargetQuat);
    } else if (safeDt > 0) {
      this.carGroup.quaternion.slerp(this.tmpTargetQuat, 1 - Math.exp(-8.0 * safeDt));
    }

    this.carGroup.position.copy(this.tmpMidPos);
    this.carGroup.visible = true;

    // Spin 4 wheels forward around local +X matching distance / wheel radius
    const wheelAngle = rawDistM / PACE_CAR_WHEEL_RADIUS_M;
    for (let i = 0; i < this.wheelMeshes.length; i++) {
      this.wheelMeshes[i].rotation.x = wheelAngle;
    }
    const wheelSteerAngle = -steerYawRad * 1.15;
    this.frontLeftSteerPivot.rotation.y = wheelSteerAngle;
    this.frontRightSteerPivot.rotation.y = wheelSteerAngle;

    // Alternating amber roof beacon lightbar (0.24s half-period matching pixelRenderer.ts)
    const flashOn = Math.floor(Math.max(0, clockSec) / PACE_CAR_BEACON_PERIOD_SEC) % 2 === 0;
    if (flashOn !== this.lastFlashState) {
      this.lastFlashState = flashOn;
      this.beaconLeftMat.color.setHex(flashOn ? BEACON_COLOR_BRIGHT : BEACON_COLOR_AMBER);
      this.beaconRightMat.color.setHex(flashOn ? BEACON_COLOR_AMBER : BEACON_COLOR_BRIGHT);
    }

    // Commissaire flag color (Red during neutralized rollout, White after KM 0 release) + wind flutter
    if (paceCar.active !== this.lastFlagActive) {
      this.lastFlagActive = paceCar.active;
      this.flagMat.color.setHex(paceCar.active ? FLAG_COLOR_ACTIVE : FLAG_COLOR_RELEASED);
    }
    this.flagPivot.rotation.y = Math.sin(clockSec * 11.0 + rawDistM * 0.6) * 0.16;

    // Keep vehicle crisp & opaque normally; enable transparency only during post-KM 0 fade-out
    const isFading = fadeAlpha < 0.999;
    if (isFading !== this.wasFading || (isFading && Math.abs(fadeAlpha - this.lastFadeAlpha) > 0.004)) {
      this.wasFading = isFading;
      this.lastFadeAlpha = fadeAlpha;
      for (let i = 0; i < this.fadeMaterials.length; i++) {
        const mat = this.fadeMaterials[i];
        if (mat.transparent !== isFading) {
          mat.transparent = isFading;
          mat.depthWrite = !isFading;
          mat.needsUpdate = true;
        }
        mat.opacity = isFading ? fadeAlpha : 1;
      }
      this.shadowMat.opacity = (this.shadowTexture ? 0.50 : 0.35) * fadeAlpha;
    }

    // Compute world-space HUD badge anchor slightly above the roof beacon
    this.carGroup.updateMatrix();
    this.tmpHudWorld
      .copy(this.tmpHudLocal)
      .applyMatrix4(this.carGroup.matrix);
    this.hudAnchor.visible = true;
    this.hudAnchor.active = paceCar.active;
    this.hudAnchor.powerWatts = paceCar.powerWatts;
    this.hudAnchor.fadeAlpha = fadeAlpha;
    this.hudAnchor.x = this.tmpHudWorld.x + this.root.position.x;
    this.hudAnchor.y = this.tmpHudWorld.y + this.root.position.y;
    this.hudAnchor.z = this.tmpHudWorld.z + this.root.position.z;
  }

  public getHudAnchor(): Readonly<PaceCarHudAnchor3D> {
    return this.hudAnchor;
  }

  public setStylePreset(preset: Render3DStylePreset): void {
    const isN64 = preset === 'n64';
    for (let i = 0; i < this.fadeMaterials.length; i++) {
      const mat = this.fadeMaterials[i];
      if (mat instanceof THREE.MeshLambertMaterial && mat.flatShading !== isN64) {
        mat.flatShading = isN64;
        mat.needsUpdate = true;
      }
    }
  }

  public reset(): void {
    this.initialized = false;
    this.smoothLaneM = 0;
    this.prevDistM = 0;
    this.hideCar();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hideCar();

    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].dispose();
    }
    if (this.shadowTexture) {
      this.shadowTexture.dispose();
    }
    if (this.root.parent) {
      this.root.parent.remove(this.root);
    }
  }

  private hideCar(): void {
    this.carGroup.visible = false;
    this.hudAnchor.visible = false;
    this.hudAnchor.fadeAlpha = 0;
  }
}
