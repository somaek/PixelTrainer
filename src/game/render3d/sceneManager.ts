/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { CourseRoute, RiderState, RouteTheme } from '../types.ts';
import { resolveCourseSceneryConfig } from '../scenerySelector.ts';
import { CourseSpline3D, createRoadFrame3D, type RoadFrame3D } from './courseSpline3d.ts';
import {
  buildCourseRoadMeshes,
  type BuiltCourseMeshes,
  type Render3DStylePreset,
} from './roadMeshBuilder.ts';

export type { Render3DStylePreset } from './roadMeshBuilder.ts';

export interface Render3DFrameState {
  riders: RiderState[];
  cameraDistanceMeters: number;
  selectedRiderId?: string | null;
  zoom?: number;
  dtSeconds?: number;
}

const MAX_RIDER_INSTANCES = 240;
const LANE_OFFSET_TO_METERS = 2.65;
const N64_RENDER_SCALE = 0.55;
const BASE_CHASE_DISTANCE_M = 11.0;
const BASE_CHASE_HEIGHT_M = 4.2;
const BASE_LOOKAHEAD_M = 28.0;

function createSkyDomeTexture(topHex: string, midHex: string | undefined, bottomHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
  grad.addColorStop(0.0, topHex);
  if (midHex) {
    grad.addColorStop(0.32, midHex);
  }
  grad.addColorStop(0.50, bottomHex);
  grad.addColorStop(1.0, bottomHex);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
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
  grad.addColorStop(0.0, 'rgba(8, 12, 18, 0.72)');
  grad.addColorStop(0.55, 'rgba(8, 12, 18, 0.42)');
  grad.addColorStop(1.0, 'rgba(8, 12, 18, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function resolveRiderMarkerColor(rider: RiderState, outColor: THREE.Color): void {
  if (rider.activeJersey === 'gc') {
    outColor.set('#facc15');
    return;
  }
  if (rider.activeJersey === 'sprint') {
    outColor.set('#16a34a');
    return;
  }
  if (rider.activeJersey === 'kom') {
    outColor.set('#ef4444');
    return;
  }
  try {
    outColor.set(rider.jerseyColor || '#38bdf8');
  } catch {
    outColor.set('#38bdf8');
  }
}

/**
 * Imperative Three.js 3D renderer with retro N64 / GameCube style presets,
 * broadcast chase camera damping, and instanced peloton markers.
 */
export class ThreeSceneRenderer {
  private canvas: HTMLCanvasElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;

  private hemiLight: THREE.HemisphereLight;
  private sunLight: THREE.DirectionalLight;
  private fog: THREE.Fog;

  private skyDomeMesh: THREE.Mesh;
  private skyDomeGeom: THREE.SphereGeometry;
  private skyDomeMat: THREE.MeshBasicMaterial;
  private skyDomeTex: THREE.CanvasTexture | null = null;

  private riderBodyGeom: THREE.CapsuleGeometry;
  private riderBodyMat: THREE.MeshLambertMaterial;
  private riderInstancedMesh: THREE.InstancedMesh;

  private shadowGeom: THREE.PlaneGeometry;
  private shadowTex: THREE.CanvasTexture;
  private shadowMat: THREE.MeshBasicMaterial;
  private shadowInstancedMesh: THREE.InstancedMesh;

  private playerRingGeom: THREE.RingGeometry;
  private playerRingMat: THREE.MeshBasicMaterial;
  private playerRingMesh: THREE.Mesh;

  private courseSpline: CourseSpline3D | null = null;
  private courseMeshes: BuiltCourseMeshes | null = null;
  private activeCourseId: string | null = null;
  private activeThemeKey: string | null = null;

  private stylePreset: Render3DStylePreset = 'gamecube';
  private cssWidth = 960;
  private cssHeight = 540;
  private disposed = false;

  // Broadcast chase camera smoothing state
  private hasCameraInit = false;
  private lastCameraDistM = 0;
  private lastRenderTimeMs = 0;
  private smoothedHeading = new THREE.Vector3(0, 0, -1);
  private smoothedCamPos = new THREE.Vector3(0, 4.2, 11);
  private smoothedLookTarget = new THREE.Vector3(0, 1.3, -28);

  // Reusable scratch objects (zero per-frame heap allocations)
  private readonly tmpFrameA: RoadFrame3D = createRoadFrame3D();
  private readonly tmpFrameB: RoadFrame3D = createRoadFrame3D();
  private readonly tmpFrameBehind: RoadFrame3D = createRoadFrame3D();
  private readonly tmpFrameRider: RoadFrame3D = createRoadFrame3D();
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpVecC = new THREE.Vector3();
  private readonly tmpTargetCamPos = new THREE.Vector3();
  private readonly tmpTargetLook = new THREE.Vector3();
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpBasis = new THREE.Matrix4();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpLeanQuat = new THREE.Quaternion();
  private readonly tmpLeanAxis = new THREE.Vector3(0, 0, 1);
  private readonly tmpLayFlat = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
  private readonly tmpColor = new THREE.Color();
  private readonly horizonColor = new THREE.Color('#dff2fb');

  constructor() {
    this.scene = new THREE.Scene();
    this.scene.background = this.horizonColor.clone();

    this.fog = new THREE.Fog(this.horizonColor.getHex(), 220, 900);
    this.scene.fog = this.fog;

    this.camera = new THREE.PerspectiveCamera(56, 16 / 9, 0.4, 1500);

    // Classic bright GameCube / N64 outdoor lighting
    this.hemiLight = new THREE.HemisphereLight('#b9e4ff', '#4b7a47', 0.88);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#fff6e0', 1.35);
    this.sunLight.position.set(120, 220, 90);
    this.scene.add(this.sunLight);

    // Sky dome gradient shell (follows camera XZ, horizon blends cleanly with Fog)
    this.skyDomeGeom = new THREE.SphereGeometry(1150, 16, 10);
    this.skyDomeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    });
    this.skyDomeMesh = new THREE.Mesh(this.skyDomeGeom, this.skyDomeMat);
    this.skyDomeMesh.frustumCulled = false;
    this.skyDomeMesh.renderOrder = -10;
    this.scene.add(this.skyDomeMesh);

    // Step 1 Rider Placeholders: single InstancedMesh for color-coded low-poly capsule markers
    this.riderBodyGeom = new THREE.CapsuleGeometry(0.28, 0.92, 3, 7);
    this.riderBodyMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.riderInstancedMesh = new THREE.InstancedMesh(
      this.riderBodyGeom,
      this.riderBodyMat,
      MAX_RIDER_INSTANCES
    );
    this.riderInstancedMesh.count = 0;
    this.riderInstancedMesh.frustumCulled = false;
    this.riderInstancedMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.riderInstancedMesh);

    // Instanced blob shadows flush on tarmac
    this.shadowGeom = new THREE.PlaneGeometry(1.05, 1.85);
    this.shadowTex = createBlobShadowTexture();
    this.shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.shadowInstancedMesh = new THREE.InstancedMesh(
      this.shadowGeom,
      this.shadowMat,
      MAX_RIDER_INSTANCES
    );
    this.shadowInstancedMesh.count = 0;
    this.shadowInstancedMesh.frustumCulled = false;
    this.shadowInstancedMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.shadowInstancedMesh);

    // Highlight ring beneath active/player rider for immediate visual tracking in peloton
    this.playerRingGeom = new THREE.RingGeometry(0.58, 0.84, 16);
    this.playerRingMat = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.playerRingMesh = new THREE.Mesh(this.playerRingGeom, this.playerRingMat);
    this.playerRingMesh.visible = false;
    this.playerRingMesh.frustumCulled = false;
    this.scene.add(this.playerRingMesh);
  }

  public mount(canvas: HTMLCanvasElement): void {
    if (this.disposed) return;
    if (this.canvas === canvas && this.renderer) return;

    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }

    this.canvas = canvas;
    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: this.stylePreset === 'gamecube',
        powerPreference: 'high-performance',
        alpha: false,
      });
    } catch {
      this.renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: false,
        powerPreference: 'default',
        failIfMajorPerformanceCaveat: false,
        alpha: false,
      });
    }
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = this.stylePreset === 'gamecube' ? 1.08 : 1.0;

    const w = canvas.clientWidth || canvas.parentElement?.clientWidth || this.cssWidth;
    const h = canvas.clientHeight || canvas.parentElement?.clientHeight || this.cssHeight;
    this.cssWidth = Math.max(1, w);
    this.cssHeight = Math.max(1, h);

    this.applyPresetSettings();
  }

  public resize(width: number, height: number): void {
    const safeW = Math.max(1, Math.round(width));
    const safeH = Math.max(1, Math.round(height));
    this.cssWidth = safeW;
    this.cssHeight = safeH;
    this.applyResolution();
  }

  public getStylePreset(): Render3DStylePreset {
    return this.stylePreset;
  }

  public setStylePreset(preset: Render3DStylePreset): void {
    if (this.stylePreset === preset && this.renderer) {
      this.applyPresetSettings();
      return;
    }
    this.stylePreset = preset;
    this.applyPresetSettings();
  }

  public setCourse(course: CourseRoute, theme?: RouteTheme): void {
    if (this.disposed || !course) return;
    const themeKey = `${theme ?? course.theme ?? 'default'}:${course.totalDistanceKm}:${course.sectors.length}:${course.banners?.length ?? 0}`;
    if (this.activeCourseId === course.id && this.activeThemeKey === themeKey && this.courseMeshes) {
      return;
    }

    this.clearCourseMeshes();

    this.courseSpline = new CourseSpline3D(course);
    this.courseMeshes = buildCourseRoadMeshes(this.courseSpline, course, theme);
    this.scene.add(this.courseMeshes.root);
    this.scene.add(this.courseMeshes.groundMesh);

    this.activeCourseId = course.id;
    this.activeThemeKey = themeKey;
    this.hasCameraInit = false;

    this.applyBiomeAtmosphere(course, theme);
    this.applyPresetSettings();
  }

  public render(frameState: Render3DFrameState): void {
    if (this.disposed || !this.renderer || !this.courseSpline || !this.courseMeshes) return;

    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const dt =
      typeof frameState.dtSeconds === 'number' && Number.isFinite(frameState.dtSeconds)
        ? Math.max(0.001, Math.min(0.1, frameState.dtSeconds))
        : this.lastRenderTimeMs > 0
        ? Math.max(0.001, Math.min(0.1, (nowMs - this.lastRenderTimeMs) / 1000))
        : 1 / 60;
    this.lastRenderTimeMs = nowMs;

    this.updateCamera(frameState, dt);
    this.updateGroundAndSky(frameState.cameraDistanceMeters);
    this.updateRiders(frameState.riders, frameState.selectedRiderId);

    this.renderer.render(this.scene, this.camera);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.clearCourseMeshes();

    if (this.skyDomeTex) {
      this.skyDomeTex.dispose();
      this.skyDomeTex = null;
    }
    this.skyDomeGeom.dispose();
    this.skyDomeMat.dispose();

    this.riderBodyGeom.dispose();
    this.riderBodyMat.dispose();

    this.shadowGeom.dispose();
    this.shadowTex.dispose();
    this.shadowMat.dispose();

    this.playerRingGeom.dispose();
    this.playerRingMat.dispose();

    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
    this.canvas = null;
  }

  private clearCourseMeshes(): void {
    if (this.courseMeshes) {
      this.scene.remove(this.courseMeshes.root);
      this.scene.remove(this.courseMeshes.groundMesh);
      this.courseMeshes.dispose();
      this.courseMeshes = null;
    }
    this.courseSpline = null;
    this.activeCourseId = null;
    this.activeThemeKey = null;
  }

  private applyBiomeAtmosphere(course: CourseRoute, theme?: RouteTheme): void {
    const scenery = resolveCourseSceneryConfig(course, theme ?? course.theme);
    const preset = scenery.preset;

    this.horizonColor.set(preset.skyBottomColor || '#dff2fb');
    this.scene.background = this.horizonColor.clone();
    this.fog.color.copy(this.horizonColor);

    this.hemiLight.color.set(preset.skyTopColor || '#8ecae6');
    this.hemiLight.groundColor.set(preset.landColor || '#4b7a47');

    if (this.skyDomeTex) {
      this.skyDomeTex.dispose();
    }
    this.skyDomeTex = createSkyDomeTexture(
      preset.skyTopColor || '#3b82f6',
      preset.skyMidColor,
      preset.skyBottomColor || '#dff2fb'
    );
    this.skyDomeMat.map = this.skyDomeTex;
    this.skyDomeMat.needsUpdate = true;
  }

  private applyPresetSettings(): void {
    const isN64 = this.stylePreset === 'n64';

    // Fog range: closer atmospheric haze in N64 mode, sweeping vista in GameCube mode
    this.fog.near = isN64 ? 120 : 220;
    this.fog.far = isN64 ? 480 : 920;

    // Brighter saturation & sunlight punch in GameCube mode
    this.sunLight.intensity = isN64 ? 1.18 : 1.42;
    this.hemiLight.intensity = isN64 ? 0.78 : 0.92;

    if (this.renderer) {
      this.renderer.toneMappingExposure = isN64 ? 1.0 : 1.1;
    }

    if (this.canvas) {
      this.canvas.style.imageRendering = isN64 ? 'pixelated' : 'auto';
    }

    const maxAniso = this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 1;
    if (this.courseMeshes) {
      this.courseMeshes.applyStylePreset(this.stylePreset, maxAniso);
    }

    this.applyResolution();
  }

  private applyResolution(): void {
    if (!this.renderer) return;
    const isN64 = this.stylePreset === 'n64';

    if (isN64) {
      this.renderer.setPixelRatio(1);
      const internalW = Math.max(1, Math.round(this.cssWidth * N64_RENDER_SCALE));
      const internalH = Math.max(1, Math.round(this.cssHeight * N64_RENDER_SCALE));
      this.renderer.setSize(internalW, internalH, false);
    } else {
      const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(this.cssWidth, this.cssHeight, false);
    }

    this.camera.aspect = this.cssWidth / Math.max(1, this.cssHeight);
    this.camera.updateProjectionMatrix();
  }

  private updateCamera(frameState: Render3DFrameState, dt: number): void {
    const spline = this.courseSpline!;
    const camDistM = frameState.cameraDistanceMeters;
    const zoom = Math.max(0.65, Math.min(1.6, frameState.zoom ?? 1.0));
    const chaseDist = BASE_CHASE_DISTANCE_M / zoom;
    const chaseHeight = BASE_CHASE_HEIGHT_M / Math.sqrt(zoom);
    const lookAheadM = BASE_LOOKAHEAD_M;

    const activeRider =
      (frameState.selectedRiderId
        ? frameState.riders.find((r) => r.id === frameState.selectedRiderId)
        : undefined) ||
      frameState.riders.find((r) => r.isPlayer) ||
      frameState.riders[0];

    const riderLaneM = activeRider
      ? Math.max(-1.1, Math.min(1.1, activeRider.laneOffset || 0)) * LANE_OFFSET_TO_METERS * 0.35
      : 0;

    spline.sampleRoadFrame(camDistM, riderLaneM, this.tmpFrameA);
    spline.sampleRoadFrame(camDistM + lookAheadM, riderLaneM * 0.4, this.tmpFrameB);
    spline.sampleRoadFrame(camDistM - chaseDist, 0, this.tmpFrameBehind);

    // Desired horizontal heading from rider toward look-ahead point along spline
    const desiredFwd = this.tmpVecA
      .set(
        this.tmpFrameB.position.x - this.tmpFrameA.position.x,
        0,
        this.tmpFrameB.position.z - this.tmpFrameA.position.z
      );
    if (desiredFwd.lengthSq() < 1e-6) {
      desiredFwd.set(this.tmpFrameA.tangent.x, 0, this.tmpFrameA.tangent.z);
    }
    desiredFwd.normalize();

    const jumped = !this.hasCameraInit || Math.abs(camDistM - this.lastCameraDistM) > 120;
    this.lastCameraDistM = camDistM;

    if (jumped) {
      this.smoothedHeading.copy(desiredFwd);
    } else {
      const headingAlpha = 1 - Math.exp(-dt * 3.8);
      this.smoothedHeading.lerp(desiredFwd, headingAlpha);
      if (this.smoothedHeading.lengthSq() > 1e-6) {
        this.smoothedHeading.normalize();
      } else {
        this.smoothedHeading.copy(desiredFwd);
      }
    }

    const minSafeCamY = this.tmpFrameBehind.position.y + 2.3;
    const targetCamY = Math.max(this.tmpFrameA.position.y + chaseHeight, minSafeCamY);

    this.tmpTargetCamPos.set(
      this.tmpFrameA.position.x - this.smoothedHeading.x * chaseDist,
      targetCamY,
      this.tmpFrameA.position.z - this.smoothedHeading.z * chaseDist
    );

    this.tmpTargetLook.set(
      this.tmpFrameB.position.x,
      this.tmpFrameB.position.y + 1.35,
      this.tmpFrameB.position.z
    );

    if (jumped) {
      this.smoothedCamPos.copy(this.tmpTargetCamPos);
      this.smoothedLookTarget.copy(this.tmpTargetLook);
      this.hasCameraInit = true;
    } else {
      const posAlpha = 1 - Math.exp(-dt * 8.5);
      const lookAlpha = 1 - Math.exp(-dt * 7.5);
      this.smoothedCamPos.lerp(this.tmpTargetCamPos, posAlpha);
      this.smoothedLookTarget.lerp(this.tmpTargetLook, lookAlpha);
    }

    this.camera.position.copy(this.smoothedCamPos);
    this.camera.lookAt(this.smoothedLookTarget);
  }

  private updateGroundAndSky(cameraDistanceMeters: number): void {
    const spline = this.courseSpline!;
    const meshes = this.courseMeshes!;

    // Keep sky dome centered on camera
    this.skyDomeMesh.position.copy(this.camera.position);

    // Anchor base biome ground plane beneath local & upcoming road elevations without ever clipping descents
    const minAheadY = spline.getMinYInRange(cameraDistanceMeters - 40, cameraDistanceMeters + 340);
    const groundY = Math.min(this.tmpFrameA.position.y - 2.6, minAheadY - 2.4);

    meshes.groundMesh.position.set(this.camera.position.x, groundY, this.camera.position.z);
    const tile = meshes.groundTileSizeM;
    meshes.groundTexture.offset.set(this.camera.position.x / tile, -this.camera.position.z / tile);
  }

  private updateRiders(riders: RiderState[], selectedRiderId?: string | null): void {
    const spline = this.courseSpline!;
    const count = Math.min(riders.length, MAX_RIDER_INSTANCES);
    this.riderInstancedMesh.count = count;
    this.shadowInstancedMesh.count = count;

    let ringShown = false;

    for (let i = 0; i < count; i++) {
      const rider = riders[i];
      const laneM = Math.max(-1.1, Math.min(1.1, rider.laneOffset || 0)) * LANE_OFFSET_TO_METERS;
      spline.sampleRoadFrame(rider.distance, laneM, this.tmpFrameRider);

      const f = this.tmpFrameRider;
      const right = this.tmpVecA.set(f.right.x, f.right.y, f.right.z).normalize();
      const up = this.tmpVecB.set(f.up.x, f.up.y, f.up.z).normalize();
      const back = this.tmpVecC.set(-f.tangent.x, -f.tangent.y, -f.tangent.z).normalize();

      // Subtle corner lean preview from spline curvature & speed
      const speed = Math.max(0, rider.speed || 0);
      const leanAngle = Math.max(-0.28, Math.min(0.28, f.curvature * speed * speed * 0.032));

      this.tmpBasis.makeBasis(right, up, back);
      this.tmpQuat.setFromRotationMatrix(this.tmpBasis);
      if (Math.abs(leanAngle) > 0.002) {
        // Lean inward into turns (positive curvature = right turn => negative roll around +Z back axis)
        this.tmpLeanQuat.setFromAxisAngle(this.tmpLeanAxis, -leanAngle);
        this.tmpQuat.multiply(this.tmpLeanQuat);
      }

      // Slightly elongated capsule reads immediately as cyclist + bike direction & spacing
      this.tmpScale.set(0.95, 1.0, 1.45);
      const centerYOffset = 0.78;
      this.tmpPos.set(
        f.position.x + up.x * centerYOffset,
        f.position.y + up.y * centerYOffset,
        f.position.z + up.z * centerYOffset
      );
      this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.riderInstancedMesh.setMatrixAt(i, this.tmpMat4);

      resolveRiderMarkerColor(rider, this.tmpColor);
      this.riderInstancedMesh.setColorAt(i, this.tmpColor);

      // Blob shadow lying flush on tarmac surface
      this.tmpBasis.makeBasis(right, up, back);
      this.tmpBasis.multiply(this.tmpLayFlat);
      this.tmpQuat.setFromRotationMatrix(this.tmpBasis);
      this.tmpScale.set(1, 1, 1);
      this.tmpPos.set(
        f.position.x + up.x * 0.035,
        f.position.y + up.y * 0.035,
        f.position.z + up.z * 0.035
      );
      this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.shadowInstancedMesh.setMatrixAt(i, this.tmpMat4);

      const isFocusRider = selectedRiderId ? rider.id === selectedRiderId : rider.isPlayer;
      if (isFocusRider && !ringShown) {
        this.playerRingMesh.visible = true;
        this.playerRingMesh.position.set(
          f.position.x + up.x * 0.05,
          f.position.y + up.y * 0.05,
          f.position.z + up.z * 0.05
        );
        this.playerRingMesh.quaternion.copy(this.tmpQuat);
        ringShown = true;
      }
    }

    if (!ringShown) {
      this.playerRingMesh.visible = false;
    }

    this.riderInstancedMesh.instanceMatrix.needsUpdate = true;
    if (this.riderInstancedMesh.instanceColor) {
      this.riderInstancedMesh.instanceColor.needsUpdate = true;
    }
    this.shadowInstancedMesh.instanceMatrix.needsUpdate = true;
  }
}
