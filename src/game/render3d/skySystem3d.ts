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

export interface ResolvedAtmosphere3D {
  horizonColor: THREE.Color;
  fogNear: number;
  fogFar: number;
  sunColor: THREE.Color;
  sunIntensity: number;
  sunDirection: THREE.Vector3;
  hemiSkyColor: THREE.Color;
  hemiGroundColor: THREE.Color;
  hemiIntensity: number;
}

const SKY_DOME_RADIUS_M = 58000;
const CLOUD_POOL_COUNT = 140;
const CLOUD_WRAP_SPAN_M = 12000;
const CLOUD_HALF_SPAN_M = CLOUD_WRAP_SPAN_M * 0.5;
const CLOUD_MIN_ALT_M = 500;
const CLOUD_MAX_ALT_M = 1100;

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
    zenith: '#1854b8',
    mid: '#4ca1eb',
    horizon: '#b5def8',
    ground: '#7fa8c4',
    sun: '#fff8e6',
    hemiGround: '#6e9462',
  },
  mediterranean: {
    zenith: '#144fb8',
    mid: '#3e9ce8',
    horizon: '#b3e0f7',
    ground: '#7ea8c4',
    sun: '#fff3d4',
    hemiGround: '#829558',
  },
  tuscany: {
    zenith: '#2160ba',
    mid: '#5ea7e5',
    horizon: '#d8e6e2',
    ground: '#a9b39d',
    sun: '#ffefc4',
    hemiGround: '#989458',
  },
  arid: {
    zenith: '#1d5eb5',
    mid: '#5ba4e0',
    horizon: '#e0dcc6',
    ground: '#b8aa8d',
    sun: '#ffebc0',
    hemiGround: '#af9964',
  },
  desert: {
    zenith: '#1c5ab2',
    mid: '#64a7de',
    horizon: '#e8dac0',
    ground: '#c0a985',
    sun: '#ffe6b0',
    hemiGround: '#bd9a66',
  },
  'northern-classics': {
    zenith: '#2c62ab',
    mid: '#6a9ed4',
    horizon: '#c5dce8',
    ground: '#8da2ad',
    sun: '#fff5df',
    hemiGround: '#64855a',
  },
  nordic: {
    zenith: '#245ca6',
    mid: '#5f98d1',
    horizon: '#bdd8e9',
    ground: '#839db0',
    sun: '#f8f6e8',
    hemiGround: '#5c7c5c',
  },
  'french-countryside': {
    zenith: '#2060bc',
    mid: '#58a3e6',
    horizon: '#c0e1f5',
    ground: '#88adc4',
    sun: '#fff5db',
    hemiGround: '#6c925a',
  },
  'east-asia': {
    zenith: '#1c5cb8',
    mid: '#509ee3',
    horizon: '#bcdef3',
    ground: '#85a9bf',
    sun: '#fff4dc',
    hemiGround: '#678e5c',
  },
  city: {
    zenith: '#2662b6',
    mid: '#5fa0de',
    horizon: '#c4def0',
    ground: '#8ca3b3',
    sun: '#fff5df',
    hemiGround: '#73856e',
  },
};

interface WeatherAtmosphereProfile {
  zenithOverride: string;
  midOverride: string;
  horizonOverride: string;
  groundOverride: string;
  biomeRetention: number; // 1.0 = pure biome sky, 0.15 = mostly weather-overcast sky
  sunColorOverride: string;
  sunColorMix: number;
  sunIntensityGC: number;
  sunIntensityN64: number;
  hemiIntensityGC: number;
  hemiIntensityN64: number;
  fogNearGC: number;
  fogFarGC: number;
  fogNearN64: number;
  fogFarN64: number;
  sunDiscIntensity: number;
  mieIntensity: number;
  cloudTint: string;
  cloudEmissive: string;
  cloudEmissiveIntensity: number;
  cloudBreadthScale: number;
  minClouds: number;
  maxClouds: number;
}

const WEATHER_PROFILES: Record<WeatherPresetId, WeatherAtmosphereProfile> = {
  clear: {
    zenithOverride: '#1a58bd',
    midOverride: '#52a4eb',
    horizonOverride: '#bce2f7',
    groundOverride: '#88adc4',
    biomeRetention: 1.0,
    sunColorOverride: '#fff7e2',
    sunColorMix: 0.0,
    sunIntensityGC: 1.56,
    sunIntensityN64: 1.36,
    hemiIntensityGC: 1.04,
    hemiIntensityN64: 0.94,
    fogNearGC: 3500,
    fogFarGC: 48000,
    fogNearN64: 1800,
    fogFarN64: 26000,
    sunDiscIntensity: 1.0,
    mieIntensity: 1.0,
    cloudTint: '#ffffff',
    cloudEmissive: '#e6edf7',
    cloudEmissiveIntensity: 0.42,
    cloudBreadthScale: 0.92,
    minClouds: 12,
    maxClouds: 24,
  },
  'partly-cloudy': {
    zenithOverride: '#2566c2',
    midOverride: '#66aceb',
    horizonOverride: '#c6e3f5',
    groundOverride: '#8fb1c7',
    biomeRetention: 0.88,
    sunColorOverride: '#fff6e0',
    sunColorMix: 0.08,
    sunIntensityGC: 1.46,
    sunIntensityN64: 1.28,
    hemiIntensityGC: 1.08,
    hemiIntensityN64: 0.96,
    fogNearGC: 2800,
    fogFarGC: 40000,
    fogNearN64: 1400,
    fogFarN64: 22000,
    sunDiscIntensity: 0.88,
    mieIntensity: 0.88,
    cloudTint: '#fcfdff',
    cloudEmissive: '#dde7f5',
    cloudEmissiveIntensity: 0.38,
    cloudBreadthScale: 1.06,
    minClouds: 44,
    maxClouds: 76,
  },
  overcast: {
    zenithOverride: '#697c92',
    midOverride: '#8d9eb1',
    horizonOverride: '#bcc7d2',
    groundOverride: '#95a1ad',
    biomeRetention: 0.16,
    sunColorOverride: '#e2e9f2',
    sunColorMix: 0.78,
    sunIntensityGC: 0.72,
    sunIntensityN64: 0.64,
    hemiIntensityGC: 1.24,
    hemiIntensityN64: 1.12,
    fogNearGC: 1800,
    fogFarGC: 24000,
    fogNearN64: 1000,
    fogFarN64: 15000,
    sunDiscIntensity: 0.08,
    mieIntensity: 0.22,
    cloudTint: '#cfd6df',
    cloudEmissive: '#9aa5b5',
    cloudEmissiveIntensity: 0.34,
    cloudBreadthScale: 1.34,
    minClouds: 112,
    maxClouds: 140,
  },
  misty: {
    zenithOverride: '#7793ab',
    midOverride: '#a2b8c9',
    horizonOverride: '#ccd8e2',
    groundOverride: '#a5b5c2',
    biomeRetention: 0.22,
    sunColorOverride: '#f0f2ec',
    sunColorMix: 0.65,
    sunIntensityGC: 0.86,
    sunIntensityN64: 0.76,
    hemiIntensityGC: 1.18,
    hemiIntensityN64: 1.06,
    fogNearGC: 350,
    fogFarGC: 4200,
    fogNearN64: 250,
    fogFarN64: 3000,
    sunDiscIntensity: 0.24,
    mieIntensity: 0.46,
    cloudTint: '#e1e8ef',
    cloudEmissive: '#b5c1ce',
    cloudEmissiveIntensity: 0.40,
    cloudBreadthScale: 1.24,
    minClouds: 76,
    maxClouds: 112,
  },
  rain: {
    zenithOverride: '#495b70',
    midOverride: '#6b7c90',
    horizonOverride: '#95a4b5',
    groundOverride: '#748292',
    biomeRetention: 0.10,
    sunColorOverride: '#cbd8e6',
    sunColorMix: 0.88,
    sunIntensityGC: 0.56,
    sunIntensityN64: 0.50,
    hemiIntensityGC: 1.14,
    hemiIntensityN64: 1.02,
    fogNearGC: 600,
    fogFarGC: 9500,
    fogNearN64: 400,
    fogFarN64: 6500,
    sunDiscIntensity: 0.0,
    mieIntensity: 0.06,
    cloudTint: '#a5b0be',
    cloudEmissive: '#758292',
    cloudEmissiveIntensity: 0.32,
    cloudBreadthScale: 1.42,
    minClouds: 122,
    maxClouds: 140,
  },
  snow: {
    zenithOverride: '#7c90a6',
    midOverride: '#a5b6c7',
    horizonOverride: '#cfdbe6',
    groundOverride: '#a8b7c6',
    biomeRetention: 0.12,
    sunColorOverride: '#eef4fa',
    sunColorMix: 0.82,
    sunIntensityGC: 0.78,
    sunIntensityN64: 0.70,
    hemiIntensityGC: 1.28,
    hemiIntensityN64: 1.16,
    fogNearGC: 300,
    fogFarGC: 5500,
    fogNearN64: 220,
    fogFarN64: 3800,
    sunDiscIntensity: 0.10,
    mieIntensity: 0.18,
    cloudTint: '#dce4ed',
    cloudEmissive: '#b4c0ce',
    cloudEmissiveIntensity: 0.40,
    cloudBreadthScale: 1.36,
    minClouds: 116,
    maxClouds: 140,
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

varying vec3 vWorldDir;

void main() {
  vec3 dir = normalize(vWorldDir);
  float h = clamp(dir.y, -1.0, 1.0);

  vec3 sky;
  if (h >= 0.0) {
    float tMid = smoothstep(0.015, 0.22, h);
    float tZen = smoothstep(0.15, 0.68, h);
    sky = mix(uHorizonColor, uMidSkyColor, tMid);
    sky = mix(sky, uZenithColor, tZen);
    // Crisp luminous horizon mist band so distant snow-capped peaks silhouette cleanly
    float horizonMist = exp(-h * 22.0) * smoothstep(0.0, 0.025, h) * (0.10 + 0.08 * uMieIntensity);
    vec3 luminousHorizon = mix(uHorizonColor, vec3(0.95, 0.98, 1.0), 0.42);
    sky = mix(sky, luminousHorizon, clamp(horizonMist, 0.0, 0.22));
  } else {
    float tGround = smoothstep(0.0, -0.22, h);
    sky = mix(uHorizonColor, uGroundColor, tGround);
  }

  // Directional sun disc + warm horizon / Mie scattering glow
  float aboveHorizon = smoothstep(-0.04, 0.07, dir.y);
  float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
  float mieWide = pow(sunDot, 6.0) * 0.24 * uMieIntensity;
  float mieTight = pow(sunDot, 48.0) * 0.42 * uSunDiscIntensity;
  float sunDisc = smoothstep(0.9985, 0.99935, sunDot) * 1.35 * uSunDiscIntensity;
  sky += uSunColor * (mieWide + mieTight + sunDisc) * aboveHorizon;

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

  const topCol = new THREE.Color('#fffefb');
  const midCol = new THREE.Color('#eef4fc');
  const botCol = new THREE.Color('#b8c8df');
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
  cloudTint: THREE.Color;
  cloudEmissive: THREE.Color;
  cloudEmissiveIntensity: number;
  cloudBreadthScale: number;
  sunIntensity: number;
  hemiIntensity: number;
  fogNear: number;
  fogFar: number;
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
    hemiGroundColor: new THREE.Color('#6c925a'),
    cloudTint: new THREE.Color('#fcfdff'),
    cloudEmissive: new THREE.Color('#dde7f5'),
    cloudEmissiveIntensity: 0.38,
    cloudBreadthScale: 1.05,
    sunIntensity: 1.46,
    hemiIntensity: 1.08,
    fogNear: 2800,
    fogFar: 40000,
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
  dst.cloudTint.copy(src.cloudTint);
  dst.cloudEmissive.copy(src.cloudEmissive);
  dst.cloudEmissiveIntensity = src.cloudEmissiveIntensity;
  dst.cloudBreadthScale = src.cloudBreadthScale;
  dst.sunIntensity = src.sunIntensity;
  dst.hemiIntensity = src.hemiIntensity;
  dst.fogNear = src.fogNear;
  dst.fogFar = src.fogFar;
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
    horizonColor: new THREE.Color('#c0e1f5'),
    fogNear: 2800,
    fogFar: 40000,
    sunColor: new THREE.Color('#fff5db'),
    sunIntensity: 1.46,
    sunDirection: DEFAULT_SUN_DIR.clone(),
    hemiSkyColor: new THREE.Color('#8ac4f0'),
    hemiGroundColor: new THREE.Color('#6c925a'),
    hemiIntensity: 1.08,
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
    this.root = new THREE.Group();
    this.root.name = 'sky-system-3d-root';

    // 1. Procedural Sky Dome Shader
    this.skyGeom = new THREE.SphereGeometry(SKY_DOME_RADIUS_M, 24, 16);
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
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
      },
    });
    this.skyMesh = new THREE.Mesh(this.skyGeom, this.skyMat);
    this.skyMesh.name = 'sky-dome-3d';
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -20;
    this.root.add(this.skyMesh);

    // 2. Drifting Low-Poly 3D Clouds (InstancedMesh pool of 140)
    this.cloudGeom = buildLowPolyCloudGeometry();
    this.cloudMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      emissive: new THREE.Color('#dde7f5'),
      emissiveIntensity: 0.38,
      flatShading: false,
      fog: true,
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

      const baseScale = 86 + seededUnit(seed, i * 11 + 4) * 124;
      this.cloudScaleX[i] = baseScale * (0.95 + seededUnit(seed, i * 11 + 5) * 0.55);
      this.cloudScaleY[i] = baseScale * (0.36 + seededUnit(seed, i * 11 + 6) * 0.24);
      this.cloudScaleZ[i] = baseScale * (0.78 + seededUnit(seed, i * 11 + 7) * 0.45);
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
    const isN64 = this.stylePreset === 'n64';
    const wMix = 1 - profile.biomeRetention;

    this.tmpColorA.set(biome.zenith);
    this.tmpColorB.set(profile.zenithOverride);
    this.targetAtmo.zenithColor.copy(this.tmpColorA).lerp(this.tmpColorB, wMix);

    this.tmpColorA.set(biome.mid);
    this.tmpColorB.set(profile.midOverride);
    this.targetAtmo.midSkyColor.copy(this.tmpColorA).lerp(this.tmpColorB, wMix);

    this.tmpColorA.set(biome.horizon);
    this.tmpColorB.set(profile.horizonOverride);
    this.targetAtmo.horizonColor.copy(this.tmpColorA).lerp(this.tmpColorB, wMix);

    this.tmpColorA.set(biome.ground);
    this.tmpColorB.set(profile.groundOverride);
    this.targetAtmo.groundColor.copy(this.tmpColorA).lerp(this.tmpColorB, wMix);

    this.tmpColorA.set(biome.sun);
    this.tmpColorB.set(profile.sunColorOverride);
    this.targetAtmo.sunColor.copy(this.tmpColorA).lerp(this.tmpColorB, profile.sunColorMix);

    // Hemisphere sky bounce matches mid-to-horizon atmospheric sky; ground bounce keeps shaded slopes colorful
    this.targetAtmo.hemiSkyColor
      .copy(this.targetAtmo.midSkyColor)
      .lerp(this.targetAtmo.horizonColor, 0.35);
    this.tmpColorA.set(biome.hemiGround);
    this.tmpColorB.set('#8fa08b');
    this.targetAtmo.hemiGroundColor.copy(this.tmpColorA).lerp(this.tmpColorB, 0.24);

    this.targetAtmo.cloudTint.set(profile.cloudTint);
    this.targetAtmo.cloudEmissive.set(profile.cloudEmissive);
    this.targetAtmo.cloudEmissiveIntensity = profile.cloudEmissiveIntensity;
    this.targetAtmo.cloudBreadthScale = profile.cloudBreadthScale;

    this.targetAtmo.sunIntensity = isN64 ? profile.sunIntensityN64 : profile.sunIntensityGC;
    this.targetAtmo.hemiIntensity = isN64 ? profile.hemiIntensityN64 : profile.hemiIntensityGC;
    this.targetAtmo.fogNear = isN64 ? profile.fogNearN64 : profile.fogNearGC;
    this.targetAtmo.fogFar = isN64 ? profile.fogFarN64 : profile.fogFarGC;
    this.targetAtmo.sunDiscIntensity = profile.sunDiscIntensity;
    this.targetAtmo.mieIntensity = profile.mieIntensity;

    const coverT = clamp(this.weather.cloudCoverPct / 100, 0, 1);
    const scaledCount = Math.round(
      profile.minClouds + (profile.maxClouds - profile.minClouds) * coverT
    );
    this.targetCloudCount = clamp(scaledCount, 8, CLOUD_POOL_COUNT);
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
    cur.cloudTint.lerp(tgt.cloudTint, alpha);
    cur.cloudEmissive.lerp(tgt.cloudEmissive, alpha);

    cur.cloudEmissiveIntensity += (tgt.cloudEmissiveIntensity - cur.cloudEmissiveIntensity) * alpha;
    cur.cloudBreadthScale += (tgt.cloudBreadthScale - cur.cloudBreadthScale) * alpha;
    cur.sunIntensity += (tgt.sunIntensity - cur.sunIntensity) * alpha;
    cur.hemiIntensity += (tgt.hemiIntensity - cur.hemiIntensity) * alpha;
    cur.fogNear += (tgt.fogNear - cur.fogNear) * alpha;
    cur.fogFar += (tgt.fogFar - cur.fogFar) * alpha;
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

    this.cloudMat.color.copy(cur.cloudTint);
    this.cloudMat.emissive.copy(cur.cloudEmissive);
    this.cloudMat.emissiveIntensity = cur.cloudEmissiveIntensity;

    this.resolvedAtmo.horizonColor.copy(cur.horizonColor);
    this.resolvedAtmo.fogNear = cur.fogNear;
    this.resolvedAtmo.fogFar = cur.fogFar;
    this.resolvedAtmo.sunColor.copy(cur.sunColor);
    this.resolvedAtmo.sunIntensity = cur.sunIntensity;
    this.resolvedAtmo.sunDirection.copy(DEFAULT_SUN_DIR);
    this.resolvedAtmo.hemiSkyColor.copy(cur.hemiSkyColor);
    this.resolvedAtmo.hemiGroundColor.copy(cur.hemiGroundColor);
    this.resolvedAtmo.hemiIntensity = cur.hemiIntensity;
  }
}
