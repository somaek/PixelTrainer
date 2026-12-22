/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * World Engine V2 roadside furniture builder:
 *  - Metallic corrugated W-beam guardrails merged into 1 indexed BufferGeometry
 *  - Instanced galvanized steel I-beam posts + spacer blocks (1 InstancedMesh)
 *  - Instanced European-style switchback chevron turn signs (2 InstancedMeshes:
 *    leftChevrons and rightChevrons, never using negative scale mirroring)
 *
 * Total draw-call budget: <= 4 draw calls.
 * All detection and geometry construction helpers are pure and DOM-free so they
 * can be verified directly under Node unit tests.
 */

import * as THREE from 'three';
import {
  createRoadFrame3D,
  createSwitchbackSideSample3D,
  type CourseSpline3D,
} from '../game/render3d/courseSpline3d.ts';
import type { GraphicsPresetTier } from '../game/render3d/graphicsPresets.ts';
import {
  RETAINING_WALL_PARAPET_WIDTH_M,
  RETAINING_WALL_SHOULDER_OFFSET_M,
  ROAD_SURFACE_ELEV_M,
  createRoadProfileSample3D,
  sampleRoadProfileAtDistance,
} from '../game/render3d/roadMeshBuilder.ts';
import type { CourseRoute } from '../game/types.ts';

export type FurnitureSide = -1 | 1;
export type TerrainHeightSampler = (worldX: number, worldZ: number) => number | null;

// Guardrail placement & detection constants
export const GUARDRAIL_SAMPLE_STEP_M = 2.0;
export const GUARDRAIL_CURVE_STEP_M = 1.2;
export const GUARDRAIL_CURVE_THRESHOLD_RAD_PER_M = 0.012;
export const GUARDRAIL_DROP_OFF_NEAR_M = 4.8;
export const GUARDRAIL_DROP_SAMPLE_NEAR_M = 8.0;
export const GUARDRAIL_DROP_OFF_FAR_M = 8.5;
export const GUARDRAIL_DROP_SAMPLE_FAR_M = 14.0;
export const GUARDRAIL_WALL_MIN_DROP_M = 4.0;
export const GUARDRAIL_GAP_BRIDGE_M = 16.0;
export const GUARDRAIL_GAP_MIN_DROP_M = 3.5;
export const GUARDRAIL_MIN_RUN_LENGTH_M = 24.0;
export const GUARDRAIL_POST_SPACING_M = 4.0;
export const GUARDRAIL_OFFSET_FROM_EDGE_M = 0.42;
export const GUARDRAIL_WALL_INSET_M = 0.08;
export const GUARDRAIL_CENTER_HEIGHT_M = 0.68;
export const GUARDRAIL_BEAM_HEIGHT_M = 0.32;
export const GUARDRAIL_TERMINAL_LENGTH_M = 2.5;
export const GUARDRAIL_TERMINAL_FLARE_M = 0.25;
export const GUARDRAIL_POST_ANCHOR_BELOW_M = 0.45;
export const GUARDRAIL_POST_TOP_ABOVE_M = 0.78;
export const GUARDRAIL_JUNCTION_PAD_M = 5.0;

// Switchback chevron detection & placement constants
export const CHEVRON_SAMPLE_STEP_M = 2.0;
export const CHEVRON_CURVATURE_WINDOW_M = 16.0;
export const CHEVRON_RADIUS_THRESHOLD_M = 55.0;
export const CHEVRON_LOW_RADIUS_THRESHOLD_M = 35.0;
export const CHEVRON_MIN_HEADING_CHANGE_RAD = (35 * Math.PI) / 180;
export const CHEVRON_MIN_SIGNS = 2;
export const CHEVRON_MAX_SIGNS = 7;
export const CHEVRON_SPACING_MIN_M = 8.0;
export const CHEVRON_SPACING_MAX_M = 11.0;
export const CHEVRON_OFFSET_FROM_EDGE_M = 1.15;
export const CHEVRON_GUARDRAIL_OFFSET_FROM_EDGE_M = 1.35;
export const CHEVRON_INWARD_ANGLE_RAD = (13.5 * Math.PI) / 180;
export const CHEVRON_BOARD_WIDTH_M = 0.60;
export const CHEVRON_BOARD_HEIGHT_M = 0.75;
export const CHEVRON_TOP_HEIGHT_M = 1.35;
export const CHEVRON_POST_EMBED_DEPTH_M = 0.55;

export interface GuardrailRun {
  readonly side: FurnitureSide;
  readonly startM: number;
  readonly endM: number;
  /** True when the run borders a retaining wall at any point along its span */
  readonly hasRetainingWall: boolean;
  /** True when the run borders a bridge or elevated crossing */
  readonly isBridge: boolean;
}

export interface GuardrailPostTransform {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly side: FurnitureSide;
  readonly heightM: number;
  readonly distM: number;
}

export interface BuiltWBeamGuardrailData {
  readonly geometry: THREE.BufferGeometry;
  readonly posts: GuardrailPostTransform[];
  readonly vertexCount: number;
  readonly triangleCount: number;
}

export interface SwitchbackCurve {
  readonly startM: number;
  readonly endM: number;
  readonly apexM: number;
  /** Sign of turn: +1 turns right (outside is -1 left), -1 turns left (outside is +1 right) */
  readonly turnSign: 1 | -1;
  /** Outside arc side where chevron signs face oncoming riders */
  readonly outsideSide: FurnitureSide;
  readonly minRadiusM: number;
  readonly headingChangeRad: number;
}

export interface ChevronPlacement {
  readonly x: number;
  readonly z: number;
  readonly groundY: number;
  readonly boardCenterY: number;
  readonly postBottomY: number;
  readonly postHeightM: number;
  /** Y-axis rotation aligning +Z local face toward oncoming riders angled inward */
  readonly yaw: number;
  /** Side of the road the sign sits on (-1 left, +1 right) */
  readonly outsideSide: FurnitureSide;
  /** Arrow direction shown on the board ('left' or 'right') */
  readonly arrowDirection: 'left' | 'right';
  readonly distM: number;
}

export interface RoadsideFurnitureV2Stats {
  guardrailRuns: number;
  guardrailVertices: number;
  guardrailTriangles: number;
  guardrailPosts: number;
  switchbackCurves: number;
  leftChevrons: number;
  rightChevrons: number;
  drawCalls: number;
}

/** Minimal spline surface consumed by pure detection and geometry builders (test-friendly). */
export interface FurnitureSplineLike {
  readonly totalDistanceM: number;
  readonly isClosedLoop?: boolean;
  readonly roadJunctions?: ReadonlyArray<{
    readonly pass1DistM: number;
    readonly pass2DistM: number;
    readonly radiusM: number;
  }>;
  sampleRoadFrame: CourseSpline3D['sampleRoadFrame'];
  hasRetainingWallAtDistance: (distM: number, side: FurnitureSide) => boolean;
  sampleSwitchbackSideAtDistance?: CourseSpline3D['sampleSwitchbackSideAtDistance'];
  getCrossingSecondaryLiftAtDistance?: (distM: number) => number;
}

/**
 * 6-vertex corrugated W-beam profile in local (outwardOffsetM, verticalOffsetM) coordinates.
 * Total vertical span ~0.32 m centered around 0; depth corrugation ~0.082 m.
 */
const W_BEAM_PROFILE: ReadonlyArray<readonly [number, number]> = [
  [-0.032, -0.16], // bottom flange lip
  [0.045, -0.095], // lower crest
  [-0.028, 0.0],   // center valley
  [0.045, 0.095],  // upper crest
  [-0.032, 0.16],  // top flange lip
  [-0.056, 0.16],  // thin rolled back lip so rail reads solid from side/rear angles
];

// Normalized V coordinates along the 6-vertex cross-section so galvanized seams align cleanly.
const W_BEAM_PROFILE_V: readonly number[] = [0.0, 0.22, 0.5, 0.78, 0.96, 1.0];

function wrapAngleRad(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function isInsideStructureSpan(
  course: CourseRoute | null | undefined,
  distM: number,
  type: 'bridge' | 'tunnel'
): boolean {
  const spans = course?.structureSpans;
  if (!spans || spans.length === 0) return false;
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    if (s.type === type && distM >= s.startM && distM <= s.endM) {
      return true;
    }
  }
  return false;
}

function isInsideRoadJunction(spline: FurnitureSplineLike, distM: number): boolean {
  const junctions = spline.roadJunctions;
  if (!junctions || junctions.length === 0) return false;
  for (let i = 0; i < junctions.length; i++) {
    const j = junctions[i];
    const r = Math.max(8, j.radiusM + GUARDRAIL_JUNCTION_PAD_M);
    if (Math.abs(distM - j.pass1DistM) <= r || Math.abs(distM - j.pass2DistM) <= r) {
      return true;
    }
  }
  return false;
}

/**
 * Estimates signed horizontal curvature (rad/m) at `distM` using a symmetric baseline.
 * Positive curvature = turning RIGHT (+X in right-handed frame looking along tangent);
 * negative curvature = turning LEFT.
 */
function sampleSignedCurvature(
  spline: FurnitureSplineLike,
  distM: number,
  windowM: number,
  frameA: ReturnType<typeof createRoadFrame3D>,
  frameB: ReturnType<typeof createRoadFrame3D>
): number {
  const total = spline.totalDistanceM;
  if (total <= 2) return 0;
  const half = windowM * 0.5;
  const d0 = Math.max(0, Math.min(total, distM - half));
  const d1 = Math.max(0, Math.min(total, distM + half));
  const span = d1 - d0;
  if (span < 1.0) return 0;

  spline.sampleRoadFrame(d0, 0, frameA);
  spline.sampleRoadFrame(d1, 0, frameB);
  const a0 = Math.atan2(frameA.tangent.x, frameA.tangent.z);
  const a1 = Math.atan2(frameB.tangent.x, frameB.tangent.z);
  // Right-handed +Y up: turning right decreases atan2(tx, tz)
  const dHeading = wrapAngleRad(a0 - a1);
  return dHeading / span;
}

function getRailLateralOffset(
  distM: number,
  course: CourseRoute | null | undefined,
  onRetainingWall: boolean,
  profileScratch: ReturnType<typeof createRoadProfileSample3D>
): number {
  sampleRoadProfileAtDistance(distM, course, profileScratch);
  const hw = profileScratch.halfWidthM;
  if (onRetainingWall) {
    // Sit flush inside the outer lip of the retaining wall parapet
    const outerLip = hw + RETAINING_WALL_SHOULDER_OFFSET_M + RETAINING_WALL_PARAPET_WIDTH_M;
    return outerLip - GUARDRAIL_WALL_INSET_M;
  }
  return hw + GUARDRAIL_OFFSET_FROM_EDGE_M;
}

/**
 * Detects continuous metallic W-beam guardrail runs on left (`-1`) and right (`+1`) road edges.
 */
export function detectGuardrailRuns(
  spline: FurnitureSplineLike,
  course: CourseRoute | null | undefined,
  presetTier: GraphicsPresetTier,
  terrainHeightSampler?: TerrainHeightSampler | null
): GuardrailRun[] {
  const totalM = spline.totalDistanceM;
  if (!(totalM > GUARDRAIL_MIN_RUN_LENGTH_M)) return [];

  const allowDropOffTrigger = presetTier !== 'low';
  const frame = createRoadFrame3D();
  const frameA = createRoadFrame3D();
  const frameB = createRoadFrame3D();
  const profile = createRoadProfileSample3D();
  const switchback = createSwitchbackSideSample3D();

  const sampleDistances: number[] = [];
  let d = 0;
  while (d < totalM) {
    sampleDistances.push(d);
    const k = Math.abs(sampleSignedCurvature(spline, d, 10, frameA, frameB));
    d += k > GUARDRAIL_CURVE_THRESHOLD_RAD_PER_M ? GUARDRAIL_CURVE_STEP_M : GUARDRAIL_SAMPLE_STEP_M;
  }
  sampleDistances.push(totalM);

  const runs: GuardrailRun[] = [];
  const sides: readonly FurnitureSide[] = [-1, 1];

  for (let sIdx = 0; sIdx < sides.length; sIdx++) {
    const side = sides[sIdx];
    const flags = new Uint8Array(sampleDistances.length);
    const wallFlags = new Uint8Array(sampleDistances.length);
    const bridgeFlags = new Uint8Array(sampleDistances.length);

    for (let i = 0; i < sampleDistances.length; i++) {
      const distM = sampleDistances[i];
      if (
        isInsideStructureSpan(course, distM, 'tunnel') ||
        isInsideRoadJunction(spline, distM)
      ) {
        continue;
      }

      const hasWall = spline.hasRetainingWallAtDistance(distM, side);
      const lift = spline.getCrossingSecondaryLiftAtDistance
        ? spline.getCrossingSecondaryLiftAtDistance(distM)
        : 0;
      const isBridge =
        isInsideStructureSpan(course, distM, 'bridge') || lift > 0.35;

      let trigger = isBridge;

      // Sample lateral terrain drops at 8 m and 14 m outside halfWidth
      let drop8: number | null = null;
      let drop14: number | null = null;
      let maxDrop = -Infinity;

      if (!trigger && (allowDropOffTrigger || hasWall)) {
        spline.sampleRoadFrame(distM, 0, frame);
        sampleRoadProfileAtDistance(distM, course, profile);
        const roadY = frame.position.y + ROAD_SURFACE_ELEV_M + lift;

        if (terrainHeightSampler) {
          const nearOut = profile.halfWidthM + GUARDRAIL_DROP_SAMPLE_NEAR_M;
          const nx = frame.position.x + frame.right.x * side * nearOut;
          const nz = frame.position.z + frame.right.z * side * nearOut;
          const y8 = terrainHeightSampler(nx, nz);
          if (y8 !== null && Number.isFinite(y8)) {
            drop8 = roadY - y8;
            if (drop8 > maxDrop) maxDrop = drop8;
          }

          const farOut = profile.halfWidthM + GUARDRAIL_DROP_SAMPLE_FAR_M;
          const fx = frame.position.x + frame.right.x * side * farOut;
          const fz = frame.position.z + frame.right.z * side * farOut;
          const y14 = terrainHeightSampler(fx, fz);
          if (y14 !== null && Number.isFinite(y14)) {
            drop14 = roadY - y14;
            if (drop14 > maxDrop) maxDrop = drop14;
          }
        }

        if (!Number.isFinite(maxDrop) && spline.sampleSwitchbackSideAtDistance) {
          spline.sampleSwitchbackSideAtDistance(distM, side, switchback);
          if (Number.isFinite(switchback.lowerRoadY)) {
            const lowerDrop = roadY - switchback.lowerRoadY;
            drop8 = lowerDrop;
            maxDrop = lowerDrop;
          }
        }

        if (hasWall && maxDrop > GUARDRAIL_WALL_MIN_DROP_M) {
          trigger = true;
        } else if (
          allowDropOffTrigger &&
          ((drop8 !== null && drop8 > GUARDRAIL_DROP_OFF_NEAR_M) ||
            (drop14 !== null && drop14 > GUARDRAIL_DROP_OFF_FAR_M))
        ) {
          trigger = true;
        }
      }

      if (trigger) {
        flags[i] = 1;
        wallFlags[i] = hasWall ? 1 : 0;
        bridgeFlags[i] = isBridge ? 1 : 0;
      }
    }

    // Collect raw contiguous spans
    interface RawRun {
      startIdx: number;
      endIdx: number;
      hasWall: boolean;
      isBridge: boolean;
    }
    const rawRuns: RawRun[] = [];
    let activeStart = -1;
    let activeWall = false;
    let activeBridge = false;

    for (let i = 0; i < flags.length; i++) {
      if (flags[i] === 1) {
        if (activeStart < 0) {
          activeStart = i;
          activeWall = wallFlags[i] === 1;
          activeBridge = bridgeFlags[i] === 1;
        } else {
          if (wallFlags[i] === 1) activeWall = true;
          if (bridgeFlags[i] === 1) activeBridge = true;
        }
      } else if (activeStart >= 0) {
        rawRuns.push({
          startIdx: activeStart,
          endIdx: i - 1,
          hasWall: activeWall,
          isBridge: activeBridge,
        });
        activeStart = -1;
      }
    }
    if (activeStart >= 0) {
      rawRuns.push({
        startIdx: activeStart,
        endIdx: flags.length - 1,
        hasWall: activeWall,
        isBridge: activeBridge,
      });
    }

    // Helper: checks whether terrain drop at `distM` stays > GUARDRAIL_GAP_MIN_DROP_M
    const sampleGapDropOk = (distM: number): boolean => {
      spline.sampleRoadFrame(distM, 0, frame);
      sampleRoadProfileAtDistance(distM, course, profile);
      const lift = spline.getCrossingSecondaryLiftAtDistance
        ? spline.getCrossingSecondaryLiftAtDistance(distM)
        : 0;
      const roadY = frame.position.y + ROAD_SURFACE_ELEV_M + lift;
      if (terrainHeightSampler) {
        const nearOut = profile.halfWidthM + GUARDRAIL_DROP_SAMPLE_NEAR_M;
        const y8 = terrainHeightSampler(
          frame.position.x + frame.right.x * side * nearOut,
          frame.position.z + frame.right.z * side * nearOut
        );
        const farOut = profile.halfWidthM + GUARDRAIL_DROP_SAMPLE_FAR_M;
        const y14 = terrainHeightSampler(
          frame.position.x + frame.right.x * side * farOut,
          frame.position.z + frame.right.z * side * farOut
        );
        const d8 = y8 !== null && Number.isFinite(y8) ? roadY - y8 : -Infinity;
        const d14 = y14 !== null && Number.isFinite(y14) ? roadY - y14 : -Infinity;
        return Math.max(d8, d14) > GUARDRAIL_GAP_MIN_DROP_M;
      }
      if (spline.sampleSwitchbackSideAtDistance) {
        spline.sampleSwitchbackSideAtDistance(distM, side, switchback);
        if (Number.isFinite(switchback.lowerRoadY)) {
          return roadY - switchback.lowerRoadY > GUARDRAIL_GAP_MIN_DROP_M;
        }
      }
      return false;
    };

    // Bridge short gaps (< 16 m) ONLY when not blocked by tunnel/junction AND drop stays > 3.5 m
    const merged: RawRun[] = [];
    for (let i = 0; i < rawRuns.length; i++) {
      const curr = rawRuns[i];
      if (merged.length > 0) {
        const prev = merged[merged.length - 1];
        const gapStart = sampleDistances[prev.endIdx];
        const gapEnd = sampleDistances[curr.startIdx];
        const gapM = gapEnd - gapStart;
        if (gapM < GUARDRAIL_GAP_BRIDGE_M) {
          let blocked = false;
          const midM = 0.5 * (gapStart + gapEnd);
          if (
            isInsideStructureSpan(course, midM, 'tunnel') ||
            isInsideRoadJunction(spline, midM)
          ) {
            blocked = true;
          }
          if (!blocked && !(prev.isBridge && curr.isBridge)) {
            const dropStaysDeep =
              sampleGapDropOk(midM) &&
              sampleGapDropOk(gapStart + gapM * 0.25) &&
              sampleGapDropOk(gapStart + gapM * 0.75);
            if (!dropStaysDeep) {
              blocked = true;
            }
          }
          if (!blocked) {
            prev.endIdx = curr.endIdx;
            prev.hasWall = prev.hasWall || curr.hasWall;
            prev.isBridge = prev.isBridge || curr.isBridge;
            continue;
          }
        }
      }
      merged.push(curr);
    }

    // Discard tiny orphan runs (< 10 m)
    for (let i = 0; i < merged.length; i++) {
      const r = merged[i];
      const startM = sampleDistances[r.startIdx];
      const endM = sampleDistances[r.endIdx];
      if (endM - startM < GUARDRAIL_MIN_RUN_LENGTH_M) continue;
      runs.push({
        side,
        startM,
        endM,
        hasRetainingWall: r.hasWall,
        isBridge: r.isBridge,
      });
    }
  }

  return runs;
}

/**
 * Builds one merged indexed BufferGeometry for all W-beam guardrail runs (including
 * flared/tapered end terminals) plus instanced steel I-beam post transforms every 4.0 m.
 */
export function buildWBeamGuardrailGeometry(
  runs: readonly GuardrailRun[],
  spline: FurnitureSplineLike,
  course: CourseRoute | null | undefined
): BuiltWBeamGuardrailData {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const posts: GuardrailPostTransform[] = [];

  const frame = createRoadFrame3D();
  const frameA = createRoadFrame3D();
  const frameB = createRoadFrame3D();
  const profile = createRoadProfileSample3D();

  const cols = W_BEAM_PROFILE.length;

  for (let rIdx = 0; rIdx < runs.length; rIdx++) {
    const run = runs[rIdx];
    const runLen = run.endM - run.startM;
    if (runLen < 1.0) continue;

    // Build station distances tightly in sharp curves and cleanly across terminal transitions
    const stations: number[] = [];
    let d = run.startM;
    while (d < run.endM) {
      stations.push(d);
      const nearEnd =
        d - run.startM < GUARDRAIL_TERMINAL_LENGTH_M ||
        run.endM - d < GUARDRAIL_TERMINAL_LENGTH_M;
      if (nearEnd) {
        d += 0.85;
      } else {
        const k = Math.abs(sampleSignedCurvature(spline, d, 10, frameA, frameB));
        d += k > GUARDRAIL_CURVE_THRESHOLD_RAD_PER_M ? GUARDRAIL_CURVE_STEP_M : GUARDRAIL_SAMPLE_STEP_M;
      }
    }
    if (stations[stations.length - 1] < run.endM - 0.05) {
      stations.push(run.endM);
    } else {
      stations[stations.length - 1] = run.endM;
    }

    const baseVertex = positions.length / 3;
    const effectiveTermLen = Math.min(GUARDRAIL_TERMINAL_LENGTH_M, runLen * 0.25);

    for (let s = 0; s < stations.length; s++) {
      const distM = stations[s];
      spline.sampleRoadFrame(distM, 0, frame);
      const lift = spline.getCrossingSecondaryLiftAtDistance
        ? spline.getCrossingSecondaryLiftAtDistance(distM)
        : 0;
      const onWall = spline.hasRetainingWallAtDistance(distM, run.side);
      const baseOut = getRailLateralOffset(distM, course, onWall, profile);
      const roadEdgeY = frame.position.y + ROAD_SURFACE_ELEV_M + lift;

      // Tapered & outward-flared end terminals over the final 2.5 m
      const distFromStart = distM - run.startM;
      const distFromEnd = run.endM - distM;
      const endDist = Math.min(distFromStart, distFromEnd);
      let termDrop = 0;
      let termFlare = 0;
      if (endDist < effectiveTermLen && effectiveTermLen > 0.1) {
        const t = 1 - endDist / effectiveTermLen; // 0 inside run, 1 at very tip
        const smooth = t * t * (3 - 2 * t);
        // Slope down smoothly into the verge and flare ~0.25 m outward
        termDrop = smooth * (GUARDRAIL_CENTER_HEIGHT_M + 0.06);
        termFlare = smooth * GUARDRAIL_TERMINAL_FLARE_M;
      }

      const rx = frame.right.x * run.side;
      const rz = frame.right.z * run.side;
      const u = (distM - run.startM) * 0.25; // repeat galvanized seam every 4.0 m

      for (let c = 0; c < cols; c++) {
        const [pOut, pY] = W_BEAM_PROFILE[c];
        // Corrugation faces inward toward the road (-side direction)
        const lat = baseOut + termFlare - pOut;
        const vx = frame.position.x + rx * lat;
        const vz = frame.position.z + rz * lat;
        const vy = roadEdgeY + GUARDRAIL_CENTER_HEIGHT_M - termDrop + pY;
        positions.push(vx, vy, vz);
        uvs.push(u, W_BEAM_PROFILE_V[c]);
      }
    }

    // Single-winding strip (DoubleSide material keeps crisp uncancelled corrugation normals
    // while ensuring rails remain visible from both road and valley/TV camera angles).
    for (let s = 0; s < stations.length - 1; s++) {
      const rowA = baseVertex + s * cols;
      const rowB = rowA + cols;
      for (let c = 0; c < cols - 1; c++) {
        const a0 = rowA + c;
        const a1 = rowA + c + 1;
        const b0 = rowB + c;
        const b1 = rowB + c + 1;
        if (run.side === 1) {
          indices.push(a0, a1, b0, a1, b1, b0);
        } else {
          indices.push(a0, b0, a1, a1, b0, b1);
        }
      }
    }

    // Place galvanized steel I-beam posts every 4.0 m along the active run (excluding buried tips)
    const postStart = run.startM + Math.min(1.5, runLen * 0.15);
    const postEnd = run.endM - Math.min(1.5, runLen * 0.15);
    for (let pd = postStart; pd <= postEnd + 0.05; pd += GUARDRAIL_POST_SPACING_M) {
      const clampedPd = Math.min(pd, postEnd);
      spline.sampleRoadFrame(clampedPd, 0, frame);
      const lift = spline.getCrossingSecondaryLiftAtDistance
        ? spline.getCrossingSecondaryLiftAtDistance(clampedPd)
        : 0;
      const onWall = spline.hasRetainingWallAtDistance(clampedPd, run.side);
      const baseOut = getRailLateralOffset(clampedPd, course, onWall, profile);
      const roadEdgeY = frame.position.y + ROAD_SURFACE_ELEV_M + lift;
      const postLat = baseOut + 0.095; // slightly behind the W-beam valley, connected via spacer block
      const px = frame.position.x + frame.right.x * run.side * postLat;
      const pz = frame.position.z + frame.right.z * run.side * postLat;
      const yaw = Math.atan2(frame.right.x * -run.side, frame.right.z * -run.side);
      const postHeightM = GUARDRAIL_POST_TOP_ABOVE_M + GUARDRAIL_POST_ANCHOR_BELOW_M;
      const postCenterY =
        roadEdgeY - GUARDRAIL_POST_ANCHOR_BELOW_M + postHeightM * 0.5;

      posts.push({
        x: px,
        y: postCenterY,
        z: pz,
        yaw,
        side: run.side,
        heightM: postHeightM,
        distM: clampedPd,
      });

      if (clampedPd >= postEnd) break;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  if (positions.length > 0 && indices.length > 0) {
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
  }

  return {
    geometry,
    posts,
    vertexCount: positions.length / 3,
    triangleCount: Math.floor(indices.length / 3),
  };
}

/**
 * Detects tight bends and switchbacks from smoothed horizontal curvature over a ~16 m window.
 *  - Medium/High/Ultra: radius < 55 m and cumulative heading change > 35 deg
 *  - Low: radius < 35 m only
 */
export function detectSwitchbackCurves(
  spline: FurnitureSplineLike,
  course: CourseRoute | null | undefined,
  presetTier: GraphicsPresetTier
): SwitchbackCurve[] {
  const totalM = spline.totalDistanceM;
  if (!(totalM > 20)) return [];

  const radiusLimitM =
    presetTier === 'low' ? CHEVRON_LOW_RADIUS_THRESHOLD_M : CHEVRON_RADIUS_THRESHOLD_M;
  const kThreshold = 1 / radiusLimitM;

  const frameA = createRoadFrame3D();
  const frameB = createRoadFrame3D();

  const count = Math.floor(totalM / CHEVRON_SAMPLE_STEP_M) + 1;
  const dists = new Float32Array(count);
  const curvatures = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const distM = Math.min(totalM, i * CHEVRON_SAMPLE_STEP_M);
    dists[i] = distM;
    curvatures[i] = sampleSignedCurvature(
      spline,
      distM,
      CHEVRON_CURVATURE_WINDOW_M,
      frameA,
      frameB
    );
  }

  const curves: SwitchbackCurve[] = [];
  let i = 0;
  while (i < count) {
    const absK = Math.abs(curvatures[i]);
    if (absK < kThreshold * 0.72) {
      i++;
      continue;
    }

    const sign: 1 | -1 = curvatures[i] >= 0 ? 1 : -1;
    const startIdx = i;
    let endIdx = i;
    let peakK = absK;
    let apexIdx = i;
    let headingAccum = 0;

    while (i < count) {
      const k = curvatures[i];
      if (k * sign < kThreshold * 0.45) break;
      const ak = Math.abs(k);
      if (ak > peakK) {
        peakK = ak;
        apexIdx = i;
      }
      const ds = i > startIdx ? dists[i] - dists[i - 1] : CHEVRON_SAMPLE_STEP_M;
      headingAccum += ak * ds;
      endIdx = i;
      i++;
    }

    const minRadiusM = peakK > 1e-5 ? 1 / peakK : 1e5;
    if (
      minRadiusM < radiusLimitM &&
      headingAccum > CHEVRON_MIN_HEADING_CHANGE_RAD &&
      !isInsideStructureSpan(course, dists[apexIdx], 'tunnel')
    ) {
      // Outside of a right turn (+1) is the LEFT edge (-1), and vice versa
      const outsideSide: FurnitureSide = sign === 1 ? -1 : 1;
      curves.push({
        startM: dists[startIdx],
        endM: dists[endIdx],
        apexM: dists[apexIdx],
        turnSign: sign,
        outsideSide,
        minRadiusM,
        headingChangeRad: headingAccum,
      });
    }
  }

  return curves;
}

function hasGuardrailAt(
  runs: readonly GuardrailRun[],
  side: FurnitureSide,
  distM: number
): boolean {
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (r.side === side && distM >= r.startM - 1.0 && distM <= r.endM + 1.0) {
      return true;
    }
  }
  return false;
}

/**
 * Places 2–7 switchback chevron turn signs strictly along the outside arc of each detected curve,
 * facing oncoming riders angled ~13.5 deg inward and grounded cleanly into the verge or slope.
 */
export function computeChevronPlacements(
  curves: readonly SwitchbackCurve[],
  guardrailRuns: readonly GuardrailRun[],
  spline: FurnitureSplineLike,
  course: CourseRoute | null | undefined,
  terrainHeightSampler?: TerrainHeightSampler | null
): ChevronPlacement[] {
  const placements: ChevronPlacement[] = [];
  const frame = createRoadFrame3D();
  const profile = createRoadProfileSample3D();

  for (let c = 0; c < curves.length; c++) {
    const curve = curves[c];
    const arcLen = Math.max(CHEVRON_SPACING_MIN_M, curve.endM - curve.startM);
    const targetSpacing = Math.max(
      CHEVRON_SPACING_MIN_M,
      Math.min(CHEVRON_SPACING_MAX_M, 8.2 + (curve.minRadiusM / CHEVRON_RADIUS_THRESHOLD_M) * 2.8)
    );
    const signCount = Math.max(
      CHEVRON_MIN_SIGNS,
      Math.min(CHEVRON_MAX_SIGNS, Math.round(arcLen / targetSpacing) + 1)
    );
    const spanLen = Math.min(
      Math.max(arcLen, (signCount - 1) * CHEVRON_SPACING_MIN_M),
      (signCount - 1) * CHEVRON_SPACING_MAX_M
    );

    const arrowDirection: 'left' | 'right' = curve.turnSign === 1 ? 'right' : 'left';

    for (let k = 0; k < signCount; k++) {
      const t = signCount === 1 ? 0.5 : k / (signCount - 1);
      const distM = Math.max(
        0.5,
        Math.min(spline.totalDistanceM - 0.5, curve.apexM + (t - 0.5) * spanLen)
      );

      if (
        isInsideStructureSpan(course, distM, 'tunnel') ||
        isInsideRoadJunction(spline, distM)
      ) {
        continue;
      }

      spline.sampleRoadFrame(distM, 0, frame);
      sampleRoadProfileAtDistance(distM, course, profile);
      const lift = spline.getCrossingSecondaryLiftAtDistance
        ? spline.getCrossingSecondaryLiftAtDistance(distM)
        : 0;
      const roadY = frame.position.y + ROAD_SURFACE_ELEV_M + lift;

      const guarded = hasGuardrailAt(guardrailRuns, curve.outsideSide, distM);
      const lateralOffset =
        profile.halfWidthM +
        (guarded ? CHEVRON_GUARDRAIL_OFFSET_FROM_EDGE_M : CHEVRON_OFFSET_FROM_EDGE_M);

      const x = frame.position.x + frame.right.x * curve.outsideSide * lateralOffset;
      const z = frame.position.z + frame.right.z * curve.outsideSide * lateralOffset;

      let terrainY = roadY;
      if (terrainHeightSampler) {
        const sampled = terrainHeightSampler(x, z);
        if (sampled !== null && Number.isFinite(sampled)) {
          terrainY = sampled;
        }
      }

      const groundY = Math.min(roadY, terrainY);
      const postBottomY = groundY - CHEVRON_POST_EMBED_DEPTH_M;
      const boardCenterY = roadY + CHEVRON_TOP_HEIGHT_M - CHEVRON_BOARD_HEIGHT_M * 0.5;
      const postTopY = roadY + CHEVRON_TOP_HEIGHT_M - CHEVRON_BOARD_HEIGHT_M * 0.2;
      const postHeightM = Math.max(1.2, postTopY - postBottomY);

      // Face oncoming riders (-tangent), angled ~13.5 deg inward toward the lane center
      const baseBackYaw = Math.atan2(-frame.tangent.x, -frame.tangent.z);
      const inwardSign = curve.outsideSide === 1 ? -1 : 1;
      const yaw = baseBackYaw + inwardSign * CHEVRON_INWARD_ANGLE_RAD;

      placements.push({
        x,
        z,
        groundY,
        boardCenterY,
        postBottomY,
        postHeightM,
        yaw,
        outsideSide: curve.outsideSide,
        arrowDirection,
        distM,
      });
    }
  }

  return placements;
}

/**
 * Deterministic PRNG for procedural metal grain and subtle sign weathering.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createGalvanizedMetalTextures(
  maxAnisotropy: number
): { albedo: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } | null {
  if (typeof document === 'undefined') return null;

  const size = 256;
  const rng = mulberry32(41729);

  // Albedo: spangled galvanized zinc metal with subtle horizontal rolled creases & splice seam
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const actx = albedoCanvas.getContext('2d');

  // Roughness: brushed metallic variation (brighter = rougher weathered smudges)
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rctx = roughCanvas.getContext('2d');

  if (!actx || !rctx) return null;

  actx.fillStyle = '#bcc4ca';
  actx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#626262';
  rctx.fillRect(0, 0, size, size);

  // Galvanized zinc crystal spangles
  for (let i = 0; i < 650; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const w = 6 + rng() * 18;
    const h = 4 + rng() * 14;
    const v = 165 + Math.floor(rng() * 44);
    actx.fillStyle = `rgba(${v},${v + 4},${v + 8},0.22)`;
    actx.fillRect(x, y, w, h);

    const rv = 70 + Math.floor(rng() * 68);
    rctx.fillStyle = `rgba(${rv},${rv},${rv},0.28)`;
    rctx.fillRect(x, y, w, h);
  }

  // Horizontal W-beam corrugation shading reinforcement
  const shadeGrad = actx.createLinearGradient(0, 0, 0, size);
  shadeGrad.addColorStop(0.0, 'rgba(55,62,68,0.22)');
  shadeGrad.addColorStop(0.22, 'rgba(240,244,248,0.18)');
  shadeGrad.addColorStop(0.5, 'rgba(50,58,64,0.28)');
  shadeGrad.addColorStop(0.78, 'rgba(240,244,248,0.18)');
  shadeGrad.addColorStop(1.0, 'rgba(55,62,68,0.24)');
  actx.fillStyle = shadeGrad;
  actx.fillRect(0, 0, size, size);

  // Fine horizontal weather streaks
  for (let i = 0; i < 120; i++) {
    const y = rng() * size;
    const dark = rng() > 0.45;
    actx.fillStyle = dark ? 'rgba(82,88,92,0.10)' : 'rgba(232,238,242,0.12)';
    actx.fillRect(0, y, size, 1 + rng() * 1.5);
  }

  // Subtle vertical bolted lap seam at x = 0 / 256 (repeats every 4.0 m)
  actx.fillStyle = 'rgba(52,58,64,0.42)';
  actx.fillRect(0, 0, 3, size);
  rctx.fillStyle = 'rgba(170,170,170,0.6)';
  rctx.fillRect(0, 0, 4, size);
  const boltYs = [0.22 * size, 0.5 * size, 0.78 * size];
  for (const by of boltYs) {
    actx.fillStyle = '#5c646c';
    actx.beginPath();
    actx.arc(10, by, 3.5, 0, Math.PI * 2);
    actx.fill();
    actx.fillStyle = '#d4dce2';
    actx.beginPath();
    actx.arc(9.2, by - 0.8, 1.4, 0, Math.PI * 2);
    actx.fill();
  }

  const albedo = new THREE.CanvasTexture(albedoCanvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.anisotropy = Math.max(1, Math.min(8, maxAnisotropy));
  albedo.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = Math.max(1, Math.min(8, maxAnisotropy));
  roughnessMap.needsUpdate = true;

  return { albedo, roughnessMap };
}

/**
 * Generates a 256x256 sRGB European-style switchback chevron texture:
 *  - Left half [0..0.75 U] stores the high-contrast directional chevron sign face
 *  - Right strip [0.75..1.0 U] stores brushed metallic grey for the board back, bevel frame & post
 */
function createChevronSignTexture(
  arrowDirection: 'left' | 'right',
  maxAnisotropy: number
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;

  const size = 256;
  const rng = mulberry32(arrowDirection === 'right' ? 91207 : 55813);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const faceW = Math.floor(size * 0.75); // 192 px
  const metalX = faceW;

  // Metallic grey region for post + frame + back face
  ctx.fillStyle = '#8b939a';
  ctx.fillRect(metalX, 0, size - metalX, size);
  for (let i = 0; i < 160; i++) {
    const mx = metalX + rng() * (size - metalX);
    const my = rng() * size;
    const shade = 115 + Math.floor(rng() * 52);
    ctx.fillStyle = `rgba(${shade},${shade + 4},${shade + 7},0.28)`;
    ctx.fillRect(mx, my, 4 + rng() * 14, 2 + rng() * 6);
  }

  // Weathered off-white background for front chevron sign face
  ctx.fillStyle = '#e7e4db';
  ctx.fillRect(0, 0, faceW, size);

  // Thin dark navy/black border
  const border = 10;
  ctx.strokeStyle = '#18212b';
  ctx.lineWidth = border;
  ctx.strokeRect(border * 0.5, border * 0.5, faceW - border, size - border);

  // Bold high-contrast European directional chevron arrow
  ctx.save();
  if (arrowDirection === 'left') {
    ctx.translate(faceW, 0);
    ctx.scale(-1, 1);
  }

  ctx.fillStyle = '#16202a';
  ctx.beginPath();
  // Classic bold European chevron arrow pointing RIGHT
  const xTip = faceW * 0.80;
  const xLeftOuter = faceW * 0.22;
  const xLeftInner = faceW * 0.44;
  const xNotch = faceW * 0.58;
  const yTop = size * 0.12;
  const yBot = size * 0.88;
  const yMid = size * 0.5;
  ctx.moveTo(xLeftOuter, yTop);
  ctx.lineTo(xLeftInner, yTop);
  ctx.lineTo(xTip, yMid);
  ctx.lineTo(xLeftInner, yBot);
  ctx.lineTo(xLeftOuter, yBot);
  ctx.lineTo(xNotch, yMid);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Subtle road-spray weathering & edge scuffing
  for (let i = 0; i < 180; i++) {
    const wx = rng() * faceW;
    const wy = rng() * size;
    const alpha = 0.03 + rng() * 0.07;
    ctx.fillStyle = rng() > 0.5 ? `rgba(88,82,70,${alpha})` : `rgba(255,255,255,${alpha})`;
    ctx.fillRect(wx, wy, 2 + rng() * 7, 2 + rng() * 6);
  }
  const bottomDirt = ctx.createLinearGradient(0, size * 0.72, 0, size);
  bottomDirt.addColorStop(0, 'rgba(68,62,54,0)');
  bottomDirt.addColorStop(1, 'rgba(68,62,54,0.22)');
  ctx.fillStyle = bottomDirt;
  ctx.fillRect(0, size * 0.72, faceW, size * 0.28);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.max(1, Math.min(8, maxAnisotropy));
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a single low-poly steel I-beam post + W-beam spacer block centered vertically around y = 0
 * with unit height (1.0 m) so instances scale cleanly in Y.
 */
function createPostAndSpacerGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const appendBox = (
    w: number,
    h: number,
    d: number,
    ox: number,
    oy: number,
    oz: number
  ) => {
    const b = new THREE.BoxGeometry(w, h, d);
    b.translate(ox, oy, oz);
    const nonIdx = b;
    const pos = nonIdx.getAttribute('position');
    const nrm = nonIdx.getAttribute('normal');
    const uv = nonIdx.getAttribute('uv');
    const idx = nonIdx.getIndex();
    const base = positions.length / 3;
    for (let i = 0; i < pos.count; i++) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
      uvs.push(uv.getX(i), uv.getY(i));
    }
    if (idx) {
      for (let i = 0; i < idx.count; i++) {
        indices.push(base + idx.getX(i));
      }
    }
    b.dispose();
  };

  // Galvanized steel C/I-beam post (0.10 m wide, 1.0 m unit tall, 0.08 m deep)
  appendBox(0.10, 1.0, 0.02, 0, 0, -0.03);
  appendBox(0.10, 1.0, 0.02, 0, 0, 0.03);
  appendBox(0.024, 1.0, 0.06, 0, 0, 0);
  // Spacer block projecting toward the W-beam (+Z local faces the road)
  appendBox(0.085, 0.24, 0.11, 0, 0.08, 0.085);

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  g.computeBoundingSphere();
  return g;
}

/**
 * Builds a single low-poly bevel-framed rectangular chevron sign board (0.60 m x 0.75 m)
 * + galvanized steel support post in local space where:
 *  - Board center sits at y = 0, front face points along +Z
 *  - Post runs downward from y = -0.15 to y = -2.0 (instanced matrix scales/positions it cleanly)
 * Front face uses UV [0..0.75], all other faces (sides, back, post) use UV [0.78..0.98] metallic grey.
 */
function createChevronUnitGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const appendPart = (
    geom: THREE.BufferGeometry,
    frontOnlyChevronUv: boolean
  ) => {
    const pos = geom.getAttribute('position');
    const nrm = geom.getAttribute('normal');
    const uv = geom.getAttribute('uv');
    const idx = geom.getIndex();
    const base = positions.length / 3;
    for (let i = 0; i < pos.count; i++) {
      const nx = nrm.getX(i);
      const ny = nrm.getY(i);
      const nz = nrm.getZ(i);
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(nx, ny, nz);
      if (frontOnlyChevronUv && nz > 0.9) {
        uvs.push(uv.getX(i) * 0.75, uv.getY(i));
      } else {
        uvs.push(0.78 + uv.getX(i) * 0.18, uv.getY(i));
      }
    }
    if (idx) {
      for (let i = 0; i < idx.count; i++) {
        indices.push(base + idx.getX(i));
      }
    }
    geom.dispose();
  };

  // Sign panel (0.60 x 0.75 x 0.032 m) — front face carries the chevron graphic
  const board = new THREE.BoxGeometry(CHEVRON_BOARD_WIDTH_M, CHEVRON_BOARD_HEIGHT_M, 0.032);
  appendPart(board, true);

  // Subtle metallic bevel frame backing behind the sign edges
  const frame = new THREE.BoxGeometry(
    CHEVRON_BOARD_WIDTH_M + 0.032,
    CHEVRON_BOARD_HEIGHT_M + 0.032,
    0.018
  );
  frame.translate(0, 0, -0.016);
  appendPart(frame, false);

  // Galvanized steel mounting post anchored deeply into the verge/slope
  // (fixed length avoids stretching the 0.60x0.75 m chevron board on steep drops)
  const post = new THREE.BoxGeometry(0.056, 3.2, 0.056);
  post.translate(0, -1.6 - 0.12, -0.042);
  appendPart(post, false);

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  merged.setIndex(indices);
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Manages the 4-draw-call World Engine V2 roadside furniture layer:
 *   1. Merged corrugated W-beam guardrails (`Mesh`)
 *   2. Steel I-beam posts & spacer blocks (`InstancedMesh`)
 *   3. Left-pointing switchback chevron signs (`InstancedMesh`)
 *   4. Right-pointing switchback chevron signs (`InstancedMesh`)
 */
export class RoadsideFurnitureV2 {
  public readonly root = new THREE.Group();

  private readonly metalMaterial: THREE.MeshStandardMaterial;
  private readonly metalAlbedo: THREE.CanvasTexture | null;
  private readonly metalRoughness: THREE.CanvasTexture | null;
  private readonly postGeometry: THREE.BufferGeometry;

  private readonly leftChevronTex: THREE.CanvasTexture | null;
  private readonly rightChevronTex: THREE.CanvasTexture | null;
  private readonly leftChevronMat: THREE.MeshStandardMaterial;
  private readonly rightChevronMat: THREE.MeshStandardMaterial;
  private readonly chevronGeometry: THREE.BufferGeometry;

  private railMesh: THREE.Mesh | null = null;
  private railGeometry: THREE.BufferGeometry | null = null;
  private postsMesh: THREE.InstancedMesh | null = null;
  private leftChevronsMesh: THREE.InstancedMesh | null = null;
  private rightChevronsMesh: THREE.InstancedMesh | null = null;

  private presetTier: GraphicsPresetTier;
  private lastStats: RoadsideFurnitureV2Stats = {
    guardrailRuns: 0,
    guardrailVertices: 0,
    guardrailTriangles: 0,
    guardrailPosts: 0,
    switchbackCurves: 0,
    leftChevrons: 0,
    rightChevrons: 0,
    drawCalls: 0,
  };
  private disposed = false;

  constructor(presetTier: GraphicsPresetTier = 'high', maxAnisotropy = 4) {
    this.root.name = 'v2-roadside-furniture';
    this.presetTier = presetTier;

    const metalTextures = createGalvanizedMetalTextures(maxAnisotropy);
    this.metalAlbedo = metalTextures?.albedo ?? null;
    this.metalRoughness = metalTextures?.roughnessMap ?? null;

    this.metalMaterial = new THREE.MeshStandardMaterial({
      color: 0xb8c0c6,
      metalness: 0.78,
      roughness: 0.36,
      side: THREE.DoubleSide,
      ...(this.metalAlbedo ? { map: this.metalAlbedo } : {}),
      ...(this.metalRoughness ? { roughnessMap: this.metalRoughness } : {}),
    });
    this.postGeometry = createPostAndSpacerGeometry();

    this.leftChevronTex = createChevronSignTexture('left', maxAnisotropy);
    this.rightChevronTex = createChevronSignTexture('right', maxAnisotropy);
    this.leftChevronMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.48,
      metalness: 0.15,
      ...(this.leftChevronTex ? { map: this.leftChevronTex } : {}),
    });
    this.rightChevronMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.48,
      metalness: 0.15,
      ...(this.rightChevronTex ? { map: this.rightChevronTex } : {}),
    });
    this.chevronGeometry = createChevronUnitGeometry();
  }

  public setGraphicsPreset(tier: GraphicsPresetTier): void {
    this.presetTier = tier;
    const castShadow = tier !== 'low';
    if (this.railMesh) this.railMesh.castShadow = castShadow;
    if (this.postsMesh) this.postsMesh.castShadow = castShadow;
    if (this.leftChevronsMesh) this.leftChevronsMesh.castShadow = castShadow;
    if (this.rightChevronsMesh) this.rightChevronsMesh.castShadow = castShadow;
  }

  public buildForCourse(
    spline: CourseSpline3D,
    course: CourseRoute | null | undefined,
    terrainHeightSampler?: TerrainHeightSampler | null
  ): RoadsideFurnitureV2Stats {
    if (this.disposed) return this.lastStats;
    this.clear();

    const castShadow = this.presetTier !== 'low';
    const runs = detectGuardrailRuns(spline, course, this.presetTier, terrainHeightSampler);
    const builtRail = buildWBeamGuardrailGeometry(runs, spline, course);

    let drawCalls = 0;

    if (builtRail.vertexCount > 0 && builtRail.triangleCount > 0) {
      this.railGeometry = builtRail.geometry;
      this.railMesh = new THREE.Mesh(this.railGeometry, this.metalMaterial);
      this.railMesh.name = 'v2-wbeam-guardrails';
      this.railMesh.castShadow = castShadow;
      this.railMesh.receiveShadow = true;
      this.railMesh.matrixAutoUpdate = false;
      this.railMesh.updateMatrix();
      this.root.add(this.railMesh);
      drawCalls++;
    } else {
      builtRail.geometry.dispose();
    }

    const dummy = new THREE.Object3D();

    if (builtRail.posts.length > 0) {
      this.postsMesh = new THREE.InstancedMesh(
        this.postGeometry,
        this.metalMaterial,
        builtRail.posts.length
      );
      this.postsMesh.name = 'v2-guardrail-posts';
      this.postsMesh.castShadow = castShadow;
      this.postsMesh.receiveShadow = true;
      this.postsMesh.frustumCulled = false;

      for (let i = 0; i < builtRail.posts.length; i++) {
        const p = builtRail.posts[i];
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(0, p.yaw, 0);
        dummy.scale.set(1, p.heightM, 1);
        dummy.updateMatrix();
        this.postsMesh.setMatrixAt(i, dummy.matrix);
      }
      this.postsMesh.instanceMatrix.needsUpdate = true;
      this.root.add(this.postsMesh);
      drawCalls++;
    }

    const curves = detectSwitchbackCurves(spline, course, this.presetTier);
    const chevrons = computeChevronPlacements(
      curves,
      runs,
      spline,
      course,
      terrainHeightSampler
    );
    const leftList: ChevronPlacement[] = [];
    const rightList: ChevronPlacement[] = [];
    for (let i = 0; i < chevrons.length; i++) {
      if (chevrons[i].arrowDirection === 'left') {
        leftList.push(chevrons[i]);
      } else {
        rightList.push(chevrons[i]);
      }
    }

    if (leftList.length > 0) {
      this.leftChevronsMesh = new THREE.InstancedMesh(
        this.chevronGeometry,
        this.leftChevronMat,
        leftList.length
      );
      this.leftChevronsMesh.name = 'v2-chevrons-left';
      this.leftChevronsMesh.castShadow = castShadow;
      this.leftChevronsMesh.receiveShadow = true;
      this.leftChevronsMesh.frustumCulled = false;

      for (let i = 0; i < leftList.length; i++) {
        const c = leftList[i];
        dummy.position.set(c.x, c.boardCenterY, c.z);
        dummy.rotation.set(0, c.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        this.leftChevronsMesh.setMatrixAt(i, dummy.matrix);
      }
      this.leftChevronsMesh.instanceMatrix.needsUpdate = true;
      this.root.add(this.leftChevronsMesh);
      drawCalls++;
    }

    if (rightList.length > 0) {
      this.rightChevronsMesh = new THREE.InstancedMesh(
        this.chevronGeometry,
        this.rightChevronMat,
        rightList.length
      );
      this.rightChevronsMesh.name = 'v2-chevrons-right';
      this.rightChevronsMesh.castShadow = castShadow;
      this.rightChevronsMesh.receiveShadow = true;
      this.rightChevronsMesh.frustumCulled = false;

      for (let i = 0; i < rightList.length; i++) {
        const c = rightList[i];
        dummy.position.set(c.x, c.boardCenterY, c.z);
        dummy.rotation.set(0, c.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        this.rightChevronsMesh.setMatrixAt(i, dummy.matrix);
      }
      this.rightChevronsMesh.instanceMatrix.needsUpdate = true;
      this.root.add(this.rightChevronsMesh);
      drawCalls++;
    }

    this.lastStats = {
      guardrailRuns: runs.length,
      guardrailVertices: builtRail.vertexCount,
      guardrailTriangles: builtRail.triangleCount,
      guardrailPosts: builtRail.posts.length,
      switchbackCurves: curves.length,
      leftChevrons: leftList.length,
      rightChevrons: rightList.length,
      drawCalls,
    };
    return this.lastStats;
  }

  public getStats(): RoadsideFurnitureV2Stats {
    return { ...this.lastStats };
  }

  public clear(): void {
    if (this.railMesh) {
      this.root.remove(this.railMesh);
      this.railMesh = null;
    }
    if (this.railGeometry) {
      this.railGeometry.dispose();
      this.railGeometry = null;
    }
    if (this.postsMesh) {
      this.root.remove(this.postsMesh);
      this.postsMesh.dispose();
      this.postsMesh = null;
    }
    if (this.leftChevronsMesh) {
      this.root.remove(this.leftChevronsMesh);
      this.leftChevronsMesh.dispose();
      this.leftChevronsMesh = null;
    }
    if (this.rightChevronsMesh) {
      this.root.remove(this.rightChevronsMesh);
      this.rightChevronsMesh.dispose();
      this.rightChevronsMesh = null;
    }
    this.lastStats = {
      guardrailRuns: 0,
      guardrailVertices: 0,
      guardrailTriangles: 0,
      guardrailPosts: 0,
      switchbackCurves: 0,
      leftChevrons: 0,
      rightChevrons: 0,
      drawCalls: 0,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
    this.postGeometry.dispose();
    this.chevronGeometry.dispose();
    this.metalMaterial.dispose();
    this.metalAlbedo?.dispose();
    this.metalRoughness?.dispose();
    this.leftChevronMat.dispose();
    this.rightChevronMat.dispose();
    this.leftChevronTex?.dispose();
    this.rightChevronTex?.dispose();
  }
}
