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

export const TERRAIN_MATERIAL_CACHE_KEY = 'world-engine-v2-terrain-splat-v6';

/**
 * Shared uniform block updated once per route/weather/frame and bound across all
 * active terrain chunk materials so every chunk stays in sync with zero per-chunk churn.
 */
export interface TerrainSharedUniforms {
  uBiomeAtlas: { value: THREE.DataArrayTexture };
  uBiomeNormalAtlas: { value: THREE.DataArrayTexture };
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
  /** Elapsed simulation time (seconds) for slow-drifting world-space cloud shadows. */
  uTime: { value: number };
}

export function createTerrainSharedUniforms(
  biomeAtlas: THREE.DataArrayTexture,
  biomeNormalAtlas: THREE.DataArrayTexture,
  palette: BiomePalette
): TerrainSharedUniforms {
  return {
    uBiomeAtlas: { value: biomeAtlas },
    uBiomeNormalAtlas: { value: biomeNormalAtlas },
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
    uTime: { value: 0.0 },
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
  /** Optional per-chunk R8 satellite luminance map (`uSatMap`) for macro relief. */
  satMap: THREE.DataTexture;
  /** `1.0` when `satMap` contains real imagery luminance; `0.0` falls back to procedural macro relief. */
  hasSatMap: boolean;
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
uniform highp sampler2DArray uBiomeNormalAtlas;
uniform sampler2D uSplatMap;
uniform sampler2D uControlMap;
uniform sampler2D uSatMap;
uniform float uHasSatMap;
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
uniform float uTime;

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

// Dual-scale rotated sampling up close (< 120 m) removes tiling; single-tap beyond cuts GPU fetches in half
vec4 sampleBiomeLayer(vec2 worldXZ, float layer, float scale, bool useDualTap) {
  vec2 uv1 = worldXZ * scale;
  vec4 s1 = texture(uBiomeAtlas, vec3(uv1, layer));
  if (!useDualTap) return s1;
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  vec2 uv2 = (rot * worldXZ) * (scale * 0.37) + vec2(0.31, 0.67);
  vec4 s2 = texture(uBiomeAtlas, vec3(uv2, layer));
  float blendW = 0.32 + 0.36 * v2ValueNoise(worldXZ * (scale * 0.14));
  return mix(s1, s2, blendW);
}

// Matching tangent-space normal sampling with transpose rotation un-twisting the secondary UV tap
vec3 sampleBiomeNormalLayer(vec2 worldXZ, float layer, float scale, bool useDualTap) {
  vec2 uv1 = worldXZ * scale;
  vec3 n1 = texture(uBiomeNormalAtlas, vec3(uv1, layer)).xyz * 2.0 - 1.0;
  if (!useDualTap) return n1;
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  mat2 invRot = mat2(0.8, 0.6, -0.6, 0.8);
  vec2 uv2 = (rot * worldXZ) * (scale * 0.37) + vec2(0.31, 0.67);
  vec3 n2 = texture(uBiomeNormalAtlas, vec3(uv2, layer)).xyz * 2.0 - 1.0;
  n2.xy = invRot * n2.xy;
  float blendW = 0.32 + 0.36 * v2ValueNoise(worldXZ * (scale * 0.14));
  return mix(n1, n2, blendW);
}

vec4 sampleTriplanarRock(vec3 worldPos, vec3 worldN, float scale) {
  vec3 blend = pow(abs(worldN), vec3(4.0));
  blend /= max(blend.x + blend.y + blend.z, 0.0001);
  vec4 rx = texture(uBiomeAtlas, vec3(worldPos.zy * scale, 4.0));
  vec4 ry = texture(uBiomeAtlas, vec3(worldPos.xz * scale, 4.0));
  vec4 rz = texture(uBiomeAtlas, vec3(worldPos.xy * scale, 4.0));
  return rx * blend.x + ry * blend.y + rz * blend.z;
}

// Ben Golus Whiteout triplanar normal blend in world space (zero UV stretching on vertical cuts)
vec3 sampleTriplanarRockWorldNormal(vec3 worldPos, vec3 worldN, float scale, float strength) {
  vec3 blend = pow(abs(worldN), vec3(4.0));
  blend /= max(blend.x + blend.y + blend.z, 0.0001);
  vec3 tnX = texture(uBiomeNormalAtlas, vec3(worldPos.zy * scale, 4.0)).xyz * 2.0 - 1.0;
  vec3 tnY = texture(uBiomeNormalAtlas, vec3(worldPos.xz * scale, 4.0)).xyz * 2.0 - 1.0;
  vec3 tnZ = texture(uBiomeNormalAtlas, vec3(worldPos.xy * scale, 4.0)).xyz * 2.0 - 1.0;
  tnX.xy *= strength;
  tnY.xy *= strength;
  tnZ.xy *= strength;
  tnX = vec3(tnX.xy + worldN.zy, abs(tnX.z) * worldN.x);
  tnY = vec3(tnY.xy + worldN.xz, abs(tnY.z) * worldN.y);
  tnZ = vec3(tnZ.xy + worldN.xy, abs(tnZ.z) * worldN.z);
  return normalize(tnX.zyx * blend.x + tnY.xzy * blend.y + tnZ.xyz * blend.z);
}

// Perceptual mid-grey S-curve + saturation boost (1.18x) so northern/alpine terrain stays crisp under AgX
vec3 v2BoostVibrancy(vec3 col) {
  vec3 g = sqrt(max(col, vec3(0.0)));
  vec3 curvedG = mix(g, g * g * (3.0 - 2.0 * g), 0.28);
  vec3 lin = curvedG * curvedG;
  float l = dot(lin, vec3(0.2126, 0.7152, 0.0722));
  return max(vec3(0.0), mix(vec3(l), lin, 1.18));
}
`;

const TERRAIN_FRAG_COLOR = /* glsl */ `
#include <color_fragment>
float v2ComputedRoughness = 0.88;
vec3 v2WorldN = normalize(vV2WorldNormal);
float v2CamDist = length(vV2WorldPos - cameraPosition);
vec4 v2Splat = texture2D(uSplatMap, vV2ChunkUv);
float v2SplatSum = v2Splat.r + v2Splat.g + v2Splat.b + v2Splat.a;
v2Splat = v2SplatSum > 0.001 ? (v2Splat / v2SplatSum) : vec4(1.0, 0.0, 0.0, 0.0);
vec4 v2Ctrl = texture2D(uControlMap, vV2ChunkUv);
float v2RoadMask = v2Ctrl.r;
float v2WaterMask = v2Ctrl.g;
float v2OsmPaved = v2Ctrl.b;
float v2OsmUnpaved = v2Ctrl.a;
float v2OsmRoadFade = 1.0 - smoothstep(450.0, 1400.0, v2CamDist);
float v2OsmPavedMask = 0.0;
// 2-frequency analytic world-XZ noise (1.4m & 0.25m) breaks up roadside edge organically
float v2VergeN1 = v2ValueNoise(vV2WorldPos.xz * 0.714 + vec2(3.7, 11.3)) - 0.5;
float v2VergeN2 = v2ValueNoise(vV2WorldPos.xz * 4.0 + vec2(19.1, 5.9)) - 0.5;
float v2VergeNoise = v2VergeN1 * 0.65 + v2VergeN2 * 0.35;
float v2WarpedRoad = clamp(v2RoadMask + v2VergeNoise * 0.22, 0.0, 1.0);
// Cheap 2-octave world-XZ noise (~0.012 and ~0.045 freq, centered in -0.12..+0.12) breaks cliff edges sharply
float v2CliffN1 = v2ValueNoise(vV2WorldPos.xz * 0.012 + vec2(7.3, 19.1)) - 0.5;
float v2CliffN2 = v2ValueNoise(vV2WorldPos.xz * 0.045 + vec2(23.7, 3.9)) - 0.5;
float v2CliffNoise = clamp((v2CliffN1 * 0.68 + v2CliffN2 * 0.32) * 0.24, -0.12, 0.12);
float v2SlopeRockMask = smoothstep(0.24, 0.37, (1.0 - v2WorldN.y) + v2CliffNoise);
{
  vec3 worldN = v2WorldN;
  vec2 worldXZ = vV2WorldPos.xz;
  float camDist = v2CamDist;
  vec4 splat = v2Splat;
  float roadMask = v2RoadMask;
  float waterMask = v2WaterMask;

  // Low-frequency world variation prevents flat patches in the distance
  float macroPatch = v2ValueNoise(worldXZ * 0.0022);
  float midPatch = v2ValueNoise(worldXZ * 0.011 + vec2(17.3, 9.1));
  float macroTone = 0.86 + (macroPatch - 0.5) * 0.24 + (midPatch - 0.5) * 0.12;
  float aridity = uHazeAndBiome.w;

  // Dark cool mossy pine-needle loam under humid conifer forests
  vec3 forestFloorTint = mix(vec3(0.055, 0.115, 0.052), uForestTint, smoothstep(0.05, 0.55, aridity));

  // Macro biome colors (gentle baseline beyond 350-600m so coarse 256x256 splat blobs never smear distant hills)
  vec3 dryGrass = mix(uGrassTint, uFarmTint * vec3(1.08, 1.0, 0.88), aridity * 0.42);
  vec3 macroAlbedo = (
    dryGrass * splat.r +
    forestFloorTint * splat.g +
    uFarmTint * splat.b +
    uUrbanTint * splat.a
  ) * macroTone;

  // Beyond 350-600m (LOD 1 & 2), blend away coarse splat patches toward clean neutral terrain + crisp uSatMap (bias 0.0)
  float distCleanBlend = smoothstep(350.0, 600.0, camDist);
  if (distCleanBlend > 0.001) {
    vec3 neutralFarBase = mix(dryGrass, uRockTint * vec3(0.96, 0.98, 0.95), 0.24 + (1.0 - aridity) * 0.14);
    vec3 farSatMod = neutralFarBase * (0.92 + (macroPatch - 0.5) * 0.16);
    if (uHasSatMap > 0.5) {
      float satCrisp = texture(uSatMap, vV2ChunkUv, 0.0).r;
      // Modulate clean base strictly around neutral luma without painting coarse dark olive/brown splat blobs
      float satContrast = clamp(0.66 + satCrisp * 0.88, 0.50, 1.32);
      farSatMod = neutralFarBase * satContrast;
    }
    macroAlbedo = mix(macroAlbedo, v2BoostVibrancy(farSatMod), distCleanBlend);
  }

  // Near-field PBR detail (dual-tap < 120m, single-tap 120m..600m, crisp far base >= 600m)
  float farBlend = smoothstep(220.0, 600.0, camDist);
  bool useDualTap = camDist < 120.0;
  vec3 nearAlbedo = macroAlbedo;
  float nearRough = 0.86;

  float urbanPavingLuma = 1.0;
  if (farBlend < 0.999) {
    vec3 accCol = vec3(0.0);
    float accRough = 0.0;
    float accW = 0.0;
    if (splat.r > 0.01) {
      vec4 gTex = sampleBiomeLayer(worldXZ, 0.0, 0.085, useDualTap);
      accCol += (gTex.rgb * dryGrass * 1.48) * splat.r;
      accRough += gTex.a * splat.r;
      accW += splat.r;
    }
    if (splat.g > 0.01) {
      vec4 fTex = sampleBiomeLayer(worldXZ, 1.0, 0.068, useDualTap);
      accCol += (fTex.rgb * forestFloorTint * 1.18) * splat.g;
      accRough += fTex.a * splat.g;
      accW += splat.g;
    }
    if (splat.b > 0.01) {
      vec4 pTex = sampleBiomeLayer(worldXZ, 2.0, 0.036, useDualTap);
      accCol += (pTex.rgb * uFarmTint * 1.40) * splat.b;
      accRough += pTex.a * splat.b;
      accW += splat.b;
    }
    if (splat.a > 0.32) {
      float urbanWeight = smoothstep(0.32, 0.56, splat.a) * splat.a;
      vec4 uTex = sampleBiomeLayer(worldXZ, 3.0, 0.095, useDualTap);
      urbanPavingLuma = dot(uTex.rgb, vec3(0.299, 0.587, 0.114));
      float courtVar = 0.92 + 0.16 * v2ValueNoise(worldXZ * 0.11 + vec2(4.2, 9.8));
      vec3 warmCourtyard = uTex.rgb * uUrbanTint * vec3(1.42, 1.39, 1.32) * courtVar;
      accCol += warmCourtyard * urbanWeight;
      accRough += uTex.a * urbanWeight;
      accW += urbanWeight;
    }
    float invW = accW > 0.001 ? (1.0 / accW) : 1.0;
    nearAlbedo = (accCol * invW) * (0.88 + (macroPatch - 0.5) * 0.28);
    // Crisp high-frequency micro-contrast within 0-220m so ground reads textured, not smooth clay
    float nearDetailFade = 1.0 - smoothstep(60.0, 220.0, camDist);
    if (nearDetailFade > 0.01) {
      float detailGrain = 0.84 + 0.32 * v2ValueNoise(worldXZ * 0.45);
      nearAlbedo *= mix(1.0, detailGrain, nearDetailFade);
    }
    nearRough = clamp(accRough * invW, 0.55, 0.96);
  }

  vec3 baseAlbedo = mix(nearAlbedo, macroAlbedo, farBlend);
  float baseRough = mix(nearRough, 0.92, farBlend);

  // Crisp high-frequency world-space rock/scree micro-contrast on sloped mountain faces (>0.15, fading 3km->12km)
  float screeSlope = smoothstep(0.15, 0.42, 1.0 - worldN.y);
  float screeRangeFade = 1.0 - smoothstep(3000.0, 12000.0, camDist);
  if (screeSlope > 0.01 && screeRangeFade > 0.005) {
    float s1 = v2ValueNoise(worldXZ * 0.042 + vec2(vV2WorldPos.y * 0.055, 1.9));
    float s2 = v2ValueNoise(worldXZ * 0.135 + vec2(vV2WorldPos.y * 0.11, 8.3));
    float screeMicro = 0.78 + s1 * 0.24 + s2 * 0.20;
    vec3 screeCol = mix(baseAlbedo, uRockTint * 1.12, 0.28) * screeMicro;
    baseAlbedo = mix(baseAlbedo, screeCol, screeSlope * screeRangeFade * 0.55);
  }

  // Slope-based triplanar cliff rock on faces steeper than ~44 degrees (subtle high-freq analytic grain at range)
  float slopeRockMask = v2SlopeRockMask;
  if (slopeRockMask > 0.001) {
    float farRockGrain = 0.86 + 0.28 * (
      v2ValueNoise(worldXZ * 0.068 + vec2(vV2WorldPos.y * 0.06, 4.7)) * 0.6 +
      v2ValueNoise(worldXZ * 0.19 + vec2(vV2WorldPos.y * 0.12, 13.1)) * 0.4
    );
    vec3 rockMacro = v2BoostVibrancy(uRockTint * (0.88 + 0.18 * macroPatch) * farRockGrain);
    if (farBlend < 0.98) {
      vec4 rockSample = sampleTriplanarRock(vV2WorldPos, worldN, 0.048);
      vec3 rockDetail = rockSample.rgb * uRockTint * 1.48;
      vec3 rockCol = mix(rockDetail, rockMacro, farBlend * 0.78);
      baseAlbedo = mix(baseAlbedo, rockCol, slopeRockMask);
      baseRough = mix(baseRough, mix(rockSample.a, 0.88, farBlend), slopeRockMask);
    } else {
      baseAlbedo = mix(baseAlbedo, rockMacro, slopeRockMask);
      baseRough = mix(baseRough, 0.88, slopeRockMask);
    }
  }

  // Context-aware, noise-warped roadside shoulders (strictly no urban cobbles outside real urban splat.a > 0.45)
  float urbanShoulder = smoothstep(0.45, 0.62, splat.a);
  float ruralGravelBand = smoothstep(0.84, 0.985, v2WarpedRoad);
  float urbanApronBand = smoothstep(0.30, 0.58, v2WarpedRoad);
  float shoulderWeight = mix(ruralGravelBand, urbanApronBand, urbanShoulder);

  if (shoulderWeight > 0.001) {
    float underRoadShadow = smoothstep(0.86, 0.99, roadMask);
    // Rural / sterrato: subtle feathered dust right at the gravel lip, yielding immediately to local biome/sat color
    float pebbleFine = v2ValueNoise(worldXZ * 5.2 + vec2(3.1, 7.7));
    float pebbleMid = v2ValueNoise(worldXZ * 1.9 + vec2(11.4, 2.3));
    float dustMacro = v2ValueNoise(worldXZ * 0.42 + vec2(5.9, 13.8));
    float gravelGrain = 0.88 + (dustMacro - 0.5) * 0.12 + (pebbleMid - 0.5) * 0.14 + (pebbleFine - 0.5) * 0.10;
    vec3 warmEarthRef = mix(baseAlbedo, uFarmTint * vec3(1.04, 0.98, 0.88), 0.25 + aridity * 0.30);
    vec3 ruralShoulderCol = warmEarthRef * gravelGrain * mix(1.0, 0.88, underRoadShadow);

    // Urban / Villages (splat.a > 0.45): weathered grey stone curb + dusty cobble apron
    float curbToneMix = clamp(0.45 + v2VergeN1 * 0.7 + (pebbleMid - 0.5) * 0.35, 0.0, 1.0);
    vec3 stoneSidewalk = mix(vec3(0.26, 0.25, 0.23), vec3(0.34, 0.32, 0.28), curbToneMix);
    stoneSidewalk *= mix(0.84, 1.14, clamp(urbanPavingLuma, 0.25, 1.0));
    float curbJoint = exp(-pow((v2WarpedRoad - 0.80) / 0.032, 2.0));
    stoneSidewalk *= mix(1.0, 0.64, curbJoint);
    stoneSidewalk *= mix(1.0, 0.82, underRoadShadow);

    vec3 finalShoulderCol = mix(ruralShoulderCol, stoneSidewalk, urbanShoulder);
    float blendStrength = mix(0.42, 0.94, urbanShoulder);
    baseAlbedo = mix(baseAlbedo, finalShoulderCol, shoulderWeight * blendStrength);
    baseRough = mix(baseRough, mix(0.97, 0.84, urbanShoulder), shoulderWeight);
  }

  // Real OpenFreeMap road infrastructure (controlMap.B = paved, controlMap.A = unpaved)
  // Smoothly faded out 450m -> 1400m into crisp satellite imagery; never overrides GPX race roadbed.
  float osmNonGpx = (1.0 - smoothstep(0.84, 0.96, roadMask)) * (1.0 - smoothstep(0.22, 0.42, waterMask));
  float osmFade = v2OsmRoadFade * osmNonGpx;
  if (osmFade > 0.004 && (v2OsmUnpaved > 0.08 || v2OsmPaved > 0.08)) {
    float rdGrainFine = v2ValueNoise(worldXZ * 3.8 + vec2(7.3, 19.1));
    float rdGrainMid = v2ValueNoise(worldXZ * 0.95 + vec2(13.7, 3.3));
    float rdGrain = 0.88 + (rdGrainMid - 0.5) * 0.16 + (rdGrainFine - 0.5) * 0.12;

    // 1) Unpaved tracks / gravel lanes / farm paths (ctrl.a > 0.08)
    if (v2OsmUnpaved > 0.08) {
      float trackMask = smoothstep(0.08, 0.52, v2OsmUnpaved) * osmFade;
      // Warm ochre-tan in Med/arid climates, earthy brown-grey in humid northern/forested regions
      vec3 humidTrack = vec3(0.24, 0.20, 0.16);
      vec3 aridTrack = mix(vec3(0.46, 0.37, 0.25), uFarmTint * 1.18, 0.35);
      vec3 trackCol = mix(humidTrack, aridTrack, smoothstep(0.15, 0.78, aridity)) * rdGrain;
      float trackEdge = 1.0 - smoothstep(0.18, 0.72, v2OsmUnpaved);
      trackCol *= mix(1.0, 0.86, trackEdge * 0.5);
      baseAlbedo = mix(baseAlbedo, trackCol, trackMask * 0.86);
      baseRough = mix(baseRough, 0.95, trackMask);
    }

    // 2) Paved side roads & village streets (ctrl.b > 0.08)
    if (v2OsmPaved > 0.08) {
      float haloMask = smoothstep(0.08, 0.45, v2OsmPaved) * (1.0 - smoothstep(0.45, 0.62, v2OsmPaved)) * osmFade;
      if (haloMask > 0.004) {
        vec3 shoulderDust = mix(vec3(0.28, 0.26, 0.22), uVergeTint * 0.92, 0.45) * rdGrain;
        baseAlbedo = mix(baseAlbedo, shoulderDust, haloMask * 0.62);
        baseRough = mix(baseRough, 0.92, haloMask * 0.6);
      }

      float surfMask = smoothstep(0.42, 0.58, v2OsmPaved) * osmFade;
      if (surfMask > 0.004) {
        // Faint edge darkening along curbs/shoulders
        float edgeShade = 1.0 - smoothstep(0.45, 0.82, v2OsmPaved);
        // Outside towns: weathered dark-grey asphalt matching GPX tarmac tone
        vec3 ruralAsphalt = vec3(0.115, 0.118, 0.122) * rdGrain * mix(1.0, 0.78, edgeShade);
        // Inside villages/towns: lighter weathered tarmac blended with worn stone/cobble (BiomeAtlas layer 3)
        float villageMix = smoothstep(0.35, 0.58, splat.a);
        vec3 villageCol = ruralAsphalt;
        if (villageMix > 0.01) {
          vec4 cobble = sampleBiomeLayer(worldXZ, 3.0, 0.18, camDist < 120.0);
          vec3 wornStone = mix(vec3(0.21, 0.205, 0.195), cobble.rgb * vec3(0.58, 0.57, 0.55), 0.72);
          villageCol = mix(vec3(0.165, 0.166, 0.168) * rdGrain, wornStone, 0.58) * mix(1.0, 0.80, edgeShade);
        }
        vec3 finalPaved = mix(ruralAsphalt, villageCol, villageMix);
        baseAlbedo = mix(baseAlbedo, finalPaved, surfMask * 0.96);
        baseRough = mix(baseRough, mix(0.84, 0.78, villageMix), surfMask);
        v2OsmPavedMask = surfMask;
      }
    }
  }

  // Wet shoreline darkening & smooth specular sheen faded out 200-550m so distant shores stay crisp (no muddy brown bands)
  float shoreWetDistFade = 1.0 - smoothstep(200.0, 550.0, camDist);
  float shoreWet = smoothstep(0.02, 0.32, waterMask) * shoreWetDistFade;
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
// Subtle grazing highlights on dry steep exposed rock facets under raking sun
float v2DryRockMask = v2SlopeRockMask * (1.0 - smoothstep(0.02, 0.15, v2WaterMask));
roughnessFactor = mix(roughnessFactor, 0.72, v2DryRockMask * 0.6);
// Wet-weather sky reflection sheen on paved side roads & village streets (~0.38-0.48)
if (v2OsmPavedMask > 0.01 && uAtmoStyle.z > 0.01) {
  float wetRoadRough = mix(0.48, 0.38, clamp(uAtmoStyle.z, 0.0, 1.0));
  roughnessFactor = mix(roughnessFactor, wetRoadRough, v2OsmPavedMask * clamp(uAtmoStyle.z, 0.0, 1.0));
}
`;

const TERRAIN_FRAG_NORMAL_MAPS = /* glsl */ `
#include <normal_fragment_maps>
{
  vec3 geomWorldN = v2WorldN;
  vec2 worldXZ = vV2WorldPos.xz;
  // Keep micro normal-map bump alive along crushed gravel shoulders & urban curbs, calm paved side roads
  float osmPavedCalm = smoothstep(0.42, 0.60, v2OsmPaved) * v2OsmRoadFade;
  float surfaceCalmMask = (1.0 - smoothstep(0.82, 0.96, v2RoadMask)) * (1.0 - smoothstep(0.02, 0.12, v2WaterMask)) * (1.0 - osmPavedCalm * 0.85);
  float shoulderBumpBoost = smoothstep(0.50, 0.82, v2WarpedRoad) * (1.0 - smoothstep(0.88, 0.98, v2RoadMask));

  // Planar orthonormal tangent basis aligned to world XZ (+u = East/+X, +v = South/+Z)
  vec3 refAxis = abs(geomWorldN.z) < 0.92 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 T = normalize(cross(geomWorldN, refAxis));
  vec3 B = cross(T, geomWorldN);

  vec3 perturbedWorldN = geomWorldN;

  // 1) Branch-skipped micro biome normals (0-300 m, dual-tap < 110 m, skipped >= 320 m)
  float microFade = (1.0 - smoothstep(110.0, 300.0, v2CamDist)) * surfaceCalmMask;
  if (v2CamDist < 320.0 && microFade > 0.004) {
    bool useDualTapN = v2CamDist < 110.0;
    vec3 accTn = vec3(0.0);
    float accW = 0.0;
    if (v2Splat.r > 0.01) {
      accTn += sampleBiomeNormalLayer(worldXZ, 0.0, 0.085, useDualTapN) * v2Splat.r;
      accW += v2Splat.r;
    }
    if (v2Splat.g > 0.01) {
      accTn += sampleBiomeNormalLayer(worldXZ, 1.0, 0.068, useDualTapN) * v2Splat.g;
      accW += v2Splat.g;
    }
    if (v2Splat.b > 0.01) {
      accTn += sampleBiomeNormalLayer(worldXZ, 2.0, 0.036, useDualTapN) * v2Splat.b;
      accW += v2Splat.b;
    }
    if (v2Splat.a > 0.34) {
      float urbanNWeight = smoothstep(0.34, 0.56, v2Splat.a) * v2Splat.a;
      accTn += sampleBiomeNormalLayer(worldXZ, 3.0, 0.095, useDualTapN) * urbanNWeight;
      accW += urbanNWeight;
    }
    if (accW > 0.001) {
      vec3 blendedTn = normalize(accTn / accW);
      float bumpAmt = microFade * mix(0.92, 1.24, shoulderBumpBoost);
      blendedTn.xy *= bumpAmt;
      blendedTn = normalize(blendedTn);
      perturbedWorldN = normalize(T * blendedTn.x + B * blendedTn.y + geomWorldN * max(0.001, blendedTn.z));
    }
    // Zero-fetch analytic crushed-pebble micro-bump along immediate rural shoulder for raking sun relief
    if (shoulderBumpBoost > 0.01 && v2CamDist < 95.0) {
      float pebbleFade = (1.0 - smoothstep(35.0, 95.0, v2CamDist)) * shoulderBumpBoost * (1.0 - smoothstep(0.45, 0.62, v2Splat.a));
      float pC = v2ValueNoise(worldXZ * 6.5);
      float pX = v2ValueNoise((worldXZ + vec2(0.12, 0.0)) * 6.5);
      float pZ = v2ValueNoise((worldXZ + vec2(0.0, 0.12)) * 6.5);
      vec3 pGrad = vec3(pC - pX, 0.0, pC - pZ) * (1.8 * pebbleFade);
      perturbedWorldN = normalize(perturbedWorldN + pGrad);
    }
    // Subtle analytic compacted-gravel micro-normal variation on unpaved tracks (< 140m)
    if (v2OsmUnpaved > 0.14 && v2OsmPaved < 0.35 && v2CamDist < 140.0) {
      float trackNFade = (1.0 - smoothstep(45.0, 140.0, v2CamDist)) * smoothstep(0.14, 0.50, v2OsmUnpaved);
      float tC = v2ValueNoise(worldXZ * 4.8 + vec2(3.1, 8.7));
      float tX = v2ValueNoise((worldXZ + vec2(0.15, 0.0)) * 4.8 + vec2(3.1, 8.7));
      float tZ = v2ValueNoise((worldXZ + vec2(0.0, 0.15)) * 4.8 + vec2(3.1, 8.7));
      vec3 tGrad = vec3(tC - tX, 0.0, tC - tZ) * (1.25 * trackNFade);
      perturbedWorldN = normalize(perturbedWorldN + tGrad);
    }
  }

  // 2) Triplanar Whiteout cliff rock normals on sloped mountain faces (~1.25x strength on slopeRock > 0.2)
  float slopeDetailMask = smoothstep(0.15, 0.42, (1.0 - geomWorldN.y) + v2CliffNoise * 0.5);
  float rockNormFade = (1.0 - smoothstep(3000.0, 12000.0, v2CamDist)) * (1.0 - smoothstep(0.02, 0.12, v2WaterMask));
  if (slopeDetailMask > 0.02 && v2CamDist < 12000.0 && rockNormFade > 0.004) {
    float triWeight = mix(v2SlopeRockMask, slopeDetailMask * 0.60, smoothstep(320.0, 900.0, v2CamDist));
    if (triWeight > 0.01) {
      float cliffNormalStrength = mix(1.0, 1.25, smoothstep(0.15, 0.30, v2SlopeRockMask));
      vec3 rockWorldN = sampleTriplanarRockWorldNormal(
        vV2WorldPos,
        geomWorldN,
        v2CamDist < 900.0 ? 0.048 : 0.016,
        cliffNormalStrength
      );
      perturbedWorldN = normalize(mix(perturbedWorldN, rockWorldN, triWeight * rockNormFade));
    }
  }

  // 3) Blurry uSatMap luminance macro-bump kept strictly OFF to avoid puffy/muddy mountain blobs.
  //    Add crisp multi-frequency analytic rock/scree normal breakup strictly on sloped faces (>0.15, 240m->12km).
  if (slopeDetailMask > 0.02 && v2CamDist > 240.0 && v2CamDist < 12000.0) {
    float farRockFade = smoothstep(240.0, 620.0, v2CamDist) * (1.0 - smoothstep(3000.0, 12000.0, v2CamDist));
    if (farRockFade > 0.005) {
      float rC = v2ValueNoise(worldXZ * 0.055 + vec2(vV2WorldPos.y * 0.05, 2.3)) * 0.6 + v2ValueNoise(worldXZ * 0.16 + vec2(vV2WorldPos.y * 0.11, 7.1)) * 0.4;
      float rX = v2ValueNoise((worldXZ + vec2(4.0, 0.0)) * 0.055 + vec2(vV2WorldPos.y * 0.05, 2.3)) * 0.6 + v2ValueNoise((worldXZ + vec2(4.0, 0.0)) * 0.16 + vec2(vV2WorldPos.y * 0.11, 7.1)) * 0.4;
      float rZ = v2ValueNoise((worldXZ + vec2(0.0, 4.0)) * 0.055 + vec2(vV2WorldPos.y * 0.05, 2.3)) * 0.6 + v2ValueNoise((worldXZ + vec2(0.0, 4.0)) * 0.16 + vec2(vV2WorldPos.y * 0.11, 7.1)) * 0.4;
      vec3 rGrad = vec3(rC - rX, 0.0, rC - rZ);
      vec3 rTang = rGrad - dot(rGrad, perturbedWorldN) * perturbedWorldN;
      perturbedWorldN = normalize(perturbedWorldN + rTang * (0.68 * slopeDetailMask * farRockFade));
    }
  }

  // Critical: transform final world-space normal into Three.js view space
  normal = normalize(mat3(viewMatrix) * perturbedWorldN);
}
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
  float effDist = max(0.0, dist - 300.0);
  float hazeFactor = clamp(1.0 - exp(-effDist * hazeDensity * heightScale), 0.0, uAtmoStyle.y);

  // Sun/shadow color split (cool slate-blue shadows vs warmer sunlit ridges) + slow-drifting cloud shadows
  float ndl = clamp(dot(normalize(vV2WorldNormal), uSunDir), 0.0, 1.0);
  float mtnSplitMask = smoothstep(180.0, 900.0, dist);
  vec3 shadowTint = vec3(0.84, 0.90, 1.06);
  vec3 sunlitTint = vec3(1.06, 1.02, 0.95);
  vec3 sculptedRgb = gl_FragColor.rgb * mix(vec3(1.0), mix(shadowTint, sunlitTint, smoothstep(0.05, 0.65, ndl)), mtnSplitMask);

  // Drifting world-XZ cloud shadow bands (~1,800m scale, 0.80..1.0 on sunlit slopes)
  vec2 cloudUv = vV2WorldPos.xz * (1.0 / 1800.0) + vec2(uTime * 0.0085, uTime * 0.0042);
  float cloudRaw = v2ValueNoise(cloudUv) * 0.68 + v2ValueNoise(cloudUv * 2.15 + vec2(11.3, 4.7)) * 0.32;
  float cloudBand = smoothstep(0.42, 0.78, cloudRaw);
  float cloudShadow = mix(1.0, 0.80, cloudBand);
  sculptedRgb *= mix(1.0, cloudShadow, smoothstep(0.05, 0.45, ndl));

  // Subtle aerial desaturation with distance
  float luma = dot(sculptedRgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 cooledRgb = mix(sculptedRgb, vec3(luma), hazeFactor * 0.22);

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
  const polyFactor = Math.max(2, options.lodPolygonOffsetFactor ?? 2);
  const polyUnits = Math.max(2, options.lodPolygonOffsetUnits ?? 2);
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.9,
    metalness: 0.0,
    fog: false,
    polygonOffset: true,
    polygonOffsetFactor: polyFactor,
    polygonOffsetUnits: polyUnits,
  });

  mat.customProgramCacheKey = () => TERRAIN_MATERIAL_CACHE_KEY;

  const { sharedUniforms, splatMap, controlMap, satMap, hasSatMap } = options;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uBiomeAtlas = sharedUniforms.uBiomeAtlas;
    shader.uniforms.uBiomeNormalAtlas = sharedUniforms.uBiomeNormalAtlas;
    shader.uniforms.uSplatMap = { value: splatMap };
    shader.uniforms.uControlMap = { value: controlMap };
    shader.uniforms.uSatMap = { value: satMap };
    shader.uniforms.uHasSatMap = { value: hasSatMap ? 1.0 : 0.0 };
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
    shader.uniforms.uTime = sharedUniforms.uTime;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', TERRAIN_VERT_PARS)
      .replace('#include <begin_vertex>', TERRAIN_VERT_BEGIN);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', TERRAIN_FRAG_PARS)
      .replace('#include <color_fragment>', TERRAIN_FRAG_COLOR)
      .replace('#include <roughnessmap_fragment>', TERRAIN_FRAG_ROUGHNESS)
      .replace('#include <normal_fragment_maps>', TERRAIN_FRAG_NORMAL_MAPS)
      .replace('#include <opaque_fragment>', TERRAIN_FRAG_HAZE);
  };

  return mat;
}
