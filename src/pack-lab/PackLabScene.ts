/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { CourseRoute, RiderState } from '../game/types.ts';
import {
  CourseSpline3D,
  computeHairpinCrossSectionLimits,
  createHairpinCrossSectionLimits,
  createRacingLineSample3D,
  createRoadFrame3D,
} from '../game/render3d/courseSpline3d.ts';
import {
  ROAD_SURFACE_ELEV_M,
  createRoadProfileSample3D,
  sampleRoadCrownElevationOffset,
  sampleRoadProfileAtDistance,
} from '../game/render3d/roadMeshBuilder.ts';
import { PelotonRenderer3D } from '../game/render3d/pelotonRenderer3d.ts';
import type { PackLabSimulation } from './simulationEngine.ts';

export type PackLabCameraMode = 'overhead' | 'chase' | 'free';

export type ResolvedRidingMode = 'pull' | 'draft' | 'pass' | 'attack' | 'recover';

export interface DebugOverlayFlags {
  ridingMode: boolean;
  racingLine: boolean;
  wheelFollowed: boolean;
  placeAimedFor: boolean;
  braking: boolean;
  draft: boolean;
  whatHappened: boolean;
  names: boolean;
}

export interface ProjectedRiderLabel {
  id: string;
  name: string;
  shortLabel: string;
  screenX: number;
  screenY: number;
  visible: boolean;
  draftPct: number;
  speedKmh: number;
  mode: ResolvedRidingMode;
  isBraking: boolean;
  isBlocked: boolean;
  isFeatured: boolean;
  eventText: string | null;
  eventColor: string;
}

export interface PackLabHudSnapshot {
  elapsedSec: number;
  avgSpeedKmh: number;
  brakingCount: number;
  boxedCount: number;
  avgDraftPct: number;
  roadWidthM: number;
  curveRadiusM: number | null;
  touchingFrames: number;
  ridersAbreast: number;
  packLengthM: number;
  packWidthM: number;
  swervesPerRiderMin: number;
}

export interface RiderDragCallbacks {
  onDragStart?: (riderId: string, riderIndex: number) => void;
  onDragMove?: (riderId: string, riderIndex: number, distM: number, laneM: number) => void;
  onDragEnd?: (riderId: string, riderIndex: number, distM: number, laneM: number) => void;
}

export const RIDING_MODE_COLORS: Record<ResolvedRidingMode, string> = {
  pull: '#f59e0b',
  draft: '#38bdf8',
  pass: '#10b981',
  attack: '#f43f5e',
  recover: '#a78bfa',
};

const MAX_LAB_RIDERS = 96;
const ROAD_SAMPLE_STEP_M = 2.0;

function detectSoftwareWebGL(renderer: THREE.WebGLRenderer): boolean {
  try {
    const gl = renderer.getContext();
    const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
    const raw = debugExt
      ? String(gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL) ?? '')
      : String(gl.getParameter(gl.RENDERER) ?? '');
    return /swiftshader|llvmpipe|mesa|software|softpipe|paravirtual/i.test(raw);
  } catch {
    return false;
  }
}

function createSkyGradientTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0.0, '#1e3a5f');
    grad.addColorStop(0.38, '#5b86b8');
    grad.addColorStop(0.68, '#b8cde0');
    grad.addColorStop(0.84, '#d8e3ec');
    grad.addColorStop(1.0, '#96a5b4');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 2, 256);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createGroundGridTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#333b46';
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.lineWidth = 1;
    const minorStep = size / 5;
    for (let i = 1; i < 5; i++) {
      const p = Math.round(i * minorStep) + 0.5;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(203, 213, 225, 0.17)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, size - 2, size - 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(360, 360);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export function resolveRiderMode(
  rider: RiderState,
  passTargetId: string | null | undefined
): ResolvedRidingMode {
  if (
    rider.targetRole === 'attack' ||
    rider.targetRole === 'bridge' ||
    rider.targetRole === 'follow-attack' ||
    (rider.sprintElapsedSeconds ?? 0) > 0.05
  ) {
    return 'attack';
  }
  if (
    rider.isMovingUp ||
    (rider.surgeSlipTimerSec ?? 0) > 0.05 ||
    Boolean(passTargetId)
  ) {
    return 'pass';
  }
  if (rider.targetRole === 'pull') {
    return 'pull';
  }
  if (rider.targetRole === 'recover' || rider.pacelinePhase === 'rotating-off') {
    return 'recover';
  }
  return 'draft';
}

function formatShortRiderTag(rider: RiderState, index: number): string {
  const parts = rider.name.trim().split(/\s+/);
  const surname = parts.length > 1 ? parts[parts.length - 1] : parts[0] || `R${index + 1}`;
  return `#${index + 1} ${surname}`;
}

export class PackLabScene {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly pmremGenerator: THREE.PMREMGenerator;
  private readonly envRT: THREE.WebGLRenderTarget;
  private readonly skyTex: THREE.CanvasTexture;
  private readonly groundTex: THREE.CanvasTexture;
  private readonly groundMesh: THREE.Mesh;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly pelotonRenderer: PelotonRenderer3D;
  private readonly isSoftwareGl: boolean;

  private roadGroup: THREE.Group | null = null;
  private racingLineMesh: THREE.Mesh | null = null;

  private readonly modeRingMesh: THREE.InstancedMesh;
  private readonly brakeRingMesh: THREE.InstancedMesh;
  private readonly brakeBeaconMesh: THREE.InstancedMesh;
  private readonly tetherLines: THREE.LineSegments;
  private readonly tetherPositions: Float32Array;
  private readonly tetherColors: Float32Array;

  // "Place aimed for" overlay (targetLaneM markers + aim vectors)
  private readonly aimMarkerMesh: THREE.InstancedMesh;
  private readonly aimLines: THREE.LineSegments;
  private readonly aimLinePositions: Float32Array;

  // Baseline Ghost comparison overlay (translucent rider silhouettes + rings)
  private readonly ghostBodyMesh: THREE.InstancedMesh;
  private readonly ghostRingMesh: THREE.InstancedMesh;

  // Interactive "Place riders" drag state
  private placeRidersMode = false;
  private dragCallbacks: RiderDragCallbacks = {};
  private activeSimRef: PackLabSimulation | null = null;
  private draggingRider: {
    id: string;
    index: number;
    distM: number;
    laneM: number;
  } | null = null;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private readonly dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -ROAD_SURFACE_ELEV_M);
  private readonly dragHitPoint = new THREE.Vector3();

  private cameraMode: PackLabCameraMode = 'overhead';
  private overheadZoom = 1.0;
  private chaseZoom = 1.0;
  private cameraInitialized = false;
  private readonly smoothPackCenter = new THREE.Vector3();
  private readonly smoothPackForward = new THREE.Vector3(0, 0, -1);

  private readonly tmpFrame = createRoadFrame3D();
  private readonly tmpFrameB = createRoadFrame3D();
  private readonly tmpProfile = createRoadProfileSample3D();
  private readonly tmpLimits = createHairpinCrossSectionLimits();
  private readonly tmpRacingSample = createRacingLineSample3D();
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpVec3 = new THREE.Vector3();
  private readonly tmpVec3B = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3(1, 1, 1);
  private readonly tmpColor = new THREE.Color();
  private readonly tmpCamTarget = new THREE.Vector3();
  private readonly tmpCamPos = new THREE.Vector3();
  private readonly flatRingQuat = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(1, 0, 0),
    -Math.PI / 2
  );
  private readonly riderPosMap = new Map<
    string,
    { index: number; distM: number; laneM: number; x: number; y: number; z: number; tx: number; tz: number }
  >();
  private readonly labelPool: ProjectedRiderLabel[] = [];

  private flags: DebugOverlayFlags = {
    ridingMode: true,
    racingLine: true,
    wheelFollowed: true,
    placeAimedFor: false,
    braking: true,
    draft: true,
    whatHappened: true,
    names: false,
  };

  private resizeObserver: ResizeObserver;
  private disposed = false;

  constructor(container: HTMLElement) {
    this.container = container;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      logarithmicDepthBuffer: false,
    });
    this.renderer = renderer;
    this.isSoftwareGl = detectSoftwareWebGL(renderer);

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = !this.isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);

    this.scene = new THREE.Scene();
    this.skyTex = createSkyGradientTexture();
    this.scene.background = this.skyTex;
    this.scene.fog = new THREE.Fog('#b8cadb', 220, 760);

    this.pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    this.envRT = this.pmremGenerator.fromScene(roomEnv, 0.04);
    roomEnv.dispose();
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.72;

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(48, width / height, 0.25, 1200);
    renderer.setSize(width, height, false);

    this.controls = new OrbitControls(this.camera, renderer.domElement);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.485;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 180;
    this.controls.enabled = false;

    renderer.domElement.addEventListener('wheel', this.onWheel, { passive: true });
    renderer.domElement.addEventListener('webglcontextlost', this.onContextLost, false);
    renderer.domElement.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);

    const hemi = new THREE.HemisphereLight(0xdcebff, 0x3b4454, 0.95);
    this.scene.add(hemi);

    this.sunLight = new THREE.DirectionalLight(0xfff5e4, 1.85);
    this.sunLight.position.set(45, 72, 38);
    if (!this.isSoftwareGl) {
      this.sunLight.castShadow = true;
      this.sunLight.shadow.mapSize.set(1024, 1024);
      this.sunLight.shadow.camera.near = 10;
      this.sunLight.shadow.camera.far = 220;
      const d = 48;
      this.sunLight.shadow.camera.left = -d;
      this.sunLight.shadow.camera.right = d;
      this.sunLight.shadow.camera.top = d;
      this.sunLight.shadow.camera.bottom = -d;
      this.sunLight.shadow.bias = -0.0005;
    }
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.groundTex = createGroundGridTexture();
    const groundGeo = new THREE.PlaneGeometry(3600, 3600);
    groundGeo.rotateX(-Math.PI / 2);
    const groundMat = new THREE.MeshStandardMaterial({
      map: this.groundTex,
      roughness: 0.96,
      metalness: 0.0,
    });
    this.groundMesh = new THREE.Mesh(groundGeo, groundMat);
    this.groundMesh.position.y = -0.02;
    this.groundMesh.receiveShadow = !this.isSoftwareGl;
    this.scene.add(this.groundMesh);

    this.pelotonRenderer = new PelotonRenderer3D(MAX_LAB_RIDERS);
    this.pelotonRenderer.setGraphicsPreset(this.isSoftwareGl ? 'low' : 'high');
    this.pelotonRenderer.root.position.y = ROAD_SURFACE_ELEV_M;
    this.scene.add(this.pelotonRenderer.root);

    const modeRingGeo = new THREE.RingGeometry(0.62, 0.84, 28);
    const modeRingMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.modeRingMesh = new THREE.InstancedMesh(modeRingGeo, modeRingMat, MAX_LAB_RIDERS);
    this.modeRingMesh.frustumCulled = false;
    this.modeRingMesh.count = 0;
    this.modeRingMesh.renderOrder = 3;
    this.scene.add(this.modeRingMesh);

    const brakeRingGeo = new THREE.RingGeometry(0.92, 1.18, 28);
    const brakeRingMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    this.brakeRingMesh = new THREE.InstancedMesh(brakeRingGeo, brakeRingMat, MAX_LAB_RIDERS);
    this.brakeRingMesh.frustumCulled = false;
    this.brakeRingMesh.count = 0;
    this.brakeRingMesh.renderOrder = 4;
    this.scene.add(this.brakeRingMesh);

    const brakeBeaconGeo = new THREE.BoxGeometry(0.42, 0.14, 0.14);
    const brakeBeaconMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
    });
    this.brakeBeaconMesh = new THREE.InstancedMesh(brakeBeaconGeo, brakeBeaconMat, MAX_LAB_RIDERS);
    this.brakeBeaconMesh.frustumCulled = false;
    this.brakeBeaconMesh.count = 0;
    this.brakeBeaconMesh.renderOrder = 5;
    this.scene.add(this.brakeBeaconMesh);

    this.tetherPositions = new Float32Array(MAX_LAB_RIDERS * 2 * 3);
    this.tetherColors = new Float32Array(MAX_LAB_RIDERS * 2 * 3);
    const tetherGeo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.tetherPositions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const colAttr = new THREE.BufferAttribute(this.tetherColors, 3);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    tetherGeo.setAttribute('position', posAttr);
    tetherGeo.setAttribute('color', colAttr);
    tetherGeo.setDrawRange(0, 0);
    const tetherMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.88,
      depthTest: true,
    });
    this.tetherLines = new THREE.LineSegments(tetherGeo, tetherMat);
    this.tetherLines.frustumCulled = false;
    this.tetherLines.renderOrder = 6;
    this.scene.add(this.tetherLines);

    // Place aimed for: target rings + aim lines
    const aimMarkerGeo = new THREE.RingGeometry(0.14, 0.28, 16);
    const aimMarkerMat = new THREE.MeshBasicMaterial({
      color: 0xf472b6,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    this.aimMarkerMesh = new THREE.InstancedMesh(aimMarkerGeo, aimMarkerMat, MAX_LAB_RIDERS);
    this.aimMarkerMesh.frustumCulled = false;
    this.aimMarkerMesh.count = 0;
    this.aimMarkerMesh.visible = false;
    this.aimMarkerMesh.renderOrder = 6;
    this.scene.add(this.aimMarkerMesh);

    this.aimLinePositions = new Float32Array(MAX_LAB_RIDERS * 2 * 3);
    const aimLineGeo = new THREE.BufferGeometry();
    const aimPosAttr = new THREE.BufferAttribute(this.aimLinePositions, 3);
    aimPosAttr.setUsage(THREE.DynamicDrawUsage);
    aimLineGeo.setAttribute('position', aimPosAttr);
    aimLineGeo.setDrawRange(0, 0);
    const aimLineMat = new THREE.LineBasicMaterial({
      color: 0xf472b6,
      transparent: true,
      opacity: 0.85,
    });
    this.aimLines = new THREE.LineSegments(aimLineGeo, aimLineMat);
    this.aimLines.frustumCulled = false;
    this.aimLines.visible = false;
    this.aimLines.renderOrder = 6;
    this.scene.add(this.aimLines);

    // Ghost overlay: translucent capsule silhouettes + rings
    const ghostBodyGeo = new THREE.CapsuleGeometry(0.24, 0.82, 6, 10);
    const ghostBodyMat = new THREE.MeshStandardMaterial({
      color: 0xe0f2fe,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.35,
      transparent: true,
      opacity: 0.34,
      roughness: 0.4,
      depthWrite: false,
    });
    this.ghostBodyMesh = new THREE.InstancedMesh(ghostBodyGeo, ghostBodyMat, MAX_LAB_RIDERS);
    this.ghostBodyMesh.frustumCulled = false;
    this.ghostBodyMesh.count = 0;
    this.ghostBodyMesh.renderOrder = 5;
    this.scene.add(this.ghostBodyMesh);

    const ghostRingGeo = new THREE.RingGeometry(0.56, 0.72, 24);
    const ghostRingMat = new THREE.MeshBasicMaterial({
      color: 0xbae6fd,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.ghostRingMesh = new THREE.InstancedMesh(ghostRingGeo, ghostRingMat, MAX_LAB_RIDERS);
    this.ghostRingMesh.frustumCulled = false;
    this.ghostRingMesh.count = 0;
    this.ghostRingMesh.renderOrder = 2;
    this.scene.add(this.ghostRingMesh);

    for (let i = 0; i < MAX_LAB_RIDERS; i++) {
      this.labelPool.push({
        id: '',
        name: '',
        shortLabel: '',
        screenX: 0,
        screenY: 0,
        visible: false,
        draftPct: 0,
        speedKmh: 0,
        mode: 'draft',
        isBraking: false,
        isBlocked: false,
        isFeatured: false,
        eventText: null,
        eventColor: '#38bdf8',
      });
    }

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);
  }

  public getSoftwareGlMode(): boolean {
    return this.isSoftwareGl;
  }

  public setDragCallbacks(callbacks: RiderDragCallbacks): void {
    this.dragCallbacks = callbacks;
  }

  public setPlaceRidersMode(enabled: boolean): void {
    this.placeRidersMode = enabled;
    if (!enabled) {
      this.draggingRider = null;
      this.controls.enabled = this.cameraMode === 'free';
    }
    this.renderer.domElement.style.cursor = enabled ? 'grab' : '';
  }

  public setDebugFlags(next: DebugOverlayFlags): void {
    this.flags = { ...next };
    if (this.racingLineMesh) {
      this.racingLineMesh.visible = this.flags.racingLine;
    }
    this.modeRingMesh.visible = this.flags.ridingMode;
    this.brakeRingMesh.visible = this.flags.braking;
    this.brakeBeaconMesh.visible = this.flags.braking;
    this.tetherLines.visible = this.flags.wheelFollowed;
    this.aimMarkerMesh.visible = this.flags.placeAimedFor;
    this.aimLines.visible = this.flags.placeAimedFor;
  }

  public setCameraMode(mode: PackLabCameraMode): void {
    if (this.cameraMode === mode) return;
    this.cameraMode = mode;
    this.controls.enabled = mode === 'free' && !this.draggingRider;
    if (mode === 'free' && this.cameraInitialized) {
      this.controls.target.copy(this.smoothPackCenter);
      this.controls.target.y += 1.0;
      this.controls.update();
    }
  }

  public resetPelotonVisuals(): void {
    this.pelotonRenderer.resetState();
    this.cameraInitialized = false;
  }

  public buildCourseGeometry(spline: CourseSpline3D, course: CourseRoute, isWet = false): void {
    this.disposeRoadGroup();

    const group = new THREE.Group();
    const startDist = Math.max(spline.minDistM, -24);
    const endDist = Math.min(spline.maxDistM, course.totalDistanceKm * 1000 + 40);
    const stationCount = Math.max(2, Math.floor((endDist - startDist) / ROAD_SAMPLE_STEP_M) + 1);

    const crossFracs = [-1.0, -0.5, 0.0, 0.5, 1.0];
    const cols = crossFracs.length;
    const asphaltPos = new Float32Array(stationCount * cols * 3);
    const asphaltCol = new Float32Array(stationCount * cols * 3);
    const asphaltIdx: number[] = [];

    const edgeLinePos: number[] = [];
    const edgeLineIdx: number[] = [];
    const centerDashPos: number[] = [];
    const centerDashIdx: number[] = [];
    const racingPos: number[] = [];
    const racingIdx: number[] = [];

    const pushRibbonQuad = (
      posArr: number[],
      idxArr: number[],
      ax: number, ay: number, az: number,
      bx: number, by: number, bz: number,
      cx: number, cy: number, cz: number,
      dx: number, dy: number, dz: number
    ) => {
      const base = posArr.length / 3;
      posArr.push(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz);
      idxArr.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
    };

    const leftLineHalfW = 0.075;
    const centerLineHalfW = 0.065;
    const racingLineHalfW = 0.085;

    let prevLeftX = 0, prevLeftY = 0, prevLeftZ = 0, prevLeftRx = 1, prevLeftRz = 0;
    let prevRightX = 0, prevRightY = 0, prevRightZ = 0, prevRightRx = 1, prevRightRz = 0;
    let prevCenterX = 0, prevCenterY = 0, prevCenterZ = 0, prevCenterRx = 1, prevCenterRz = 0;
    let prevRaceX = 0, prevRaceY = 0, prevRaceZ = 0, prevRaceRx = 1, prevRaceRz = 0;

    for (let s = 0; s < stationCount; s++) {
      const dist = Math.min(endDist, startDist + s * ROAD_SAMPLE_STEP_M);
      spline.sampleRoadFrame(dist, 0, this.tmpFrame);
      sampleRoadProfileAtDistance(dist, course, this.tmpProfile);
      computeHairpinCrossSectionLimits(
        this.tmpFrame.curvature,
        this.tmpProfile.halfWidthM,
        0.22,
        0.65,
        8.0,
        this.tmpLimits
      );

      const cx = this.tmpFrame.position.x;
      const cy = this.tmpFrame.position.y + ROAD_SURFACE_ELEV_M;
      const cz = this.tmpFrame.position.z;
      const rx = this.tmpFrame.right.x;
      const rz = this.tmpFrame.right.z;

      const leftHalfW = this.tmpLimits.leftRoadHalfW;
      const rightHalfW = this.tmpLimits.rightRoadHalfW;
      const crownH = this.tmpProfile.crownHeightM;

      const cobbleW = Math.max(this.tmpProfile.cobbleWeight, this.tmpProfile.ribinouWeight);
      const dirtW = this.tmpProfile.dirtWeight;
      const wetDarken = isWet ? 0.72 : 1.0;
      const baseR = (0.31 - cobbleW * 0.04 + dirtW * 0.22) * wetDarken;
      const baseG = (0.33 - cobbleW * 0.05 + dirtW * 0.16) * wetDarken;
      const baseB = (0.36 - cobbleW * 0.08 + dirtW * 0.04) * wetDarken;

      for (let c = 0; c < cols; c++) {
        const frac = crossFracs[c];
        const lat = frac < 0 ? frac * leftHalfW : frac * rightHalfW;
        const crown = sampleRoadCrownElevationOffset(lat, this.tmpProfile.halfWidthM, crownH);
        const vIdx = (s * cols + c) * 3;
        asphaltPos[vIdx] = cx + rx * lat;
        asphaltPos[vIdx + 1] = cy + crown;
        asphaltPos[vIdx + 2] = cz + rz * lat;

        const edgeShade = 1.0 - Math.abs(frac) * 0.09;
        asphaltCol[vIdx] = baseR * edgeShade;
        asphaltCol[vIdx + 1] = baseG * edgeShade;
        asphaltCol[vIdx + 2] = baseB * edgeShade;
      }

      if (s > 0) {
        const prevRow = (s - 1) * cols;
        const curRow = s * cols;
        for (let c = 0; c < cols - 1; c++) {
          const a = prevRow + c;
          const b = prevRow + c + 1;
          const d0 = curRow + c;
          const d1 = curRow + c + 1;
          asphaltIdx.push(a, d0, b, b, d0, d1);
        }
      }

      const leftEdgeLat = -(leftHalfW - this.tmpLimits.leftEdgeInsetM);
      const rightEdgeLat = rightHalfW - this.tmpLimits.rightEdgeInsetM;
      const leftEdgeY = cy + sampleRoadCrownElevationOffset(leftEdgeLat, this.tmpProfile.halfWidthM, crownH) + 0.015;
      const rightEdgeY = cy + sampleRoadCrownElevationOffset(rightEdgeLat, this.tmpProfile.halfWidthM, crownH) + 0.015;
      const centerY = cy + sampleRoadCrownElevationOffset(0, this.tmpProfile.halfWidthM, crownH) + 0.015;

      const curLeftX = cx + rx * leftEdgeLat;
      const curLeftZ = cz + rz * leftEdgeLat;
      const curRightX = cx + rx * rightEdgeLat;
      const curRightZ = cz + rz * rightEdgeLat;

      spline.sampleRacingLineData(dist, this.tmpRacingSample);
      const safeRaceLat = Math.max(
        -(leftHalfW - 0.35),
        Math.min(rightHalfW - 0.35, this.tmpRacingSample.idealOffset)
      );
      const curRaceX = cx + rx * safeRaceLat;
      const curRaceY = cy + sampleRoadCrownElevationOffset(safeRaceLat, this.tmpProfile.halfWidthM, crownH) + 0.032;
      const curRaceZ = cz + rz * safeRaceLat;

      if (s > 0) {
        pushRibbonQuad(
          edgeLinePos,
          edgeLineIdx,
          prevLeftX - prevLeftRx * leftLineHalfW, prevLeftY, prevLeftZ - prevLeftRz * leftLineHalfW,
          prevLeftX + prevLeftRx * leftLineHalfW, prevLeftY, prevLeftZ + prevLeftRz * leftLineHalfW,
          curLeftX - rx * leftLineHalfW, leftEdgeY, curLeftZ - rz * leftLineHalfW,
          curLeftX + rx * leftLineHalfW, leftEdgeY, curLeftZ + rz * leftLineHalfW
        );
        pushRibbonQuad(
          edgeLinePos,
          edgeLineIdx,
          prevRightX - prevRightRx * leftLineHalfW, prevRightY, prevRightZ - prevRightRz * leftLineHalfW,
          prevRightX + prevRightRx * leftLineHalfW, prevRightY, prevRightZ + prevRightRz * leftLineHalfW,
          curRightX - rx * leftLineHalfW, rightEdgeY, curRightZ - rz * leftLineHalfW,
          curRightX + rx * leftLineHalfW, rightEdgeY, curRightZ + rz * leftLineHalfW
        );

        const dashPhase = ((dist % 8.0) + 8.0) % 8.0;
        if (dashPhase < 4.0 && this.tmpProfile.halfWidthM >= 2.35) {
          pushRibbonQuad(
            centerDashPos,
            centerDashIdx,
            prevCenterX - prevCenterRx * centerLineHalfW, prevCenterY, prevCenterZ - prevCenterRz * centerLineHalfW,
            prevCenterX + prevCenterRx * centerLineHalfW, prevCenterY, prevCenterZ + prevCenterRz * centerLineHalfW,
            cx - rx * centerLineHalfW, centerY, cz - rz * centerLineHalfW,
            cx + rx * centerLineHalfW, centerY, cz + rz * centerLineHalfW
          );
        }

        pushRibbonQuad(
          racingPos,
          racingIdx,
          prevRaceX - prevRaceRx * racingLineHalfW, prevRaceY, prevRaceZ - prevRaceRz * racingLineHalfW,
          prevRaceX + prevRaceRx * racingLineHalfW, prevRaceY, prevRaceZ + prevRaceRz * racingLineHalfW,
          curRaceX - rx * racingLineHalfW, curRaceY, curRaceZ - rz * racingLineHalfW,
          curRaceX + rx * racingLineHalfW, curRaceY, curRaceZ + rz * racingLineHalfW
        );

        const prevTick = Math.floor((dist - ROAD_SAMPLE_STEP_M) / 50);
        const curTick = Math.floor(dist / 50);
        if (curTick > prevTick && dist >= 0) {
          const tickHalfLen = 0.08;
          const tx = this.tmpFrame.tangent.x;
          const tz = this.tmpFrame.tangent.z;
          const tY = cy + 0.016;
          pushRibbonQuad(
            centerDashPos,
            centerDashIdx,
            cx + rx * (-leftHalfW - 0.55) - tx * tickHalfLen, tY, cz + rz * (-leftHalfW - 0.55) - tz * tickHalfLen,
            cx + rx * (-leftHalfW + 0.15) - tx * tickHalfLen, tY, cz + rz * (-leftHalfW + 0.15) - tz * tickHalfLen,
            cx + rx * (-leftHalfW - 0.55) + tx * tickHalfLen, tY, cz + rz * (-leftHalfW - 0.55) + tz * tickHalfLen,
            cx + rx * (-leftHalfW + 0.15) + tx * tickHalfLen, tY, cz + rz * (-leftHalfW + 0.15) + tz * tickHalfLen
          );
          pushRibbonQuad(
            centerDashPos,
            centerDashIdx,
            cx + rx * (rightHalfW - 0.15) - tx * tickHalfLen, tY, cz + rz * (rightHalfW - 0.15) - tz * tickHalfLen,
            cx + rx * (rightHalfW + 0.55) - tx * tickHalfLen, tY, cz + rz * (rightHalfW + 0.55) - tz * tickHalfLen,
            cx + rx * (rightHalfW - 0.15) + tx * tickHalfLen, tY, cz + rz * (rightHalfW - 0.15) + tz * tickHalfLen,
            cx + rx * (rightHalfW + 0.55) + tx * tickHalfLen, tY, cz + rz * (rightHalfW + 0.55) + tz * tickHalfLen
          );
        }
      }

      prevLeftX = curLeftX; prevLeftY = leftEdgeY; prevLeftZ = curLeftZ; prevLeftRx = rx; prevLeftRz = rz;
      prevRightX = curRightX; prevRightY = rightEdgeY; prevRightZ = curRightZ; prevRightRx = rx; prevRightRz = rz;
      prevCenterX = cx; prevCenterY = centerY; prevCenterZ = cz; prevCenterRx = rx; prevCenterRz = rz;
      prevRaceX = curRaceX; prevRaceY = curRaceY; prevRaceZ = curRaceZ; prevRaceRx = rx; prevRaceRz = rz;
    }

    const asphaltGeo = new THREE.BufferGeometry();
    asphaltGeo.setAttribute('position', new THREE.BufferAttribute(asphaltPos, 3));
    asphaltGeo.setAttribute('color', new THREE.BufferAttribute(asphaltCol, 3));
    asphaltGeo.setIndex(asphaltIdx);
    asphaltGeo.computeVertexNormals();
    const asphaltMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: isWet ? 0.32 : 0.9,
      metalness: isWet ? 0.12 : 0.02,
      side: THREE.DoubleSide,
    });
    const asphaltMesh = new THREE.Mesh(asphaltGeo, asphaltMat);
    asphaltMesh.receiveShadow = !this.isSoftwareGl;
    group.add(asphaltMesh);

    const edgeGeo = new THREE.BufferGeometry();
    edgeGeo.setAttribute('position', new THREE.Float32BufferAttribute(edgeLinePos, 3));
    edgeGeo.setIndex(edgeLineIdx);
    const edgeMat = new THREE.MeshBasicMaterial({
      color: 0xe2e8f0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    group.add(new THREE.Mesh(edgeGeo, edgeMat));

    if (centerDashPos.length > 0) {
      const dashGeo = new THREE.BufferGeometry();
      dashGeo.setAttribute('position', new THREE.Float32BufferAttribute(centerDashPos, 3));
      dashGeo.setIndex(centerDashIdx);
      const dashMat = new THREE.MeshBasicMaterial({
        color: 0xcbd5e1,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      group.add(new THREE.Mesh(dashGeo, dashMat));
    }

    const raceGeo = new THREE.BufferGeometry();
    raceGeo.setAttribute('position', new THREE.Float32BufferAttribute(racingPos, 3));
    raceGeo.setIndex(racingIdx);
    const raceMat = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.racingLineMesh = new THREE.Mesh(raceGeo, raceMat);
    this.racingLineMesh.visible = this.flags.racingLine;
    this.racingLineMesh.renderOrder = 2;
    group.add(this.racingLineMesh);

    this.roadGroup = group;
    this.scene.add(group);
  }

  public renderFrame(
    sim: PackLabSimulation,
    visualDtSec: number,
    realDtSec: number
  ): { hud: PackLabHudSnapshot; labels: readonly ProjectedRiderLabel[]; labelCount: number } {
    this.activeSimRef = sim;
    const courseLengthM = sim.course.totalDistanceKm * 1000;

    this.pelotonRenderer.update(
      sim.riders,
      sim.spline,
      sim.featuredRiderId,
      visualDtSec,
      false,
      null,
      courseLengthM,
      [],
      undefined,
      sim.course,
      null,
      undefined,
      0,
      sim.positioning
    );

    const riders = sim.riders;
    const n = Math.min(riders.length, MAX_LAB_RIDERS);
    this.riderPosMap.clear();

    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    let sumTx = 0;
    let sumTz = 0;
    let sumSpeed = 0;
    let sumDraft = 0;
    let brakingCount = 0;
    let boxedCount = 0;

    let modeRingCount = 0;
    let brakeCountVisual = 0;
    let aimCount = 0;
    let aimLineVerts = 0;

    for (let i = 0; i < n; i++) {
      const r = riders[i];
      const vis = this.pelotonRenderer.getRiderVisualState(r.id);
      const spatial = this.pelotonRenderer.getRiderSpatialState(r.id);
      const distM = vis ? vis.smoothDistM : Number.isFinite(r.dist3dM) ? r.dist3dM! : r.distance;
      const laneM = vis ? vis.smoothLaneM : Number.isFinite(r.lane3dM) ? r.lane3dM! : 0;

      if (spatial) {
        sim.recordSpatialYieldEvent(r.id, Boolean(spatial.isYieldingCorridor));
      }

      sim.spline.sampleRoadFrame(distM, laneM, this.tmpFrame);
      sampleRoadProfileAtDistance(distM, sim.course, this.tmpProfile);
      const crownY = sampleRoadCrownElevationOffset(
        laneM,
        this.tmpProfile.halfWidthM,
        this.tmpProfile.crownHeightM
      );
      const wx = this.tmpFrame.position.x;
      const wy = this.tmpFrame.position.y + ROAD_SURFACE_ELEV_M + crownY;
      const wz = this.tmpFrame.position.z;
      const tx = this.tmpFrame.tangent.x;
      const tz = this.tmpFrame.tangent.z;

      this.riderPosMap.set(r.id, { index: i, distM, laneM, x: wx, y: wy, z: wz, tx, tz });

      sumX += wx;
      sumY += wy;
      sumZ += wz;
      sumTx += tx;
      sumTz += tz;
      sumSpeed += r.speed;
      sumDraft += r.draftBenefit;

      const isActivelyBraking = Boolean(r.isBraking) || (r.brakeIntensity ?? 0) > 0.05;
      const desiredW = r.desiredPowerWatts ?? r.targetPower;
      const isBlockedGov =
        Boolean(r.isBoxedIn) || (Boolean(r.isBlockedPowerGoverned) && desiredW - r.power > 25);
      if (isActivelyBraking) brakingCount++;
      if (r.isBoxedIn || isBlockedGov) boxedCount++;

      if (this.flags.ridingMode) {
        const mode = resolveRiderMode(r, spatial?.passTargetId);
        const isFeatured = sim.featuredRiderId === r.id || this.draggingRider?.id === r.id;
        const ringScale = isFeatured ? 1.22 : 1.0;
        this.tmpVec3.set(wx, wy + 0.035, wz);
        this.tmpScale.set(ringScale, ringScale, 1);
        this.tmpMat4.compose(this.tmpVec3, this.flatRingQuat, this.tmpScale);
        this.modeRingMesh.setMatrixAt(modeRingCount, this.tmpMat4);
        this.tmpColor.set(
          this.draggingRider?.id === r.id ? '#facc15' : RIDING_MODE_COLORS[mode]
        );
        this.modeRingMesh.setColorAt(modeRingCount, this.tmpColor);
        modeRingCount++;
      }

      if (this.flags.braking && (isActivelyBraking || isBlockedGov)) {
        const intensity = Math.max(0.35, Math.min(1.0, r.brakeIntensity ?? (isBlockedGov ? 0.45 : 0.7)));
        const scale = 0.92 + intensity * 0.25;
        this.tmpVec3.set(wx, wy + 0.042, wz);
        this.tmpScale.set(scale, scale, 1);
        this.tmpMat4.compose(this.tmpVec3, this.flatRingQuat, this.tmpScale);
        this.brakeRingMesh.setMatrixAt(brakeCountVisual, this.tmpMat4);
        this.tmpColor.set(isActivelyBraking ? '#ef4444' : '#f97316');
        this.brakeRingMesh.setColorAt(brakeCountVisual, this.tmpColor);

        this.tmpVec3B.set(wx - tx * 0.72, wy + 1.05, wz - tz * 0.72);
        const yaw = Math.atan2(tx, tz);
        this.tmpQuat.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, yaw);
        this.tmpScale.set(0.85 + intensity * 0.4, 1.0, 1.0);
        this.tmpMat4.compose(this.tmpVec3B, this.tmpQuat, this.tmpScale);
        this.brakeBeaconMesh.setMatrixAt(brakeCountVisual, this.tmpMat4);
        this.brakeBeaconMesh.setColorAt(brakeCountVisual, this.tmpColor);

        brakeCountVisual++;
      }

      // Place aimed for: show targetLaneM + short lookahead marker & vector
      if (this.flags.placeAimedFor && spatial && Number.isFinite(spatial.targetLaneM)) {
        const targetLane = spatial.targetLaneM;
        const aimAheadDist = distM + 2.2;
        sim.spline.sampleRoadFrame(aimAheadDist, targetLane, this.tmpFrameB);
        const aimCrownY = sampleRoadCrownElevationOffset(
          targetLane,
          this.tmpProfile.halfWidthM,
          this.tmpProfile.crownHeightM
        );
        const ax = this.tmpFrameB.position.x;
        const ay = this.tmpFrameB.position.y + ROAD_SURFACE_ELEV_M + aimCrownY + 0.045;
        const az = this.tmpFrameB.position.z;

        this.tmpVec3.set(ax, ay, az);
        this.tmpScale.set(1, 1, 1);
        this.tmpMat4.compose(this.tmpVec3, this.flatRingQuat, this.tmpScale);
        this.aimMarkerMesh.setMatrixAt(aimCount, this.tmpMat4);
        aimCount++;

        const pOff = aimLineVerts * 3;
        this.aimLinePositions[pOff] = wx;
        this.aimLinePositions[pOff + 1] = wy + 0.055;
        this.aimLinePositions[pOff + 2] = wz;
        this.aimLinePositions[pOff + 3] = ax;
        this.aimLinePositions[pOff + 4] = ay;
        this.aimLinePositions[pOff + 5] = az;
        aimLineVerts += 2;
      }
    }

    this.modeRingMesh.count = modeRingCount;
    if (modeRingCount > 0) {
      this.modeRingMesh.instanceMatrix.needsUpdate = true;
      if (this.modeRingMesh.instanceColor) this.modeRingMesh.instanceColor.needsUpdate = true;
    }

    this.brakeRingMesh.count = brakeCountVisual;
    this.brakeBeaconMesh.count = brakeCountVisual;
    if (brakeCountVisual > 0) {
      this.brakeRingMesh.instanceMatrix.needsUpdate = true;
      this.brakeBeaconMesh.instanceMatrix.needsUpdate = true;
      if (this.brakeRingMesh.instanceColor) this.brakeRingMesh.instanceColor.needsUpdate = true;
      if (this.brakeBeaconMesh.instanceColor) this.brakeBeaconMesh.instanceColor.needsUpdate = true;
    }

    this.aimMarkerMesh.count = aimCount;
    if (aimCount > 0) {
      this.aimMarkerMesh.instanceMatrix.needsUpdate = true;
    }
    const aimPosAttr = this.aimLines.geometry.getAttribute('position') as THREE.BufferAttribute;
    aimPosAttr.needsUpdate = true;
    this.aimLines.geometry.setDrawRange(0, aimLineVerts);

    // Baseline Ghosts overlay
    const ghosts = sim.ghostRiders;
    let ghostCount = 0;
    if (ghosts && ghosts.length > 0) {
      const gn = Math.min(ghosts.length, MAX_LAB_RIDERS);
      for (let i = 0; i < gn; i++) {
        const gr = ghosts[i];
        const gDist = Number.isFinite(gr.dist3dM) ? gr.dist3dM! : gr.distance;
        const gLane = Number.isFinite(gr.lane3dM) ? gr.lane3dM! : 0;
        sim.spline.sampleRoadFrame(gDist, gLane, this.tmpFrameB);
        sampleRoadProfileAtDistance(gDist, sim.course, this.tmpProfile);
        const gCrown = sampleRoadCrownElevationOffset(
          gLane,
          this.tmpProfile.halfWidthM,
          this.tmpProfile.crownHeightM
        );
        const gx = this.tmpFrameB.position.x;
        const gy = this.tmpFrameB.position.y + ROAD_SURFACE_ELEV_M + gCrown;
        const gz = this.tmpFrameB.position.z;

        this.tmpVec3.set(gx, gy + 0.88, gz);
        this.tmpQuat.identity();
        this.tmpScale.set(1, 1, 1);
        this.tmpMat4.compose(this.tmpVec3, this.tmpQuat, this.tmpScale);
        this.ghostBodyMesh.setMatrixAt(ghostCount, this.tmpMat4);

        this.tmpVec3.set(gx, gy + 0.028, gz);
        this.tmpMat4.compose(this.tmpVec3, this.flatRingQuat, this.tmpScale);
        this.ghostRingMesh.setMatrixAt(ghostCount, this.tmpMat4);
        ghostCount++;
      }
    }
    this.ghostBodyMesh.count = ghostCount;
    this.ghostRingMesh.count = ghostCount;
    if (ghostCount > 0) {
      this.ghostBodyMesh.instanceMatrix.needsUpdate = true;
      this.ghostRingMesh.instanceMatrix.needsUpdate = true;
    }

    // Wheel-followed tether lines
    let tetherVerts = 0;
    if (this.flags.wheelFollowed) {
      for (let i = 0; i < n; i++) {
        const r = riders[i];
        const spatial = this.pelotonRenderer.getRiderSpatialState(r.id);
        const targetId = r.wheelLockLeaderId || spatial?.draftLeaderId || spatial?.passTargetId;
        if (!targetId || targetId === r.id) continue;

        const follower = this.riderPosMap.get(r.id);
        const leader = this.riderPosMap.get(targetId);
        if (!follower || !leader) continue;

        const isPassTarget = !r.wheelLockLeaderId && !spatial?.draftLeaderId && Boolean(spatial?.passTargetId);
        const fx = follower.x + follower.tx * 0.72;
        const fy = follower.y + 0.58;
        const fz = follower.z + follower.tz * 0.72;
        const lx = leader.x - leader.tx * 0.72;
        const ly = leader.y + 0.52;
        const lz = leader.z - leader.tz * 0.72;

        const pOff = tetherVerts * 3;
        this.tetherPositions[pOff] = fx;
        this.tetherPositions[pOff + 1] = fy;
        this.tetherPositions[pOff + 2] = fz;
        this.tetherPositions[pOff + 3] = lx;
        this.tetherPositions[pOff + 4] = ly;
        this.tetherPositions[pOff + 5] = lz;

        if (isPassTarget) {
          this.tetherColors[pOff] = 0.06;
          this.tetherColors[pOff + 1] = 0.78;
          this.tetherColors[pOff + 2] = 0.50;
          this.tetherColors[pOff + 3] = 0.20;
          this.tetherColors[pOff + 4] = 0.95;
          this.tetherColors[pOff + 5] = 0.65;
        } else if (r.wheelLockLeaderId === targetId) {
          this.tetherColors[pOff] = 0.22;
          this.tetherColors[pOff + 1] = 0.80;
          this.tetherColors[pOff + 2] = 0.99;
          this.tetherColors[pOff + 3] = 0.88;
          this.tetherColors[pOff + 4] = 0.96;
          this.tetherColors[pOff + 5] = 1.0;
        } else {
          this.tetherColors[pOff] = 0.22;
          this.tetherColors[pOff + 1] = 0.65;
          this.tetherColors[pOff + 2] = 0.92;
          this.tetherColors[pOff + 3] = 0.55;
          this.tetherColors[pOff + 4] = 0.85;
          this.tetherColors[pOff + 5] = 0.98;
        }
        tetherVerts += 2;
      }
      const posAttr = this.tetherLines.geometry.getAttribute('position') as THREE.BufferAttribute;
      const colAttr = this.tetherLines.geometry.getAttribute('color') as THREE.BufferAttribute;
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
      this.tetherLines.geometry.setDrawRange(0, tetherVerts);
    }

    const invN = n > 0 ? 1 / n : 1;
    const packX = sumX * invN;
    const packY = sumY * invN;
    const packZ = sumZ * invN;

    const fLen = Math.hypot(sumTx, sumTz);
    const packFx = fLen > 1e-4 ? sumTx / fLen : 0;
    const packFz = fLen > 1e-4 ? sumTz / fLen : -1;

    const camDt = Math.max(0.001, Math.min(0.1, realDtSec));
    if (!this.cameraInitialized) {
      this.smoothPackCenter.set(packX, packY, packZ);
      this.smoothPackForward.set(packFx, 0, packFz);
      this.cameraInitialized = true;
    } else if (!this.draggingRider) {
      this.smoothPackCenter.x = THREE.MathUtils.damp(this.smoothPackCenter.x, packX, 7.5, camDt);
      this.smoothPackCenter.y = THREE.MathUtils.damp(this.smoothPackCenter.y, packY, 7.5, camDt);
      this.smoothPackCenter.z = THREE.MathUtils.damp(this.smoothPackCenter.z, packZ, 7.5, camDt);
      this.smoothPackForward.x = THREE.MathUtils.damp(this.smoothPackForward.x, packFx, 4.5, camDt);
      this.smoothPackForward.z = THREE.MathUtils.damp(this.smoothPackForward.z, packFz, 4.5, camDt);
      const nf = Math.hypot(this.smoothPackForward.x, this.smoothPackForward.z);
      if (nf > 1e-4) {
        this.smoothPackForward.x /= nf;
        this.smoothPackForward.z /= nf;
      }
    }

    this.groundMesh.position.x = Math.round(this.smoothPackCenter.x / 10) * 10;
    this.groundMesh.position.y =
      this.smoothPackCenter.y < -0.5 ? this.smoothPackCenter.y - 24 : -0.02;
    this.groundMesh.position.z = Math.round(this.smoothPackCenter.z / 10) * 10;

    this.sunLight.position.set(
      this.smoothPackCenter.x + 36,
      this.smoothPackCenter.y + 62,
      this.smoothPackCenter.z + 28
    );
    this.sunLight.target.position.copy(this.smoothPackCenter);
    this.sunLight.target.updateMatrixWorld();

    if (this.cameraMode === 'overhead') {
      const zScale = this.overheadZoom;
      this.tmpCamTarget.set(
        this.smoothPackCenter.x + this.smoothPackForward.x * 5.0,
        this.smoothPackCenter.y + 0.5,
        this.smoothPackCenter.z + this.smoothPackForward.z * 5.0
      );
      this.tmpCamPos.set(
        this.smoothPackCenter.x - this.smoothPackForward.x * (9.5 * zScale),
        this.smoothPackCenter.y + 27.5 * zScale,
        this.smoothPackCenter.z - this.smoothPackForward.z * (9.5 * zScale)
      );
      this.camera.position.copy(this.tmpCamPos);
      this.camera.lookAt(this.tmpCamTarget);
    } else if (this.cameraMode === 'chase') {
      const zScale = this.chaseZoom;
      this.tmpCamTarget.set(
        this.smoothPackCenter.x + this.smoothPackForward.x * 4.5,
        this.smoothPackCenter.y + 1.15,
        this.smoothPackCenter.z + this.smoothPackForward.z * 4.5
      );
      this.tmpCamPos.set(
        this.smoothPackCenter.x - this.smoothPackForward.x * (14.0 * zScale),
        this.smoothPackCenter.y + 5.8 * zScale,
        this.smoothPackCenter.z - this.smoothPackForward.z * (14.0 * zScale)
      );
      this.camera.position.copy(this.tmpCamPos);
      this.camera.lookAt(this.tmpCamTarget);
    } else {
      this.controls.update();
    }

    this.camera.updateMatrixWorld();
    this.renderer.render(this.scene, this.camera);

    let labelCount = 0;
    const needLabels = this.flags.draft || this.flags.names || this.flags.whatHappened;
    if (needLabels) {
      const rectW = this.container.clientWidth;
      const rectH = this.container.clientHeight;
      for (let i = 0; i < n; i++) {
        const r = riders[i];
        const pos = this.riderPosMap.get(r.id);
        if (!pos) continue;
        const spatial = this.pelotonRenderer.getRiderSpatialState(r.id);
        const callout = this.flags.whatHappened ? sim.getRiderEventCallout(r.id) : null;
        if (!this.flags.draft && !this.flags.names && !callout) continue;

        this.tmpVec3.set(pos.x, pos.y + 1.92, pos.z);
        this.tmpVec3.project(this.camera);

        const inFront = this.tmpVec3.z >= -1 && this.tmpVec3.z <= 1;
        const sx = (this.tmpVec3.x * 0.5 + 0.5) * rectW;
        const sy = (-this.tmpVec3.y * 0.5 + 0.5) * rectH;
        const onScreen = inFront && sx >= -40 && sx <= rectW + 40 && sy >= -20 && sy <= rectH + 20;

        const slot = this.labelPool[labelCount++];
        slot.id = r.id;
        slot.name = r.name;
        slot.shortLabel = formatShortRiderTag(r, i);
        slot.screenX = sx;
        slot.screenY = sy;
        slot.visible = onScreen;
        slot.draftPct = Math.round(Math.max(0, Math.min(99, r.draftBenefit * 100)));
        slot.speedKmh = r.speed * 3.6;
        slot.mode = resolveRiderMode(r, spatial?.passTargetId);
        slot.isBraking = Boolean(r.isBraking) || (r.brakeIntensity ?? 0) > 0.05;
        slot.isBlocked = Boolean(r.isBlockedPowerGoverned);
        slot.isFeatured = sim.featuredRiderId === r.id;
        slot.eventText = callout ? callout.text : null;
        slot.eventColor = callout ? callout.color : '#38bdf8';
      }
    }

    const centerDistM = sim.getPackCenterDistanceM();
    sampleRoadProfileAtDistance(centerDistM, sim.course, this.tmpProfile);
    sim.spline.sampleRoadFrame(centerDistM, 0, this.tmpFrameB);
    const absKappa = Math.abs(this.tmpFrameB.curvature);
    const curveRadiusM = absKappa > 1e-3 ? Math.round(1 / absKappa) : null;

    let minS = Infinity;
    let maxS = -Infinity;
    let minL = Infinity;
    let maxL = -Infinity;
    let abreastSum = 0;
    for (let i = 0; i < n; i++) {
      const ri = riders[i];
      const si = sim.positioning.getRiderSpatialState(ri.id);
      const di = ri.dist3dM ?? ri.distance;
      const li = si ? si.renderLaneM : (ri.lane3dM ?? 0);
      if (di < minS) minS = di;
      if (di > maxS) maxS = di;
      if (li < minL) minL = li;
      if (li > maxL) maxL = li;
      let rowC = 1;
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const dj = riders[j].dist3dM ?? riders[j].distance;
        if (Math.abs(dj - di) < 1.0) rowC++;
      }
      abreastSum += rowC;
    }
    const measSec = Math.max(0.5, sim.elapsedSec - 0.5);
    const swervesPerRiderMin =
      sim.elapsedSec > 0.5 ? (sim.totalLatReversals / Math.max(1, n)) * (60 / measSec) : 0;

    return {
      hud: {
        elapsedSec: sim.elapsedSec,
        avgSpeedKmh: (sumSpeed * invN) * 3.6,
        brakingCount,
        boxedCount,
        avgDraftPct: Math.round((sumDraft * invN) * 100),
        roadWidthM: this.tmpProfile.halfWidthM * 2,
        curveRadiusM,
        touchingFrames: sim.touchingFrames,
        ridersAbreast: n > 0 ? abreastSum / n : 0,
        packLengthM: maxS >= minS ? maxS - minS : 0,
        packWidthM: maxL >= minL ? maxL - minL : 0,
        swervesPerRiderMin,
      },
      labels: this.labelPool,
      labelCount,
    };
  }

  private raycastRoadPlane(clientX: number, clientY: number): THREE.Vector3 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.dragPlane, this.dragHitPoint);
    return hit ? this.dragHitPoint : null;
  }

  private projectWorldToSplineDistLane(
    worldPt: THREE.Vector3,
    hintDistM: number,
    sim: PackLabSimulation
  ): { distM: number; laneM: number } {
    const minD = Math.max(4, hintDistM - 28);
    const maxD = Math.min(sim.course.totalDistanceKm * 1000 - 20, hintDistM + 28);
    let bestD = hintDistM;
    let bestSq = Infinity;

    for (let d = minD; d <= maxD; d += 0.5) {
      sim.spline.sampleRoadFrame(d, 0, this.tmpFrameB);
      const dx = worldPt.x - this.tmpFrameB.position.x;
      const dz = worldPt.z - this.tmpFrameB.position.z;
      const sq = dx * dx + dz * dz;
      if (sq < bestSq) {
        bestSq = sq;
        bestD = d;
      }
    }

    // Fine 0.1m refinement around bestD
    const fineMin = Math.max(4, bestD - 0.6);
    const fineMax = Math.min(sim.course.totalDistanceKm * 1000 - 20, bestD + 0.6);
    for (let d = fineMin; d <= fineMax; d += 0.1) {
      sim.spline.sampleRoadFrame(d, 0, this.tmpFrameB);
      const dx = worldPt.x - this.tmpFrameB.position.x;
      const dz = worldPt.z - this.tmpFrameB.position.z;
      const sq = dx * dx + dz * dz;
      if (sq < bestSq) {
        bestSq = sq;
        bestD = d;
      }
    }

    sim.spline.sampleRoadFrame(bestD, 0, this.tmpFrameB);
    const dx = worldPt.x - this.tmpFrameB.position.x;
    const dz = worldPt.z - this.tmpFrameB.position.z;
    const rawLane = dx * this.tmpFrameB.right.x + dz * this.tmpFrameB.right.z;
    sampleRoadProfileAtDistance(bestD, sim.course, this.tmpProfile);
    const maxLat = Math.max(1.0, this.tmpProfile.halfWidthM - 0.35);
    const clampedLane = Math.max(-maxLat, Math.min(maxLat, rawLane));
    return { distM: bestD, laneM: clampedLane };
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (!this.placeRidersMode || e.button !== 0 || !this.activeSimRef) return;
    const hit = this.raycastRoadPlane(e.clientX, e.clientY);
    if (!hit) return;

    let closestId: string | null = null;
    let closestEntry: { index: number; distM: number; laneM: number } | null = null;
    let bestDistSq = 1.65 * 1.65;

    for (const [id, entry] of this.riderPosMap.entries()) {
      const dx = hit.x - entry.x;
      const dz = hit.z - entry.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        closestId = id;
        closestEntry = entry;
      }
    }

    if (closestId && closestEntry) {
      this.draggingRider = {
        id: closestId,
        index: closestEntry.index,
        distM: closestEntry.distM,
        laneM: closestEntry.laneM,
      };
      this.controls.enabled = false;
      this.renderer.domElement.style.cursor = 'grabbing';
      this.dragCallbacks.onDragStart?.(closestId, closestEntry.index);
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.draggingRider || !this.activeSimRef) return;
    const hit = this.raycastRoadPlane(e.clientX, e.clientY);
    if (!hit) return;
    const proj = this.projectWorldToSplineDistLane(hit, this.draggingRider.distM, this.activeSimRef);
    this.draggingRider.distM = proj.distM;
    this.draggingRider.laneM = proj.laneM;
    this.dragCallbacks.onDragMove?.(
      this.draggingRider.id,
      this.draggingRider.index,
      proj.distM,
      proj.laneM
    );
  };

  private readonly onPointerUp = (): void => {
    if (!this.draggingRider) return;
    const finished = this.draggingRider;
    this.draggingRider = null;
    this.controls.enabled = this.cameraMode === 'free';
    this.renderer.domElement.style.cursor = this.placeRidersMode ? 'grab' : '';
    this.dragCallbacks.onDragEnd?.(finished.id, finished.index, finished.distM, finished.laneM);
  };

  private readonly onWheel = (e: WheelEvent): void => {
    if (this.cameraMode === 'free') return;
    const factor = e.deltaY > 0 ? 1.09 : 0.92;
    if (this.cameraMode === 'overhead') {
      this.overheadZoom = Math.max(0.42, Math.min(2.6, this.overheadZoom * factor));
    } else if (this.cameraMode === 'chase') {
      this.chaseZoom = Math.max(0.55, Math.min(2.4, this.chaseZoom * factor));
    }
  };

  private readonly onContextLost = (e: Event): void => {
    e.preventDefault();
  };

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  private disposeRoadGroup(): void {
    if (!this.roadGroup) return;
    this.scene.remove(this.roadGroup);
    this.roadGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    });
    this.roadGroup = null;
    this.racingLineMesh = null;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('wheel', this.onWheel);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.controls.dispose();
    this.disposeRoadGroup();
    this.pelotonRenderer.dispose();

    this.modeRingMesh.geometry.dispose();
    (this.modeRingMesh.material as THREE.Material).dispose();
    this.brakeRingMesh.geometry.dispose();
    (this.brakeRingMesh.material as THREE.Material).dispose();
    this.brakeBeaconMesh.geometry.dispose();
    (this.brakeBeaconMesh.material as THREE.Material).dispose();
    this.tetherLines.geometry.dispose();
    (this.tetherLines.material as THREE.Material).dispose();
    this.aimMarkerMesh.geometry.dispose();
    (this.aimMarkerMesh.material as THREE.Material).dispose();
    this.aimLines.geometry.dispose();
    (this.aimLines.material as THREE.Material).dispose();
    this.ghostBodyMesh.geometry.dispose();
    (this.ghostBodyMesh.material as THREE.Material).dispose();
    this.ghostRingMesh.geometry.dispose();
    (this.ghostRingMesh.material as THREE.Material).dispose();

    this.groundMesh.geometry.dispose();
    (this.groundMesh.material as THREE.Material).dispose();
    this.groundTex.dispose();
    this.skyTex.dispose();
    this.envRT.dispose();
    this.pmremGenerator.dispose();

    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
