/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Multi-biome PBR splat-map terrain material (`THREE.MeshStandardMaterial` + `onBeforeCompile`)
 * for World Engine V2 streaming terrain chunks.
 *
 * Features:
 *  - Shared compiled GPU program across all chunks via stable `customProgramCacheKey`
 *  - WebGL2 `sampler2DArray` 5-layer procedural biome atlas (`BiomeAtlas.ts`)
 *  - Dual-scale rotated UV sampling (`sampleNoTile`) eliminating visible tiling
 *  - Distance blend (`180 m` -> `750 m`) transitioning micro PBR detail into macro biome albedo
 *  - Slope-based triplanar cliff rock (`smoothstep(0.15, 0.34, 1.0 - vWorldNormal.y)`)
 *  - Gravel/dirt road verge feathering from `controlMap.r`
 *  - Wet shoreline darkening & roughness drop (`0.28`) from `controlMap.g`
 *  - Refracted Earth curvature vertex drop (`distXZ^2 / 14880000.0`)
 *  - Height-aware exponential aerial perspective haze synced to `AtmosphereSystem`
 */

import * as THREE from 'three';
import type { BiomePalette } from './BiomeAtlas.ts';

export const TERRAIN_MATERIAL_CACHE_KEY = 'world-engine-v2-terrain-splat-v1';

/**
 * Shared uniform block updated once per route/weather/frame and bound across all
 * active terrain chunk materials so every chunk stays in sync with zero per-chunk churn.
 */
export interface TerrainSharedUniforms {
  uBiomeAtlas: { value: THREE.DataArrayTexture };
  uGrassTint: { value: THREE.Color };
  uForestTint: { value: THREE.Color };
  uFarmTint: { value: THREE.Color };
  uUrbanTint: { value: THREE.Color };
  uRockTint: { value: THREE.Color };
  uVergeTint: { value: THREE.Color };
  uHazeColor: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  /** [hazeDensityPerM, hazeBaseY, hazeHeightFalloffM, aridity01] */
  uHazeAndBiome: { value: THREE.Vector4 };
  /** [mieStrength, maxHazeOpacity, wetness01, reserved] */
  uAtmoStyle: { value: THREE.Vector4 };
}

export function createTerrainSharedUniforms(
  biomeAtlas: THREE.DataArrayTexture,
  palette: BiomePalette
): TerrainSharedUniforms {
  return {
    uBiomeAtlas: { value: biomeAtlas },
    uGrassTint: { value: new THREE.Color(palette.grassTint.r, palette.grassTint.g, palette.grassTint.b) },
    uForestTint: { value: new THREE.Color(palette.forestTint.r, palette.forestTint.g, palette.forestTint.b) },
    uFarmTint: { value: new THREE.Color(palette.farmTint.r, palette.farmTint.g, palette.farmTint.b) },
    uUrbanTint: { value: new THREE.Color(palette.urbanTint.r, palette.urbanTint.g, palette.urbanTint.b) },
    uRockTint: { value: new THREE.Color(palette.rockTint.r, palette.rockTint.g, palette.rockTint.b) },
    uVergeTint: { value: new THREE.Color(palette.vergeTint.r, palette.vergeTint.g, palette.vergeTint.b) },
    uHazeColor: { value: new THREE.Color(palette.hazeColor.r, palette.hazeColor.g, palette.hazeColor.b) },
    uSunDir: { value: new THREE.Vector3(0.55, 0.58, 0.60).normalize() },
    uSunColor: { value: new THREE.Color('#fff5db') },
    uHazeAndBiome: { value: new THREE.Vector4(0.000032, -20.0, 260.0, palette.aridity) },
    uAtmoStyle: { value: new THREE.Vector4(0.24, 0.94, 0.0, 0.0) },
  };
}

export function applyPaletteToTerrainUniforms(
  uniforms: TerrainSharedUniforms,
  palette: BiomePalette
): void {
  uniforms.uGrassTint.value.setRGB(palette.grassTint.r, palette.grassTint.g, palette.grassTint.b);
  uniforms.uForestTint.value.setRGB(palette.forestTint.r, palette.forestTint.g, palette.forestTint.b);
  uniforms.uFarmTint.value.setRGB(palette.farmTint.r, palette.farmTint.g, palette.farmTint.b);
  uniforms.uUrbanTint.value.setRGB(palette.urbanTint.r, palette.urbanTint.g, palette.urbanTint.b);
  uniforms.uRockTint.value.setRGB(palette.rockTint.r, palette.rockTint.g, palette.rockTint.b);
  uniforms.uVergeTint.value.setRGB(palette.vergeTint.r, palette.vergeTint.g, palette.vergeTint.b);
  uniforms.uHazeColor.value.setRGB(palette.hazeColor.r, palette.hazeColor.g, palette.hazeColor.b);
  uniforms.uHazeAndBiome.value.w = palette.aridity;
}

export interface CreateTerrainChunkMaterialOptions {
  sharedUniforms: TerrainSharedUniforms;
  splatMap: THREE.DataTexture;
  controlMap: THREE.DataTexture;
  /** Optional tiny LOD polygonOffset to prevent any overlap z-fighting during ring transitions. */
  lodPolygonOffsetFactor?: number;
  lodPolygonOffsetUnits?: number;
}

const TERRAIN_VERT_PARS = /* glsl */ `
#include <common>
varying vec3 vV2WorldPos;
varying vec3 vV2WorldNormal;
varying vec2 vV2ChunkUv;
`;

const TERRAIN_VERT_BEGIN = /* glsl */ `
#include <begin_vertex>
vec4 v2WorldPosRaw = modelMatrix * vec4(transformed, 1.0);
vec2 v2CamDeltaXZ = v2WorldPosRaw.xz - cameraPosition.xz;
float v2CurvDrop = dot(v2CamDeltaXZ, v2CamDeltaXZ) / 14880000.0;
transformed.y -= v2CurvDrop;
vV2WorldPos = vec3(v2WorldPosRaw.x, v2WorldPosRaw.y - v2CurvDrop, v2WorldPosRaw.z);
vV2WorldNormal = normalize(mat3(modelMatrix) * objectNormal);
vV2ChunkUv = uv;
`;

const TERRAIN_FRAG_PARS = /* glsl */ `
#include <common>
uniform highp sampler2DArray uBiomeAtlas;
uniform sampler2D uSplatMap;
uniform sampler2D uControlMap;
uniform vec3 uGrassTint;
uniform vec3 uForestTint;
uniform vec3 uFarmTint;
uniform vec3 uUrbanTint;
uniform vec3 uRockTint;
uniform vec3 uVergeTint;
uniform vec3 uHazeColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec4 uHazeAndBiome;
uniform vec4 uAtmoStyle;

varying vec3 vV2WorldPos;
varying vec3 vV2WorldNormal;
varying vec2 vV2ChunkUv;

float v2Hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float v2ValueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = v2Hash21(i);
  float b = v2Hash21(i + vec2(1.0, 0.0));
  float c = v2Hash21(i + vec2(0.0, 1.0));
  float d = v2Hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// Dual-scale rotated sampling removes visible texture periodicity from chase & helicopter cameras
vec4 sampleNoTile(vec2 worldXZ, float layer, float scale) {
  vec2 uv1 = worldXZ * scale;
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  vec2 uv2 = (rot * worldXZ) * (scale * 0.37) + vec2(0.31, 0.67);
  vec4 s1 = texture(uBiomeAtlas, vec3(uv1, layer));
  vec4 s2 = texture(uBiomeAtlas, vec3(uv2, layer));
  float blendW = 0.32 + 0.36 * v2ValueNoise(worldXZ * (scale * 0.14));
  return mix(s1, s2, blendW);
}

vec4 sampleTriplanarRock(vec3 worldPos, vec3 worldN, float scale) {
  vec3 blend = pow(abs(worldN), vec3(4.0));
  blend /= max(blend.x + blend.y + blend.z, 0.0001);
  vec4 rx = texture(uBiomeAtlas, vec3(worldPos.zy * scale, 4.0));
  vec4 ry = texture(uBiomeAtlas, vec3(worldPos.xz * scale, 4.0));
  vec4 rz = texture(uBiomeAtlas, vec3(worldPos.xy * scale, 4.0));
  return rx * blend.x + ry * blend.y + rz * blend.z;
}
`;

const TERRAIN_FRAG_COLOR = /* glsl */ `
#include <color_fragment>
float v2ComputedRoughness = 0.88;
{
  vec3 worldN = normalize(vV2WorldNormal);
  vec2 worldXZ = vV2WorldPos.xz;
  float camDist = length(vV2WorldPos - cameraPosition);

  // Sample per-chunk biome weights (R=grass, G=forest, B=farmland, A=urban) & control masks
  vec4 splat = texture2D(uSplatMap, vV2ChunkUv);
  float splatSum = splat.r + splat.g + splat.b + splat.a;
  splat = splatSum > 0.001 ? (splat / splatSum) : vec4(1.0, 0.0, 0.0, 0.0);

  vec2 ctrl = texture2D(uControlMap, vV2ChunkUv).rg;
  float roadMask = ctrl.r;
  float waterMask = ctrl.g;

  // Low-frequency world variation prevents flat patches in the distance
  float macroPatch = v2ValueNoise(worldXZ * 0.0022);
  float midPatch = v2ValueNoise(worldXZ * 0.011 + vec2(17.3, 9.1));
  float macroTone = 0.86 + (macroPatch - 0.5) * 0.24 + (midPatch - 0.5) * 0.12;
  float aridity = uHazeAndBiome.w;

  // Macro biome colors (used at far distances >= 750m so ridges never alias)
  vec3 dryGrass = mix(uGrassTint, uFarmTint * vec3(1.08, 1.0, 0.88), aridity * 0.42);
  vec3 macroAlbedo = (
    dryGrass * splat.r +
    uForestTint * splat.g +
    uFarmTint * splat.b +
    uUrbanTint * splat.a
  ) * macroTone;

  // Near-field dual-scale rotated PBR detail (180m -> 750m distance fade into macro)
  float farBlend = smoothstep(180.0, 750.0, camDist);
  vec3 nearAlbedo = macroAlbedo;
  float nearRough = 0.86;

  if (farBlend < 0.999) {
    vec3 accCol = vec3(0.0);
    float accRough = 0.0;
    if (splat.r > 0.004) {
      vec4 gTex = sampleNoTile(worldXZ, 0.0, 0.068);
      accCol += (gTex.rgb * dryGrass * 1.42) * splat.r;
      accRough += gTex.a * splat.r;
    }
    if (splat.g > 0.004) {
      vec4 fTex = sampleNoTile(worldXZ, 1.0, 0.055);
      accCol += (fTex.rgb * uForestTint * 1.48) * splat.g;
      accRough += fTex.a * splat.g;
    }
    if (splat.b > 0.004) {
      vec4 pTex = sampleNoTile(worldXZ, 2.0, 0.032);
      accCol += (pTex.rgb * uFarmTint * 1.38) * splat.b;
      accRough += pTex.a * splat.b;
    }
    if (splat.a > 0.004) {
      vec4 uTex = sampleNoTile(worldXZ, 3.0, 0.085);
      accCol += (uTex.rgb * uUrbanTint * 1.36) * splat.a;
      accRough += uTex.a * splat.a;
    }
    nearAlbedo = accCol * (0.90 + (macroPatch - 0.5) * 0.22);
    nearRough = clamp(accRough, 0.55, 0.96);
  }

  vec3 baseAlbedo = mix(nearAlbedo, macroAlbedo, farBlend);
  float baseRough = mix(nearRough, 0.92, farBlend);

  // Slope-based triplanar cliff rock on faces steeper than ~32 degrees
  float slopeRockMask = smoothstep(0.15, 0.34, 1.0 - worldN.y);
  if (slopeRockMask > 0.001) {
    vec3 rockMacro = uRockTint * (0.85 + 0.25 * macroPatch);
    if (farBlend < 0.98) {
      vec4 rockSample = sampleTriplanarRock(vV2WorldPos, worldN, 0.048);
      vec3 rockDetail = rockSample.rgb * uRockTint * 1.48;
      vec3 rockCol = mix(rockDetail, rockMacro, farBlend * 0.72);
      baseAlbedo = mix(baseAlbedo, rockCol, slopeRockMask);
      baseRough = mix(baseRough, mix(rockSample.a, 0.88, farBlend), slopeRockMask);
    } else {
      baseAlbedo = mix(baseAlbedo, rockMacro, slopeRockMask);
      baseRough = mix(baseRough, 0.88, slopeRockMask);
    }
  }

  // Gravel/dirt road verge feathering from controlMap.r so the road ribbon sits organically
  float vergeEdgeNoise = (v2ValueNoise(worldXZ * 0.28) - 0.5) * 0.16;
  float vergeFactor = smoothstep(0.34, 0.88, roadMask + vergeEdgeNoise) * (1.0 - slopeRockMask * 0.5);
  if (vergeFactor > 0.001) {
    float grit = v2ValueNoise(worldXZ * 0.75) * 0.22 + v2ValueNoise(worldXZ * 0.16) * 0.12;
    vec3 vergeColor = mix(uVergeTint, vec3(0.46, 0.45, 0.41), 0.28) * (0.80 + grit);
    // Subtle darkening right under the roadbed edge for contact grounding
    float underRoadShadow = smoothstep(0.72, 0.98, roadMask);
    vergeColor *= mix(1.0, 0.76, underRoadShadow);
    baseAlbedo = mix(baseAlbedo, vergeColor, vergeFactor * 0.84);
    baseRough = mix(baseRough, 0.91, vergeFactor);
  }

  // Wet shoreline darkening & smooth specular sheen driven by controlMap.g
  float shoreWet = smoothstep(0.02, 0.32, waterMask);
  float rainWet = uAtmoStyle.z;
  float totalWet = max(shoreWet, rainWet * 0.35);
  baseAlbedo *= mix(1.0, 0.56, shoreWet);
  baseRough = mix(baseRough, 0.28, clamp(totalWet, 0.0, 1.0));

  // Mid/far water (> 480-740 m) shades directly in terrain shader (0 extra draw calls)
  float farWaterMask = smoothstep(0.08, 0.35, waterMask) * smoothstep(480.0, 740.0, camDist);
  if (farWaterMask > 0.001) {
    float seaDepthMix = smoothstep(0.16, 0.78, waterMask);
    vec3 distantSea = mix(vec3(0.08, 0.30, 0.36), vec3(0.03, 0.14, 0.24), seaDepthMix);
    baseAlbedo = mix(baseAlbedo, distantSea, farWaterMask);
    baseRough = mix(baseRough, 0.08, farWaterMask);
  }

  diffuseColor.rgb = baseAlbedo;
  v2ComputedRoughness = baseRough;
}
`;

const TERRAIN_FRAG_ROUGHNESS = /* glsl */ `
#include <roughnessmap_fragment>
roughnessFactor = v2ComputedRoughness;
`;

const TERRAIN_FRAG_HAZE = /* glsl */ `
#include <opaque_fragment>
{
  vec3 viewVec = vV2WorldPos - cameraPosition;
  float dist = length(viewVec);
  vec3 viewDir = viewVec / max(dist, 0.0001);

  float hazeDensity = uHazeAndBiome.x;
  float baseY = uHazeAndBiome.y;
  float heightFalloff = max(45.0, uHazeAndBiome.z);

  // Height-aware exponential aerial perspective haze (calibrated for 100km vistas)
  float avgHeight = max(0.0, 0.5 * (vV2WorldPos.y + cameraPosition.y) - baseY);
  float heightScale = 0.42 + 0.58 * exp(-avgHeight / heightFalloff);
  float effDist = max(0.0, dist - 140.0);
  float hazeFactor = clamp(1.0 - exp(-effDist * hazeDensity * heightScale), 0.0, uAtmoStyle.y);

  // Subtle aerial desaturation with distance
  float luma = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 cooledRgb = mix(gl_FragColor.rgb, vec3(luma), hazeFactor * 0.22);

  // Forward sun-axis Mie scattering tint inside atmospheric haze
  float sunDot = max(dot(viewDir, uSunDir), 0.0);
  float mieGlow = pow(sunDot, 6.0) * uAtmoStyle.x * smoothstep(0.08, 0.75, hazeFactor);
  vec3 scatterTint = uHazeColor + uSunColor * mieGlow;

  gl_FragColor.rgb = mix(cooledRgb, scatterTint, hazeFactor);
}
`;

/**
 * Creates a chunk-specific `MeshStandardMaterial` sharing the compiled PBR splat shader program
 * and global biome/atmosphere uniforms while binding that chunk's `splatMap` and `controlMap`.
 */
export function createTerrainChunkMaterial(
  options: CreateTerrainChunkMaterialOptions
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.9,
    metalness: 0.0,
    fog: false,
    polygonOffset:
      typeof options.lodPolygonOffsetFactor === 'number' && options.lodPolygonOffsetFactor !== 0,
    polygonOffsetFactor: options.lodPolygonOffsetFactor ?? 0,
    polygonOffsetUnits: options.lodPolygonOffsetUnits ?? 0,
  });

  mat.customProgramCacheKey = () => TERRAIN_MATERIAL_CACHE_KEY;

  const { sharedUniforms, splatMap, controlMap } = options;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uBiomeAtlas = sharedUniforms.uBiomeAtlas;
    shader.uniforms.uSplatMap = { value: splatMap };
    shader.uniforms.uControlMap = { value: controlMap };
    shader.uniforms.uGrassTint = sharedUniforms.uGrassTint;
    shader.uniforms.uForestTint = sharedUniforms.uForestTint;
    shader.uniforms.uFarmTint = sharedUniforms.uFarmTint;
    shader.uniforms.uUrbanTint = sharedUniforms.uUrbanTint;
    shader.uniforms.uRockTint = sharedUniforms.uRockTint;
    shader.uniforms.uVergeTint = sharedUniforms.uVergeTint;
    shader.uniforms.uHazeColor = sharedUniforms.uHazeColor;
    shader.uniforms.uSunDir = sharedUniforms.uSunDir;
    shader.uniforms.uSunColor = sharedUniforms.uSunColor;
    shader.uniforms.uHazeAndBiome = sharedUniforms.uHazeAndBiome;
    shader.uniforms.uAtmoStyle = sharedUniforms.uAtmoStyle;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', TERRAIN_VERT_PARS)
      .replace('#include <begin_vertex>', TERRAIN_VERT_BEGIN);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', TERRAIN_FRAG_PARS)
      .replace('#include <color_fragment>', TERRAIN_FRAG_COLOR)
      .replace('#include <roughnessmap_fragment>', TERRAIN_FRAG_ROUGHNESS)
      .replace('#include <opaque_fragment>', TERRAIN_FRAG_HAZE);
  };

  return mat;
}
