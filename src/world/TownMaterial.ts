/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Non-stretching procedural facade & roof atlas PBR material for World Engine V2 towns.
 *
 * Extends `THREE.MeshStandardMaterial` (`vertexColors: true`, `roughness: 0.85`) via
 * `onBeforeCompile` so all town chunks share ONE compiled GPU shader program while
 * retaining full Three.js PBR shadows, sky PMREM reflections, and `AgXToneMapping`:
 *  - Passes world-meter `vTileUv` and per-building `vAtlasCell` (`vec2 aAtlasCell`) from
 *    vertex to fragment shader.
 *  - Samples the 4x4 regional facade/roof atlas with explicit mipmap derivatives:
 *    `textureGrad(map, vAtlasCell + (fract(vTileUv) * 0.244 + 0.003), dFdx(vTileUv) * 0.244, dFdy(vTileUv) * 0.244)`
 *    preventing both window stretching on wide facades and mipmap seam bleeding across cells.
 *  - Applies Earth curvature drop matching `TerrainMaterial.ts` and height-aware exponential
 *    aerial perspective haze so distant towns dissolve naturally into the horizon.
 */

import * as THREE from 'three';
import type { BiomePalette } from './BiomeAtlas.ts';

export const LOD0_COVERAGE_GRID_SIZE = 16;

export interface TownSharedUniforms {
  uHazeColor: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  /** [hazeDensityPerM, hazeBaseY, hazeHeightFalloffM, aridity01] */
  uHazeAndBiome: { value: THREE.Vector4 };
  /** [mieStrength, maxHazeOpacity, wetness01, reserved] */
  uAtmoStyle: { value: THREE.Vector4 };
  /** 16x16 R/RGBA occupancy mask: R > 0.5 means that LOD 0 chunk cell `(baseCx + gx, baseCz + gz)` is loaded. */
  uLod0CoverageMask: { value: THREE.DataTexture };
  /** [baseCx, baseCz, lod0ChunkSizeM, gridSize] */
  uLod0CoverageInfo: { value: THREE.Vector4 };
}

export const TOWN_MATERIAL_CACHE_KEY = 'v2-town-atlas-pbr-v1';
export const TOWN_LOD1_MATERIAL_CACHE_KEY = 'v2-town-atlas-pbr-lod1-v1';

/**
 * Updates a `gridSize * gridSize * 4` RGBA8 occupancy buffer centered around `(camX, camZ)`
 * and returns the integer origin `(baseCx, baseCz)` of the grid.
 */
export function fillLod0CoverageMaskBytes(
  outRgba: Uint8Array,
  gridSize: number,
  lod0ChunkSizeM: number,
  camX: number,
  camZ: number,
  isLod0Loaded: (cx: number, cz: number) => boolean
): { baseCx: number; baseCz: number } {
  const half = Math.floor(gridSize / 2);
  const centerCx = Number.isFinite(camX) ? Math.floor(camX / lod0ChunkSizeM) : 0;
  const centerCz = Number.isFinite(camZ) ? Math.floor(camZ / lod0ChunkSizeM) : 0;
  const baseCx = centerCx - half;
  const baseCz = centerCz - half;

  for (let gz = 0; gz < gridSize; gz++) {
    const cz = baseCz + gz;
    const row = gz * gridSize;
    for (let gx = 0; gx < gridSize; gx++) {
      const cx = baseCx + gx;
      const o4 = (row + gx) * 4;
      const val = isLod0Loaded(cx, cz) ? 255 : 0;
      outRgba[o4] = val;
      outRgba[o4 + 1] = val;
      outRgba[o4 + 2] = val;
      outRgba[o4 + 3] = 255;
    }
  }
  return { baseCx, baseCz };
}

/**
 * CPU reference mirror of the GPU coverage lookup in `TownMaterial`: returns `true` when
 * a building centroid `(worldCx, worldCz)` lies inside a loaded LOD 0 cell marked in `maskRgba`.
 */
export function isCentroidCoveredByLod0Mask(
  worldCx: number,
  worldCz: number,
  maskRgba: Uint8Array,
  baseCx: number,
  baseCz: number,
  lod0ChunkSizeM: number,
  gridSize: number
): boolean {
  const cellX = Math.floor(worldCx / Math.max(lod0ChunkSizeM, 1));
  const cellZ = Math.floor(worldCz / Math.max(lod0ChunkSizeM, 1));
  const relX = cellX - baseCx;
  const relZ = cellZ - baseCz;
  if (relX < 0 || relX >= gridSize || relZ < 0 || relZ >= gridSize) {
    return false;
  }
  return maskRgba[(relZ * gridSize + relX) * 4] > 127;
}

export function createTownSharedUniforms(palette: BiomePalette): TownSharedUniforms {
  const covBytes = new Uint8Array(LOD0_COVERAGE_GRID_SIZE * LOD0_COVERAGE_GRID_SIZE * 4);
  const covTex = new THREE.DataTexture(
    covBytes,
    LOD0_COVERAGE_GRID_SIZE,
    LOD0_COVERAGE_GRID_SIZE,
    THREE.RGBAFormat,
    THREE.UnsignedByteType
  );
  covTex.minFilter = THREE.NearestFilter;
  covTex.magFilter = THREE.NearestFilter;
  covTex.wrapS = THREE.ClampToEdgeWrapping;
  covTex.wrapT = THREE.ClampToEdgeWrapping;
  covTex.generateMipmaps = false;
  covTex.flipY = false;
  covTex.needsUpdate = true;

  return {
    uHazeColor: { value: new THREE.Color(palette.hazeColor.r, palette.hazeColor.g, palette.hazeColor.b) },
    uSunDir: { value: new THREE.Vector3(0.55, 0.58, 0.6).normalize() },
    uSunColor: { value: new THREE.Color('#fff5db') },
    uHazeAndBiome: { value: new THREE.Vector4(0.000032, -20.0, 260.0, palette.aridity) },
    uAtmoStyle: { value: new THREE.Vector4(0.24, 0.94, 0.0, 0.0) },
    uLod0CoverageMask: { value: covTex },
    uLod0CoverageInfo: { value: new THREE.Vector4(0, 0, 512, LOD0_COVERAGE_GRID_SIZE) },
  };
}

export function applyPaletteToTownUniforms(
  uniforms: TownSharedUniforms,
  palette: BiomePalette
): void {
  uniforms.uHazeColor.value.setRGB(palette.hazeColor.r, palette.hazeColor.g, palette.hazeColor.b);
  uniforms.uHazeAndBiome.value.w = palette.aridity;
}

const TOWN_VERT_PARS = /* glsl */ `
#include <common>
attribute vec2 aAtlasCell;
attribute vec2 aBuildingCentroid;
uniform sampler2D uLod0CoverageMask;
uniform vec4 uLod0CoverageInfo;
uniform float uExcludeLod0;
varying vec2 vTileUv;
varying vec2 vAtlasCell;
varying vec3 vTownWorldPos;
varying float vHideBuilding;
`;

const TOWN_VERT_BEGIN = /* glsl */ `
#include <begin_vertex>
{
  bool hideInLod0 = false;
  if (uExcludeLod0 > 0.5) {
    vec2 cellXZ = floor(aBuildingCentroid / max(uLod0CoverageInfo.z, 1.0));
    vec2 relCell = cellXZ - uLod0CoverageInfo.xy;
    if (
      relCell.x >= 0.0 &&
      relCell.x < uLod0CoverageInfo.w &&
      relCell.y >= 0.0 &&
      relCell.y < uLod0CoverageInfo.w
    ) {
      vec2 covUv = (relCell + 0.5) / uLod0CoverageInfo.w;
      if (texture2D(uLod0CoverageMask, covUv).r > 0.5) {
        hideInLod0 = true;
      }
    }
  }
  vHideBuilding = hideInLod0 ? 1.0 : 0.0;
  if (hideInLod0) {
    transformed = vec3(aBuildingCentroid.x, -10000.0, aBuildingCentroid.y);
  }
  vec4 wp = modelMatrix * vec4(transformed, 1.0);
  // Subtle Earth curvature drop matching TerrainMaterial.ts so distant towns stay grounded
  vec2 camDeltaXZ = wp.xz - cameraPosition.xz;
  float curvDrop = dot(camDeltaXZ, camDeltaXZ) / 14880000.0;
  transformed.y -= curvDrop;
  vTownWorldPos = vec3(wp.x, wp.y - curvDrop, wp.z);
  vTileUv = uv;
  vAtlasCell = aAtlasCell;
}
`;

const TOWN_FRAG_PARS = /* glsl */ `
#include <common>
uniform vec3 uHazeColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec4 uHazeAndBiome;
uniform vec4 uAtmoStyle;

varying vec2 vTileUv;
varying vec2 vAtlasCell;
varying vec3 vTownWorldPos;
varying float vHideBuilding;
`;

const TOWN_FRAG_MAP = /* glsl */ `
if (vHideBuilding > 0.5) discard;
#ifdef USE_MAP
  vec2 cellUv = vAtlasCell + (fract(vTileUv) * 0.244 + 0.003);
  vec4 sampledDiffuseColor = textureGrad(map, cellUv, dFdx(vTileUv) * 0.244, dFdy(vTileUv) * 0.244);
  diffuseColor *= sampledDiffuseColor;
#endif
`;

const TOWN_FRAG_HAZE = /* glsl */ `
#include <opaque_fragment>
{
  vec3 viewVec = vTownWorldPos - cameraPosition;
  float dist = length(viewVec);
  vec3 viewDir = viewVec / max(dist, 0.0001);

  float hazeDensity = uHazeAndBiome.x;
  float baseY = uHazeAndBiome.y;
  float heightFalloff = max(45.0, uHazeAndBiome.z);

  float avgHeight = max(0.0, 0.5 * (vTownWorldPos.y + cameraPosition.y) - baseY);
  float heightScale = 0.42 + 0.58 * exp(-avgHeight / heightFalloff);
  float effDist = max(0.0, dist - 300.0);
  float hazeFactor = clamp(1.0 - exp(-effDist * hazeDensity * heightScale), 0.0, uAtmoStyle.y);

  float sunDot = max(dot(viewDir, uSunDir), 0.0);
  float mieGlow = pow(sunDot, 6.0) * uAtmoStyle.x * smoothstep(0.08, 0.75, hazeFactor);
  vec3 scatterTint = uHazeColor + uSunColor * mieGlow;

  gl_FragColor.rgb = mix(gl_FragColor.rgb, scatterTint, hazeFactor);
}
`;

export interface CreateTownAtlasMaterialOptions {
  /** When true (LOD 1 chunks), collapses any building whose centroid falls inside a loaded LOD 0 chunk. */
  excludeLod0Coverage?: boolean;
}

/**
 * Creates a shared `MeshStandardMaterial` used by V2 merged town chunk meshes.
 */
export function createTownAtlasMaterial(
  facadeAtlas: THREE.Texture,
  sharedUniforms: TownSharedUniforms,
  options: CreateTownAtlasMaterialOptions = {}
): THREE.MeshStandardMaterial {
  const excludeLod0 = options.excludeLod0Coverage ? 1.0 : 0.0;
  const mat = new THREE.MeshStandardMaterial({
    map: facadeAtlas,
    vertexColors: true,
    roughness: 0.85,
    metalness: 0.04,
    fog: false,
  });

  mat.customProgramCacheKey = () =>
    excludeLod0 > 0.5 ? TOWN_LOD1_MATERIAL_CACHE_KEY : TOWN_MATERIAL_CACHE_KEY;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHazeColor = sharedUniforms.uHazeColor;
    shader.uniforms.uSunDir = sharedUniforms.uSunDir;
    shader.uniforms.uSunColor = sharedUniforms.uSunColor;
    shader.uniforms.uHazeAndBiome = sharedUniforms.uHazeAndBiome;
    shader.uniforms.uAtmoStyle = sharedUniforms.uAtmoStyle;
    shader.uniforms.uLod0CoverageMask = sharedUniforms.uLod0CoverageMask;
    shader.uniforms.uLod0CoverageInfo = sharedUniforms.uLod0CoverageInfo;
    shader.uniforms.uExcludeLod0 = { value: excludeLod0 };

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', TOWN_VERT_PARS)
      .replace('#include <begin_vertex>', TOWN_VERT_BEGIN);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', TOWN_FRAG_PARS)
      .replace('#include <map_fragment>', TOWN_FRAG_MAP)
      .replace('#include <opaque_fragment>', TOWN_FRAG_HAZE);
  };

  return mat;
}
