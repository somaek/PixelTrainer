/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Extracts `RoadSegment2D[]` from `CourseSpline3D` (respecting existing bridge/tunnel
 * `structureSpans`, elevated road crossings, surface-dependent half-widths, and smoothed elevations)
 * for World Engine V2 terrain chunk road-carving and shoulder masking.
 */

import {
  CourseSpline3D,
  createRoadFrame3D,
} from '../game/render3d/courseSpline3d.ts';
import {
  COBBLE_ROAD_HALF_WIDTH_METERS,
  RIBINOU_ROAD_HALF_WIDTH_METERS,
  ROAD_HALF_WIDTH_METERS,
  STERRATO_ROAD_HALF_WIDTH_METERS,
} from '../game/render3d/roadMeshBuilder.ts';
import type { CourseRoute, RouteStructureSpan } from '../game/types.ts';
import type { RoadSegment2D } from './terrainTypes.ts';

export interface ExtractRoadSegmentsOptions {
  /** Sampling step along the spline in meters (defaults to `spline.stepM`, clamped to 2.5..10m). */
  stepM?: number;
  /** Default half-width (m) when no narrower surface sector applies. */
  defaultHalfWidthM?: number;
  /** Optional XZ bounds filter (only segments overlapping `[minX-padM .. maxX+padM] x [minZ-padM .. maxZ+padM]` are returned). */
  bounds?: {
    minX: number;
    minZ: number;
    maxX: number;
    maxZ: number;
    padM?: number;
  };
  /** Optional extra bridge/tunnel distance intervals in meters. */
  extraBridgeOrTunnelSpans?: ReadonlyArray<{ startM: number; endM: number }>;
}

function resolveRoadHalfWidthAtDist(
  distM: number,
  course: CourseRoute | null | undefined,
  defaultHalfWidthM: number
): number {
  if (!course || !Array.isArray(course.sectors) || course.sectors.length === 0) {
    return defaultHalfWidthM;
  }
  const distKm = distM * 0.001;
  for (let i = 0; i < course.sectors.length; i++) {
    const sector = course.sectors[i];
    if (distKm >= sector.startKm && distKm <= sector.endKm) {
      if (sector.roadType === 'cobbles') return COBBLE_ROAD_HALF_WIDTH_METERS;
      if (sector.roadType === 'sterrato') return STERRATO_ROAD_HALF_WIDTH_METERS;
      if (sector.roadType === 'ribinou') return RIBINOU_ROAD_HALF_WIDTH_METERS;
      return defaultHalfWidthM;
    }
  }
  return defaultHalfWidthM;
}

function isDistInBridgeOrTunnelSpan(
  distM: number,
  structureSpans: ReadonlyArray<RouteStructureSpan> | undefined,
  extraSpans: ReadonlyArray<{ startM: number; endM: number }> | undefined
): boolean {
  if (structureSpans) {
    for (let i = 0; i < structureSpans.length; i++) {
      const span = structureSpans[i];
      if (
        (span.type === 'bridge' || span.type === 'tunnel') &&
        distM >= span.startM &&
        distM <= span.endM
      ) {
        return true;
      }
    }
  }
  if (extraSpans) {
    for (let i = 0; i < extraSpans.length; i++) {
      const span = extraSpans[i];
      if (distM >= span.startM && distM <= span.endM) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Extracts planar road centerline segments with smoothed elevations, surface-aware half-widths,
 * and bridge/tunnel flags from an existing `CourseSpline3D`.
 */
export function extractRoadSegmentsFromSpline(
  spline: CourseSpline3D,
  course?: CourseRoute | null,
  options: ExtractRoadSegmentsOptions = {}
): RoadSegment2D[] {
  const defaultHalfWidthM =
    typeof options.defaultHalfWidthM === 'number' && options.defaultHalfWidthM > 0
      ? options.defaultHalfWidthM
      : ROAD_HALF_WIDTH_METERS;
  const stepM = Math.max(2.0, Math.min(10.0, options.stepM ?? Math.max(spline.stepM, 4.0)));

  const startDistM = spline.minDistM;
  // For multi-lap circuits, sample only the canonical first pass so identical overlapping laps don't duplicate segments
  const maxCanonicalDistM =
    spline.hasWrappedLeadOut && spline.circuitLoopLengthM > 0
      ? Math.min(spline.maxDistM, spline.circuitRejoinDistM + spline.circuitLoopLengthM)
      : spline.maxDistM;

  const structureSpans = course?.structureSpans;
  const extraSpans = options.extraBridgeOrTunnelSpans;
  const bounds = options.bounds;
  const padM = bounds?.padM ?? 24.0;
  const bMinX = bounds ? bounds.minX - padM : -Infinity;
  const bMaxX = bounds ? bounds.maxX + padM : Infinity;
  const bMinZ = bounds ? bounds.minZ - padM : -Infinity;
  const bMaxZ = bounds ? bounds.maxZ + padM : Infinity;

  const segments: RoadSegment2D[] = [];
  const frameA = createRoadFrame3D();
  const frameB = createRoadFrame3D();

  const spanLen = maxCanonicalDistM - startDistM;
  if (spanLen <= 0.1) return segments;

  const numSteps = Math.max(1, Math.ceil(spanLen / stepM));
  spline.sampleRoadFrame(startDistM, 0, frameA);

  for (let i = 1; i <= numSteps; i++) {
    const d0 = startDistM + ((i - 1) * spanLen) / numSteps;
    const d1 = startDistM + (i * spanLen) / numSteps;
    spline.sampleRoadFrame(d1, 0, frameB);

    const x0 = frameA.position.x;
    const y0 = frameA.position.y;
    const z0 = frameA.position.z;
    const x1 = frameB.position.x;
    const y1 = frameB.position.y;
    const z1 = frameB.position.z;

    const segLen = Math.hypot(x1 - x0, z1 - z0);
    if (
      segLen >= 0.05 &&
      Math.max(x0, x1) >= bMinX &&
      Math.min(x0, x1) <= bMaxX &&
      Math.max(z0, z1) >= bMinZ &&
      Math.min(z0, z1) <= bMaxZ
    ) {
      const midDist = 0.5 * (d0 + d1);
      const halfWidth = resolveRoadHalfWidthAtDist(midDist, course, defaultHalfWidthM);
      const isElevatedCrossing =
        spline.getCrossingSecondaryLiftAtDistance(midDist) > 0.35;
      const isBridgeOrTunnel =
        isElevatedCrossing ||
        isDistInBridgeOrTunnelSpan(midDist, structureSpans, extraSpans);

      const hasLeftRetainingWall = spline.hasRetainingWallAtDistance(midDist, -1);
      const hasRightRetainingWall = spline.hasRetainingWallAtDistance(midDist, 1);

      segments.push({
        x0,
        z0,
        y0,
        x1,
        z1,
        y1,
        halfWidth,
        isBridgeOrTunnel,
        hasLeftRetainingWall,
        hasRightRetainingWall,
      });
    }

    // Advance frameA <- frameB without allocating
    frameA.position.x = x1;
    frameA.position.y = y1;
    frameA.position.z = z1;
  }

  return segments;
}
