import * as THREE from 'three';
import type { SceneryBiomeId, SceneryPresetId } from '../types.ts';

/**
 * Exposed tuning constants driving both spline cliff skirts and the 20m carved
 * terrain mesh. Uses a pure-ALU 3D ridged alpine crag heightfield with vertical
 * erosion ribs, tilted Voronoi ridge crests, lighting-driven normal facets,
 * trough crevice AO, and upward-facing micro-ledge dust/moss.
 */
export const STYLIZED_ROCK_TUNING = {
  /** Grounded slate boulder palette matching dark stylized 3D roadside boulders. */
  defaultLitStrataHex: '#6d7378',
  defaultMidStrataHex: '#5a626b',
  defaultShadowStrataHex: '#464e57',
  defaultCrackHex: '#2f363e',
  defaultWeatherHex: '#6c6a5c',
  defaultTurfHex: '#4a6b35',
  defaultEarthHex: '#4e483c',

  /** 3D alpine crag base frequency (~12.5m macro rib spacing). */
  cragScale: 0.08,
  /** Vertical stretch factor (<1 elongates rocky ribs & chutes down the cliff). */
  verticalRibStretch: 0.375,
  /** Low-frequency 3D FBM domain warp (~14m scale, ~3.5m amp) prevents straight lines. */
  domainWarpFreq: 0.072,
  domainWarpAmpM: 3.5,
  /** Secondary tilted off-axis ridged Voronoi facet scale (~5-8m crests). */
  voronoiCragScale: 0.15,

  /** Strong world-space normal perturbation strength (0.65-0.85 range) for sunlit 3D facets. */
  rockBumpStrength: 0.78,
  /** Softened trough crevice AO darkening (0.21 -> troughs darken smoothly to ~0.79 without black crush). */
  creviceAoStrength: 0.21,
  /** Upward-facing micro-ledge warm dust / dry lichen threshold & blend intensity. */
  ledgeMossThreshold: 0.55,
  ledgeMossStrength: 0.40,

  /** Slow 20-30m macro weathering blend (cool slate vs warmer grey-brown). */
  macroWeatherFreq: 0.04,
  macroWeatherStrength: 0.38,

  /** Distance fade for procedural terrain rock so distant satellite mountains stay clean (meters). */
  rockFadeStart: 220.0,
  rockFadeEnd: 460.0,

  /**
   * 20m terrain slope mask uses 100% smooth interpolated vWorldNormal.y
   * (NO dFdx/dFdy seams on coarse 20m terrain triangles).
   */
  geomNormalWeight: 0.0,
  /** Ordinary ~40-45 deg alpine hillsides stay lush grass; steep cuts expose rock. */
  rockThreshold: 0.58,
  grassEdgeThreshold: 0.58,
  /** Tight organic grass-to-rock cutoff width. */
  grassEdgeWidth: 0.04,
  /** Width of the intermediate alpine soil / scree / heather transition band around rockThreshold. */
  screeBandWidth: 0.16,
  /** Height-based splat blend strength biasing warpedNormalY by -(rockHeight - 0.5). */
  heightBlendStrength: 0.24,
  /** Master intensity for multi-scale nearby alpine meadow turf & ground detail (camDist < 380m). */
  meadowDetailStrength: 1.0,
  /** Domain-warped FBM macro (~18m) + micro (~3m) edge jitter amplitudes. */
  grassMacroWarpAmp: 0.18,
  grassMacroWarpFreq: 0.056,
  grassMicroWarpAmp: 0.05,
  grassMicroWarpFreq: 0.333,
  /** Narrow overhang darkening band right beneath the scree/grass edge. */
  turfShadowBandWidth: 0.06,
  turfShadowDarken: 0.14,

  /** Tight jagged sod overhang rim on rock skirts without a masonry wall above (meters). */
  turfLipMinM: 0.15,
  turfLipMaxM: 0.35,
  turfCutoffWidth: 0.06,

  /** Spline cliff skirt geometry subdivision & deterministic ledge displacement. */
  skirtVerticalRows: 5,
  skirtSegmentLengthM: 2.5,
  skirtDisplaceMinM: 0.25,
  skirtDisplaceMaxM: 0.65,
  skirtBaseSinkM: 0.30,

  /** Baked vertex-color contact AO on spline rock skirts. */
  skirtTopAO: 0.65,
  skirtBottomAO: 0.75,
  skirtInteriorAO: 1.0,
  skirtRecessDarken: 0.22,
} as const;

/**
 * Biome-specific grounded geological palettes harmonized with roadside 3D boulders.
 */
export interface RegionalRockPalette {
  baseHex: string;
  darkHex: string;
  lightHex: string;
  mossHex: string;
  earthHex: string;
  /** Regional crag frequency multiplier (1.0 = default alpine cragScale). */
  strataFreq: number;
  /** Retained for uniform compatibility (unused for horizontal layering). */
  strataTilt: number;
  /** Crag ridge & fracture sharpness (0..1). */
  fractureSharpness: number;
  /** Moisture-driven moss intensity (0 = dry sandy desert, 1 = lush alpine/nordic). */
  mossStrength: number;
}

export const REGIONAL_ROCK_PALETTES: Record<SceneryBiomeId, RegionalRockPalette> = {
  nordic: {
    baseHex: '#4f5761',
    darkHex: '#3b424b',
    lightHex: '#636b73',
    mossHex: '#465e32',
    earthHex: '#474236',
    strataFreq: 0.24,
    strataTilt: 0.14,
    fractureSharpness: 0.76,
    mossStrength: 0.82,
  },
  alpine: {
    baseHex: '#5a626b',
    darkHex: '#464e57',
    lightHex: '#6d7378',
    mossHex: '#4a6b35',
    earthHex: '#4e483c',
    strataFreq: 0.28,
    strataTilt: 0.14,
    fractureSharpness: 0.72,
    mossStrength: 0.78,
  },
  'northern-classics': {
    baseHex: '#575e66',
    darkHex: '#424850',
    lightHex: '#6a6f73',
    mossHex: '#476530',
    earthHex: '#4d463a',
    strataFreq: 0.30,
    strataTilt: 0.10,
    fractureSharpness: 0.64,
    mossStrength: 0.74,
  },
  'french-countryside': {
    baseHex: '#686760',
    darkHex: '#4d4f52',
    lightHex: '#7d7a6e',
    mossHex: '#4f6938',
    earthHex: '#574e3c',
    strataFreq: 0.32,
    strataTilt: 0.08,
    fractureSharpness: 0.58,
    mossStrength: 0.66,
  },
  city: {
    baseHex: '#5e636b',
    darkHex: '#474c54',
    lightHex: '#71757a',
    mossHex: '#4c5f38',
    earthHex: '#4f4a41',
    strataFreq: 0.28,
    strataTilt: 0.06,
    fractureSharpness: 0.60,
    mossStrength: 0.40,
  },
  tuscany: {
    baseHex: '#766c5e',
    darkHex: '#544e48',
    lightHex: '#8d8170',
    mossHex: '#58663a',
    earthHex: '#665740',
    strataFreq: 0.34,
    strataTilt: 0.08,
    fractureSharpness: 0.56,
    mossStrength: 0.36,
  },
  mediterranean: {
    baseHex: '#7c7366',
    darkHex: '#58534e',
    lightHex: '#928878',
    mossHex: '#5d6940',
    earthHex: '#6a5b45',
    strataFreq: 0.34,
    strataTilt: 0.09,
    fractureSharpness: 0.58,
    mossStrength: 0.34,
  },
  'east-asia': {
    baseHex: '#525962',
    darkHex: '#3d444d',
    lightHex: '#666d74',
    mossHex: '#436434',
    earthHex: '#4a4439',
    strataFreq: 0.26,
    strataTilt: 0.13,
    fractureSharpness: 0.74,
    mossStrength: 0.85,
  },
  arid: {
    baseHex: '#7a614b',
    darkHex: '#544236',
    lightHex: '#92765d',
    mossHex: '#897458',
    earthHex: '#634d3a',
    strataFreq: 0.36,
    strataTilt: 0.06,
    fractureSharpness: 0.60,
    mossStrength: 0.14,
  },
  desert: {
    baseHex: '#8b684b',
    darkHex: '#5d4535',
    lightHex: '#a37e5e',
    mossHex: '#9a7f60',
    earthHex: '#70543b',
    strataFreq: 0.38,
    strataTilt: 0.05,
    fractureSharpness: 0.56,
    mossStrength: 0.08,
  },
};

export function resolveRockBiomeId(
  biomeOrPresetId: SceneryBiomeId | SceneryPresetId | string,
  baseElevM?: number
): SceneryBiomeId {
  if (biomeOrPresetId === 'alpine-foothills') return 'alpine';
  if (biomeOrPresetId === 'front-range') return (baseElevM ?? 0) >= 2050 ? 'alpine' : 'arid';
  if (biomeOrPresetId === 'ardennes') return 'northern-classics';
  if (biomeOrPresetId in REGIONAL_ROCK_PALETTES) {
    return biomeOrPresetId as SceneryBiomeId;
  }
  return 'alpine';
}

export function resolveRegionalRockPalette(
  biomeId: SceneryBiomeId | SceneryPresetId | string,
  baseElevM?: number
): RegionalRockPalette {
  const resolved = resolveRockBiomeId(biomeId, baseElevM);
  return REGIONAL_ROCK_PALETTES[resolved];
}

export interface RockShaderUniforms {
  uRockBase: { value: THREE.Color };
  uRockDark: { value: THREE.Color };
  uRockLight: { value: THREE.Color };
  uRockMoss: { value: THREE.Color };
  uRockEarth: { value: THREE.Color };
  uRockGrass: { value: THREE.Color };
  /** x=regionalScaleHint, y=unused, z=ridgeSharpness, w=mossStrength */
  uRockParams: { value: THREE.Vector4 };
}

export function buildRockShaderUniforms(
  biomeId: SceneryBiomeId | SceneryPresetId | string,
  landColorHex: string,
  baseElevM?: number
): RockShaderUniforms {
  const resolved = resolveRockBiomeId(biomeId, baseElevM);
  const spec = REGIONAL_ROCK_PALETTES[resolved];
  const grassTint = new THREE.Color(landColorHex).lerp(
    new THREE.Color(spec.mossHex),
    resolved === 'arid' || resolved === 'desert' ? 0.22 : 0.30
  );
  return {
    uRockBase: { value: new THREE.Color(spec.baseHex) },
    uRockDark: { value: new THREE.Color(spec.darkHex) },
    uRockLight: { value: new THREE.Color(spec.lightHex) },
    uRockMoss: { value: new THREE.Color(spec.mossHex) },
    uRockEarth: { value: new THREE.Color(spec.earthHex) },
    uRockGrass: { value: grassTint },
    uRockParams: {
      value: new THREE.Vector4(
        spec.strataFreq,
        spec.strataTilt,
        spec.fractureSharpness,
        spec.mossStrength
      ),
    },
  };
}

function rockHash2(ix: number, iy: number): number {
  let n = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123;
  n -= Math.floor(n);
  return n;
}

function rockValueNoise2(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = rockHash2(ix, iy);
  const b = rockHash2(ix + 1, iy);
  const c = rockHash2(ix, iy + 1);
  const d = rockHash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/**
 * Deterministic CPU-side 3D rock-ledge displacement shared by retaining-wall
 * cliff drops and V2 embankment skirts.
 */
export function sampleRockLedgeDisplacementM(
  sAlongM: number,
  worldY: number,
  skirtHeightM: number,
  sideSign: -1 | 1,
  rowFrac: number
): { outwardOffsetM: number; aoFactor: number } {
  const {
    skirtDisplaceMinM,
    skirtDisplaceMaxM,
    skirtTopAO,
    skirtBottomAO,
    skirtInteriorAO,
    skirtRecessDarken,
  } = STYLIZED_ROCK_TUNING;

  if (rowFrac <= 0.001) {
    return { outwardOffsetM: 0, aoFactor: skirtTopAO };
  }
  if (rowFrac >= 0.999) {
    return { outwardOffsetM: 0, aoFactor: skirtBottomAO };
  }

  const hT = Math.max(0, Math.min(1, (skirtHeightM - 1.2) / 5.0));
  const heightFade = hT * hT * (3 - 2 * hT);
  if (heightFade <= 0.001) {
    const ao = skirtTopAO + (skirtBottomAO - skirtTopAO) * rowFrac;
    return { outwardOffsetM: 0, aoFactor: ao };
  }

  const maxAmp = skirtDisplaceMinM + (skirtDisplaceMaxM - skirtDisplaceMinM) * heightFade;
  const env = Math.sin(rowFrac * Math.PI);
  const seedShift = sideSign < 0 ? 17.3 : 41.9;
  const sHoriz = sAlongM * 0.24 + seedShift;
  const yVert = worldY * 0.92;

  const shelfCoord = yVert + (rockValueNoise2(sHoriz * 0.55, yVert * 0.18) - 0.5) * 0.75;
  const shelfStep = Math.floor(shelfCoord);
  const shelfFrac = shelfCoord - shelfStep;
  const crispEdge = Math.max(0, Math.min(1, shelfFrac / 0.18));
  const stepVal = (rockHash2(shelfStep, Math.floor(sHoriz * 0.35)) - 0.5) * 2.0;
  const blockVal = (rockValueNoise2(sHoriz * 0.72, yVert * 0.45) - 0.5) * 2.0;
  const ledgeSignal = stepVal * (0.65 + 0.35 * crispEdge) * 0.62 + blockVal * 0.38;

  const outwardOffsetM = Math.max(-maxAmp * 0.45, Math.min(maxAmp, (ledgeSignal + 0.22) * maxAmp * env));
  const recessT = Math.max(0, Math.min(1, -ledgeSignal));
  const aoFactor = skirtInteriorAO - recessT * skirtRecessDarken * heightFade;
  return { outwardOffsetM, aoFactor };
}

/**
 * Pure-ALU 3D world-space ridged alpine crag shader helpers (ZERO horizontal
 * stepped strata courses, ZERO dark mortar/brick outlines, ZERO cell-ID blocks).
 *
 * - Domain-warped 3D coordinates (~14m FBM, ~3.5m warp).
 * - Broad vertically stretched erosion ribs & chutes (2-octave ridged multifractal).
 * - Unaligned tilted off-axis ridged Voronoi/Worley crests (smooth F2 - F1).
 * - Strong finite-difference normal perturbation for lighting-driven 3D facets.
 * - Deep-trough crevice AO (~0.72..1.0) & upward-facing ledge dust/moss (n.y > 0.62).
 */
export const ROCK_SHADER_UNIFORMS_AND_HELPERS_GLSL = /* glsl */ `
uniform vec3 uRockBase;
uniform vec3 uRockDark;
uniform vec3 uRockLight;
uniform vec3 uRockMoss;
uniform vec3 uRockEarth;
uniform vec3 uRockGrass;
uniform vec4 uRockParams;

const vec3 RK_WEATHER_COL = vec3(0.1500, 0.1441, 0.1070); // linear #6c6a5c
const vec3 RK_SCREE_SOIL_COL = vec3(0.0953, 0.0931, 0.0545); // linear #575642 earthy alpine soil/heather
const vec3 RK_SCREE_GRAVEL_COL = vec3(0.1441, 0.1329, 0.1022); // linear #6a665a dusty alpine gravel/scree
const vec3 RK_LICHEN_DUST_COL = vec3(0.1946, 0.1878, 0.1274); // linear #7a7864 warm dusty grey / dry lichen

const float RK_CRAG_SCALE = ${STYLIZED_ROCK_TUNING.cragScale.toFixed(3)};
const float RK_RIB_STRETCH = ${STYLIZED_ROCK_TUNING.verticalRibStretch.toFixed(3)};
const float RK_DOMAIN_WARP_FREQ = ${STYLIZED_ROCK_TUNING.domainWarpFreq.toFixed(3)};
const float RK_DOMAIN_WARP_AMP = ${STYLIZED_ROCK_TUNING.domainWarpAmpM.toFixed(3)};
const float RK_VOR_CRAG_SCALE = ${STYLIZED_ROCK_TUNING.voronoiCragScale.toFixed(3)};
const float RK_BUMP_STRENGTH = ${STYLIZED_ROCK_TUNING.rockBumpStrength.toFixed(3)};
const float RK_CREVICE_AO = ${STYLIZED_ROCK_TUNING.creviceAoStrength.toFixed(3)};
const float RK_LEDGE_THRESH = ${STYLIZED_ROCK_TUNING.ledgeMossThreshold.toFixed(3)};
const float RK_LEDGE_STR = ${STYLIZED_ROCK_TUNING.ledgeMossStrength.toFixed(3)};
const float RK_WEATHER_FREQ = ${STYLIZED_ROCK_TUNING.macroWeatherFreq.toFixed(3)};
const float RK_WEATHER_STR = ${STYLIZED_ROCK_TUNING.macroWeatherStrength.toFixed(3)};
const float RK_ROCK_FADE_START = ${STYLIZED_ROCK_TUNING.rockFadeStart.toFixed(1)};
const float RK_ROCK_FADE_END = ${STYLIZED_ROCK_TUNING.rockFadeEnd.toFixed(1)};
const float RK_ROCK_THRESH = ${STYLIZED_ROCK_TUNING.rockThreshold.toFixed(3)};
const float RK_GRASS_HALF_W = ${(STYLIZED_ROCK_TUNING.grassEdgeWidth * 0.5).toFixed(4)};
const float RK_SCREE_BAND_W = ${STYLIZED_ROCK_TUNING.screeBandWidth.toFixed(3)};
const float RK_HEIGHT_BLEND_STR = ${STYLIZED_ROCK_TUNING.heightBlendStrength.toFixed(3)};
const float RK_MEADOW_DETAIL_STR = ${STYLIZED_ROCK_TUNING.meadowDetailStrength.toFixed(3)};
const float RK_MACRO_WARP_AMP = ${STYLIZED_ROCK_TUNING.grassMacroWarpAmp.toFixed(3)};
const float RK_MACRO_WARP_FREQ = ${STYLIZED_ROCK_TUNING.grassMacroWarpFreq.toFixed(3)};
const float RK_MICRO_WARP_AMP = ${STYLIZED_ROCK_TUNING.grassMicroWarpAmp.toFixed(3)};
const float RK_MICRO_WARP_FREQ = ${STYLIZED_ROCK_TUNING.grassMicroWarpFreq.toFixed(3)};
const float RK_TURF_SHADOW_W = ${STYLIZED_ROCK_TUNING.turfShadowBandWidth.toFixed(3)};
const float RK_TURF_SHADOW_DARK = ${STYLIZED_ROCK_TUNING.turfShadowDarken.toFixed(3)};
const float RK_TURF_MIN_M = ${STYLIZED_ROCK_TUNING.turfLipMinM.toFixed(3)};
const float RK_TURF_MAX_M = ${STYLIZED_ROCK_TUNING.turfLipMaxM.toFixed(3)};
const float RK_TURF_CUTOFF = ${STYLIZED_ROCK_TUNING.turfCutoffWidth.toFixed(3)};

float rkHash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

vec2 rkHash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float rkHash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

float rkNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(rkHash21(i), rkHash21(i + vec2(1.0, 0.0)), u.x),
    mix(rkHash21(i + vec2(0.0, 1.0)), rkHash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float rkNoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = rkHash31(i);
  float n100 = rkHash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = rkHash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = rkHash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = rkHash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = rkHash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = rkHash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = rkHash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
}

float rkFbm2(vec2 p) {
  float v = rkNoise2(p) * 0.60;
  p = p * 2.03 + vec2(11.7, 5.3);
  v += rkNoise2(p) * 0.28;
  p = p * 2.11 + vec2(3.9, 17.1);
  v += rkNoise2(p) * 0.12;
  return v;
}

float rkFbm3D(vec3 p) {
  float v = rkNoise3(p) * 0.66;
  p = p * 2.05 + vec3(11.3, 5.7, 8.9);
  v += rkNoise3(p) * 0.34;
  return v;
}

/**
 * Smooth ridged Voronoi/Worley crest height (F2 - F1) with ZERO dark grout
 * lines and ZERO flat cell-ID blocks.
 */
float rkVoronoiRidge(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 o = rkHash22(i + g);
      vec2 r = g + (0.14 + 0.72 * o) - f;
      float d = length(r);
      if (d < d1) {
        d2 = d1;
        d1 = d;
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  return smoothstep(0.0, 0.72, d2 - d1);
}

/**
 * 3D world-space alpine bedrock heightfield with zero horizontal row alignment:
 * 1) ~14m 3D FBM domain warp (~3.5m amp)
 * 2) 2-octave ridged multifractal vertical erosion ribs & chutes
 * 3) Off-axis tilted ridged Voronoi crag facets (~5-8m scale)
 */
float rockHeight(vec3 p) {
  vec3 wp = p * RK_DOMAIN_WARP_FREQ;
  vec3 warp = vec3(
    rkFbm3D(wp + vec3(0.0, 1.7, 3.2)) - 0.5,
    rkFbm3D(wp + vec3(5.2, 1.3, 8.1)) - 0.5,
    rkFbm3D(wp + vec3(2.8, 9.4, 4.6)) - 0.5
  ) * (2.0 * RK_DOMAIN_WARP_AMP);
  vec3 q = p + warp;

  // Vertically stretched ridged multifractal ribs & erosion gullies
  vec3 ribCoord = q * vec3(RK_CRAG_SCALE, RK_CRAG_SCALE * RK_RIB_STRETCH, RK_CRAG_SCALE);
  float r0 = 1.0 - abs(rkNoise3(ribCoord) * 2.0 - 1.0);
  float r1 = 1.0 - abs(rkNoise3(ribCoord * 2.13 + vec3(7.3, 3.1, 5.7)) * 2.0 - 1.0);
  float ribs = r0 * r0 * 0.64 + r1 * r1 * 0.36;

  // Secondary unaligned tilted angular crag facets (~5-8m scale)
  vec2 vpA = vec2(q.x * 0.84 + q.y * 0.39 - q.z * 0.37, q.y * 0.86 - q.x * 0.34 + q.z * 0.38) * RK_VOR_CRAG_SCALE;
  vec2 vpB = vec2(q.z * 0.82 - q.y * 0.41 + q.x * 0.39, q.y * 0.84 + q.z * 0.36 - q.x * 0.40) * RK_VOR_CRAG_SCALE;
  float crags = rkVoronoiRidge(vpA) * 0.54 + rkVoronoiRidge(vpB + vec2(4.7, 9.2)) * 0.46;

  return clamp(ribs * 0.58 + crags * 0.42, 0.0, 1.0);
}

float rkMacroGrassHeight(vec3 worldPos) {
  float n1 = rkNoise2(worldPos.xz * 0.045 + vec2(3.7, 9.1));
  float n2 = rkNoise2(worldPos.xz * 0.16 + vec2(17.3, 4.9));
  return n1 * 0.62 + n2 * 0.38;
}

/** Close-range (~1-2m) micro turf & soil relief heightfield for nearby slopes. */
float rkMicroTurfHeight(vec3 worldPos) {
  float m1 = rkNoise2(worldPos.xz * 0.58 + vec2(worldPos.y * 0.24, 5.1));
  float m2 = rkNoise2(worldPos.xz * 1.28 + vec2(14.7, worldPos.y * 0.52));
  return m1 * 0.60 + m2 * 0.40;
}

/**
 * Multi-scale alpine hillside turf & ground detail (faded smoothly out by 380m):
 * - Macro vegetation mottling (~24-45m world scale): sunlit olive meadow,
 *   deeper alpine scrub/pine-shadow green, and slope/aspect-biased warm dry grass.
 * - Mid-scale turf & runoff breakup (~4-9m scale): subtly vertically stretched
 *   erosion/runoff streaks + clumpy vegetation variation.
 * - Close-range micro-grain (~1-2m scale, faded out by ~160m): +-8-10% granular
 *   turf/soil brightness jitter.
 */
vec3 applyAlpineMeadowDetail(vec3 baseGrass, vec3 worldPos, vec3 worldNormal, float camDist) {
  float steepness = clamp(1.0 - abs(worldNormal.y), 0.0, 1.0);
  float sunAspect = clamp(dot(worldNormal, normalize(vec3(0.55, 0.65, 0.52))), 0.0, 1.0);

  // 1) Macro vegetation mottling (~24-45m world scale)
  float macroA = rkNoise2(worldPos.xz * 0.025 + vec2(4.7, 11.3));
  float macroB = rkNoise2(worldPos.xz * 0.042 + vec2(17.9, 6.2));
  float macroMix = macroA * 0.62 + macroB * 0.38;

  vec3 deepScrub = baseGrass * vec3(0.76, 0.85, 0.74);
  vec3 sunlitOlive = baseGrass * vec3(1.12, 1.10, 0.86);
  float dryNoise = rkNoise2(worldPos.xz * 0.036 + vec2(29.3, 19.1));
  float dryMask = smoothstep(0.54, 0.86, dryNoise + steepness * 0.22 + (sunAspect - 0.5) * 0.16);
  vec3 dryTone = mix(baseGrass * vec3(1.15, 1.04, 0.78), RK_SCREE_SOIL_COL * 1.45, 0.28);

  vec3 varied = mix(deepScrub, baseGrass, smoothstep(0.18, 0.52, macroMix));
  varied = mix(varied, sunlitOlive, smoothstep(0.50, 0.86, macroMix + (sunAspect - 0.5) * 0.18));
  varied = mix(varied, dryTone, dryMask * (0.24 + 0.26 * steepness));

  // 2) Mid-scale turf & slightly vertically stretched runoff breakup (~4-9m scale)
  vec2 runoffUv = vec2(
    (worldPos.x * 0.78 + worldPos.z * 0.62) * 0.16,
    worldPos.y * 0.08 + (worldPos.z * 0.78 - worldPos.x * 0.62) * 0.13
  ) + vec2(macroA * 1.35, macroB * 1.05);
  float runoffStreak = rkNoise2(runoffUv + vec2(3.1, 7.4));
  float clump = rkNoise2(worldPos.xz * 0.22 + vec2(19.1, 3.4) + vec2(runoffStreak * 0.65));
  float midSignal = clump * 0.58 + runoffStreak * 0.42;
  float midContrast = mix(0.11, 0.22, smoothstep(0.06, 0.38, steepness));
  varied *= (1.0 + (midSignal - 0.5) * 2.0 * midContrast);
  float tuftShade = 1.0 - smoothstep(0.16, 0.48, clump);
  varied = mix(varied, varied * vec3(0.88, 0.92, 0.84), tuftShade * (0.14 + 0.16 * steepness));

  // 3) Close-range micro-grain (~1-2m scale, faded out by ~160m)
  float microFade = (1.0 - smoothstep(65.0, 160.0, camDist)) * RK_MEADOW_DETAIL_STR;
  if (microFade > 0.005) {
    float g1 = rkNoise2(worldPos.xz * 0.68 + vec2(worldPos.y * 0.35, 13.4));
    float g2 = rkNoise2(worldPos.xz * 1.65 + vec2(27.1, worldPos.y * 0.85));
    float microJitter = (g1 * 0.56 + g2 * 0.44 - 0.5) * 2.0;
    varied *= (1.0 + microJitter * 0.095 * microFade);
  }

  float strength = mix(0.52, 0.86, smoothstep(0.06, 0.38, steepness));
  return clamp(mix(baseGrass, varied, strength), 0.02, 1.0);
}

/** Backwards-compatible wrapper for hillside meadow breakup. */
vec3 applyGrassSlopeBreakup(vec3 baseGrass, vec3 worldPos, float steepness) {
  float estUp = clamp(1.0 - steepness, 0.0, 1.0);
  float estHoriz = sqrt(max(0.0, 1.0 - estUp * estUp));
  return applyAlpineMeadowDetail(baseGrass, worldPos, vec3(estHoriz, estUp, 0.0), 40.0);
}

/**
 * 3-zone alpine transition (Meadow -> Harmonized Mossy Edge -> Granular Scree/Soil -> Bare Crag).
 */
vec3 applyScreeAndRockTransition(
  vec3 meadowCol,
  vec3 cragCol,
  vec3 worldPos,
  float camDist,
  float grassApron,
  float soilBlend,
  float cragBlend
) {
  // Color-harmonize bright green grass along the outer edge of the soil skirt toward darker mossy olive
  float grassLum = dot(meadowCol, vec3(0.299, 0.587, 0.114));
  vec3 mossyOlive = mix(meadowCol, vec3(grassLum * 0.88, grassLum * 0.90, grassLum * 0.72), 0.42) * vec3(0.84, 0.86, 0.76);
  vec3 edgeGrass = mix(meadowCol, mossyOlive, grassApron);

  // Intermediate alpine soil / scree / dry heather skirt with fine pebble grain
  float mossStr = uRockParams.w;
  vec3 screeSoilBase = mix(RK_SCREE_SOIL_COL, uRockEarth * 1.12, 0.32 * (1.0 - mossStr));
  float screeMacro = rkNoise2(worldPos.xz * 0.38 + vec2(worldPos.y * 0.16, 7.3));
  float pebbleFade = 1.0 - smoothstep(65.0, 180.0, camDist);
  float pebbleA = rkNoise2(worldPos.xz * 2.4 + vec2(worldPos.y * 1.3, 3.1));
  float pebbleB = rkNoise2(worldPos.xz * 6.2 + vec2(11.9, worldPos.y * 3.4));
  float pebbleGrain = (pebbleA * 0.55 + pebbleB * 0.45 - 0.5) * 2.0 * pebbleFade;
  vec3 screeCol = mix(screeSoilBase, RK_SCREE_GRAVEL_COL, clamp(screeMacro * 0.72 + pebbleA * 0.32, 0.0, 1.0));
  screeCol *= (1.0 + pebbleGrain * 0.16);

  vec3 withScree = mix(edgeGrass, screeCol, soilBlend);
  return mix(withScree, cragCol, cragBlend);
}

float rkTurfOverhangMask(vec3 worldPos, float dropM) {
  float horiz = worldPos.x * 0.71 + worldPos.z * 0.70;
  float jagA = rkNoise2(vec2(horiz * 0.95 + 4.1, 1.7));
  float jagB = rkNoise2(vec2(horiz * 2.85 + 9.3, 5.2));
  float lipReach = mix(RK_TURF_MIN_M, RK_TURF_MAX_M, clamp(jagA * 0.68 + jagB * 0.32, 0.0, 1.0));
  return 1.0 - smoothstep(max(0.01, lipReach - RK_TURF_CUTOFF * 0.5), lipReach + RK_TURF_CUTOFF * 0.5, max(0.0, dropM));
}

struct CliffRockSample {
  vec3 albedo;
  float mossMask;
  float creviceAO;
  float grit;
  float lipNoise;
  vec3 perturbedWorldNormal;
};

/**
 * Evaluates natural fractured alpine bedrock with lighting-driven 3D facets,
 * softened trough crevice AO, upward-facing warm dust/dry lichen micro-ledges,
 * and 20-30m macro weathering.
 * - includeTurfLip: true only for uncovered embankment tops (false beneath masonry wall lips).
 */
CliffRockSample evalStylizedTriplanarRock(
  vec3 worldPos,
  vec3 worldNormal,
  float dropM,
  float rockHeightM,
  bool includeTurfLip
) {
  CliffRockSample res;
  float ridgeSharp = uRockParams.z;
  float mossStrength = uRockParams.w;

  // Compute 3D heightfield + 4-tap finite-difference gradient ONCE per pixel
  float h0 = rockHeight(worldPos);
  float eps = 0.55;
  float hx = rockHeight(worldPos + vec3(eps, 0.0, 0.0));
  float hy = rockHeight(worldPos + vec3(0.0, eps, 0.0));
  float hz = rockHeight(worldPos + vec3(0.0, 0.0, eps));
  vec3 grad = vec3(h0 - hx, h0 - hy, h0 - hz) / eps;

  vec3 baseN = normalize(worldNormal);
  vec3 tangGrad = grad - baseN * dot(grad, baseN);
  float bumpGain = RK_BUMP_STRENGTH * (2.6 + 1.1 * ridgeSharp);
  vec3 pertN = normalize(baseN + tangGrad * bumpGain);

  // Subtle value shift from softened dark slate -> mid slate -> highlight crest
  vec3 softDark = mix(uRockDark, uRockBase, 0.14);
  vec3 rockCol = mix(softDark, uRockBase, smoothstep(0.10, 0.56, h0));
  rockCol = mix(rockCol, uRockLight, smoothstep(0.60, 0.94, h0) * 0.56);

  // Slow 20-30m macro weathering (cool slate vs slightly warmer grey-brown)
  float macroWeather = rkFbm2(worldPos.xz * RK_WEATHER_FREQ + vec2(worldPos.y * 0.025, 5.4));
  vec3 warmSlate = mix(rockCol, RK_WEATHER_COL, RK_WEATHER_STR);
  vec3 coolSlate = rockCol * vec3(0.95, 0.98, 1.04);
  rockCol = mix(coolSlate, warmSlate, smoothstep(0.32, 0.78, macroWeather));

  // Softened crevice AO inside deep erosion troughs (~0.79..1.0, avoids harsh black crush)
  float troughMask = smoothstep(0.04, 0.42, h0);
  float creviceAO = mix(1.0 - RK_CREVICE_AO, 1.0, troughMask);
  rockCol *= creviceAO;

  // Subtle dusty warm-grey / dry lichen tint on upward-facing micro-ledges (pertN.y > 0.55)
  float ledgeMask = smoothstep(RK_LEDGE_THRESH, RK_LEDGE_THRESH + 0.24, pertN.y);
  float lichenPatch = rkNoise2(worldPos.xz * 0.48 + vec2(worldPos.y * 0.22, 13.7));
  vec3 dustyLichen = mix(RK_SCREE_GRAVEL_COL * 1.06, RK_LICHEN_DUST_COL, smoothstep(0.28, 0.78, lichenPatch));
  vec3 ledgeCol = mix(dustyLichen, uRockMoss * 0.92, 0.28 * mossStrength);
  rockCol = mix(rockCol, ledgeCol, ledgeMask * RK_LEDGE_STR * (0.55 + 0.45 * mossStrength));

  float turfMask = 0.0;
  float lipNoise = rkNoise2(vec2((worldPos.x + worldPos.z) * 0.55, 2.3));
  if (includeTurfLip) {
    turfMask = rkTurfOverhangMask(worldPos, dropM);
    float sodVis = 0.35 + 0.65 * smoothstep(0.08, 0.55, mossStrength);
    float sodShade = 0.88 + 0.16 * step(0.5, rkNoise2(worldPos.xz * 1.6));
    vec3 sodCol = mix(uRockEarth, uRockGrass * sodShade, sodVis);
    float underLipShadow = smoothstep(0.0, 0.14, dropM) * (1.0 - smoothstep(0.14, 0.42, dropM));
    rockCol *= mix(1.0, 0.84, underLipShadow * (1.0 - turfMask));
    rockCol = mix(rockCol, sodCol, turfMask);
  }

  float safeDrop = max(0.0, dropM);
  float distFromBase = max(0.0, rockHeightM - safeDrop);
  float baseAO = mix(0.88, 1.0, smoothstep(0.0, 1.2, distFromBase));
  rockCol *= baseAO;

  res.albedo = rockCol;
  res.mossMask = clamp(turfMask + ledgeMask * RK_LEDGE_STR, 0.0, 1.0);
  res.creviceAO = 1.0 - troughMask;
  res.grit = h0;
  res.lipNoise = lipNoise;
  res.perturbedWorldNormal = pertN;
  return res;
}

/** Backwards-compatible wrapper used by existing callers without explicit worldNormal. */
CliffRockSample evalProceduralCliffRock(vec3 worldPos, float dropM, float rockHeightM) {
  return evalStylizedTriplanarRock(worldPos, vec3(0.7071, 0.0, 0.7071), dropM, rockHeightM, true);
}
`;

/**
 * Smooth 20m terrain slope + distance pre-gate (NO dFdx/dFdy geometric face seams).
 * Computes `rockDistFade` and the cheap warped slope pre-mask `rockWeight` BEFORE
 * evaluating the heavy 3D rock heightfield so flat meadows and distant mountains
 * (> rockFadeEnd) early-out completely.
 */
export function buildTerrainSlopeEdgeGlsl(
  worldPosVar: string,
  worldNormalVar: string,
  camDistVar = 'camDist'
): string {
  return /* glsl */ `
float tnEffectiveUp = normalize(${worldNormalVar}).y;
float rockDistFade = 1.0 - smoothstep(RK_ROCK_FADE_START, RK_ROCK_FADE_END, ${camDistVar});
float tnWarpedUp = tnEffectiveUp;
float tnSlopeMask = 1.0;
float tnRockWeight = 0.0;
float tnScreeMask = 0.0;
float tnLipShadowMul = 1.0;
float rockWeight = 0.0;
if (rockDistFade > 0.002) {
  vec2 tnDomainShift = vec2(
    rkNoise2(${worldPosVar}.xz * (RK_MACRO_WARP_FREQ * 0.62) + vec2(3.1, 7.7)),
    rkNoise2(${worldPosVar}.xz * (RK_MACRO_WARP_FREQ * 0.62) + vec2(11.3, 2.9))
  ) - 0.5;
  float tnMacroWarp = (rkFbm2((${worldPosVar}.xz + tnDomainShift * 9.0) * RK_MACRO_WARP_FREQ + vec2(5.1, 13.7)) - 0.5) * 2.0;
  float tnMicroWarp = (rkNoise2(${worldPosVar}.xz * RK_MICRO_WARP_FREQ + vec2(2.3, 8.9)) - 0.5) * 2.0;
  tnWarpedUp = tnEffectiveUp + tnMacroWarp * RK_MACRO_WARP_AMP + tnMicroWarp * RK_MICRO_WARP_AMP;
  float tnPreUpper = RK_ROCK_THRESH + RK_SCREE_BAND_W * 0.85 + 0.5 * RK_HEIGHT_BLEND_STR + 0.04;
  float tnPreLower = RK_ROCK_THRESH - RK_SCREE_BAND_W * 0.55;
  rockWeight = (1.0 - smoothstep(tnPreLower, tnPreUpper, tnWarpedUp)) * rockDistFade;
  tnSlopeMask = 1.0 - (1.0 - smoothstep(RK_ROCK_THRESH - RK_GRASS_HALF_W, RK_ROCK_THRESH + RK_GRASS_HALF_W, tnWarpedUp)) * rockDistFade;
}
`;
}

/**
 * Screen-space derivative hard-faceted normal snippet for subdivided spline rock skirts ONLY.
 * Produces crisp low-poly planar lighting without un-indexing BufferGeometry.
 */
export function buildFacetedSkirtNormalGlsl(
  worldPosVar: string,
  interpWorldNormalVar: string,
  rockBlendVar: string
): string {
  return /* glsl */ `
if (${rockBlendVar} > 0.01) {
  vec3 rkDdx = dFdx(${worldPosVar});
  vec3 rkDdy = dFdy(${worldPosVar});
  vec3 rkCross = cross(rkDdx, rkDdy);
  float rkLen = length(rkCross);
  if (rkLen > 1e-6) {
    vec3 flatNormal = rkCross / rkLen;
    if (dot(flatNormal, ${interpWorldNormalVar}) < 0.0) {
      flatNormal = -flatNormal;
    }
    vec3 flatViewN = normalize((viewMatrix * vec4(flatNormal, 0.0)).xyz + vec3(0.0, 0.0, 1e-4));
    normal = normalize(mix(normal, flatViewN, ${rockBlendVar}));
  }
}
`;
}

/**
 * Pure-ALU world-space normal perturbation snippet for the main 20m terrain mesh.
 * - Reuses the already-computed `rockWorldNormalVar` from `evalStylizedTriplanarRock`
 *   so `rockHeight()` runs only ONCE per fragment inside the dynamic rock branch.
 * - Applies distance-faded macro hillside bump (< 380m) + close-range ~1-2m micro
 *   turf/soil bump (< 160m) on nearby slopes, skipping distant terrain completely.
 * - Zero dFdx/dFdy seams.
 */
export function buildTerrainRockNormalPerturbGlsl(
  worldPosVar: string,
  worldNormalVar: string,
  rockWeightVar: string,
  rockWorldNormalVar?: string,
  camDistVar = 'camDist'
): string {
  const rockNormalExpr = rockWorldNormalVar
    ? `normalize(${rockWorldNormalVar})`
    : `normalize(${worldNormalVar})`;
  return /* glsl */ `
{
  vec3 tnBase = normalize(${worldNormalVar});
  vec3 tnFinalW = tnBase;
  float tnRockW = clamp(${rockWeightVar}, 0.0, 1.0);
  float tnGrassW = 1.0 - tnRockW;
  float tnMacroBumpFade = (1.0 - smoothstep(200.0, 380.0, ${camDistVar})) * RK_MEADOW_DETAIL_STR;
  if (tnGrassW > 0.01 && tnMacroBumpFade > 0.005) {
    float tnSteepG = clamp(1.0 - abs(tnBase.y), 0.0, 1.0);
    float gmE = 2.4;
    float gm0 = rkMacroGrassHeight(${worldPosVar});
    float gmx = rkMacroGrassHeight(${worldPosVar} + vec3(gmE, 0.0, 0.0));
    float gmz = rkMacroGrassHeight(${worldPosVar} + vec3(0.0, 0.0, gmE));
    float gmAmp = mix(0.28, 0.62, smoothstep(0.08, 0.42, tnSteepG)) * tnMacroBumpFade;
    vec3 grassGrad = vec3(gm0 - gmx, 0.0, gm0 - gmz) * gmAmp;

    float tnMicroBumpFade = (1.0 - smoothstep(60.0, 160.0, ${camDistVar})) * RK_MEADOW_DETAIL_STR;
    if (tnMicroBumpFade > 0.005) {
      float mfE = 0.65;
      float mf0 = rkMicroTurfHeight(${worldPosVar});
      float mfx = rkMicroTurfHeight(${worldPosVar} + vec3(mfE, 0.0, 0.0));
      float mfz = rkMicroTurfHeight(${worldPosVar} + vec3(0.0, 0.0, mfE));
      float mfAmp = mix(0.22, 0.36, smoothstep(0.06, 0.38, tnSteepG)) * tnMicroBumpFade;
      grassGrad += vec3(mf0 - mfx, 0.0, mf0 - mfz) * mfAmp;
    }

    vec3 gmTang = grassGrad - tnBase * dot(grassGrad, tnBase);
    tnFinalW = normalize(tnBase + gmTang);
  }
  if (tnRockW > 0.01) {
    tnFinalW = normalize(mix(tnFinalW, ${rockNormalExpr}, tnRockW));
  }
  normal = normalize((viewMatrix * vec4(tnFinalW, 0.0)).xyz + vec3(0.0, 0.0, 1e-4));
}
`;
}

/**
 * Derivative-free view-space normal perturbation helper retained for backwards
 * compatibility with external callers and tests.
 */
export function buildRockNormalPerturbGlsl(worldPosVar: string, strengthVar: string): string {
  return /* glsl */ `
if (${strengthVar} > 0.01) {
  float rkH0 = rockHeight(${worldPosVar});
  float rkE = 0.55;
  float rkHx = rockHeight(${worldPosVar} + vec3(rkE, 0.0, 0.0));
  float rkHy = rockHeight(${worldPosVar} + vec3(0.0, rkE, 0.0));
  float rkHz = rockHeight(${worldPosVar} + vec3(0.0, 0.0, rkE));
  vec3 rkBumpObj = (vec3(rkH0 - rkHx, rkH0 - rkHy, rkH0 - rkHz) / rkE) * (RK_BUMP_STRENGTH * 1.8);
  vec3 rkBumpView = normalize((viewMatrix * vec4(rkBumpObj, 0.0)).xyz + vec3(0.0, 0.0, 1e-4));
  normal = normalize(mix(normal, normalize(normal + rkBumpView * 0.72), ${strengthVar}));
}
`;
}
