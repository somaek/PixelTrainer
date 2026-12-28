/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { RouteTheme, SceneryBiomeId } from '../types.ts';
import { normalizeSceneryPresetId } from '../scenerySelector.ts';
import type { SkyCloudQuality3D } from './graphicsPresets.ts';
import {
  DEFAULT_DAYTIME_WEATHER,
  type DaytimeWeatherState,
  type WeatherPresetId,
} from './weatherService3d.ts';

export interface AtmosphericHazeUniforms3D {
  uHazeMidColor: { value: THREE.Color };
  uHazeHorizonColor: { value: THREE.Color };
  uValleyMistColor: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  /** [depthDensityPerM, valleyDensityPerM, valleyBaseY, valleyFalloffM] */
  uHazeParams: { value: THREE.Vector4 };
  /** [desatStrength, maxDepthHaze, mieStrength, hazeStartDistM] */
  uHazeStyle: { value: THREE.Vector4 };
}

/**
 * Distance multipliers for Beer-Lambert exponential aerial perspective
 * (`fogFactor = 1 - exp(-max(0, d - FOG_ONSET_DIST_M) * density)`):
 * - 92% haze opacity: -ln(0.08) ~= 2.52573
 * - 95% haze opacity: -ln(0.05) ~= 2.99573
 */
export const FOG_ONSET_DIST_M = 220;
export const FOG_EXP2_92_DIST_FACTOR = -Math.log(0.08);
export const FOG_EXP2_95_DIST_FACTOR = -Math.log(0.05);

let beerLambertFogChunkInstalled = false;

/**
 * Replaces Three.js's squared FogExp2 fragment falloff with a physical Beer-Lambert
 * linear-exponential aerial perspective curve + subtle atmospheric desaturation.
 * Keeps 0-220m crisp, gently softens 2-6km midground hills so they harmonize with
 * the sky, and preserves multi-layered 10-30km mountain silhouettes fading into
 * the horizon mist uniformly across terrain, trees, buildings, and roads.
 */
export function installAtmosphericBeerLambertFogChunk(): void {
  if (beerLambertFogChunkInstalled) return;
  beerLambertFogChunkInstalled = true;
  THREE.ShaderChunk.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    // Beer-Lambert aerial perspective: gradual midground softness + long layered mountain vistas
    float fogEffDepth = max( 0.0, vFogDepth - ${FOG_ONSET_DIST_M.toFixed(1)} );
    float fogFactor = clamp( 1.0 - exp( - fogDensity * fogEffDepth ), 0.0, 1.0 );
    float fogLuma = dot( gl_FragColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
    gl_FragColor.rgb = mix( gl_FragColor.rgb, vec3( fogLuma ), fogFactor * 0.20 );
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif
`;
}

export interface ResolvedAtmosphere3D {
  horizonColor: THREE.Color;
  fogNear: number;
  fogFar: number;
  fogDensity: number;
  sunColor: THREE.Color;
  sunIntensity: number;
  sunDirection: THREE.Vector3;
  hemiSkyColor: THREE.Color;
  hemiGroundColor: THREE.Color;
  hemiIntensity: number;
  fillColor: THREE.Color;
  fillIntensity: number;
  cloudCoverage: number;
  hazeMidColor: THREE.Color;
  hazeHorizonColor: THREE.Color;
  valleyMistColor: THREE.Color;
  hazeDepthDensity: number;
  valleyMistDensity: number;
  valleyFalloffM: number;
  hazeDesatStrength: number;
  hazeMaxDepth: number;
  hazeMieStrength: number;
  hazeStartDistM: number;
}

const TERRAIN_ATMO_HAZE_CACHE_KEY = 'terrain-atmo-haze-v1';

const ATMO_HAZE_VERT_PARS = /* glsl */ `
#include <common>
varying vec3 vAtmoWorldPos;
`;

const ATMO_HAZE_VERT_BEGIN = /* glsl */ `
#include <begin_vertex>
vAtmoWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
`;

const ATMO_HAZE_FRAG_PARS = /* glsl */ `
#include <common>
varying vec3 vAtmoWorldPos;
uniform vec3 uHazeMidColor;
uniform vec3 uHazeHorizonColor;
uniform vec3 uValleyMistColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec4 uHazeParams;
uniform vec4 uHazeStyle;
`;

const ATMO_HAZE_FRAG_APPLY = /* glsl */ `
#include <opaque_fragment>
{
  vec3 atmoViewVec = vAtmoWorldPos - cameraPosition;
  float atmoDist = length(atmoViewVec);
  vec3 atmoViewDir = atmoViewVec / max(atmoDist, 0.0001);

  float hazeStart = uHazeStyle.w;
  float effDist = max(0.0, atmoDist - hazeStart);

  // 1. Exponential depth haze with soft near-field onset so foreground road/hills stay crisp
  float nearRamp = smoothstep(0.0, 2600.0, effDist);
  float rawDepth = 1.0 - exp(-effDist * uHazeParams.x);
  float depthHaze = clamp(rawDepth * (0.35 + 0.65 * nearRamp), 0.0, 1.0) * uHazeStyle.y;

  // 2. Aerial perspective desaturation (distant greens and browns cool and soften with distance)
  float atmoLuma = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 desatRgb = mix(gl_FragColor.rgb, vec3(atmoLuma), clamp(depthHaze * uHazeStyle.x, 0.0, 0.72));

  // 3. Low-lying valley mist pooling in basins while high alpine crests rise clear above it
  float heightAboveValley = max(0.0, vAtmoWorldPos.y - uHazeParams.z);
  float valleyElevWeight = exp(-heightAboveValley / max(45.0, uHazeParams.w));
  float valleyDistWeight = 1.0 - exp(-max(0.0, atmoDist - 420.0) * uHazeParams.y);
  float valleyNearRamp = smoothstep(320.0, 2200.0, atmoDist);
  float valleyMist = clamp(valleyElevWeight * valleyDistWeight * valleyNearRamp * 0.64, 0.0, 0.68);
  vec3 withValley = mix(desatRgb, uValleyMistColor, valleyMist);

  // 4. Layered alpine blue-slate -> luminous horizon mist + subtle warm sun-axis Mie scattering
  float farMix = smoothstep(0.16, 0.86, depthHaze);
  vec3 scatterColor = mix(uHazeMidColor, uHazeHorizonColor, farMix);
  float sunDot = max(dot(atmoViewDir, uSunDir), 0.0);
  float mieGlow = pow(sunDot, 5.0) * uHazeStyle.z * smoothstep(0.12, 0.72, depthHaze);
  scatterColor += uSunColor * mieGlow;

  gl_FragColor.rgb = mix(withValley, scatterColor, depthHaze);
}
`;

export function createAtmosphericHazeUniforms(): AtmosphericHazeUniforms3D {
  return {
    uHazeMidColor: { value: new THREE.Color('#7fa9d4') },
    uHazeHorizonColor: { value: new THREE.Color('#c0e1f5') },
    uValleyMistColor: { value: new THREE.Color('#d2e7f6') },
    uSunDir: { value: new THREE.Vector3(0.56, 0.58, 0.59).normalize() },
    uSunColor: { value: new THREE.Color('#fff5db') },
    uHazeParams: { value: new THREE.Vector4(0.000024, 0.000084, -40, 310) },
    uHazeStyle: { value: new THREE.Vector4(0.54, 0.80, 0.14, 800) },
  };
}

/**
 * Extends a MeshLambertMaterial via onBeforeCompile with shared live atmospheric haze uniforms
 * (zero per-frame allocations and a stable program cache key shared across all terrain chunks).
 */
export function attachAtmosphericHazeToMaterial(
  material: THREE.MeshLambertMaterial,
  uniforms: AtmosphericHazeUniforms3D
): void {
  material.customProgramCacheKey = () => TERRAIN_ATMO_HAZE_CACHE_KEY;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uHazeMidColor = uniforms.uHazeMidColor;
    shader.uniforms.uHazeHorizonColor = uniforms.uHazeHorizonColor;
    shader.uniforms.uValleyMistColor = uniforms.uValleyMistColor;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uSunColor = uniforms.uSunColor;
    shader.uniforms.uHazeParams = uniforms.uHazeParams;
    shader.uniforms.uHazeStyle = uniforms.uHazeStyle;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', ATMO_HAZE_VERT_PARS)
      .replace('#include <begin_vertex>', ATMO_HAZE_VERT_BEGIN);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', ATMO_HAZE_FRAG_PARS)
      .replace('#include <opaque_fragment>', ATMO_HAZE_FRAG_APPLY)
      .replace('#include <fog_fragment>', '// atmospheric haze applied in linear space above');
  };
}

const SCENERY_ATMO_HAZE_PATCHED = Symbol('sceneryAtmoHazePatched');

const SCENERY_ATMO_HAZE_VERT_BEGIN = /* glsl */ `
#include <begin_vertex>
{
  vec4 _shLocal = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    _shLocal = instanceMatrix * _shLocal;
  #endif
  vSceneryHazeWorldPos = (modelMatrix * _shLocal).xyz;
}
`;

const SCENERY_ATMO_HAZE_FRAG_DECLS = /* glsl */ `
varying vec3 vSceneryHazeWorldPos;
uniform vec3 uHazeMidColor;
uniform vec3 uHazeHorizonColor;
uniform vec3 uValleyMistColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec4 uHazeParams;
uniform vec4 uHazeStyle;
`;

const SCENERY_ATMO_HAZE_FRAG_APPLY = /* glsl */ `
#include <opaque_fragment>
{
  vec3 shAtmoVec = vSceneryHazeWorldPos - cameraPosition;
  float shAtmoDist = length(shAtmoVec);
  float shAirRamp = smoothstep(165.0, 920.0, shAtmoDist) * clamp(uHazeStyle.y, 0.0, 1.0);
  if (shAirRamp > 0.002) {
    vec3 shViewDir = shAtmoVec / max(shAtmoDist, 0.0001);
    float shFragLuma = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
    // Rayleigh airlight lifts dark distant foliage/roof shadows more than sunlit highlights
    float shShadowWeight = 1.0 - smoothstep(0.03, 0.30, shFragLuma);
    float shDesat = shAirRamp * clamp(uHazeStyle.x, 0.0, 0.85) * 0.24;
    gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(shFragLuma), shDesat);

    float shSunDot = max(dot(shViewDir, uSunDir), 0.0);
    vec3 shAirColor = mix(
      uHazeMidColor * 0.58,
      uHazeHorizonColor * 0.64,
      smoothstep(480.0, 2400.0, shAtmoDist)
    );
    shAirColor += uSunColor * (pow(shSunDot, 4.0) * uHazeStyle.z * 0.35);
    float shAirMix = shAirRamp * (0.12 + 0.28 * shShadowWeight);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, shAirColor, clamp(shAirMix, 0.0, 0.46));

    // Low-lying valley-basin mist pooling around distant towns and forest floors
    float shAboveValley = max(0.0, vSceneryHazeWorldPos.y - uHazeParams.z);
    float shValleyElev = exp(-shAboveValley / max(45.0, uHazeParams.w));
    float shValleyDist = smoothstep(240.0, 1600.0, shAtmoDist);
    float shValleyStrength = clamp(uHazeParams.y * 1350.0, 0.0, 0.36);
    float shValleyMist = clamp(shValleyElev * shValleyDist * shValleyStrength, 0.0, 0.35);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, uValleyMistColor, shValleyMist);
  }
}
`;

/**
 * Chains terrain-matched Rayleigh airlight and valley-basin mist onto instanced scenery materials
 * without overriding existing `onBeforeCompile` hooks (wind sway, LOD cross-fade, metric facades,
 * or distance fade). Keeps `#include <fog_fragment>` intact so standard `scene.fog` still runs.
 */
export function applySceneryAtmosphericHaze<T extends THREE.Material>(
  material: T,
  uniforms: AtmosphericHazeUniforms3D,
  cacheKey = 'scenery-atmo-haze'
): T {
  const flagged = material as T & { [SCENERY_ATMO_HAZE_PATCHED]?: boolean };
  if (flagged[SCENERY_ATMO_HAZE_PATCHED]) {
    return material;
  }
  flagged[SCENERY_ATMO_HAZE_PATCHED] = true;

  const prevOnBeforeCompile =
    material.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile
      ? material.onBeforeCompile
      : null;
  const prevCacheKey =
    typeof material.customProgramCacheKey === 'function'
      ? material.customProgramCacheKey.bind(material)
      : null;

  material.onBeforeCompile = (shader, renderer) => {
    if (prevOnBeforeCompile) {
      prevOnBeforeCompile.call(material, shader, renderer);
    }

    shader.uniforms.uHazeMidColor = uniforms.uHazeMidColor;
    shader.uniforms.uHazeHorizonColor = uniforms.uHazeHorizonColor;
    shader.uniforms.uValleyMistColor = uniforms.uValleyMistColor;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uSunColor = uniforms.uSunColor;
    shader.uniforms.uHazeParams = uniforms.uHazeParams;
    shader.uniforms.uHazeStyle = uniforms.uHazeStyle;

    shader.vertexShader =
      `varying vec3 vSceneryHazeWorldPos;\n` +
      shader.vertexShader.replace('#include <begin_vertex>', SCENERY_ATMO_HAZE_VERT_BEGIN);

    shader.fragmentShader =
      SCENERY_ATMO_HAZE_FRAG_DECLS +
      shader.fragmentShader.replace('#include <opaque_fragment>', SCENERY_ATMO_HAZE_FRAG_APPLY);
  };

  const suffix = `sah-v1-${cacheKey}`;
  material.customProgramCacheKey = () => {
    const base = prevCacheKey ? prevCacheKey() : '';
    return base ? `${base}|${suffix}` : suffix;
  };

  return material;
}

// Render sky dome well inside [camera.near, camera.far] with depthTest/depthWrite disabled
// and renderOrder = -1000 so it can never be frustum-clipped and never occludes distant terrain
const SKY_DOME_RADIUS_M = 1000;

const PRECIP_COUNT = 450;
const PRECIP_BOX_W = 70;
const PRECIP_BOX_H = 40;
const PRECIP_BOX_D = 70;
const PRECIP_HALF_W = PRECIP_BOX_W * 0.5;
const PRECIP_HALF_D = PRECIP_BOX_D * 0.5;
const PRECIP_MIN_Y = -8;
const PRECIP_MAX_Y = PRECIP_MIN_Y + PRECIP_BOX_H;

// Scenic mid-afternoon sun direction (~35 deg elevation, angled off-axis for hillside light/shadow relief)
const DEFAULT_SUN_DIR = new THREE.Vector3(0.56, 0.58, 0.59).normalize();
const WIND_DIR_X = 0.82;
const WIND_DIR_Z = 0.57;

interface BiomeSkyPalette {
  zenith: string;
  mid: string;
  horizon: string;
  ground: string;
  sun: string;
  hemiGround: string;
}

const BIOME_SKY_PALETTES: Record<SceneryBiomeId, BiomeSkyPalette> = {
  alpine: {
    zenith: '#1d5ecc',
    mid: '#5298ec',
    horizon: '#aed8fa',
    ground: '#8fb2ce',
    sun: '#fff9ea',
    hemiGround: '#7ca470',
  },
  mediterranean: {
    zenith: '#1c5ed0',
    mid: '#5097ee',
    horizon: '#add7fa',
    ground: '#8fb2ce',
    sun: '#fff5dc',
    hemiGround: '#96ab6a',
  },
  tuscany: {
    zenith: '#2163d0',
    mid: '#589ced',
    horizon: '#b4dcfa',
    ground: '#9eb8cb',
    sun: '#fff2cc',
    hemiGround: '#aba466',
  },
  arid: {
    zenith: '#246cde',
    mid: '#5fa4f4',
    horizon: '#b8dffc',
    ground: '#acc2d4',
    sun: '#fff1cc',
    hemiGround: '#ccb67a',
  },
  desert: {
    zenith: '#2c72d8',
    mid: '#72a8e4',
    horizon: '#dbd0bc',
    ground: '#cbb99e',
    sun: '#ffebbd',
    hemiGround: '#d0ab78',
  },
  'northern-classics': {
    zenith: '#2462be',
    mid: '#5995e2',
    horizon: '#add3f4',
    ground: '#8faec4',
    sun: '#fff7e4',
    hemiGround: '#729466',
  },
  nordic: {
    zenith: '#1f5cb8',
    mid: '#5190de',
    horizon: '#a6cff2',
    ground: '#8aa9c2',
    sun: '#faf8ec',
    hemiGround: '#6a8c68',
  },
  'french-countryside': {
    zenith: '#1f61ce',
    mid: '#5499ec',
    horizon: '#afd8f8',
    ground: '#8fb2ca',
    sun: '#fff7e0',
    hemiGround: '#7ba268',
  },
  'east-asia': {
    zenith: '#1e60cc',
    mid: '#5297ea',
    horizon: '#add7f8',
    ground: '#8db0c8',
    sun: '#fff6e2',
    hemiGround: '#759c6a',
  },
  city: {
    zenith: '#2262c6',
    mid: '#5797e6',
    horizon: '#afd6f6',
    ground: '#92b0c6',
    sun: '#fff7e4',
    hemiGround: '#82957c',
  },
};

interface WeatherAtmosphereProfile {
  zenithOverride: string;
  midOverride: string;
  horizonOverride: string;
  groundOverride: string;
  biomeRetention: number; // 1.0 = pure biome sky, 0.10 = mostly weather-overcast sky
  sunColorOverride: string;
  sunColorMix: number;
  sunIntensity: number;
  hemiIntensity: number;
  fillIntensity: number;
  fogNear: number;
  fogFar: number;
  fogDensity: number;
  hazeDepthDensity: number;
  valleyMistDensity: number;
  valleyFalloffM: number;
  hazeDesatStrength: number;
  hazeMaxDepth: number;
  hazeMieStrength: number;
  hazeStartDistM: number;
  sunDiscIntensity: number;
  mieIntensity: number;
  cloudDeckColor: string;
  cloudShadowColor: string;
  minCloudCoverage: number;
  maxCloudCoverage: number;
}

const WEATHER_PROFILES: Record<WeatherPresetId, WeatherAtmosphereProfile> = {
  clear: {
    zenithOverride: '#1f62d4',
    midOverride: '#559af0',
    horizonOverride: '#aed8fa',
    groundOverride: '#95b7d2',
    biomeRetention: 1.0,
    sunColorOverride: '#fff9ea',
    sunColorMix: 0.0,
    sunIntensity: 2.92,
    hemiIntensity: 1.78,
    fillIntensity: 0.58,
    fogNear: 1200,
    fogFar: 24500,
    fogDensity: 0.000100,
    hazeDepthDensity: 0.000016,
    valleyMistDensity: 0.000042,
    valleyFalloffM: 260,
    hazeDesatStrength: 0.34,
    hazeMaxDepth: 0.72,
    hazeMieStrength: 0.12,
    hazeStartDistM: 920,
    sunDiscIntensity: 1.0,
    mieIntensity: 0.92,
    cloudDeckColor: '#ffffff',
    cloudShadowColor: '#dceaf7',
    minCloudCoverage: 0.0,
    maxCloudCoverage: 0.08,
  },
  'partly-cloudy': {
    zenithOverride: '#256bd6',
    midOverride: '#5ea0ee',
    horizonOverride: '#b6dcf8',
    groundOverride: '#9ab7cf',
    biomeRetention: 0.92,
    sunColorOverride: '#fff7e6',
    sunColorMix: 0.05,
    sunIntensity: 2.52,
    hemiIntensity: 1.84,
    fillIntensity: 0.64,
    fogNear: 1050,
    fogFar: 21500,
    fogDensity: 0.000116,
    hazeDepthDensity: 0.000020,
    valleyMistDensity: 0.000056,
    valleyFalloffM: 300,
    hazeDesatStrength: 0.42,
    hazeMaxDepth: 0.78,
    hazeMieStrength: 0.11,
    hazeStartDistM: 840,
    sunDiscIntensity: 0.88,
    mieIntensity: 0.84,
    cloudDeckColor: '#f8fbff',
    cloudShadowColor: '#cedcea',
    minCloudCoverage: 0.16,
    maxCloudCoverage: 0.56,
  },
  overcast: {
    zenithOverride: '#8899ae',
    midOverride: '#a9b8c7',
    horizonOverride: '#d4dee6',
    groundOverride: '#aab6c2',
    biomeRetention: 0.16,
    sunColorOverride: '#edf2f8',
    sunColorMix: 0.78,
    sunIntensity: 1.08,
    hemiIntensity: 2.14,
    fillIntensity: 0.82,
    fogNear: 820,
    fogFar: 15500,
    fogDensity: 0.000165,
    hazeDepthDensity: 0.000034,
    valleyMistDensity: 0.000095,
    valleyFalloffM: 380,
    hazeDesatStrength: 0.58,
    hazeMaxDepth: 0.86,
    hazeMieStrength: 0.04,
    hazeStartDistM: 680,
    sunDiscIntensity: 0.06,
    mieIntensity: 0.22,
    cloudDeckColor: '#dce3eb',
    cloudShadowColor: '#98a6b6',
    minCloudCoverage: 0.78,
    maxCloudCoverage: 0.96,
  },
  misty: {
    zenithOverride: '#8fa8be',
    midOverride: '#b4c7d6',
    horizonOverride: '#dce6ee',
    groundOverride: '#b5c4d0',
    biomeRetention: 0.22,
    sunColorOverride: '#f4f6f2',
    sunColorMix: 0.62,
    sunIntensity: 1.32,
    hemiIntensity: 2.02,
    fillIntensity: 0.76,
    fogNear: 420,
    fogFar: 6600,
    fogDensity: 0.000400,
    hazeDepthDensity: 0.000130,
    valleyMistDensity: 0.000280,
    valleyFalloffM: 520,
    hazeDesatStrength: 0.68,
    hazeMaxDepth: 0.92,
    hazeMieStrength: 0.08,
    hazeStartDistM: 320,
    sunDiscIntensity: 0.20,
    mieIntensity: 0.44,
    cloudDeckColor: '#e4ecf2',
    cloudShadowColor: '#b0c0cf',
    minCloudCoverage: 0.62,
    maxCloudCoverage: 0.86,
  },
  rain: {
    zenithOverride: '#657689',
    midOverride: '#8293a5',
    horizonOverride: '#b0becb',
    groundOverride: '#8796a6',
    biomeRetention: 0.08,
    sunColorOverride: '#d9e3ee',
    sunColorMix: 0.88,
    sunIntensity: 0.74,
    hemiIntensity: 1.72,
    fillIntensity: 0.64,
    fogNear: 600,
    fogFar: 10800,
    fogDensity: 0.000240,
    hazeDepthDensity: 0.000075,
    valleyMistDensity: 0.000165,
    valleyFalloffM: 460,
    hazeDesatStrength: 0.70,
    hazeMaxDepth: 0.90,
    hazeMieStrength: 0.01,
    hazeStartDistM: 420,
    sunDiscIntensity: 0.0,
    mieIntensity: 0.05,
    cloudDeckColor: '#a6b3c1',
    cloudShadowColor: '#697888',
    minCloudCoverage: 0.90,
    maxCloudCoverage: 1.0,
  },
  snow: {
    zenithOverride: '#96a9be',
    midOverride: '#bac9d8',
    horizonOverride: '#e0e9f1',
    groundOverride: '#bac8d5',
    biomeRetention: 0.12,
    sunColorOverride: '#f4f8fc',
    sunColorMix: 0.80,
    sunIntensity: 1.24,
    hemiIntensity: 2.22,
    fillIntensity: 0.84,
    fogNear: 520,
    fogFar: 9000,
    fogDensity: 0.000290,
    hazeDepthDensity: 0.000105,
    valleyMistDensity: 0.000220,
    valleyFalloffM: 500,
    hazeDesatStrength: 0.66,
    hazeMaxDepth: 0.90,
    hazeMieStrength: 0.04,
    hazeStartDistM: 360,
    sunDiscIntensity: 0.08,
    mieIntensity: 0.18,
    cloudDeckColor: '#e5edf4',
    cloudShadowColor: '#abb9c8',
    minCloudCoverage: 0.84,
    maxCloudCoverage: 0.98,
  },
};

const SKY_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldDir;
void main() {
  vWorldDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uZenithColor;
uniform vec3 uMidSkyColor;
uniform vec3 uHorizonColor;
uniform vec3 uGroundColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunDiscIntensity;
uniform float uMieIntensity;
uniform float uCloudCover;
uniform float uCloudDetailLevel;
uniform vec3 uCloudDeckColor;
uniform vec3 uCloudShadowColor;
uniform vec2 uCloudDrift;

varying vec3 vWorldDir;

float skyHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float skyNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = skyHash(i);
  float b = skyHash(i + vec2(1.0, 0.0));
  float c = skyHash(i + vec2(0.0, 1.0));
  float d = skyHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float skyFbm(vec2 p) {
  float v = 0.0;
  float amp = 0.50;
  for (int i = 0; i < 4; i++) {
    v += amp * skyNoise(p);
    p = p * 2.07 + vec2(17.3, 9.1);
    amp *= 0.50;
  }
  return v;
}

void main() {
  vec3 dir = normalize(vWorldDir);
  float h = clamp(dir.y, -1.0, 1.0);

  vec3 sky;
  if (h >= 0.0) {
    // Smooth Rayleigh sky gradient across chase-camera vertical FOV (~0..25 deg):
    // light blue horizon matching distant mountain haze -> vivid azure mid-sky -> deep cobalt zenith
    float tMid = smoothstep(0.0, 0.14, h);
    float tZen = smoothstep(0.08, 0.42, h);
    sky = mix(uHorizonColor, uMidSkyColor, tMid);
    sky = mix(sky, uZenithColor, tZen);
  } else {
    float tGround = smoothstep(-0.01, -0.22, h);
    sky = mix(uHorizonColor, uGroundColor, tGround);
  }

  // Directional sun disc + warm horizon / Mie scattering glow
  float aboveHorizon = smoothstep(-0.04, 0.07, dir.y);
  float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
  float mieWide = pow(sunDot, 6.0) * 0.18 * uMieIntensity;
  float mieTight = pow(sunDot, 48.0) * 0.38 * uSunDiscIntensity;
  float sunDisc = smoothstep(0.9985, 0.99935, sunDot) * 1.35 * uSunDiscIntensity;
  sky += uSunColor * (mieWide + mieTight + sunDisc) * aboveHorizon;

  // Cohesive procedural atmospheric clouds aligned with uCloudCover and uCloudDetailLevel
  // (2 = full multi-octave clouds, 1 = simplified single-FBM layer, 0 = flat horizon gradient)
  if (h > 0.015 && uCloudCover > 0.12 && uCloudDetailLevel > 0.5) {
    vec2 domeUv = dir.xz / (h + 0.18) * 1.24 + uCloudDrift;
    float f1 = skyFbm(domeUv);
    float pattern = f1;
    if (uCloudDetailLevel > 1.5) {
      float f2 = skyFbm(domeUv * 2.25 - uCloudDrift * 0.55 + vec2(f1 * 0.45, -f1 * 0.30));
      pattern = f1 * 0.68 + f2 * 0.32;
    }

    float coverNorm = smoothstep(0.12, 0.98, uCloudCover);
    // Keep scattered clouds fading gracefully into horizon haze; let dense overcast/storm decks fill low
    float horizonFade = smoothstep(mix(0.052, 0.015, coverNorm), mix(0.165, 0.090, coverNorm), h);

    // High-altitude wispy atmospheric clouds thickening smoothly into a textured overcast ceiling
    float threshold = mix(0.66, 0.12, coverNorm);
    float cloudMask = smoothstep(threshold, threshold + 0.27, pattern);
    float blanketFloor = smoothstep(0.62, 0.95, uCloudCover) * 0.72;
    float deckAlpha = clamp(max(cloudMask * mix(0.42, 0.96, coverNorm), blanketFloor), 0.0, 0.96) * horizonFade;

    // Subtle sunlit silver breaks & soft cool cloud bellies for natural atmospheric depth
    float bellyShade = smoothstep(0.22, 0.78, pattern);
    vec3 cloudCol = mix(uCloudDeckColor, uCloudShadowColor, bellyShade * (0.40 + 0.46 * coverNorm));
    float rim = cloudMask * (1.0 - smoothstep(0.32, 0.88, cloudMask));
    float sunBreak = pow(sunDot, 3.0) * (1.0 - coverNorm * 0.72) * (0.14 + 0.16 * rim);
    cloudCol += uSunColor * sunBreak;

    sky = mix(sky, cloudCol, deckAlpha);
  }

  gl_FragColor = vec4(sky, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function resolveBiomeId(theme?: RouteTheme | string | null): SceneryBiomeId {
  const preset = normalizeSceneryPresetId(theme);
  if (preset === 'alpine-foothills') return 'alpine';
  if (preset === 'front-range') return 'arid';
  if (preset === 'ardennes') return 'northern-classics';
  return preset;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function seededUnit(seed: number, salt: number): number {
  let x = (seed ^ Math.imul(salt + 1, 0x9e3779b1)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35) >>> 0;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

function wrapSigned(val: number, span: number, halfSpan: number): number {
  let m = (val + halfSpan) % span;
  if (m < 0) m += span;
  return m - halfSpan;
}

function createSnowflakeTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 16;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const grad = ctx.createRadialGradient(
    size * 0.5,
    size * 0.5,
    1,
    size * 0.5,
    size * 0.5,
    size * 0.5
  );
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.55, 'rgba(245, 250, 255, 0.85)');
  grad.addColorStop(1.0, 'rgba(240, 248, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

interface InternalAtmosphereState {
  zenithColor: THREE.Color;
  midSkyColor: THREE.Color;
  horizonColor: THREE.Color;
  groundColor: THREE.Color;
  sunColor: THREE.Color;
  hemiSkyColor: THREE.Color;
  hemiGroundColor: THREE.Color;
  fillColor: THREE.Color;
  hazeMidColor: THREE.Color;
  hazeHorizonColor: THREE.Color;
  valleyMistColor: THREE.Color;
  cloudDeckColor: THREE.Color;
  cloudShadowColor: THREE.Color;
  cloudCoverage: number;
  sunIntensity: number;
  hemiIntensity: number;
  fillIntensity: number;
  fogNear: number;
  fogFar: number;
  fogDensity: number;
  hazeDepthDensity: number;
  valleyMistDensity: number;
  valleyFalloffM: number;
  hazeDesatStrength: number;
  hazeMaxDepth: number;
  hazeMieStrength: number;
  hazeStartDistM: number;
  sunDiscIntensity: number;
  mieIntensity: number;
}

function createInternalAtmosphere(): InternalAtmosphereState {
  return {
    zenithColor: new THREE.Color('#2060bc'),
    midSkyColor: new THREE.Color('#58a3e6'),
    horizonColor: new THREE.Color('#c0e1f5'),
    groundColor: new THREE.Color('#88adc4'),
    sunColor: new THREE.Color('#fff5db'),
    hemiSkyColor: new THREE.Color('#8ac4f0'),
    hemiGroundColor: new THREE.Color('#8ea882'),
    fillColor: new THREE.Color('#c7dff4'),
    hazeMidColor: new THREE.Color('#7fa9d4'),
    hazeHorizonColor: new THREE.Color('#c0e1f5'),
    valleyMistColor: new THREE.Color('#d2e7f6'),
    cloudDeckColor: new THREE.Color('#f7faff'),
    cloudShadowColor: new THREE.Color('#cbd8e8'),
    cloudCoverage: 0.36,
    sunIntensity: 2.34,
    hemiIntensity: 1.66,
    fillIntensity: 0.58,
    fogNear: 1050,
    fogFar: 21500,
    fogDensity: 0.000120,
    hazeDepthDensity: 0.000022,
    valleyMistDensity: 0.000068,
    valleyFalloffM: 310,
    hazeDesatStrength: 0.48,
    hazeMaxDepth: 0.82,
    hazeMieStrength: 0.12,
    hazeStartDistM: 820,
    sunDiscIntensity: 0.88,
    mieIntensity: 0.88,
  };
}

function copyInternalAtmosphere(
  dst: InternalAtmosphereState,
  src: InternalAtmosphereState
): void {
  dst.zenithColor.copy(src.zenithColor);
  dst.midSkyColor.copy(src.midSkyColor);
  dst.horizonColor.copy(src.horizonColor);
  dst.groundColor.copy(src.groundColor);
  dst.sunColor.copy(src.sunColor);
  dst.hemiSkyColor.copy(src.hemiSkyColor);
  dst.hemiGroundColor.copy(src.hemiGroundColor);
  dst.fillColor.copy(src.fillColor);
  dst.hazeMidColor.copy(src.hazeMidColor);
  dst.hazeHorizonColor.copy(src.hazeHorizonColor);
  dst.valleyMistColor.copy(src.valleyMistColor);
  dst.cloudDeckColor.copy(src.cloudDeckColor);
  dst.cloudShadowColor.copy(src.cloudShadowColor);
  dst.cloudCoverage = src.cloudCoverage;
  dst.sunIntensity = src.sunIntensity;
  dst.hemiIntensity = src.hemiIntensity;
  dst.fillIntensity = src.fillIntensity;
  dst.fogNear = src.fogNear;
  dst.fogFar = src.fogFar;
  dst.fogDensity = src.fogDensity;
  dst.hazeDepthDensity = src.hazeDepthDensity;
  dst.valleyMistDensity = src.valleyMistDensity;
  dst.valleyFalloffM = src.valleyFalloffM;
  dst.hazeDesatStrength = src.hazeDesatStrength;
  dst.hazeMaxDepth = src.hazeMaxDepth;
  dst.hazeMieStrength = src.hazeMieStrength;
  dst.hazeStartDistM = src.hazeStartDistM;
  dst.sunDiscIntensity = src.sunDiscIntensity;
  dst.mieIntensity = src.mieIntensity;
}

/**
 * Procedural 3D atmospheric sky dome with procedural FBM shader clouds,
 * dynamic daytime weather atmosphere, and lightweight camera-centered rain/snow particles.
 */
export class SkySystem3D {
  public readonly root: THREE.Group;

  private readonly skyGeom: THREE.SphereGeometry;
  private readonly skyMat: THREE.ShaderMaterial;
  private readonly skyMesh: THREE.Mesh;

  // Camera-centered lightweight rain/snow volumes
  private readonly rainGeom: THREE.BufferGeometry;
  private readonly rainMat: THREE.LineBasicMaterial;
  private readonly rainLines: THREE.LineSegments;
  private readonly rainPositions: Float32Array;

  private readonly snowGeom: THREE.BufferGeometry;
  private readonly snowTex: THREE.CanvasTexture | null;
  private readonly snowMat: THREE.PointsMaterial;
  private readonly snowPoints: THREE.Points;
  private readonly snowPositions: Float32Array;

  private readonly precipX = new Float32Array(PRECIP_COUNT);
  private readonly precipY = new Float32Array(PRECIP_COUNT);
  private readonly precipZ = new Float32Array(PRECIP_COUNT);
  private readonly precipPhase = new Float32Array(PRECIP_COUNT);
  private readonly precipSpeed = new Float32Array(PRECIP_COUNT);

  // State & smooth atmosphere transition
  private biomeId: SceneryBiomeId = 'french-countryside';
  private weather: DaytimeWeatherState = { ...DEFAULT_DAYTIME_WEATHER };
  private cloudQuality: SkyCloudQuality3D = 'full';

  private readonly currentAtmo: InternalAtmosphereState = createInternalAtmosphere();
  private readonly targetAtmo: InternalAtmosphereState = createInternalAtmosphere();
  private readonly resolvedAtmo: ResolvedAtmosphere3D = {
    horizonColor: new THREE.Color('#d9e7f0'),
    fogNear: 1050,
    fogFar: 21500,
    fogDensity: 0.000120,
    sunColor: new THREE.Color('#fff5db'),
    sunIntensity: 2.34,
    sunDirection: DEFAULT_SUN_DIR.clone(),
    hemiSkyColor: new THREE.Color('#8ac4f0'),
    hemiGroundColor: new THREE.Color('#8ea882'),
    hemiIntensity: 1.66,
    fillColor: new THREE.Color('#c7dff4'),
    fillIntensity: 0.58,
    cloudCoverage: 0.36,
    hazeMidColor: new THREE.Color('#7fa9d4'),
    hazeHorizonColor: new THREE.Color('#d9e7f0'),
    valleyMistColor: new THREE.Color('#dceaf4'),
    hazeDepthDensity: 0.000022,
    valleyMistDensity: 0.000068,
    valleyFalloffM: 310,
    hazeDesatStrength: 0.48,
    hazeMaxDepth: 0.82,
    hazeMieStrength: 0.12,
    hazeStartDistM: 820,
  };

  private driftElapsedSec = 0;
  private hasInitCamera = false;
  private disposed = false;

  // Scratch objects (zero per-frame heap allocations)
  private readonly prevCamPos = new THREE.Vector3();
  private readonly tmpColorA = new THREE.Color();
  private readonly tmpColorB = new THREE.Color();

  constructor() {
    installAtmosphericBeerLambertFogChunk();
    this.root = new THREE.Group();
    this.root.name = 'sky-system-3d-root';

    // 1. Procedural Atmospheric Sky Dome & Shader Clouds
    this.skyGeom = new THREE.SphereGeometry(SKY_DOME_RADIUS_M, 24, 16);
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
      fog: false,
      uniforms: {
        uZenithColor: { value: this.currentAtmo.zenithColor.clone() },
        uMidSkyColor: { value: this.currentAtmo.midSkyColor.clone() },
        uHorizonColor: { value: this.currentAtmo.horizonColor.clone() },
        uGroundColor: { value: this.currentAtmo.groundColor.clone() },
        uSunDir: { value: DEFAULT_SUN_DIR.clone() },
        uSunColor: { value: this.currentAtmo.sunColor.clone() },
        uSunDiscIntensity: { value: this.currentAtmo.sunDiscIntensity },
        uMieIntensity: { value: this.currentAtmo.mieIntensity },
        uCloudCover: { value: this.currentAtmo.cloudCoverage },
        uCloudDetailLevel: { value: 2.0 },
        uCloudDeckColor: { value: this.currentAtmo.cloudDeckColor.clone() },
        uCloudShadowColor: { value: this.currentAtmo.cloudShadowColor.clone() },
        uCloudDrift: { value: new THREE.Vector2(0, 0) },
      },
    });
    this.skyMesh = new THREE.Mesh(this.skyGeom, this.skyMat);
    this.skyMesh.name = 'sky-dome-3d';
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -1000;
    this.root.add(this.skyMesh);

    // 2. Lightweight Weather Particles (Rain LineSegments & Snow Points)
    this.initPrecipPool();

    this.rainPositions = new Float32Array(PRECIP_COUNT * 2 * 3);
    this.rainGeom = new THREE.BufferGeometry();
    const rainPosAttr = new THREE.BufferAttribute(this.rainPositions, 3);
    rainPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.rainGeom.setAttribute('position', rainPosAttr);
    this.rainMat = new THREE.LineBasicMaterial({
      color: 0xd4e5f7,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
      fog: true,
    });
    this.rainLines = new THREE.LineSegments(this.rainGeom, this.rainMat);
    this.rainLines.name = 'sky-rain-3d';
    this.rainLines.frustumCulled = false;
    this.rainLines.visible = false;
    this.rainLines.renderOrder = 20;
    this.root.add(this.rainLines);

    this.snowPositions = new Float32Array(PRECIP_COUNT * 3);
    this.snowGeom = new THREE.BufferGeometry();
    const snowPosAttr = new THREE.BufferAttribute(this.snowPositions, 3);
    snowPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.snowGeom.setAttribute('position', snowPosAttr);
    this.snowTex = createSnowflakeTexture();
    this.snowMat = new THREE.PointsMaterial({
      color: 0xf4f9ff,
      size: 0.30,
      map: this.snowTex,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      sizeAttenuation: true,
      fog: true,
    });
    this.snowPoints = new THREE.Points(this.snowGeom, this.snowMat);
    this.snowPoints.name = 'sky-snow-3d';
    this.snowPoints.frustumCulled = false;
    this.snowPoints.visible = false;
    this.snowPoints.renderOrder = 20;
    this.root.add(this.snowPoints);

    // Initialize default atmosphere immediately so frame 1 is always vibrant
    this.recomputeTargetAtmosphere();
    this.snapToTargetAtmosphere();
  }

  public setCloudQuality(quality: SkyCloudQuality3D): void {
    this.cloudQuality = quality;
    this.skyMat.uniforms.uCloudDetailLevel.value =
      quality === 'full' ? 2.0 : quality === 'simplified' ? 1.0 : 0.0;
  }

  public getCloudQuality(): SkyCloudQuality3D {
    return this.cloudQuality;
  }

  public attach(scene: THREE.Scene): void {
    if (this.disposed) return;
    if (this.root.parent !== scene) {
      scene.add(this.root);
    }
  }

  public setBiome(biome?: RouteTheme | string | null, immediate = false): void {
    this.biomeId = resolveBiomeId(biome);
    this.recomputeTargetAtmosphere();
    if (immediate) {
      this.snapToTargetAtmosphere();
    }
  }

  public setWeather(weather: DaytimeWeatherState, immediate = false): void {
    this.weather = { ...weather };
    this.recomputeTargetAtmosphere();
    if (immediate) {
      this.snapToTargetAtmosphere();
    }
  }

  public getAtmosphere(): ResolvedAtmosphere3D {
    return this.resolvedAtmo;
  }

  /**
   * Synchronizes the shared terrain/water atmospheric haze uniforms in-place (zero allocations).
   */
  public syncHazeUniforms(
    uniforms: AtmosphericHazeUniforms3D,
    valleyBaseY: number,
    fogScale = 1.0
  ): void {
    const a = this.resolvedAtmo;
    const safeScale = Math.max(0.5, Number.isFinite(fogScale) ? fogScale : 1.0);
    const invScale = 1 / safeScale;
    const safeValleyY = Number.isFinite(valleyBaseY) ? valleyBaseY : 0;

    uniforms.uHazeMidColor.value.copy(a.hazeMidColor);
    uniforms.uHazeHorizonColor.value.copy(a.hazeHorizonColor);
    uniforms.uValleyMistColor.value.copy(a.valleyMistColor);
    uniforms.uSunDir.value.copy(a.sunDirection);
    uniforms.uSunColor.value.copy(a.sunColor);
    uniforms.uHazeParams.value.set(
      a.hazeDepthDensity * invScale,
      a.valleyMistDensity * invScale,
      safeValleyY,
      a.valleyFalloffM
    );
    uniforms.uHazeStyle.value.set(
      a.hazeDesatStrength,
      a.hazeMaxDepth,
      a.hazeMieStrength,
      a.hazeStartDistM * safeScale
    );
  }

  /**
   * Per-frame sky, cloud drift/wrapping, smooth weather transition, and rain/snow update.
   * Strictly zero heap allocations.
   */
  public update(cameraPos: THREE.Vector3, dt: number): void {
    if (this.disposed) return;
    const safeDt = clamp(Number.isFinite(dt) ? dt : 1 / 60, 0.001, 0.1);

    // 1. Center sky dome strictly on cameraPos
    this.skyMesh.position.copy(cameraPos);

    // 2. Detect large camera teleports so precipitation wraps cleanly without streaks
    const jumped =
      !this.hasInitCamera || this.prevCamPos.distanceToSquared(cameraPos) > 160 * 160;
    if (jumped) {
      this.prevCamPos.copy(cameraPos);
      this.hasInitCamera = true;
    }

    // 3. Smoothly transition atmosphere colors, lighting, and fog toward target weather/biome
    const blendAlpha = 1 - Math.exp(-1.8 * safeDt);
    this.blendCurrentTowardTarget(blendAlpha);
    this.syncUniformsAndResolved();

    // 4. Advance atmospheric shader cloud drift
    const windSpeedMps = clamp(this.weather.windSpeedKmh, 2, 70) * 0.48;
    this.driftElapsedSec += safeDt * Math.max(2.0, windSpeedMps);
    (this.skyMat.uniforms.uCloudDrift.value as THREE.Vector2).set(
      this.driftElapsedSec * WIND_DIR_X * 0.00028,
      this.driftElapsedSec * WIND_DIR_Z * 0.00028
    );

    // 5. Update camera-centered rain/snow precipitation volume only when active
    const preset = this.weather.preset;
    const isRain = preset === 'rain';
    const isSnow = preset === 'snow';
    this.rainLines.visible = isRain;
    this.snowPoints.visible = isSnow;

    if (isRain || isSnow) {
      const camDx = jumped ? 0 : cameraPos.x - this.prevCamPos.x;
      const camDy = jumped ? 0 : cameraPos.y - this.prevCamPos.y;
      const camDz = jumped ? 0 : cameraPos.z - this.prevCamPos.z;
      const windMps = clamp(this.weather.windSpeedKmh, 4, 55) * 0.14;

      if (isRain) {
        this.rainLines.position.copy(cameraPos);
        const pos = this.rainPositions;
        const slantX = WIND_DIR_X * windMps * 0.045;
        const slantZ = WIND_DIR_Z * windMps * 0.045;
        const streakLenY = 0.85;

        for (let i = 0; i < PRECIP_COUNT; i++) {
          const fallSpeed = 24.0 + this.precipSpeed[i] * 8.0;
          let rx = this.precipX[i] - camDx + WIND_DIR_X * windMps * safeDt;
          let ry = this.precipY[i] - camDy - fallSpeed * safeDt;
          let rz = this.precipZ[i] - camDz + WIND_DIR_Z * windMps * safeDt;

          rx = wrapSigned(rx, PRECIP_BOX_W, PRECIP_HALF_W);
          rz = wrapSigned(rz, PRECIP_BOX_D, PRECIP_HALF_D);
          if (ry < PRECIP_MIN_Y) {
            ry = PRECIP_MAX_Y - ((PRECIP_MIN_Y - ry) % PRECIP_BOX_H);
          } else if (ry > PRECIP_MAX_Y) {
            ry = PRECIP_MIN_Y + ((ry - PRECIP_MAX_Y) % PRECIP_BOX_H);
          }

          this.precipX[i] = rx;
          this.precipY[i] = ry;
          this.precipZ[i] = rz;

          const o = i * 6;
          pos[o] = rx;
          pos[o + 1] = ry;
          pos[o + 2] = rz;
          pos[o + 3] = rx - slantX;
          pos[o + 4] = ry + streakLenY;
          pos[o + 5] = rz - slantZ;
        }
        (this.rainGeom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      } else {
        this.snowPoints.position.copy(cameraPos);
        const pos = this.snowPositions;
        const tSec = this.driftElapsedSec * 0.28;

        for (let i = 0; i < PRECIP_COUNT; i++) {
          const fallSpeed = 2.2 + this.precipSpeed[i] * 1.6;
          const sway = Math.sin(tSec + this.precipPhase[i]) * 1.4;
          let rx = this.precipX[i] - camDx + (WIND_DIR_X * windMps * 0.5 + sway) * safeDt;
          let ry = this.precipY[i] - camDy - fallSpeed * safeDt;
          let rz = this.precipZ[i] - camDz + (WIND_DIR_Z * windMps * 0.5 + sway * 0.6) * safeDt;

          rx = wrapSigned(rx, PRECIP_BOX_W, PRECIP_HALF_W);
          rz = wrapSigned(rz, PRECIP_BOX_D, PRECIP_HALF_D);
          if (ry < PRECIP_MIN_Y) {
            ry = PRECIP_MAX_Y - ((PRECIP_MIN_Y - ry) % PRECIP_BOX_H);
          } else if (ry > PRECIP_MAX_Y) {
            ry = PRECIP_MIN_Y + ((ry - PRECIP_MAX_Y) % PRECIP_BOX_H);
          }

          this.precipX[i] = rx;
          this.precipY[i] = ry;
          this.precipZ[i] = rz;

          const o = i * 3;
          pos[o] = rx;
          pos[o + 1] = ry;
          pos[o + 2] = rz;
        }
        (this.snowGeom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      }
    }

    this.prevCamPos.copy(cameraPos);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.root.parent) {
      this.root.parent.remove(this.root);
    }

    this.skyGeom.dispose();
    this.skyMat.dispose();

    this.rainGeom.dispose();
    this.rainMat.dispose();
    this.snowGeom.dispose();
    this.snowMat.dispose();
    if (this.snowTex) {
      this.snowTex.dispose();
    }
  }

  private initPrecipPool(): void {
    const seed = 0x9b4f21a7;
    for (let i = 0; i < PRECIP_COUNT; i++) {
      this.precipX[i] = (seededUnit(seed, i * 7 + 1) - 0.5) * PRECIP_BOX_W;
      this.precipY[i] = PRECIP_MIN_Y + seededUnit(seed, i * 7 + 2) * PRECIP_BOX_H;
      this.precipZ[i] = (seededUnit(seed, i * 7 + 3) - 0.5) * PRECIP_BOX_D;
      this.precipPhase[i] = seededUnit(seed, i * 7 + 4) * Math.PI * 2;
      this.precipSpeed[i] = seededUnit(seed, i * 7 + 5);
    }
  }

  private recomputeTargetAtmosphere(): void {
    const biome = BIOME_SKY_PALETTES[this.biomeId] ?? BIOME_SKY_PALETTES['french-countryside'];
    const profile = WEATHER_PROFILES[this.weather.preset] ?? WEATHER_PROFILES['partly-cloudy'];
    const overcastProfile = WEATHER_PROFILES.overcast;

    const coverT = clamp(this.weather.cloudCoverPct / 100, 0, 1);
    const cloudCoverage = clamp(
      profile.minCloudCoverage + (profile.maxCloudCoverage - profile.minCloudCoverage) * coverT,
      0,
      1
    );

    // Within partly-cloudy, continuously align sky color, direct sun, and ambient fill with cloudCoverPct
    const partlyCloudShift =
      this.weather.preset === 'partly-cloudy' ? clamp((coverT - 0.35) / 0.55, -0.35, 0.55) : 0;
    const overcastBlend = Math.max(0, partlyCloudShift) * 0.55;
    const sunBoost = Math.max(0, -partlyCloudShift) * 0.25;

    const wMix = clamp(1 - profile.biomeRetention + overcastBlend * 0.55, 0, 1);

    this.tmpColorA.set(biome.zenith);
    this.tmpColorB.set(profile.zenithOverride);
    this.targetAtmo.zenithColor.copy(this.tmpColorA).lerp(this.tmpColorB, wMix);
    if (overcastBlend > 0.001) {
      this.tmpColorB.set(overcastProfile.zenithOverride);
      this.targetAtmo.zenithColor.lerp(this.tmpColorB, overcastBlend);
    }

    this.tmpColorA.set(biome.mid);
    this.tmpColorB.set(profile.midOverride);
    this.targetAtmo.midSkyColor.copy(this.tmpColorA).lerp(this.tmpColorB, wMix);
    if (overcastBlend > 0.001) {
      this.tmpColorB.set(overcastProfile.midOverride);
      this.targetAtmo.midSkyColor.lerp(this.tmpColorB, overcastBlend);
    }

    this.tmpColorA.set(biome.horizon);
    this.tmpColorB.set(profile.horizonOverride);
    this.targetAtmo.horizonColor.copy(this.tmpColorA).lerp(this.tmpColorB, wMix);
    if (overcastBlend > 0.001) {
      this.tmpColorB.set(overcastProfile.horizonOverride);
      this.targetAtmo.horizonColor.lerp(this.tmpColorB, overcastBlend);
    }

    this.tmpColorA.set(biome.ground);
    this.tmpColorB.set(profile.groundOverride);
    this.targetAtmo.groundColor.copy(this.tmpColorA).lerp(this.tmpColorB, wMix);

    this.tmpColorA.set(biome.sun);
    this.tmpColorB.set(profile.sunColorOverride);
    this.targetAtmo.sunColor
      .copy(this.tmpColorA)
      .lerp(this.tmpColorB, clamp(profile.sunColorMix + overcastBlend * 0.4, 0, 1));

    // Hemisphere sky bounce matches bright mid-to-horizon sky; lifted ground bounce prevents black silhouettes
    this.targetAtmo.hemiSkyColor
      .copy(this.targetAtmo.midSkyColor)
      .lerp(this.targetAtmo.horizonColor, 0.45);
    this.tmpColorA.set(biome.hemiGround);
    this.tmpColorB.set('#c4ceb8');
    this.targetAtmo.hemiGroundColor
      .copy(this.tmpColorA)
      .lerp(this.tmpColorB, 0.42 + cloudCoverage * 0.16);

    // Opposite-axis soft sky-scatter fill light keeps backlit riders and trees legible in all weather
    this.targetAtmo.fillColor
      .copy(this.targetAtmo.horizonColor)
      .lerp(this.targetAtmo.sunColor, 0.22 * (1 - cloudCoverage));

    this.targetAtmo.cloudDeckColor.set(profile.cloudDeckColor);
    this.targetAtmo.cloudShadowColor.set(profile.cloudShadowColor);
    if (overcastBlend > 0.001) {
      this.tmpColorB.set(overcastProfile.cloudDeckColor);
      this.targetAtmo.cloudDeckColor.lerp(this.tmpColorB, overcastBlend);
      this.tmpColorB.set(overcastProfile.cloudShadowColor);
      this.targetAtmo.cloudShadowColor.lerp(this.tmpColorB, overcastBlend);
    }
    this.targetAtmo.cloudCoverage = cloudCoverage;

    const baseSun = profile.sunIntensity;
    const baseHemi = profile.hemiIntensity;
    const baseFill = profile.fillIntensity;
    const ocSun = overcastProfile.sunIntensity;
    const ocHemi = overcastProfile.hemiIntensity;
    const ocFill = overcastProfile.fillIntensity;

    this.targetAtmo.sunIntensity =
      baseSun + (ocSun - baseSun) * overcastBlend + sunBoost * 0.34;
    this.targetAtmo.hemiIntensity =
      baseHemi + (ocHemi - baseHemi) * overcastBlend - sunBoost * 0.08;
    this.targetAtmo.fillIntensity =
      baseFill + (ocFill - baseFill) * overcastBlend - sunBoost * 0.06;

    const baseFogNear = profile.fogNear;
    const baseFogFar = profile.fogFar;
    const baseFogDensity = profile.fogDensity;
    const ocFogNear = overcastProfile.fogNear;
    const ocFogFar = overcastProfile.fogFar;
    const ocFogDensity = overcastProfile.fogDensity;

    this.targetAtmo.fogNear = baseFogNear + (ocFogNear - baseFogNear) * overcastBlend;
    this.targetAtmo.fogFar = baseFogFar + (ocFogFar - baseFogFar) * overcastBlend;
    this.targetAtmo.fogDensity = baseFogDensity + (ocFogDensity - baseFogDensity) * overcastBlend;
    this.targetAtmo.hazeDepthDensity = profile.hazeDepthDensity;
    const isDryAridBiome = this.biomeId === 'arid' || this.biomeId === 'desert';
    const isSunnyPreset =
      this.weather.preset === 'clear' || this.weather.preset === 'partly-cloudy';
    this.targetAtmo.valleyMistDensity =
      profile.valleyMistDensity * (isDryAridBiome && isSunnyPreset ? 0.32 : 1.0);
    this.targetAtmo.valleyFalloffM = profile.valleyFalloffM;
    this.targetAtmo.hazeDesatStrength = profile.hazeDesatStrength;
    this.targetAtmo.hazeMaxDepth = profile.hazeMaxDepth;
    this.targetAtmo.hazeMieStrength = profile.hazeMieStrength;
    this.targetAtmo.hazeStartDistM = profile.hazeStartDistM;
    this.targetAtmo.sunDiscIntensity = clamp(
      profile.sunDiscIntensity * (1 - overcastBlend * 0.7) + sunBoost * 0.14,
      0,
      1
    );
    this.targetAtmo.mieIntensity = clamp(
      profile.mieIntensity * (1 - overcastBlend * 0.55) + sunBoost * 0.12,
      0,
      1
    );

    // Light blue-tinted mountain aerial perspective for temperate/arid biomes vs warm dusty sand haze for desert
    const isTrueDesertSky = this.biomeId === 'desert';
    const isWarmAridBiome = isDryAridBiome || this.biomeId === 'tuscany';
    if (isTrueDesertSky) {
      this.tmpColorA.set('#d7c5aa');
      this.targetAtmo.hazeMidColor
        .copy(this.targetAtmo.horizonColor)
        .lerp(this.tmpColorA, 0.36 * (0.45 + 0.55 * profile.biomeRetention));
      this.targetAtmo.hazeMidColor.lerp(this.targetAtmo.horizonColor, wMix * 0.45);

      this.tmpColorB.set('#e2d2b9');
      this.targetAtmo.hazeHorizonColor
        .copy(this.targetAtmo.horizonColor)
        .lerp(this.tmpColorB, 0.24 + 0.16 * profile.mieIntensity);

      this.tmpColorA.set('#deceb5');
      this.targetAtmo.valleyMistColor
        .copy(this.targetAtmo.horizonColor)
        .lerp(this.tmpColorA, 0.42 * (0.45 + 0.55 * profile.biomeRetention));
    } else {
      this.tmpColorA.set(isWarmAridBiome ? '#7aaed9' : '#6ca2de');
      this.targetAtmo.hazeMidColor
        .copy(this.targetAtmo.midSkyColor)
        .lerp(this.targetAtmo.horizonColor, isWarmAridBiome ? 0.46 : 0.38)
        .lerp(this.tmpColorA, 0.34 * profile.biomeRetention);
      this.targetAtmo.hazeMidColor.lerp(this.targetAtmo.horizonColor, wMix * 0.45);

      // Match the sky dome's crisp blue horizon color without white wash
      this.tmpColorB.set('#c8e4fb');
      this.targetAtmo.hazeHorizonColor
        .copy(this.targetAtmo.horizonColor)
        .lerp(this.tmpColorB, 0.04 * profile.mieIntensity);

      // Low-lying valley mist: clean light sky-blue mist (never chalk-white wash in sunny weather)
      this.tmpColorA.set(isWarmAridBiome ? '#c4ddf2' : '#bdddf7');
      this.targetAtmo.valleyMistColor
        .copy(this.targetAtmo.horizonColor)
        .lerp(this.tmpColorA, 0.30 * (0.45 + 0.55 * profile.biomeRetention));
    }
  }

  private snapToTargetAtmosphere(): void {
    copyInternalAtmosphere(this.currentAtmo, this.targetAtmo);
    this.syncUniformsAndResolved();
  }

  private blendCurrentTowardTarget(alpha: number): void {
    const cur = this.currentAtmo;
    const tgt = this.targetAtmo;

    cur.zenithColor.lerp(tgt.zenithColor, alpha);
    cur.midSkyColor.lerp(tgt.midSkyColor, alpha);
    cur.horizonColor.lerp(tgt.horizonColor, alpha);
    cur.groundColor.lerp(tgt.groundColor, alpha);
    cur.sunColor.lerp(tgt.sunColor, alpha);
    cur.hemiSkyColor.lerp(tgt.hemiSkyColor, alpha);
    cur.hemiGroundColor.lerp(tgt.hemiGroundColor, alpha);
    cur.fillColor.lerp(tgt.fillColor, alpha);
    cur.hazeMidColor.lerp(tgt.hazeMidColor, alpha);
    cur.hazeHorizonColor.lerp(tgt.hazeHorizonColor, alpha);
    cur.valleyMistColor.lerp(tgt.valleyMistColor, alpha);
    cur.cloudDeckColor.lerp(tgt.cloudDeckColor, alpha);
    cur.cloudShadowColor.lerp(tgt.cloudShadowColor, alpha);

    cur.cloudCoverage += (tgt.cloudCoverage - cur.cloudCoverage) * alpha;
    cur.sunIntensity += (tgt.sunIntensity - cur.sunIntensity) * alpha;
    cur.hemiIntensity += (tgt.hemiIntensity - cur.hemiIntensity) * alpha;
    cur.fillIntensity += (tgt.fillIntensity - cur.fillIntensity) * alpha;
    cur.fogNear += (tgt.fogNear - cur.fogNear) * alpha;
    cur.fogFar += (tgt.fogFar - cur.fogFar) * alpha;
    cur.fogDensity += (tgt.fogDensity - cur.fogDensity) * alpha;
    cur.hazeDepthDensity += (tgt.hazeDepthDensity - cur.hazeDepthDensity) * alpha;
    cur.valleyMistDensity += (tgt.valleyMistDensity - cur.valleyMistDensity) * alpha;
    cur.valleyFalloffM += (tgt.valleyFalloffM - cur.valleyFalloffM) * alpha;
    cur.hazeDesatStrength += (tgt.hazeDesatStrength - cur.hazeDesatStrength) * alpha;
    cur.hazeMaxDepth += (tgt.hazeMaxDepth - cur.hazeMaxDepth) * alpha;
    cur.hazeMieStrength += (tgt.hazeMieStrength - cur.hazeMieStrength) * alpha;
    cur.hazeStartDistM += (tgt.hazeStartDistM - cur.hazeStartDistM) * alpha;
    cur.sunDiscIntensity += (tgt.sunDiscIntensity - cur.sunDiscIntensity) * alpha;
    cur.mieIntensity += (tgt.mieIntensity - cur.mieIntensity) * alpha;
  }

  private syncUniformsAndResolved(): void {
    const cur = this.currentAtmo;
    const u = this.skyMat.uniforms;

    (u.uZenithColor.value as THREE.Color).copy(cur.zenithColor);
    (u.uMidSkyColor.value as THREE.Color).copy(cur.midSkyColor);
    (u.uHorizonColor.value as THREE.Color).copy(cur.horizonColor);
    (u.uGroundColor.value as THREE.Color).copy(cur.groundColor);
    (u.uSunColor.value as THREE.Color).copy(cur.sunColor);
    u.uSunDiscIntensity.value = cur.sunDiscIntensity;
    u.uMieIntensity.value = cur.mieIntensity;
    u.uCloudCover.value = cur.cloudCoverage;
    (u.uCloudDeckColor.value as THREE.Color).copy(cur.cloudDeckColor);
    (u.uCloudShadowColor.value as THREE.Color).copy(cur.cloudShadowColor);

    this.resolvedAtmo.horizonColor.copy(cur.horizonColor);
    this.resolvedAtmo.fogNear = cur.fogNear;
    this.resolvedAtmo.fogFar = cur.fogFar;
    this.resolvedAtmo.fogDensity = cur.fogDensity;
    this.resolvedAtmo.sunColor.copy(cur.sunColor);
    this.resolvedAtmo.sunIntensity = cur.sunIntensity;
    this.resolvedAtmo.sunDirection.copy(DEFAULT_SUN_DIR);
    this.resolvedAtmo.hemiSkyColor.copy(cur.hemiSkyColor);
    this.resolvedAtmo.hemiGroundColor.copy(cur.hemiGroundColor);
    this.resolvedAtmo.hemiIntensity = cur.hemiIntensity;
    this.resolvedAtmo.fillColor.copy(cur.fillColor);
    this.resolvedAtmo.fillIntensity = cur.fillIntensity;
    this.resolvedAtmo.cloudCoverage = cur.cloudCoverage;
    this.resolvedAtmo.hazeMidColor.copy(cur.hazeMidColor);
    this.resolvedAtmo.hazeHorizonColor.copy(cur.hazeHorizonColor);
    this.resolvedAtmo.valleyMistColor.copy(cur.valleyMistColor);
    this.resolvedAtmo.hazeDepthDensity = cur.hazeDepthDensity;
    this.resolvedAtmo.valleyMistDensity = cur.valleyMistDensity;
    this.resolvedAtmo.valleyFalloffM = cur.valleyFalloffM;
    this.resolvedAtmo.hazeDesatStrength = cur.hazeDesatStrength;
    this.resolvedAtmo.hazeMaxDepth = cur.hazeMaxDepth;
    this.resolvedAtmo.hazeMieStrength = cur.hazeMieStrength;
    this.resolvedAtmo.hazeStartDistM = cur.hazeStartDistM;
  }
}
