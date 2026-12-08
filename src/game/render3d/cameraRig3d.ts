/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import { CourseSpline3D, createRoadFrame3D, type RoadFrame3D } from './courseSpline3d.ts';
import type { Terrain3D } from './terrainMeshBuilder.ts';

export type CameraMode3D =
  | 'chase'
  | 'first-person'
  | 'rear-view'
  | 'side-view'
  | 'helicopter';

export const CAMERA_MODES_3D: readonly CameraMode3D[] = [
  'chase',
  'first-person',
  'rear-view',
  'side-view',
  'helicopter',
];

export const CAMERA_MODE_LABELS_3D: Readonly<Record<CameraMode3D, string>> = {
  chase: 'Chase',
  'first-person': 'First Person',
  'rear-view': 'Rear Moto',
  'side-view': 'Side (2.5D)',
  helicopter: 'Helicopter',
};

export interface CameraRig3DUpdateParams {
  spline: CourseSpline3D;
  terrain: Terrain3D | null;
  terrainReady: boolean;
  targetDistM: number;
  riderLaneM: number;
  riderEyeHeightM: number;
  riderLeanRad: number;
  zoom: number;
  dt: number;
  roadSurfaceElevM: number;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);

// Mode FOV & clip settings
const FOV_CHASE = 55;
const FOV_FIRST_PERSON = 65;
const FOV_REAR_VIEW = 52;
const FOV_SIDE_VIEW = 38;
const FOV_HELICOPTER = 48;

const NEAR_DEFAULT = 0.9;
const NEAR_FIRST_PERSON = 0.45;
const FAR_DEFAULT = 115000;

// Mode framing constants
const CHASE_DIST_M = 11.0;
const CHASE_HEIGHT_M = 4.2;
const CHASE_LOOKAHEAD_M = 28.0;

const FP_FORWARD_OFFSET_M = 0.58;
const FP_LOOKAHEAD_M = 30.0;
const FP_ROLL_SCALE = 0.28;
const FP_ROLL_MAX_RAD = 0.14;

const REAR_AHEAD_DIST_M = 11.0;
const REAR_HEIGHT_M = 2.4;
const REAR_LATERAL_M = 2.0;
const REAR_LOOK_BEHIND_M = 3.0;

const SIDE_BASE_LATERAL_M = 16.0;
const SIDE_MIN_LATERAL_M = 9.5;
const SIDE_HEIGHT_M = 2.5;
const SIDE_LOOKAHEAD_M = 2.5;

const HELI_BEHIND_DIST_M = 38.0;
const HELI_LATERAL_AMP_M = 24.0;
const HELI_SWEEP_PERIOD_SEC = 40.0;
const HELI_HEIGHT_M = 38.0;
const HELI_LOOKAHEAD_M = 22.0;

const LOW_CAM_TERRAIN_CLEARANCE_M = 2.0;
const HELI_TERRAIN_CLEARANCE_M = 14.0;
const TELEPORT_SNAP_THRESHOLD_M = 20.0;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 5-angle TV broadcast camera controller for the 3D cycling renderer.
 * Supports instant broadcast cuts (zero flying through mountains), universal
 * DEM terrain-clearance clamping, hillside auto-adaptation for side-view,
 * posture-tracked first-person eye height + horizon roll, and zero per-frame allocations.
 */
export class CameraRig3D {
  private mode: CameraMode3D = 'chase';
  private lookBackActive = false;
  private hasInit = false;
  private needsCutSnap = true;
  private lastTargetDistM = 0;

  private smoothedDistM = 0;
  private smoothedLaneM = 0;
  private smoothedCamHeightY = 0;
  private smoothedEyeHeightM = 1.36;
  private smoothedRollRad = 0;
  private smoothedSideOffsetM = SIDE_BASE_LATERAL_M;
  private heliClockSec = 0;
  private appliedFov = -1;
  private appliedNear = -1;
  private appliedFar = -1;

  // Pre-allocated smoothed vectors & scratch objects (zero per-frame heap allocations)
  private readonly smoothedHeading = new THREE.Vector3(0, 0, -1);
  private readonly smoothedLookDir = new THREE.Vector3(0, 0, -1);
  private readonly smoothedSideLookDir = new THREE.Vector3(-1, 0, 0);
  private readonly smoothedCamPos = new THREE.Vector3(0, CHASE_HEIGHT_M, CHASE_DIST_M);
  private readonly smoothedLookTarget = new THREE.Vector3(0, 1.1, -CHASE_LOOKAHEAD_M);

  private readonly frameA: RoadFrame3D = createRoadFrame3D();
  private readonly frameB: RoadFrame3D = createRoadFrame3D();
  private readonly frameC: RoadFrame3D = createRoadFrame3D();

  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpTargetCamPos = new THREE.Vector3();
  private readonly tmpTargetLook = new THREE.Vector3();
  private readonly tmpCamFwd = new THREE.Vector3();
  private readonly tmpCamRight = new THREE.Vector3();
  private readonly tmpCamUp = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();

  public getMode(): CameraMode3D {
    return this.mode;
  }

  public getModeLabel(): string {
    return CAMERA_MODE_LABELS_3D[this.mode];
  }

  public isLookBackActive(): boolean {
    return this.lookBackActive;
  }

  public getEffectiveMode(): CameraMode3D {
    return this.lookBackActive ? 'rear-view' : this.mode;
  }

  public setLookBack(active: boolean): void {
    const next = Boolean(active);
    if (this.lookBackActive === next) return;
    const prevEffective = this.getEffectiveMode();
    this.lookBackActive = next;
    if (this.getEffectiveMode() !== prevEffective) {
      this.needsCutSnap = true;
    }
  }

  public getSmoothedDistM(): number {
    return this.smoothedDistM;
  }

  public getAnchorRoadY(): number {
    return this.frameA.position.y;
  }

  public isInitialized(): boolean {
    return this.hasInit;
  }

  public setMode(mode: CameraMode3D): void {
    if (this.mode === mode) return;
    this.mode = mode;
    // Broadcast cut: snap camera immediately on the next update instead of lerping through terrain
    this.needsCutSnap = true;
  }

  public cycleMode(dir: 1 | -1 = 1): CameraMode3D {
    const idx = CAMERA_MODES_3D.indexOf(this.mode);
    const len = CAMERA_MODES_3D.length;
    const nextIdx = (idx + (dir === -1 ? -1 : 1) + len) % len;
    const nextMode = CAMERA_MODES_3D[nextIdx];
    this.setMode(nextMode);
    return nextMode;
  }

  public reset(): void {
    this.lookBackActive = false;
    this.hasInit = false;
    this.needsCutSnap = true;
    this.smoothedCamHeightY = 0;
    this.smoothedRollRad = 0;
    this.smoothedLookDir.set(0, 0, -1);
    this.smoothedSideOffsetM = SIDE_BASE_LATERAL_M;
    this.heliClockSec = 0;
  }

  public update(camera: THREE.PerspectiveCamera, params: CameraRig3DUpdateParams): void {
    const zoom = clamp(Number.isFinite(params.zoom) ? params.zoom : 1.0, 0.65, 1.6);
    const roadElev = params.roadSurfaceElevM;
    const targetDistM = Number.isFinite(params.targetDistM) ? params.targetDistM : 0;
    const riderLaneM = Number.isFinite(params.riderLaneM) ? params.riderLaneM : 0;
    const riderEyeHeightM = clamp(
      Number.isFinite(params.riderEyeHeightM) ? params.riderEyeHeightM : 1.36,
      1.12,
      1.62
    );
    const riderLeanRad = Number.isFinite(params.riderLeanRad) ? params.riderLeanRad : 0;

    const teleported =
      !this.hasInit || Math.abs(targetDistM - this.lastTargetDistM) > TELEPORT_SNAP_THRESHOLD_M;
    const snap = teleported || this.needsCutSnap;
    const rawDtFinite = Number.isFinite(params.dt) ? params.dt : 1 / 60;
    const dt = snap ? 1 / 60 : rawDtFinite <= 0 ? 0 : clamp(rawDtFinite, 0.001, 0.1);
    this.lastTargetDistM = targetDistM;

    const effectiveMode = this.getEffectiveMode();
    if (effectiveMode === 'helicopter' && dt > 0) {
      this.heliClockSec += dt;
    }

    switch (effectiveMode) {
      case 'chase':
        this.updateChase(camera, params, zoom, roadElev, targetDistM, riderLaneM, dt, snap);
        break;
      case 'first-person':
        this.updateFirstPerson(
          camera,
          params,
          roadElev,
          targetDistM,
          riderLaneM,
          riderEyeHeightM,
          riderLeanRad,
          dt,
          snap
        );
        break;
      case 'rear-view':
        this.updateRearView(camera, params, zoom, roadElev, targetDistM, riderLaneM, dt, snap);
        break;
      case 'side-view':
        this.updateSideView(camera, params, zoom, roadElev, targetDistM, riderLaneM, dt, snap);
        break;
      case 'helicopter':
        this.updateHelicopter(camera, params, zoom, roadElev, targetDistM, riderLaneM, dt, snap);
        break;
    }

    this.hasInit = true;
    this.needsCutSnap = false;
  }

  private applyCameraLens(
    camera: THREE.PerspectiveCamera,
    fov: number,
    near: number,
    far = FAR_DEFAULT
  ): void {
    let changed = false;
    if (Math.abs(this.appliedFov - fov) > 0.01 || Math.abs(camera.fov - fov) > 0.01) {
      camera.fov = fov;
      this.appliedFov = fov;
      changed = true;
    }
    if (Math.abs(this.appliedNear - near) > 0.001 || Math.abs(camera.near - near) > 0.001) {
      camera.near = near;
      this.appliedNear = near;
      changed = true;
    }
    if (Math.abs(this.appliedFar - far) > 1 || Math.abs(camera.far - far) > 1) {
      camera.far = far;
      this.appliedFar = far;
      changed = true;
    }
    if (changed) {
      camera.updateProjectionMatrix();
    }
  }

  private clampTerrainClearance(
    pos: THREE.Vector3,
    terrain: Terrain3D | null,
    terrainReady: boolean,
    minClearanceM: number
  ): void {
    if (!terrain || !terrainReady) return;
    const terrainY = terrain.sampleTerrainHeight(pos.x, pos.z);
    if (Number.isFinite(terrainY)) {
      const floorY = terrainY + minClearanceM;
      if (pos.y < floorY) {
        pos.y = floorY;
      }
    }
  }

  private smoothRoadHeading(
    frameFrom: RoadFrame3D,
    frameTo: RoadFrame3D,
    rate: number,
    dt: number,
    snap: boolean
  ): void {
    this.tmpVecA.set(
      frameTo.position.x - frameFrom.position.x,
      0,
      frameTo.position.z - frameFrom.position.z
    );
    if (this.tmpVecA.lengthSq() < 1e-6) {
      this.tmpVecA.set(frameFrom.tangent.x, 0, frameFrom.tangent.z);
    }
    if (this.tmpVecA.lengthSq() < 1e-6) {
      this.tmpVecA.set(0, 0, -1);
    } else {
      this.tmpVecA.normalize();
    }

    if (snap) {
      this.smoothedHeading.copy(this.tmpVecA);
    } else {
      const alpha = 1 - Math.exp(-rate * dt);
      this.smoothedHeading.lerp(this.tmpVecA, alpha);
      if (this.smoothedHeading.lengthSq() > 1e-6) {
        this.smoothedHeading.normalize();
      } else {
        this.smoothedHeading.copy(this.tmpVecA);
      }
    }
  }

  private updateChase(
    camera: THREE.PerspectiveCamera,
    params: CameraRig3DUpdateParams,
    zoom: number,
    roadElev: number,
    targetDistM: number,
    riderLaneM: number,
    dt: number,
    snap: boolean
  ): void {
    const spline = params.spline;
    const chaseDist = CHASE_DIST_M / zoom;
    const chaseHeight = CHASE_HEIGHT_M / Math.sqrt(zoom);
    const targetCamLaneM = 0.35 * riderLaneM;

    // Zero longitudinal rubber-band lag against riders & pace car
    this.smoothedDistM = targetDistM;
    if (snap) {
      this.smoothedLaneM = targetCamLaneM;
    } else if (dt > 0) {
      this.smoothedLaneM += (targetCamLaneM - this.smoothedLaneM) * (1 - Math.exp(-1.8 * dt));
    }

    spline.sampleRoadFrame(this.smoothedDistM, this.smoothedLaneM, this.frameA);
    spline.sampleRoadFrame(this.smoothedDistM + CHASE_LOOKAHEAD_M, this.smoothedLaneM * 0.4, this.frameB);
    spline.sampleRoadFrame(this.smoothedDistM - chaseDist, this.smoothedLaneM * 0.5, this.frameC);

    this.smoothRoadHeading(this.frameA, this.frameB, 3.5, dt, snap);

    const minSafeRoadY = this.frameC.position.y + roadElev + 2.2;
    const targetCamY = Math.max(this.frameA.position.y + roadElev + chaseHeight, minSafeRoadY);

    if (snap) {
      this.smoothedCamHeightY = targetCamY;
    } else if (dt > 0) {
      this.smoothedCamHeightY += (targetCamY - this.smoothedCamHeightY) * (1 - Math.exp(-6.0 * dt));
      if (this.smoothedCamHeightY < minSafeRoadY) {
        this.smoothedCamHeightY = minSafeRoadY;
      }
    }

    this.smoothedCamPos.set(
      this.frameA.position.x - this.smoothedHeading.x * chaseDist,
      this.smoothedCamHeightY,
      this.frameA.position.z - this.smoothedHeading.z * chaseDist
    );
    this.clampTerrainClearance(
      this.smoothedCamPos,
      params.terrain,
      params.terrainReady,
      LOW_CAM_TERRAIN_CLEARANCE_M
    );
    if (snap) {
      this.smoothedCamHeightY = Math.max(this.smoothedCamHeightY, this.smoothedCamPos.y);
    }

    this.tmpTargetLook.set(
      this.frameB.position.x,
      this.frameB.position.y + roadElev + 1.05,
      this.frameB.position.z
    );

    this.tmpVecA.subVectors(this.tmpTargetLook, this.smoothedCamPos);
    if (this.tmpVecA.lengthSq() < 1e-6) {
      this.tmpVecA.copy(this.smoothedHeading);
    }
    this.tmpVecA.normalize();

    if (snap) {
      this.smoothedLookDir.copy(this.tmpVecA);
    } else if (dt > 0) {
      this.smoothedLookDir.lerp(this.tmpVecA, 1 - Math.exp(-6.5 * dt));
      if (this.smoothedLookDir.lengthSq() > 1e-6) {
        this.smoothedLookDir.normalize();
      } else {
        this.smoothedLookDir.copy(this.tmpVecA);
      }
    }

    this.smoothedLookTarget
      .copy(this.smoothedCamPos)
      .addScaledVector(this.smoothedLookDir, chaseDist + CHASE_LOOKAHEAD_M);

    this.applyCameraLens(camera, FOV_CHASE, NEAR_DEFAULT);
    camera.up.copy(WORLD_UP);
    camera.position.copy(this.smoothedCamPos);
    camera.lookAt(this.smoothedLookTarget);
  }

  private updateFirstPerson(
    camera: THREE.PerspectiveCamera,
    params: CameraRig3DUpdateParams,
    roadElev: number,
    targetDistM: number,
    riderLaneM: number,
    riderEyeHeightM: number,
    riderLeanRad: number,
    dt: number,
    snap: boolean
  ): void {
    const spline = params.spline;
    const targetRoll = clamp(riderLeanRad * FP_ROLL_SCALE, -FP_ROLL_MAX_RAD, FP_ROLL_MAX_RAD);

    // Zero longitudinal lag: camera position stays phase-locked to the active cyclist
    this.smoothedDistM = targetDistM;
    if (snap) {
      this.smoothedLaneM = riderLaneM;
      this.smoothedEyeHeightM = riderEyeHeightM;
      this.smoothedRollRad = targetRoll;
    } else if (dt > 0) {
      this.smoothedLaneM += (riderLaneM - this.smoothedLaneM) * (1 - Math.exp(-4.0 * dt));
      this.smoothedEyeHeightM +=
        (riderEyeHeightM - this.smoothedEyeHeightM) * (1 - Math.exp(-2.2 * dt));
      this.smoothedRollRad += (targetRoll - this.smoothedRollRad) * (1 - Math.exp(-2.4 * dt));
    }

    spline.sampleRoadFrame(this.smoothedDistM, this.smoothedLaneM, this.frameA);
    spline.sampleRoadFrame(this.smoothedDistM + FP_LOOKAHEAD_M, this.smoothedLaneM * 0.65, this.frameB);

    // Anchor slightly ahead of handlebars along road tangent so no bike/rider geometry ever clips
    this.tmpTargetCamPos.set(
      this.frameA.position.x + this.frameA.tangent.x * FP_FORWARD_OFFSET_M,
      this.frameA.position.y +
        roadElev +
        this.smoothedEyeHeightM +
        this.frameA.tangent.y * FP_FORWARD_OFFSET_M,
      this.frameA.position.z + this.frameA.tangent.z * FP_FORWARD_OFFSET_M
    );
    this.smoothedCamPos.copy(this.tmpTargetCamPos);

    const lookEyeY = clamp(this.smoothedEyeHeightM - 0.14, 1.12, 1.42);
    this.tmpTargetLook.set(
      this.frameB.position.x,
      this.frameB.position.y + roadElev + lookEyeY,
      this.frameB.position.z
    );

    this.tmpVecA.subVectors(this.tmpTargetLook, this.smoothedCamPos);
    if (this.tmpVecA.lengthSq() < 1e-6) {
      this.tmpVecA.set(this.frameA.tangent.x, this.frameA.tangent.y, this.frameA.tangent.z);
    }
    this.tmpVecA.normalize();

    if (snap) {
      this.smoothedLookDir.copy(this.tmpVecA);
    } else if (dt > 0) {
      this.smoothedLookDir.lerp(this.tmpVecA, 1 - Math.exp(-8.0 * dt));
      if (this.smoothedLookDir.lengthSq() > 1e-6) {
        this.smoothedLookDir.normalize();
      } else {
        this.smoothedLookDir.copy(this.tmpVecA);
      }
    }
    this.smoothedLookTarget
      .copy(this.smoothedCamPos)
      .addScaledVector(this.smoothedLookDir, FP_LOOKAHEAD_M);

    // Apply subtle horizon roll matching rider's corner lean via camera.up (zero allocations)
    this.tmpCamFwd.subVectors(this.smoothedLookTarget, this.smoothedCamPos);
    if (this.tmpCamFwd.lengthSq() < 1e-6) {
      this.tmpCamFwd.set(this.frameA.tangent.x, this.frameA.tangent.y, this.frameA.tangent.z);
    }
    this.tmpCamFwd.normalize();

    this.tmpCamRight.crossVectors(this.tmpCamFwd, WORLD_UP);
    if (this.tmpCamRight.lengthSq() < 1e-6) {
      this.tmpCamRight.set(1, 0, 0);
    } else {
      this.tmpCamRight.normalize();
    }
    this.tmpCamUp.crossVectors(this.tmpCamRight, this.tmpCamFwd).normalize();

    if (Math.abs(this.smoothedRollRad) > 0.0005) {
      // Right-hand rule around +tmpCamFwd rotates tmpCamUp toward +tmpCamRight, matching PelotonRenderer3D corner lean
      this.tmpQuat.setFromAxisAngle(this.tmpCamFwd, this.smoothedRollRad);
      camera.up.copy(this.tmpCamUp).applyQuaternion(this.tmpQuat).normalize();
    } else {
      camera.up.copy(this.tmpCamUp);
    }

    this.applyCameraLens(camera, FOV_FIRST_PERSON, NEAR_FIRST_PERSON);
    camera.position.copy(this.smoothedCamPos);
    camera.lookAt(this.smoothedLookTarget);
  }

  private updateRearView(
    camera: THREE.PerspectiveCamera,
    params: CameraRig3DUpdateParams,
    zoom: number,
    roadElev: number,
    targetDistM: number,
    riderLaneM: number,
    dt: number,
    snap: boolean
  ): void {
    const spline = params.spline;
    const aheadDist = REAR_AHEAD_DIST_M / Math.sqrt(zoom);

    if (snap) {
      this.smoothedDistM = targetDistM;
      this.smoothedLaneM = riderLaneM;
    } else {
      this.smoothedDistM += (targetDistM - this.smoothedDistM) * (1 - Math.exp(-7.0 * dt));
      this.smoothedLaneM += (riderLaneM - this.smoothedLaneM) * (1 - Math.exp(-2.4 * dt));
    }

    // Offset moto gently toward outside road margin (+right) so approaching rider & chasing wheels read clearly
    const motoLaneM = clamp(this.smoothedLaneM * 0.25 + REAR_LATERAL_M, 1.4, 3.0);
    spline.sampleRoadFrame(this.smoothedDistM, this.smoothedLaneM, this.frameA);
    spline.sampleRoadFrame(this.smoothedDistM + aheadDist, motoLaneM, this.frameB);
    spline.sampleRoadFrame(this.smoothedDistM - REAR_LOOK_BEHIND_M, this.smoothedLaneM * 0.65, this.frameC);

    const minClearRoadY = Math.max(this.frameB.position.y, this.frameA.position.y) + roadElev + 1.85;
    const targetCamY = Math.max(this.frameB.position.y + roadElev + REAR_HEIGHT_M, minClearRoadY);

    this.tmpTargetCamPos.set(this.frameB.position.x, targetCamY, this.frameB.position.z);
    this.clampTerrainClearance(
      this.tmpTargetCamPos,
      params.terrain,
      params.terrainReady,
      LOW_CAM_TERRAIN_CLEARANCE_M
    );

    this.tmpTargetLook.set(
      this.frameC.position.x,
      this.frameC.position.y + roadElev + 1.25,
      this.frameC.position.z
    );

    if (snap) {
      this.smoothedCamPos.copy(this.tmpTargetCamPos);
      this.smoothedLookTarget.copy(this.tmpTargetLook);
    } else {
      this.smoothedCamPos.lerp(this.tmpTargetCamPos, 1 - Math.exp(-5.5 * dt));
      this.smoothedLookTarget.lerp(this.tmpTargetLook, 1 - Math.exp(-6.0 * dt));
      this.clampTerrainClearance(
        this.smoothedCamPos,
        params.terrain,
        params.terrainReady,
        LOW_CAM_TERRAIN_CLEARANCE_M
      );
    }

    this.applyCameraLens(camera, FOV_REAR_VIEW, NEAR_DEFAULT);
    camera.up.copy(WORLD_UP);
    camera.position.copy(this.smoothedCamPos);
    camera.lookAt(this.smoothedLookTarget);
  }

  private updateSideView(
    camera: THREE.PerspectiveCamera,
    params: CameraRig3DUpdateParams,
    zoom: number,
    roadElev: number,
    targetDistM: number,
    riderLaneM: number,
    dt: number,
    snap: boolean
  ): void {
    const spline = params.spline;
    const baseSideDist = clamp(SIDE_BASE_LATERAL_M / Math.sqrt(zoom), 12.0, 20.0);

    if (snap) {
      this.smoothedDistM = targetDistM;
      this.smoothedLaneM = riderLaneM * 0.5;
    } else {
      this.smoothedDistM += (targetDistM - this.smoothedDistM) * (1 - Math.exp(-7.5 * dt));
      this.smoothedLaneM += (riderLaneM * 0.5 - this.smoothedLaneM) * (1 - Math.exp(-2.2 * dt));
    }

    // Frame slightly ahead (+2.5m) of camera rider so riders travel left-to-right into open road
    spline.sampleRoadFrame(this.smoothedDistM + SIDE_LOOKAHEAD_M, this.smoothedLaneM, this.frameA);

    // Guarantee consistent LEFT-TO-RIGHT rider travel:
    // CourseSpline3D defines `right = cross(tangent, WORLD_UP)`.
    // Looking in `lookDir = -right` makes `screenRight = cross(lookDir, WORLD_UP) = +tangent`!
    this.tmpVecA.set(-this.frameA.right.x, 0, -this.frameA.right.z);
    if (this.tmpVecA.lengthSq() < 1e-6) {
      this.tmpVecA.set(-1, 0, 0);
    } else {
      this.tmpVecA.normalize();
    }

    if (snap) {
      this.smoothedSideLookDir.copy(this.tmpVecA);
    } else {
      // Heavy damping (~2.2/s) so alpine switchbacks glide cinematically without whipping the horizon
      this.smoothedSideLookDir.lerp(this.tmpVecA, 1 - Math.exp(-2.2 * dt));
      if (this.smoothedSideLookDir.lengthSq() > 1e-6) {
        this.smoothedSideLookDir.normalize();
      } else {
        this.smoothedSideLookDir.copy(this.tmpVecA);
      }
    }

    // Outward camera direction is -smoothedSideLookDir (strictly on the +right side of the road)
    const outX = -this.smoothedSideLookDir.x;
    const outZ = -this.smoothedSideLookDir.z;
    const anchorX = this.frameA.position.x;
    const anchorY = this.frameA.position.y + roadElev;
    const anchorZ = this.frameA.position.z;

    // Hillside / road-cut auto-adaptation: sample terrain at 50% and 100% lateral offset
    let targetSideDist = baseSideDist;
    let adaptedCamY = anchorY + SIDE_HEIGHT_M;

    if (params.terrain && params.terrainReady) {
      const h50 = params.terrain.sampleTerrainHeight(
        anchorX + outX * baseSideDist * 0.5,
        anchorZ + outZ * baseSideDist * 0.5
      );
      const h100 = params.terrain.sampleTerrainHeight(
        anchorX + outX * baseSideDist,
        anchorZ + outZ * baseSideDist
      );
      const rise50 = Number.isFinite(h50) ? h50 - (anchorY + 1.8) : 0;
      const rise100 = Number.isFinite(h100) ? h100 - (anchorY + 2.2) : 0;
      const hillRise = Math.max(0, rise50, rise100);
      if (hillRise > 0.5) {
        const pullT = clamp((hillRise - 0.5) / 6.5, 0, 1);
        targetSideDist = baseSideDist - pullT * (baseSideDist - SIDE_MIN_LATERAL_M);
      }
    }

    if (snap) {
      this.smoothedSideOffsetM = targetSideDist;
    } else {
      this.smoothedSideOffsetM +=
        (targetSideDist - this.smoothedSideOffsetM) * (1 - Math.exp(-3.5 * dt));
    }

    const camX = anchorX + outX * this.smoothedSideOffsetM;
    const camZ = anchorZ + outZ * this.smoothedSideOffsetM;

    if (params.terrain && params.terrainReady) {
      const hAtCam = params.terrain.sampleTerrainHeight(camX, camZ);
      const hMid = params.terrain.sampleTerrainHeight(
        anchorX + outX * this.smoothedSideOffsetM * 0.5,
        anchorZ + outZ * this.smoothedSideOffsetM * 0.5
      );
      if (Number.isFinite(hAtCam)) {
        adaptedCamY = Math.max(adaptedCamY, hAtCam + 2.2);
      }
      if (Number.isFinite(hMid)) {
        adaptedCamY = Math.max(adaptedCamY, hMid + 1.4);
      }
    }

    this.tmpTargetCamPos.set(camX, adaptedCamY, camZ);
    this.clampTerrainClearance(
      this.tmpTargetCamPos,
      params.terrain,
      params.terrainReady,
      LOW_CAM_TERRAIN_CLEARANCE_M
    );

    this.tmpTargetLook.set(anchorX, anchorY + 1.25, anchorZ);

    if (snap) {
      this.smoothedCamPos.copy(this.tmpTargetCamPos);
      this.smoothedLookTarget.copy(this.tmpTargetLook);
    } else {
      this.smoothedCamPos.lerp(this.tmpTargetCamPos, 1 - Math.exp(-4.5 * dt));
      this.smoothedLookTarget.lerp(this.tmpTargetLook, 1 - Math.exp(-5.0 * dt));
      this.clampTerrainClearance(
        this.smoothedCamPos,
        params.terrain,
        params.terrainReady,
        LOW_CAM_TERRAIN_CLEARANCE_M
      );
    }

    this.applyCameraLens(camera, FOV_SIDE_VIEW, NEAR_DEFAULT);
    camera.up.copy(WORLD_UP);
    camera.position.copy(this.smoothedCamPos);
    camera.lookAt(this.smoothedLookTarget);
  }

  private updateHelicopter(
    camera: THREE.PerspectiveCamera,
    params: CameraRig3DUpdateParams,
    zoom: number,
    roadElev: number,
    targetDistM: number,
    riderLaneM: number,
    dt: number,
    snap: boolean
  ): void {
    const spline = params.spline;
    const zoomFactor = Math.sqrt(zoom);
    const behindDist = HELI_BEHIND_DIST_M / zoomFactor;
    const heliHeight = HELI_HEIGHT_M / zoomFactor;

    if (snap) {
      this.smoothedDistM = targetDistM;
      this.smoothedLaneM = riderLaneM * 0.2;
    } else {
      this.smoothedDistM += (targetDistM - this.smoothedDistM) * (1 - Math.exp(-6.0 * dt));
      this.smoothedLaneM += (riderLaneM * 0.2 - this.smoothedLaneM) * (1 - Math.exp(-1.5 * dt));
    }

    spline.sampleRoadFrame(this.smoothedDistM, this.smoothedLaneM, this.frameA);
    spline.sampleRoadFrame(this.smoothedDistM + HELI_LOOKAHEAD_M, 0, this.frameB);

    this.smoothRoadHeading(this.frameA, this.frameB, 1.8, dt, snap);

    // Horizontal road-right perpendicular to smoothedHeading
    this.tmpVecB.crossVectors(this.smoothedHeading, WORLD_UP);
    if (this.tmpVecB.lengthSq() < 1e-6) {
      this.tmpVecB.set(1, 0, 0);
    } else {
      this.tmpVecB.normalize();
    }

    // Gentle ~40s sinusoidal lateral drift (starts at oblique +24m sweep on frame 1)
    const lateralSweep =
      Math.cos((this.heliClockSec * Math.PI * 2) / HELI_SWEEP_PERIOD_SEC) *
      (HELI_LATERAL_AMP_M / zoomFactor);

    this.tmpTargetCamPos.set(
      this.frameA.position.x -
        this.smoothedHeading.x * behindDist +
        this.tmpVecB.x * lateralSweep,
      this.frameA.position.y + roadElev + heliHeight,
      this.frameA.position.z -
        this.smoothedHeading.z * behindDist +
        this.tmpVecB.z * lateralSweep
    );
    this.clampTerrainClearance(
      this.tmpTargetCamPos,
      params.terrain,
      params.terrainReady,
      HELI_TERRAIN_CLEARANCE_M
    );

    this.tmpTargetLook.set(
      this.frameB.position.x,
      this.frameB.position.y + roadElev + 1.2,
      this.frameB.position.z
    );

    if (snap) {
      this.smoothedCamPos.copy(this.tmpTargetCamPos);
      this.smoothedLookTarget.copy(this.tmpTargetLook);
    } else {
      this.smoothedCamPos.lerp(this.tmpTargetCamPos, 1 - Math.exp(-2.0 * dt));
      this.smoothedLookTarget.lerp(this.tmpTargetLook, 1 - Math.exp(-3.0 * dt));
      this.clampTerrainClearance(
        this.smoothedCamPos,
        params.terrain,
        params.terrainReady,
        HELI_TERRAIN_CLEARANCE_M
      );
    }

    this.applyCameraLens(camera, FOV_HELICOPTER, NEAR_DEFAULT);
    camera.up.copy(WORLD_UP);
    camera.position.copy(this.smoothedCamPos);
    camera.lookAt(this.smoothedLookTarget);
  }
}
