/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type {
  CourseRoute,
  NeutralPaceCarState,
  PelotonGroup,
  RiderState,
  RouteTheme,
} from '../types.ts';
import { resolveCourseSceneryConfig } from '../scenerySelector.ts';
import { CourseSpline3D, createRoadFrame3D, type RoadFrame3D } from './courseSpline3d.ts';
import {
  buildCourseRoadMeshes,
  ROAD_SURFACE_ELEV_M,
  type BuiltCourseMeshes,
} from './roadMeshBuilder.ts';
import {
  MAX_PELOTON_INSTANCES,
  PelotonRenderer3D,
  type PelotonCameraCullingInfo3D,
  type PelotonGraphicsQualityTier,
  type PelotonUpdateTimings3D,
} from './pelotonRenderer3d.ts';
import {
  evalSingleRiderWake3D,
  REALISTIC_3D_MAX_GAP_M,
  REALISTIC_3D_WAKE_BASE_HALF_WIDTH_M,
  REALISTIC_3D_WAKE_PEAK,
  REALISTIC_3D_WAKE_SPREAD_PER_M,
} from '../drafting.ts';
import {
  createSatelliteCoverSample,
  Terrain3D,
  type TerrainColorMode3D,
  type TerrainCoverKind,
} from './terrainMeshBuilder.ts';
import {
  getImmediateRouteClimateProfile,
  resolveRouteClimateProfile,
} from '../routeClimate.ts';
import {
  DEFAULT_DAYTIME_WEATHER,
  fetchTodayDaytimeWeather,
  getManualWeatherStateReadonly,
  type DaytimeWeatherState,
  type WeatherPresetId,
} from './weatherService3d.ts';
import {
  createAtmosphericHazeUniforms,
  FOG_EXP2_92_DIST_FACTOR,
  FOG_EXP2_95_DIST_FACTOR,
  FOG_ONSET_DIST_M,
  installAtmosphericBeerLambertFogChunk,
  SkySystem3D,
  type AtmosphericHazeUniforms3D,
} from './skySystem3d.ts';
import { OverlayHud3D, type OverlayHud3DOptions } from './overlayHud3d.ts';
import {
  CameraRig3D,
  CAMERA_MODES_3D,
  CAMERA_MODE_LABELS_3D,
  type CameraMode3D,
  type CameraRig3DUpdateParams,
} from './cameraRig3d.ts';
import {
  collectBridgeAndWaterCausewaySpans,
  createFallbackOsmSceneryDataset,
  fetchOsmSceneryForCourse,
  loadCachedOsmSceneryDataset,
  type OsmSceneryDataset3D,
} from './osmLandcover3d.ts';
import {
  SceneryInstancer3D,
  type SceneryBuildStats3D,
} from './sceneryInstancer3d.ts';
import { RoadsideClutter3D } from './roadsideClutter3d.ts';
import { PaceCarRenderer3D } from './paceCar3d.ts';
import { DustPlumeSystem3D } from './dustPlumeSystem3d.ts';
import {
  computePresetPixelRatio,
  computeV2PresetPixelRatio,
  getGraphicsPresetConfig,
  getWorldEngineV2PresetConfig,
  loadGraphicsPresetPreference,
  loadWorldEngineV2Preference,
  normalizeGraphicsPresetTier,
  type GraphicsPresetTier,
} from './graphicsPresets.ts';
import { TerrainWorkerClient } from '../../world/terrainWorkerClient.ts';
import { BIOME_PALETTES, selectBiomePalette, type BiomePalette } from '../../world/BiomeAtlas.ts';
import { AtmosphereSystem, V2_SHADOW_FRUSTUM_HALF_EXTENT_M } from '../../world/AtmosphereSystem.ts';
import { TerrainChunkManager } from '../../world/TerrainChunkManager.ts';
import { FarHorizonLayer } from '../../world/FarHorizonLayer.ts';
import { FoliageScatter } from '../../world/FoliageScatter.ts';
import { RoadsideGrassRing } from '../../world/RoadsideGrassRing.ts';
import { RoadsideFurnitureV2 } from '../../world/RoadsideFurnitureV2.ts';
import { formatClimateTelemetry } from '../../world/ClimateLookup.ts';

export type { PelotonGraphicsQualityTier } from './pelotonRenderer3d.ts';
export type { GraphicsPresetTier } from './graphicsPresets.ts';
export type { TerrainColorMode3D, TerrainCoverKind } from './terrainMeshBuilder.ts';
export type { DaytimeWeatherState, WeatherPresetId } from './weatherService3d.ts';
export type { CameraMode3D } from './cameraRig3d.ts';
export { CAMERA_MODES_3D, CAMERA_MODE_LABELS_3D };

export interface TerrainColorCycleResult3D {
  mode: TerrainColorMode3D;
  toastLabel: string;
}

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

export interface CameraCycleResult3D {
  mode: CameraMode3D;
  label: string;
  toastLabel: string;
}

function createBridgeSpanChecker(
  spline: CourseSpline3D,
  osm: OsmSceneryDataset3D,
  terrain: Terrain3D,
  course: CourseRoute
): (distM: number) => boolean {
  const spans = collectBridgeAndWaterCausewaySpans(spline, osm, terrain, course);
  if (spans.length === 0) {
    return () => false;
  }
  const isCircuit = spline.hasWrappedLeadOut;
  return (distM: number) => {
    const checkM = isCircuit ? spline.mapToCanonicalCircuitDistance(distM) : distM;
    for (let i = 0; i < spans.length; i++) {
      const span = spans[i];
      if (checkM >= span.startM && checkM <= span.endM) {
        return true;
      }
    }
    return false;
  };
}

export interface Render3DFrameState {
  riders: RiderState[];
  groups?: PelotonGroup[];
  cameraDistanceMeters: number;
  selectedRiderId?: string | null;
  zoom?: number;
  dtSeconds?: number;
  simElapsedSeconds?: number;
  simSpeed?: number;
  isPaused?: boolean;
  isNeutralized?: boolean;
  paceCar?: NeutralPaceCarState | null;
}

export interface Scene3DProfilerSnapshot {
  fps: number;
  avgFrameMs: number;
  p95FrameMs: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  packMs: number;
  pelotonMs: number;
  clutterMs: number;
  terrainMs: number;
  webglRenderMs: number;
  hud2dMs: number;
  cameraMode: CameraMode3D;
  graphicsPreset: GraphicsPresetTier;
  pixelRatio: number;
  pass3Overlaps: number;
  pass4bCorrections: number;
  pass4bCapHits: number;
  maxLatJumpM: number;
  maxLongJumpM: number;
  worldEngineV2: boolean;
  v2Lod0Chunks: number;
  v2Lod1Chunks: number;
  v2Lod2Chunks: number;
  v2QueuedChunks: number;
  v2InFlightChunks: number;
  v2TotalBuilt: number;
  v2TotalEvicted: number;
  v2TownChunks: number;
  v2BuildingCount: number;
  v2FoliageDrawCalls: number;
  v2FoliageInstances: number;
  v2GrassDrawCalls: number;
  v2GrassTufts: number;
  v2DemY: number | null;
  v2RoadY: number | null;
  v2DemOffsetM: number;
  v2DemCalibrated: boolean;
  v2ClimateText: string;
}

const HELICOPTER_FOG_SCALE = 1.15;
const DRAFT_CONE_VIS_LEN_M = REALISTIC_3D_MAX_GAP_M;
const DRAFT_CONE_VIS_REAR_Z_M = -0.875;
const DRAFT_CONE_VIS_RANGE_SQ = 36 * 36;
const DRAFT_CONE_VIS_SIGMA = 1.85;

function createDraftConeGeometry(): THREE.BufferGeometry {
  const segs = 12;
  const vertCount = (segs + 1) * 2;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  for (let row = 0; row <= segs; row++) {
    const v = row / segs;
    const gap = v * DRAFT_CONE_VIS_LEN_M;
    const z = DRAFT_CONE_VIS_REAR_Z_M - gap;
    const halfW =
      (REALISTIC_3D_WAKE_BASE_HALF_WIDTH_M + REALISTIC_3D_WAKE_SPREAD_PER_M * gap) *
      DRAFT_CONE_VIS_SIGMA;

    const pIdx = row * 6;
    positions[pIdx] = -halfW;
    positions[pIdx + 1] = 0;
    positions[pIdx + 2] = z;
    positions[pIdx + 3] = halfW;
    positions[pIdx + 4] = 0;
    positions[pIdx + 5] = z;

    const uvIdx = row * 4;
    uvs[uvIdx] = 0;
    uvs[uvIdx + 1] = v;
    uvs[uvIdx + 2] = 1;
    uvs[uvIdx + 3] = v;
  }

  for (let row = 0; row < segs; row++) {
    const a = row * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, b, c, b, d, c);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function createDraftConeTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const img = ctx.createImageData(size, size);
  const data = img.data;
  for (let py = 0; py < size; py++) {
    // CanvasTexture uses flipY = true, so py = size - 1 corresponds to v = 0 (rear tire)
    const v = 1 - py / (size - 1);
    const gap = Math.max(0.05, v * DRAFT_CONE_VIS_LEN_M);
    const longWake = Math.min(1, evalSingleRiderWake3D(gap, 0, 0) / REALISTIC_3D_WAKE_PEAK);
    const tailFade = Math.max(0, 1 - v);
    const leadIn = Math.min(1, v / 0.04);

    for (let px = 0; px < size; px++) {
      const u = px / (size - 1);
      const latFrac = Math.abs(u - 0.5) * 2;
      const latSigma = latFrac * DRAFT_CONE_VIS_SIGMA;
      const gauss = Math.exp(-0.5 * latSigma * latSigma);
      const edgeFade = Math.max(0, Math.min(1, (1 - latFrac) / 0.25));
      const intensity = Math.max(
        0,
        Math.min(1, gauss * edgeFade * longWake * (0.35 + 0.65 * tailFade) * leadIn)
      );

      const idx = (py * size + px) * 4;
      data[idx] = 86;
      data[idx + 1] = 224;
      data[idx + 2] = 255;
      data[idx + 3] = Math.round(intensity * 255);
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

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
 * Imperative Three.js 3D renderer with High/Medium/Low graphics presets,
 * broadcast chase camera damping, articulated low-poly 3D peloton cyclists,
 * three-tier real-world / synthetic DEM 3D vistas with stylized satellite overlay,
 * live daytime sky/cloud/weather atmosphere, and projected 2D HUD rider tags.
 */
export class ThreeSceneRenderer {
  private canvas: HTMLCanvasElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;

  private hemiLight: THREE.HemisphereLight;
  private sunLight: THREE.DirectionalLight;
  private fillLight: THREE.DirectionalLight;
  private fog: THREE.FogExp2;
  private activeFogFarM = 21500;
  private activeFog92M = 21267;
  private activeFog95M = 5160;
  private activeFogCullCapM = 5200;
  private roadCullFrameCounter = 0;
  private lastRoadCullCamX = Number.NaN;
  private lastRoadCullCamY = Number.NaN;
  private lastRoadCullCamZ = Number.NaN;
  private lastRoadCullDistM = Number.NaN;
  private lastRoadCullPropDistM = -1;
  private lastRoadCullFinalLap = false;
  private readonly backgroundColor = new THREE.Color('#d9e7f0');
  private readonly hazeUniforms: AtmosphericHazeUniforms3D = createAtmosphericHazeUniforms();
  private valleyBaseY = -45;
  private hasInitValleyBaseY = false;
  private contextLostHandler: ((event: Event) => void) | null = null;
  private contextRestoredHandler: (() => void) | null = null;

  private skySystem: SkySystem3D;
  private overlayHud: OverlayHud3D;
  private showOverlayTags = true;
  private hudVisible = true;
  private lastSelectedRiderId: string | null | undefined = null;
  private lastPlayerState: RiderState | null = null;
  private readonly overlayOpts: OverlayHud3DOptions = {
    enabled: true,
    selectedRiderId: null,
    cameraMode: 'chase',
  };

  private weatherMode: WeatherMode3D = 'live';
  private liveWeather: DaytimeWeatherState = { ...DEFAULT_DAYTIME_WEATHER };
  private weatherFetchController: AbortController | null = null;
  private weatherFetchToken = 0;
  private activeCrosswindSkew = 0;
  private isSoftwareGl = false;
  private lastSoftwareWebglMs = 0;

  private pelotonRenderer: PelotonRenderer3D;
  private paceCarRenderer: PaceCarRenderer3D;
  private dustPlumeSystem: DustPlumeSystem3D;
  private terrain: Terrain3D | null = null;
  private terrainReady = false;
  private terrainBuildToken = 0;

  private scenery: SceneryInstancer3D | null = null;
  private roadsideClutter: RoadsideClutter3D | null = null;
  private sceneryBuildToken = 0;
  private raceClockSec = 0;

  // Unified zero-GC sub-tick simulation clock sync across riders, pace car, and camera
  private readonly riderSyncMap = new Map<string, { lastSimDist: number; lastSimSpeed: number }>();
  private readonly syncedRiderDists = new Float64Array(MAX_PELOTON_INSTANCES);
  private lastSimPaceCarDist = 0;
  private lastSimPaceCarSpeed = 0;
  private hasPaceCarSync = false;
  private lastSimElapsedSec = Number.NaN;
  private timeSinceSimUpdateSec = 0;

  private courseSpline: CourseSpline3D | null = null;
  private courseMeshes: BuiltCourseMeshes | null = null;
  private activeCourse: CourseRoute | null = null;
  private readonly bannerDistsM: number[] = [];
  private activeCourseId: string | null = null;
  private activeThemeKey: string | null = null;

  private graphicsPreset: GraphicsPresetTier = loadGraphicsPresetPreference();
  private worldEngineV2 = loadWorldEngineV2Preference();
  private worldEngineV2Client: TerrainWorkerClient | null = null;
  private lastV2SmokeCourseId: string | null = null;
  private v2Atmosphere: AtmosphereSystem | null = null;
  private v2ChunkManager: TerrainChunkManager | null = null;
  private v2FarHorizon: FarHorizonLayer | null = null;
  private v2Foliage: FoliageScatter | null = null;
  private v2GrassRing: RoadsideGrassRing | null = null;
  private v2Furniture: RoadsideFurnitureV2 | null = null;
  private v2Palette: BiomePalette | null = null;
  private v2UrbanSkirtRebuildTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly tmpV2ShadowFocus = new THREE.Vector3();
  private terrainColorMode: TerrainColorMode3D = 'satellite';
  private satelliteOverlayEnabled = true;
  private cssWidth = 960;
  private cssHeight = 540;
  private disposed = false;

  // Tight peloton-tracking directional shadow state (zero per-frame allocations)
  private readonly sunDirScratch = new THREE.Vector3(0.54, 0.56, 0.57).normalize();
  private lastShadowMapSize = -1;
  private lastShadowHalfExtent = -1;
  private lastShadowsEnabled = false;

  // 5-angle TV broadcast camera rig (zero per-frame heap allocations)
  private readonly cameraRig = new CameraRig3D();
  private lastRenderTimeMs = 0;
  private lastFrameState: Render3DFrameState | null = null;
  private readonly tmpFrameA: RoadFrame3D = createRoadFrame3D();
  private readonly tmpInitCamPos = new THREE.Vector3();
  private readonly cameraRigParams: CameraRig3DUpdateParams = {
    spline: null as unknown as CourseSpline3D,
    terrain: null,
    terrainReady: false,
    targetDistM: 0,
    riderLaneM: 0,
    riderEyeHeightM: 1.38,
    riderLeanRad: 0,
    speedKmh: 0,
    zoom: 1.0,
    dt: 1 / 60,
    roadSurfaceElevM: ROAD_SURFACE_ELEV_M,
  };

  // Optional ground-projected 3D aerodynamic wake cone visualizer (default OFF, hotkey 'V')
  private draftVisualizerEnabled = false;
  // Optional toggleable still-air paceline debug overlay (default OFF, hotkey 'D' or HUD button)
  private pacelineDebugEnabled = false;
  private lastGroups: PelotonGroup[] = [];
  private readonly draftConeGeometry: THREE.BufferGeometry;
  private readonly draftConeMaterial: THREE.MeshBasicMaterial;
  private readonly draftConeTexture: THREE.CanvasTexture | null;
  private readonly draftConeMesh: THREE.InstancedMesh;
  private readonly tmpDraftLeft = new THREE.Vector3();
  private readonly tmpDraftUp = new THREE.Vector3();
  private readonly tmpDraftFwd = new THREE.Vector3();
  private readonly tmpDraftPos = new THREE.Vector3();
  private readonly tmpDraftScale = new THREE.Vector3(1, 1, 1);
  private readonly tmpDraftQuat = new THREE.Quaternion();
  private readonly tmpDraftBasis = new THREE.Matrix4();
  private readonly tmpDraftMat = new THREE.Matrix4();

  // Zero-GC camera forward + frustum scratch + LOD culling struct + optional Shift+F performance profiler
  private readonly tmpCamFwd = new THREE.Vector3(0, 0, -1);
  private readonly tmpProjScreenMatrix = new THREE.Matrix4();
  private readonly tmpFrustum = new THREE.Frustum();
  private readonly pelotonCamInfo: PelotonCameraCullingInfo3D = {
    posX: 0,
    posY: 0,
    posZ: 0,
    fwdX: 0,
    fwdY: 0,
    fwdZ: -1,
    mode: 'chase',
    active: false,
    frustum: null,
    frustumValid: false,
    camSpeedPadM: 0,
  };
  private pelotonFrustumInitialized = false;
  private lastPelotonCamMode: CameraMode3D | null = null;
  private readonly pelotonTimings: PelotonUpdateTimings3D = { packMs: 0, pelotonMs: 0 };
  private profilerEnabled = false;
  private readonly profFrameRing = new Float32Array(60);
  private readonly profFrameSortBuf = new Float32Array(60);
  private profRingIdx = 0;
  private profRingCount = 0;
  private profLastFrameTimestampMs = 0;
  private profPackMs = 0;
  private profPelotonMs = 0;
  private profClutterMs = 0;
  private profTerrainMs = 0;
  private profWebglMs = 0;
  private profHud2dMs = 0;
  private profCalls = 0;
  private profTriangles = 0;
  private profGeometries = 0;
  private profTextures = 0;
  private profPass3Overlaps = 0;
  private profPass4bCorrections = 0;
  private profPass4bCapHits = 0;
  private profMaxLatJumpM = 0;
  private profMaxLongJumpM = 0;

  constructor() {
    installAtmosphericBeerLambertFogChunk();
    this.scene = new THREE.Scene();
    this.scene.background = this.backgroundColor;

    this.fog = new THREE.FogExp2(this.backgroundColor.getHex(), 0.000120);
    this.scene.fog = this.fog;

    // Expansive 220 km frustum to match doubled view distance & 195 km sky dome while near=0.9 preserves depth precision
    this.camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.9, 220000);

    // Bright outdoor lighting driven by SkySystem3D
    this.hemiLight = new THREE.HemisphereLight('#8ac4f0', '#8ea882', 1.66);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#fff5db', 2.34);
    this.sunLight.position.set(1800, 1850, 1900);
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.025;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 260;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Opposite-azimuth soft sky-scatter fill light prevents backlit riders/trees from crushing to black
    this.fillLight = new THREE.DirectionalLight('#c7dff4', 0.58);
    this.fillLight.position.set(-1800, 2100, -1900);
    this.scene.add(this.fillLight);

    // Procedural sky dome, drifting low-poly clouds, and weather precipitation volume
    this.skySystem = new SkySystem3D();
    this.skySystem.attach(this.scene);
    this.skySystem.setCloudQuality(
      getGraphicsPresetConfig(this.graphicsPreset).cloudQuality
    );
    this.applyResolvedAtmosphere();

    // Projected 2D Canvas HUD overlay for rider name tags & status badges
    this.overlayHud = new OverlayHud3D();

    // Step 2: Articulated low-poly InstancedMesh 3D cyclists (aligned flush with +0.12m road ribbon)
    this.pelotonRenderer = new PelotonRenderer3D();
    this.pelotonRenderer.setGraphicsPreset(this.graphicsPreset);
    this.pelotonRenderer.root.position.y = ROAD_SURFACE_ELEV_M;
    this.scene.add(this.pelotonRenderer.root);

    // Official Commissaire Pace Car aligned cleanly to +0.12m road surface
    this.paceCarRenderer = new PaceCarRenderer3D();
    this.paceCarRenderer.root.position.y = ROAD_SURFACE_ELEV_M;
    this.scene.add(this.paceCarRenderer.root);

    // Pooled instanced peloton dust clouds for dirt/gravel sectors
    this.dustPlumeSystem = new DustPlumeSystem3D();
    this.scene.add(this.dustPlumeSystem.root);

    this.draftConeTexture = createDraftConeTexture();
    this.draftConeGeometry = createDraftConeGeometry();
    this.draftConeMaterial = new THREE.MeshBasicMaterial({
      map: this.draftConeTexture,
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      fog: true,
    });
    this.draftConeMesh = new THREE.InstancedMesh(
      this.draftConeGeometry,
      this.draftConeMaterial,
      MAX_PELOTON_INSTANCES
    );
    this.draftConeMesh.name = 'draft-cone-visualizer';
    this.draftConeMesh.frustumCulled = false;
    this.draftConeMesh.renderOrder = 1;
    this.draftConeMesh.count = 0;
    this.draftConeMesh.visible = false;
    this.scene.add(this.draftConeMesh);

    if (this.worldEngineV2) {
      this.enableWorldEngineV2Subsystems();
    }
  }

  public mount(
    canvas: HTMLCanvasElement,
    initialPreset?: GraphicsPresetTier
  ): void {
    if (this.disposed) return;
    if (initialPreset) {
      this.graphicsPreset = normalizeGraphicsPresetTier(initialPreset);
      this.pelotonRenderer.setGraphicsPreset(this.graphicsPreset);
      this.skySystem.setCloudQuality(
        getGraphicsPresetConfig(this.graphicsPreset).cloudQuality
      );
    }
    if (this.canvas === canvas && this.renderer) return;

    this.detachContextListeners();
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }

    this.canvas = canvas;
    const presetCfg = getGraphicsPresetConfig(this.graphicsPreset);
    const wantAntialias = presetCfg.antialias;
    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: wantAntialias,
        powerPreference: 'high-performance',
        alpha: false,
        logarithmicDepthBuffer: true,
      });
    } catch {
      this.renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: false,
        powerPreference: 'default',
        failIfMajorPerformanceCaveat: false,
        alpha: false,
        logarithmicDepthBuffer: true,
      });
    }
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.10;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.lastShadowsEnabled = !presetCfg.shadowsEnabled; // force initial shadow sync
    this.applyShadowQualitySettings();

    // Detect CPU software WebGL (SwiftShader / llvmpipe) to keep rendering responsive without starving the browser compositor
    this.isSoftwareGl = false;
    try {
      const gl = this.renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const rendererStr = dbg
        ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '')
        : String(gl.getParameter(gl.RENDERER) || '');
      if (/swiftshader|llvmpipe|softpipe|software/i.test(rendererStr)) {
        this.isSoftwareGl = true;
      }
    } catch {
      this.isSoftwareGl = false;
    }

    this.contextLostHandler = (event: Event) => {
      event.preventDefault();
    };
    this.contextRestoredHandler = () => {
      if (!this.disposed) {
        this.applyPresetSettings();
        this.refreshCameraPreviewIfPaused();
      }
    };
    canvas.addEventListener('webglcontextlost', this.contextLostHandler, false);
    canvas.addEventListener('webglcontextrestored', this.contextRestoredHandler, false);

    const w = canvas.clientWidth || canvas.parentElement?.clientWidth || this.cssWidth;
    const h = canvas.clientHeight || canvas.parentElement?.clientHeight || this.cssHeight;
    this.cssWidth = Math.max(1, w);
    this.cssHeight = Math.max(1, h);

    this.applyPresetSettings();
    if (this.isSoftwareGl && this.v2ChunkManager) {
      this.v2ChunkManager.setMaxWorkers(1);
    }
    if (this.worldEngineV2 && this.v2Atmosphere) {
      this.v2Atmosphere.bindRenderer(this.renderer);
      this.syncV2AtmosphereAndUniforms();
    }
  }

  public mountOverlay(canvas: HTMLCanvasElement | null): void {
    if (this.disposed) return;
    this.overlayHud.mount(canvas);
    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 1.25) : 1;
    this.overlayHud.resize(this.cssWidth, this.cssHeight, dpr);
  }

  public getHudVisible(): boolean {
    return this.hudVisible;
  }

  public setHudVisible(visible: boolean): void {
    const next = Boolean(visible);
    if (this.hudVisible === next) return;
    this.hudVisible = next;
    if (!next) {
      this.overlayHud.clear();
      this.draftConeMesh.visible = false;
    } else {
      this.draftConeMesh.visible = this.draftVisualizerEnabled && this.draftConeMesh.count > 0;
    }
    if (this.cameraRig.isInitialized() && !this.disposed) {
      this.refreshCameraPreviewIfPaused();
      if (this.hudVisible && this.showOverlayTags) {
        this.renderOverlayHud();
      }
    }
  }

  public getOverlayTagsVisible(): boolean {
    return this.showOverlayTags;
  }

  public setOverlayTagsVisible(visible: boolean): void {
    this.showOverlayTags = visible;
    if (!visible || !this.hudVisible) {
      this.overlayHud.clear();
    } else if (this.cameraRig.isInitialized() && !this.disposed) {
      this.renderOverlayHud();
    }
  }

  public getCameraMode(): CameraMode3D {
    return this.cameraRig.getMode();
  }

  public isLookBackActive(): boolean {
    return this.cameraRig.isLookBackActive();
  }

  public setLookBack(active: boolean): void {
    const prev = this.cameraRig.isLookBackActive();
    this.cameraRig.setLookBack(active);
    if (this.cameraRig.isLookBackActive() !== prev) {
      this.applyResolvedAtmosphere();
      this.refreshCameraPreviewIfPaused();
    }
  }

  public getDraftVisualizerEnabled(): boolean {
    return this.draftVisualizerEnabled;
  }

  public setDraftVisualizerEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.draftVisualizerEnabled === next) return;
    this.draftVisualizerEnabled = next;
    this.draftConeMesh.visible = this.hudVisible && next && this.draftConeMesh.count > 0;
    this.refreshCameraPreviewIfPaused();
  }

  public isPacelineDebugEnabled(): boolean {
    return this.pacelineDebugEnabled;
  }

  public setPacelineDebugEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.pacelineDebugEnabled === next) return;
    this.pacelineDebugEnabled = next;
    if (this.cameraRig.isInitialized() && !this.disposed) {
      this.renderOverlayHud();
    }
    this.refreshCameraPreviewIfPaused();
  }

  public isProfilerEnabled(): boolean {
    return this.profilerEnabled;
  }

  public setProfilerEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.profilerEnabled === next) return;
    this.profilerEnabled = next;
    this.profRingIdx = 0;
    this.profRingCount = 0;
    this.profLastFrameTimestampMs = 0;
    this.profPackMs = 0;
    this.profPelotonMs = 0;
    this.profClutterMs = 0;
    this.profTerrainMs = 0;
    this.profWebglMs = 0;
    this.profHud2dMs = 0;
    this.profCalls = 0;
    this.profTriangles = 0;
    this.profGeometries = 0;
    this.profTextures = 0;
    this.profPass3Overlaps = 0;
    this.profPass4bCorrections = 0;
    this.profPass4bCapHits = 0;
    this.profMaxLatJumpM = 0;
    this.profMaxLongJumpM = 0;
  }

  public getProfilerSnapshot(): Scene3DProfilerSnapshot | null {
    if (!this.profilerEnabled) return null;

    const n = this.profRingCount;
    let avgFrameMs = 0;
    let p95FrameMs = 0;
    if (n > 0) {
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const v = this.profFrameRing[i];
        sum += v;
        this.profFrameSortBuf[i] = v;
      }
      avgFrameMs = sum / n;
      // Insertion sort on tiny <=60 element scratch Float32Array (zero heap allocations)
      for (let i = 1; i < n; i++) {
        const key = this.profFrameSortBuf[i];
        let j = i - 1;
        while (j >= 0 && this.profFrameSortBuf[j] > key) {
          this.profFrameSortBuf[j + 1] = this.profFrameSortBuf[j];
          j--;
        }
        this.profFrameSortBuf[j + 1] = key;
      }
      const p95Idx = Math.min(n - 1, Math.floor((n - 1) * 0.95));
      p95FrameMs = this.profFrameSortBuf[p95Idx];
    }

    const fps = avgFrameMs > 0.01 ? 1000 / avgFrameMs : 0;
    const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const pixelRatio = this.renderer
      ? this.renderer.getPixelRatio()
      : this.worldEngineV2
        ? computeV2PresetPixelRatio(this.graphicsPreset, rawDpr)
        : computePresetPixelRatio(this.graphicsPreset, rawDpr);
    const v2Chunks = this.worldEngineV2 ? this.v2ChunkManager?.getStats() ?? null : null;
    const v2Foliage = this.worldEngineV2 ? this.v2Foliage?.getStats() ?? null : null;
    const v2Grass = this.worldEngineV2 ? this.v2GrassRing?.getStats() ?? null : null;
    const v2Diag = this.getV2ElevationDiagnostics();
    return {
      fps,
      avgFrameMs,
      p95FrameMs,
      drawCalls: this.profCalls,
      triangles: this.profTriangles,
      geometries: this.profGeometries,
      textures: this.profTextures,
      packMs: this.profPackMs,
      pelotonMs: this.profPelotonMs,
      clutterMs: this.profClutterMs,
      terrainMs: this.profTerrainMs,
      webglRenderMs: this.profWebglMs,
      hud2dMs: this.profHud2dMs,
      cameraMode: this.cameraRig.getEffectiveMode(),
      graphicsPreset: this.graphicsPreset,
      pixelRatio,
      pass3Overlaps: this.profPass3Overlaps,
      pass4bCorrections: this.profPass4bCorrections,
      pass4bCapHits: this.profPass4bCapHits,
      maxLatJumpM: this.profMaxLatJumpM,
      maxLongJumpM: this.profMaxLongJumpM,
      worldEngineV2: this.worldEngineV2,
      v2Lod0Chunks: v2Chunks?.lod0Count ?? 0,
      v2Lod1Chunks: v2Chunks?.lod1Count ?? 0,
      v2Lod2Chunks: v2Chunks?.lod2Count ?? 0,
      v2QueuedChunks: v2Chunks?.queuedCount ?? 0,
      v2InFlightChunks: v2Chunks?.inFlightCount ?? 0,
      v2TotalBuilt: v2Chunks?.totalBuilt ?? 0,
      v2TotalEvicted: v2Chunks?.totalEvicted ?? 0,
      v2TownChunks: v2Chunks?.townChunks ?? 0,
      v2BuildingCount: v2Chunks?.buildingCount ?? 0,
      v2FoliageDrawCalls: v2Foliage?.drawCalls ?? 0,
      v2FoliageInstances: v2Foliage?.totalInstances ?? 0,
      v2GrassDrawCalls: v2Grass?.drawCalls ?? 0,
      v2GrassTufts: v2Grass?.tuftCount ?? 0,
      v2DemY: v2Diag?.demY ?? null,
      v2RoadY: v2Diag?.roadY ?? null,
      v2DemOffsetM: v2Diag?.offsetM ?? 0,
      v2DemCalibrated: v2Diag?.calibrated ?? false,
      v2ClimateText: this.worldEngineV2
        ? formatClimateTelemetry(this.v2ChunkManager?.getClimateSummary())
        : '--',
    };
  }

  private getV2ElevationDiagnostics(): {
    demY: number | null;
    roadY: number;
    offsetM: number;
    calibrated: boolean;
  } | null {
    if (!this.worldEngineV2 || !this.v2ChunkManager || !this.courseSpline) {
      return null;
    }
    const distM = this.lastPlayerState?.distance ?? this.lastFrameState?.cameraDistanceMeters ?? 0;
    this.courseSpline.sampleRoadFrame(distM, 0, this.tmpFrameA);
    return this.v2ChunkManager.getElevationDiagnostics(
      this.tmpFrameA.position.x,
      this.tmpFrameA.position.z,
      this.tmpFrameA.position.y
    );
  }

  public setCameraMode(mode: CameraMode3D): CameraCycleResult3D {
    this.cameraRig.setMode(mode);
    this.applyResolvedAtmosphere();
    this.refreshCameraPreviewIfPaused();
    const label = this.cameraRig.getModeLabel();
    return {
      mode,
      label,
      toastLabel: `Cam: ${label}`,
    };
  }

  public cycleCameraMode(dir: 1 | -1 = 1): CameraCycleResult3D {
    const mode = this.cameraRig.cycleMode(dir);
    this.applyResolvedAtmosphere();
    this.refreshCameraPreviewIfPaused();
    const label = this.cameraRig.getModeLabel();
    return {
      mode,
      label,
      toastLabel: `Cam: ${label}`,
    };
  }

  public resize(width: number, height: number): void {
    const safeW = Math.max(1, Math.round(width));
    const safeH = Math.max(1, Math.round(height));
    this.cssWidth = safeW;
    this.cssHeight = safeH;
    this.applyResolution();
  }

  public getTerrainColorMode(): TerrainColorMode3D {
    return this.terrainColorMode;
  }

  public setTerrainColorMode(mode: TerrainColorMode3D): TerrainColorCycleResult3D {
    this.terrainColorMode = mode;
    this.satelliteOverlayEnabled = mode !== 'vertex';
    if (this.terrain) {
      this.terrain.setTerrainColorMode(mode);
    }
    this.courseMeshes?.setVergeSatelliteBlendEnabled(mode !== 'vertex');
    if (this.cameraRig.isInitialized() && this.renderer && !this.disposed) {
      this.renderer.render(this.scene, this.camera);
    }
    const toastLabel =
      mode === 'blended'
        ? 'Terrain: Blended (500m–1km)'
        : mode === 'satellite'
          ? 'Terrain: Full Satellite'
          : 'Terrain: Vertex Colors';
    return { mode, toastLabel };
  }

  public cycleTerrainColorMode(): TerrainColorCycleResult3D {
    const next: TerrainColorMode3D =
      this.terrainColorMode === 'satellite'
        ? 'blended'
        : this.terrainColorMode === 'blended'
          ? 'vertex'
          : 'satellite';
    return this.setTerrainColorMode(next);
  }

  public getSatelliteOverlayEnabled(): boolean {
    return this.satelliteOverlayEnabled;
  }

  public setSatelliteOverlayEnabled(enabled: boolean): void {
    this.setTerrainColorMode(enabled ? 'satellite' : 'vertex');
  }

  public getWeatherMode(): WeatherMode3D {
    return this.weatherMode;
  }

  public getCourseSpline(): CourseSpline3D | null {
    return this.courseSpline;
  }

  public isRoadWet(): boolean {
    return this.getActiveWeatherState().preset === 'rain';
  }

  public getActiveCrosswindSkew(): number {
    return this.activeCrosswindSkew;
  }

  public setWeatherMode(mode: WeatherMode3D): WeatherCycleResult3D {
    this.weatherMode = mode;
    const activeWeather = this.getActiveWeatherState();
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const isPaused = !this.cameraRig.isInitialized() || nowMs - this.lastRenderTimeMs > 60;

    this.skySystem.setWeather(activeWeather, isPaused);
    if (this.worldEngineV2 && this.v2Atmosphere) {
      this.syncV2AtmosphereAndUniforms();
    }
    if (isPaused) {
      this.skySystem.update(this.camera.position, 1 / 60);
      this.applyResolvedAtmosphere();
      this.updateRoadChunkVisibility(true);
      if (this.cameraRig.isInitialized() && this.renderer && !this.disposed) {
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

  public sampleVisualGroundHeight(x: number, z: number): number {
    return this.terrain ? this.terrain.sampleVisualGroundHeight(x, z) : 0;
  }

  public sampleTerrainCover(x: number, z: number): TerrainCoverKind {
    return this.terrain ? this.terrain.sampleTerrainCover(x, z) : 'meadow';
  }

  public setGraphicsPreset(presetTier: GraphicsPresetTier): void {
    const presetCfg = getGraphicsPresetConfig(presetTier);
    const tier = presetCfg.tier;
    this.graphicsPreset = tier;
    this.pelotonRenderer.setGraphicsPreset(tier);
    this.skySystem.setCloudQuality(presetCfg.cloudQuality);
    this.scenery?.setGraphicsPreset(tier);
    this.roadsideClutter?.setGraphicsPreset(tier);
    this.terrain?.setGraphicsPreset(tier);
    if (this.courseMeshes) {
      this.courseMeshes.setGraphicsPreset(tier);
    }
    if (this.worldEngineV2 && this.v2ChunkManager) {
      this.v2GrassRing?.clearChunkBindings();
      this.v2Foliage?.setGraphicsPreset(tier);
      this.v2GrassRing?.setGraphicsPreset(tier);
      this.v2ChunkManager.setGraphicsPreset(tier);
      this.v2FarHorizon?.setGraphicsPreset(tier, this.v2ChunkManager.getActiveRing2RadiusM());
      if (this.v2Furniture) {
        this.v2Furniture.setGraphicsPreset(tier);
        if (this.courseSpline && this.activeCourse) {
          this.v2Furniture.buildForCourse(
            this.courseSpline,
            this.activeCourse,
            this.v2ChunkManager.isDemDatumCalibrated()
              ? (x, z) => this.v2ChunkManager?.sampleCalibratedDemHeight(x, z) ?? null
              : null
          );
        }
      }
    }
    this.applyShadowQualitySettings();
    this.applyResolvedAtmosphere();
    this.applyResolution();
    if (this.cameraRig.isInitialized()) {
      this.camera.getWorldDirection(this.tmpCamFwd);
      this.updateRoadChunkVisibility(true);
      if (!this.worldEngineV2 && this.terrain && this.terrainReady) {
        this.terrain.updateVisibility(
          this.camera.position,
          this.tmpCamFwd.x,
          this.tmpCamFwd.z,
          this.activeFogFarM
        );
      }
      const isRearView = this.cameraRig.getEffectiveMode() === 'rear-view';
      if (!this.worldEngineV2 && this.scenery) {
        const distM = this.cameraRig.getSmoothedDistM();
        this.scenery.update(
          this.camera.position,
          this.raceClockSec,
          0,
          distM,
          this.activeFogCullCapM,
          distM,
          this.tmpCamFwd.x,
          this.tmpCamFwd.z,
          presetCfg.sceneryDrawDistanceM,
          this.tmpFrustum,
          isRearView
        );
      }
      if (!this.worldEngineV2 && this.roadsideClutter) {
        this.roadsideClutter.update(
          this.cameraRig.getSmoothedDistM(),
          this.raceClockSec,
          presetCfg.sceneryDrawDistanceM,
          this.camera.position,
          this.tmpFrustum,
          isRearView
        );
      }
      if (this.hudVisible && this.showOverlayTags && !this.disposed) {
        this.renderOverlayHud();
      }
      this.refreshCameraPreviewIfPaused();
    }
  }

  public getGraphicsPreset(): GraphicsPresetTier {
    return this.graphicsPreset;
  }

  public setWorldEngineV2(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.worldEngineV2 === next) return;
    this.worldEngineV2 = next;
    if (!next) {
      this.disableWorldEngineV2Subsystems();
      this.worldEngineV2Client?.dispose();
      this.worldEngineV2Client = null;
      this.lastV2SmokeCourseId = null;
      this.applyPresetSettings();
      if (!this.terrainReady && this.activeCourse) {
        const course = this.activeCourse;
        this.activeCourseId = '';
        this.setCourse(course, course.theme);
      } else {
        this.refreshCameraPreviewIfPaused();
      }
      return;
    }
    this.lastV2SmokeCourseId = null;
    if (this.courseMeshes) {
      this.courseMeshes.groundMesh.visible = false;
      this.scene.remove(this.courseMeshes.groundMesh);
    }
    this.enableWorldEngineV2Subsystems();
    this.applyPresetSettings();
    this.syncV2CourseIfReady();
    this.refreshCameraPreviewIfPaused();
  }

  public getWorldEngineV2(): boolean {
    return this.worldEngineV2;
  }

  public getV2TerrainChunkManager(): TerrainChunkManager | null {
    return this.v2ChunkManager;
  }

  private enableWorldEngineV2Subsystems(): void {
    if (this.disposed) return;
    const maxAniso = this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 4;
    this.cameraRig.setWorldEngineV2(true);
    this.camera.near = 0.45;
    this.camera.far = 125000;
    this.camera.updateProjectionMatrix();

    // Disable Three.js built-in fog so V2's custom aerial haze never double-fogs
    this.scene.fog = null;
    this.courseMeshes?.setV2AsphaltMode(true);

    // Hide V1 sky dome/clouds, terrain mesh, trees, and roadside clutter while V2 is active
    this.skySystem.root.visible = false;
    if (this.terrain) {
      this.terrain.root.visible = false;
    }
    if (this.scenery) {
      this.scenery.root.visible = false;
    }
    if (this.roadsideClutter) {
      this.roadsideClutter.root.visible = false;
    }

    const initPalette = this.v2Palette ?? BIOME_PALETTES.alps_alpine;

    if (!this.v2Atmosphere) {
      this.v2Atmosphere = new AtmosphereSystem(this.getActiveWeatherState(), this.v2Palette);
    }
    this.v2Atmosphere.attach(this.scene, this.renderer);

    if (!this.v2Foliage) {
      this.v2Foliage = new FoliageScatter(initPalette, this.graphicsPreset, maxAniso);
      this.scene.add(this.v2Foliage.root);
    }

    if (!this.v2GrassRing) {
      this.v2GrassRing = new RoadsideGrassRing(initPalette, this.graphicsPreset);
      this.scene.add(this.v2GrassRing.root);
    }

    if (!this.v2Furniture) {
      this.v2Furniture = new RoadsideFurnitureV2(this.graphicsPreset, maxAniso);
      this.scene.add(this.v2Furniture.root);
    }

    if (!this.v2ChunkManager) {
      this.v2ChunkManager = new TerrainChunkManager({
        presetTier: this.graphicsPreset,
        maxAnisotropy: maxAniso,
        workerCount: this.isSoftwareGl ? 1 : undefined,
        initialPalette: initPalette,
        onChunkMounted: (chunk) => {
          if (this.disposed || !this.worldEngineV2) return;
          this.v2Foliage?.setChunkFoliage(chunk.key, chunk.lod, chunk.foliage, chunk.mesh.visible, {
            minX: chunk.minX,
            minZ: chunk.minZ,
            sizeM: chunk.sizeM,
          });
          if (chunk.lod === 0 && this.v2GrassRing && this.v2ChunkManager) {
            const pos = this.cameraRig.isInitialized() ? this.camera.position : this.tmpInitCamPos;
            const wrap = this.v2GrassRing.getWrapCenterXZ(pos, this.tmpCamFwd.x, this.tmpCamFwd.z);
            this.v2GrassRing.update(
              pos,
              this.v2ChunkManager.getSurroundingLod0Chunks(wrap.x, wrap.z),
              0,
              this.tmpCamFwd.x,
              this.tmpCamFwd.z
            );
          }
          if (chunk.lod === 0 && chunk.hasUrban) {
            this.scheduleV2UrbanSkirtRebuild();
          }
          if (this.courseMeshes && this.courseMeshes.groundMesh.visible) {
            this.courseMeshes.groundMesh.visible = false;
          }
          if (this.lastFrameState?.isPaused) {
            this.refreshCameraPreviewIfPaused();
          }
        },
        onChunkEvicted: (chunkKey, lod) => {
          this.v2Foliage?.removeChunk(chunkKey);
          if (lod === 0 && this.v2GrassRing && this.v2ChunkManager) {
            const pos = this.cameraRig.isInitialized() ? this.camera.position : this.tmpInitCamPos;
            const wrap = this.v2GrassRing.getWrapCenterXZ(pos, this.tmpCamFwd.x, this.tmpCamFwd.z);
            this.v2GrassRing.update(
              pos,
              this.v2ChunkManager.getSurroundingLod0Chunks(wrap.x, wrap.z),
              0,
              this.tmpCamFwd.x,
              this.tmpCamFwd.z
            );
          }
        },
        onChunkVisibilityChanged: (chunkKey, lod, visible) => {
          this.v2Foliage?.setChunkVisibility(chunkKey, lod, visible);
        },
        onAllChunksCleared: () => {
          this.clearV2UrbanSkirtRebuildTimer();
          this.v2GrassRing?.clearChunkBindings();
          this.v2Foliage?.clearAll();
        },
        onDemDatumCalibrated: (offsetM) => {
          if (
            this.disposed ||
            !this.worldEngineV2 ||
            !this.v2ChunkManager ||
            !this.courseSpline
          ) {
            return;
          }
          this.courseMeshes?.rebuildV2EmbankmentSkirts(
            (x, z) => this.v2ChunkManager?.sampleCalibratedDemHeight(x, z) ?? null,
            undefined,
            (x, z) => this.v2ChunkManager?.sampleUrbanAtWorldXZ(x, z) ?? 0
          );
          if (this.v2Furniture && this.activeCourse) {
            this.v2Furniture.buildForCourse(
              this.courseSpline,
              this.activeCourse,
              (x, z) => this.v2ChunkManager?.sampleCalibratedDemHeight(x, z) ?? null
            );
          }
          if (!this.v2FarHorizon || !this.v2Palette) {
            return;
          }
          const ring2Radius = this.v2ChunkManager.getActiveRing2RadiusM();
          const startPos = this.cameraRig.isInitialized() ? this.camera.position : this.tmpInitCamPos;
          this.v2FarHorizon.updateStreamCenter(startPos.x, startPos.z);
          void this.v2FarHorizon.buildForCourse(
            this.courseSpline,
            this.v2Palette,
            ring2Radius,
            offsetM
          );
        },
        onClimateResolved: () => {
          if (this.disposed || !this.worldEngineV2) return;
          this.syncV2AtmosphereAndUniforms();
        },
      });
      this.scene.add(this.v2ChunkManager.root);
    }

    if (!this.v2FarHorizon) {
      this.v2FarHorizon = new FarHorizonLayer(this.graphicsPreset, maxAniso);
      this.v2FarHorizon.setGraphicsPreset(
        this.graphicsPreset,
        this.v2ChunkManager.getActiveRing2RadiusM()
      );
      this.scene.add(this.v2FarHorizon.root);
    }

    this.syncV2AtmosphereAndUniforms();
  }

  private clearV2UrbanSkirtRebuildTimer(): void {
    if (this.v2UrbanSkirtRebuildTimer !== null) {
      clearTimeout(this.v2UrbanSkirtRebuildTimer);
      this.v2UrbanSkirtRebuildTimer = null;
    }
  }

  private scheduleV2UrbanSkirtRebuild(): void {
    if (this.disposed || !this.worldEngineV2 || !this.courseMeshes || !this.v2ChunkManager) return;
    if (this.v2UrbanSkirtRebuildTimer !== null) return;
    this.v2UrbanSkirtRebuildTimer = setTimeout(() => {
      this.v2UrbanSkirtRebuildTimer = null;
      if (this.disposed || !this.worldEngineV2 || !this.courseMeshes || !this.v2ChunkManager) {
        return;
      }
      this.courseMeshes.rebuildV2EmbankmentSkirts(
        (x, z) => this.v2ChunkManager?.sampleCalibratedDemHeight(x, z) ?? null,
        undefined,
        (x, z) => this.v2ChunkManager?.sampleUrbanAtWorldXZ(x, z) ?? 0
      );
      if (this.lastFrameState?.isPaused) {
        this.refreshCameraPreviewIfPaused();
      }
    }, 240);
  }

  private disableWorldEngineV2Subsystems(): void {
    this.clearV2UrbanSkirtRebuildTimer();
    this.cameraRig.setWorldEngineV2(false);
    this.camera.near = 0.9;
    this.camera.far = 220000;
    this.camera.updateProjectionMatrix();

    if (this.v2GrassRing) {
      this.scene.remove(this.v2GrassRing.root);
      this.v2GrassRing.dispose();
      this.v2GrassRing = null;
    }
    if (this.v2Furniture) {
      this.scene.remove(this.v2Furniture.root);
      this.v2Furniture.dispose();
      this.v2Furniture = null;
    }
    if (this.v2Foliage) {
      this.scene.remove(this.v2Foliage.root);
      this.v2Foliage.dispose();
      this.v2Foliage = null;
    }
    if (this.v2ChunkManager) {
      this.scene.remove(this.v2ChunkManager.root);
      this.v2ChunkManager.dispose();
      this.v2ChunkManager = null;
    }
    if (this.v2FarHorizon) {
      this.scene.remove(this.v2FarHorizon.root);
      this.v2FarHorizon.dispose();
      this.v2FarHorizon = null;
    }
    if (this.v2Atmosphere) {
      this.v2Atmosphere.dispose();
      this.v2Atmosphere = null;
    }
    this.v2Palette = null;

    // Restore V1 fog, environment intensity, asphalt shader, sky, terrain, scenery, and roadside clutter
    this.scene.fog = this.fog;
    this.scene.environmentIntensity = 1.0;
    this.courseMeshes?.setV2AsphaltMode(false);
    this.skySystem.root.visible = true;
    if (this.terrain) {
      this.terrain.root.visible = true;
    }
    if (this.scenery) {
      this.scenery.root.visible = true;
    }
    if (this.roadsideClutter) {
      this.roadsideClutter.root.visible = true;
    }
  }

  private computeV2PaletteForActiveCourse(): BiomePalette {
    const spline = this.courseSpline;
    const course = this.activeCourse;
    const climate = course ? getImmediateRouteClimateProfile(course, course.theme) : null;
    const liveClimate = this.v2ChunkManager?.getClimateSummary() ?? null;
    return selectBiomePalette({
      latitudeDeg: spline ? spline.meanLat : 46,
      meanElevationM: spline ? spline.baseElevationM : 200,
      aridityIndex: climate ? climate.meanAridityIndex : null,
      climateAridity01: liveClimate ? liveClimate.aridity : null,
      meanTempC: liveClimate ? liveClimate.meanTempC : null,
      weatherPreset: this.getActiveWeatherState().preset,
      themeHint: course?.theme ?? course?.name ?? null,
    });
  }

  private syncV2AtmosphereAndUniforms(): void {
    if (!this.worldEngineV2 || !this.v2Atmosphere) return;
    if (this.activeCourse && this.courseSpline) {
      this.v2Palette = this.computeV2PaletteForActiveCourse();
    }
    const weather = this.getActiveWeatherState();
    this.v2Atmosphere.applyWeatherAndPalette(weather, this.v2Palette, {
      sunLight: this.sunLight,
      hemiLight: this.hemiLight,
      fillLight: this.fillLight,
      fog: this.fog,
      backgroundColor: this.backgroundColor,
    });

    const params = this.v2Atmosphere.getParams();
    const sunDir = this.v2Atmosphere.getSunDirection();
    const hazeColor = this.v2Atmosphere.getHazeColor();
    const sunColor = this.v2Atmosphere.getSunColor();
    const aridity = this.v2Palette ? this.v2Palette.aridity : 0.3;

    if (this.v2ChunkManager) {
      if (this.v2Palette) {
        this.v2ChunkManager.setPalette(this.v2Palette);
      }
      const tu = this.v2ChunkManager.terrainUniforms;
      tu.uHazeColor.value.copy(hazeColor);
      tu.uSunDir.value.copy(sunDir);
      tu.uSunColor.value.copy(sunColor);
      tu.uHazeAndBiome.value.set(params.hazeDensity, this.valleyBaseY, 260.0, aridity);
      tu.uAtmoStyle.value.set(params.mieStrength, 0.95, params.wetness01, 0.0);

      const wu = this.v2ChunkManager.waterUniforms;
      wu.uHazeColor.value.copy(hazeColor);
      wu.uSunDir.value.copy(sunDir);
      wu.uSunColor.value.copy(sunColor);
      wu.uHazeParams.value.set(params.hazeDensity, this.valleyBaseY, 260.0, 0.95);

      const townU = this.v2ChunkManager.townUniforms;
      townU.uHazeColor.value.copy(hazeColor);
      townU.uSunDir.value.copy(sunDir);
      townU.uSunColor.value.copy(sunColor);
      townU.uHazeAndBiome.value.set(params.hazeDensity, this.valleyBaseY, 260.0, aridity);
      townU.uAtmoStyle.value.set(params.mieStrength, 0.95, params.wetness01, 0.0);
    }

    if (this.v2Foliage) {
      if (this.v2Palette) {
        this.v2Foliage.setPalette(this.v2Palette);
      }
      const fu = this.v2Foliage.uniforms;
      fu.uHazeColor.value.copy(hazeColor);
      fu.uSunDir.value.copy(sunDir);
      fu.uSunColor.value.copy(sunColor);
      fu.uHazeAndBiome.value.set(params.hazeDensity, this.valleyBaseY, 260.0, aridity);
      fu.uAtmoStyle.value.set(params.mieStrength, 0.95, params.wetness01, 0.0);
    }

    if (this.v2GrassRing) {
      if (this.v2Palette) {
        this.v2GrassRing.setPalette(this.v2Palette);
      }
      const gu = this.v2GrassRing.uniforms;
      gu.uHazeColor.value.copy(hazeColor);
      gu.uSunDir.value.copy(sunDir);
      gu.uSunColor.value.copy(sunColor);
      gu.uHazeAndBiome.value.set(params.hazeDensity, this.valleyBaseY, 260.0, aridity);
      gu.uAtmoStyle.value.set(params.mieStrength, 0.95, params.wetness01, 0.0);
    }

    if (this.v2FarHorizon) {
      const fhu = this.v2FarHorizon.uniforms;
      fhu.uHazeColor.value.copy(hazeColor);
      fhu.uSunDir.value.copy(sunDir);
      fhu.uSunColor.value.copy(sunColor);
      fhu.uHazeParams.value.set(params.hazeDensity, this.valleyBaseY, 260.0, 0.96);
      fhu.uMieStrength.value = params.mieStrength;
    }
  }

  private syncV2CourseIfReady(): void {
    if (this.disposed || !this.worldEngineV2 || !this.courseSpline || !this.activeCourse) {
      return;
    }
    this.enableWorldEngineV2Subsystems();
    const spline = this.courseSpline;
    const course = this.activeCourse;
    this.v2Palette = this.computeV2PaletteForActiveCourse();
    if (this.v2Atmosphere) {
      // Compute dominant travel bearing from the route (falling back to first 35% for loops)
      const totalDist = Math.max(1, spline.totalDistanceM);
      const p0 = spline.getPointAtDistance(0);
      const pEnd = spline.getPointAtDistance(totalDist);
      let dx = pEnd.x - p0.x;
      let dz = pEnd.z - p0.z;
      if (Math.hypot(dx, dz) < totalDist * 0.12) {
        const pMid = spline.getPointAtDistance(Math.min(totalDist, totalDist * 0.35));
        dx = pMid.x - p0.x;
        dz = pMid.z - p0.z;
      }
      this.v2Atmosphere.setRouteTravelDirection(dx, dz, 65);
    }
    this.syncV2AtmosphereAndUniforms();

    if (this.v2ChunkManager) {
      this.v2ChunkManager.setCourse(spline, course);
      const startPos = this.cameraRig.isInitialized() ? this.camera.position : this.tmpInitCamPos;
      this.v2ChunkManager.update(startPos, this.tmpCamFwd.x, this.tmpCamFwd.z, 0);
    }

    if (this.v2Furniture) {
      this.v2Furniture.buildForCourse(
        spline,
        course,
        this.v2ChunkManager?.isDemDatumCalibrated()
          ? (x, z) => this.v2ChunkManager?.sampleCalibratedDemHeight(x, z) ?? null
          : null
      );
    }
  }

  private triggerWorldEngineV2SmokeTestIfEnabled(): void {
    if (this.disposed || !this.worldEngineV2 || !this.courseSpline || !this.activeCourse) {
      return;
    }
    if (this.lastV2SmokeCourseId === this.activeCourse.id) {
      return;
    }
    this.lastV2SmokeCourseId = this.activeCourse.id;
    if (!this.worldEngineV2Client) {
      this.worldEngineV2Client = new TerrainWorkerClient();
    }
    const spline = this.courseSpline;
    const course = this.activeCourse;
    void this.worldEngineV2Client.runStartChunkSmokeTest(spline, course).catch((err) => {
      console.warn('[WorldEngineV2] Smoke test chunk failed:', err);
    });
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
    this.courseMeshes = buildCourseRoadMeshes(spline, course, theme, undefined, undefined, {
      qualityTier: this.graphicsPreset,
    });
    this.courseMeshes.setV2AsphaltMode(this.worldEngineV2);
    this.bannerDistsM.length = 0;
    const markers = this.courseMeshes.archMarkers;
    for (let i = 0; i < markers.length; i++) {
      const m = markers[i];
      if ((m.kind === 'sprint' || m.kind === 'kom') && Number.isFinite(m.distM)) {
        this.bannerDistsM.push(m.distM);
      }
    }
    this.scene.add(this.courseMeshes.root);
    // Keep fallback biome ground plane visible ONLY during V1's brief initial async DEM build
    if (!this.worldEngineV2) {
      this.courseMeshes.groundMesh.visible = true;
      this.scene.add(this.courseMeshes.groundMesh);
    } else {
      this.courseMeshes.groundMesh.visible = false;
    }

    this.activeCourse = course;
    this.activeCourseId = course.id;
    this.activeThemeKey = themeKey;
    this.cameraRig.reset();
    this.lastFrameState = null;
    this.pelotonRenderer.resetState();
    this.pelotonFrustumInitialized = false;
    this.lastPelotonCamMode = null;
    this.dustPlumeSystem.reset();
    this.resetSimClockSync();

    // Immediately configure vibrant default daytime atmosphere for frame 1, then fetch live weather if real-geo
    this.liveWeather = { ...DEFAULT_DAYTIME_WEATHER };
    this.applyBiomeAtmosphere(course, theme);
    this.applyPresetSettings();
    this.launchLiveWeatherFetch(spline);

    spline.sampleRoadFrame(0, 0, this.tmpFrameA);
    this.tmpInitCamPos.set(
      this.tmpFrameA.position.x,
      this.tmpFrameA.position.y + 4.2,
      this.tmpFrameA.position.z
    );
    this.valleyBaseY = this.tmpFrameA.position.y - 45;
    this.hasInitValleyBaseY = false;
    this.applyResolvedAtmosphere();
    this.courseMeshes.updateVisibility(
      this.cameraRig.isInitialized() ? this.camera.position : this.tmpInitCamPos,
      this.computeRoadCullDistM(),
      undefined,
      undefined,
      undefined,
      getGraphicsPresetConfig(this.graphicsPreset).sceneryDrawDistanceM
    );
    this.roadCullFrameCounter = 0;
    this.lastRoadCullCamX = Number.NaN;
    this.lastRoadCullPropDistM = -1;

    if (this.worldEngineV2) {
      // Cancel any in-flight V1 terrain build and run exclusively on World Engine V2 workers
      ++this.terrainBuildToken;
      this.syncV2CourseIfReady();
      return;
    }

    // Launch race-guarded async two-tier Terrain3D build (sync-fast for cached or synthetic courses)
    const buildToken = ++this.terrainBuildToken;
    const nextTerrain = new Terrain3D();
    nextTerrain.setGraphicsPreset(this.graphicsPreset);
    const isCancelled = () => this.disposed || this.terrainBuildToken !== buildToken;
    const maxAniso = this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 1;

    const immediateClimate = getImmediateRouteClimateProfile(course, theme ?? course.theme);
    const vergeSatScratch = createSatelliteCoverSample();
    const sampleVergeSat = (
      x: number,
      z: number,
      out: { r: number; g: number; b: number }
    ): boolean => {
      if (!nextTerrain.sampleSatelliteGroundCover(x, z, vergeSatScratch)) return false;
      out.r = vergeSatScratch.r;
      out.g = vergeSatScratch.g;
      out.b = vergeSatScratch.b;
      return true;
    };
    let lastVergeSatUpdateMs = 0;
    const syncVergeSatelliteColors = (force = false) => {
      if (isCancelled() || this.worldEngineV2 || !this.courseMeshes) return;
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (!force && lastVergeSatUpdateMs > 0 && nowMs - lastVergeSatUpdateMs < 350) return;
      lastVergeSatUpdateMs = nowMs;
      this.courseMeshes.updateVergeSatelliteColors(sampleVergeSat);
      this.courseMeshes.setVergeSatelliteBlendEnabled(this.terrainColorMode !== 'vertex');
    };

    void nextTerrain
      .buildForCourse(spline, course, theme ?? course.theme, isCancelled, {
        satelliteOverlayEnabled: this.satelliteOverlayEnabled,
        terrainColorMode: this.terrainColorMode,
        maxAnisotropy: maxAniso,
        initialCameraPos: this.cameraRig.isInitialized() ? this.camera.position : this.tmpInitCamPos,
        getCameraPos: () => (this.cameraRig.isInitialized() ? this.camera.position : null),
        hazeUniforms: this.hazeUniforms,
        onOverviewPixelsReady: () => {
          if (isCancelled()) return;
          this.roadsideClutter?.notifySatelliteOverviewReady();
          syncVergeSatelliteColors(true);
        },
        onTextureUpdated: () => {
          if (isCancelled() || !this.cameraRig.isInitialized() || !this.renderer) return;
          const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
          const isPaused = Boolean(this.lastFrameState?.isPaused);
          syncVergeSatelliteColors(isPaused);
          // Trigger an immediate refresh ONLY when paused or idle (never synchronously
          // re-render inside an idle callback during active 3D racing frames).
          if (isPaused || (this.lastRenderTimeMs > 0 && nowMs - this.lastRenderTimeMs > 250)) {
            this.renderer.render(this.scene, this.camera);
            this.renderOverlayHud();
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
        this.terrain.setGraphicsPreset(this.graphicsPreset);
        this.terrain.setMaxAnisotropy(liveMaxAniso);
        this.terrain.setTerrainColorMode(this.terrainColorMode);
        this.terrain.root.visible = !this.worldEngineV2;
        this.scene.add(this.terrain.root);
        this.terrainReady = true;
        if (this.cameraRig.isInitialized()) {
          this.camera.getWorldDirection(this.tmpCamFwd);
          this.terrain.updateVisibility(
            this.camera.position,
            this.tmpCamFwd.x,
            this.tmpCamFwd.z,
            this.activeFogFarM
          );
        }

        const biomeId = resolveCourseSceneryConfig(course, theme ?? course.theme).preset.id;
        const sceneryToken = ++this.sceneryBuildToken;
        const isSceneryCancelled = () =>
          this.disposed ||
          this.terrainBuildToken !== buildToken ||
          this.sceneryBuildToken !== sceneryToken;

        const cachedOsm = loadCachedOsmSceneryDataset(course, spline, nextTerrain);
        const initialOsm = cachedOsm ?? createFallbackOsmSceneryDataset(spline, nextTerrain, course);
        nextTerrain.applyUrbanGroundCover(initialOsm);

        // Remove temporary flat fallback ground plane once 3D terrain is live & anchor retaining walls / sidewalks to DEM
        if (this.courseMeshes) {
          this.courseMeshes.groundMesh.visible = false;
          this.scene.remove(this.courseMeshes.groundMesh);
          this.courseMeshes.rebuildRetainingWalls(
            (x, z) => nextTerrain.sampleTerrainHeight(x, z),
            (x, z) => nextTerrain.sampleUncarvedTerrainHeight(x, z),
            (d) => initialOsm.sampleUrbanIntensityAtDistance(d),
            (d) => initialOsm.sampleMetroIntensityAtDistance(d),
            createBridgeSpanChecker(spline, initialOsm, nextTerrain, course)
          );
          syncVergeSatelliteColors(true);
        }

        const initialScenery = new SceneryInstancer3D();
        const initialStats = initialScenery.buildForCourse(
          spline,
          nextTerrain,
          initialOsm,
          course,
          biomeId,
          liveMaxAniso,
          immediateClimate
        );
        this.mountScenery(initialScenery, initialStats);

        if (this.roadsideClutter) {
          this.scene.remove(this.roadsideClutter.root);
          this.roadsideClutter.dispose();
          this.roadsideClutter = null;
        }
        const initialClutter = new RoadsideClutter3D();
        initialClutter.setGraphicsPreset(this.graphicsPreset);
        initialClutter.configureForCourse(
          spline,
          nextTerrain,
          initialOsm,
          course,
          biomeId,
          immediateClimate
        );
        this.roadsideClutter = initialClutter;
        initialClutter.root.visible = !this.worldEngineV2;
        this.scene.add(initialClutter.root);
        if (!this.worldEngineV2) {
          const initCamDistM = this.cameraRig.isInitialized()
            ? this.cameraRig.getSmoothedDistM()
            : 0;
          initialClutter.update(initCamDistM, this.raceClockSec);
        }

        // Kick off cached / Open-Meteo trailing-365-day aridity lookup in parallel without blocking launch
        void resolveRouteClimateProfile(course, {
          biomeOrTheme: theme ?? course.theme,
        })
          .then((resolvedClimate) => {
            if (isSceneryCancelled()) return;
            this.roadsideClutter?.setClimateProfile(resolvedClimate);
          })
          .catch(() => {
            // Immediate climate fallback remains active
          });

        if (!cachedOsm && spline.hasRealGeo) {
          void fetchOsmSceneryForCourse(spline, nextTerrain, course, isSceneryCancelled)
            .then((liveOsm) => {
              if (isSceneryCancelled() || liveOsm.source !== 'openfreemap') {
                return;
              }
              nextTerrain.applyUrbanGroundCover(liveOsm);
              if (this.courseMeshes) {
                this.courseMeshes.rebuildRetainingWalls(
                  (x, z) => nextTerrain.sampleTerrainHeight(x, z),
                  (x, z) => nextTerrain.sampleUncarvedTerrainHeight(x, z),
                  (d) => liveOsm.sampleUrbanIntensityAtDistance(d),
                  (d) => liveOsm.sampleMetroIntensityAtDistance(d),
                  createBridgeSpanChecker(spline, liveOsm, nextTerrain, course)
                );
              }
              const liveScenery = new SceneryInstancer3D();
              const aniso = this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 1;
              const liveClimate =
                this.roadsideClutter?.getClimateProfile() ?? immediateClimate;
              const liveStats = liveScenery.buildForCourse(
                spline,
                nextTerrain,
                liveOsm,
                course,
                biomeId,
                aniso,
                liveClimate
              );
              if (isSceneryCancelled()) {
                liveScenery.dispose();
                return;
              }
              this.mountScenery(liveScenery, liveStats);
              if (this.roadsideClutter) {
                this.roadsideClutter.setOsmData(liveOsm);
                const liveCamDistM = this.cameraRig.isInitialized()
                  ? this.cameraRig.getSmoothedDistM()
                  : 0;
                const livePresetDrawDistM = getGraphicsPresetConfig(
                  this.graphicsPreset
                ).sceneryDrawDistanceM;
                this.roadsideClutter.update(
                  liveCamDistM,
                  this.raceClockSec,
                  livePresetDrawDistM,
                  this.cameraRig.isInitialized() ? this.camera.position : undefined
                );
              }
              if (this.cameraRig.isInitialized() && this.renderer && !this.disposed) {
                const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
                if (nowMs - this.lastRenderTimeMs > 48) {
                  this.renderer.render(this.scene, this.camera);
                }
              }
            })
            .catch(() => {
              // Keep sync fallback scenery active when OpenFreeMap fetch fails
            });
        }

        if (this.cameraRig.isInitialized()) {
          this.camera.getWorldDirection(this.tmpCamFwd);
          this.terrain.updateVisibility(
            this.camera.position,
            this.tmpCamFwd.x,
            this.tmpCamFwd.z,
            this.activeFogFarM
          );
          this.updateRoadChunkVisibility(true);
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
    const hasExplicitDt =
      typeof frameState.dtSeconds === 'number' && Number.isFinite(frameState.dtSeconds);
    const rawDt = hasExplicitDt
      ? Math.max(0, Math.min(0.1, frameState.dtSeconds!))
      : this.lastRenderTimeMs > 0
      ? Math.max(0.001, Math.min(0.1, (nowMs - this.lastRenderTimeMs) / 1000))
      : 1 / 60;
    const isPaused = Boolean(frameState.isPaused) || (hasExplicitDt && rawDt <= 0);
    const visualDt = isPaused ? 0 : Math.max(0.001, rawDt);

    this.lastRenderTimeMs = nowMs;
    this.lastFrameState = frameState;

    this.renderFrameInternal(frameState, visualDt);
    const frameEndMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.terrain?.recordFrameDurationMs(frameEndMs - nowMs);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.terrainBuildToken++;
    this.sceneryBuildToken++;
    this.disableWorldEngineV2Subsystems();
    this.worldEngineV2Client?.dispose();
    this.worldEngineV2Client = null;
    this.lastV2SmokeCourseId = null;
    this.abortWeatherFetch();
    this.lastFrameState = null;
    this.resetSimClockSync();

    this.cameraRig.setLookBack(false);
    this.clearCourseMeshes();

    this.overlayHud.dispose();
    this.skySystem.dispose();

    this.scene.remove(this.draftConeMesh);
    this.draftConeMesh.dispose();
    this.draftConeGeometry.dispose();
    this.draftConeMaterial.dispose();
    this.draftConeTexture?.dispose();

    this.scene.remove(this.pelotonRenderer.root);
    this.pelotonRenderer.dispose();

    this.scene.remove(this.paceCarRenderer.root);
    this.paceCarRenderer.dispose();

    this.scene.remove(this.dustPlumeSystem.root);
    this.dustPlumeSystem.dispose();

    this.detachContextListeners();
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
    this.canvas = null;
  }

  private detachContextListeners(): void {
    if (this.canvas) {
      if (this.contextLostHandler) {
        this.canvas.removeEventListener('webglcontextlost', this.contextLostHandler, false);
      }
      if (this.contextRestoredHandler) {
        this.canvas.removeEventListener('webglcontextrestored', this.contextRestoredHandler, false);
      }
    }
    this.contextLostHandler = null;
    this.contextRestoredHandler = null;
  }

  private resetSimClockSync(): void {
    this.riderSyncMap.clear();
    this.lastSimPaceCarDist = 0;
    this.lastSimPaceCarSpeed = 0;
    this.hasPaceCarSync = false;
    this.lastSimElapsedSec = Number.NaN;
    this.timeSinceSimUpdateSec = 0;
  }

  private renderFrameInternal(frameState: Render3DFrameState, dt: number): void {
    if (!this.renderer || !this.courseSpline || !this.courseMeshes) return;

    const riders = frameState.riders;
    const selectedId = frameState.selectedRiderId;
    let activeRider: RiderState | null = null;
    let playerRider: RiderState | null = null;
    for (let i = 0; i < riders.length; i++) {
      const r = riders[i];
      if (r.isPlayer && !playerRider) playerRider = r;
      if (selectedId && r.id === selectedId) {
        activeRider = r;
        break;
      }
    }
    if (!activeRider) {
      activeRider = playerRider || (riders.length > 0 ? riders[0] : null);
    }

    const effectiveCamMode = this.cameraRig.getEffectiveMode();
    const hideRiderId =
      effectiveCamMode === 'first-person' && activeRider
        ? activeRider.id || activeRider.name
        : null;
    const isNeutralized = frameState.isNeutralized ?? Boolean(frameState.paceCar?.active);
    const isPaused = Boolean(frameState.isPaused) || dt <= 0;

    // Unified sub-tick simulation clock synchronization across riders, pace car, and camera
    const hasSimElapsed =
      typeof frameState.simElapsedSeconds === 'number' &&
      Number.isFinite(frameState.simElapsedSeconds);
    let simTicked = true;
    if (hasSimElapsed) {
      const simElapsed = frameState.simElapsedSeconds!;
      simTicked =
        !Number.isFinite(this.lastSimElapsedSec) ||
        Math.abs(simElapsed - this.lastSimElapsedSec) > 1e-7;
      if (simTicked) {
        this.lastSimElapsedSec = simElapsed;
        this.timeSinceSimUpdateSec = 0;
      } else if (!isPaused) {
        this.timeSinceSimUpdateSec = Math.min(0.08, this.timeSinceSimUpdateSec + dt);
      } else {
        this.timeSinceSimUpdateSec = 0;
      }
    } else {
      this.timeSinceSimUpdateSec = 0;
    }

    const simSpeedScale = Math.max(
      0.25,
      Math.min(
        8,
        typeof frameState.simSpeed === 'number' && Number.isFinite(frameState.simSpeed)
          ? frameState.simSpeed
          : 1
      )
    );
    const extraSimSec = isPaused ? 0 : this.timeSinceSimUpdateSec * simSpeedScale;
    const count = Math.min(riders.length, MAX_PELOTON_INSTANCES);

    for (let i = 0; i < count; i++) {
      const rider = riders[i];
      const riderKey = rider.id || rider.name || `r-${i}`;
      const rawDist = Number.isFinite(rider.distance) ? rider.distance : 0;
      const rawSpeed = Math.max(0, Number.isFinite(rider.speed) ? rider.speed : 0);
      let syncEntry = this.riderSyncMap.get(riderKey);
      if (!syncEntry) {
        syncEntry = { lastSimDist: rawDist, lastSimSpeed: rawSpeed };
        this.riderSyncMap.set(riderKey, syncEntry);
      } else if (simTicked || Math.abs(rawDist - syncEntry.lastSimDist) > 8.0) {
        syncEntry.lastSimDist = rawDist;
        syncEntry.lastSimSpeed = rawSpeed;
      }
      this.syncedRiderDists[i] = syncEntry.lastSimDist + syncEntry.lastSimSpeed * extraSimSec;
    }

    let syncedPaceCarDist: number | undefined;
    if (frameState.paceCar) {
      const rawPcDist = Number.isFinite(frameState.paceCar.distance)
        ? frameState.paceCar.distance
        : 0;
      const rawPcSpeed = Math.max(
        0,
        Number.isFinite(frameState.paceCar.speed) ? frameState.paceCar.speed : 0
      );
      if (!this.hasPaceCarSync || simTicked || Math.abs(rawPcDist - this.lastSimPaceCarDist) > 8.0) {
        this.lastSimPaceCarDist = rawPcDist;
        this.lastSimPaceCarSpeed = rawPcSpeed;
        this.hasPaceCarSync = true;
      }
      syncedPaceCarDist = this.lastSimPaceCarDist + this.lastSimPaceCarSpeed * extraSimSec;
    } else {
      this.hasPaceCarSync = false;
    }

    const simVisualDt = isPaused ? 0 : dt;
    if (simVisualDt > 0) {
      this.raceClockSec += simVisualDt;
    }

    const profOn = this.profilerEnabled;
    if (profOn) {
      const frameNowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (this.profLastFrameTimestampMs > 0) {
        const frameDeltaMs = frameNowMs - this.profLastFrameTimestampMs;
        if (frameDeltaMs > 0.25 && frameDeltaMs < 500) {
          this.profFrameRing[this.profRingIdx] = frameDeltaMs;
          this.profRingIdx = (this.profRingIdx + 1) % this.profFrameRing.length;
          if (this.profRingCount < this.profFrameRing.length) {
            this.profRingCount++;
          }
        }
      }
      this.profLastFrameTimestampMs = frameNowMs;
    }

    // Populate zero-GC camera culling info (including 6-plane frustum) for dense visible packing & LOD
    const camCull = this.pelotonCamInfo;
    if (this.cameraRig.isInitialized()) {
      this.camera.getWorldDirection(this.tmpCamFwd);
      camCull.posX = this.camera.position.x;
      camCull.posY = this.camera.position.y;
      camCull.posZ = this.camera.position.z;
      camCull.fwdX = this.tmpCamFwd.x;
      camCull.fwdY = this.tmpCamFwd.y;
      camCull.fwdZ = this.tmpCamFwd.z;
      camCull.mode = effectiveCamMode;
      const modeChanged = this.lastPelotonCamMode !== effectiveCamMode;
      this.lastPelotonCamMode = effectiveCamMode;
      camCull.frustum = this.tmpFrustum;
      camCull.frustumValid = this.pelotonFrustumInitialized && !modeChanged;
      const activeSpeedMps =
        activeRider && Number.isFinite(activeRider.speed) ? Math.max(0, activeRider.speed) : 0;
      camCull.camSpeedPadM = Math.min(4.5, activeSpeedMps * Math.max(simVisualDt, 1 / 60) * 1.5);
      camCull.active = true;
    } else {
      camCull.active = false;
      camCull.frustum = null;
      camCull.frustumValid = false;
      camCull.camSpeedPadM = 0;
      this.pelotonFrustumInitialized = false;
      this.lastPelotonCamMode = null;
    }

    // Still-air racing: no crosswind/echelon lateral offset
    this.activeCrosswindSkew = 0;
    this.lastGroups = frameState.groups ?? [];

    // Update rider visual kinematics first so cameras track synchronized positions & posture
    this.pelotonRenderer.update(
      riders,
      this.courseSpline,
      selectedId,
      simVisualDt,
      isNeutralized,
      hideRiderId,
      this.courseSpline.totalDistanceM,
      this.bannerDistsM,
      this.syncedRiderDists,
      this.activeCourse,
      camCull,
      profOn ? this.pelotonTimings : null,
      this.activeCrosswindSkew
    );
    this.paceCarRenderer.update(
      frameState.paceCar ?? null,
      this.courseSpline,
      simVisualDt,
      this.raceClockSec,
      syncedPaceCarDist
    );
    this.updateCamera(frameState, activeRider, simVisualDt);
    this.camera.getWorldDirection(this.tmpCamFwd);
    this.camera.updateMatrixWorld();
    this.tmpProjScreenMatrix.multiplyMatrices(
      this.camera.projectionMatrix,
      this.camera.matrixWorldInverse
    );
    this.tmpFrustum.setFromProjectionMatrix(this.tmpProjScreenMatrix);
    this.pelotonFrustumInitialized = true;
    this.updateSunShadowFrustum();
    this.updateDraftVisualizer(riders, hideRiderId);
    const camDistM = this.cameraRig.getSmoothedDistM();
    const safeAtmoDt = simVisualDt > 0 ? simVisualDt : 0.001;
    this.updateValleyMistBaseline(safeAtmoDt);
    if (this.worldEngineV2 && this.v2Atmosphere) {
      this.v2Atmosphere.updateSkyPosition(this.camera.position);
      if (this.v2ChunkManager) {
        this.v2ChunkManager.terrainUniforms.uHazeAndBiome.value.y = this.valleyBaseY;
        this.v2ChunkManager.waterUniforms.uHazeParams.value.y = this.valleyBaseY;
        this.v2ChunkManager.update(
          this.camera.position,
          this.tmpCamFwd.x,
          this.tmpCamFwd.z,
          safeAtmoDt
        );
        if (this.v2Foliage) {
          this.v2Foliage.uniforms.uHazeAndBiome.value.y = this.valleyBaseY;
          this.v2Foliage.update(safeAtmoDt);
        }
        if (this.v2GrassRing) {
          this.v2GrassRing.uniforms.uHazeAndBiome.value.y = this.valleyBaseY;
          const wrap = this.v2GrassRing.getWrapCenterXZ(
            this.camera.position,
            this.tmpCamFwd.x,
            this.tmpCamFwd.z
          );
          this.v2GrassRing.update(
            this.camera.position,
            this.v2ChunkManager.getSurroundingLod0Chunks(wrap.x, wrap.z),
            safeAtmoDt,
            this.tmpCamFwd.x,
            this.tmpCamFwd.z
          );
        }
        if (this.courseMeshes && this.courseMeshes.groundMesh.visible && this.v2ChunkManager.getStats().lod0Count > 0) {
          this.courseMeshes.groundMesh.visible = false;
        }
      }
      if (this.v2FarHorizon) {
        this.v2FarHorizon.uniforms.uHazeParams.value.y = this.valleyBaseY;
        this.v2FarHorizon.uniforms.uTime.value += Math.max(0, Math.min(0.1, safeAtmoDt));
        this.v2FarHorizon.updateStreamCenter(this.camera.position.x, this.camera.position.z);
      }
    } else {
      this.skySystem.update(this.camera.position, safeAtmoDt);
      this.applyResolvedAtmosphere();
    }
    this.updateGroundAndSky(camDistM);

    const dustView = this.pelotonRenderer.getDustEmitters();
    this.dustPlumeSystem.update(
      dustView.emitters,
      dustView.count,
      this.camera.position,
      this.camera.quaternion,
      simVisualDt,
      this.getActiveWeatherState().preset,
      this.sunLight.color
    );

    const presetDrawDistM = getGraphicsPresetConfig(this.graphicsPreset).sceneryDrawDistanceM;

    if (profOn) {
      const tTerrain0 = performance.now();
      this.updateRoadChunkVisibility(false);
      if (!this.worldEngineV2 && this.terrain && this.terrainReady) {
        this.terrain.updateVisibility(
          this.camera.position,
          this.tmpCamFwd.x,
          this.tmpCamFwd.z,
          this.activeFogFarM
        );
      }
      const tClutter0 = performance.now();
      const isRearView = this.cameraRig.getEffectiveMode() === 'rear-view';
      if (!this.worldEngineV2 && this.scenery) {
        this.scenery.update(
          this.camera.position,
          this.raceClockSec,
          simVisualDt,
          camDistM,
          this.activeFogCullCapM,
          camDistM,
          this.tmpCamFwd.x,
          this.tmpCamFwd.z,
          presetDrawDistM,
          this.tmpFrustum,
          isRearView
        );
      }
      if (!this.worldEngineV2 && this.roadsideClutter) {
        this.roadsideClutter.update(
          camDistM,
          this.raceClockSec,
          presetDrawDistM,
          this.camera.position,
          this.tmpFrustum,
          isRearView
        );
      }
      const tWebgl0 = performance.now();
      this.renderer.render(this.scene, this.camera);
      this.publishV2MetricsHook();
      const tHud0 = performance.now();

      // Track active player for arch distance callouts without allocating closures/arrays
      this.lastSelectedRiderId = selectedId;
      this.lastPlayerState = playerRider || (riders.length > 0 ? riders[0] : null);
      this.renderOverlayHud();
      const tEnd = performance.now();

      const alpha = this.profRingCount <= 2 ? 1.0 : 0.18;
      this.profPackMs += (this.pelotonTimings.packMs - this.profPackMs) * alpha;
      this.profPelotonMs += (this.pelotonTimings.pelotonMs - this.profPelotonMs) * alpha;
      this.profTerrainMs += (tClutter0 - tTerrain0 - this.profTerrainMs) * alpha;
      this.profClutterMs += (tWebgl0 - tClutter0 - this.profClutterMs) * alpha;
      this.profWebglMs += (tHud0 - tWebgl0 - this.profWebglMs) * alpha;
      this.profHud2dMs += (tEnd - tHud0 - this.profHud2dMs) * alpha;

      const info = this.renderer.info;
      this.profCalls = info.render.calls;
      this.profTriangles = info.render.triangles;
      this.profGeometries = info.memory.geometries;
      this.profTextures = info.memory.textures;
      this.profPass3Overlaps = this.pelotonTimings.pass3Overlaps ?? 0;
      this.profPass4bCorrections = this.pelotonTimings.pass4bCorrections ?? 0;
      this.profPass4bCapHits = this.pelotonTimings.pass4bCapHits ?? 0;
      this.profMaxLatJumpM = this.pelotonTimings.maxLatJumpM ?? 0;
      this.profMaxLongJumpM = this.pelotonTimings.maxLongJumpM ?? 0;
    } else {
      this.updateRoadChunkVisibility(false);
      if (!this.worldEngineV2 && this.terrain && this.terrainReady) {
        this.terrain.updateVisibility(
          this.camera.position,
          this.tmpCamFwd.x,
          this.tmpCamFwd.z,
          this.activeFogFarM
        );
      }
      const isRearView = this.cameraRig.getEffectiveMode() === 'rear-view';
      if (!this.worldEngineV2 && this.scenery) {
        this.scenery.update(
          this.camera.position,
          this.raceClockSec,
          simVisualDt,
          camDistM,
          this.activeFogCullCapM,
          camDistM,
          this.tmpCamFwd.x,
          this.tmpCamFwd.z,
          presetDrawDistM,
          this.tmpFrustum,
          isRearView
        );
      }
      if (!this.worldEngineV2 && this.roadsideClutter) {
        this.roadsideClutter.update(
          camDistM,
          this.raceClockSec,
          presetDrawDistM,
          this.camera.position,
          this.tmpFrustum,
          isRearView
        );
      }

      if (this.isSoftwareGl) {
        const swNowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (this.lastSoftwareWebglMs === 0 || swNowMs - this.lastSoftwareWebglMs >= 350) {
          this.renderer.render(this.scene, this.camera);
          this.publishV2MetricsHook();
          this.renderer.getContext().finish();
          this.lastSoftwareWebglMs =
            typeof performance !== 'undefined' ? performance.now() : Date.now();
        }
      } else {
        this.renderer.render(this.scene, this.camera);
        this.publishV2MetricsHook();
      }

      // Track active player for arch distance callouts without allocating closures/arrays
      this.lastSelectedRiderId = selectedId;
      this.lastPlayerState = playerRider || (riders.length > 0 ? riders[0] : null);
      this.renderOverlayHud();
    }
  }

  private refreshCameraPreviewIfPaused(): void {
    if (this.disposed || !this.renderer || !this.courseSpline || !this.courseMeshes || !this.lastFrameState) {
      return;
    }
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const minIntervalMs = this.isSoftwareGl ? 250 : 48;
    if (nowMs - this.lastRenderTimeMs > minIntervalMs) {
      this.renderFrameInternal(this.lastFrameState, 0);
    }
  }

  private renderOverlayHud(): void {
    if (this.disposed || !this.courseMeshes) return;
    const headView = this.pelotonRenderer.getHeadAnchors();
    this.overlayOpts.enabled = this.hudVisible && this.showOverlayTags;
    this.overlayOpts.selectedRiderId = this.lastSelectedRiderId;
    this.overlayOpts.cameraMode = this.cameraRig.getEffectiveMode();
    this.overlayOpts.pacelineDebug = this.pacelineDebugEnabled;
    this.overlayOpts.groups = this.lastGroups;
    this.overlayOpts.courseSpline = this.courseSpline;
    this.overlayOpts.maxVisibleNameTags = getGraphicsPresetConfig(
      this.graphicsPreset
    ).maxVisibleNameTags;
    this.overlayHud.render(
      this.camera,
      headView.anchors,
      headView.count,
      this.lastPlayerState,
      this.courseMeshes.archMarkers,
      this.overlayOpts,
      this.paceCarRenderer.getHudAnchor()
    );
  }

  private updateDraftVisualizer(riders: RiderState[], hideRiderId: string | null): void {
    if (!this.hudVisible || !this.draftVisualizerEnabled || !this.courseSpline) {
      if (this.draftConeMesh.visible) {
        this.draftConeMesh.visible = false;
      }
      this.draftConeMesh.count = 0;
      return;
    }

    const camX = this.camera.position.x;
    const camY = this.camera.position.y;
    const camZ = this.camera.position.z;
    const spline = this.courseSpline;
    const f = this.tmpFrameA;
    const maxCount = Math.min(riders.length, this.draftConeMesh.instanceMatrix.count);

    let emitted = 0;
    for (let i = 0; i < maxCount; i++) {
      const rider = riders[i];
      if (rider.hasFinished || (rider.speed || 0) < 2.0) continue;
      const riderKey = rider.id || rider.name || `r-${i}`;
      if (hideRiderId && (rider.id === hideRiderId || riderKey === hideRiderId)) continue;

      const placement = this.pelotonRenderer.getRiderPlacement(riderKey);
      const distM = placement
        ? placement.visualDistM
        : Number.isFinite(rider.distance)
        ? rider.distance
        : 0;
      const laneM = placement
        ? placement.laneM
        : typeof rider.lane3dM === 'number' && Number.isFinite(rider.lane3dM)
        ? rider.lane3dM
        : 0;

      spline.sampleRoadFrame(distM, laneM, f);
      const surfaceY = f.position.y + ROAD_SURFACE_ELEV_M;
      const dx = f.position.x - camX;
      const dy = surfaceY - camY;
      const dz = f.position.z - camZ;
      if (dx * dx + dy * dy + dz * dz > DRAFT_CONE_VIS_RANGE_SQ) continue;

      this.tmpDraftLeft.set(-f.right.x, -f.right.y, -f.right.z).normalize();
      this.tmpDraftUp.set(f.up.x, f.up.y, f.up.z).normalize();
      this.tmpDraftFwd.set(f.tangent.x, f.tangent.y, f.tangent.z).normalize();

      this.tmpDraftBasis.makeBasis(this.tmpDraftLeft, this.tmpDraftUp, this.tmpDraftFwd);
      this.tmpDraftQuat.setFromRotationMatrix(this.tmpDraftBasis);
      this.tmpDraftPos.set(
        f.position.x + this.tmpDraftUp.x * 0.03,
        surfaceY + this.tmpDraftUp.y * 0.03,
        f.position.z + this.tmpDraftUp.z * 0.03
      );
      this.tmpDraftMat.compose(this.tmpDraftPos, this.tmpDraftQuat, this.tmpDraftScale);
      this.draftConeMesh.setMatrixAt(emitted++, this.tmpDraftMat);
    }

    this.draftConeMesh.count = emitted;
    this.draftConeMesh.visible = emitted > 0;
    if (emitted > 0) {
      this.draftConeMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private getActiveWeatherState(): Readonly<DaytimeWeatherState> {
    return this.weatherMode === 'live'
      ? this.liveWeather
      : getManualWeatherStateReadonly(this.weatherMode);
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
          const isPaused = !this.cameraRig.isInitialized() || nowMs - this.lastRenderTimeMs > 60;
          this.skySystem.setWeather(weather, isPaused);
          if (this.worldEngineV2 && this.v2Atmosphere) {
            this.syncV2AtmosphereAndUniforms();
          }
          if (isPaused) {
            this.skySystem.update(this.camera.position, 1 / 60);
            this.applyResolvedAtmosphere();
            if (this.cameraRig.isInitialized() && this.renderer) {
              this.renderer.render(this.scene, this.camera);
            }
          }
        }
      })
      .catch(() => {
        // Silent fallback: keep DEFAULT_DAYTIME_WEATHER
      });
  }

  private mountScenery(nextScenery: SceneryInstancer3D, stats: SceneryBuildStats3D): void {
    if (this.scenery) {
      this.scene.remove(this.scenery.root);
      this.scenery.dispose();
      this.scenery = null;
    }
    this.scenery = nextScenery;
    nextScenery.setGraphicsPreset(this.pelotonRenderer.getGraphicsPreset());
    nextScenery.root.visible = !this.worldEngineV2;
    this.scene.add(nextScenery.root);
    if (!this.worldEngineV2 && this.cameraRig.isInitialized()) {
      const liveDistM = this.cameraRig.getSmoothedDistM();
      this.camera.getWorldDirection(this.tmpCamFwd);
      this.camera.updateMatrixWorld();
      this.tmpProjScreenMatrix.multiplyMatrices(
        this.camera.projectionMatrix,
        this.camera.matrixWorldInverse
      );
      this.tmpFrustum.setFromProjectionMatrix(this.tmpProjScreenMatrix);
      nextScenery.update(
        this.camera.position,
        this.raceClockSec,
        0,
        liveDistM,
        this.activeFogCullCapM,
        liveDistM,
        this.tmpCamFwd.x,
        this.tmpCamFwd.z,
        getGraphicsPresetConfig(this.graphicsPreset).sceneryDrawDistanceM,
        this.tmpFrustum,
        this.cameraRig.getEffectiveMode() === 'rear-view'
      );
    }
    console.info('[Scenery3D]', stats);
  }

  private publishV2MetricsHook(): void {
    if (typeof window === 'undefined' || !this.renderer) return;
    const v2Cfg = getWorldEngineV2PresetConfig(this.graphicsPreset);
    (window as unknown as Record<string, unknown>).__cpV2Metrics = {
      worldEngineV2: this.worldEngineV2,
      preset: this.graphicsPreset,
      pixelRatio: this.renderer.getPixelRatio(),
      shadowMapSize: v2Cfg.shadowMapSize,
      renderCalls: this.renderer.info.render.calls,
      renderTriangles: this.renderer.info.render.triangles,
      memory: {
        textures: this.renderer.info.memory.textures,
        geometries: this.renderer.info.memory.geometries,
      },
      chunks: this.v2ChunkManager?.getStats() ?? null,
      foliage: this.v2Foliage?.getStats() ?? null,
      grass: this.v2GrassRing?.getStats() ?? null,
      elevationDiag: this.getV2ElevationDiagnostics(),
    };
  }

  private clearCourseMeshes(): void {
    this.terrainBuildToken++;
    this.sceneryBuildToken++;
    this.terrainReady = false;
    this.raceClockSec = 0;
    this.cameraRig.setLookBack(false);
    this.paceCarRenderer.reset();
    this.dustPlumeSystem.reset();
    this.draftConeMesh.count = 0;
    this.draftConeMesh.visible = false;
    this.abortWeatherFetch();

    if (this.scenery) {
      this.scene.remove(this.scenery.root);
      this.scenery.dispose();
      this.scenery = null;
    }
    if (this.roadsideClutter) {
      this.scene.remove(this.roadsideClutter.root);
      this.roadsideClutter.dispose();
      this.roadsideClutter = null;
    }
    if (this.terrain) {
      this.scene.remove(this.terrain.root);
      this.terrain.dispose();
      this.terrain = null;
    }
    this.v2FarHorizon?.clearMesh();
    if (this.courseMeshes) {
      this.scene.remove(this.courseMeshes.root);
      this.scene.remove(this.courseMeshes.groundMesh);
      this.courseMeshes.dispose();
      this.courseMeshes = null;
    }
    this.courseSpline = null;
    this.activeCourse = null;
    this.bannerDistsM.length = 0;
    this.activeCourseId = null;
    this.activeThemeKey = null;
  }

  private applyBiomeAtmosphere(course: CourseRoute, theme?: RouteTheme): void {
    const scenery = resolveCourseSceneryConfig(course, theme ?? course.theme);
    this.skySystem.setBiome(scenery.preset.id, true);
    this.dustPlumeSystem.setBiome(scenery.preset.id);
    this.skySystem.setWeather(this.getActiveWeatherState(), true);
    this.applyResolvedAtmosphere();
  }

  private updateValleyMistBaseline(dt: number): void {
    const anchorY = this.cameraRig.isInitialized()
      ? this.cameraRig.getAnchorRoadY()
      : this.camera.position.y;
    const seaLevelY = this.terrain?.getSeaLevelSceneY();
    const rawTargetY = anchorY - 45;
    const targetValleyY =
      typeof seaLevelY === 'number' && Number.isFinite(seaLevelY)
        ? Math.max(seaLevelY - 4, rawTargetY)
        : rawTargetY;

    if (!this.hasInitValleyBaseY || Math.abs(targetValleyY - this.valleyBaseY) > 160) {
      this.valleyBaseY = targetValleyY;
      this.hasInitValleyBaseY = true;
    } else {
      const alpha = 1 - Math.exp(-0.28 * dt);
      this.valleyBaseY += (targetValleyY - this.valleyBaseY) * alpha;
    }
  }

  private computeRoadCullDistM(): number {
    const drawScale = getGraphicsPresetConfig(this.graphicsPreset).drawDistanceScale;
    const baseCap = this.cameraRig.getEffectiveMode() === 'helicopter' ? 14000 : 12000;
    const maxCap = baseCap * drawScale;
    const minFloor = 1400 * drawScale;
    return Math.min(maxCap, Math.max(minFloor, this.activeFog92M * 0.96));
  }

  private updateRoadChunkVisibility(force: boolean): void {
    if (!this.courseMeshes) return;
    const camPos = this.camera.position;
    const roadCullDistM = this.computeRoadCullDistM();
    const presetDrawDistM = getGraphicsPresetConfig(this.graphicsPreset).sceneryDrawDistanceM;
    const activeRiderDistM = this.cameraRig.isInitialized()
      ? this.cameraRig.getSmoothedDistM()
      : (this.lastFrameState?.cameraDistanceMeters ?? 0);
    const spline = this.courseSpline;
    const finalLapSwitchM = spline
      ? spline.finalLapStartDistM > 0
        ? Math.max(120, spline.finalLapStartDistM)
        : spline.hasWrappedLeadIn
          ? Math.max(120, spline.totalDistanceM * 0.45)
          : Math.max(120, spline.circuitRejoinDistM)
      : 0;
    const inFinalLap = Boolean(spline?.hasWrappedLeadOut && activeRiderDistM >= finalLapSwitchM);

    if (
      !force &&
      inFinalLap === this.lastRoadCullFinalLap &&
      presetDrawDistM === this.lastRoadCullPropDistM
    ) {
      this.roadCullFrameCounter++;
      const dx = camPos.x - this.lastRoadCullCamX;
      const dy = camPos.y - this.lastRoadCullCamY;
      const dz = camPos.z - this.lastRoadCullCamZ;
      const movedSq = dx * dx + dy * dy + dz * dz;
      const rangeDelta = Math.abs(roadCullDistM - this.lastRoadCullDistM);
      if (
        this.roadCullFrameCounter < 16 &&
        Number.isFinite(movedSq) &&
        movedSq <= 6400 &&
        Number.isFinite(rangeDelta) &&
        rangeDelta <= 120
      ) {
        return;
      }
    }

    this.roadCullFrameCounter = 0;
    this.lastRoadCullCamX = camPos.x;
    this.lastRoadCullCamY = camPos.y;
    this.lastRoadCullCamZ = camPos.z;
    this.lastRoadCullDistM = roadCullDistM;
    this.lastRoadCullPropDistM = presetDrawDistM;
    this.lastRoadCullFinalLap = inFinalLap;
    this.courseMeshes.updateVisibility(
      camPos,
      roadCullDistM,
      activeRiderDistM,
      this.tmpCamFwd.x,
      this.tmpCamFwd.z,
      presetDrawDistM
    );
  }

  private applyShadowQualitySettings(): void {
    const cfg = getGraphicsPresetConfig(this.graphicsPreset);
    const v2Cfg = getWorldEngineV2PresetConfig(this.graphicsPreset);
    const shadowsEnabled = this.worldEngineV2
      ? !this.isSoftwareGl && v2Cfg.shadowsEnabled
      : cfg.shadowsEnabled;
    this.sunLight.castShadow = shadowsEnabled;

    if (shadowsEnabled) {
      const mapSize = this.worldEngineV2 ? v2Cfg.shadowMapSize : cfg.shadowMapSize;
      const halfExtent = this.worldEngineV2
        ? V2_SHADOW_FRUSTUM_HALF_EXTENT_M
        : cfg.shadowFrustumHalfExtentM;
      if (this.lastShadowMapSize !== mapSize) {
        this.sunLight.shadow.map?.dispose();
        this.sunLight.shadow.map = null;
        this.sunLight.shadow.mapSize.set(mapSize, mapSize);
        this.lastShadowMapSize = mapSize;
      }
      if (this.lastShadowHalfExtent !== halfExtent) {
        const cam = this.sunLight.shadow.camera;
        cam.left = -halfExtent;
        cam.right = halfExtent;
        cam.top = halfExtent;
        cam.bottom = -halfExtent;
        cam.near = 10;
        cam.far = this.worldEngineV2 ? 360 : 260;
        cam.updateProjectionMatrix();
        this.lastShadowHalfExtent = halfExtent;
      }
    }

    if (this.renderer) {
      this.renderer.shadowMap.enabled = shadowsEnabled;
      this.renderer.shadowMap.autoUpdate = shadowsEnabled;
      if (this.lastShadowsEnabled !== shadowsEnabled) {
        this.renderer.shadowMap.needsUpdate = true;
        this.scene.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh || !mesh.material) return;
          if (Array.isArray(mesh.material)) {
            for (let i = 0; i < mesh.material.length; i++) {
              mesh.material[i].needsUpdate = true;
            }
          } else {
            mesh.material.needsUpdate = true;
          }
        });
      }
    }
    this.lastShadowsEnabled = shadowsEnabled;
  }

  private updateSunShadowFrustum(): void {
    if (this.worldEngineV2 && this.v2Atmosphere) {
      const aheadOffset = this.cameraRig.getEffectiveMode() === 'helicopter' ? 10 : 20;
      const anchorY = this.cameraRig.isInitialized()
        ? this.cameraRig.getAnchorRoadY()
        : this.camera.position.y - 3.0;
      this.tmpV2ShadowFocus.set(
        this.camera.position.x + this.tmpCamFwd.x * aheadOffset,
        anchorY,
        this.camera.position.z + this.tmpCamFwd.z * aheadOffset
      );
      this.v2Atmosphere.updateFollowShadow(
        this.sunLight,
        this.tmpV2ShadowFocus,
        this.graphicsPreset,
        this.isSoftwareGl
      );
      return;
    }

    if (!this.sunLight.castShadow) return;
    const cfg = getGraphicsPresetConfig(this.graphicsPreset);
    const mapSize = Math.max(256, cfg.shadowMapSize);
    const halfExtent = Math.max(12, cfg.shadowFrustumHalfExtentM);
    const texelWorld = (halfExtent * 2) / mapSize;
    const aheadOffset = this.cameraRig.getEffectiveMode() === 'helicopter' ? 8 : 16;
    const rawTargetX = this.camera.position.x + this.tmpCamFwd.x * aheadOffset;
    const rawTargetZ = this.camera.position.z + this.tmpCamFwd.z * aheadOffset;
    const anchorY = this.cameraRig.isInitialized()
      ? this.cameraRig.getAnchorRoadY()
      : this.camera.position.y - 3.0;
    const snapX = Math.round(rawTargetX / texelWorld) * texelWorld;
    const snapZ = Math.round(rawTargetZ / texelWorld) * texelWorld;
    const snapY = Math.round(anchorY / texelWorld) * texelWorld;
    this.sunLight.target.position.set(snapX, snapY, snapZ);
    this.sunLight.target.updateMatrixWorld();
    this.sunLight.position.set(
      snapX + this.sunDirScratch.x * 110,
      snapY + this.sunDirScratch.y * 110,
      snapZ + this.sunDirScratch.z * 110
    );
  }

  private applyResolvedAtmosphere(): void {
    if (this.worldEngineV2 && this.v2Atmosphere) {
      this.syncV2AtmosphereAndUniforms();
      return;
    }
    const atmo = this.skySystem.getAtmosphere();
    const presetCfg = getGraphicsPresetConfig(this.graphicsPreset);
    this.backgroundColor.copy(atmo.horizonColor);
    this.fog.color.copy(atmo.horizonColor);
    // Tie Beer-Lambert fog dynamically to the active preset's sceneryDrawDistanceM so haze reaches
    // ~95% opacity roughly 40m BEFORE the hard scenery/segment cull distance (weather fog can be denser).
    const FOG_95_LEAD_M = 40;
    const fogScale = this.cameraRig.getEffectiveMode() === 'helicopter' ? HELICOPTER_FOG_SCALE : 1.0;
    const weatherDensity = (atmo.fogDensity * presetCfg.fogDensityScale) / fogScale;
    const fog95TargetM = Math.max(
      FOG_ONSET_DIST_M + 120,
      presetCfg.sceneryDrawDistanceM - FOG_95_LEAD_M
    );
    const presetMatchedDensity = FOG_EXP2_95_DIST_FACTOR / (fog95TargetM - FOG_ONSET_DIST_M);
    // On Low/Med (drawDistanceScale < 1.0), ensure fog obscures the shorter scenery draw horizon;
    // on High/Ultra (drawDistanceScale >= 1.0), allow distant mountain vistas to extend cleanly out to 50-70km.
    const effectiveDensity =
      presetCfg.drawDistanceScale < 1.0
        ? Math.max(1e-5, weatherDensity, presetMatchedDensity)
        : Math.max(1e-5, weatherDensity);
    this.fog.density = effectiveDensity;
    this.activeFog92M = FOG_ONSET_DIST_M + FOG_EXP2_92_DIST_FACTOR / effectiveDensity;
    this.activeFog95M = FOG_ONSET_DIST_M + FOG_EXP2_95_DIST_FACTOR / effectiveDensity;
    this.activeFogCullCapM = this.activeFog95M + FOG_95_LEAD_M;
    this.activeFogFarM = Math.max(
      presetCfg.sceneryDrawDistanceM,
      atmo.fogFar * fogScale * presetCfg.drawDistanceScale
    );
    const terrainHazeScale = Math.min(
      fogScale / presetCfg.fogDensityScale,
      atmo.fogDensity / effectiveDensity
    );
    this.skySystem.syncHazeUniforms(
      this.hazeUniforms,
      this.valleyBaseY,
      Math.max(0.15, terrainHazeScale)
    );

    this.sunLight.color.copy(atmo.sunColor);
    this.sunLight.intensity = atmo.sunIntensity;
    this.sunDirScratch.copy(atmo.sunDirection).normalize();
    if (!this.sunLight.castShadow) {
      this.sunLight.position.copy(this.sunDirScratch).multiplyScalar(3200);
    }

    this.fillLight.color.copy(atmo.fillColor);
    this.fillLight.intensity = atmo.fillIntensity;
    this.fillLight.position.set(
      -atmo.sunDirection.x * 3200,
      Math.max(0.65, atmo.sunDirection.y * 1.2) * 3200,
      -atmo.sunDirection.z * 3200
    );

    this.hemiLight.color.copy(atmo.hemiSkyColor);
    this.hemiLight.groundColor.copy(atmo.hemiGroundColor);
    this.hemiLight.intensity = atmo.hemiIntensity;
  }

  private applyPresetSettings(): void {
    this.skySystem.setCloudQuality(
      getGraphicsPresetConfig(this.graphicsPreset).cloudQuality
    );
    this.applyShadowQualitySettings();
    this.applyResolvedAtmosphere();

    if (this.renderer) {
      if (this.worldEngineV2 && this.v2Atmosphere) {
        this.v2Atmosphere.bindRenderer(this.renderer);
      } else {
        // Balanced daytime exposure keeps riders, terrain, and sky vibrant without blowing out highlights
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.10;
      }
    }

    if (this.canvas) {
      this.canvas.style.imageRendering = 'auto';
    }

    const maxAniso = this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 1;
    if (this.v2ChunkManager) {
      this.v2ChunkManager.setMaxAnisotropy(maxAniso);
    }
    if (this.v2Foliage) {
      this.v2Foliage.setMaxAnisotropy(maxAniso);
    }
    if (this.v2FarHorizon) {
      this.v2FarHorizon.setMaxAnisotropy(maxAniso);
    }
    if (this.courseMeshes) {
      this.courseMeshes.applyMaxAnisotropy(maxAniso);
      this.courseMeshes.setGraphicsPreset(this.graphicsPreset);
    }
    this.pelotonRenderer.setMaxAnisotropy(maxAniso);
    this.pelotonRenderer.setGraphicsPreset(this.graphicsPreset);
    if (this.terrain) {
      this.terrain.setGraphicsPreset(this.graphicsPreset);
      this.terrain.setMaxAnisotropy(maxAniso);
    }
    if (this.scenery) {
      this.scenery.setMaxAnisotropy(maxAniso);
      this.scenery.setGraphicsPreset(this.graphicsPreset);
    }
    if (this.roadsideClutter) {
      this.roadsideClutter.setGraphicsPreset(this.graphicsPreset);
    }

    this.applyResolution();
  }

  private applyResolution(): void {
    const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    // Cap 2D overlay backing store at 1.25x DPR to reclaim Retina compositing overhead
    const overlayDpr = Math.min(rawDpr, 1.25);
    this.overlayHud.resize(this.cssWidth, this.cssHeight, overlayDpr);

    if (!this.renderer) return;

    if (this.isSoftwareGl) {
      this.renderer.setPixelRatio(0.5);
      this.renderer.setSize(this.cssWidth, this.cssHeight, false);
    } else {
      const webglDpr = this.worldEngineV2
        ? computeV2PresetPixelRatio(this.graphicsPreset, rawDpr)
        : computePresetPixelRatio(this.graphicsPreset, rawDpr);
      this.renderer.setPixelRatio(webglDpr);
      this.renderer.setSize(this.cssWidth, this.cssHeight, false);
    }

    this.camera.aspect = this.cssWidth / Math.max(1, this.cssHeight);
    this.camera.updateProjectionMatrix();
  }

  private updateCamera(
    frameState: Render3DFrameState,
    activeRider: RiderState | null,
    dt: number
  ): void {
    const spline = this.courseSpline!;
    const rawCamDistM = frameState.cameraDistanceMeters;
    const riderKey = activeRider ? activeRider.id || activeRider.name : null;
    const riderVisual = riderKey ? this.pelotonRenderer.getRiderVisualState(riderKey) : undefined;
    const placement = riderKey ? this.pelotonRenderer.getRiderPlacement(riderKey) : undefined;

    // Drive camera distance from active rider's smoothed distance (preserving finish-line camera clamp)
    const targetDistM =
      activeRider && Math.abs(rawCamDistM - activeRider.distance) < 0.75
        ? placement
          ? placement.visualDistM
          : riderVisual
          ? riderVisual.smoothDistM
          : rawCamDistM
        : rawCamDistM;

    const riderLaneM = placement
      ? placement.laneM
      : riderVisual
      ? riderVisual.smoothLaneM
      : activeRider && typeof activeRider.lane3dM === 'number' && Number.isFinite(activeRider.lane3dM)
      ? activeRider.lane3dM
      : 0;

    const riderSpeedMps =
      activeRider && Number.isFinite(activeRider.speed) ? Math.max(0, activeRider.speed) : 0;

    const telemetry = this.pelotonRenderer.getCameraRiderTelemetry();
    const params = this.cameraRigParams;
    params.spline = spline;
    params.terrain = this.terrain;
    params.terrainReady = this.terrainReady;
    params.targetDistM = targetDistM;
    params.riderLaneM = riderLaneM;
    params.riderEyeHeightM = telemetry.eyeHeightM;
    params.riderLeanRad = riderVisual ? riderVisual.currentLean : telemetry.leanRad;
    params.speedKmh = riderSpeedMps * 3.6;
    params.zoom = frameState.zoom ?? 1.0;
    params.dt = dt;
    params.roadSurfaceElevM = ROAD_SURFACE_ELEV_M;

    this.cameraRig.update(this.camera, params);
  }

  private updateGroundAndSky(cameraDistanceMeters: number): void {
    const spline = this.courseSpline!;
    const meshes = this.courseMeshes!;

    // Only animate the temporary fallback flat ground plane while DEM terrain is still loading
    if (!this.terrainReady && meshes.groundMesh.visible) {
      const minAheadY = spline.getMinYInRange(cameraDistanceMeters - 40, cameraDistanceMeters + 340);
      const groundY = Math.min(this.cameraRig.getAnchorRoadY() - 2.6, minAheadY - 2.4);

      meshes.groundMesh.position.set(this.camera.position.x, groundY, this.camera.position.z);
      const tile = meshes.groundTileSizeM;
      meshes.groundTexture.offset.set(this.camera.position.x / tile, -this.camera.position.z / tile);
    }
  }
}
