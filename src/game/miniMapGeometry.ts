/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { PelotonGroup, RiderState } from './types.ts';
import type { MiniMapOrientationMode, MiniMapZoomMode } from './hudDisplayPrefs.ts';
import { latLonToWorldTileCoords } from './terrariumDem.ts';

const METERS_PER_DEGREE_LAT = 111194.92664455873;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const TWO_PI = Math.PI * 2;

export interface MiniMapPolylinePoint {
  distM: number;
  x: number;
  z: number;
}

export interface MiniMapCourseData {
  points: MiniMapPolylinePoint[];
  totalDistanceM: number;
  hasRealGeo: boolean;
  originLat: number;
  originLon: number;
  cosMeanLat: number;
  finishX: number;
  finishZ: number;
}

/**
 * Minimal structural interface matching CourseSpline3D so miniMapGeometry stays
 * pure and testable without importing Three.js or WebGL.
 */
export interface MiniMapSplineLike {
  readonly hasRealGeo: boolean;
  readonly originLat: number;
  readonly originLon: number;
  readonly meanLat: number;
  readonly minDistM: number;
  readonly maxDistM: number;
  sampleRoadFrame(
    distM: number,
    lateralOffsetM: number,
    outFrame: {
      position: { x: number; y: number; z: number };
      tangent: { x: number; y: number; z: number };
      right: { x: number; y: number; z: number };
      up: { x: number; y: number; z: number };
      grade: number;
      curvature: number;
      overlapType: unknown;
      isCanonicalPass: boolean;
      twoWayBlend: number;
    }
  ): unknown;
}

export interface MiniMapZoomConfig {
  mode: MiniMapZoomMode;
  /** Visible ground height in meters across the mini-map viewport (height-anchored for consistent forward lookahead). */
  spanMeters: number;
  /** Primary Esri World Imagery zoom tier. */
  targetTileZoom: number;
  /** Zoom tiers drawn from coarse to fine so cached 3D terrain tiles appear immediately. */
  drawZoomLayers: readonly number[];
  /** Scale bar length in meters displayed in the bottom-left corner. */
  scaleBarMeters: number;
  /** Human-readable scale bar label. */
  scaleBarLabel: string;
}

export const MINI_MAP_ZOOM_CONFIGS: Record<MiniMapZoomMode, MiniMapZoomConfig> = {
  local: {
    mode: 'local',
    spanMeters: 650,
    targetTileZoom: 15,
    drawZoomLayers: [12, 13, 14, 15],
    scaleBarMeters: 200,
    scaleBarLabel: '200m',
  },
  wide: {
    mode: 'wide',
    spanMeters: 2200,
    targetTileZoom: 12,
    drawZoomLayers: [11, 12],
    scaleBarMeters: 1000,
    scaleBarLabel: '1km',
  },
};

export interface MiniMapViewportTransform {
  centerX: number;
  centerZ: number;
  anchorPxX: number;
  anchorPxY: number;
  pxPerMeter: number;
  /** Canvas rotation (radians) applied around the anchor point. 0 in North-Up, -bearingRad in Heading-Up. */
  mapRotationRad: number;
  /** Player chevron rotation (radians) clockwise from screen UP. 0 in Heading-Up, +bearingRad in North-Up. */
  playerArrowRotationRad: number;
  /** Compass North needle rotation (radians) clockwise from screen UP. */
  northNeedleRotationRad: number;
}

export interface MiniMapTileRect {
  z: number;
  tx: number;
  ty: number;
  wrappedTx: number;
  key: string;
  /** World-meter bounds matching CourseSpline3D (+X = East, +Z = South). */
  worldMinX: number;
  worldMaxX: number;
  worldMinZ: number;
  worldMaxZ: number;
}

export type MiniMapGroupRole = 'player-group' | 'lead' | 'peloton' | 'chase' | 'dropped';

export interface MiniMapGroupMarker {
  id: string;
  name: string;
  role: MiniMapGroupRole;
  riderCount: number;
  distM: number;
  x: number;
  z: number;
  isAheadOfPlayer: boolean;
  radiusPx: number;
  label: string;
}

export interface MiniMapTeammateMarker {
  riderId: string;
  name: string;
  distM: number;
  x: number;
  z: number;
  jerseyColor: string;
  isProtectedLeader: boolean;
}

export interface MiniMapSampledPose {
  x: number;
  z: number;
  bearingRad: number;
}

/**
 * Normalizes an angle to (-PI, PI].
 */
export function normalizeAngleRad(rad: number): number {
  let a = rad % TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  if (a <= -Math.PI) a += TWO_PI;
  return a;
}

/**
 * Smoothly steps `currentRad` toward `targetRad` along the shortest angular arc.
 */
export function dampAngleRad(
  currentRad: number,
  targetRad: number,
  dtSec: number,
  lambda = 8.0
): number {
  if (!Number.isFinite(currentRad)) return normalizeAngleRad(targetRad);
  if (!Number.isFinite(targetRad)) return normalizeAngleRad(currentRad);
  const clampedDt = Math.max(0, Math.min(0.25, dtSec));
  const delta = normalizeAngleRad(targetRad - currentRad);
  if (Math.abs(delta) < 1e-4) return normalizeAngleRad(targetRad);
  const alpha = 1 - Math.exp(-Math.max(0.1, lambda) * clampedDt);
  return normalizeAngleRad(currentRad + delta * alpha);
}

/**
 * Computes clockwise compass bearing from North `(0, -1)` in CourseSpline3D XZ space
 * (`+X = East`, `-Z = North`, `+Z = South`).
 * - North (0, -1) -> 0
 * - East  (1,  0) -> +PI/2
 * - South (0,  1) -> PI
 * - West (-1,  0) -> -PI/2
 */
export function tangentXZToBearingRad(tx: number, tz: number): number {
  if (Math.hypot(tx, tz) < 1e-7) return 0;
  return Math.atan2(tx, -tz);
}

/**
 * Inverse of CourseSpline3D's local XZ equirectangular projection.
 */
export function localXZToLatLon(
  x: number,
  z: number,
  originLat: number,
  originLon: number,
  cosMeanLat: number
): { lat: number; lon: number } {
  const safeCos = Math.max(0.05, Math.abs(cosMeanLat));
  return {
    lat: originLat - z / METERS_PER_DEGREE_LAT,
    lon: originLon + x / (METERS_PER_DEGREE_LAT * safeCos),
  };
}

/**
 * Forward equirectangular projection from (lat, lon) into CourseSpline3D local XZ meters.
 */
export function latLonToLocalXZ(
  lat: number,
  lon: number,
  originLat: number,
  originLon: number,
  cosMeanLat: number
): { x: number; z: number } {
  const safeCos = Math.max(0.05, Math.abs(cosMeanLat));
  return {
    x: (lon - originLon) * METERS_PER_DEGREE_LAT * safeCos,
    z: (originLat - lat) * METERS_PER_DEGREE_LAT,
  };
}

/**
 * Converts a Web Mercator tile edge index `(tx, ty)` at zoom `z` to `(lat, lon)` degrees.
 */
export function webMercatorTileCornerToLatLon(
  tx: number,
  ty: number,
  z: number
): { lat: number; lon: number } {
  const n = Math.pow(2, z);
  const lon = (tx / n) * 360 - 180;
  const mercY = Math.PI * (1 - (2 * ty) / n);
  const lat = Math.atan(Math.sinh(mercY)) * RAD_TO_DEG;
  return { lat, lon };
}

/**
 * Builds the viewport transform for rendering the mini-map onto a CSS-pixel canvas.
 * Scale is anchored to viewport height so wide rectangular docks preserve generous
 * forward lookahead while revealing extra lateral road/terrain context.
 * In Heading-Up mode, the player is anchored slightly below center (64% down) for extra
 * forward corner/breakaway lookahead, and the world rotates by `-bearingRad`.
 * In North-Up mode, the player is centered (50%, 50%) and the player chevron rotates by `+bearingRad`.
 */
export function computeMiniMapViewportTransform(params: {
  playerX: number;
  playerZ: number;
  bearingRad: number;
  orientation: MiniMapOrientationMode;
  zoomMode: MiniMapZoomMode;
  viewportSizePx: number;
  viewportWidthPx?: number;
  viewportHeightPx?: number;
}): MiniMapViewportTransform {
  const heightPx = Math.max(64, params.viewportHeightPx ?? params.viewportSizePx);
  const widthPx = Math.max(64, params.viewportWidthPx ?? params.viewportSizePx);
  const zoomCfg = MINI_MAP_ZOOM_CONFIGS[params.zoomMode] ?? MINI_MAP_ZOOM_CONFIGS.local;
  const pxPerMeter = heightPx / zoomCfg.spanMeters;
  const bearing = normalizeAngleRad(params.bearingRad);

  if (params.orientation === 'north-up') {
    return {
      centerX: params.playerX,
      centerZ: params.playerZ,
      anchorPxX: widthPx * 0.5,
      anchorPxY: heightPx * 0.5,
      pxPerMeter,
      mapRotationRad: 0,
      playerArrowRotationRad: bearing,
      northNeedleRotationRad: 0,
    };
  }

  return {
    centerX: params.playerX,
    centerZ: params.playerZ,
    anchorPxX: widthPx * 0.5,
    anchorPxY: heightPx * 0.64,
    pxPerMeter,
    mapRotationRad: -bearing,
    playerArrowRotationRad: 0,
    northNeedleRotationRad: -bearing,
  };
}

/**
 * Projects a world `(x, z)` meter coordinate into mini-map canvas CSS pixels.
 */
export function projectWorldToMiniMapPx(
  worldX: number,
  worldZ: number,
  transform: MiniMapViewportTransform
): { px: number; py: number } {
  const dx = worldX - transform.centerX;
  const dz = worldZ - transform.centerZ;
  const cosR = Math.cos(transform.mapRotationRad);
  const sinR = Math.sin(transform.mapRotationRad);
  const rx = dx * cosR - dz * sinR;
  const ry = dx * sinR + dz * cosR;
  return {
    px: transform.anchorPxX + rx * transform.pxPerMeter,
    py: transform.anchorPxY + ry * transform.pxPerMeter,
  };
}

/**
 * Computes the list of Web Mercator Esri satellite tiles needed to cover the rotated
 * mini-map viewport at zoom `zoom`, along with each tile's exact world-meter bounds.
 */
export function computeVisibleSatelliteTiles(params: {
  centerX: number;
  centerZ: number;
  spanMeters: number;
  zoom: number;
  originLat: number;
  originLon: number;
  cosMeanLat: number;
  viewportWidthPx?: number;
  viewportHeightPx?: number;
}): MiniMapTileRect[] {
  const {
    centerX,
    centerZ,
    spanMeters,
    zoom,
    originLat,
    originLon,
    cosMeanLat,
    viewportWidthPx,
    viewportHeightPx,
  } = params;
  // Cover full rotated diagonal + forward-offset anchor (0.64 * height + half width)
  let radiusM: number;
  if (
    typeof viewportWidthPx === 'number' &&
    typeof viewportHeightPx === 'number' &&
    viewportWidthPx > 0 &&
    viewportHeightPx > 0
  ) {
    const pxPerMeter = viewportHeightPx / Math.max(1, spanMeters);
    const diagPx = Math.hypot(viewportWidthPx * 0.5, viewportHeightPx * 0.65);
    radiusM = Math.max(150, (diagPx / Math.max(1e-5, pxPerMeter)) * 1.12);
  } else {
    radiusM = Math.max(150, spanMeters * 0.92);
  }

  // Remember: -Z is North (higher lat), +Z is South (lower lat)
  const nw = localXZToLatLon(centerX - radiusM, centerZ - radiusM, originLat, originLon, cosMeanLat);
  const se = localXZToLatLon(centerX + radiusM, centerZ + radiusM, originLat, originLon, cosMeanLat);

  const tl = latLonToWorldTileCoords(nw.lat, nw.lon, zoom);
  const br = latLonToWorldTileCoords(se.lat, se.lon, zoom);

  const minTx = Math.floor(Math.min(tl.xFloat, br.xFloat));
  const maxTx = Math.floor(Math.max(tl.xFloat, br.xFloat));
  const minTy = Math.floor(Math.min(tl.yFloat, br.yFloat));
  const maxTy = Math.floor(Math.max(tl.yFloat, br.yFloat));
  const n = 1 << zoom;

  const tiles: MiniMapTileRect[] = [];
  for (let tx = minTx; tx <= maxTx; tx++) {
    const wrappedTx = ((tx % n) + n) % n;
    for (let ty = minTy; ty <= maxTy; ty++) {
      if (ty < 0 || ty >= n) continue;
      const cNW = webMercatorTileCornerToLatLon(tx, ty, zoom);
      const cSE = webMercatorTileCornerToLatLon(tx + 1, ty + 1, zoom);
      const wNW = latLonToLocalXZ(cNW.lat, cNW.lon, originLat, originLon, cosMeanLat);
      const wSE = latLonToLocalXZ(cSE.lat, cSE.lon, originLat, originLon, cosMeanLat);
      tiles.push({
        z: zoom,
        tx,
        ty,
        wrappedTx,
        key: `sat:${zoom}/${wrappedTx}/${ty}`,
        worldMinX: Math.min(wNW.x, wSE.x),
        worldMaxX: Math.max(wNW.x, wSE.x),
        worldMinZ: Math.min(wNW.z, wSE.z),
        worldMaxZ: Math.max(wNW.z, wSE.z),
      });
    }
  }
  return tiles;
}

/**
 * Samples a compact, distance-ordered 2D polyline from the active 3D course spline
 * (typically ~20-35m spacing, capped at maxPoints for fast <0.3ms Canvas rendering).
 */
export function buildMiniMapCourseDataFromSpline(
  spline: MiniMapSplineLike,
  totalDistanceM: number,
  maxPoints = 3200
): MiniMapCourseData {
  const safeTotalM = Math.max(100, Number.isFinite(totalDistanceM) ? totalDistanceM : 1000);
  const stepM = Math.max(18, Math.ceil(safeTotalM / Math.max(200, maxPoints)));
  const points: MiniMapPolylinePoint[] = [];

  const frame = {
    position: { x: 0, y: 0, z: 0 },
    tangent: { x: 0, y: 0, z: -1 },
    right: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 1, z: 0 },
    grade: 0,
    curvature: 0,
    overlapType: 'none',
    isCanonicalPass: true,
    twoWayBlend: 0,
  };

  for (let d = 0; d < safeTotalM; d += stepM) {
    spline.sampleRoadFrame(d, 0, frame);
    points.push({ distM: d, x: frame.position.x, z: frame.position.z });
  }
  spline.sampleRoadFrame(safeTotalM, 0, frame);
  const finishX = frame.position.x;
  const finishZ = frame.position.z;
  points.push({ distM: safeTotalM, x: finishX, z: finishZ });

  return {
    points,
    totalDistanceM: safeTotalM,
    hasRealGeo: spline.hasRealGeo,
    originLat: spline.originLat,
    originLon: spline.originLon,
    cosMeanLat: Math.max(0.05, Math.cos(spline.meanLat * DEG_TO_RAD)),
    finishX,
    finishZ,
  };
}

/**
 * Fallback course polyline when no 3D spline is available yet (e.g. initial mount or pure 2D mode).
 * Builds a clean northbound straight line from `0` to `totalDistanceM`.
 */
export function buildFallbackMiniMapCourseData(totalDistanceM: number): MiniMapCourseData {
  const safeTotalM = Math.max(100, Number.isFinite(totalDistanceM) ? totalDistanceM : 1000);
  const stepM = Math.max(50, Math.ceil(safeTotalM / 400));
  const points: MiniMapPolylinePoint[] = [];
  for (let d = 0; d < safeTotalM; d += stepM) {
    points.push({ distM: d, x: 0, z: -d });
  }
  points.push({ distM: safeTotalM, x: 0, z: -safeTotalM });
  return {
    points,
    totalDistanceM: safeTotalM,
    hasRealGeo: false,
    originLat: 45,
    originLon: 0,
    cosMeanLat: Math.cos(45 * DEG_TO_RAD),
    finishX: 0,
    finishZ: -safeTotalM,
  };
}

/**
 * Binary-search interpolation along `courseData.points` for any course distance in meters.
 * Also returns the forward compass bearing along the local road segment.
 */
export function sampleMiniMapCoursePose(
  courseData: MiniMapCourseData,
  distM: number
): MiniMapSampledPose {
  const pts = courseData.points;
  if (pts.length === 0) return { x: 0, z: 0, bearingRad: 0 };
  if (pts.length === 1) return { x: pts[0].x, z: pts[0].z, bearingRad: 0 };

  const clampedD = Math.max(pts[0].distM, Math.min(pts[pts.length - 1].distM, distM));
  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].distM <= clampedD) lo = mid;
    else hi = mid;
  }

  const a = pts[lo];
  const b = pts[hi];
  const segLen = b.distM - a.distM;
  const t = segLen > 1e-6 ? (clampedD - a.distM) / segLen : 0;
  const x = a.x + (b.x - a.x) * t;
  const z = a.z + (b.z - a.z) * t;

  // Smooth tangent lookahead (~40m ahead vs ~15m behind) so heading stays stable through micro-kinks
  const lookBehindIdx = Math.max(0, lo - 1);
  const lookAheadIdx = Math.min(pts.length - 1, hi + 1);
  const tx = pts[lookAheadIdx].x - pts[lookBehindIdx].x;
  const tz = pts[lookAheadIdx].z - pts[lookBehindIdx].z;
  const bearingRad = tangentXZToBearingRad(tx, tz);

  return { x, z, bearingRad };
}

/**
 * Builds map-projected markers for every active race group (breakaways, peloton, chase, dropped).
 * Uses each group's median active-rider distance so dots represent the body of the group.
 */
export function buildMiniMapGroupMarkers(params: {
  groups: ReadonlyArray<PelotonGroup>;
  allRiders: ReadonlyArray<RiderState>;
  player: RiderState;
  courseData: MiniMapCourseData;
}): MiniMapGroupMarker[] {
  const { groups, allRiders, player, courseData } = params;
  if (!groups || groups.length === 0) return [];

  const riderById = new Map<string, RiderState>();
  for (let i = 0; i < allRiders.length; i++) {
    riderById.set(allRiders[i].id, allRiders[i]);
  }

  // Identify the largest active group as the main peloton when field has multiple groups
  let largestGroupId: string | null = null;
  let largestCount = 0;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (g.riderIds.length > largestCount) {
      largestCount = g.riderIds.length;
      largestGroupId = g.id;
    }
  }

  const markers: MiniMapGroupMarker[] = [];
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const activeDists: number[] = [];
    let containsPlayer = false;

    for (let rIdx = 0; rIdx < g.riderIds.length; rIdx++) {
      const rId = g.riderIds[rIdx];
      if (rId === player.id) containsPlayer = true;
      const rider = riderById.get(rId);
      if (rider && !rider.hasFinished) {
        activeDists.push(rider.distance);
      }
    }

    if (activeDists.length === 0) continue;
    activeDists.sort((a, b) => a - b);
    const medianDistM = activeDists[Math.floor(activeDists.length / 2)];
    const pose = sampleMiniMapCoursePose(courseData, medianDistM);

    const isAheadOfPlayer = medianDistM >= player.distance;
    let role: MiniMapGroupRole;
    if (containsPlayer) {
      role = 'player-group';
    } else if (i === 0 && isAheadOfPlayer) {
      role = 'lead';
    } else if (g.id === largestGroupId && activeDists.length >= 8) {
      role = 'peloton';
    } else if (isAheadOfPlayer) {
      role = 'chase';
    } else {
      role = 'dropped';
    }

    const radiusPx = Math.min(7.2, 3.2 + Math.sqrt(activeDists.length) * 0.58);
    const label = role === 'peloton' ? 'PEL' : `G${i + 1}`;

    markers.push({
      id: g.id,
      name: g.name,
      role,
      riderCount: activeDists.length,
      distM: medianDistM,
      x: pose.x,
      z: pose.z,
      isAheadOfPlayer,
      radiusPx,
      label,
    });
  }

  return markers;
}

/**
 * Extracts active squadmates (excluding the player) for distinct diamond teammate markers,
 * flagging the protected leader (L1) when the player is riding in domestique role or has a team leader.
 */
export function buildMiniMapTeammateMarkers(params: {
  allRiders: ReadonlyArray<RiderState>;
  player: RiderState;
  courseData: MiniMapCourseData;
  protectedLeaderId?: string | null;
}): MiniMapTeammateMarker[] {
  const { allRiders, player, courseData, protectedLeaderId } = params;
  if (!player.team) return [];

  const markers: MiniMapTeammateMarker[] = [];
  for (let i = 0; i < allRiders.length; i++) {
    const r = allRiders[i];
    if (r.isPlayer || r.hasFinished) continue;
    if (r.team !== player.team) continue;

    const pose = sampleMiniMapCoursePose(courseData, r.distance);
    const isProtectedLeader = Boolean(
      (protectedLeaderId && r.id === protectedLeaderId) ||
        (!protectedLeaderId && player.teamRole === 'domestique' && r.teamRole === 'leader')
    );

    markers.push({
      riderId: r.id,
      name: r.name,
      distM: r.distance,
      x: pose.x,
      z: pose.z,
      jerseyColor: r.jerseyColor || player.jerseyColor || '#38BDF8',
      isProtectedLeader,
    });
  }

  // Draw protected leader last so it layers cleanly on top of other teammates
  markers.sort((a, b) => Number(a.isProtectedLeader) - Number(b.isProtectedLeader));
  return markers;
}

/**
 * Computes a clamped border indicator position when an important marker (e.g. lead group or finish)
 * lies outside the visible rectangular canvas bounds.
 */
export function clampMarkerToCanvasBorder(
  px: number,
  py: number,
  anchorX: number,
  anchorY: number,
  widthPx: number,
  insetPx = 9,
  heightPx?: number
): { x: number; y: number; angleRad: number; isOffscreen: boolean } {
  const hPx = heightPx ?? widthPx;
  const minX = insetPx;
  const maxX = Math.max(minX, widthPx - insetPx);
  const minY = insetPx;
  const maxY = Math.max(minY, hPx - insetPx);

  if (px >= minX && px <= maxX && py >= minY && py <= maxY) {
    return { x: px, y: py, angleRad: 0, isOffscreen: false };
  }

  const dx = px - anchorX;
  const dy = py - anchorY;
  const angleRad = Math.atan2(dy, dx);
  const scaleX = Math.abs(dx) > 1e-5 ? (dx > 0 ? (maxX - anchorX) / dx : (minX - anchorX) / dx) : Infinity;
  const scaleY = Math.abs(dy) > 1e-5 ? (dy > 0 ? (maxY - anchorY) / dy : (minY - anchorY) / dy) : Infinity;
  const t = Math.max(0, Math.min(1, Math.min(scaleX, scaleY)));
  const safeT = Number.isFinite(t) ? t : 0;

  return {
    x: Math.max(minX, Math.min(maxX, anchorX + dx * safeT)),
    y: Math.max(minY, Math.min(maxY, anchorY + dy * safeT)),
    angleRad,
    isOffscreen: true,
  };
}
