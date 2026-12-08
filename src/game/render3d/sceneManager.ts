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
  ROAD_SURFACE_ELEV_M,
  type BuiltCourseMeshes,
  type Render3DStylePreset,
} from './roadMeshBuilder.ts';
import {
  PELOTON_LANE_OFFSET_TO_METERS,
  PelotonRenderer3D,
} from './pelotonRenderer3d.ts';
import { Terrain3D, type TerrainCoverKind } from './terrainMeshBuilder.ts';
import {
  createManualWeatherState,
  DEFAULT_DAYTIME_WEATHER,
  fetchTodayDaytimeWeather,
  type DaytimeWeatherState,
  type WeatherPresetId,
} from './weatherService3d.ts';
import { SkySystem3D } from './skySystem3d.ts';
import { OverlayHud3D, type OverlayHud3DOptions } from './overlayHud3d.ts';

export type { Render3DStylePreset } from './roadMeshBuilder.ts';
export type { TerrainCoverKind } from './terrainMeshBuilder.ts';
export type { DaytimeWeatherState, WeatherPresetId } from './weatherService3d.ts';

export type WeatherMode3D = 'live' | WeatherPresetId;

export const WEATHER_CYCLE_ORDER: readonly WeatherMode3D[] = [
  'live',
  'clear',
  'partly-cloudy',
  'overcast',
  'misty',
  'rain',
  'snow',
];

export interface WeatherCycleResult3D {
  mode: WeatherMode3D;
  weather: DaytimeWeatherState;
  toastLabel: string;
}

export interface Render3DFrameState {
  riders: RiderState[];
  cameraDistanceMeters: number;
  selectedRiderId?: string | null;
  zoom?: number;
  dtSeconds?: number;
  isNeutralized?: boolean;
}

const N64_RENDER_SCALE = 0.55;
const BASE_CHASE_DISTANCE_M = 9.5;
const BASE_CHASE_HEIGHT_M = 3.6;
const BASE_LOOKAHEAD_M = 22.0;

function formatWeatherToastLabel(mode: WeatherMode3D, weather: DaytimeWeatherState): string {
  if (mode === 'live') {
    if (weather.isLive && weather.tempC !== null) {
      return `Sky: Live (${weather.label}, ${weather.tempC}°C)`;
    }
    return `Sky: Live (${weather.label})`;
  }
  return `Sky: ${weather.label}`;
}

/**
 * Imperative Three.js 3D renderer with retro N64 / GameCube style presets,
 * broadcast chase camera damping, articulated low-poly 3D peloton cyclists,
 * two-tier real-world / synthetic DEM 3D vistas with stylized satellite overlay,
 * live daytime sky/cloud/weather atmosphere, and projected 2D HUD rider tags.
 */
export class ThreeSceneRenderer {
  private canvas: HTMLCanvasElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;

  private hemiLight: THREE.HemisphereLight;
  private sunLight: THREE.DirectionalLight;
  private fog: THREE.Fog;
  private readonly backgroundColor = new THREE.Color('#c0e1f5');

  private skySystem: SkySystem3D;
  private overlayHud: OverlayHud3D;
  private showOverlayTags = true;
  private lastSelectedRiderId: string | null | undefined = null;
  private lastPlayerState: RiderState | null = null;
  private readonly overlayOpts: OverlayHud3DOptions = {
    enabled: true,
    selectedRiderId: null,
    stylePreset: 'gamecube',
  };

  private weatherMode: WeatherMode3D = 'live';
  private liveWeather: DaytimeWeatherState = { ...DEFAULT_DAYTIME_WEATHER };
  private weatherFetchController: AbortController | null = null;
  private weatherFetchToken = 0;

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

  constructor() {
    this.scene = new THREE.Scene();
    this.scene.background = this.backgroundColor;

    this.fog = new THREE.Fog(this.backgroundColor.getHex(), 1150, 11600);
    this.scene.fog = this.fog;

    // Expansive 16 km frustum to reveal sweeping 12 km mountain panoramas
    this.camera = new THREE.PerspectiveCamera(56, 16 / 9, 0.5, 16000);

    // Bright GameCube / N64 outdoor lighting driven by SkySystem3D
    this.hemiLight = new THREE.HemisphereLight('#8ac4f0', '#6c925a', 1.08);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#fff5db', 1.46);
    this.sunLight.position.set(1800, 1850, 1900);
    this.scene.add(this.sunLight);

    // Procedural sky dome, drifting low-poly clouds, and weather precipitation volume
    this.skySystem = new SkySystem3D();
    this.skySystem.attach(this.scene);
    this.applyResolvedAtmosphere();

    // Projected 2D Canvas HUD overlay for rider name tags & status badges
    this.overlayHud = new OverlayHud3D();

    // Step 2: Articulated low-poly InstancedMesh 3D cyclists (aligned flush with +0.12m road ribbon)
    this.pelotonRenderer = new PelotonRenderer3D();
    this.pelotonRenderer.root.position.y = ROAD_SURFACE_ELEV_M;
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
    this.renderer.toneMappingExposure = this.stylePreset === 'gamecube' ? 1.05 : 1.0;

    const w = canvas.clientWidth || canvas.parentElement?.clientWidth || this.cssWidth;
    const h = canvas.clientHeight || canvas.parentElement?.clientHeight || this.cssHeight;
    this.cssWidth = Math.max(1, w);
    this.cssHeight = Math.max(1, h);

    this.applyPresetSettings();
  }

  public mountOverlay(canvas: HTMLCanvasElement | null): void {
    if (this.disposed) return;
    this.overlayHud.mount(canvas);
    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    this.overlayHud.resize(this.cssWidth, this.cssHeight, dpr);
  }

  public getOverlayTagsVisible(): boolean {
    return this.showOverlayTags;
  }

  public setOverlayTagsVisible(visible: boolean): void {
    this.showOverlayTags = visible;
    if (!visible) {
      this.overlayHud.clear();
    } else if (this.hasCameraInit && !this.disposed) {
      this.renderOverlayHud();
    }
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

  public getWeatherMode(): WeatherMode3D {
    return this.weatherMode;
  }

  public setWeatherMode(mode: WeatherMode3D): WeatherCycleResult3D {
    this.weatherMode = mode;
    const activeWeather = this.getActiveWeatherState();
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const isPaused = !this.hasCameraInit || nowMs - this.lastRenderTimeMs > 60;

    this.skySystem.setWeather(activeWeather, isPaused);
    if (isPaused) {
      this.skySystem.update(this.camera.position, 1 / 60);
      this.applyResolvedAtmosphere();
      if (this.hasCameraInit && this.renderer && !this.disposed) {
        this.renderer.render(this.scene, this.camera);
      }
    }

    return {
      mode,
      weather: activeWeather,
      toastLabel: formatWeatherToastLabel(mode, activeWeather),
    };
  }

  public cycleWeatherMode(): WeatherCycleResult3D {
    const idx = WEATHER_CYCLE_ORDER.indexOf(this.weatherMode);
    const nextMode = WEATHER_CYCLE_ORDER[(idx + 1) % WEATHER_CYCLE_ORDER.length];
    return this.setWeatherMode(nextMode);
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

    // Immediately configure vibrant default daytime atmosphere for frame 1, then fetch live weather if real-geo
    this.liveWeather = { ...DEFAULT_DAYTIME_WEATHER };
    this.applyBiomeAtmosphere(course, theme);
    this.applyPresetSettings();
    this.launchLiveWeatherFetch(spline);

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
        getCameraPos: () => (this.hasCameraInit ? this.camera.position : null),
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
      dt,
      frameState.isNeutralized
    );
    this.updateCamera(frameState, dt);
    this.skySystem.update(this.camera.position, dt);
    this.applyResolvedAtmosphere();
    this.updateGroundAndSky(this.smoothedCamDistM);

    if (this.terrain && this.terrainReady) {
      this.terrain.updateVisibility(this.camera.position);
    }

    this.renderer.render(this.scene, this.camera);

    // Track active player for arch distance callouts without allocating closures/arrays
    this.lastSelectedRiderId = frameState.selectedRiderId;
    let activePlayer: RiderState | null = null;
    const riders = frameState.riders;
    for (let i = 0; i < riders.length; i++) {
      if (riders[i].isPlayer) {
        activePlayer = riders[i];
        break;
      }
    }
    if (!activePlayer && riders.length > 0) {
      activePlayer = riders[0];
    }
    this.lastPlayerState = activePlayer;

    this.renderOverlayHud();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.terrainBuildToken++;
    this.abortWeatherFetch();

    this.clearCourseMeshes();

    this.overlayHud.dispose();
    this.skySystem.dispose();

    this.scene.remove(this.pelotonRenderer.root);
    this.pelotonRenderer.dispose();

    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
    this.canvas = null;
  }

  private renderOverlayHud(): void {
    if (this.disposed || !this.courseMeshes) return;
    const headView = this.pelotonRenderer.getHeadAnchors();
    this.overlayOpts.enabled = this.showOverlayTags;
    this.overlayOpts.selectedRiderId = this.lastSelectedRiderId;
    this.overlayOpts.stylePreset = this.stylePreset;
    this.overlayHud.render(
      this.camera,
      headView.anchors,
      headView.count,
      this.lastPlayerState,
      this.courseMeshes.archMarkers,
      this.overlayOpts
    );
  }

  private getActiveWeatherState(): DaytimeWeatherState {
    return this.weatherMode === 'live'
      ? this.liveWeather
      : createManualWeatherState(this.weatherMode);
  }

  private abortWeatherFetch(): void {
    this.weatherFetchToken++;
    if (this.weatherFetchController) {
      this.weatherFetchController.abort();
      this.weatherFetchController = null;
    }
  }

  private launchLiveWeatherFetch(spline: CourseSpline3D): void {
    this.abortWeatherFetch();
    if (!spline.hasRealGeo) return;

    const token = ++this.weatherFetchToken;
    const controller = new AbortController();
    this.weatherFetchController = controller;

    // Sample midpoint of the GPX route for representative regional daytime weather
    spline.sampleRoadFrame(spline.totalDistanceM * 0.5, 0, this.tmpFrameA);
    const midGeo = spline.localXZToLatLon(this.tmpFrameA.position.x, this.tmpFrameA.position.z);

    void fetchTodayDaytimeWeather(midGeo.lat, midGeo.lon, controller.signal)
      .then((weather) => {
        if (this.disposed || this.weatherFetchToken !== token) return;
        this.liveWeather = weather;
        if (this.weatherMode === 'live') {
          const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
          const isPaused = !this.hasCameraInit || nowMs - this.lastRenderTimeMs > 60;
          this.skySystem.setWeather(weather, isPaused);
          if (isPaused) {
            this.skySystem.update(this.camera.position, 1 / 60);
            this.applyResolvedAtmosphere();
            if (this.hasCameraInit && this.renderer) {
              this.renderer.render(this.scene, this.camera);
            }
          }
        }
      })
      .catch(() => {
        // Silent fallback: keep DEFAULT_DAYTIME_WEATHER
      });
  }

  private clearCourseMeshes(): void {
    this.terrainBuildToken++;
    this.terrainReady = false;
    this.abortWeatherFetch();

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
    this.skySystem.setBiome(scenery.preset.id, true);
    this.skySystem.setWeather(this.getActiveWeatherState(), true);
    this.applyResolvedAtmosphere();
  }

  private applyResolvedAtmosphere(): void {
    const atmo = this.skySystem.getAtmosphere();
    this.backgroundColor.copy(atmo.horizonColor);
    this.fog.color.copy(atmo.horizonColor);
    this.fog.near = atmo.fogNear;
    this.fog.far = atmo.fogFar;

    this.sunLight.color.copy(atmo.sunColor);
    this.sunLight.intensity = atmo.sunIntensity;
    this.sunLight.position.copy(atmo.sunDirection).multiplyScalar(3200);

    this.hemiLight.color.copy(atmo.hemiSkyColor);
    this.hemiLight.groundColor.copy(atmo.hemiGroundColor);
    this.hemiLight.intensity = atmo.hemiIntensity;
  }

  private applyPresetSettings(): void {
    const isN64 = this.stylePreset === 'n64';

    this.skySystem.setStylePreset(this.stylePreset);
    this.applyResolvedAtmosphere();

    if (this.renderer) {
      // Balanced exposure keeps stylized satellite terrain and vibrant sky rich without blowing out highlights
      this.renderer.toneMappingExposure = isN64 ? 1.0 : 1.05;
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
    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    this.overlayHud.resize(this.cssWidth, this.cssHeight, dpr);

    if (!this.renderer) return;
    const isN64 = this.stylePreset === 'n64';

    if (isN64) {
      this.renderer.setPixelRatio(1);
      const internalW = Math.max(1, Math.round(this.cssWidth * N64_RENDER_SCALE));
      const internalH = Math.max(1, Math.round(this.cssHeight * N64_RENDER_SCALE));
      this.renderer.setSize(internalW, internalH, false);
    } else {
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
