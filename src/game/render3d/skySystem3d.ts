/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { RouteTheme, SceneryBiomeId } from '../types.ts';
import { normalizeSceneryPresetId } from '../scenerySelector.ts';
import type { Render3DStylePreset } from './roadMeshBuilder.ts';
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

// Render sky dome well inside [camera.near, camera.far] with depthTest/depthWrite disabled
// and renderOrder = -1000 so it can never be frustum-clipped and never occludes distant terrain
const SKY_DOME_RADIUS_M = 1000;
const CLOUD_POOL_COUNT = 180;
const CLOUD_WRAP_SPAN_M = 9600;
const CLOUD_HALF_SPAN_M = CLOUD_WRAP_SPAN_M * 0.5;
const CLOUD_MIN_ALT_M = 700;
const CLOUD_MAX_ALT_M = 1320;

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
    zenith: '#144cb4',
    mid: '#3b84df',
    horizon: '#94c7f2',
    ground: '#7fa4c2',
    sun: '#fff8e6',
    hemiGround: '#6e9462',
  },
  mediterranean: {
    zenith: '#1248b0',
    mid: '#3680de',
    horizon: '#90c4f0',
    ground: '#7ea2bf',
    sun: '#fff3d4',
    hemiGround: '#829558',
  },
  tuscany: {
    zenith: '#1850b4',
    mid: '#4288de',
    horizon: '#9ccaf0',
    ground: '#95aebf',
    sun: '#ffefc4',
    hemiGround: '#989458',
  },
  arid: {
    zenith: '#1249b0',
    mid: '#3b84de',
    horizon: '#98c7ee',
    ground: '#9eb2c4',
    sun: '#ffebc0',
    hemiGround: '#af9964',
  },
  desert: {
    zenith: '#144aad',
    mid: '#4289dd',
    horizon: '#a0cbe9',
    ground: '#a6b5c2',
    sun: '#ffe6b0',
    hemiGround: '#bd9a66',
  },
  'northern-classics': {
    zenith: '#1c53aa',
    mid: '#4a86d6',
    horizon: '#99c4ea',
    ground: '#83a0b8',
    sun: '#fff5df',
    hemiGround: '#64855a',
  },
  nordic: {
    zenith: '#174ca4',
    mid: '#4280d2',
    horizon: '#92c0e8',
    ground: '#7c9cb8',
    sun: '#f8f6e8',
    hemiGround: '#5c7c5c',
  },
  'french-countryside': {
    zenith: '#164eb4',
    mid: '#3f86dd',
    horizon: '#95c6ef',
    ground: '#81a4be',
    sun: '#fff5db',
    hemiGround: '#6c925a',
  },
  'east-asia': {
    zenith: '#154db2',
    mid: '#3d84dc',
    horizon: '#94c5ee',
    ground: '#7ea2bd',
    sun: '#fff4dc',
    hemiGround: '#678e5c',
  },
  city: {
    zenith: '#1a51af',
    mid: '#4687d8',
    horizon: '#99c6ec',
    ground: '#84a2ba',
    sun: '#fff5df',
    hemiGround: '#73856e',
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
  sunIntensityGC: number;
  sunIntensityN64: number;
  hemiIntensityGC: number;
  hemiIntensityN64: number;
  fillIntensityGC: number;
  fillIntensityN64: number;
  fogNearGC: number;
  fogFarGC: number;
  fogNearN64: number;
  fogFarN64: number;
  fogDensityGC: number;
  fogDensityN64: number;
  hazeDepthDensityGC: number;
  hazeDepthDensityN64: number;
  valleyMistDensity: number;
  valleyFalloffM: number;
  hazeDesatStrength: number;
  hazeMaxDepth: number;
  hazeMieStrength: number;
  hazeStartDistM: number;
  sunDiscIntensity: number;
  mieIntensity: number;
  cloudTint: string;
  cloudEmissive: string;
  cloudEmissiveIntensity: number;
  cloudDeckColor: string;
  cloudShadowColor: string;
  minCloudCoverage: number;
  maxCloudCoverage: number;
  cloudBreadthScale: number;
  minClouds: number;
  maxClouds: number;
}

const WEATHER_PROFILES: Record<WeatherPresetId, WeatherAtmosphereProfile> = {
  clear: {
    zenithOverride: '#134ab4',
    midOverride: '#3c84df',
    horizonOverride: '#94c7f2',
    groundOverride: '#82a5c2',
    biomeRetention: 1.0,
    sunColorOverride: '#fff8e6',
    sunColorMix: 0.0,
    sunIntensityGC: 2.68,
    sunIntensityN64: 2.38,
    hemiIntensityGC: 1.56,
    hemiIntensityN64: 1.42,
    fillIntensityGC: 0.50,
    fillIntensityN64: 0.44,
    fogNearGC: 1200,
    fogFarGC: 24500,
    fogNearN64: 1000,
    fogFarN64: 20500,
    fogDensityGC: 0.000100,
    fogDensityN64: 0.000120,
    hazeDepthDensityGC: 0.000016,
    hazeDepthDensityN64: 0.000022,
    valleyMistDensity: 0.000042,
    valleyFalloffM: 260,
    hazeDesatStrength: 0.34,
    hazeMaxDepth: 0.72,
    hazeMieStrength: 0.12,
    hazeStartDistM: 920,
    sunDiscIntensity: 1.0,
    mieIntensity: 0.92,
    cloudTint: '#ffffff',
    cloudEmissive: '#f1f6fc',
    cloudEmissiveIntensity: 0.68,
    cloudDeckColor: '#ffffff',
    cloudShadowColor: '#d9e7f5',
    minCloudCoverage: 0.0,
    maxCloudCoverage: 0.08,
    cloudBreadthScale: 0.78,
    minClouds: 0,
    maxClouds: 6,
  },
  'partly-cloudy': {
    zenithOverride: '#1b55ba',
    midOverride: '#478ce0',
    horizonOverride: '#a4cef0',
    groundOverride: '#8aa9c4',
    biomeRetention: 0.92,
    sunColorOverride: '#fff6e2',
    sunColorMix: 0.05,
    sunIntensityGC: 2.34,
    sunIntensityN64: 2.08,
    hemiIntensityGC: 1.66,
    hemiIntensityN64: 1.50,
    fillIntensityGC: 0.58,
    fillIntensityN64: 0.50,
    fogNearGC: 1050,
    fogFarGC: 21500,
    fogNearN64: 880,
    fogFarN64: 18000,
    fogDensityGC: 0.000116,
    fogDensityN64: 0.000138,
    hazeDepthDensityGC: 0.000020,
    hazeDepthDensityN64: 0.000026,
    valleyMistDensity: 0.000056,
    valleyFalloffM: 300,
    hazeDesatStrength: 0.42,
    hazeMaxDepth: 0.78,
    hazeMieStrength: 0.11,
    hazeStartDistM: 840,
    sunDiscIntensity: 0.88,
    mieIntensity: 0.84,
    cloudTint: '#ffffff',
    cloudEmissive: '#eaf1fa',
    cloudEmissiveIntensity: 0.64,
    cloudDeckColor: '#f7faff',
    cloudShadowColor: '#cbd8e8',
    minCloudCoverage: 0.16,
    maxCloudCoverage: 0.56,
    cloudBreadthScale: 0.96,
    minClouds: 10,
    maxClouds: 44,
  },
  overcast: {
    zenithOverride: '#8899ae',
    midOverride: '#a9b8c7',
    horizonOverride: '#d4dee6',
    groundOverride: '#aab6c2',
    biomeRetention: 0.16,
    sunColorOverride: '#edf2f8',
    sunColorMix: 0.78,
    sunIntensityGC: 1.08,
    sunIntensityN64: 0.96,
    hemiIntensityGC: 2.06,
    hemiIntensityN64: 1.88,
    fillIntensityGC: 0.78,
    fillIntensityN64: 0.70,
    fogNearGC: 820,
    fogFarGC: 15500,
    fogNearN64: 680,
    fogFarN64: 13000,
    fogDensityGC: 0.000165,
    fogDensityN64: 0.000196,
    hazeDepthDensityGC: 0.000034,
    hazeDepthDensityN64: 0.000044,
    valleyMistDensity: 0.000095,
    valleyFalloffM: 380,
    hazeDesatStrength: 0.58,
    hazeMaxDepth: 0.86,
    hazeMieStrength: 0.04,
    hazeStartDistM: 680,
    sunDiscIntensity: 0.06,
    mieIntensity: 0.22,
    cloudTint: '#e2e8ef',
    cloudEmissive: '#c4ceda',
    cloudEmissiveIntensity: 0.60,
    cloudDeckColor: '#dce3eb',
    cloudShadowColor: '#98a6b6',
    minCloudCoverage: 0.78,
    maxCloudCoverage: 0.96,
    cloudBreadthScale: 1.95,
    minClouds: 132,
    maxClouds: 180,
  },
  misty: {
    zenithOverride: '#8fa8be',
    midOverride: '#b4c7d6',
    horizonOverride: '#dce6ee',
    groundOverride: '#b5c4d0',
    biomeRetention: 0.22,
    sunColorOverride: '#f4f6f2',
    sunColorMix: 0.62,
    sunIntensityGC: 1.32,
    sunIntensityN64: 1.18,
    hemiIntensityGC: 1.96,
    hemiIntensityN64: 1.78,
    fillIntensityGC: 0.74,
    fillIntensityN64: 0.66,
    fogNearGC: 420,
    fogFarGC: 6600,
    fogNearN64: 350,
    fogFarN64: 5500,
    fogDensityGC: 0.000400,
    fogDensityN64: 0.000475,
    hazeDepthDensityGC: 0.000130,
    hazeDepthDensityN64: 0.000165,
    valleyMistDensity: 0.000280,
    valleyFalloffM: 520,
    hazeDesatStrength: 0.68,
    hazeMaxDepth: 0.92,
    hazeMieStrength: 0.08,
    hazeStartDistM: 320,
    sunDiscIntensity: 0.20,
    mieIntensity: 0.44,
    cloudTint: '#e9eff5',
    cloudEmissive: '#ccd7e2',
    cloudEmissiveIntensity: 0.62,
    cloudDeckColor: '#e4ecf2',
    cloudShadowColor: '#b0c0cf',
    minCloudCoverage: 0.62,
    maxCloudCoverage: 0.86,
    cloudBreadthScale: 1.65,
    minClouds: 92,
    maxClouds: 146,
  },
  rain: {
    zenithOverride: '#657689',
    midOverride: '#8293a5',
    horizonOverride: '#b0becb',
    groundOverride: '#8796a6',
    biomeRetention: 0.08,
    sunColorOverride: '#d9e3ee',
    sunColorMix: 0.88,
    sunIntensityGC: 0.74,
    sunIntensityN64: 0.66,
    hemiIntensityGC: 1.68,
    hemiIntensityN64: 1.52,
    fillIntensityGC: 0.62,
    fillIntensityN64: 0.56,
    fogNearGC: 600,
    fogFarGC: 10800,
    fogNearN64: 500,
    fogFarN64: 9000,
    fogDensityGC: 0.000240,
    fogDensityN64: 0.000285,
    hazeDepthDensityGC: 0.000075,
    hazeDepthDensityN64: 0.000098,
    valleyMistDensity: 0.000165,
    valleyFalloffM: 460,
    hazeDesatStrength: 0.70,
    hazeMaxDepth: 0.90,
    hazeMieStrength: 0.01,
    hazeStartDistM: 420,
    sunDiscIntensity: 0.0,
    mieIntensity: 0.05,
    cloudTint: '#b4bfcc',
    cloudEmissive: '#8f9cab',
    cloudEmissiveIntensity: 0.52,
    cloudDeckColor: '#a6b3c1',
    cloudShadowColor: '#697888',
    minCloudCoverage: 0.90,
    maxCloudCoverage: 1.0,
    cloudBreadthScale: 2.15,
    minClouds: 152,
    maxClouds: 180,
  },
  snow: {
    zenithOverride: '#96a9be',
    midOverride: '#bac9d8',
    horizonOverride: '#e0e9f1',
    groundOverride: '#bac8d5',
    biomeRetention: 0.12,
    sunColorOverride: '#f4f8fc',
    sunColorMix: 0.80,
    sunIntensityGC: 1.24,
    sunIntensityN64: 1.12,
    hemiIntensityGC: 2.16,
    hemiIntensityN64: 1.96,
    fillIntensityGC: 0.82,
    fillIntensityN64: 0.74,
    fogNearGC: 520,
    fogFarGC: 9000,
    fogNearN64: 440,
    fogFarN64: 7500,
    fogDensityGC: 0.000290,
    fogDensityN64: 0.000345,
    hazeDepthDensityGC: 0.000105,
    hazeDepthDensityN64: 0.000138,
    valleyMistDensity: 0.000220,
    valleyFalloffM: 500,
    hazeDesatStrength: 0.66,
    hazeMaxDepth: 0.90,
    hazeMieStrength: 0.04,
    hazeStartDistM: 360,
    sunDiscIntensity: 0.08,
    mieIntensity: 0.18,
    cloudTint: '#e8eff6',
    cloudEmissive: '#ccd6e2',
    cloudEmissiveIntensity: 0.64,
    cloudDeckColor: '#e5edf4',
    cloudShadowColor: '#abb9c8',
    minCloudCoverage: 0.84,
    maxCloudCoverage: 0.98,
    cloudBreadthScale: 2.02,
    minClouds: 142,
    maxClouds: 180,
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
uniform float uBandingSteps;
uniform float uCloudCover;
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
  float amp = 0.54;
  for (int i = 0; i < 3; i++) {
    v += amp * skyNoise(p);
    p = p * 2.07 + vec2(17.3, 9.1);
    amp *= 0.48;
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

  // Cohesive procedural cloud canopy aligned with uCloudCover (0..0.14 = spotless blue sky, 1 = full overcast/storm deck)
  if (h > 0.018 && uCloudCover > 0.14) {
    vec2 domeUv = dir.xz / (h + 0.20) * 1.28 + uCloudDrift;
    float f1 = skyFbm(domeUv);
    float f2 = skyNoise(domeUv * 2.4 - uCloudDrift * 0.55);
    float pattern = f1 * 0.72 + f2 * 0.28;

    float coverNorm = smoothstep(0.14, 0.98, uCloudCover);
    // Keep light scattered clouds cleanly above the horizon band; let dense overcast/storm decks fill low
    float horizonFade = smoothstep(mix(0.058, 0.018, coverNorm), mix(0.175, 0.095, coverNorm), h);

    // High-altitude wispy sunlit clouds thickening smoothly into a full textured overcast ceiling
    float threshold = mix(0.68, 0.10, coverNorm);
    float cloudMask = smoothstep(threshold, threshold + 0.28, pattern);
    float blanketFloor = smoothstep(0.62, 0.95, uCloudCover) * 0.74;
    float deckAlpha = clamp(max(cloudMask * mix(0.36, 0.96, coverNorm), blanketFloor), 0.0, 0.96) * horizonFade;

    // Subtle sunlit silver breaks & darker cloud bellies for natural atmospheric depth
    float bellyShade = smoothstep(0.24, 0.78, pattern);
    vec3 cloudCol = mix(uCloudDeckColor, uCloudShadowColor, bellyShade * (0.42 + 0.45 * coverNorm));
    float sunBreak = pow(sunDot, 3.0) * (1.0 - coverNorm * 0.78) * 0.14;
    cloudCol += uSunColor * sunBreak;

    sky = mix(sky, cloudCol, deckAlpha);
  }

  // Subtle retro N64 5-bit/6-bit sky gradient color banding when enabled
  if (uBandingSteps > 0.5) {
    vec3 perc = sqrt(max(sky, vec3(0.0)));
    perc = floor(perc * uBandingSteps + 0.5) / uBandingSteps;
    sky = perc * perc;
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

/**
 * Builds a single charming N64/GameCube multi-puff low-poly cloud BufferGeometry
 * (5 flattened icosahedron puffs with a flat cloud base and vertex-shaded sunlit top / cool underside).
 */
function buildLowPolyCloudGeometry(): THREE.BufferGeometry {
  const puffs: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number }> = [
    { x: 0.0, y: 0.18, z: 0.0, sx: 1.25, sy: 0.85, sz: 0.95 },
    { x: -1.05, y: 0.0, z: 0.14, sx: 0.92, sy: 0.62, sz: 0.80 },
    { x: 1.08, y: 0.04, z: -0.08, sx: 0.96, sy: 0.66, sz: 0.84 },
    { x: -0.45, y: 0.05, z: -0.62, sx: 0.78, sy: 0.56, sz: 0.72 },
    { x: 0.52, y: -0.02, z: 0.60, sx: 0.82, sy: 0.52, sz: 0.74 },
  ];

  const basePuff = new THREE.IcosahedronGeometry(1, 1);
  const baseNonIndexed = basePuff.index ? basePuff.toNonIndexed() : basePuff;
  const basePos = baseNonIndexed.getAttribute('position');
  const vertsPerPuff = basePos.count;
  const totalVerts = vertsPerPuff * puffs.length;

  const positions = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);

  const topCol = new THREE.Color('#ffffff');
  const midCol = new THREE.Color('#f4f8fd');
  const botCol = new THREE.Color('#cfdcec');
  const tmpCol = new THREE.Color();

  let cursor = 0;
  for (let p = 0; p < puffs.length; p++) {
    const puff = puffs[p];
    for (let i = 0; i < vertsPerPuff; i++) {
      const lx = basePos.getX(i) * puff.sx + puff.x;
      let ly = basePos.getY(i) * puff.sy + puff.y;
      const lz = basePos.getZ(i) * puff.sz + puff.z;

      // Gently flatten cloud base so clouds sit on an authentic flat atmospheric condensation level
      if (ly < -0.18) {
        ly = -0.18 + (ly + 0.18) * 0.25;
      }

      const o = cursor * 3;
      positions[o] = lx;
      positions[o + 1] = ly;
      positions[o + 2] = lz;

      // Vertical sunlit-top to cool-periwinkle-base vertex shading
      const hNorm = clamp((ly + 0.32) / 1.32, 0, 1);
      if (hNorm < 0.45) {
        tmpCol.copy(botCol).lerp(midCol, hNorm / 0.45);
      } else {
        tmpCol.copy(midCol).lerp(topCol, (hNorm - 0.45) / 0.55);
      }
      colors[o] = tmpCol.r;
      colors[o + 1] = tmpCol.g;
      colors[o + 2] = tmpCol.b;
      cursor++;
    }
  }

  basePuff.dispose();
  if (baseNonIndexed !== basePuff) {
    baseNonIndexed.dispose();
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return geom;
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
  cloudTint: THREE.Color;
  cloudEmissive: THREE.Color;
  cloudDeckColor: THREE.Color;
  cloudShadowColor: THREE.Color;
  cloudEmissiveIntensity: number;
  cloudBreadthScale: number;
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
    cloudTint: new THREE.Color('#ffffff'),
    cloudEmissive: new THREE.Color('#eaf1fa'),
    cloudDeckColor: new THREE.Color('#f7faff'),
    cloudShadowColor: new THREE.Color('#cbd8e8'),
    cloudEmissiveIntensity: 0.62,
    cloudBreadthScale: 1.12,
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
  dst.cloudTint.copy(src.cloudTint);
  dst.cloudEmissive.copy(src.cloudEmissive);
  dst.cloudDeckColor.copy(src.cloudDeckColor);
  dst.cloudShadowColor.copy(src.cloudShadowColor);
  dst.cloudEmissiveIntensity = src.cloudEmissiveIntensity;
  dst.cloudBreadthScale = src.cloudBreadthScale;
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
 * Vibrant N64 / GameCube 3D sky dome, drifting low-poly InstancedMesh clouds,
 * dynamic daytime weather atmosphere, and lightweight camera-centered rain/snow particles.
 */
export class SkySystem3D {
  public readonly root: THREE.Group;

  private readonly skyGeom: THREE.SphereGeometry;
  private readonly skyMat: THREE.ShaderMaterial;
  private readonly skyMesh: THREE.Mesh;

  private readonly cloudGeom: THREE.BufferGeometry;
  private readonly cloudMat: THREE.MeshLambertMaterial;
  private readonly cloudMesh: THREE.InstancedMesh;

  // Fixed cloud pool typed arrays (zero per-frame allocations)
  private readonly cloudBaseX = new Float32Array(CLOUD_POOL_COUNT);
  private readonly cloudBaseZ = new Float32Array(CLOUD_POOL_COUNT);
  private readonly cloudAltOffset = new Float32Array(CLOUD_POOL_COUNT);
  private readonly cloudScaleX = new Float32Array(CLOUD_POOL_COUNT);
  private readonly cloudScaleY = new Float32Array(CLOUD_POOL_COUNT);
  private readonly cloudScaleZ = new Float32Array(CLOUD_POOL_COUNT);
  private readonly cloudRotY = new Float32Array(CLOUD_POOL_COUNT);
  private readonly cloudSpeedMul = new Float32Array(CLOUD_POOL_COUNT);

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
  private stylePreset: Render3DStylePreset = 'gamecube';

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

  private targetCloudCount = 56;
  private currentCloudCount = 56;
  private driftElapsedSec = 0;
  private cloudBaselineY = 0;
  private hasInitCamera = false;
  private disposed = false;

  // Scratch objects (zero per-frame heap allocations)
  private readonly prevCamPos = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpColorA = new THREE.Color();
  private readonly tmpColorB = new THREE.Color();

  constructor() {
    installAtmosphericBeerLambertFogChunk();
    this.root = new THREE.Group();
    this.root.name = 'sky-system-3d-root';

    // 1. Procedural Sky Dome Shader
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
        uBandingSteps: { value: 0.0 },
        uCloudCover: { value: this.currentAtmo.cloudCoverage },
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

    // 2. Drifting Low-Poly 3D Clouds (InstancedMesh pool of 140)
    this.cloudGeom = buildLowPolyCloudGeometry();
    this.cloudMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      emissive: new THREE.Color('#dde7f5'),
      emissiveIntensity: 0.38,
      flatShading: false,
      fog: false,
    });
    this.cloudMesh = new THREE.InstancedMesh(this.cloudGeom, this.cloudMat, CLOUD_POOL_COUNT);
    this.cloudMesh.name = 'sky-clouds-3d';
    this.cloudMesh.frustumCulled = false;
    this.cloudMesh.count = this.currentCloudCount;
    this.initCloudPool();
    this.root.add(this.cloudMesh);

    // 3. Lightweight Weather Particles (Rain LineSegments & Snow Points)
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
      size: 0.28,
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

  public setStylePreset(preset: Render3DStylePreset): void {
    this.stylePreset = preset;
    const isN64 = preset === 'n64';

    this.skyMat.uniforms.uBandingSteps.value = isN64 ? 28.0 : 0.0;

    if (this.cloudMat.flatShading !== isN64) {
      this.cloudMat.flatShading = isN64;
      this.cloudMat.needsUpdate = true;
    }

    // Crisp retro square pixels in N64 snow vs soft radial flakes in GameCube
    const desiredSnowMap = isN64 ? null : this.snowTex;
    if (this.snowMat.map !== desiredSnowMap) {
      this.snowMat.map = desiredSnowMap;
      this.snowMat.size = isN64 ? 0.24 : 0.30;
      this.snowMat.needsUpdate = true;
    }

    this.recomputeTargetAtmosphere();
    this.snapToTargetAtmosphere();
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

    // 2. Smoothly track cloud baseline altitude without bobbing on local hills
    const jumped = !this.hasInitCamera || Math.abs(cameraPos.y - this.cloudBaselineY) > 160;
    if (jumped) {
      this.cloudBaselineY = cameraPos.y;
      this.prevCamPos.copy(cameraPos);
      this.hasInitCamera = true;
    } else {
      const altAlpha = 1 - Math.exp(-0.25 * safeDt);
      this.cloudBaselineY += (cameraPos.y - this.cloudBaselineY) * altAlpha;
    }

    // 3. Smoothly transition atmosphere colors, lighting, and fog toward target weather/biome
    const blendAlpha = 1 - Math.exp(-1.8 * safeDt);
    this.blendCurrentTowardTarget(blendAlpha);
    this.syncUniformsAndResolved();

    // 4. Drift & modulo-wrap low-poly 3D cloud deck around cameraPos
    const windSpeedMps = clamp(this.weather.windSpeedKmh, 2, 70) * 0.48;
    this.driftElapsedSec += safeDt * Math.max(2.0, windSpeedMps);
    (this.skyMat.uniforms.uCloudDrift.value as THREE.Vector2).set(
      this.driftElapsedSec * WIND_DIR_X * 0.00028,
      this.driftElapsedSec * WIND_DIR_Z * 0.00028
    );

    const activeCount = Math.round(this.currentCloudCount);
    this.cloudMesh.count = activeCount;
    const breadth = this.currentAtmo.cloudBreadthScale;

    for (let i = 0; i < activeCount; i++) {
      const travel = this.driftElapsedSec * this.cloudSpeedMul[i];
      const worldX = this.cloudBaseX[i] + travel * WIND_DIR_X;
      const worldZ = this.cloudBaseZ[i] + travel * WIND_DIR_Z;

      const relX = wrapSigned(worldX - cameraPos.x, CLOUD_WRAP_SPAN_M, CLOUD_HALF_SPAN_M);
      const relZ = wrapSigned(worldZ - cameraPos.z, CLOUD_WRAP_SPAN_M, CLOUD_HALF_SPAN_M);

      this.tmpPos.set(
        cameraPos.x + relX,
        this.cloudBaselineY + this.cloudAltOffset[i],
        cameraPos.z + relZ
      );
      this.tmpEuler.set(0, this.cloudRotY[i], 0);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.set(
        this.cloudScaleX[i] * breadth,
        this.cloudScaleY[i],
        this.cloudScaleZ[i] * breadth
      );
      this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.cloudMesh.setMatrixAt(i, this.tmpMat4);
    }
    this.cloudMesh.instanceMatrix.needsUpdate = true;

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
    this.cloudGeom.dispose();
    this.cloudMat.dispose();
    this.cloudMesh.dispose();

    this.rainGeom.dispose();
    this.rainMat.dispose();
    this.snowGeom.dispose();
    this.snowMat.dispose();
    if (this.snowTex) {
      this.snowTex.dispose();
    }
  }

  private initCloudPool(): void {
    const seed = 0x51a7c3d1;
    // Stratified jittered grid so clouds spread evenly across the sky without clumping
    const gridSide = Math.ceil(Math.sqrt(CLOUD_POOL_COUNT));
    const cellSpan = CLOUD_WRAP_SPAN_M / gridSide;

    for (let i = 0; i < CLOUD_POOL_COUNT; i++) {
      // Shuffle index deterministically so lower instance counts (e.g. 16 on 'clear') still span the whole sky evenly
      const slot = (i * 47 + 13) % CLOUD_POOL_COUNT;
      const gx = slot % gridSide;
      const gz = Math.floor(slot / gridSide);
      const jx = seededUnit(seed, i * 11 + 1);
      const jz = seededUnit(seed, i * 11 + 2);

      this.cloudBaseX[i] = -CLOUD_HALF_SPAN_M + (gx + jx) * cellSpan;
      this.cloudBaseZ[i] = -CLOUD_HALF_SPAN_M + (gz + jz) * cellSpan;
      this.cloudAltOffset[i] =
        CLOUD_MIN_ALT_M + seededUnit(seed, i * 11 + 3) * (CLOUD_MAX_ALT_M - CLOUD_MIN_ALT_M);

      const baseScale = 68 + seededUnit(seed, i * 11 + 4) * 94;
      this.cloudScaleX[i] = baseScale * (0.92 + seededUnit(seed, i * 11 + 5) * 0.50);
      this.cloudScaleY[i] = baseScale * (0.34 + seededUnit(seed, i * 11 + 6) * 0.22);
      this.cloudScaleZ[i] = baseScale * (0.76 + seededUnit(seed, i * 11 + 7) * 0.42);
      this.cloudRotY[i] = seededUnit(seed, i * 11 + 8) * Math.PI * 2;
      this.cloudSpeedMul[i] = 0.72 + seededUnit(seed, i * 11 + 9) * 0.56;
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
    const isN64 = this.stylePreset === 'n64';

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

    this.targetAtmo.cloudTint.set(profile.cloudTint);
    this.targetAtmo.cloudEmissive.set(profile.cloudEmissive);
    this.targetAtmo.cloudDeckColor.set(profile.cloudDeckColor);
    this.targetAtmo.cloudShadowColor.set(profile.cloudShadowColor);
    if (overcastBlend > 0.001) {
      this.tmpColorB.set(overcastProfile.cloudTint);
      this.targetAtmo.cloudTint.lerp(this.tmpColorB, overcastBlend);
      this.tmpColorB.set(overcastProfile.cloudDeckColor);
      this.targetAtmo.cloudDeckColor.lerp(this.tmpColorB, overcastBlend);
      this.tmpColorB.set(overcastProfile.cloudShadowColor);
      this.targetAtmo.cloudShadowColor.lerp(this.tmpColorB, overcastBlend);
    }
    this.targetAtmo.cloudEmissiveIntensity = profile.cloudEmissiveIntensity;
    this.targetAtmo.cloudCoverage = cloudCoverage;
    this.targetAtmo.cloudBreadthScale =
      profile.cloudBreadthScale * (0.90 + 0.24 * coverT + overcastBlend * 0.35);

    const baseSun = isN64 ? profile.sunIntensityN64 : profile.sunIntensityGC;
    const baseHemi = isN64 ? profile.hemiIntensityN64 : profile.hemiIntensityGC;
    const baseFill = isN64 ? profile.fillIntensityN64 : profile.fillIntensityGC;
    const ocSun = isN64 ? overcastProfile.sunIntensityN64 : overcastProfile.sunIntensityGC;
    const ocHemi = isN64 ? overcastProfile.hemiIntensityN64 : overcastProfile.hemiIntensityGC;
    const ocFill = isN64 ? overcastProfile.fillIntensityN64 : overcastProfile.fillIntensityGC;

    this.targetAtmo.sunIntensity =
      baseSun + (ocSun - baseSun) * overcastBlend + sunBoost * 0.34;
    this.targetAtmo.hemiIntensity =
      baseHemi + (ocHemi - baseHemi) * overcastBlend - sunBoost * 0.08;
    this.targetAtmo.fillIntensity =
      baseFill + (ocFill - baseFill) * overcastBlend - sunBoost * 0.06;

    const baseFogNear = isN64 ? profile.fogNearN64 : profile.fogNearGC;
    const baseFogFar = isN64 ? profile.fogFarN64 : profile.fogFarGC;
    const baseFogDensity = isN64 ? profile.fogDensityN64 : profile.fogDensityGC;
    const ocFogNear = isN64 ? overcastProfile.fogNearN64 : overcastProfile.fogNearGC;
    const ocFogFar = isN64 ? overcastProfile.fogFarN64 : overcastProfile.fogFarGC;
    const ocFogDensity = isN64 ? overcastProfile.fogDensityN64 : overcastProfile.fogDensityGC;

    this.targetAtmo.fogNear = baseFogNear + (ocFogNear - baseFogNear) * overcastBlend;
    this.targetAtmo.fogFar = baseFogFar + (ocFogFar - baseFogFar) * overcastBlend;
    this.targetAtmo.fogDensity = baseFogDensity + (ocFogDensity - baseFogDensity) * overcastBlend;
    this.targetAtmo.hazeDepthDensity = isN64
      ? profile.hazeDepthDensityN64
      : profile.hazeDepthDensityGC;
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

    // Light blue-tinted mountain aerial perspective derived dynamically from active biome & weather
    const isWarmAridBiome = isDryAridBiome || this.biomeId === 'tuscany';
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

    const scaledCount = Math.round(
      profile.minClouds + (profile.maxClouds - profile.minClouds) * coverT
    );
    this.targetCloudCount = clamp(scaledCount, 0, CLOUD_POOL_COUNT);
  }

  private snapToTargetAtmosphere(): void {
    copyInternalAtmosphere(this.currentAtmo, this.targetAtmo);
    this.currentCloudCount = this.targetCloudCount;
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
    cur.cloudTint.lerp(tgt.cloudTint, alpha);
    cur.cloudEmissive.lerp(tgt.cloudEmissive, alpha);
    cur.cloudDeckColor.lerp(tgt.cloudDeckColor, alpha);
    cur.cloudShadowColor.lerp(tgt.cloudShadowColor, alpha);

    cur.cloudEmissiveIntensity += (tgt.cloudEmissiveIntensity - cur.cloudEmissiveIntensity) * alpha;
    cur.cloudBreadthScale += (tgt.cloudBreadthScale - cur.cloudBreadthScale) * alpha;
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
    this.currentCloudCount += (this.targetCloudCount - this.currentCloudCount) * alpha;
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

    this.cloudMat.color.copy(cur.cloudTint);
    this.cloudMat.emissive.copy(cur.cloudEmissive);
    this.cloudMat.emissiveIntensity = cur.cloudEmissiveIntensity;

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
