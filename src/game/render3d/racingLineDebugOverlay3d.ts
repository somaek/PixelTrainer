/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { CourseRoute, RiderState } from '../types.ts';
import {
  CourseSpline3D,
  createRoadFrame3D,
} from './courseSpline3d.ts';
import {
  createRoadProfileSample3D,
  sampleRoadCrownElevationOffset,
  sampleRoadProfileAtDistance,
  type RoadProfileSample3D,
} from './roadMeshBuilder.ts';
import type { PackRiderSpatialState } from './packPositioning3d.ts';

/**
 * 0 = OFF (completely skipped, zero per-frame work)
 * 1 = RIBBON + TRACKING (`dFast` curvature-tinted ribbon, `dShort` hairline, rider markers)
 * 2 = RIBBON + CORRIDOR EDGES (adds faint dashed `[lMin, lMax]` usable solver bounds)
 */
export type RacingLineDebugMode = 0 | 1 | 2;

export interface RacingLineDebugTelemetry {
  mode: RacingLineDebugMode;
  riderLabel: string;
  stationM: number;
  dFastM: number;
  dShortM: number;
  idealOffM: number;
  targetLaneM: number;
  laneM: number;
  renderLaneM: number;
  blendLambda: number;
  reasonTag: string;
  roadCurvRadPerM: number;
  pathCurvRadPerM: number;
}

export interface RiderVisualCurvReadout {
  smoothPathCurvRadPerM: number;
  smoothLaneM: number;
  smoothDistM: number;
}

export interface RacingLineDebugRiderLookup {
  getRiderSpatialState(riderId: string): Readonly<PackRiderSpatialState> | undefined;
  getRiderVisualState(riderId: string): Readonly<RiderVisualCurvReadout> | undefined;
}

const WINDOW_BACK_M = 30;
const WINDOW_AHEAD_M = 250;
const SAMPLE_STEP_M = 2;
const SAMPLE_COUNT = (WINDOW_BACK_M + WINDOW_AHEAD_M) / SAMPLE_STEP_M + 1; // 141 stations
const SEGMENT_COUNT = SAMPLE_COUNT - 1; // 140 segments
const DASH_SEGMENTS_PER_EDGE = Math.ceil(SEGMENT_COUNT / 2); // 70 dashed segments per edge
const EDGE_SEGMENT_TOTAL = DASH_SEGMENTS_PER_EDGE * 2; // 140 dashed segments total (left + right)
const RIBBON_HALF_WIDTH_M = 0.18;
const SOLVER_EDGE_MARGIN_M = 0.60;
const RIBBON_LIFT_M = 0.08;
const DSHORT_LIFT_M = 0.095;
const EDGE_LIFT_M = 0.085;
const MARKER_LINE_LIFT_M = 0.105;
const TARGET_DISC_LIFT_M = 0.115;
const RENDER_DISC_LIFT_M = 0.125;
const MARKER_DISC_RADIUS_M = 0.19;
const MAX_TRACKED_MARKERS = 2; // Focused rider + front pack leader

const UP_Y = new THREE.Vector3(0, 1, 0);

// Zero-GC color ramp helper: cyan -> emerald -> amber -> red by |κ_ideal|
function writeCurvatureColor(absK: number, out: Float32Array, offset: number): void {
  // |κ| <= 0.002: cyan (0.13, 0.83, 0.93)
  // |κ| = 0.008:  emerald (0.20, 0.87, 0.56)
  // |κ| = 0.020:  amber (0.98, 0.75, 0.14)
  // |κ| >= 0.035: red (0.96, 0.25, 0.37)
  let r: number;
  let g: number;
  let b: number;
  if (absK <= 0.002) {
    r = 0.13;
    g = 0.83;
    b = 0.93;
  } else if (absK <= 0.008) {
    const t = (absK - 0.002) / 0.006;
    r = 0.13 + (0.20 - 0.13) * t;
    g = 0.83 + (0.87 - 0.83) * t;
    b = 0.93 + (0.56 - 0.93) * t;
  } else if (absK <= 0.020) {
    const t = (absK - 0.008) / 0.012;
    r = 0.20 + (0.98 - 0.20) * t;
    g = 0.87 + (0.75 - 0.87) * t;
    b = 0.56 + (0.14 - 0.56) * t;
  } else if (absK <= 0.035) {
    const t = (absK - 0.020) / 0.015;
    r = 0.98 + (0.96 - 0.98) * t;
    g = 0.75 + (0.25 - 0.75) * t;
    b = 0.14 + (0.37 - 0.14) * t;
  } else {
    r = 0.96;
    g = 0.25;
    b = 0.37;
  }
  out[offset] = r;
  out[offset + 1] = g;
  out[offset + 2] = b;
}

/**
 * Zero-GC 3D diagnostic overlay for distinguishing RacingLineSolver geometry
 * issues from PackPositioning3D / rider-tracking lag during live rides.
 *
 * Preallocates 7 fixed typed-array buffers once at construction time:
 * 1. dFastPositions (Float32Array)
 * 2. dFastColors (Float32Array)
 * 3. dFastIndices (Uint16Array)
 * 4. dShortPositions (Float32Array)
 * 5. edgePositions (Float32Array)
 * 6. markerLinePositions (Float32Array)
 * 7. markerLineColors (Float32Array)
 *
 * Performs zero work and zero allocations when mode === 0 (OFF).
 */
export class RacingLineDebugOverlay3D {
  public readonly root: THREE.Group;

  private mode: RacingLineDebugMode = 0;

  // Fixed preallocated typed-array buffers (7 total, reused every frame while active)
  private readonly dFastPositions: Float32Array;
  private readonly dFastColors: Float32Array;
  private readonly dFastIndices: Uint16Array;
  private readonly dShortPositions: Float32Array;
  private readonly edgePositions: Float32Array;
  private readonly markerLinePositions: Float32Array;
  private readonly markerLineColors: Float32Array;

  private readonly dFastAttrPos: THREE.BufferAttribute;
  private readonly dFastAttrCol: THREE.BufferAttribute;
  private readonly dShortAttrPos: THREE.BufferAttribute;
  private readonly edgeAttrPos: THREE.BufferAttribute;
  private readonly markerLineAttrPos: THREE.BufferAttribute;

  private readonly dFastGeometry: THREE.BufferGeometry;
  private readonly dFastMaterial: THREE.MeshBasicMaterial;
  private readonly dFastMesh: THREE.Mesh;

  private readonly dShortGeometry: THREE.BufferGeometry;
  private readonly dShortMaterial: THREE.LineBasicMaterial;
  private readonly dShortLine: THREE.Line;

  private readonly edgeGeometry: THREE.BufferGeometry;
  private readonly edgeMaterial: THREE.LineBasicMaterial;
  private readonly edgeLines: THREE.LineSegments;

  private readonly markerLineGeometry: THREE.BufferGeometry;
  private readonly markerLineMaterial: THREE.LineBasicMaterial;
  private readonly markerLines: THREE.LineSegments;

  private readonly markerDiscGeometry: THREE.CircleGeometry;
  private readonly targetDiscMaterial: THREE.MeshBasicMaterial;
  private readonly renderDiscMaterial: THREE.MeshBasicMaterial;
  private readonly targetDiscMeshes: THREE.Mesh[];
  private readonly renderDiscMeshes: THREE.Mesh[];

  // Reusable zero-GC math & sampling scratch
  private readonly tmpFrame = createRoadFrame3D();
  private readonly tmpProfile: RoadProfileSample3D = createRoadProfileSample3D();
  private readonly tmpNormal = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();

  private readonly telemetry: RacingLineDebugTelemetry = {
    mode: 0,
    riderLabel: '',
    stationM: 0,
    dFastM: 0,
    dShortM: 0,
    idealOffM: 0,
    targetLaneM: 0,
    laneM: 0,
    renderLaneM: 0,
    blendLambda: 0,
    reasonTag: 'RIBBON',
    roadCurvRadPerM: 0,
    pathCurvRadPerM: 0,
  };

  constructor(roadSurfaceElevM: number) {
    this.root = new THREE.Group();
    this.root.name = 'racingLineDebugOverlay3D';
    this.root.position.y = roadSurfaceElevM;
    this.root.visible = false;

    // 1. Primary `dFast` ribbon (2 vertices per station, 2 triangles per segment)
    this.dFastPositions = new Float32Array(SAMPLE_COUNT * 2 * 3);
    this.dFastColors = new Float32Array(SAMPLE_COUNT * 2 * 3);
    this.dFastIndices = new Uint16Array(SEGMENT_COUNT * 6);
    for (let s = 0; s < SEGMENT_COUNT; s++) {
      const v0 = s * 2;
      const v1 = v0 + 1;
      const v2 = v0 + 2;
      const v3 = v0 + 3;
      const idx = s * 6;
      this.dFastIndices[idx] = v0;
      this.dFastIndices[idx + 1] = v2;
      this.dFastIndices[idx + 2] = v1;
      this.dFastIndices[idx + 3] = v1;
      this.dFastIndices[idx + 4] = v2;
      this.dFastIndices[idx + 5] = v3;
    }

    this.dFastAttrPos = new THREE.BufferAttribute(this.dFastPositions, 3);
    this.dFastAttrPos.setUsage(THREE.DynamicDrawUsage);
    this.dFastAttrCol = new THREE.BufferAttribute(this.dFastColors, 3);
    this.dFastAttrCol.setUsage(THREE.DynamicDrawUsage);

    this.dFastGeometry = new THREE.BufferGeometry();
    this.dFastGeometry.setAttribute('position', this.dFastAttrPos);
    this.dFastGeometry.setAttribute('color', this.dFastAttrCol);
    this.dFastGeometry.setIndex(new THREE.BufferAttribute(this.dFastIndices, 1));

    this.dFastMaterial = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      toneMapped: false,
    });
    this.dFastMesh = new THREE.Mesh(this.dFastGeometry, this.dFastMaterial);
    this.dFastMesh.name = 'racingLineDFastRibbon';
    this.dFastMesh.frustumCulled = false;
    this.dFastMesh.renderOrder = 14;
    this.root.add(this.dFastMesh);

    // 2. Secondary `dShort` thin magenta line
    this.dShortPositions = new Float32Array(SAMPLE_COUNT * 3);
    this.dShortAttrPos = new THREE.BufferAttribute(this.dShortPositions, 3);
    this.dShortAttrPos.setUsage(THREE.DynamicDrawUsage);

    this.dShortGeometry = new THREE.BufferGeometry();
    this.dShortGeometry.setAttribute('position', this.dShortAttrPos);

    this.dShortMaterial = new THREE.LineBasicMaterial({
      color: 0xe879f9,
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      toneMapped: false,
    });
    this.dShortLine = new THREE.Line(this.dShortGeometry, this.dShortMaterial);
    this.dShortLine.name = 'racingLineDShortLine';
    this.dShortLine.frustumCulled = false;
    this.dShortLine.renderOrder = 15;
    this.root.add(this.dShortLine);

    // 3. Faint dashed usable corridor edges `[lMin, lMax]` (shown only in mode 2)
    this.edgePositions = new Float32Array(EDGE_SEGMENT_TOTAL * 2 * 3);
    this.edgeAttrPos = new THREE.BufferAttribute(this.edgePositions, 3);
    this.edgeAttrPos.setUsage(THREE.DynamicDrawUsage);

    this.edgeGeometry = new THREE.BufferGeometry();
    this.edgeGeometry.setAttribute('position', this.edgeAttrPos);

    this.edgeMaterial = new THREE.LineBasicMaterial({
      color: 0xcbd5e1,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      toneMapped: false,
    });
    this.edgeLines = new THREE.LineSegments(this.edgeGeometry, this.edgeMaterial);
    this.edgeLines.name = 'racingLineCorridorEdges';
    this.edgeLines.frustumCulled = false;
    this.edgeLines.visible = false;
    this.edgeLines.renderOrder = 13;
    this.root.add(this.edgeLines);

    // 4. Transverse error bars connecting renderLaneM -> idealLineOffsetM for focused + leader
    this.markerLinePositions = new Float32Array(MAX_TRACKED_MARKERS * 2 * 3);
    this.markerLineColors = new Float32Array(MAX_TRACKED_MARKERS * 2 * 3);
    // Marker 0 (focused rider): crisp amber-white error bar
    this.markerLineColors[0] = 0.98;
    this.markerLineColors[1] = 0.80;
    this.markerLineColors[2] = 0.08;
    this.markerLineColors[3] = 0.13;
    this.markerLineColors[4] = 0.83;
    this.markerLineColors[5] = 0.93;
    // Marker 1 (front leader): bright coral-cyan error bar
    this.markerLineColors[6] = 1.0;
    this.markerLineColors[7] = 0.48;
    this.markerLineColors[8] = 0.48;
    this.markerLineColors[9] = 0.13;
    this.markerLineColors[10] = 0.83;
    this.markerLineColors[11] = 0.93;

    this.markerLineAttrPos = new THREE.BufferAttribute(this.markerLinePositions, 3);
    this.markerLineAttrPos.setUsage(THREE.DynamicDrawUsage);

    this.markerLineGeometry = new THREE.BufferGeometry();
    this.markerLineGeometry.setAttribute('position', this.markerLineAttrPos);
    this.markerLineGeometry.setAttribute(
      'color',
      new THREE.BufferAttribute(this.markerLineColors, 3)
    );

    this.markerLineMaterial = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      toneMapped: false,
    });
    this.markerLines = new THREE.LineSegments(this.markerLineGeometry, this.markerLineMaterial);
    this.markerLines.name = 'racingLineTrackingErrorLines';
    this.markerLines.frustumCulled = false;
    this.markerLines.renderOrder = 16;
    this.root.add(this.markerLines);

    // Flat ground marker discs for targetLaneM (yellow) & renderLaneM (white)
    this.markerDiscGeometry = new THREE.CircleGeometry(MARKER_DISC_RADIUS_M, 14);
    this.markerDiscGeometry.rotateX(-Math.PI * 0.5);

    this.targetDiscMaterial = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      toneMapped: false,
    });
    this.renderDiscMaterial = new THREE.MeshBasicMaterial({
      color: 0xf8fafc,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      toneMapped: false,
    });

    this.targetDiscMeshes = [];
    this.renderDiscMeshes = [];
    for (let i = 0; i < MAX_TRACKED_MARKERS; i++) {
      const tMesh = new THREE.Mesh(this.markerDiscGeometry, this.targetDiscMaterial);
      tMesh.frustumCulled = false;
      tMesh.visible = false;
      tMesh.renderOrder = 17;
      tMesh.name = `racingLineTargetDisc_${i}`;
      this.targetDiscMeshes.push(tMesh);
      this.root.add(tMesh);

      const rMesh = new THREE.Mesh(this.markerDiscGeometry, this.renderDiscMaterial);
      rMesh.frustumCulled = false;
      rMesh.visible = false;
      rMesh.renderOrder = 18;
      rMesh.scale.setScalar(0.72);
      rMesh.name = `racingLineRenderDisc_${i}`;
      this.renderDiscMeshes.push(rMesh);
      this.root.add(rMesh);
    }
  }

  public getMode(): RacingLineDebugMode {
    return this.mode;
  }

  public setMode(mode: RacingLineDebugMode): void {
    const next: RacingLineDebugMode = mode === 1 ? 1 : mode === 2 ? 2 : 0;
    this.mode = next;
    this.telemetry.mode = next;
    this.root.visible = next !== 0;
    this.edgeLines.visible = next === 2;
  }

  public cycleMode(): RacingLineDebugMode {
    const next: RacingLineDebugMode =
      this.mode === 0 ? 1 : this.mode === 1 ? 2 : 0;
    this.setMode(next);
    return next;
  }

  public getTelemetry(): Readonly<RacingLineDebugTelemetry> {
    return this.telemetry;
  }

  /**
   * Updates the rolling -30 m .. +250 m window and rider tracking markers.
   * Returns immediately with zero work when mode === 0.
   */
  public update(
    anchorDistM: number,
    spline: CourseSpline3D | null,
    course: CourseRoute | null,
    riders: readonly RiderState[],
    focusedRider: RiderState | null,
    riderLookup: RacingLineDebugRiderLookup
  ): void {
    if (this.mode === 0 || !spline) {
      if (this.root.visible) this.root.visible = false;
      return;
    }
    if (!this.root.visible) this.root.visible = true;

    const lut = spline.getRacingLineLUT();
    const maxLutIdx = lut.sampleCount - 1;
    if (maxLutIdx <= 0) {
      this.dFastGeometry.setDrawRange(0, 0);
      this.dShortGeometry.setDrawRange(0, 0);
      this.edgeGeometry.setDrawRange(0, 0);
      this.markerLineGeometry.setDrawRange(0, 0);
      return;
    }

    const baseDistM = Math.floor(anchorDistM / SAMPLE_STEP_M) * SAMPLE_STEP_M - WINDOW_BACK_M;
    const minDistM = spline.minDistM;
    const invDs = 1 / Math.max(1e-4, lut.ds);
    const f = this.tmpFrame;
    const prof = this.tmpProfile;
    const showEdges = this.mode === 2;

    let edgeWriteVert = 0;

    for (let i = 0; i < SAMPLE_COUNT; i++) {
      const distM = baseDistM + i * SAMPLE_STEP_M;
      const wrapped = spline.wrapCourseDistance(distM);
      const fIdx = (wrapped - minDistM) * invDs;
      const i0 = fIdx <= 0 ? 0 : fIdx >= maxLutIdx ? maxLutIdx : Math.floor(fIdx);
      const i1 = i0 < maxLutIdx ? i0 + 1 : maxLutIdx;
      const t = fIdx <= 0 ? 0 : fIdx >= maxLutIdx ? 0 : fIdx - i0;
      const invT = 1 - t;

      const dFast = lut.dFast[i0] * invT + lut.dFast[i1] * t;
      const dShort = lut.dShort[i0] * invT + lut.dShort[i1] * t;
      const kFast = lut.kappaFast[i0] * invT + lut.kappaFast[i1] * t;
      const absKFast = Math.abs(kFast);

      spline.sampleRoadFrame(wrapped, 0, f);
      sampleRoadProfileAtDistance(wrapped, course, prof);
      const px = f.position.x;
      const py = f.position.y;
      const pz = f.position.z;
      const rx = f.right.x;
      const ry = f.right.y;
      const rz = f.right.z;
      const ux = f.up.x;
      const uy = f.up.y;
      const uz = f.up.z;

      // Primary `dFast` ribbon vertices
      const crownFast = sampleRoadCrownElevationOffset(dFast, prof.halfWidthM, prof.crownHeightM);
      const liftFast = crownFast + RIBBON_LIFT_M;
      const dFastL = dFast - RIBBON_HALF_WIDTH_M;
      const dFastR = dFast + RIBBON_HALF_WIDTH_M;
      const vBase = i * 6;

      this.dFastPositions[vBase] = px + rx * dFastL + ux * liftFast;
      this.dFastPositions[vBase + 1] = py + ry * dFastL + uy * liftFast;
      this.dFastPositions[vBase + 2] = pz + rz * dFastL + uz * liftFast;
      this.dFastPositions[vBase + 3] = px + rx * dFastR + ux * liftFast;
      this.dFastPositions[vBase + 4] = py + ry * dFastR + uy * liftFast;
      this.dFastPositions[vBase + 5] = pz + rz * dFastR + uz * liftFast;

      writeCurvatureColor(absKFast, this.dFastColors, vBase);
      this.dFastColors[vBase + 3] = this.dFastColors[vBase];
      this.dFastColors[vBase + 4] = this.dFastColors[vBase + 1];
      this.dFastColors[vBase + 5] = this.dFastColors[vBase + 2];

      // Secondary `dShort` thin magenta line
      const crownShort = sampleRoadCrownElevationOffset(dShort, prof.halfWidthM, prof.crownHeightM);
      const liftShort = crownShort + DSHORT_LIFT_M;
      const sBase = i * 3;
      this.dShortPositions[sBase] = px + rx * dShort + ux * liftShort;
      this.dShortPositions[sBase + 1] = py + ry * dShort + uy * liftShort;
      this.dShortPositions[sBase + 2] = pz + rz * dShort + uz * liftShort;

      // Usable corridor bounds `[lMin, lMax]` (mode 2 only, alternating dashed segments)
      if (showEdges && i < SEGMENT_COUNT && (i & 1) === 0) {
        const lMin0 = -(lut.halfWidthL[i0] * invT + lut.halfWidthL[i1] * t) + SOLVER_EDGE_MARGIN_M;
        const lMax0 = (lut.halfWidthR[i0] * invT + lut.halfWidthR[i1] * t) - SOLVER_EDGE_MARGIN_M;
        const liftEdgeL0 = sampleRoadCrownElevationOffset(lMin0, prof.halfWidthM, prof.crownHeightM) + EDGE_LIFT_M;
        const liftEdgeR0 = sampleRoadCrownElevationOffset(lMax0, prof.halfWidthM, prof.crownHeightM) + EDGE_LIFT_M;

        const nextWrapped = spline.wrapCourseDistance(distM + SAMPLE_STEP_M);
        const nfIdx = (nextWrapped - minDistM) * invDs;
        const ni0 = nfIdx <= 0 ? 0 : nfIdx >= maxLutIdx ? maxLutIdx : Math.floor(nfIdx);
        const ni1 = ni0 < maxLutIdx ? ni0 + 1 : maxLutIdx;
        const nt = nfIdx <= 0 ? 0 : nfIdx >= maxLutIdx ? 0 : nfIdx - ni0;
        const nInvT = 1 - nt;

        const lMin1 = -(lut.halfWidthL[ni0] * nInvT + lut.halfWidthL[ni1] * nt) + SOLVER_EDGE_MARGIN_M;
        const lMax1 = (lut.halfWidthR[ni0] * nInvT + lut.halfWidthR[ni1] * nt) - SOLVER_EDGE_MARGIN_M;

        const eLeft = edgeWriteVert * 3;
        this.edgePositions[eLeft] = px + rx * lMin0 + ux * liftEdgeL0;
        this.edgePositions[eLeft + 1] = py + ry * lMin0 + uy * liftEdgeL0;
        this.edgePositions[eLeft + 2] = pz + rz * lMin0 + uz * liftEdgeL0;

        const eRight = eLeft + 6;
        this.edgePositions[eRight] = px + rx * lMax0 + ux * liftEdgeR0;
        this.edgePositions[eRight + 1] = py + ry * lMax0 + uy * liftEdgeR0;
        this.edgePositions[eRight + 2] = pz + rz * lMax0 + uz * liftEdgeR0;

        spline.sampleRoadFrame(nextWrapped, 0, f);
        const liftEdgeL1 = sampleRoadCrownElevationOffset(lMin1, prof.halfWidthM, prof.crownHeightM) + EDGE_LIFT_M;
        const liftEdgeR1 = sampleRoadCrownElevationOffset(lMax1, prof.halfWidthM, prof.crownHeightM) + EDGE_LIFT_M;

        this.edgePositions[eLeft + 3] = f.position.x + f.right.x * lMin1 + f.up.x * liftEdgeL1;
        this.edgePositions[eLeft + 4] = f.position.y + f.right.y * lMin1 + f.up.y * liftEdgeL1;
        this.edgePositions[eLeft + 5] = f.position.z + f.right.z * lMin1 + f.up.z * liftEdgeL1;

        this.edgePositions[eRight + 3] = f.position.x + f.right.x * lMax1 + f.up.x * liftEdgeR1;
        this.edgePositions[eRight + 4] = f.position.y + f.right.y * lMax1 + f.up.y * liftEdgeR1;
        this.edgePositions[eRight + 5] = f.position.z + f.right.z * lMax1 + f.up.z * liftEdgeR1;

        edgeWriteVert += 4;
      }
    }

    this.dFastGeometry.setDrawRange(0, SEGMENT_COUNT * 6);
    this.dFastAttrPos.needsUpdate = true;
    this.dFastAttrCol.needsUpdate = true;

    this.dShortGeometry.setDrawRange(0, SAMPLE_COUNT);
    this.dShortAttrPos.needsUpdate = true;

    if (showEdges) {
      this.edgeGeometry.setDrawRange(0, edgeWriteVert);
      this.edgeAttrPos.needsUpdate = true;
      this.edgeLines.visible = true;
    } else {
      this.edgeLines.visible = false;
    }

    // Track focused rider + front pack leader (without array allocations)
    let frontLeader: RiderState | null = null;
    let bestDist = -Infinity;
    for (let i = 0; i < riders.length; i++) {
      const r = riders[i];
      if (r.hasFinished) continue;
      const d = Number.isFinite(r.distance) ? r.distance : 0;
      if (d > bestDist) {
        bestDist = d;
        frontLeader = r;
      }
    }

    let trackedCount = 0;
    let primaryTelemetryRider: RiderState | null = null;

    if (focusedRider && !focusedRider.hasFinished) {
      trackedCount = this.writeRiderMarker(
        trackedCount,
        focusedRider,
        spline,
        course,
        riderLookup
      );
      primaryTelemetryRider = focusedRider;
    }
    if (
      frontLeader &&
      (!focusedRider || frontLeader.id !== focusedRider.id) &&
      trackedCount < MAX_TRACKED_MARKERS
    ) {
      trackedCount = this.writeRiderMarker(
        trackedCount,
        frontLeader,
        spline,
        course,
        riderLookup
      );
      if (!primaryTelemetryRider) {
        primaryTelemetryRider = frontLeader;
      }
    }

    for (let i = trackedCount; i < MAX_TRACKED_MARKERS; i++) {
      this.targetDiscMeshes[i].visible = false;
      this.renderDiscMeshes[i].visible = false;
    }
    this.markerLineGeometry.setDrawRange(0, trackedCount * 2);
    if (trackedCount > 0) {
      this.markerLineAttrPos.needsUpdate = true;
    }

    if (primaryTelemetryRider) {
      const riderKey = primaryTelemetryRider.id || primaryTelemetryRider.name || '';
      const spatial = riderLookup.getRiderSpatialState(riderKey);
      const visual = riderLookup.getRiderVisualState(riderKey);
      const distM = spatial
        ? spatial.smoothBaseDistM
        : Number.isFinite(primaryTelemetryRider.distance)
        ? primaryTelemetryRider.distance
        : 0;
      const idealOffM = spatial
        ? spatial.idealLineOffsetNowM
        : spline.sampleIdealLateralOffset(distM);
      const targetLaneM = spatial
        ? spatial.targetLaneM
        : Number.isFinite(primaryTelemetryRider.lane3dM)
        ? (primaryTelemetryRider.lane3dM as number)
        : 0;
      const laneM = spatial ? spatial.laneM : targetLaneM;
      const renderLaneM = spatial
        ? spatial.renderLaneM
        : visual
        ? visual.smoothLaneM
        : targetLaneM;
      const roadCurv = spline.sampleRoadCurvature(distM);
      const pathCurv = roadCurv + (visual ? visual.smoothPathCurvRadPerM : 0);

      const tWrapped = spline.wrapCourseDistance(distM);
      const tfIdx = (tWrapped - minDistM) * invDs;
      const ti0 = tfIdx <= 0 ? 0 : tfIdx >= maxLutIdx ? maxLutIdx : Math.floor(tfIdx);
      const ti1 = ti0 < maxLutIdx ? ti0 + 1 : maxLutIdx;
      const tt = tfIdx <= 0 ? 0 : tfIdx >= maxLutIdx ? 0 : tfIdx - ti0;
      const tInvT = 1 - tt;
      const dFastAtRider = lut.dFast[ti0] * tInvT + lut.dFast[ti1] * tt;
      const dShortAtRider = lut.dShort[ti0] * tInvT + lut.dShort[ti1] * tt;

      this.telemetry.mode = this.mode;
      this.telemetry.riderLabel = primaryTelemetryRider.isPlayer
        ? 'PLAYER'
        : primaryTelemetryRider === frontLeader
        ? 'LEADER'
        : primaryTelemetryRider.name || 'RIDER';
      this.telemetry.stationM = distM;
      this.telemetry.dFastM = dFastAtRider;
      this.telemetry.dShortM = dShortAtRider;
      this.telemetry.idealOffM = idealOffM;
      this.telemetry.targetLaneM = targetLaneM;
      this.telemetry.laneM = laneM;
      this.telemetry.renderLaneM = renderLaneM;
      this.telemetry.blendLambda = spatial ? spatial.racingLineBlendLambda : 1;
      this.telemetry.reasonTag = spatial ? spatial.reasonTag : 'NONE';
      this.telemetry.roadCurvRadPerM = roadCurv;
      this.telemetry.pathCurvRadPerM = pathCurv;
    } else {
      const aWrapped = spline.wrapCourseDistance(anchorDistM);
      const afIdx = (aWrapped - minDistM) * invDs;
      const ai0 = afIdx <= 0 ? 0 : afIdx >= maxLutIdx ? maxLutIdx : Math.floor(afIdx);
      const ai1 = ai0 < maxLutIdx ? ai0 + 1 : maxLutIdx;
      const at = afIdx <= 0 ? 0 : afIdx >= maxLutIdx ? 0 : afIdx - ai0;
      const aInvT = 1 - at;

      this.telemetry.mode = this.mode;
      this.telemetry.riderLabel = 'NONE';
      this.telemetry.stationM = anchorDistM;
      this.telemetry.dFastM = lut.dFast[ai0] * aInvT + lut.dFast[ai1] * at;
      this.telemetry.dShortM = lut.dShort[ai0] * aInvT + lut.dShort[ai1] * at;
      this.telemetry.idealOffM = spline.sampleIdealLateralOffset(anchorDistM);
      this.telemetry.targetLaneM = 0;
      this.telemetry.laneM = 0;
      this.telemetry.renderLaneM = 0;
      this.telemetry.blendLambda = 1;
      this.telemetry.reasonTag = 'NONE';
      this.telemetry.roadCurvRadPerM = spline.sampleRoadCurvature(anchorDistM);
      this.telemetry.pathCurvRadPerM = this.telemetry.roadCurvRadPerM;
    }
  }

  private writeRiderMarker(
    slot: number,
    rider: RiderState,
    spline: CourseSpline3D,
    course: CourseRoute | null,
    riderLookup: RacingLineDebugRiderLookup
  ): number {
    if (slot >= MAX_TRACKED_MARKERS) return slot;
    const riderKey = rider.id || rider.name || '';
    const spatial = riderLookup.getRiderSpatialState(riderKey);
    const visual = riderLookup.getRiderVisualState(riderKey);

    const distM = spatial
      ? spatial.placement.visualDistM
      : Number.isFinite(rider.dist3dM)
      ? (rider.dist3dM as number)
      : Number.isFinite(rider.distance)
      ? rider.distance
      : 0;
    const idealOffM = spatial
      ? spatial.idealLineOffsetNowM
      : spline.sampleIdealLateralOffset(distM);
    const targetLaneM = spatial
      ? spatial.targetLaneM
      : Number.isFinite(rider.lane3dM)
      ? (rider.lane3dM as number)
      : 0;
    const renderLaneM = spatial
      ? spatial.renderLaneM
      : visual
      ? visual.smoothLaneM
      : targetLaneM;

    const f = this.tmpFrame;
    const prof = this.tmpProfile;
    spline.sampleRoadFrame(distM, 0, f);
    sampleRoadProfileAtDistance(distM, course, prof);

    const px = f.position.x;
    const py = f.position.y;
    const pz = f.position.z;
    const rx = f.right.x;
    const ry = f.right.y;
    const rz = f.right.z;
    const ux = f.up.x;
    const uy = f.up.y;
    const uz = f.up.z;

    this.tmpNormal.set(ux, uy, uz);
    if (this.tmpNormal.lengthSq() > 1e-6) {
      this.tmpNormal.normalize();
      this.tmpQuat.setFromUnitVectors(UP_Y, this.tmpNormal);
    } else {
      this.tmpQuat.identity();
    }

    const targetLift =
      sampleRoadCrownElevationOffset(targetLaneM, prof.halfWidthM, prof.crownHeightM) +
      TARGET_DISC_LIFT_M;
    const renderLift =
      sampleRoadCrownElevationOffset(renderLaneM, prof.halfWidthM, prof.crownHeightM) +
      RENDER_DISC_LIFT_M;
    const idealLift =
      sampleRoadCrownElevationOffset(idealOffM, prof.halfWidthM, prof.crownHeightM) +
      MARKER_LINE_LIFT_M;
    const renderLineLift =
      sampleRoadCrownElevationOffset(renderLaneM, prof.halfWidthM, prof.crownHeightM) +
      MARKER_LINE_LIFT_M;

    const tDisc = this.targetDiscMeshes[slot];
    tDisc.position.set(
      px + rx * targetLaneM + ux * targetLift,
      py + ry * targetLaneM + uy * targetLift,
      pz + rz * targetLaneM + uz * targetLift
    );
    tDisc.quaternion.copy(this.tmpQuat);
    tDisc.visible = true;

    const rDisc = this.renderDiscMeshes[slot];
    rDisc.position.set(
      px + rx * renderLaneM + ux * renderLift,
      py + ry * renderLaneM + uy * renderLift,
      pz + rz * renderLaneM + uz * renderLift
    );
    rDisc.quaternion.copy(this.tmpQuat);
    rDisc.visible = true;

    const lOff = slot * 6;
    this.markerLinePositions[lOff] = px + rx * renderLaneM + ux * renderLineLift;
    this.markerLinePositions[lOff + 1] = py + ry * renderLaneM + uy * renderLineLift;
    this.markerLinePositions[lOff + 2] = pz + rz * renderLaneM + uz * renderLineLift;
    this.markerLinePositions[lOff + 3] = px + rx * idealOffM + ux * idealLift;
    this.markerLinePositions[lOff + 4] = py + ry * idealOffM + uy * idealLift;
    this.markerLinePositions[lOff + 5] = pz + rz * idealOffM + uz * idealLift;

    return slot + 1;
  }

  public dispose(): void {
    this.dFastGeometry.dispose();
    this.dFastMaterial.dispose();
    this.dShortGeometry.dispose();
    this.dShortMaterial.dispose();
    this.edgeGeometry.dispose();
    this.edgeMaterial.dispose();
    this.markerLineGeometry.dispose();
    this.markerLineMaterial.dispose();
    this.markerDiscGeometry.dispose();
    this.targetDiscMaterial.dispose();
    this.renderDiscMaterial.dispose();
  }
}
