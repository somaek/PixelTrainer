/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * 100 km Far Horizon Skirt (`FarHorizonLayer`) for World Engine V2.
 *
 * Preserves 100 km mountain vistas in 1 draw call (enabled on Medium and High/Ultra presets;
 * disabled on Low):
 *  - Pads the active GPX route's world bounding box by 100,000 m on all sides
 *  - Builds a static 160x160 grid displaced from cached z=8/z=9 AWS Terrarium DEM tiles
 *  - Textures it with stitched z=9 ESRI World Imagery tiles (cached in IndexedDB)
 *  - Applies refracted Earth curvature drop (`distXZ^2 / 14880000.0`)
 *  - Depresses vertices inside `uRing2Radius` smoothly by 85 m (`smoothstep(uRing2Radius, uRing2Radius - 2500.0, distXZ)`)
 *    so Ring 2 terrain overlaps cleanly with zero Z-fighting
 *  - Blends into weather-calibrated exponential height-aware aerial perspective haze
 */

import * as THREE from 'three';
import { createRoadFrame3D, type CourseSpline3D } from '../game/render3d/courseSpline3d.ts';
import type { GraphicsPresetTier } from '../game/render3d/graphicsPresets.ts';
import type { BiomePalette } from './BiomeAtlas.ts';
import {
  getCosRefLat,
  getCoveringTiles,
  latLonToTileXY,
  localXZToLatLon,
  tileBoundsLatLon,
  type TileCoord,
} from './geoProjection.ts';
import { decodeTerrariumRgb } from './terrainChunkBuilder.ts';
import { makeDemTileKey, makeSatTileKey, sharedTileCache } from './tileCache.ts';

export const FAR_HORIZON_PAD_METERS = 100000;
export const FAR_HORIZON_GRID_SEGMENTS = 160;
export const FAR_HORIZON_DEPRESS_METERS = 3000.0;
export const FAR_HORIZON_DISCARD_INSET_M = 750.0;
export const FAR_HORIZON_DEPRESS_INSET_M = 1200.0;
export const FAR_HORIZON_TRANSITION_WIDTH_M = 2500.0;
export const FAR_HORIZON_CACHE_KEY = 'world-engine-v2-far-horizon-v4';
export const FAR_HORIZON_SAT_CANVAS_SIZE = 2048;

const TERRARIUM_URL_TEMPLATE =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const ESRI_SAT_URL_TEMPLATE =
  'https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const HORIZON_FETCH_TIMEOUT_MS = 10000;
const HORIZON_MAX_CONCURRENCY = 6;
const SAT_CANVAS_SIZE = FAR_HORIZON_SAT_CANVAS_SIZE;

export interface HorizonBoundsXZ {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  widthM: number;
  depthM: number;
}

/**
 * Returns whether the 100 km Far Horizon Skirt should be enabled for the given preset.
 */
export function isFarHorizonEnabledForPreset(tier: GraphicsPresetTier): boolean {
  return tier !== 'low';
}

/**
 * Pads a route's local ENU XZ bounding box by `padM` (default `100,000 m`) on all 4 sides.
 */
export function computePaddedHorizonBounds(
  routeMinX: number,
  routeMaxX: number,
  routeMinZ: number,
  routeMaxZ: number,
  padM = FAR_HORIZON_PAD_METERS
): HorizonBoundsXZ {
  const minX = routeMinX - padM;
  const maxX = routeMaxX + padM;
  const minZ = routeMinZ - padM;
  const maxZ = routeMaxZ + padM;
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    widthM: Math.max(1000, maxX - minX),
    depthM: Math.max(1000, maxZ - minZ),
  };
}

/**
 * Pure mirror of the Far Horizon vertex depression formula (`3000 m` smoothly depressed
 * strictly inside `uRing2Radius - 1200 m` across a `2,500 m` transition zone).
 */
export function computeHorizonInnerDepressionMeters(
  distXZ: number,
  ring2RadiusM: number,
  depressM = FAR_HORIZON_DEPRESS_METERS,
  transitionM = FAR_HORIZON_TRANSITION_WIDTH_M
): number {
  const edge0 = Math.max(0, ring2RadiusM - FAR_HORIZON_DEPRESS_INSET_M);
  const edge1 = Math.max(0, edge0 - transitionM);
  if (edge0 <= edge1) return distXZ <= edge0 ? depressM : 0;
  // GLSL smoothstep(edge0, edge1, x) where edge0 > edge1:
  const t = Math.max(0, Math.min(1, (distXZ - edge0) / (edge1 - edge0)));
  const s = t * t * (3 - 2 * t);
  return s * depressM;
}

export interface FarHorizonSharedUniforms {
  uStreamCenter: { value: THREE.Vector2 };
  uRing2Radius: { value: number };
  uHazeColor: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  /** [hazeDensityPerM, hazeBaseY, hazeHeightFalloffM, maxHazeOpacity] */
  uHazeParams: { value: THREE.Vector4 };
  uMieStrength: { value: number };
  uTime: { value: number };
}

const FAR_HORIZON_VERT_PARS = /* glsl */ `
#include <common>
uniform vec2 uStreamCenter;
uniform float uRing2Radius;
varying vec3 vFhWorldPos;
varying vec3 vFhWorldNormal;
varying vec2 vFhUv;
varying float vFhDistXZ;
`;

const FAR_HORIZON_VERT_BEGIN = /* glsl */ `
#include <begin_vertex>
vec4 fhWorldRaw = modelMatrix * vec4(transformed, 1.0);
float fhDistXZ = length(fhWorldRaw.xz - uStreamCenter);
float fhInnerHi = max(1.0, uRing2Radius - 1200.0);
float fhInnerLo = max(0.0, fhInnerHi - 2500.0);
float fhInnerMask = 1.0 - smoothstep(fhInnerLo, fhInnerHi, fhDistXZ);
float fhInnerDrop = fhInnerMask * 3000.0;
vec2 fhCamDelta = fhWorldRaw.xz - cameraPosition.xz;
float fhCurvDrop = dot(fhCamDelta, fhCamDelta) / 14880000.0;
transformed.y -= (fhInnerDrop + fhCurvDrop);
vFhWorldPos = vec3(fhWorldRaw.x, fhWorldRaw.y - fhInnerDrop - fhCurvDrop, fhWorldRaw.z);
vFhWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
vFhUv = uv;
vFhDistXZ = fhDistXZ;
`;

const FAR_HORIZON_FRAG_PARS = /* glsl */ `
#include <common>
uniform float uRing2Radius;
uniform vec3 uHazeColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec4 uHazeParams;
uniform float uMieStrength;
uniform float uTime;
varying vec3 vFhWorldPos;
varying vec3 vFhWorldNormal;
varying vec2 vFhUv;
varying float vFhDistXZ;

float fhHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float fhValueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(fhHash21(i), fhHash21(i + vec2(1.0, 0.0)), u.x),
    mix(fhHash21(i + vec2(0.0, 1.0)), fhHash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

vec3 fhBoostVibrancy(vec3 col) {
  vec3 g = sqrt(max(col, vec3(0.0)));
  vec3 curvedG = mix(g, g * g * (3.0 - 2.0 * g), 0.28);
  vec3 lin = curvedG * curvedG;
  float l = dot(lin, vec3(0.2126, 0.7152, 0.0722));
  return max(vec3(0.0), mix(vec3(l), lin, 1.18));
}
`;

// Crisp inner cutout strictly inside uRing2Radius - 750m so coarse horizon triangles
// never poke through steep Ring 1/2 fjord walls or alpine peaks.
// No satellite luminance macro-bump: relies strictly on true DEM analytic normals + crisp 2048x2048 sat color.
const FAR_HORIZON_FRAG_CLIP = /* glsl */ `
#include <clipping_planes_fragment>
if (vFhDistXZ < uRing2Radius - 750.0) {
  discard;
}
`;

const FAR_HORIZON_FRAG_MAP = /* glsl */ `
#include <map_fragment>
{
  // Boost distant satellite vibrancy/contrast so alpine/northern peaks don't look chalky under AgX
  vec3 fhCol = fhBoostVibrancy(diffuseColor.rgb);
  // Lightweight multi-frequency world-space rock/scree micro-contrast on sloped mountain faces (>0.15, fading 3km->12km)
  float fhDist = length(vFhWorldPos - cameraPosition);
  float fhSlope = smoothstep(0.15, 0.45, 1.0 - normalize(vFhWorldNormal).y);
  float fhScreeFade = 1.0 - smoothstep(3000.0, 12000.0, fhDist);
  if (fhSlope > 0.01 && fhScreeFade > 0.005) {
    float n1 = fhValueNoise(vFhWorldPos.xz * 0.036 + vec2(vFhWorldPos.y * 0.045, 3.1));
    float n2 = fhValueNoise(vFhWorldPos.xz * 0.11 + vec2(vFhWorldPos.y * 0.09, 9.7));
    float screeGrain = 0.78 + n1 * 0.24 + n2 * 0.20;
    fhCol = mix(fhCol, fhCol * screeGrain, fhSlope * fhScreeFade * 0.65);
  }
  diffuseColor.rgb = fhCol;
}
`;

const FAR_HORIZON_FRAG_HAZE = /* glsl */ `
#include <opaque_fragment>
{
  vec3 viewVec = vFhWorldPos - cameraPosition;
  float dist = length(viewVec);
  vec3 viewDir = viewVec / max(dist, 0.0001);

  float hazeDensity = uHazeParams.x;
  float baseY = uHazeParams.y;
  float heightFalloff = max(60.0, uHazeParams.z);

  float avgHeight = max(0.0, 0.5 * (vFhWorldPos.y + cameraPosition.y) - baseY);
  float heightScale = 0.42 + 0.58 * exp(-avgHeight / heightFalloff);
  float effDist = max(0.0, dist - 300.0);
  float hazeFactor = clamp(1.0 - exp(-effDist * hazeDensity * heightScale), 0.0, uHazeParams.w);

  // Cool slate-blue shadow tint vs warmer sunlit ridges + slow-drifting cloud shadows
  float ndl = clamp(dot(normalize(vFhWorldNormal), uSunDir), 0.0, 1.0);
  vec3 shadowTint = vec3(0.84, 0.90, 1.06);
  vec3 sunlitTint = vec3(1.06, 1.02, 0.95);
  vec3 sculptedRgb = gl_FragColor.rgb * mix(shadowTint, sunlitTint, smoothstep(0.05, 0.65, ndl));

  vec2 cloudUv = vFhWorldPos.xz * (1.0 / 1800.0) + vec2(uTime * 0.0085, uTime * 0.0042);
  float cloudRaw = fhValueNoise(cloudUv) * 0.68 + fhValueNoise(cloudUv * 2.15 + vec2(11.3, 4.7)) * 0.32;
  float cloudBand = smoothstep(0.42, 0.78, cloudRaw);
  float cloudShadow = mix(1.0, 0.80, cloudBand);
  sculptedRgb *= mix(1.0, cloudShadow, smoothstep(0.05, 0.45, ndl));

  float luma = dot(sculptedRgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 cooledRgb = mix(sculptedRgb, vec3(luma), hazeFactor * 0.25);

  float sunDot = max(dot(viewDir, uSunDir), 0.0);
  float mieGlow = pow(sunDot, 6.0) * uMieStrength * smoothstep(0.08, 0.78, hazeFactor);
  vec3 scatterTint = uHazeColor + uSunColor * mieGlow;

  gl_FragColor.rgb = mix(cooledRgb, scatterTint, hazeFactor);
}
`;

async function fetchBufferWithTimeout(url: string): Promise<ArrayBuffer | null> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), HORIZON_FETCH_TIMEOUT_MS) : null;
  try {
    const resp = await fetch(url, { mode: 'cors', signal: controller?.signal });
    if (!resp.ok) return null;
    return await resp.arrayBuffer();
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  });

  await Promise.all(runners);
  return results;
}

async function decodeImageFromArrayBuffer(buf: ArrayBuffer): Promise<ImageBitmap | null> {
  if (typeof createImageBitmap === 'undefined' || typeof Blob === 'undefined') {
    return null;
  }
  try {
    return await createImageBitmap(new Blob([buf]));
  } catch {
    return null;
  }
}

export async function fetchAndDecodeTerrariumTile(coord: TileCoord): Promise<Float32Array | null> {
  const key = makeDemTileKey(coord.z, coord.x, coord.y);
  let buf = await sharedTileCache.get(key);
  if (!buf) {
    const url = TERRARIUM_URL_TEMPLATE
      .replace('{z}', String(coord.z))
      .replace('{x}', String(coord.x))
      .replace('{y}', String(coord.y));
    buf = await fetchBufferWithTimeout(url);
    if (buf) {
      void sharedTileCache.put(key, buf);
    }
  }
  if (!buf) return null;

  const bitmap = await decodeImageFromArrayBuffer(buf);
  if (!bitmap) return null;

  try {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, 256, 256);
    const rgba = ctx.getImageData(0, 0, 256, 256).data;
    const heights = new Float32Array(256 * 256);
    for (let i = 0; i < 256 * 256; i++) {
      const o = i * 4;
      heights[i] = decodeTerrariumRgb(rgba[o], rgba[o + 1], rgba[o + 2]);
    }
    return heights;
  } catch {
    return null;
  } finally {
    bitmap.close();
  }
}

async function fetchAndDecodeEsriSatTile(coord: TileCoord): Promise<ImageBitmap | null> {
  const key = makeSatTileKey(coord.z, coord.x, coord.y);
  let buf = await sharedTileCache.get(key);
  if (!buf) {
    const url = ESRI_SAT_URL_TEMPLATE
      .replace('{z}', String(coord.z))
      .replace('{x}', String(coord.x))
      .replace('{y}', String(coord.y));
    buf = await fetchBufferWithTimeout(url);
    if (buf) {
      void sharedTileCache.put(key, buf);
    }
  }
  if (!buf) return null;
  return decodeImageFromArrayBuffer(buf);
}

export function sampleTerrariumGridBilinear(
  tiles: ReadonlyMap<string, Float32Array>,
  lat: number,
  lon: number,
  z: number
): number | null {
  const tc = latLonToTileXY(lat, lon, z, 256);
  const grid = tiles.get(`${z}/${tc.x}/${tc.y}`);
  if (!grid) return null;

  const px = Math.max(0, Math.min(255, tc.pixelX - 0.5));
  const py = Math.max(0, Math.min(255, tc.pixelY - 0.5));
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = Math.min(255, x0 + 1);
  const y1 = Math.min(255, y0 + 1);
  const fx = px - x0;
  const fy = py - y0;

  const h00 = grid[y0 * 256 + x0];
  const h10 = grid[y0 * 256 + x1];
  const h01 = grid[y1 * 256 + x0];
  const h11 = grid[y1 * 256 + x1];

  const hx0 = h00 + (h10 - h00) * fx;
  const hx1 = h01 + (h11 - h01) * fx;
  return hx0 + (hx1 - hx0) * fy;
}

function computeSplineWorldBounds(spline: CourseSpline3D): {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
} {
  const frame = createRoadFrame3D();
  const sampleCount = 64;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i <= sampleCount; i++) {
    const distM = (spline.totalDistanceM * i) / sampleCount;
    spline.sampleRoadFrame(distM, 0, frame);
    if (frame.position.x < minX) minX = frame.position.x;
    if (frame.position.x > maxX) maxX = frame.position.x;
    if (frame.position.z < minZ) minZ = frame.position.z;
    if (frame.position.z > maxZ) maxZ = frame.position.z;
  }

  if (!Number.isFinite(minX)) {
    return { minX: -1000, maxX: 1000, minZ: -1000, maxZ: 1000 };
  }
  return { minX, maxX, minZ, maxZ };
}

/**
 * Single-draw-call 100 km Far Horizon Skirt with cached Terrarium DEM displacement
 * and stitched z=9 ESRI World Imagery texture.
 */
export class FarHorizonLayer {
  public readonly root = new THREE.Group();
  public readonly uniforms: FarHorizonSharedUniforms;

  private mesh: THREE.Mesh | null = null;
  private geometry: THREE.BufferGeometry | null = null;
  private material: THREE.MeshStandardMaterial | null = null;
  private texture: THREE.CanvasTexture | null = null;

  private presetTier: GraphicsPresetTier = 'high';
  private maxAnisotropy = 4;
  private buildToken = 0;
  private disposed = false;

  constructor(presetTier: GraphicsPresetTier = 'high', maxAnisotropy = 4) {
    this.root.name = 'v2-far-horizon-layer';
    this.presetTier = presetTier;
    this.maxAnisotropy = Math.max(1, Math.min(8, Math.floor(maxAnisotropy)));
    this.uniforms = {
      uStreamCenter: { value: new THREE.Vector2(0, 0) },
      uRing2Radius: { value: 14500.0 },
      uHazeColor: { value: new THREE.Color('#c5dced') },
      uSunDir: { value: new THREE.Vector3(0.55, 0.58, 0.60).normalize() },
      uSunColor: { value: new THREE.Color('#fff4df') },
      uHazeParams: { value: new THREE.Vector4(0.000032, -20.0, 260.0, 0.96) },
      uMieStrength: { value: 0.24 },
      uTime: { value: 0.0 },
    };
  }

  public setGraphicsPreset(tier: GraphicsPresetTier, ring2RadiusM: number): void {
    this.presetTier = tier;
    this.uniforms.uRing2Radius.value = Math.max(2500, ring2RadiusM - 500);
    const enabled = isFarHorizonEnabledForPreset(tier);
    this.root.visible = enabled;
  }

  public setMaxAnisotropy(maxAnisotropy: number): void {
    this.maxAnisotropy = Math.max(1, Math.min(8, Math.floor(maxAnisotropy)));
    if (this.texture) {
      this.texture.anisotropy = this.maxAnisotropy;
      this.texture.needsUpdate = true;
    }
  }

  public updateStreamCenter(camX: number, camZ: number): void {
    this.uniforms.uStreamCenter.value.set(camX, camZ);
  }

  /**
   * Builds the 100 km padded 160x160 static skirt asynchronously for the given GPX course.
   */
  public async buildForCourse(
    spline: CourseSpline3D,
    palette: BiomePalette,
    ring2RadiusM: number,
    demDatumOffsetM = 0
  ): Promise<void> {
    if (this.disposed) return;
    const token = ++this.buildToken;
    this.clearMesh();
    this.uniforms.uRing2Radius.value = Math.max(2500, ring2RadiusM - 500);
    this.root.visible = isFarHorizonEnabledForPreset(this.presetTier);

    const routeBounds = computeSplineWorldBounds(spline);
    const bounds = computePaddedHorizonBounds(
      routeBounds.minX,
      routeBounds.maxX,
      routeBounds.minZ,
      routeBounds.maxZ,
      FAR_HORIZON_PAD_METERS
    );

    const cosRefLat = getCosRefLat(spline.meanLat);
    const nw = localXZToLatLon(bounds.minX, bounds.minZ, spline.originLat, spline.originLon, cosRefLat);
    const se = localXZToLatLon(bounds.maxX, bounds.maxZ, spline.originLat, spline.originLon, cosRefLat);
    const minLat = Math.min(nw.lat, se.lat);
    const maxLat = Math.max(nw.lat, se.lat);
    const minLon = Math.min(nw.lon, se.lon);
    const maxLon = Math.max(nw.lon, se.lon);

    // Choose z=9 DEM when <= 16 tiles, otherwise z=8 so 100km skirt builds rapidly
    let demZoom = 9;
    let demTilesCoords = spline.hasRealGeo
      ? getCoveringTiles(minLat, maxLat, minLon, maxLon, demZoom)
      : [];
    if (demTilesCoords.length > 16) {
      demZoom = 8;
      demTilesCoords = getCoveringTiles(minLat, maxLat, minLon, maxLon, demZoom);
    }

    const satZoom = 9;
    let satTilesCoords = spline.hasRealGeo
      ? getCoveringTiles(minLat, maxLat, minLon, maxLon, satZoom)
      : [];
    // Safety cap at extreme latitudes (keep bounded to <= 36 tiles)
    const effectiveSatZoom = satTilesCoords.length > 36 ? 8 : satZoom;
    if (effectiveSatZoom !== satZoom && spline.hasRealGeo) {
      satTilesCoords = getCoveringTiles(minLat, maxLat, minLon, maxLon, effectiveSatZoom);
    }

    const demMap = new Map<string, Float32Array>();
    if (spline.hasRealGeo && typeof document !== 'undefined' && demTilesCoords.length > 0) {
      const decoded = await runWithConcurrency(
        demTilesCoords,
        HORIZON_MAX_CONCURRENCY,
        async (coord) => ({ coord, grid: await fetchAndDecodeTerrariumTile(coord) })
      );
      if (this.disposed || this.buildToken !== token) return;
      for (let i = 0; i < decoded.length; i++) {
        const entry = decoded[i];
        if (entry.grid) {
          demMap.set(`${entry.coord.z}/${entry.coord.x}/${entry.coord.y}`, entry.grid);
        }
      }
    }

    // Build 160x160 grid geometry
    const seg = FAR_HORIZON_GRID_SEGMENTS;
    const vertsPerEdge = seg + 1;
    const vertCount = vertsPerEdge * vertsPerEdge;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const indices = new Uint32Array(seg * seg * 6);
    const heightGrid = new Float32Array(vertCount);

    const stepX = bounds.widthM / seg;
    const stepZ = bounds.depthM / seg;

    for (let iz = 0; iz <= seg; iz++) {
      const wz = bounds.minZ + iz * stepZ;
      const v = iz / seg;
      for (let ix = 0; ix <= seg; ix++) {
        const wx = bounds.minX + ix * stepX;
        const u = ix / seg;
        const vi = iz * vertsPerEdge + ix;

        let localY = -12.0;
        if (demMap.size > 0) {
          const geo = localXZToLatLon(wx, wz, spline.originLat, spline.originLon, cosRefLat);
          const demElev = sampleTerrariumGridBilinear(demMap, geo.lat, geo.lon, demZoom);
          if (demElev !== null) {
            localY = demElev + demDatumOffsetM - spline.baseElevationM;
          }
        }

        heightGrid[vi] = localY;
        positions[vi * 3] = wx;
        positions[vi * 3 + 1] = localY;
        positions[vi * 3 + 2] = wz;
        uvs[vi * 2] = u;
        uvs[vi * 2 + 1] = 1 - v; // CanvasTexture has flipY=true so row 0 (minZ) maps to v=1
      }
    }

    let ptr = 0;
    for (let iz = 0; iz < seg; iz++) {
      for (let ix = 0; ix < seg; ix++) {
        const a = iz * vertsPerEdge + ix;
        const b = a + 1;
        const c = a + vertsPerEdge;
        const d = c + 1;
        indices[ptr++] = a;
        indices[ptr++] = c;
        indices[ptr++] = b;
        indices[ptr++] = b;
        indices[ptr++] = c;
        indices[ptr++] = d;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    // Paint procedural biome-tinted fallback canvas first, then stitch z=9 ESRI tiles on top
    const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
    let texture: THREE.CanvasTexture | null = null;
    if (canvas) {
      canvas.width = SAT_CANVAS_SIZE;
      canvas.height = SAT_CANVAS_SIZE;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        this.paintFallbackHorizonCanvas(ctx, heightGrid, vertsPerEdge, palette);

        if (spline.hasRealGeo && satTilesCoords.length > 0) {
          const satResults = await runWithConcurrency(
            satTilesCoords,
            HORIZON_MAX_CONCURRENCY,
            async (coord) => ({ coord, bitmap: await fetchAndDecodeEsriSatTile(coord) })
          );

          if (this.disposed || this.buildToken !== token) {
            for (let i = 0; i < satResults.length; i++) {
              satResults[i].bitmap?.close();
            }
            geometry.dispose();
            return;
          }

          for (let i = 0; i < satResults.length; i++) {
            const { coord, bitmap } = satResults[i];
            if (!bitmap) continue;
            const tb = tileBoundsLatLon(coord.x, coord.y, coord.z);
            const tileMinX = (tb.minLon - spline.originLon) * 111194.92664455873 * cosRefLat;
            const tileMaxX = (tb.maxLon - spline.originLon) * 111194.92664455873 * cosRefLat;
            const tileMinZ = -(tb.maxLat - spline.originLat) * 111194.92664455873;
            const tileMaxZ = -(tb.minLat - spline.originLat) * 111194.92664455873;

            const dx = ((tileMinX - bounds.minX) / bounds.widthM) * SAT_CANVAS_SIZE;
            const dy = ((tileMinZ - bounds.minZ) / bounds.depthM) * SAT_CANVAS_SIZE;
            const dw = ((tileMaxX - tileMinX) / bounds.widthM) * SAT_CANVAS_SIZE;
            const dh = ((tileMaxZ - tileMinZ) / bounds.depthM) * SAT_CANVAS_SIZE;

            ctx.drawImage(bitmap, dx, dy, dw, dh);
            bitmap.close();
          }
        }
      }

      texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = THREE.ClampToEdgeWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.generateMipmaps = true;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.anisotropy = this.maxAnisotropy;
      texture.needsUpdate = true;
    }

    if (this.disposed || this.buildToken !== token) {
      geometry.dispose();
      texture?.dispose();
      return;
    }

    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: texture,
      roughness: 0.96,
      metalness: 0.0,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: 4,
      polygonOffsetUnits: 4,
    });

    material.customProgramCacheKey = () => FAR_HORIZON_CACHE_KEY;

    const u = this.uniforms;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uStreamCenter = u.uStreamCenter;
      shader.uniforms.uRing2Radius = u.uRing2Radius;
      shader.uniforms.uHazeColor = u.uHazeColor;
      shader.uniforms.uSunDir = u.uSunDir;
      shader.uniforms.uSunColor = u.uSunColor;
      shader.uniforms.uHazeParams = u.uHazeParams;
      shader.uniforms.uMieStrength = u.uMieStrength;
      shader.uniforms.uTime = u.uTime;

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', FAR_HORIZON_VERT_PARS)
        .replace('#include <begin_vertex>', FAR_HORIZON_VERT_BEGIN);

      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', FAR_HORIZON_FRAG_PARS)
        .replace('#include <clipping_planes_fragment>', FAR_HORIZON_FRAG_CLIP)
        .replace('#include <map_fragment>', FAR_HORIZON_FRAG_MAP)
        .replace('#include <opaque_fragment>', FAR_HORIZON_FRAG_HAZE);
    };

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'v2-far-horizon-skirt';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;

    this.geometry = geometry;
    this.texture = texture;
    this.material = material;
    this.mesh = mesh;
    this.root.add(mesh);
  }

  private paintFallbackHorizonCanvas(
    ctx: CanvasRenderingContext2D,
    heights: Float32Array,
    gridDim: number,
    palette: BiomePalette
  ): void {
    const img = ctx.createImageData(SAT_CANVAS_SIZE, SAT_CANVAS_SIZE);
    const data = img.data;
    const invOut = (gridDim - 1) / (SAT_CANVAS_SIZE - 1);

    for (let py = 0; py < SAT_CANVAS_SIZE; py++) {
      const gz = Math.min(gridDim - 1, Math.round(py * invOut));
      for (let px = 0; px < SAT_CANVAS_SIZE; px++) {
        const gx = Math.min(gridDim - 1, Math.round(px * invOut));
        const h = heights[gz * gridDim + gx];
        const rockMix = Math.max(0, Math.min(1, (h - 320) / 900));
        const forestMix = Math.max(0, Math.min(1, (h - 60) / 360)) * (1 - rockMix);

        let r = palette.grassTint.r * (1 - forestMix) + palette.forestTint.r * forestMix;
        let g = palette.grassTint.g * (1 - forestMix) + palette.forestTint.g * forestMix;
        let b = palette.grassTint.b * (1 - forestMix) + palette.forestTint.b * forestMix;

        r = r * (1 - rockMix) + palette.rockTint.r * rockMix;
        g = g * (1 - rockMix) + palette.rockTint.g * rockMix;
        b = b * (1 - rockMix) + palette.rockTint.b * rockMix;

        const off = (py * SAT_CANVAS_SIZE + px) * 4;
        data[off] = Math.round(Math.max(0, Math.min(1, r)) * 255);
        data[off + 1] = Math.round(Math.max(0, Math.min(1, g)) * 255);
        data[off + 2] = Math.round(Math.max(0, Math.min(1, b)) * 255);
        data[off + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  public clearMesh(): void {
    if (this.mesh) {
      this.root.remove(this.mesh);
      this.mesh = null;
    }
    if (this.geometry) {
      this.geometry.dispose();
      this.geometry = null;
    }
    if (this.material) {
      this.material.dispose();
      this.material = null;
    }
    if (this.texture) {
      this.texture.dispose();
      this.texture = null;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.buildToken++;
    this.clearMesh();
  }
}
