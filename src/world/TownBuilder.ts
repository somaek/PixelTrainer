/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Pure worker-side merged town geometry builder for World Engine V2.
 *
 * Converts all valid `BuildingFootprint` records inside a chunk into ONE indexed,
 * zero-copy transferable `TownMeshPayload` (`1 draw call per town chunk`):
 *  - Rejects footprints whose centroid falls in `waterMask > 0.05` or `roadMask > 0.72`.
 *  - Grounds onto the carved heightfield and sinks foundation `baseY` by `1.5 m` below
 *    the lowest terrain corner so hillside buildings on steep climbs never float.
 *  - 4- to 6-vertex footprints: oriented 2D bounding box aligned to the longest edge with
 *    walls, 2 triangular gable end walls, and 2 pitched roof planes
 *    (`ridgeHeight = clamp(min(width, depth) * 0.32, 1.4, 3.6)`).
 *  - Complex footprints (`> 6` or `3` vertices): extruded walls + safe non-self-intersecting
 *    inset `+0.4 m` pitched parapet roof (ear-clipped).
 *  - Baked vertex AO (`0.55` at ground base, `1.0` at mid-wall, `0.78` under roof eaves)
 *    and deterministic roof tint (`0.95 +/- 0.08`).
 *  - World-meter UVs (`u = wallMeters / 3.2`, `v = heightMeters / 3.0`) + `vec2 aAtlasCell`
 *    (`(col * 0.25, row * 0.25)`) for non-stretching `textureGrad` atlas tiling.
 *
 * Zero Three.js or DOM dependencies so it runs directly inside `terrainWorker.ts`
 * and is unit-testable in Node.
 */

import {
  FACADE_BELFRY_WALL_COL,
  FACADE_BELFRY_WALL_ROW,
} from './FacadeAtlas.ts';
import {
  CONTROL_TEXTURE_SIZE,
  type BuildingFootprint,
  type TownMeshPayload,
} from './terrainTypes.ts';

export const TOWN_WATER_REJECT_THRESHOLD = 0.05;
export const TOWN_ROAD_REJECT_THRESHOLD = 0.72;
export const TOWN_OSM_PAVED_REJECT_THRESHOLD = 0.55;
export const TOWN_BASEMENT_SINK_METERS = 1.5;
export const TOWN_WALL_TILE_WIDTH_M = 3.2;
export const TOWN_WALL_TILE_HEIGHT_M = 3.0;
export const TOWN_AO_BASE = 0.55;
export const TOWN_AO_MID = 1.0;
export const TOWN_AO_EAVE = 0.78;

export interface BuildChunkTownMeshParams {
  minX: number;
  minZ: number;
  sizeM: number;
  segments: number;
  /** Padded `(segments + 3) x (segments + 3)` carved elevation grid (local Y meters). */
  padHeights: Float32Array;
  /** Control map edge resolution (`512` on LOD 0, `256` on LOD 1/2). */
  controlSize?: number;
  /** `controlSize * controlSize * 4` RGBA control buffer (R=GPX road, G=water, B=OSM paved, A=OSM unpaved). */
  controlRgba: Uint8Array;
  buildings: readonly BuildingFootprint[];
  /** Optional preferred roof column palette `[c0, c1, c2, c3]` (0=slate,1=terracotta,2=metal,3=shingle). */
  preferredRoofCols?: readonly [number, number, number, number];
}

interface Pt2 {
  x: number;
  z: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function hashBuilding(wx: number, wz: number, salt: number): number {
  const ix = Math.round(wx * 2);
  const iz = Math.round(wz * 2);
  let h = (Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul(salt | 0, 1442695041)) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 1274126177) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function sampleControlRgba(
  controlRgba: Uint8Array,
  controlSize: number,
  u: number,
  v: number
): { roadMask: number; waterMask: number; osmPaved: number } {
  const res = controlSize;
  const fx = clamp(u, 0, 1) * (res - 1);
  const fz = clamp(v, 0, 1) * (res - 1);
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(res - 1, x0 + 1);
  const z1 = Math.min(res - 1, z0 + 1);
  const tx = fx - x0;
  const tz = fz - z0;

  const i00 = (z0 * res + x0) * 4;
  const i10 = (z0 * res + x1) * 4;
  const i01 = (z1 * res + x0) * 4;
  const i11 = (z1 * res + x1) * 4;

  const rTop = controlRgba[i00] + (controlRgba[i10] - controlRgba[i00]) * tx;
  const rBot = controlRgba[i01] + (controlRgba[i11] - controlRgba[i01]) * tx;
  const wTop = controlRgba[i00 + 1] + (controlRgba[i10 + 1] - controlRgba[i00 + 1]) * tx;
  const wBot = controlRgba[i01 + 1] + (controlRgba[i11 + 1] - controlRgba[i01 + 1]) * tx;
  const pTop = controlRgba[i00 + 2] + (controlRgba[i10 + 2] - controlRgba[i00 + 2]) * tx;
  const pBot = controlRgba[i01 + 2] + (controlRgba[i11 + 2] - controlRgba[i01 + 2]) * tx;

  return {
    roadMask: (rTop + (rBot - rTop) * tz) / 255,
    waterMask: (wTop + (wBot - wTop) * tz) / 255,
    osmPaved: (pTop + (pBot - pTop) * tz) / 255,
  };
}

function samplePadHeight(
  padHeights: Float32Array,
  segments: number,
  u: number,
  v: number
): number {
  const padDim = segments + 3;
  const gx = clamp(u, 0, 1) * segments + 1;
  const gz = clamp(v, 0, 1) * segments + 1;
  const x0 = Math.floor(gx);
  const z0 = Math.floor(gz);
  const x1 = Math.min(padDim - 1, x0 + 1);
  const z1 = Math.min(padDim - 1, z0 + 1);
  const tx = gx - x0;
  const tz = gz - z0;

  const h00 = padHeights[z0 * padDim + x0];
  const h10 = padHeights[z0 * padDim + x1];
  const h01 = padHeights[z1 * padDim + x0];
  const h11 = padHeights[z1 * padDim + x1];
  const top = h00 + (h10 - h00) * tx;
  const bot = h01 + (h11 - h01) * tx;
  return top + (bot - top) * tz;
}

function cleanOuterRing(rings: Float32Array, outerLen: number): Pt2[] {
  const pts: Pt2[] = [];
  for (let i = 0; i < outerLen; i++) {
    const x = rings[i * 2];
    const z = rings[i * 2 + 1];
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    if (pts.length > 0) {
      const prev = pts[pts.length - 1];
      if (Math.hypot(x - prev.x, z - prev.z) < 0.08) continue;
    }
    pts.push({ x, z });
  }
  while (pts.length > 1) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.hypot(first.x - last.x, first.z - last.z) < 0.08) {
      pts.pop();
    } else {
      break;
    }
  }
  return pts;
}

/**
 * Signed area in XZ plane: `0.5 * sum(x_i * z_{i+1} - x_{i+1} * z_i)`.
 * Looking down from `+Y` (Three.js right-handed, `+X` right, `+Z` down),
 * CCW order has NEGATIVE signed area, giving outward wall normal `(-dz, 0, +dx)`.
 */
function signedAreaXZ(pts: readonly Pt2[]): number {
  let area2 = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    area2 += a.x * b.z - b.x * a.z;
  }
  return area2 * 0.5;
}

function ensureCcwFromTop(pts: Pt2[]): number {
  const area = signedAreaXZ(pts);
  if (area > 0) {
    pts.reverse();
    return -area;
  }
  return area;
}

function pointInTriXZ(p: Pt2, a: Pt2, b: Pt2, c: Pt2): boolean {
  const cross = (u: Pt2, v: Pt2, w: Pt2) => (v.x - u.x) * (w.z - u.z) - (v.z - u.z) * (w.x - u.x);
  const c1 = cross(a, b, p);
  const c2 = cross(b, c, p);
  const c3 = cross(c, a, p);
  const hasNeg = c1 < -1e-6 || c2 < -1e-6 || c3 < -1e-6;
  const hasPos = c1 > 1e-6 || c2 > 1e-6 || c3 > 1e-6;
  return !(hasNeg && hasPos);
}

/**
 * Ear-clipping triangulation for a simple polygon in CCW-from-top XZ order (`signedAreaXZ < 0`).
 * Emits triangles wound CCW when viewed from `+Y` so roof cap normals point straight up (`+Y`).
 */
function triangulateCcwFromTop(pts: readonly Pt2[]): number[] {
  const n = pts.length;
  if (n < 3) return [];
  if (n === 3) return [0, 1, 2];

  const idx: number[] = [];
  for (let i = 0; i < n; i++) idx.push(i);
  const tris: number[] = [];
  let guard = n * n + 16;

  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    const m = idx.length;
    for (let i = 0; i < m; i++) {
      const iPrev = idx[(i + m - 1) % m];
      const iCurr = idx[i];
      const iNext = idx[(i + 1) % m];
      const a = pts[iPrev];
      const b = pts[iCurr];
      const c = pts[iNext];
      // For CCW-from-top in XZ, convex ear has negative 2D cross product `(b-a) x (c-a) < 0`
      const crossY = (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
      if (crossY >= -1e-6) continue;

      let containsOther = false;
      for (let j = 0; j < m; j++) {
        const k = idx[j];
        if (k === iPrev || k === iCurr || k === iNext) continue;
        if (pointInTriXZ(pts[k], a, b, c)) {
          containsOther = true;
          break;
        }
      }
      if (containsOther) continue;

      tris.push(iPrev, iCurr, iNext);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) {
      // Fallback fan for nearly collinear/self-touching OSM polygons
      for (let i = 1; i + 1 < idx.length; i++) {
        tris.push(idx[0], idx[i], idx[i + 1]);
      }
      return tris;
    }
  }
  if (idx.length === 3) {
    tris.push(idx[0], idx[1], idx[2]);
  }
  return tris;
}

/**
 * Dynamic indexed geometry accumulator that packs all town buildings in a chunk into
 * ONE draw call (`positions`, `normals`, `uvs`, `colors`, `atlasCells`, `indices`).
 */
class TownGeometryAccumulator {
  private pos: number[] = [];
  private norm: number[] = [];
  private uv: number[] = [];
  private col: number[] = [];
  private cell: number[] = [];
  private centroid: number[] = [];
  private idx: number[] = [];
  private vertCount = 0;
  private curWorldCx = 0;
  private curWorldCz = 0;

  public setCurrentBuildingCentroid(wx: number, wz: number): void {
    this.curWorldCx = wx;
    this.curWorldCz = wz;
  }

  public pushVertex(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    cr: number,
    cg: number,
    cb: number,
    cellU: number,
    cellV: number
  ): number {
    this.pos.push(x, y, z);
    this.norm.push(nx, ny, nz);
    this.uv.push(u, v);
    this.col.push(cr, cg, cb);
    this.cell.push(cellU, cellV);
    this.centroid.push(this.curWorldCx, this.curWorldCz);
    return this.vertCount++;
  }

  public pushTri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
  }

  /**
   * Emits a 2-band vertical wall quad (base -> mid -> eave) with baked vertex AO:
   *  - `0.55` at ground base (`baseY`)
   *  - `1.00` at mid-wall (`midY`)
   *  - `0.78` directly under roof eaves (`eaveY`)
   * Edge `(ax, az) -> (bx, bz)` is CCW-from-top, so outward normal is `(-dz, 0, +dx)`.
   */
  public addWallSegmentWithAO(
    ax: number,
    az: number,
    bx: number,
    bz: number,
    baseY: number,
    eaveY: number,
    wallTone: number,
    cellU: number,
    cellV: number
  ): void {
    const dx = bx - ax;
    const dz = bz - az;
    const edgeLen = Math.hypot(dx, dz);
    if (edgeLen < 0.05) return;

    const nx = -dz / edgeLen;
    const nz = dx / edgeLen;
    const wallH = Math.max(0.5, eaveY - baseY);
    const midY = baseY + wallH * 0.62;

    const u0 = 0;
    const u1 = edgeLen / TOWN_WALL_TILE_WIDTH_M;
    const vBase = 0;
    const vMid = (midY - baseY) / TOWN_WALL_TILE_HEIGHT_M;
    const vEave = wallH / TOWN_WALL_TILE_HEIGHT_M;

    const cBase = clamp(TOWN_AO_BASE * wallTone, 0.35, 1.0);
    const cMid = clamp(TOWN_AO_MID * wallTone, 0.5, 1.08);
    const cEave = clamp(TOWN_AO_EAVE * wallTone, 0.45, 1.0);

    const i0 = this.pushVertex(ax, baseY, az, nx, 0, nz, u0, vBase, cBase, cBase, cBase, cellU, cellV);
    const i1 = this.pushVertex(bx, baseY, bz, nx, 0, nz, u1, vBase, cBase, cBase, cBase, cellU, cellV);
    const i2 = this.pushVertex(ax, midY, az, nx, 0, nz, u0, vMid, cMid, cMid, cMid, cellU, cellV);
    const i3 = this.pushVertex(bx, midY, bz, nx, 0, nz, u1, vMid, cMid, cMid, cMid, cellU, cellV);
    const i4 = this.pushVertex(ax, eaveY, az, nx, 0, nz, u0, vEave, cEave, cEave, cEave, cellU, cellV);
    const i5 = this.pushVertex(bx, eaveY, bz, nx, 0, nz, u1, vEave, cEave, cEave, cEave, cellU, cellV);

    // Lower band (base -> mid): outward CCW winding
    this.pushTri(i0, i1, i3);
    this.pushTri(i0, i3, i2);
    // Upper band (mid -> eave): outward CCW winding
    this.pushTri(i2, i3, i5);
    this.pushTri(i2, i5, i4);
  }

  /**
   * Emits a flat-shaded triangle with computed unit outward normal (ensuring normal matches `hintN`).
   */
  public addFlatTri(
    ax: number,
    ay: number,
    az: number,
    au: number,
    av: number,
    aCol: number,
    bx: number,
    by: number,
    bz: number,
    bu: number,
    bv: number,
    bCol: number,
    cx: number,
    cy: number,
    cz: number,
    cu: number,
    cv: number,
    cCol: number,
    hintNx: number,
    hintNy: number,
    hintNz: number,
    cellU: number,
    cellV: number
  ): void {
    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-6) return;
    nx /= len;
    ny /= len;
    nz /= len;

    const flip = nx * hintNx + ny * hintNy + nz * hintNz < 0;
    if (flip) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }

    const ia = this.pushVertex(ax, ay, az, nx, ny, nz, au, av, aCol, aCol, aCol, cellU, cellV);
    const ib = this.pushVertex(bx, by, bz, nx, ny, nz, bu, bv, bCol, bCol, bCol, cellU, cellV);
    const ic = this.pushVertex(cx, cy, cz, nx, ny, nz, cu, cv, cCol, cCol, cCol, cellU, cellV);
    if (flip) {
      this.pushTri(ia, ic, ib);
    } else {
      this.pushTri(ia, ib, ic);
    }
  }

  /**
   * Emits a flat-shaded quad `(a, b, c, d)` split into two triangles oriented along `hintN`.
   */
  public addFlatQuad(
    ax: number,
    ay: number,
    az: number,
    au: number,
    av: number,
    bx: number,
    by: number,
    bz: number,
    bu: number,
    bv: number,
    cx: number,
    cy: number,
    cz: number,
    cu: number,
    cv: number,
    dx: number,
    dy: number,
    dz: number,
    du: number,
    dv: number,
    hintNx: number,
    hintNy: number,
    hintNz: number,
    tint: number,
    cellU: number,
    cellV: number
  ): void {
    this.addFlatTri(
      ax, ay, az, au, av, tint,
      bx, by, bz, bu, bv, tint,
      cx, cy, cz, cu, cv, tint,
      hintNx, hintNy, hintNz, cellU, cellV
    );
    this.addFlatTri(
      ax, ay, az, au, av, tint,
      cx, cy, cz, cu, cv, tint,
      dx, dy, dz, du, dv, tint,
      hintNx, hintNy, hintNz, cellU, cellV
    );
  }

  public finalize(buildingCount: number): TownMeshPayload | null {
    if (this.vertCount === 0 || this.idx.length === 0 || buildingCount === 0) {
      return null;
    }
    return {
      positions: new Float32Array(this.pos),
      normals: new Float32Array(this.norm),
      uvs: new Float32Array(this.uv),
      colors: new Float32Array(this.col),
      atlasCells: new Float32Array(this.cell),
      centroids: new Float32Array(this.centroid),
      indices: new Uint32Array(this.idx),
      buildingCount,
    };
  }
}

/**
 * Computes an oriented 2D bounding box aligned to the longest edge of a 4- to 6-vertex footprint.
 * `ridgeDir` points along the longer axis of the OBB and `spanDir` is perpendicular to it.
 */
export function computeOrientedBuildingBox(pts: readonly Pt2[]): {
  centerX: number;
  centerZ: number;
  ridgeDirX: number;
  ridgeDirZ: number;
  spanDirX: number;
  spanDirZ: number;
  ridgeLen: number;
  spanLen: number;
} {
  let bestLenSq = -1;
  let axisX = 1;
  let axisZ = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const lenSq = dx * dx + dz * dz;
    if (lenSq > bestLenSq) {
      bestLenSq = lenSq;
      const len = Math.sqrt(lenSq);
      if (len > 1e-5) {
        axisX = dx / len;
        axisZ = dz / len;
      }
    }
  }

  const perpX = -axisZ;
  const perpZ = axisX;

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < n; i++) {
    const u = pts[i].x * axisX + pts[i].z * axisZ;
    const v = pts[i].x * perpX + pts[i].z * perpZ;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const midU = (minU + maxU) * 0.5;
  const midV = (minV + maxV) * 0.5;
  const centerX = axisX * midU + perpX * midV;
  const centerZ = axisZ * midU + perpZ * midV;
  const lenU = Math.max(2.0, maxU - minU);
  const lenV = Math.max(2.0, maxV - minV);

  if (lenU >= lenV) {
    return {
      centerX,
      centerZ,
      ridgeDirX: axisX,
      ridgeDirZ: axisZ,
      spanDirX: perpX,
      spanDirZ: perpZ,
      ridgeLen: lenU,
      spanLen: lenV,
    };
  }
  return {
    centerX,
    centerZ,
    ridgeDirX: perpX,
    ridgeDirZ: perpZ,
    spanDirX: -axisX,
    spanDirZ: -axisZ,
    ridgeLen: lenV,
    spanLen: lenU,
  };
}

/**
 * Computes realistic European pitched roof ridge height:
 * `ridgeHeight = clamp(min(width, depth) * 0.32, 1.4, 3.6)`.
 */
export function computePitchedRidgeHeight(widthM: number, depthM: number): number {
  return clamp(Math.min(widthM, depthM) * 0.32, 1.4, 3.6);
}

/**
 * Detects compact, narrow, tall OSM landmarks (such as European village church bell towers)
 * so they render as dressed-stone belfries with pyramidal slate spires rather than multi-story
 * residential apartment towers.
 */
export function isBelfryLandmarkFootprint(
  obbRidgeLen: number,
  obbSpanLen: number,
  area: number,
  height: number
): boolean {
  if (height < 13.5) return false;
  if (obbSpanLen > 12.0 || obbRidgeLen > 15.0 || area > 190.0) return false;
  return height / Math.max(obbRidgeLen, 1.0) >= 1.35;
}

/**
 * Computes steep pyramidal slate spire height for a detected village church belfry tower.
 */
export function computeBelfrySpireHeight(spanLen: number): number {
  return clamp(spanLen * 1.15, 4.5, 11.0);
}

/**
 * Computes raised hipped roof peak height for residential-scale complex footprints (L/T-shaped houses).
 */
export function computeComplexHippedRoofHeight(areaM2: number): number {
  return clamp(Math.sqrt(Math.max(1.0, areaM2)) * 0.22, 1.6, 3.4);
}

function findPolygonInteriorAnchor(
  pts: readonly Pt2[],
  tris: readonly number[],
  fallbackX: number,
  fallbackZ: number
): Pt2 {
  const fb: Pt2 = { x: fallbackX, z: fallbackZ };
  for (let t = 0; t + 2 < tris.length; t += 3) {
    if (pointInTriXZ(fb, pts[tris[t]], pts[tris[t + 1]], pts[tris[t + 2]])) {
      return fb;
    }
  }
  let bestArea = -1;
  let bestPt = fb;
  for (let t = 0; t + 2 < tris.length; t += 3) {
    const a = pts[tris[t]];
    const b = pts[tris[t + 1]];
    const c = pts[tris[t + 2]];
    const triArea = Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x));
    if (triArea > bestArea) {
      bestArea = triArea;
      bestPt = {
        x: (a.x + b.x + c.x) / 3,
        z: (a.z + b.z + c.z) / 3,
      };
    }
  }
  return bestPt;
}

/**
 * Builds ONE merged, indexed `TownMeshPayload` for all valid buildings in a chunk
 * (`1 draw call per town chunk`) in world ENU coordinates.
 */
export function buildChunkTownMesh(params: BuildChunkTownMeshParams): TownMeshPayload | null {
  const { minX, minZ, sizeM, segments, padHeights, controlRgba, buildings } = params;
  const controlSize = params.controlSize ?? CONTROL_TEXTURE_SIZE;
  if (!buildings || buildings.length === 0 || sizeM <= 0) {
    return null;
  }

  const preferredRoofs = params.preferredRoofCols ?? [0, 1, 2, 3];
  const acc = new TownGeometryAccumulator();
  let acceptedBuildings = 0;

  interface AcceptedFootprintRecord {
    cx: number;
    cz: number;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    area: number;
    height: number;
  }
  const acceptedFootprints: AcceptedFootprintRecord[] = [];
  const dedupeGrid = new Map<string, number[]>();
  const DEDUPE_CELL_M = 16.0;

  for (let bIdx = 0; bIdx < buildings.length; bIdx++) {
    const b = buildings[bIdx];
    if (!b || b.rings.length < 6 || b.ringLengths.length === 0) continue;
    const outerLen = b.ringLengths[0];
    if (outerLen < 3) continue;

    const ring = cleanOuterRing(b.rings, outerLen);
    if (ring.length < 3) continue;

    const area = Math.abs(ensureCcwFromTop(ring));
    if (area < 6.0 || area > 32000.0) continue;

    let sumX = 0;
    let sumZ = 0;
    let bMinX = Infinity;
    let bMaxX = -Infinity;
    let bMinZ = Infinity;
    let bMaxZ = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      const rx = ring[i].x;
      const rz = ring[i].z;
      sumX += rx;
      sumZ += rz;
      if (rx < bMinX) bMinX = rx;
      if (rx > bMaxX) bMaxX = rx;
      if (rz < bMinZ) bMinZ = rz;
      if (rz > bMaxZ) bMaxZ = rz;
    }
    const cx = sumX / ring.length;
    const cz = sumZ / ring.length;
    if (cx < 0 || cx > sizeM || cz < 0 || cz > sizeM) continue;

    // Ecological mask rejection: reject footprints whose centroid falls in water (> 0.05), GPX road (> 0.72), or OSM paved road (> 0.55)
    const cu = cx / sizeM;
    const cv = cz / sizeM;
    const ctrl = sampleControlRgba(controlRgba, controlSize, cu, cv);
    if (
      ctrl.waterMask > TOWN_WATER_REJECT_THRESHOLD ||
      ctrl.roadMask > TOWN_ROAD_REJECT_THRESHOLD ||
      ctrl.osmPaved > TOWN_OSM_PAVED_REJECT_THRESHOLD
    ) {
      continue;
    }

    const height = clamp(Number.isFinite(b.height) ? b.height : 7.0, 3.2, 42.0);
    const gx = Math.floor(cx / DEDUPE_CELL_M);
    const gz = Math.floor(cz / DEDUPE_CELL_M);
    let isDuplicate = false;
    for (let dz = -1; dz <= 1 && !isDuplicate; dz++) {
      for (let dx = -1; dx <= 1 && !isDuplicate; dx++) {
        const bucket = dedupeGrid.get(`${gx + dx}:${gz + dz}`);
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const prev = acceptedFootprints[bucket[k]];
          const cDist = Math.hypot(cx - prev.cx, cz - prev.cz);
          const iw = Math.max(0, Math.min(bMaxX, prev.maxX) - Math.max(bMinX, prev.minX));
          const id = Math.max(0, Math.min(bMaxZ, prev.maxZ) - Math.max(bMinZ, prev.minZ));
          const interArea = iw * id;
          const minArea = Math.max(1.0, Math.min(area, prev.area));
          const maxArea = Math.max(area, prev.area, 1.0);
          if (
            (cDist < 1.25 && Math.abs(area - prev.area) / maxArea < 0.35 && Math.abs(height - prev.height) < 1.5) ||
            (interArea / minArea > 0.65 && Math.abs(height - prev.height) < 1.2)
          ) {
            isDuplicate = true;
            break;
          }
        }
      }
    }
    if (isDuplicate) continue;

    const recIdx = acceptedFootprints.length;
    acceptedFootprints.push({
      cx,
      cz,
      minX: bMinX,
      maxX: bMaxX,
      minZ: bMinZ,
      maxZ: bMaxZ,
      area,
      height,
    });
    const cellKey = `${gx}:${gz}`;
    const bucket = dedupeGrid.get(cellKey);
    if (bucket) {
      bucket.push(recIdx);
    } else {
      dedupeGrid.set(cellKey, [recIdx]);
    }

    // Ground onto carved terrain & sink foundation 1.5m below the lowest corner so steep hillside climbs never float
    const sampledCentroidY = samplePadHeight(padHeights, segments, cu, cv);
    const centroidGroundY = Number.isFinite(sampledCentroidY)
      ? sampledCentroidY
      : Number.isFinite(b.baseY)
        ? b.baseY
        : 0;
    let minCornerGroundY = centroidGroundY;
    for (let i = 0; i < ring.length; i++) {
      const hy = samplePadHeight(padHeights, segments, ring[i].x / sizeM, ring[i].z / sizeM);
      if (Number.isFinite(hy) && hy < minCornerGroundY) {
        minCornerGroundY = hy;
      }
    }
    const obb = computeOrientedBuildingBox(ring);
    const isBelfry = isBelfryLandmarkFootprint(obb.ridgeLen, obb.spanLen, area, height);
    const effectiveHeight = isBelfry ? clamp(height, 13.5, 28.0) : height;
    const foundationY = minCornerGroundY - TOWN_BASEMENT_SINK_METERS;
    const eaveY = centroidGroundY + effectiveHeight;
    if (eaveY <= foundationY + 1.0) continue;

    // Deterministic facade cell, roof cell, and subtle tonal variation
    const worldCx = minX + cx;
    const worldCz = minZ + cz;
    acc.setCurrentBuildingCentroid(worldCx, worldCz);

    const wallCol = isBelfry
      ? FACADE_BELFRY_WALL_COL
      : Math.floor(hashBuilding(worldCx, worldCz, 17) * 4) % 4;
    const wallRow = isBelfry
      ? FACADE_BELFRY_WALL_ROW
      : Math.floor(
          hashBuilding(worldCx, worldCz, 31) * (wallCol === FACADE_BELFRY_WALL_COL ? 2 : 3)
        ) % (wallCol === FACADE_BELFRY_WALL_COL ? 2 : 3);
    const wallCellU = wallCol * 0.25;
    const wallCellV = wallRow * 0.25;

    const roofPickIdx = Math.floor(hashBuilding(worldCx, worldCz, 59) * preferredRoofs.length) % preferredRoofs.length;
    const roofCol = isBelfry ? 0 : preferredRoofs[roofPickIdx] & 3;
    const roofCellU = roofCol * 0.25;
    const roofCellV = 0.75; // row 3

    // Roof face deterministic tint: 0.95 +/- 0.08
    const roofTint = 0.95 + (hashBuilding(worldCx, worldCz, 83) * 2 - 1) * 0.08;
    const wallTone = 0.95 + hashBuilding(worldCx, worldCz, 107) * 0.1;

    if (isBelfry) {
      // -----------------------------------------------------------------------
      // Case 0: Compact tall village landmark -> Dressed-stone belfry + steep
      // 4-sided pyramidal slate spire
      // -----------------------------------------------------------------------
      const halfR = obb.ridgeLen * 0.5;
      const halfS = obb.spanLen * 0.5;
      const wCx = minX + obb.centerX;
      const wCz = minZ + obb.centerZ;
      const rX = obb.ridgeDirX;
      const rZ = obb.ridgeDirZ;
      const sX = obb.spanDirX;
      const sZ = obb.spanDirZ;

      const corners: Pt2[] = [
        { x: wCx - rX * halfR - sX * halfS, z: wCz - rZ * halfR - sZ * halfS },
        { x: wCx + rX * halfR - sX * halfS, z: wCz + rZ * halfR - sZ * halfS },
        { x: wCx + rX * halfR + sX * halfS, z: wCz + rZ * halfR + sZ * halfS },
        { x: wCx - rX * halfR + sX * halfS, z: wCz - rZ * halfR + sZ * halfS },
      ];
      if (signedAreaXZ(corners) > 0) {
        corners.reverse();
      }

      for (let i = 0; i < 4; i++) {
        const a = corners[i];
        const next = corners[(i + 1) % 4];
        acc.addWallSegmentWithAO(
          a.x,
          a.z,
          next.x,
          next.z,
          foundationY,
          eaveY,
          wallTone,
          wallCellU,
          wallCellV
        );
      }

      const spireOverhang = 0.30;
      const spireH = computeBelfrySpireHeight(obb.spanLen);
      const spirePeakY = eaveY + spireH;
      const spireCorners: Pt2[] = corners.map((c) => {
        const dx = c.x - wCx;
        const dz = c.z - wCz;
        const d = Math.hypot(dx, dz) || 1;
        return {
          x: c.x + (dx / d) * spireOverhang,
          z: c.z + (dz / d) * spireOverhang,
        };
      });
      const spireEaveY = eaveY - 0.12;
      for (let i = 0; i < 4; i++) {
        const a = spireCorners[i];
        const b = spireCorners[(i + 1) % 4];
        const edgeDx = b.x - a.x;
        const edgeDz = b.z - a.z;
        const edgeLen = Math.hypot(edgeDx, edgeDz);
        const outNx = edgeLen > 1e-4 ? -edgeDz / edgeLen : 0;
        const outNz = edgeLen > 1e-4 ? edgeDx / edgeLen : 1;
        const midX = 0.5 * (a.x + b.x);
        const midZ = 0.5 * (a.z + b.z);
        const runM = Math.max(0.5, Math.hypot(midX - wCx, midZ - wCz));
        const slopeLen = Math.hypot(runM, spireH);
        const uLen = edgeLen / 2.8;
        const vLen = slopeLen / 2.6;
        acc.addFlatTri(
          a.x, spireEaveY, a.z, 0, 0, roofTint,
          b.x, spireEaveY, b.z, uLen, 0, roofTint,
          wCx, spirePeakY, wCz, uLen * 0.5, vLen, roofTint * 1.03,
          outNx * spireH, runM, outNz * spireH,
          roofCellU, roofCellV
        );
      }
    } else if (ring.length >= 4 && ring.length <= 6) {
      // -----------------------------------------------------------------------
      // Case A: 4- to 6-vertex footprint -> Oriented 2D Box + Pitched Gable Roof
      // -----------------------------------------------------------------------
      const halfR = obb.ridgeLen * 0.5;
      const halfS = obb.spanLen * 0.5;
      const ridgeH = computePitchedRidgeHeight(obb.ridgeLen, obb.spanLen);
      const ridgeY = eaveY + ridgeH;

      const wCx = minX + obb.centerX;
      const wCz = minZ + obb.centerZ;
      const rX = obb.ridgeDirX;
      const rZ = obb.ridgeDirZ;
      const sX = obb.spanDirX;
      const sZ = obb.spanDirZ;

      // 4 oriented corners in world ENU, ordered CCW from +Y
      const corners: Pt2[] = [
        { x: wCx - rX * halfR - sX * halfS, z: wCz - rZ * halfR - sZ * halfS },
        { x: wCx + rX * halfR - sX * halfS, z: wCz + rZ * halfR - sZ * halfS },
        { x: wCx + rX * halfR + sX * halfS, z: wCz + rZ * halfR + sZ * halfS },
        { x: wCx - rX * halfR + sX * halfS, z: wCz - rZ * halfR + sZ * halfS },
      ];
      if (signedAreaXZ(corners) > 0) {
        corners.reverse();
      }

      // Emit 4 side walls with 2-band baked vertex AO (0.55 base -> 1.0 mid -> 0.78 eave)
      for (let i = 0; i < 4; i++) {
        const a = corners[i];
        const next = corners[(i + 1) % 4];
        acc.addWallSegmentWithAO(
          a.x,
          a.z,
          next.x,
          next.z,
          foundationY,
          eaveY,
          wallTone,
          wallCellU,
          wallCellV
        );
      }

      // Ridge endpoints at -halfR and +halfR along ridgeDir
      const ridgeNegX = wCx - rX * halfR;
      const ridgeNegZ = wCz - rZ * halfR;
      const ridgePosX = wCx + rX * halfR;
      const ridgePosZ = wCz + rZ * halfR;

      // 2 triangular gable end walls at -halfR and +halfR
      const gNegA = { x: wCx - rX * halfR - sX * halfS, z: wCz - rZ * halfR - sZ * halfS };
      const gNegB = { x: wCx - rX * halfR + sX * halfS, z: wCz - rZ * halfR + sZ * halfS };
      const gPosA = { x: wCx + rX * halfR - sX * halfS, z: wCz + rZ * halfR - sZ * halfS };
      const gPosB = { x: wCx + rX * halfR + sX * halfS, z: wCz + rZ * halfR + sZ * halfS };

      const gableU = obb.spanLen / TOWN_WALL_TILE_WIDTH_M;
      const gableV = ridgeH / TOWN_WALL_TILE_HEIGHT_M;
      const eaveAo = clamp(TOWN_AO_EAVE * wallTone, 0.45, 1.0);

      acc.addFlatTri(
        gNegA.x, eaveY, gNegA.z, 0, 0, eaveAo,
        gNegB.x, eaveY, gNegB.z, gableU, 0, eaveAo,
        ridgeNegX, ridgeY, ridgeNegZ, gableU * 0.5, gableV, eaveAo,
        -rX, 0, -rZ,
        wallCellU, wallCellV
      );
      acc.addFlatTri(
        gPosA.x, eaveY, gPosA.z, 0, 0, eaveAo,
        gPosB.x, eaveY, gPosB.z, gableU, 0, eaveAo,
        ridgePosX, ridgeY, ridgePosZ, gableU * 0.5, gableV, eaveAo,
        rX, 0, rZ,
        wallCellU, wallCellV
      );

      // 2 pitched roof slopes with subtle 0.35m eave overhang for architectural crispness
      const overhang = 0.35;
      const halfRO = halfR + overhang * 0.7;
      const halfSO = halfS + overhang;
      const slopeLen = Math.hypot(halfSO, ridgeH);
      const roofTileU = (halfRO * 2) / 3.0;
      const roofTileV = slopeLen / 2.8;
      const eaveDropY = eaveY - (ridgeH / Math.max(halfS, 0.5)) * overhang;

      // Slope 1 (-spanDir side)
      const s1a = { x: wCx - rX * halfRO - sX * halfSO, z: wCz - rZ * halfRO - sZ * halfSO };
      const s1b = { x: wCx + rX * halfRO - sX * halfSO, z: wCz + rZ * halfRO - sZ * halfSO };
      const rNegO = { x: wCx - rX * halfRO, z: wCz - rZ * halfRO };
      const rPosO = { x: wCx + rX * halfRO, z: wCz + rZ * halfRO };
      acc.addFlatQuad(
        s1a.x, eaveDropY, s1a.z, 0, 0,
        s1b.x, eaveDropY, s1b.z, roofTileU, 0,
        rPosO.x, ridgeY, rPosO.z, roofTileU, roofTileV,
        rNegO.x, ridgeY, rNegO.z, 0, roofTileV,
        -sX * ridgeH, halfS, -sZ * ridgeH,
        roofTint, roofCellU, roofCellV
      );

      // Slope 2 (+spanDir side)
      const s2a = { x: wCx + rX * halfRO + sX * halfSO, z: wCz + rZ * halfRO + sZ * halfSO };
      const s2b = { x: wCx - rX * halfRO + sX * halfSO, z: wCz - rZ * halfRO + sZ * halfSO };
      acc.addFlatQuad(
        s2a.x, eaveDropY, s2a.z, 0, 0,
        s2b.x, eaveDropY, s2b.z, roofTileU, 0,
        rNegO.x, ridgeY, rNegO.z, roofTileU, roofTileV,
        rPosO.x, ridgeY, rPosO.z, 0, roofTileV,
        sX * ridgeH, halfS, sZ * ridgeH,
        roofTint, roofCellU, roofCellV
      );
    } else {
      // -----------------------------------------------------------------------
      // Case B: Complex footprints (> 6 or 3 vertices) -> Extruded walls +
      // raised pitched hipped roof for residential houses (area <= 650m2, h <= 14m),
      // or safe +0.4m inset parapet roof for large commercial/industrial halls
      // -----------------------------------------------------------------------
      const worldRing: Pt2[] = ring.map((p) => ({ x: minX + p.x, z: minZ + p.z }));
      for (let i = 0; i < worldRing.length; i++) {
        const a = worldRing[i];
        const next = worldRing[(i + 1) % worldRing.length];
        acc.addWallSegmentWithAO(
          a.x,
          a.z,
          next.x,
          next.z,
          foundationY,
          eaveY,
          wallTone,
          wallCellU,
          wallCellV
        );
      }

      const isResidentialHipped = area <= 650.0 && effectiveHeight <= 14.0 && worldRing.length <= 24;
      const outerTris = triangulateCcwFromTop(worldRing);
      const anchor = isResidentialHipped
        ? findPolygonInteriorAnchor(worldRing, outerTris, worldCx, worldCz)
        : { x: worldCx, z: worldCz };

      const roofRiseM = isResidentialHipped ? computeComplexHippedRoofHeight(area) : 0.4;
      const insetFrac = isResidentialHipped ? 0.36 : 0.12;
      const roofPeakY = eaveY + roofRiseM;
      const insetRing: Pt2[] = worldRing.map((p) => ({
        x: p.x + (anchor.x - p.x) * insetFrac,
        z: p.z + (anchor.z - p.z) * insetFrac,
      }));

      // Perimeter pitched bevel/hipped skirt from eaveY -> roofPeakY
      for (let i = 0; i < worldRing.length; i++) {
        const iNext = (i + 1) % worldRing.length;
        const a = worldRing[i];
        const b = worldRing[iNext];
        const ia = insetRing[i];
        const ib = insetRing[iNext];
        const edgeDx = b.x - a.x;
        const edgeDz = b.z - a.z;
        const edgeLen = Math.hypot(edgeDx, edgeDz);
        const uLen = edgeLen / 3.0;
        const insetRun = Math.hypot(ia.x - a.x, ia.z - a.z);
        const bevelLen = Math.hypot(insetRun, roofRiseM) / 2.8;
        const outNx = edgeLen > 1e-4 ? -edgeDz / edgeLen : 0;
        const outNz = edgeLen > 1e-4 ? edgeDx / edgeLen : 1;
        const hintNx = isResidentialHipped ? outNx * roofRiseM : 0;
        const hintNy = isResidentialHipped ? Math.max(0.4, insetRun) : 1;
        const hintNz = isResidentialHipped ? outNz * roofRiseM : 0;
        acc.addFlatQuad(
          a.x, eaveY, a.z, 0, 0,
          b.x, eaveY, b.z, uLen, 0,
          ib.x, roofPeakY, ib.z, uLen, bevelLen,
          ia.x, roofPeakY, ia.z, 0, bevelLen,
          hintNx, hintNy, hintNz,
          roofTint, roofCellU, roofCellV
        );
      }

      // Ear-clipped upper roof cap at roofPeakY
      const capTris = triangulateCcwFromTop(insetRing);
      for (let t = 0; t + 2 < capTris.length; t += 3) {
        const pa = insetRing[capTris[t]];
        const pb = insetRing[capTris[t + 1]];
        const pc = insetRing[capTris[t + 2]];
        acc.addFlatTri(
          pa.x, roofPeakY, pa.z, (pa.x - anchor.x) / 3.0, (pa.z - anchor.z) / 3.0, roofTint * 0.96,
          pb.x, roofPeakY, pb.z, (pb.x - anchor.x) / 3.0, (pb.z - anchor.z) / 3.0, roofTint * 0.96,
          pc.x, roofPeakY, pc.z, (pc.x - anchor.x) / 3.0, (pc.z - anchor.z) / 3.0, roofTint * 0.96,
          0, 1, 0,
          roofCellU, roofCellV
        );
      }
    }

    acceptedBuildings++;
  }

  return acc.finalize(acceptedBuildings);
}
