/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Physical atmospheric sky dome (Rayleigh + Mie scattering), sky-driven PMREM
 * environment reflections, `AgXToneMapping` configuration, weather-synced 100 km
 * haze calibration, and light-space texel-snapped directional sun follow shadows
 * for World Engine V2.
 */

import * as THREE from 'three';
import type { GraphicsPresetTier } from '../game/render3d/graphicsPresets.ts';
import { getWorldEngineV2PresetConfig } from '../game/render3d/graphicsPresets.ts';
import type { DaytimeWeatherState, WeatherPresetId } from '../game/render3d/weatherService3d.ts';
import type { BiomePalette } from './BiomeAtlas.ts';

export const V2_SHADOW_FRUSTUM_HALF_EXTENT_M = 60.0; // 120m x 120m peloton follow shadow frustum
export const V2_SKY_DOME_RADIUS_M = 110000.0;

export const V2_HAZE_DENSITY_CLEAR = 0.000016;
export const V2_HAZE_DENSITY_PARTLY_CLOUDY = 0.000032;
export const V2_HAZE_DENSITY_OVERCAST = 0.000085;

/**
 * Maps daytime weather presets to calibrated 100 km exponential aerial perspective haze density.
 */
export function getV2HazeDensityForWeather(preset: WeatherPresetId): number {
  switch (preset) {
    case 'clear':
      return V2_HAZE_DENSITY_CLEAR;
    case 'partly-cloudy':
      return V2_HAZE_DENSITY_PARTLY_CLOUDY;
    case 'overcast':
    case 'misty':
    case 'rain':
    case 'snow':
      return V2_HAZE_DENSITY_OVERCAST;
  }
}

export interface V2AtmospherePresetParams {
  sunElevationDeg: number;
  sunAzimuthDeg: number;
  turbidity: number;
  rayleigh: number;
  mieCoefficient: number;
  mieDirectionalG: number;
  cloudOvercast: number;
  hazeDensity: number;
  exposure: number;
  sunIntensity: number;
  hemiIntensity: number;
  fillIntensity: number;
  sunColorHex: string;
  hemiSkyHex: string;
  hemiGroundHex: string;
  horizonTintHex: string;
  mieStrength: number;
  wetness01: number;
  envIntensity: number;
}

export function resolveV2AtmosphereParams(
  weather: Readonly<DaytimeWeatherState>,
  palette?: BiomePalette | null
): V2AtmospherePresetParams {
  const hazeDensity = getV2HazeDensityForWeather(weather.preset);
  const aridity = palette ? palette.aridity : 0.3;

  switch (weather.preset) {
    case 'clear':
      return {
        sunElevationDeg: 28,
        sunAzimuthDeg: 42,
        turbidity: 1.2 + aridity * 0.6,
        rayleigh: 3.0,
        mieCoefficient: 0.0022 + aridity * 0.001,
        mieDirectionalG: 0.86,
        cloudOvercast: 0.16,
        hazeDensity,
        exposure: 1.06,
        sunIntensity: 3.35,
        hemiIntensity: 0.60,
        fillIntensity: 0.16,
        sunColorHex: '#fff3d4',
        hemiSkyHex: '#5ca2eb',
        hemiGroundHex: '#3a4532',
        horizonTintHex: '#c8e2f8',
        mieStrength: 0.22,
        wetness01: 0.0,
        envIntensity: 0.40,
      };
    case 'partly-cloudy':
      return {
        sunElevationDeg: 29,
        sunAzimuthDeg: 46,
        turbidity: 1.9 + aridity * 0.7,
        rayleigh: 2.6,
        mieCoefficient: 0.0038,
        mieDirectionalG: 0.83,
        cloudOvercast: 0.34,
        hazeDensity,
        exposure: 1.04,
        sunIntensity: 2.95,
        hemiIntensity: 0.70,
        fillIntensity: 0.20,
        sunColorHex: '#fff4da',
        hemiSkyHex: '#63a6eb',
        hemiGroundHex: '#3f4a36',
        horizonTintHex: '#c4dff5',
        mieStrength: 0.19,
        wetness01: 0.0,
        envIntensity: 0.45,
      };
    case 'overcast':
      return {
        sunElevationDeg: 28,
        sunAzimuthDeg: 52,
        turbidity: 6.0,
        rayleigh: 1.15,
        mieCoefficient: 0.012,
        mieDirectionalG: 0.68,
        cloudOvercast: 0.78,
        hazeDensity,
        exposure: 0.98,
        sunIntensity: 1.25,
        hemiIntensity: 1.05,
        fillIntensity: 0.38,
        sunColorHex: '#e6ecf2',
        hemiSkyHex: '#aebcc8',
        hemiGroundHex: '#474d45',
        horizonTintHex: '#b7c4cf',
        mieStrength: 0.12,
        wetness01: 0.15,
        envIntensity: 0.58,
      };
    case 'misty':
      return {
        sunElevationDeg: 25,
        sunAzimuthDeg: 48,
        turbidity: 6.5,
        rayleigh: 1.25,
        mieCoefficient: 0.015,
        mieDirectionalG: 0.72,
        cloudOvercast: 0.64,
        hazeDensity,
        exposure: 0.99,
        sunIntensity: 1.45,
        hemiIntensity: 1.02,
        fillIntensity: 0.35,
        sunColorHex: '#edf1f5',
        hemiSkyHex: '#b6c6d4',
        hemiGroundHex: '#4a524a',
        horizonTintHex: '#c4d0da',
        mieStrength: 0.16,
        wetness01: 0.25,
        envIntensity: 0.55,
      };
    case 'rain':
      return {
        sunElevationDeg: 24,
        sunAzimuthDeg: 55,
        turbidity: 7.4,
        rayleigh: 0.95,
        mieCoefficient: 0.014,
        mieDirectionalG: 0.64,
        cloudOvercast: 0.88,
        hazeDensity,
        exposure: 0.96,
        sunIntensity: 0.95,
        hemiIntensity: 0.98,
        fillIntensity: 0.34,
        sunColorHex: '#d5dfe8',
        hemiSkyHex: '#99a8b6',
        hemiGroundHex: '#3f463f',
        horizonTintHex: '#a5b3bf',
        mieStrength: 0.08,
        wetness01: 0.85,
        envIntensity: 0.48,
      };
    case 'snow':
      return {
        sunElevationDeg: 22,
        sunAzimuthDeg: 50,
        turbidity: 5.5,
        rayleigh: 1.15,
        mieCoefficient: 0.012,
        mieDirectionalG: 0.70,
        cloudOvercast: 0.82,
        hazeDensity,
        exposure: 1.00,
        sunIntensity: 1.20,
        hemiIntensity: 1.15,
        fillIntensity: 0.42,
        sunColorHex: '#eef3f8',
        hemiSkyHex: '#c4d2df',
        hemiGroundHex: '#737c85',
        horizonTintHex: '#cdd8e2',
        mieStrength: 0.14,
        wetness01: 0.20,
        envIntensity: 0.58,
      };
  }
}

export interface TexelSnappedShadowResult {
  targetX: number;
  targetY: number;
  targetZ: number;
  lightX: number;
  lightY: number;
  lightZ: number;
  texelSizeM: number;
  lightSpaceU: number;
  lightSpaceV: number;
}

/**
 * Pure light-space texel snapping for a directional follow shadow camera.
 * Projects the focus point into the directional light's `(right, up, forward)` basis,
 * snaps `(u, v)` to exact shadow-texel increments `(2 * halfExtent) / mapSize`,
 * and reconstructs world-space `target` and `light` positions so shadows never shimmer.
 */
export function computeTexelSnappedShadowPosition(
  focusX: number,
  focusY: number,
  focusZ: number,
  sunDirX: number,
  sunDirY: number,
  sunDirZ: number,
  halfExtentM: number,
  shadowMapSize: number,
  lightDistanceM = 150.0
): TexelSnappedShadowResult {
  const safeMapSize = Math.max(128, Math.floor(shadowMapSize));
  const safeHalfExtent = Math.max(10, halfExtentM);
  const texelSizeM = (safeHalfExtent * 2) / safeMapSize;

  // Normalize sun direction (pointing from target toward the sun)
  const dirLen = Math.hypot(sunDirX, sunDirY, sunDirZ) || 1;
  const fx = sunDirX / dirLen;
  const fy = sunDirY / dirLen;
  const fz = sunDirZ / dirLen;

  // Light-space right = normalize(cross(WORLD_UP, sunDir))
  // WORLD_UP = (0, 1, 0) -> cross((0,1,0), (fx,fy,fz)) = (fz, 0, -fx)
  let rx = fz;
  let ry = 0;
  let rz = -fx;
  const rLen = Math.hypot(rx, ry, rz);
  if (rLen < 1e-5) {
    rx = 1;
    ry = 0;
    rz = 0;
  } else {
    rx /= rLen;
    rz /= rLen;
  }

  // Light-space up = cross(sunDir, right)
  const ux = fy * rz - fz * ry;
  const uy = fz * rx - fx * rz;
  const uz = fx * ry - fy * rx;

  // Project focus into light basis
  const uRaw = focusX * rx + focusY * ry + focusZ * rz;
  const vRaw = focusX * ux + focusY * uy + focusZ * uz;
  const wRaw = focusX * fx + focusY * fy + focusZ * fz;

  const uSnap = Math.round(uRaw / texelSizeM) * texelSizeM;
  const vSnap = Math.round(vRaw / texelSizeM) * texelSizeM;

  const targetX = rx * uSnap + ux * vSnap + fx * wRaw;
  const targetY = ry * uSnap + uy * vSnap + fy * wRaw;
  const targetZ = rz * uSnap + uz * vSnap + fz * wRaw;

  return {
    targetX,
    targetY,
    targetZ,
    lightX: targetX + fx * lightDistanceM,
    lightY: targetY + fy * lightDistanceM,
    lightZ: targetZ + fz * lightDistanceM,
    texelSizeM,
    lightSpaceU: uSnap,
    lightSpaceV: vSnap,
  };
}

/**
 * Computes a raking cross-light sun azimuth (degrees in Three.js spherical coordinates,
 * where 0° = +Z, 90° = +X) oriented `offsetDeg` (default 65°) off the dominant route travel
 * vector `(travelDirX, travelDirZ)` so distant peaks have strong sculptural relief from km 0.
 */
export function computeCrossLightSunAzimuthDeg(
  travelDirX: number,
  travelDirZ: number,
  offsetDeg = 65
): number {
  const len = Math.hypot(travelDirX, travelDirZ);
  if (!Number.isFinite(len) || len < 1e-4) {
    return 65;
  }
  const travelAzDeg = THREE.MathUtils.radToDeg(Math.atan2(travelDirX, travelDirZ));
  const raw = (travelAzDeg + offsetDeg) % 360;
  return raw < 0 ? raw + 360 : raw;
}

const PHYSICAL_SKY_VERT = /* glsl */ `
varying vec3 vWorldDir;
void main() {
  vWorldDir = normalize(position);
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
}
`;

/**
 * Physical Rayleigh + Mie sky scattering shader (Preetham/Hosek-inspired analytical phase)
 * with overcast cloud deck blending for wet Flanders classics and subtle horizon glow.
 */
function buildPhysicalSkyFrag(applyToneMapping: boolean): string {
  return /* glsl */ `
uniform vec3 uSunDir;
uniform float uTurbidity;
uniform float uRayleigh;
uniform float uMieCoefficient;
uniform float uMieDirectionalG;
uniform float uCloudOvercast;
uniform vec3 uHorizonTint;
uniform float uSkyIntensity;

varying vec3 vWorldDir;

const vec3 UP_AXIS = vec3(0.0, 1.0, 0.0);
const float PI_VAL = 3.14159265359;
const vec3 BETA_R_BASE = vec3(5.8e-3, 13.5e-3, 33.1e-3);

float skyHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float skyNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(skyHash(i), skyHash(i + vec2(1.0, 0.0)), u.x),
    mix(skyHash(i + vec2(0.0, 1.0)), skyHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float skyFbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    v += a * skyNoise(p);
    p = rot * p * 2.05 + vec2(13.1, 7.7);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec3 dir = normalize(vWorldDir);
  vec3 sunDir = normalize(uSunDir);

  float zenithCos = clamp(dir.y, 0.0, 1.0);
  float sunZenithCos = clamp(sunDir.y, 0.05, 1.0);
  float cosTheta = dot(dir, sunDir);

  // Optical air mass (Kasten & Young approximation)
  float elevDeg = degrees(asin(zenithCos));
  float airMass = 1.0 / (zenithCos + 0.15 * pow(max(0.1, elevDeg + 3.885), -1.253));
  float sunElevDeg = degrees(asin(sunZenithCos));
  float sunAirMass = 1.0 / (sunZenithCos + 0.15 * pow(max(0.1, sunElevDeg + 3.885), -1.253));

  vec3 betaR = BETA_R_BASE * uRayleigh;
  vec3 betaM = vec3(0.021) * uMieCoefficient * max(1.0, uTurbidity) * 18.0;

  // Rayleigh & Henyey-Greenstein Mie phase functions
  float phaseR = (3.0 / (16.0 * PI_VAL)) * (1.0 + cosTheta * cosTheta);
  float g = clamp(uMieDirectionalG, 0.0, 0.96);
  float g2 = g * g;
  float phaseM = (1.0 / (4.0 * PI_VAL)) * ((1.0 - g2) / pow(max(0.001, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));

  vec3 extView = exp(-(betaR + betaM) * airMass * 11.5);
  vec3 extSun = exp(-(betaR + betaM) * sunAirMass * 5.2);

  vec3 inScatter = ((betaR * phaseR + betaM * phaseM) / max(betaR + betaM, vec3(1e-4))) * (1.0 - extView) * extSun;

  // AgX-safe crisp azure daylight palette (Street View fair-weather blue sky + clean horizon)
  vec3 horizonLinear = vec3(0.56, 0.76, 0.94);
  vec3 midSkyLinear = vec3(0.11, 0.37, 0.78);
  vec3 zenithLinear = vec3(0.018, 0.135, 0.52);
  vec3 overcastHorizon = vec3(0.42, 0.48, 0.54);
  vec3 overcastZenith = vec3(0.24, 0.29, 0.35);

  float clearMix = 1.0 - smoothstep(0.38, 0.80, uCloudOvercast);
  vec3 targetHorizon = mix(overcastHorizon, mix(uHorizonTint * 0.86, horizonLinear, 0.68), clearMix);
  vec3 targetMid = mix(mix(overcastHorizon, overcastZenith, 0.45), midSkyLinear, clearMix);
  vec3 targetZenith = mix(overcastZenith, zenithLinear, clearMix);

  // Start cerulean blue low (right above treeline, ~2..14 deg) so chase cam sees rich azure sky
  vec3 clearSky = mix(targetHorizon, targetMid, smoothstep(0.012, 0.19, zenithCos));
  clearSky = mix(clearSky, targetZenith, smoothstep(0.15, 0.66, zenithCos));

  // Add restrained physical Rayleigh/Mie modulation so sun azimuth still warms sky naturally
  vec3 physTint = clamp(inScatter * 3.4 * uSkyIntensity, vec3(0.0), vec3(0.55));
  clearSky = mix(clearSky, clearSky * 0.74 + physTint, 0.24);

  // Subtle horizon glow strictly near 0 deg elevation
  vec3 horizonGlow = targetHorizon * (0.94 + 0.14 * pow(max(cosTheta, 0.0), 4.0));
  float horizonBand = pow(1.0 - zenithCos, 9.5);
  clearSky = mix(clearSky, horizonGlow, clamp(horizonBand * 0.44, 0.0, 0.68));

  // Crisp solar disc + controlled aureole when clear or partly cloudy
  float sunDisc = smoothstep(0.99935, 0.99985, cosTheta) * (1.0 - smoothstep(0.32, 0.78, uCloudOvercast));
  float sunHalo = pow(max(cosTheta, 0.0), 96.0) * 0.42 * (1.0 - smoothstep(0.30, 0.78, uCloudOvercast) * 0.8);
  clearSky += vec3(1.0, 0.94, 0.80) * (sunDisc * 6.5 + sunHalo);

  // Sculpted volumetric-style fair-weather cumulus puffs in clear/partly-cloudy + full decks in overcast
  if (dir.y > 0.02 && uCloudOvercast > 0.01) {
    float overcastBlend = smoothstep(0.45, 0.78, uCloudOvercast);
    vec2 cloudUv = dir.xz / (dir.y + 0.17) * mix(0.52, 0.64, overcastBlend);
    vec2 sunHoriz = normalize(sunDir.xz + vec2(0.0001));

    // Macro cumulus towers + fine billowing turret detail + single sun-offset sample for 3D self-shadowing
    float cMacro = skyFbm(cloudUv + vec2(2.4, -1.7));
    float cDetail = skyFbm(cloudUv * 2.45 + vec2(4.2, -3.1));
    float cSun = skyFbm(cloudUv + sunHoriz * 0.22 + vec2(2.4, -1.7));

    float rawCloud = cMacro * 0.68 + cDetail * 0.32;
    // Crisp billowy cumulus threshold on fair/partly-cloudy vs broad soft deck on overcast
    float threshLo = mix(0.54, 0.20, uCloudOvercast);
    float threshHi = mix(threshLo + 0.15, threshLo + 0.42, overcastBlend);
    float cloudDensity = smoothstep(threshLo, threshHi, rawCloud);

    // Stronger puff opacity on fair/partly-cloudy cumulus so bright white clouds pop against azure sky
    float horizonFade = smoothstep(0.02, 0.16, dir.y);
    float cloudStrength = mix(0.84, 0.94, smoothstep(0.12, 0.72, uCloudOvercast));
    float cloudAlpha = clamp(cloudDensity * horizonFade * cloudStrength, 0.0, 0.96);

    // Directional cumulus lighting: bright sunlit upper crowns vs cool blue-gray shaded bellies
    float sunSlope = clamp((rawCloud - cSun) * 3.2 + 0.52, 0.0, 1.0);
    float turretLift = smoothstep(0.32, 0.86, cDetail);
    float heightLit = smoothstep(0.05, 0.45, dir.y);
    float litFactor = clamp(sunSlope * 0.56 + turretLift * 0.34 + heightLit * 0.18, 0.0, 1.0);

    vec3 cumulusTop = vec3(1.16, 1.15, 1.12);
    vec3 cumulusBelly = vec3(0.44, 0.53, 0.66);
    vec3 overcastTop = vec3(0.62, 0.66, 0.72);
    vec3 overcastBase = vec3(0.36, 0.41, 0.48);

    vec3 cloudLit = mix(cumulusTop, overcastTop, overcastBlend);
    vec3 cloudShade = mix(cumulusBelly, overcastBase, overcastBlend);
    float silverLining = pow(max(cosTheta, 0.0), 8.0) * (1.0 - overcastBlend * 0.82) * 0.26 * (1.0 - cloudDensity * 0.45);
    vec3 cloudCol = mix(cloudShade, cloudLit, smoothstep(0.12, 0.86, litFactor)) + vec3(1.0, 0.96, 0.88) * silverLining;
    // Gently blend distant low-elevation clouds into horizon air so horizon stays natural
    cloudCol = mix(targetHorizon * 1.06, cloudCol, smoothstep(0.02, 0.20, dir.y));
    clearSky = mix(clearSky, cloudCol, cloudAlpha);
  }

  // Below-horizon ground hemisphere reflection bounce (important for PMREM reflections)
  if (dir.y < 0.0) {
    float groundT = smoothstep(0.0, -0.35, dir.y);
    vec3 groundBounce = uHorizonTint * vec3(0.34, 0.38, 0.30);
    clearSky = mix(horizonGlow, groundBounce, groundT);
  }

  gl_FragColor = vec4(max(clearSky, vec3(0.0)), 1.0);
  ${applyToneMapping ? '#include <tonemapping_fragment>\n#include <colorspace_fragment>' : ''}
}
`;
}

export interface AtmosphereSyncTargets {
  sunLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  fillLight: THREE.DirectionalLight;
  fog: THREE.FogExp2;
  backgroundColor: THREE.Color;
}

/**
 * Manages World Engine V2 physical sky dome, PMREM sky environment reflections,
 * `AgXToneMapping`, weather-synced haze parameters, and light-space texel-snapped shadows.
 */
export class AtmosphereSystem {
  public readonly skyMesh: THREE.Mesh;
  private readonly skyGeo: THREE.SphereGeometry;
  private readonly skyMat: THREE.ShaderMaterial;

  // Isolated mini sky scene rendered into PMREMGenerator on route/weather load
  private readonly pmremScene: THREE.Scene;
  private readonly pmremSkyGeo: THREE.SphereGeometry;
  private readonly pmremSkyMat: THREE.ShaderMaterial;
  private readonly pmremSkyMesh: THREE.Mesh;
  private pmremGenerator: THREE.PMREMGenerator | null = null;
  private pmremTarget: THREE.WebGLRenderTarget | null = null;
  private pmremRenderer: THREE.WebGLRenderer | null = null;

  private attachedScene: THREE.Scene | null = null;
  private activeRenderer: THREE.WebGLRenderer | null = null;
  private savedToneMapping: THREE.ToneMapping = THREE.ACESFilmicToneMapping;
  private savedExposure = 1.10;
  private savedEnvironment: THREE.Texture | null = null;
  private hasSavedRendererState = false;

  private activeParams: V2AtmospherePresetParams;
  private sunAzimuthOverrideDeg: number | null = null;
  private readonly sunDir = new THREE.Vector3(0.55, 0.58, 0.60).normalize();
  private readonly hazeColor = new THREE.Color('#c5dced');
  private readonly sunColor = new THREE.Color('#fff4df');
  private pmremDirty = true;
  private lastPmremKey: string | null = null;
  private pmremDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastShadowMapSize = -1;
  private lastShadowHalfExtent = -1;
  private disposed = false;

  constructor(initialWeather: Readonly<DaytimeWeatherState>, initialPalette?: BiomePalette | null) {
    this.activeParams = resolveV2AtmosphereParams(initialWeather, initialPalette);
    this.updateSunDirectionFromParams(this.activeParams);

    const sharedUniforms = this.createSkyUniforms(this.activeParams);

    this.skyGeo = new THREE.SphereGeometry(V2_SKY_DOME_RADIUS_M, 32, 20);
    this.skyMat = new THREE.ShaderMaterial({
      uniforms: sharedUniforms,
      vertexShader: PHYSICAL_SKY_VERT,
      fragmentShader: buildPhysicalSkyFrag(true),
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: true,
      fog: false,
      toneMapped: true,
    });
    this.skyMesh = new THREE.Mesh(this.skyGeo, this.skyMat);
    this.skyMesh.name = 'v2-physical-sky-dome';
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -1000;

    // Matching un-tonemapped linear HDR sky dome for PMREM capture
    this.pmremScene = new THREE.Scene();
    this.pmremSkyGeo = new THREE.SphereGeometry(10, 24, 16);
    this.pmremSkyMat = new THREE.ShaderMaterial({
      uniforms: sharedUniforms,
      vertexShader: PHYSICAL_SKY_VERT,
      fragmentShader: buildPhysicalSkyFrag(false),
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      toneMapped: false,
    });
    this.pmremSkyMesh = new THREE.Mesh(this.pmremSkyGeo, this.pmremSkyMat);
    this.pmremScene.add(this.pmremSkyMesh);
  }

  private createSkyUniforms(params: V2AtmospherePresetParams): Record<string, THREE.IUniform> {
    this.hazeColor.set(params.horizonTintHex);
    this.sunColor.set(params.sunColorHex);
    return {
      uSunDir: { value: this.sunDir.clone() },
      uTurbidity: { value: params.turbidity },
      uRayleigh: { value: params.rayleigh },
      uMieCoefficient: { value: params.mieCoefficient },
      uMieDirectionalG: { value: params.mieDirectionalG },
      uCloudOvercast: { value: params.cloudOvercast },
      uHorizonTint: { value: this.hazeColor.clone() },
      uSkyIntensity: { value: 1.0 },
    };
  }

  private updateSunDirectionFromParams(params: V2AtmospherePresetParams): void {
    const phi = THREE.MathUtils.degToRad(90 - params.sunElevationDeg);
    const azDeg = this.sunAzimuthOverrideDeg ?? params.sunAzimuthDeg;
    const theta = THREE.MathUtils.degToRad(azDeg);
    this.sunDir.setFromSphericalCoords(1, phi, theta).normalize();
  }

  /**
   * Orients default clear/partly-cloudy sun azimuth at a raking ~65° cross-angle to the
   * route's dominant travel direction so mountain relief reads crisply from kilometer 0.
   */
  public setRouteTravelDirection(dx: number, dz: number, offsetDeg = 65): void {
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || Math.hypot(dx, dz) < 1e-4) {
      this.sunAzimuthOverrideDeg = null;
      return;
    }
    this.sunAzimuthOverrideDeg = computeCrossLightSunAzimuthDeg(dx, dz, offsetDeg);
  }

  public attach(scene: THREE.Scene, renderer: THREE.WebGLRenderer | null): void {
    if (this.disposed) return;
    if (this.attachedScene !== scene) {
      if (this.attachedScene) {
        this.attachedScene.remove(this.skyMesh);
      }
      this.savedEnvironment = scene.environment;
      this.attachedScene = scene;
      scene.add(this.skyMesh);
    }
    this.bindRenderer(renderer);
  }

  public bindRenderer(renderer: THREE.WebGLRenderer | null): void {
    if (this.disposed || !renderer) return;
    if (this.activeRenderer !== renderer) {
      this.savedToneMapping = renderer.toneMapping;
      this.savedExposure = renderer.toneMappingExposure;
      this.hasSavedRendererState = true;
      this.activeRenderer = renderer;
      if (this.pmremGenerator) {
        this.pmremGenerator.dispose();
        this.pmremGenerator = null;
      }
      this.pmremRenderer = null;
      this.pmremDirty = true;
      this.lastPmremKey = null;
    }
    renderer.toneMapping = THREE.AgXToneMapping;
    renderer.toneMappingExposure = this.activeParams.exposure;
    if (this.pmremDirty) {
      this.rebuildPmremEnvironment();
    }
  }

  public detach(): void {
    if (this.attachedScene) {
      this.attachedScene.remove(this.skyMesh);
      this.attachedScene.environment = this.savedEnvironment;
      this.attachedScene.environmentIntensity = 1.0;
      this.attachedScene = null;
    }
    if (this.activeRenderer && this.hasSavedRendererState) {
      this.activeRenderer.toneMapping = this.savedToneMapping;
      this.activeRenderer.toneMappingExposure = this.savedExposure;
      this.hasSavedRendererState = false;
    }
    this.activeRenderer = null;
  }

  public getSunDirection(): THREE.Vector3 {
    return this.sunDir;
  }

  public getHazeColor(): THREE.Color {
    return this.hazeColor;
  }

  public getSunColor(): THREE.Color {
    return this.sunColor;
  }

  public getParams(): Readonly<V2AtmospherePresetParams> {
    return this.activeParams;
  }

  public applyWeatherAndPalette(
    weather: Readonly<DaytimeWeatherState>,
    palette?: BiomePalette | null,
    targets?: AtmosphereSyncTargets
  ): void {
    if (this.disposed) return;
    const params = resolveV2AtmosphereParams(weather, palette);
    if (
      this.sunAzimuthOverrideDeg !== null &&
      (weather.preset === 'clear' || weather.preset === 'partly-cloudy')
    ) {
      params.sunAzimuthDeg = this.sunAzimuthOverrideDeg;
    }
    this.activeParams = params;
    this.updateSunDirectionFromParams(params);

    this.hazeColor.set(params.horizonTintHex);
    if (palette) {
      const paletteHaze = new THREE.Color(
        palette.hazeColor.r,
        palette.hazeColor.g,
        palette.hazeColor.b
      );
      this.hazeColor.lerp(paletteHaze, 0.35);
    }
    this.sunColor.set(params.sunColorHex);

    const u = this.skyMat.uniforms;
    (u.uSunDir.value as THREE.Vector3).copy(this.sunDir);
    u.uTurbidity.value = params.turbidity;
    u.uRayleigh.value = params.rayleigh;
    u.uMieCoefficient.value = params.mieCoefficient;
    u.uMieDirectionalG.value = params.mieDirectionalG;
    u.uCloudOvercast.value = params.cloudOvercast;
    (u.uHorizonTint.value as THREE.Color).copy(this.hazeColor);

    if (this.activeRenderer) {
      this.activeRenderer.toneMapping = THREE.AgXToneMapping;
      this.activeRenderer.toneMappingExposure = params.exposure;
    }

    if (this.attachedScene) {
      this.attachedScene.environmentIntensity = params.envIntensity;
    }

    if (targets) {
      targets.backgroundColor.copy(this.hazeColor);
      targets.fog.color.copy(this.hazeColor);
      // Disable legacy FogExp2 density under V2 so custom aerial haze never double-fogs
      targets.fog.density = 0;
      targets.sunLight.color.copy(this.sunColor);
      targets.sunLight.intensity = params.sunIntensity;
      targets.hemiLight.color.set(params.hemiSkyHex);
      targets.hemiLight.groundColor.set(params.hemiGroundHex);
      targets.hemiLight.intensity = params.hemiIntensity;
      targets.fillLight.color.copy(this.hazeColor);
      targets.fillLight.intensity = params.fillIntensity;
      targets.fillLight.position.set(
        -this.sunDir.x * 2400,
        Math.max(0.55, this.sunDir.y * 1.1) * 2400,
        -this.sunDir.z * 2400
      );
    }

    const azBucket = Math.round(params.sunAzimuthDeg / 10);
    const pmremKey = `${weather.preset}|${palette?.id ?? ''}|${azBucket}`;
    if (this.pmremDirty || this.lastPmremKey !== pmremKey) {
      this.pmremDirty = true;
      this.lastPmremKey = pmremKey;
      if (!this.pmremTarget) {
        this.rebuildPmremEnvironment();
      } else {
        this.schedulePmremRebuild();
      }
    }
  }

  private schedulePmremRebuild(): void {
    if (this.pmremDebounceTimer !== null) {
      clearTimeout(this.pmremDebounceTimer);
    }
    this.pmremDebounceTimer = setTimeout(() => {
      this.pmremDebounceTimer = null;
      if (!this.disposed && this.pmremDirty) {
        this.rebuildPmremEnvironment();
      }
    }, 150);
  }

  public rebuildPmremEnvironment(): void {
    if (this.disposed || !this.activeRenderer || !this.attachedScene) return;
    try {
      if (!this.pmremGenerator || this.pmremRenderer !== this.activeRenderer) {
        this.pmremGenerator?.dispose();
        this.pmremGenerator = new THREE.PMREMGenerator(this.activeRenderer);
        this.pmremRenderer = this.activeRenderer;
      }
      const nextTarget = this.pmremGenerator.fromScene(this.pmremScene, 0.02);
      if (this.pmremTarget) {
        this.pmremTarget.dispose();
      }
      this.pmremTarget = nextTarget;
      this.attachedScene.environment = nextTarget.texture;
      this.pmremDirty = false;
    } catch {
      // Headless or context-lost fallback: skip PMREM generation safely
      this.pmremDirty = false;
    }
  }

  /**
   * Keeps the physical sky dome centered on the camera every frame.
   */
  public updateSkyPosition(cameraPosition: THREE.Vector3): void {
    this.skyMesh.position.copy(cameraPosition);
  }

  /**
   * Configures and updates the texel-snapped directional sun follow shadow frustum (~120m box)
   * centered on the active rider/peloton so shadows never shimmer during motion.
   */
  public updateFollowShadow(
    sunLight: THREE.DirectionalLight,
    focusPosition: THREE.Vector3,
    presetTier: GraphicsPresetTier,
    disableShadows = false
  ): void {
    const cfg = getWorldEngineV2PresetConfig(presetTier);
    if (disableShadows || !cfg.shadowsEnabled) {
      sunLight.castShadow = false;
      sunLight.position.copy(this.sunDir).multiplyScalar(2400);
      return;
    }

    sunLight.castShadow = true;
    const mapSize = Math.max(512, cfg.shadowMapSize);
    const halfExtent = V2_SHADOW_FRUSTUM_HALF_EXTENT_M;

    if (this.lastShadowMapSize !== mapSize) {
      sunLight.shadow.map?.dispose();
      sunLight.shadow.map = null;
      sunLight.shadow.mapSize.set(mapSize, mapSize);
      this.lastShadowMapSize = mapSize;
    }
    if (this.lastShadowHalfExtent !== halfExtent) {
      const cam = sunLight.shadow.camera;
      cam.left = -halfExtent;
      cam.right = halfExtent;
      cam.top = halfExtent;
      cam.bottom = -halfExtent;
      cam.near = 10;
      cam.far = 360;
      cam.updateProjectionMatrix();
      this.lastShadowHalfExtent = halfExtent;
    }

    sunLight.shadow.bias = -0.00035;
    sunLight.shadow.normalBias = 0.04;

    const snapped = computeTexelSnappedShadowPosition(
      focusPosition.x,
      focusPosition.y,
      focusPosition.z,
      this.sunDir.x,
      this.sunDir.y,
      this.sunDir.z,
      halfExtent,
      mapSize,
      160.0
    );

    sunLight.target.position.set(snapped.targetX, snapped.targetY, snapped.targetZ);
    sunLight.target.updateMatrixWorld();
    sunLight.position.set(snapped.lightX, snapped.lightY, snapped.lightZ);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.pmremDebounceTimer !== null) {
      clearTimeout(this.pmremDebounceTimer);
      this.pmremDebounceTimer = null;
    }
    this.detach();
    this.pmremTarget?.dispose();
    this.pmremTarget = null;
    this.pmremGenerator?.dispose();
    this.pmremGenerator = null;
    this.pmremRenderer = null;
    this.skyGeo.dispose();
    this.skyMat.dispose();
    this.pmremSkyGeo.dispose();
    this.pmremSkyMat.dispose();
  }
}
