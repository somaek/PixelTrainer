/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Zero-CPU toroidal GPU roadside grass ring for World Engine V2.
 *
 * Allocates a single `THREE.InstancedMesh` of crossed 3-blade grass tufts once at boot
 * (`frustumCulled = false`) with preset instance counts:
 *  - Low:          4,000 tufts (`90 m` box)
 *  - Medium:       9,000 tufts (`105 m` box)
 *  - High / Ultra: 16,000 tufts (`110 m` box)
 *
 * Every frame binds the 4 surrounding LOD 0 chunks from `TerrainChunkManager` into
 * `uChunkBounds[4]` (`minX, minZ, sizeM, segments`), `uHeightMaps[4]` (`THREE.RedFormat` +
 * `THREE.FloatType` + `THREE.NearestFilter` exact vertex elevations), `uSplatMaps[4]`, and
 * `uControlMaps[4]` ONLY when the surrounding chunk set changes.
 *
 * The vertex shader (`MeshStandardMaterial` + `onBeforeCompile`) modulo-wraps each tuft
 * toroidally around `uGrassCenterXZ`, snaps exact barycentric triangle Y from the owning
 * chunk's vertex height grid with a slope-aware root sink, collapses scale to `0.0` on water
 * (`waterMask > 0.02`), roads (`roadMask > 0.988`), urban (`urban > 0.30`), or outer ring
 * boundary fade, and applies tip-only wind bend with zero per-frame CPU matrix updates.
 */

import * as THREE from 'three';
import type { GraphicsPresetTier } from '../game/render3d/graphicsPresets.ts';
import type { BiomePalette } from './BiomeAtlas.ts';
import type { LoadedTerrainChunk } from './TerrainChunkManager.ts';

export interface GrassRingPresetConfig {
  readonly count: number;
  readonly boxSizeM: number;
  readonly halfExtentM: number;
}

/**
 * Resolves toroidal grass ring tuft count and wrap box extent for a graphics preset.
 */
export function getGrassRingPresetConfig(tier: GraphicsPresetTier): GrassRingPresetConfig {
  switch (tier) {
    case 'low':
      return { count: 4000, boxSizeM: 96, halfExtentM: 48 };
    case 'medium':
      return { count: 9000, boxSizeM: 120, halfExtentM: 60 };
    case 'high':
    case 'ultra':
      return { count: 16000, boxSizeM: 140, halfExtentM: 70 };
  }
}

function hash1D(i: number, salt: number): number {
  let h = (Math.imul(i | 0, 374761393) ^ Math.imul(salt | 0, 668265263)) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 1274126177) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Evaluates the exact terrain triangle surface height and local gradient `(dh/dx, dh/dz)` at
 * normalized chunk coordinates `(u, v) in [0, 1]` matching the `(a, c, b)` / `(b, c, d)` quad
 * triangulation in `terrainChunkBuilder.ts`.
 */
export function evaluateExactTerrainTriangleHeight(
  vertexHeights: ArrayLike<number>,
  segments: number,
  sizeM: number,
  u: number,
  v: number
): { y: number; dhdx: number; dhdz: number } {
  const safeSegs = Math.max(1, Math.floor(segments));
  const vertDim = safeSegs + 1;
  const cu = Math.max(0, Math.min(1, u));
  const cv = Math.max(0, Math.min(1, v));
  const fx = cu * safeSegs;
  const fz = cv * safeSegs;
  const ix = Math.min(safeSegs - 1, Math.max(0, Math.floor(fx)));
  const iz = Math.min(safeSegs - 1, Math.max(0, Math.floor(fz)));
  const tx = fx - ix;
  const tz = fz - iz;

  const i00 = iz * vertDim + ix;
  const h00 = vertexHeights[i00];
  const h10 = vertexHeights[i00 + 1];
  const h01 = vertexHeights[i00 + vertDim];
  const h11 = vertexHeights[i00 + vertDim + 1];
  const cellM = Math.max(1e-4, sizeM / safeSegs);

  if (tx + tz <= 1.0) {
    return {
      y: h00 + (h10 - h00) * tx + (h01 - h00) * tz,
      dhdx: (h10 - h00) / cellM,
      dhdz: (h01 - h00) / cellM,
    };
  }
  return {
    y: h11 + (h01 - h11) * (1.0 - tx) + (h10 - h11) * (1.0 - tz),
    dhdx: (h11 - h01) / cellM,
    dhdz: (h11 - h10) / cellM,
  };
}

/**
 * Builds a slender crossed 4-blade grass tuft geometry (12 triangles total, 0.19-0.38m tall)
 * with `uv.y` encoding height along the blade (`0.0` at ground root -> `1.0` at pointed tip).
 */
function buildCrossedGrassTuftGeometry(): THREE.BufferGeometry {
  const bladeCount = 5;
  // Each blade: 5 vertices (bottom-L, bottom-R, mid-L, mid-R, tip) -> 3 triangles (9 indices)
  const positions = new Float32Array(bladeCount * 5 * 3);
  const normals = new Float32Array(bladeCount * 5 * 3);
  const uvs = new Float32Array(bladeCount * 5 * 2);
  const indices = new Uint16Array(bladeCount * 9);

  // Splayed, gently arched natural roadside weed/grass clump (varied heights & outward curves)
  const bladeSpecs = [
    { angle: 0.14, height: 0.28, halfW: 0.044, lean: 0.19, offsetX: -0.02, offsetZ: 0.01 },
    { angle: 1.38, height: 0.20, halfW: 0.038, lean: 0.16, offsetX: 0.05, offsetZ: -0.03 },
    { angle: 2.62, height: 0.31, halfW: 0.046, lean: 0.22, offsetX: -0.05, offsetZ: 0.04 },
    { angle: 3.91, height: 0.16, halfW: 0.035, lean: 0.15, offsetX: 0.04, offsetZ: 0.05 },
    { angle: 5.12, height: 0.24, halfW: 0.041, lean: 0.20, offsetX: 0.01, offsetZ: -0.05 },
  ];

  let vPtr = 0;
  let iPtr = 0;

  for (let b = 0; b < bladeCount; b++) {
    const spec = bladeSpecs[b];
    const cosA = Math.cos(spec.angle);
    const sinA = Math.sin(spec.angle);
    // Blade tangent (width axis) and outward splay/arch direction
    const tx = cosA;
    const tz = sinA;
    const lx = -sinA;
    const lz = cosA;

    const baseVert = vPtr;
    const w0 = spec.halfW;
    const w1 = spec.halfW * 0.60;
    const y1 = spec.height * 0.56;
    const y2 = spec.height * 0.88;
    const lean1 = spec.lean * 0.44;
    const lean2 = spec.lean * 1.12;

    const verts: Array<[number, number, number, number, number]> = [
      // [x, y, z, u, v]
      [spec.offsetX - tx * w0, 0, spec.offsetZ - tz * w0, 0, 0],
      [spec.offsetX + tx * w0, 0, spec.offsetZ + tz * w0, 1, 0],
      [spec.offsetX - tx * w1 + lx * lean1, y1, spec.offsetZ - tz * w1 + lz * lean1, 0.18, 0.54],
      [spec.offsetX + tx * w1 + lx * lean1, y1, spec.offsetZ + tz * w1 + lz * lean1, 0.82, 0.54],
      [spec.offsetX + lx * lean2, y2, spec.offsetZ + lz * lean2, 0.5, 1.0],
    ];

    for (let k = 0; k < verts.length; k++) {
      const [vx, vy, vz, vu, vv] = verts[k];
      positions[vPtr * 3] = vx;
      positions[vPtr * 3 + 1] = vy;
      positions[vPtr * 3 + 2] = vz;

      const nx = lx * 0.28;
      const ny = 0.94;
      const nz = lz * 0.28;
      const nLen = Math.hypot(nx, ny, nz);
      normals[vPtr * 3] = nx / nLen;
      normals[vPtr * 3 + 1] = ny / nLen;
      normals[vPtr * 3 + 2] = nz / nLen;

      uvs[vPtr * 2] = vu;
      uvs[vPtr * 2 + 1] = vv;
      vPtr++;
    }

    // Quad lower (2 tris) + tip triangle (1 tri)
    indices[iPtr++] = baseVert + 0;
    indices[iPtr++] = baseVert + 1;
    indices[iPtr++] = baseVert + 2;

    indices[iPtr++] = baseVert + 1;
    indices[iPtr++] = baseVert + 3;
    indices[iPtr++] = baseVert + 2;

    indices[iPtr++] = baseVert + 2;
    indices[iPtr++] = baseVert + 3;
    indices[iPtr++] = baseVert + 4;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Generates stratified-jittered `(offsetX, offsetZ, randomSeed)` per-instance offsets
 * uniformly covering `[-halfExtentM, +halfExtentM]` with zero clumping or gaps.
 */
export function buildGrassRingBaseOffsets(count: number, boxSizeM: number): Float32Array {
  const offsets = new Float32Array(count * 3);
  const cols = Math.max(1, Math.ceil(Math.sqrt(count)));
  const rows = Math.max(1, Math.ceil(count / cols));
  const cellW = boxSizeM / cols;
  const cellH = boxSizeM / rows;
  const half = boxSizeM * 0.5;

  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const jx = hash1D(i, 19);
    const jz = hash1D(i, 47);
    const seed = hash1D(i, 97);

    offsets[i * 3] = -half + (col + jx) * cellW;
    offsets[i * 3 + 1] = -half + (row + jz) * cellH;
    offsets[i * 3 + 2] = seed;
  }
  return offsets;
}

function createDummyHeightTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Float32Array([0]),
    1,
    1,
    THREE.RedFormat,
    THREE.FloatType
  );
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

function createDummySplatTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Uint8Array([255, 0, 0, 0]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType
  );
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

function createDummyControlTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Uint8Array([0, 0, 0, 0]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType
  );
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

export interface GrassRingSharedUniforms {
  uCameraPos: { value: THREE.Vector3 };
  uGrassCenterXZ: { value: THREE.Vector2 };
  uTime: { value: number };
  uHalfExtent: { value: number };
  uChunkBounds: { value: THREE.Vector4[] };
  uHeightMaps: { value: THREE.DataTexture[] };
  uSplatMaps: { value: THREE.DataTexture[] };
  uControlMaps: { value: THREE.DataTexture[] };
  uGrassBaseTint: { value: THREE.Color };
  uGrassTipTint: { value: THREE.Color };
  uForestTint: { value: THREE.Color };
  uFarmTint: { value: THREE.Color };
  uHazeColor: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  /** [hazeDensityPerM, hazeBaseY, hazeHeightFalloffM, aridity01] */
  uHazeAndBiome: { value: THREE.Vector4 };
  /** [mieStrength, maxHazeOpacity, wetness01, reserved] */
  uAtmoStyle: { value: THREE.Vector4 };
}

const GRASS_VERT_PARS = /* glsl */ `
#include <common>
attribute vec3 aBaseOffset;

uniform vec3 uCameraPos;
uniform vec2 uGrassCenterXZ;
uniform float uTime;
uniform float uHalfExtent;
uniform vec4 uChunkBounds[4];
uniform sampler2D uHeightMaps[4];
uniform sampler2D uSplatMaps[4];
uniform sampler2D uControlMaps[4];
uniform vec4 uHazeAndBiome;

varying float vGrassHeightFrac;
varying float vGrassSeed;
varying float vGrassFarmWeight;
varying float vGrassForestWeight;
varying float vGrassVergeFactor;
varying float vGrassDryPatch;
varying vec3 vGrassWorldPos;

void evalGrassTerrainTri(
  float h00,
  float h10,
  float h01,
  float h11,
  float tx,
  float tz,
  float cellM,
  out float outY,
  out vec2 outSlope,
  out vec3 outNormal
) {
  float dhdx;
  float dhdz;
  if (tx + tz <= 1.0) {
    outY = h00 + (h10 - h00) * tx + (h01 - h00) * tz;
    dhdx = (h10 - h00) / cellM;
    dhdz = (h01 - h00) / cellM;
  } else {
    outY = h11 + (h01 - h11) * (1.0 - tx) + (h10 - h11) * (1.0 - tz);
    dhdx = (h11 - h01) / cellM;
    dhdz = (h11 - h10) / cellM;
  }
  outSlope = vec2(dhdx, dhdz);
  outNormal = normalize(vec3(-dhdx, 1.0, -dhdz));
}
`;

const GRASS_VERT_BEGIN_NORMAL = /* glsl */ `
vec3 grassTerrainNormal = vec3(0.0, 1.0, 0.0);
vec3 grassWorldCenter = vec3(0.0);
bool grassHasChunk = false;
float grassGroundY = 0.0;
vec2 grassSlopeXZ = vec2(0.0);
vec4 grassSplatVal = vec4(1.0, 0.0, 0.0, 0.0);
vec4 grassCtrlVal = vec4(0.0, 0.0, 0.0, 0.0);
vec2 grassRelXZ = vec2(0.0);
vec2 grassWorldXZ = vec2(0.0);
{
  float boxSize = uHalfExtent * 2.0;
  // Forward-biased toroidal wrap anchored in world space so blades never slide with the camera
  grassRelXZ = mod(aBaseOffset.xy - uGrassCenterXZ + uHalfExtent, boxSize) - uHalfExtent;
  grassWorldXZ = uGrassCenterXZ + grassRelXZ;

  // Constant-index unrolled lookups across 4 surrounding LOD 0 chunks with exact triangle barycentrics
  if (!grassHasChunk && uChunkBounds[0].w > 0.5) {
    vec2 cuv = (grassWorldXZ - uChunkBounds[0].xy) / uChunkBounds[0].z;
    if (cuv.x >= 0.0 && cuv.x <= 1.0 && cuv.y >= 0.0 && cuv.y <= 1.0) {
      float segsF = max(1.0, floor(uChunkBounds[0].w + 0.5));
      int segsI = int(segsF);
      vec2 fgrid = clamp(cuv, 0.0, 1.0) * segsF;
      int ix = clamp(int(floor(fgrid.x)), 0, segsI - 1);
      int iz = clamp(int(floor(fgrid.y)), 0, segsI - 1);
      float h00 = texelFetch(uHeightMaps[0], ivec2(ix, iz), 0).r;
      float h10 = texelFetch(uHeightMaps[0], ivec2(ix + 1, iz), 0).r;
      float h01 = texelFetch(uHeightMaps[0], ivec2(ix, iz + 1), 0).r;
      float h11 = texelFetch(uHeightMaps[0], ivec2(ix + 1, iz + 1), 0).r;
      evalGrassTerrainTri(
        h00, h10, h01, h11,
        fgrid.x - float(ix), fgrid.y - float(iz), uChunkBounds[0].z / segsF,
        grassGroundY, grassSlopeXZ, grassTerrainNormal
      );
      vec2 muv = (cuv * 255.0 + 0.5) / 256.0;
      vec2 ctrlUv = (cuv * 511.0 + 0.5) / 512.0;
      grassSplatVal = texture2D(uSplatMaps[0], muv);
      grassCtrlVal = texture2D(uControlMaps[0], ctrlUv);
      grassHasChunk = true;
    }
  }
  if (!grassHasChunk && uChunkBounds[1].w > 0.5) {
    vec2 cuv = (grassWorldXZ - uChunkBounds[1].xy) / uChunkBounds[1].z;
    if (cuv.x >= 0.0 && cuv.x <= 1.0 && cuv.y >= 0.0 && cuv.y <= 1.0) {
      float segsF = max(1.0, floor(uChunkBounds[1].w + 0.5));
      int segsI = int(segsF);
      vec2 fgrid = clamp(cuv, 0.0, 1.0) * segsF;
      int ix = clamp(int(floor(fgrid.x)), 0, segsI - 1);
      int iz = clamp(int(floor(fgrid.y)), 0, segsI - 1);
      float h00 = texelFetch(uHeightMaps[1], ivec2(ix, iz), 0).r;
      float h10 = texelFetch(uHeightMaps[1], ivec2(ix + 1, iz), 0).r;
      float h01 = texelFetch(uHeightMaps[1], ivec2(ix, iz + 1), 0).r;
      float h11 = texelFetch(uHeightMaps[1], ivec2(ix + 1, iz + 1), 0).r;
      evalGrassTerrainTri(
        h00, h10, h01, h11,
        fgrid.x - float(ix), fgrid.y - float(iz), uChunkBounds[1].z / segsF,
        grassGroundY, grassSlopeXZ, grassTerrainNormal
      );
      vec2 muv = (cuv * 255.0 + 0.5) / 256.0;
      vec2 ctrlUv = (cuv * 511.0 + 0.5) / 512.0;
      grassSplatVal = texture2D(uSplatMaps[1], muv);
      grassCtrlVal = texture2D(uControlMaps[1], ctrlUv);
      grassHasChunk = true;
    }
  }
  if (!grassHasChunk && uChunkBounds[2].w > 0.5) {
    vec2 cuv = (grassWorldXZ - uChunkBounds[2].xy) / uChunkBounds[2].z;
    if (cuv.x >= 0.0 && cuv.x <= 1.0 && cuv.y >= 0.0 && cuv.y <= 1.0) {
      float segsF = max(1.0, floor(uChunkBounds[2].w + 0.5));
      int segsI = int(segsF);
      vec2 fgrid = clamp(cuv, 0.0, 1.0) * segsF;
      int ix = clamp(int(floor(fgrid.x)), 0, segsI - 1);
      int iz = clamp(int(floor(fgrid.y)), 0, segsI - 1);
      float h00 = texelFetch(uHeightMaps[2], ivec2(ix, iz), 0).r;
      float h10 = texelFetch(uHeightMaps[2], ivec2(ix + 1, iz), 0).r;
      float h01 = texelFetch(uHeightMaps[2], ivec2(ix, iz + 1), 0).r;
      float h11 = texelFetch(uHeightMaps[2], ivec2(ix + 1, iz + 1), 0).r;
      evalGrassTerrainTri(
        h00, h10, h01, h11,
        fgrid.x - float(ix), fgrid.y - float(iz), uChunkBounds[2].z / segsF,
        grassGroundY, grassSlopeXZ, grassTerrainNormal
      );
      vec2 muv = (cuv * 255.0 + 0.5) / 256.0;
      vec2 ctrlUv = (cuv * 511.0 + 0.5) / 512.0;
      grassSplatVal = texture2D(uSplatMaps[2], muv);
      grassCtrlVal = texture2D(uControlMaps[2], ctrlUv);
      grassHasChunk = true;
    }
  }
  if (!grassHasChunk && uChunkBounds[3].w > 0.5) {
    vec2 cuv = (grassWorldXZ - uChunkBounds[3].xy) / uChunkBounds[3].z;
    if (cuv.x >= 0.0 && cuv.x <= 1.0 && cuv.y >= 0.0 && cuv.y <= 1.0) {
      float segsF = max(1.0, floor(uChunkBounds[3].w + 0.5));
      int segsI = int(segsF);
      vec2 fgrid = clamp(cuv, 0.0, 1.0) * segsF;
      int ix = clamp(int(floor(fgrid.x)), 0, segsI - 1);
      int iz = clamp(int(floor(fgrid.y)), 0, segsI - 1);
      float h00 = texelFetch(uHeightMaps[3], ivec2(ix, iz), 0).r;
      float h10 = texelFetch(uHeightMaps[3], ivec2(ix + 1, iz), 0).r;
      float h01 = texelFetch(uHeightMaps[3], ivec2(ix, iz + 1), 0).r;
      float h11 = texelFetch(uHeightMaps[3], ivec2(ix + 1, iz + 1), 0).r;
      evalGrassTerrainTri(
        h00, h10, h01, h11,
        fgrid.x - float(ix), fgrid.y - float(iz), uChunkBounds[3].z / segsF,
        grassGroundY, grassSlopeXZ, grassTerrainNormal
      );
      vec2 muv = (cuv * 255.0 + 0.5) / 256.0;
      vec2 ctrlUv = (cuv * 511.0 + 0.5) / 512.0;
      grassSplatVal = texture2D(uSplatMaps[3], muv);
      grassCtrlVal = texture2D(uControlMaps[3], ctrlUv);
      grassHasChunk = true;
    }
  }
}
#include <beginnormal_vertex>
// Blend blade normal 72% toward terrain normal with slight sky bias so blades never go pitch black
objectNormal = normalize(mix(objectNormal, grassTerrainNormal, 0.72) + vec3(0.0, 0.15, 0.0));
`;

const GRASS_VERT_BEGIN = /* glsl */ `
#include <begin_vertex>
{
  float roadMask = grassCtrlVal.r;
  float waterMask = grassCtrlVal.g;
  float splatSum = grassSplatVal.r + grassSplatVal.g + grassSplatVal.b + grassSplatVal.a;
  vec4 splatN = splatSum > 0.001 ? (grassSplatVal / splatSum) : vec4(1.0, 0.0, 0.0, 0.0);
  float urban = splatN.a;

  // Wide radial far-edge fade so distant tufts shrink invisibly into matching ground color
  float edgeFade = 1.0 - smoothstep(uHalfExtent * 0.50, uHalfExtent * 0.98, length(grassRelXZ));

  // Suppress grass on water, paved asphalt surface (roadMask > 0.992), urban (> 0.30), unbound chunks, or steep cuts
  float validMask = grassHasChunk ? 1.0 : 0.0;
  float edgeWarp =
    sin(grassWorldXZ.x * 0.72 + grassWorldXZ.y * 0.49) * 0.015 +
    sin(grassWorldXZ.x * 1.91 - grassWorldXZ.y * 1.53) * 0.008;
  if (waterMask > 0.02 || roadMask > 0.992 || urban > 0.30) {
    validMask = 0.0;
  }
  float slopeMask = smoothstep(0.68, 0.79, grassTerrainNormal.y);

  // Lush irregular verge clumps hug right up to the weathered asphalt edge
  float shoulderTaper = smoothstep(0.993, 0.915, roadMask + edgeWarp);
  float vergeBand = smoothstep(0.42, 0.76, roadMask) * (1.0 - smoothstep(0.982, 0.994, roadMask));
  float tightVerge = smoothstep(0.76, 0.89, roadMask) * (1.0 - smoothstep(0.982, 0.994, roadMask));
  float aridity = uHazeAndBiome.w;
  float aridBlend = smoothstep(0.38, 0.56, aridity);
  float seed = aBaseOffset.z;

  // Clean open farmland: suppress uniform grass ticks inside tilled/harvested fields
  // while preserving natural wild meadow/weed verges along the road margin
  float openFarmSuppress = 1.0 - smoothstep(0.34, 0.54, splatN.b) * (1.0 - smoothstep(0.15, 0.65, vergeBand));

  // Coherent multi-frequency clump waves break up uniform grids into organic wild patches
  float clumpField =
    0.5 + 0.28 * sin(grassWorldXZ.x * 0.57 + grassWorldXZ.y * 0.43) +
    0.22 * cos(grassWorldXZ.x * 1.37 - grassWorldXZ.y * 1.19 + seed * 3.1);
  float macroPatch =
    0.5 + 0.30 * sin(grassWorldXZ.x * 0.16 - grassWorldXZ.y * 0.19) +
    0.20 * cos(grassWorldXZ.x * 0.34 + grassWorldXZ.y * 0.27);
  float meadowClumpMask = mix(smoothstep(0.18, 0.58, clumpField), 1.0, vergeBand * 0.68);
  float aridClumpMask = mix(meadowClumpMask, smoothstep(0.24, 0.56, clumpField), aridBlend * 0.78);

  // Tall lush roadside weeds/ferns in the verge band (up to ~1.9x height in organic clumps)
  float vergeLushness =
    mix(1.0, 1.48 + 0.48 * smoothstep(0.28, 0.78, clumpField), vergeBand) *
    mix(1.0, 1.18, tightVerge);

  // Varied clump heights across temperate meadow & semi-arid weeds
  float lushScale = 0.74 + fract(seed * 17.31) * 0.64;
  float aridWeedScale = 0.80 + fract(seed * 23.71) * 1.10;
  float randScale = mix(lushScale, aridWeedScale, aridBlend);
  float biomeHeight = mix(1.04, 1.0, aridBlend) * (0.88 + 0.24 * splatN.r);
  // Suppress grass smoothly on OSM paved side streets (ctrl.b) and unpaved farm tracks (ctrl.a)
  float osmRoadGrassMask =
    (1.0 - smoothstep(0.10, 0.32, grassCtrlVal.b)) *
    (1.0 - smoothstep(0.15, 0.48, grassCtrlVal.a));
  float tuftScale =
    validMask *
    openFarmSuppress *
    slopeMask *
    edgeFade *
    shoulderTaper *
    osmRoadGrassMask *
    aridClumpMask *
    vergeLushness *
    randScale *
    biomeHeight;

  // Per-tuft deterministic yaw + varied pitch splay so clumps never look like vertical needles
  float yaw = seed * 6.2831853;
  float cy = cos(yaw);
  float sy = sin(yaw);
  float pitchTilt = (fract(seed * 31.7) - 0.5) * 0.52;
  vec3 localPos = transformed;
  localPos.xz += vec2(pitchTilt * localPos.y, (fract(seed * 13.3) - 0.5) * 0.52 * localPos.y);
  localPos.xz = vec2(localPos.x * cy - localPos.z * sy, localPos.x * sy + localPos.z * cy);
  localPos *= tuftScale;

  // Tip-only wind bend driven by uTime and coherent world-space gust waves
  float bladeFrac = uv.y;
  float bendW = bladeFrac * bladeFrac * tuftScale;
  float gustPhase = grassWorldXZ.x * 0.24 + grassWorldXZ.y * 0.19 + seed * 4.5;
  float windX = (sin(uTime * 2.15 + gustPhase) * 0.65 + sin(uTime * 4.1 + gustPhase * 1.6) * 0.35) * 0.12;
  float windZ = cos(uTime * 1.75 + gustPhase * 1.25) * 0.08;
  localPos.x += windX * bendW;
  localPos.z += windZ * bendW;
  localPos.y -= (abs(windX) + abs(windZ)) * 0.20 * bendW;

  // Earth curvature drop matching TerrainMaterial so blades sit flush on the surface
  vec2 camDeltaXZ = grassWorldXZ - cameraPosition.xz;
  float curvDrop = dot(camDeltaXZ, camDeltaXZ) / 14880000.0;

  // Sink clump bases cleanly below the exact triangle surface proportionally to terrain slope
  float slopeDropM = min(length(grassSlopeXZ), 1.4) * 0.11;
  float seatedGroundY = grassGroundY - (0.045 + slopeDropM);
  grassWorldCenter = vec3(grassWorldXZ.x, seatedGroundY - curvDrop, grassWorldXZ.y);
  transformed = grassWorldCenter + localPos;

  vGrassHeightFrac = bladeFrac;
  vGrassSeed = seed;
  vGrassFarmWeight = splatN.b;
  vGrassForestWeight = splatN.g;
  vGrassVergeFactor = vergeBand;
  vGrassDryPatch = smoothstep(0.54, 0.84, macroPatch) * (0.45 + 0.55 * fract(seed * 9.17));
  vGrassWorldPos = transformed;
}
`;

const GRASS_VERT_PROJECT = /* glsl */ `
vec4 mvPosition = modelViewMatrix * vec4( transformed, 1.0 );
gl_Position = projectionMatrix * mvPosition;
`;

const GRASS_FRAG_PARS = /* glsl */ `
#include <common>
uniform vec3 uGrassBaseTint;
uniform vec3 uGrassTipTint;
uniform vec3 uForestTint;
uniform vec3 uFarmTint;
uniform vec3 uHazeColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec4 uHazeAndBiome;
uniform vec4 uAtmoStyle;

varying float vGrassHeightFrac;
varying float vGrassSeed;
varying float vGrassFarmWeight;
varying float vGrassForestWeight;
varying float vGrassVergeFactor;
varying float vGrassDryPatch;
varying vec3 vGrassWorldPos;
`;

const GRASS_FRAG_COLOR = /* glsl */ `
#include <color_fragment>
{
  float aridity = uHazeAndBiome.w;
  float aridBlend = smoothstep(0.38, 0.56, aridity);
  // Ground-matched vibrant sunlit meadow hue blended toward local terrain color
  vec3 soilLift = mix(vec3(0.34, 0.42, 0.18), vec3(0.49, 0.43, 0.26), aridity);
  vec3 satGroundColor = mix(uGrassBaseTint, uForestTint, vGrassForestWeight * 0.68);
  satGroundColor = mix(satGroundColor, uFarmTint, vGrassFarmWeight * 0.36);
  satGroundColor = mix(satGroundColor, soilLift, 0.20 + aridity * 0.16);
  vec3 richBladeBase = mix(uGrassBaseTint, satGroundColor, 0.68);
  vec3 richBladeTip = mix(uGrassTipTint, satGroundColor * 1.18, 0.44);

  // Sunlit roadside verge accents: vibrant fresh yellow-green meadow + warm russet/bronze dry-weed patches
  vec3 vergeSunTip = vec3(0.56, 0.68, 0.20);
  vec3 russetWeedBase = vec3(0.42, 0.27, 0.14);
  vec3 russetWeedTip = vec3(0.62, 0.41, 0.21);
  float vergeLushMix = vGrassVergeFactor * (1.0 - aridBlend * 0.7);
  richBladeTip = mix(richBladeTip, vergeSunTip, vergeLushMix * 0.32);
  float russetMix = vGrassVergeFactor * vGrassDryPatch * (1.0 - aridBlend * 0.65) * 0.72;
  richBladeBase = mix(richBladeBase, russetWeedBase, russetMix * 0.85);
  richBladeTip = mix(richBladeTip, russetWeedTip, russetMix);

  // When aridity >= 0.45, shift tufts toward dry golden straw and dusty olive weeds
  vec3 dustyOlive = vec3(0.38, 0.39, 0.22);
  vec3 goldenStraw = vec3(0.64, 0.54, 0.30);
  float strawMix = smoothstep(0.28, 0.78, vGrassSeed);
  vec3 aridBase = mix(dustyOlive * 0.88, goldenStraw * 0.78, strawMix * 0.68);
  vec3 aridTip = mix(dustyOlive * 1.10, goldenStraw * 1.06, strawMix);
  richBladeBase = mix(richBladeBase, aridBase, aridBlend * 0.76);
  richBladeTip = mix(richBladeTip, aridTip, aridBlend * 0.80);

  // Lifted root-to-tip shading (0.64 grounded base -> 1.12 sunlit tip) avoids dark black-bristle spikes
  float rootAo = mix(0.64, 1.12, smoothstep(0.0, 0.78, vGrassHeightFrac));
  float warmShift = 0.90 + vGrassSeed * 0.22;
  diffuseColor.rgb *= mix(richBladeBase, richBladeTip, vGrassHeightFrac) * rootAo * warmShift;
}
`;

const GRASS_FRAG_HAZE = /* glsl */ `
#include <opaque_fragment>
{
  vec3 viewVec = vGrassWorldPos - cameraPosition;
  float dist = length(viewVec);
  vec3 viewDir = viewVec / max(dist, 0.0001);

  // Subtle sunlit translucent warm tip glow on sunlit grass & verge weeds
  float sunDot = max(dot(viewDir, uSunDir), 0.0);
  float sunElev = smoothstep(0.02, 0.48, uSunDir.y);
  float backlitGrass = pow(sunDot, 3.0) * 0.24 + 0.14;
  gl_FragColor.rgb += vec3(0.14, 0.19, 0.04) * uSunColor * backlitGrass * sunElev * vGrassHeightFrac * (0.65 + 0.45 * vGrassVergeFactor);

  float hazeDensity = uHazeAndBiome.x;
  float baseY = uHazeAndBiome.y;
  float heightFalloff = max(45.0, uHazeAndBiome.z);

  float avgHeight = max(0.0, 0.5 * (vGrassWorldPos.y + cameraPosition.y) - baseY);
  float heightScale = 0.42 + 0.58 * exp(-avgHeight / heightFalloff);
  float effDist = max(0.0, dist - 300.0);
  float hazeFactor = clamp(1.0 - exp(-effDist * hazeDensity * heightScale), 0.0, uAtmoStyle.y);

  float mieGlow = pow(sunDot, 6.0) * uAtmoStyle.x * smoothstep(0.08, 0.75, hazeFactor);
  vec3 scatterTint = uHazeColor + uSunColor * mieGlow;

  gl_FragColor.rgb = mix(gl_FragColor.rgb, scatterTint, hazeFactor);
}
`;

export function applyPaletteToGrassUniforms(
  uniforms: GrassRingSharedUniforms,
  palette: BiomePalette
): void {
  const aridity = palette.aridity;
  // Match actual local terrain brightness & vibrant sunlit green-olive hue
  uniforms.uGrassBaseTint.value.setRGB(
    Math.min(1, palette.grassTint.r * (1.02 + aridity * 0.08)),
    Math.min(1, palette.grassTint.g * (1.08 - aridity * 0.06)),
    Math.min(1, palette.grassTint.b * 0.86)
  );
  uniforms.uGrassTipTint.value.setRGB(
    Math.min(1, palette.grassTint.r * 1.24 + aridity * 0.08),
    Math.min(1, palette.grassTint.g * 1.28),
    Math.min(1, palette.grassTint.b * 0.84)
  );
  uniforms.uForestTint.value.setRGB(
    palette.forestTint.r * 1.08,
    palette.forestTint.g * 1.08,
    palette.forestTint.b * 0.96
  );
  uniforms.uFarmTint.value.setRGB(
    palette.farmTint.r * 1.02,
    palette.farmTint.g * 1.00,
    palette.farmTint.b * 0.92
  );
  uniforms.uHazeColor.value.setRGB(palette.hazeColor.r, palette.hazeColor.g, palette.hazeColor.b);
  uniforms.uHazeAndBiome.value.w = aridity;
}

/**
 * Single-draw-call GPU toroidal roadside grass ring.
 */
export class RoadsideGrassRing {
  public readonly root = new THREE.Group();
  public readonly uniforms: GrassRingSharedUniforms;

  private readonly dummyHeightTex: THREE.DataTexture;
  private readonly dummySplatTex: THREE.DataTexture;
  private readonly dummyControlTex: THREE.DataTexture;
  private readonly material: THREE.MeshStandardMaterial;

  private presetTier: GraphicsPresetTier;
  private config: GrassRingPresetConfig;
  private mesh: THREE.InstancedMesh;
  private geometry: THREE.BufferGeometry;
  private boundChunkKeys: [string, string, string, string] = ['', '', '', ''];
  private boundCount = 0;
  private disposed = false;

  constructor(palette: BiomePalette, presetTier: GraphicsPresetTier = 'high') {
    this.root.name = 'v2-roadside-grass-ring';
    this.presetTier = presetTier;
    this.config = getGrassRingPresetConfig(presetTier);

    this.dummyHeightTex = createDummyHeightTexture();
    this.dummySplatTex = createDummySplatTexture();
    this.dummyControlTex = createDummyControlTexture();

    this.uniforms = {
      uCameraPos: { value: new THREE.Vector3() },
      uGrassCenterXZ: { value: new THREE.Vector2() },
      uTime: { value: 0 },
      uHalfExtent: { value: this.config.halfExtentM },
      uChunkBounds: {
        value: [
          new THREE.Vector4(0, 0, 512, 0),
          new THREE.Vector4(0, 0, 512, 0),
          new THREE.Vector4(0, 0, 512, 0),
          new THREE.Vector4(0, 0, 512, 0),
        ],
      },
      uHeightMaps: {
        value: [this.dummyHeightTex, this.dummyHeightTex, this.dummyHeightTex, this.dummyHeightTex],
      },
      uSplatMaps: {
        value: [this.dummySplatTex, this.dummySplatTex, this.dummySplatTex, this.dummySplatTex],
      },
      uControlMaps: {
        value: [
          this.dummyControlTex,
          this.dummyControlTex,
          this.dummyControlTex,
          this.dummyControlTex,
        ],
      },
      uGrassBaseTint: { value: new THREE.Color() },
      uGrassTipTint: { value: new THREE.Color() },
      uForestTint: { value: new THREE.Color() },
      uFarmTint: { value: new THREE.Color() },
      uHazeColor: { value: new THREE.Color(palette.hazeColor.r, palette.hazeColor.g, palette.hazeColor.b) },
      uSunDir: { value: new THREE.Vector3(0.55, 0.58, 0.6).normalize() },
      uSunColor: { value: new THREE.Color('#fff5db') },
      uHazeAndBiome: { value: new THREE.Vector4(0.000032, -20.0, 260.0, palette.aridity) },
      uAtmoStyle: { value: new THREE.Vector4(0.24, 0.94, 0.0, 0.0) },
    };

    applyPaletteToGrassUniforms(this.uniforms, palette);

    this.material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0.0,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.material.customProgramCacheKey = () => 'v2-toroidal-grass-ring-v5';
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uCameraPos = this.uniforms.uCameraPos;
      shader.uniforms.uGrassCenterXZ = this.uniforms.uGrassCenterXZ;
      shader.uniforms.uTime = this.uniforms.uTime;
      shader.uniforms.uHalfExtent = this.uniforms.uHalfExtent;
      shader.uniforms.uChunkBounds = this.uniforms.uChunkBounds;
      shader.uniforms.uHeightMaps = this.uniforms.uHeightMaps;
      shader.uniforms.uSplatMaps = this.uniforms.uSplatMaps;
      shader.uniforms.uControlMaps = this.uniforms.uControlMaps;
      shader.uniforms.uGrassBaseTint = this.uniforms.uGrassBaseTint;
      shader.uniforms.uGrassTipTint = this.uniforms.uGrassTipTint;
      shader.uniforms.uForestTint = this.uniforms.uForestTint;
      shader.uniforms.uFarmTint = this.uniforms.uFarmTint;
      shader.uniforms.uHazeColor = this.uniforms.uHazeColor;
      shader.uniforms.uSunDir = this.uniforms.uSunDir;
      shader.uniforms.uSunColor = this.uniforms.uSunColor;
      shader.uniforms.uHazeAndBiome = this.uniforms.uHazeAndBiome;
      shader.uniforms.uAtmoStyle = this.uniforms.uAtmoStyle;

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', GRASS_VERT_PARS)
        .replace('#include <beginnormal_vertex>', GRASS_VERT_BEGIN_NORMAL)
        .replace('#include <begin_vertex>', GRASS_VERT_BEGIN)
        .replace('#include <project_vertex>', GRASS_VERT_PROJECT);

      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', GRASS_FRAG_PARS)
        .replace('#include <color_fragment>', GRASS_FRAG_COLOR)
        .replace('#include <opaque_fragment>', GRASS_FRAG_HAZE);
    };

    const built = this.createMeshForConfig(this.config);
    this.geometry = built.geometry;
    this.mesh = built.mesh;
    this.root.add(this.mesh);
  }

  private createMeshForConfig(cfg: GrassRingPresetConfig): {
    geometry: THREE.BufferGeometry;
    mesh: THREE.InstancedMesh;
  } {
    const geometry = buildCrossedGrassTuftGeometry();
    const offsets = buildGrassRingBaseOffsets(cfg.count, cfg.boxSizeM);
    geometry.setAttribute('aBaseOffset', new THREE.InstancedBufferAttribute(offsets, 3));

    const mesh = new THREE.InstancedMesh(geometry, this.material, cfg.count);
    mesh.name = 'v2-toroidal-grass-mesh';
    mesh.count = cfg.count;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = this.presetTier !== 'low';

    // Initialize instance matrices to identity once at boot (never updated on CPU per frame)
    const identity = new THREE.Matrix4();
    for (let i = 0; i < cfg.count; i++) {
      mesh.setMatrixAt(i, identity);
    }
    mesh.instanceMatrix.needsUpdate = true;
    return { geometry, mesh };
  }

  public setPalette(palette: BiomePalette): void {
    applyPaletteToGrassUniforms(this.uniforms, palette);
  }

  public setGraphicsPreset(tier: GraphicsPresetTier): void {
    if (this.disposed || this.presetTier === tier) return;
    this.presetTier = tier;
    const nextCfg = getGrassRingPresetConfig(tier);
    const needsRebuild =
      nextCfg.count !== this.config.count || nextCfg.boxSizeM !== this.config.boxSizeM;
    this.config = nextCfg;
    this.uniforms.uHalfExtent.value = nextCfg.halfExtentM;

    if (needsRebuild) {
      this.root.remove(this.mesh);
      this.mesh.dispose();
      this.geometry.dispose();
      const built = this.createMeshForConfig(nextCfg);
      this.geometry = built.geometry;
      this.mesh = built.mesh;
      this.root.add(this.mesh);
    } else {
      this.mesh.receiveShadow = tier !== 'low';
    }
  }

  /**
   * Clears active chunk texture bindings (e.g. when switching courses or evicting all chunks)
   * so the shader never holds references to disposed chunk textures.
   */
  public clearChunkBindings(): void {
    if (this.disposed) return;
    const bounds = this.uniforms.uChunkBounds.value;
    const hMaps = this.uniforms.uHeightMaps.value;
    const sMaps = this.uniforms.uSplatMaps.value;
    const cMaps = this.uniforms.uControlMaps.value;
    for (let i = 0; i < 4; i++) {
      bounds[i].set(0, 0, 512, 0);
      hMaps[i] = this.dummyHeightTex;
      sMaps[i] = this.dummySplatTex;
      cMaps[i] = this.dummyControlTex;
      this.boundChunkKeys[i] = '';
    }
    this.boundCount = 0;
    this.mesh.visible = false;
  }

  /**
   * Computes the forward-biased toroidal grass box center in world `(x, z)` so callers can
   * query surrounding LOD 0 chunks covering the entire active grass patch.
   */
  public getWrapCenterXZ(
    cameraPos: THREE.Vector3,
    camForwardX = 0,
    camForwardZ = 0
  ): { x: number; z: number } {
    const fwdLen = Math.hypot(camForwardX, camForwardZ);
    const biasM = fwdLen > 1e-4 ? this.config.halfExtentM * 0.62 : 0;
    const fx = fwdLen > 1e-4 ? camForwardX / fwdLen : 0;
    const fz = fwdLen > 1e-4 ? camForwardZ / fwdLen : 0;
    return {
      x: cameraPos.x + fx * biasM,
      z: cameraPos.z + fz * biasM,
    };
  }

  /**
   * Updates `uCameraPos`, `uTime`, and re-binds the 4 surrounding LOD 0 chunk textures
   * ONLY when the surrounding chunk set changes. Zero CPU instance matrix updates!
   */
  public update(
    cameraPos: THREE.Vector3,
    surroundingLod0Chunks: readonly LoadedTerrainChunk[],
    dtSeconds: number,
    camForwardX = 0,
    camForwardZ = 0
  ): void {
    if (this.disposed) return;

    this.uniforms.uCameraPos.value.copy(cameraPos);
    const wrapCenter = this.getWrapCenterXZ(cameraPos, camForwardX, camForwardZ);
    this.uniforms.uGrassCenterXZ.value.set(wrapCenter.x, wrapCenter.z);
    this.uniforms.uTime.value += Math.max(0, Math.min(0.1, dtSeconds));

    let changed = false;
    let activeCount = 0;
    for (let i = 0; i < 4; i++) {
      const chunk = surroundingLod0Chunks[i];
      const nextKey = chunk && chunk.heightMapTexture ? chunk.key : '';
      if (nextKey) activeCount++;
      if (this.boundChunkKeys[i] !== nextKey) {
        changed = true;
      }
    }

    if (changed) {
      const bounds = this.uniforms.uChunkBounds.value;
      const hMaps = this.uniforms.uHeightMaps.value;
      const sMaps = this.uniforms.uSplatMaps.value;
      const cMaps = this.uniforms.uControlMaps.value;

      for (let i = 0; i < 4; i++) {
        const chunk = surroundingLod0Chunks[i];
        if (chunk && chunk.heightMapTexture) {
          const segCount = Math.max(1, chunk.heightMapSegments ?? chunk.segments);
          bounds[i].set(chunk.minX, chunk.minZ, chunk.sizeM, segCount);
          hMaps[i] = chunk.heightMapTexture;
          sMaps[i] = chunk.splatTexture;
          cMaps[i] = chunk.controlTexture;
          this.boundChunkKeys[i] = chunk.key;
        } else {
          bounds[i].set(0, 0, 512, 0.0);
          hMaps[i] = this.dummyHeightTex;
          sMaps[i] = this.dummySplatTex;
          cMaps[i] = this.dummyControlTex;
          this.boundChunkKeys[i] = '';
        }
      }
      this.boundCount = activeCount;
    }

    this.mesh.visible = this.boundCount > 0;
  }

  public getStats(): { drawCalls: number; tuftCount: number; boundChunks: number; boxSizeM: number } {
    return {
      drawCalls: this.mesh.visible ? 1 : 0,
      tuftCount: this.mesh.visible ? this.config.count : 0,
      boundChunks: this.boundCount,
      boxSizeM: this.config.boxSizeM,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearChunkBindings();
    this.root.remove(this.mesh);
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.dummyHeightTex.dispose();
    this.dummySplatTex.dispose();
    this.dummyControlTex.dispose();
  }
}
