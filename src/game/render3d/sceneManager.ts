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
import {
  PELOTON_LANE_OFFSET_TO_METERS,
  PelotonRenderer3D,
} from './pelotonRenderer3d.ts';
import { Terrain3D, type TerrainCoverKind } from './terrainMeshBuilder.ts';

export type { Render3DStylePreset } from './roadMeshBuilder.ts';
export type { TerrainCoverKind } from './terrainMeshBuilder.ts';

export interface Render3DFrameState {
  riders: RiderState[];
  cameraDistanceMeters: number;
  selectedRiderId?: string | null;
  zoom?: number;
  dtSeconds?: number;
}

const N64_RENDER_SCALE = 0.55;
const BASE_CHASE_DISTANCE_M = 9.5;
const BASE_CHASE_HEIGHT_M = 3.6;
const BASE_LOOKAHEAD_M = 22.0;

function createSkyDomeTexture(
  topHex: string,
  midHex: string | undefined,
  horizonHex: string
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const resolvedMid = midHex || topHex;

  // Blend an upper-horizon transition stop so the visible sky band right above the mountains stays biome-tinted
  const midColor = new THREE.Color(resolvedMid);
  const horColor = new THREE.Color(horizonHex);
  const upperHorColor = midColor.clone().lerp(horColor, 0.55);

  const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
  grad.addColorStop(0.0, topHex);
  grad.addColorStop(0.26, resolvedMid);
  grad.addColorStop(0.43, `#${upperHorColor.getHexString()}`);
  grad.addColorStop(0.50, horizonHex);
  grad.addColorStop(1.0, horizonHex);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Imperative Three.js 3D renderer with retro N64 / GameCube style presets,
 * broadcast chase camera damping, articulated low-poly 3D peloton cyclists,
 * and two-tier real-world / synthetic DEM 3D vistas with stylized satellite overlay.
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

  private pelotonRenderer: PelotonRenderer3D;
  private terrain: Terrain3D | null = null;
  private terrainReady = false;
  private terrainBuildToken = 0;

  private courseSpline: CourseSpline3D | null = null;
  private courseMeshes: BuiltCourseMeshes | null = null;
  private activeCourseId: string | null = null;
  private activeThemeKey: string | null = null;

  private stylePreset: Render3DStylePreset = 'gamecube';
  private satelliteOverlayEnabled = true;
  private cssWidth = 960;
  private cssHeight = 540;
  private disposed = false;

  // Broadcast chase camera smoothing state
  private hasCameraInit = false;
  private lastCameraDistM = 0;
  private smoothedCamDistM = 0;
  private smoothedCamLaneM = 0;
  private lastRenderTimeMs = 0;
  private smoothedHeading = new THREE.Vector3(0, 0, -1);
  private smoothedCamPos = new THREE.Vector3(0, 3.6, 9.5);
  private smoothedLookTarget = new THREE.Vector3(0, 1.1, -22);

  // Reusable scratch objects (zero per-frame heap allocations)
  private readonly tmpFrameA: RoadFrame3D = createRoadFrame3D();
  private readonly tmpFrameB: RoadFrame3D = createRoadFrame3D();
  private readonly tmpFrameBehind: RoadFrame3D = createRoadFrame3D();
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpTargetCamPos = new THREE.Vector3();
  private readonly tmpTargetLook = new THREE.Vector3();
  private readonly horizonColor = new THREE.Color('#c2e3f5');
  private readonly tmpColorA = new THREE.Color();
  private readonly tmpColorB = new THREE.Color();

  constructor() {
    this.scene = new THREE.Scene();
    this.scene.background = this.horizonColor.clone();

    this.fog = new THREE.Fog(this.horizonColor.getHex(), 1100, 11500);
    this.scene.fog = this.fog;

    // Expansive 16 km frustum to reveal sweeping 12 km mountain panoramas
    this.camera = new THREE.PerspectiveCamera(56, 16 / 9, 0.5, 16000);

    // Bright GameCube / N64 outdoor lighting so shaded hillsides retain rich color
    this.hemiLight = new THREE.HemisphereLight('#b9e4ff', '#658a62', 1.06);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#fff6e0', 1.52);
    this.sunLight.position.set(1800, 2400, 1300);
    this.scene.add(this.sunLight);

    // Sky dome gradient shell (follows camera XZ, horizon blends seamlessly with Fog)
    this.skyDomeGeom = new THREE.SphereGeometry(14500, 18, 12);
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

    // Step 2: Articulated low-poly InstancedMesh 3D cyclists
    this.pelotonRenderer = new PelotonRenderer3D();
    this.scene.add(this.pelotonRenderer.root);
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
    this.renderer.toneMappingExposure = this.stylePreset === 'gamecube' ? 1.12 : 1.0;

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

  public getSatelliteOverlayEnabled(): boolean {
    return this.satelliteOverlayEnabled;
  }

  public setSatelliteOverlayEnabled(enabled: boolean): void {
    this.satelliteOverlayEnabled = enabled;
    if (this.terrain) {
      this.terrain.setSatelliteOverlayEnabled(enabled);
    }
    if (this.hasCameraInit && this.renderer && !this.disposed) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  public getTerrain(): Terrain3D | null {
    return this.terrain;
  }

  public sampleTerrainHeight(x: number, z: number): number {
    return this.terrain ? this.terrain.sampleTerrainHeight(x, z) : 0;
  }

  public sampleTerrainCover(x: number, z: number): TerrainCoverKind {
    return this.terrain ? this.terrain.sampleTerrainCover(x, z) : 'meadow';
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

    const spline = new CourseSpline3D(course);
    this.courseSpline = spline;
    this.courseMeshes = buildCourseRoadMeshes(spline, course, theme);
    this.scene.add(this.courseMeshes.root);
    // Keep fallback biome ground plane visible ONLY during the brief initial async DEM build
    this.courseMeshes.groundMesh.visible = true;
    this.scene.add(this.courseMeshes.groundMesh);

    this.activeCourseId = course.id;
    this.activeThemeKey = themeKey;
    this.hasCameraInit = false;
    this.pelotonRenderer.resetState();

    this.applyBiomeAtmosphere(course, theme);
    this.applyPresetSettings();

    // Launch race-guarded async two-tier Terrain3D build (sync-fast for cached or synthetic courses)
    const buildToken = ++this.terrainBuildToken;
    const nextTerrain = new Terrain3D();
    const isCancelled = () => this.disposed || this.terrainBuildToken !== buildToken;
    const maxAniso = this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 1;

    void nextTerrain
      .buildForCourse(spline, course, theme ?? course.theme, this.stylePreset, isCancelled, {
        satelliteOverlayEnabled: this.satelliteOverlayEnabled,
        maxAnisotropy: maxAniso,
        initialCameraPos: this.hasCameraInit ? this.camera.position : null,
        onTextureUpdated: () => {
          if (isCancelled() || !this.hasCameraInit || !this.renderer) return;
          const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
          // Trigger an immediate refresh when paused (avoid duplicate renders during active 60fps loop)
          if (nowMs - this.lastRenderTimeMs > 48) {
            this.renderer.render(this.scene, this.camera);
          }
        },
      })
      .then((ok) => {
        if (!ok || isCancelled()) {
          nextTerrain.dispose();
          return;
        }
        if (this.terrain) {
          this.scene.remove(this.terrain.root);
          this.terrain.dispose();
        }
        this.terrain = nextTerrain;
        const liveMaxAniso = this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 1;
        this.terrain.setStylePreset(this.stylePreset, liveMaxAniso);
        this.terrain.setSatelliteOverlayEnabled(this.satelliteOverlayEnabled);
        this.scene.add(this.terrain.root);
        this.terrainReady = true;

        // Remove temporary flat fallback ground plane once 3D terrain is live
        if (this.courseMeshes) {
          this.courseMeshes.groundMesh.visible = false;
          this.scene.remove(this.courseMeshes.groundMesh);
        }

        if (this.hasCameraInit) {
          this.terrain.updateVisibility(this.camera.position);
          this.renderer?.render(this.scene, this.camera);
        }
      })
      .catch(() => {
        nextTerrain.dispose();
      });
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

    // Update rider visual kinematics first so the chase camera tracks current-frame smoothed positions
    this.pelotonRenderer.update(
      frameState.riders,
      this.courseSpline,
      frameState.selectedRiderId,
      dt
    );
    this.updateCamera(frameState, dt);
    this.updateGroundAndSky(this.smoothedCamDistM);

    if (this.terrain && this.terrainReady) {
      this.terrain.updateVisibility(this.camera.position);
    }

    this.renderer.render(this.scene, this.camera);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.terrainBuildToken++;

    this.clearCourseMeshes();

    if (this.skyDomeTex) {
      this.skyDomeTex.dispose();
      this.skyDomeTex = null;
    }
    this.skyDomeGeom.dispose();
    this.skyDomeMat.dispose();

    this.scene.remove(this.pelotonRenderer.root);
    this.pelotonRenderer.dispose();

    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
    this.canvas = null;
  }

  private clearCourseMeshes(): void {
    this.terrainBuildToken++;
    this.terrainReady = false;

    if (this.terrain) {
      this.scene.remove(this.terrain.root);
      this.terrain.dispose();
      this.terrain = null;
    }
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

    const skyTopHex = preset.skyTopColor || '#3b82f6';
    const skyMidHex = preset.skyMidColor;
    const skyBottomHex = preset.skyBottomColor || '#dff2fb';

    // Blend pale skyBottomColor ~28% toward skyMid/skyTop so horizon & fog match the active biome sky rather than stark white
    this.tmpColorA.set(skyBottomHex);
    this.tmpColorB.set(skyMidHex || skyTopHex);
    this.horizonColor.copy(this.tmpColorA).lerp(this.tmpColorB, skyMidHex ? 0.30 : 0.22);
    const horizonHex = `#${this.horizonColor.getHexString()}`;

    this.scene.background = this.horizonColor.clone();
    this.fog.color.copy(this.horizonColor);

    this.hemiLight.color.set(skyMidHex || skyTopHex);
    // Lift ground bounce slightly toward warm neutral so shaded hillsides retain rich color
    this.tmpColorA.set(preset.landColor || '#5c8454');
    this.tmpColorB.set('#96a88e');
    this.hemiLight.groundColor.copy(this.tmpColorA).lerp(this.tmpColorB, 0.28);

    if (this.skyDomeTex) {
      this.skyDomeTex.dispose();
    }
    this.skyDomeTex = createSkyDomeTexture(skyTopHex, skyMidHex, horizonHex);
    this.skyDomeMat.map = this.skyDomeTex;
    this.skyDomeMat.needsUpdate = true;
  }

  private applyPresetSettings(): void {
    const isN64 = this.stylePreset === 'n64';

    // Expansive vista fog: N64 atmospheric horizon haze vs clear GameCube mountain panoramas
    this.fog.near = isN64 ? 450 : 1100;
    this.fog.far = isN64 ? 4800 : 11500;

    // Brighter saturation & sunlight punch in GameCube mode while keeping shaded slopes rich
    this.sunLight.intensity = isN64 ? 1.30 : 1.52;
    this.hemiLight.intensity = isN64 ? 0.94 : 1.06;

    if (this.renderer) {
      this.renderer.toneMappingExposure = isN64 ? 1.02 : 1.12;
    }

    if (this.canvas) {
      this.canvas.style.imageRendering = isN64 ? 'pixelated' : 'auto';
    }

    const maxAniso = this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 1;
    if (this.courseMeshes) {
      this.courseMeshes.applyStylePreset(this.stylePreset, maxAniso);
    }
    this.pelotonRenderer.setStylePreset(this.stylePreset, maxAniso);
    if (this.terrain) {
      this.terrain.setStylePreset(this.stylePreset, maxAniso);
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
    const rawCamDistM = frameState.cameraDistanceMeters;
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

    const riderKey = activeRider ? activeRider.id || activeRider.name : null;
    const riderVisual = riderKey ? this.pelotonRenderer.getRiderVisualState(riderKey) : undefined;

    // Drive camera distance from active rider's smoothed distance (preserving finish-line camera clamp)
    const targetCamDistM =
      activeRider &&
      riderVisual &&
      Math.abs(rawCamDistM - activeRider.distance) < 0.75
        ? riderVisual.smoothDistM
        : rawCamDistM;

    const playerSmoothLaneM = riderVisual
      ? riderVisual.smoothLaneM
      : activeRider
      ? Math.max(-1.0, Math.min(1.0, activeRider.laneOffset || 0)) * PELOTON_LANE_OFFSET_TO_METERS
      : 0;
    const targetCamLaneM = 0.35 * playerSmoothLaneM;

    const jumped = !this.hasCameraInit || Math.abs(targetCamDistM - this.lastCameraDistM) > 20;
    this.lastCameraDistM = targetCamDistM;

    if (jumped) {
      this.smoothedCamDistM = targetCamDistM;
      this.smoothedCamLaneM = targetCamLaneM;
    } else {
      const distAlpha = 1 - Math.exp(-7.0 * dt);
      const laneAlpha = 1 - Math.exp(-1.6 * dt);
      this.smoothedCamDistM += (targetCamDistM - this.smoothedCamDistM) * distAlpha;
      this.smoothedCamLaneM += (targetCamLaneM - this.smoothedCamLaneM) * laneAlpha;
    }

    spline.sampleRoadFrame(this.smoothedCamDistM, this.smoothedCamLaneM, this.tmpFrameA);
    spline.sampleRoadFrame(this.smoothedCamDistM + lookAheadM, this.smoothedCamLaneM * 0.4, this.tmpFrameB);
    spline.sampleRoadFrame(this.smoothedCamDistM - chaseDist, this.smoothedCamLaneM * 0.5, this.tmpFrameBehind);

    // Desired horizontal heading from smoothed camera anchor toward look-ahead point along spline
    const desiredFwd = this.tmpVecA.set(
      this.tmpFrameB.position.x - this.tmpFrameA.position.x,
      0,
      this.tmpFrameB.position.z - this.tmpFrameA.position.z
    );
    if (desiredFwd.lengthSq() < 1e-6) {
      desiredFwd.set(this.tmpFrameA.tangent.x, 0, this.tmpFrameA.tangent.z);
    }
    desiredFwd.normalize();

    if (jumped) {
      this.smoothedHeading.copy(desiredFwd);
    } else {
      const headingAlpha = 1 - Math.exp(-3.0 * dt);
      this.smoothedHeading.lerp(desiredFwd, headingAlpha);
      if (this.smoothedHeading.lengthSq() > 1e-6) {
        this.smoothedHeading.normalize();
      } else {
        this.smoothedHeading.copy(desiredFwd);
      }
    }

    const minSafeCamY = this.tmpFrameBehind.position.y + 2.2;
    const targetCamY = Math.max(this.tmpFrameA.position.y + chaseHeight, minSafeCamY);

    this.tmpTargetCamPos.set(
      this.tmpFrameA.position.x - this.smoothedHeading.x * chaseDist,
      targetCamY,
      this.tmpFrameA.position.z - this.smoothedHeading.z * chaseDist
    );

    this.tmpTargetLook.set(
      this.tmpFrameB.position.x,
      this.tmpFrameB.position.y + 1.05,
      this.tmpFrameB.position.z
    );

    if (jumped) {
      this.smoothedCamPos.copy(this.tmpTargetCamPos);
      this.smoothedLookTarget.copy(this.tmpTargetLook);
      this.hasCameraInit = true;
    } else {
      const posAlpha = 1 - Math.exp(-7.0 * dt);
      const lookAlpha = 1 - Math.exp(-4.5 * dt);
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

    // Only animate the temporary fallback flat ground plane while DEM terrain is still loading
    if (!this.terrainReady && meshes.groundMesh.visible) {
      const minAheadY = spline.getMinYInRange(cameraDistanceMeters - 40, cameraDistanceMeters + 340);
      const groundY = Math.min(this.tmpFrameA.position.y - 2.6, minAheadY - 2.4);

      meshes.groundMesh.position.set(this.camera.position.x, groundY, this.camera.position.z);
      const tile = meshes.groundTileSizeM;
      meshes.groundTexture.offset.set(this.camera.position.x / tile, -this.camera.position.z / tile);
    }
  }
}
