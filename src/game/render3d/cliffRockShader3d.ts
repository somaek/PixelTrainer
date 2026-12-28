import * as THREE from 'three';
import type { SceneryBiomeId, SceneryPresetId } from '../types.ts';
import {
  CLIFF_ROCK_ATLAS_TUNING,
  TERRAIN_DETAIL_TUNING,
  buildCliffRockDetailTextures,
  buildTerrainDetailTextures,
  getOrCreateCliffRockDetailTextures,
  getOrCreateTerrainDetailTextures,
  synthesizeSeamlessCliffRockBuffers,
  synthesizeSeamlessTerrainDetailBuffers,
  type CliffRockDetailTexturePair,
  type TerrainDetailTexturePair,
} from './terrainDetailTextures3d.ts';

export {
  CLIFF_ROCK_ATLAS_TUNING,
  TERRAIN_DETAIL_TUNING,
  buildCliffRockDetailTextures,
  buildTerrainDetailTextures,
  getOrCreateCliffRockDetailTextures,
  getOrCreateTerrainDetailTextures,
  synthesizeSeamlessCliffRockBuffers,
  synthesizeSeamlessTerrainDetailBuffers,
  type CliffRockDetailTexturePair,
  type TerrainDetailTexturePair,
};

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
  /** Startup-generated seamless 512x512 detail albedo + height texture */
  uTerrainDetailAlbedo: { value: THREE.DataTexture };
  /** Startup-generated seamless 512x512 tangent-space detail normal map */
  uTerrainDetailNormal: { value: THREE.DataTexture };
  /** Startup-generated seamless 512x512 cliff rock packed-mask texture */
  uCliffRockPack: { value: THREE.DataTexture };
  /** Startup-generated seamless 512x512 tangent-space cliff rock normal map */
  uCliffRockNormal: { value: THREE.DataTexture };
}

export function buildRockShaderUniforms(
  biomeId: SceneryBiomeId | SceneryPresetId | string,
  landColorHex: string,
  baseElevM?: number,
  maxAnisotropy: number = TERRAIN_DETAIL_TUNING.anisotropy
): RockShaderUniforms {
  const resolved = resolveRockBiomeId(biomeId, baseElevM);
  const spec = REGIONAL_ROCK_PALETTES[resolved];
  const grassTint = new THREE.Color(landColorHex).lerp(
    new THREE.Color(spec.mossHex),
    resolved === 'arid' || resolved === 'desert' ? 0.22 : 0.30
  );
  const detailPair = getOrCreateTerrainDetailTextures(maxAnisotropy);
  const cliffPair = getOrCreateCliffRockDetailTextures(maxAnisotropy);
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
    uTerrainDetailAlbedo: { value: detailPair.albedoMap },
    uTerrainDetailNormal: { value: detailPair.normalMap },
    uCliffRockPack: { value: cliffPair.rockPackMap },
    uCliffRockNormal: { value: cliffPair.rockNormalMap },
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
uniform sampler2D uTerrainDetailAlbedo;
uniform sampler2D uTerrainDetailNormal;
uniform sampler2D uCliffRockPack;
uniform sampler2D uCliffRockNormal;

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

const float TD_CLOSE_INV = ${(1.0 / TERRAIN_DETAIL_TUNING.closeTileMeters).toFixed(6)};
const float TD_MACRO_INV = ${(1.0 / TERRAIN_DETAIL_TUNING.macroTileMeters).toFixed(6)};
const float TD_MACRO_COS = ${Math.cos((TERRAIN_DETAIL_TUNING.macroRotationDeg * Math.PI) / 180).toFixed(6)};
const float TD_MACRO_SIN = ${Math.sin((TERRAIN_DETAIL_TUNING.macroRotationDeg * Math.PI) / 180).toFixed(6)};
const float TD_ALBEDO_CONTRAST = ${TERRAIN_DETAIL_TUNING.albedoContrast.toFixed(4)};
const float TD_NORMAL_STR = ${TERRAIN_DETAIL_TUNING.detailNormalStrength.toFixed(4)};
const float TD_CLOSE_FADE_START = ${TERRAIN_DETAIL_TUNING.closeFadeStart.toFixed(1)};
const float TD_CLOSE_FADE_END = ${TERRAIN_DETAIL_TUNING.closeFadeEnd.toFixed(1)};
const float TD_MACRO_FADE_START = ${TERRAIN_DETAIL_TUNING.macroFadeStart.toFixed(1)};
const float TD_MACRO_FADE_END = ${TERRAIN_DETAIL_TUNING.macroFadeEnd.toFixed(1)};
const float TD_RIDGE_SCREE_BOOST = ${TERRAIN_DETAIL_TUNING.ridgeScreeBoost.toFixed(4)};
const float TD_MATTE_ROUGHNESS = ${TERRAIN_DETAIL_TUNING.roughness.toFixed(3)};

const float CR_MACRO_INV = ${(1.0 / CLIFF_ROCK_ATLAS_TUNING.macroTileMeters).toFixed(6)};
const float CR_MACRO_COS = ${Math.cos((CLIFF_ROCK_ATLAS_TUNING.macroRotationDeg * Math.PI) / 180).toFixed(6)};
const float CR_MACRO_SIN = ${Math.sin((CLIFF_ROCK_ATLAS_TUNING.macroRotationDeg * Math.PI) / 180).toFixed(6)};
const float CR_MEGA_INV = ${(1.0 / CLIFF_ROCK_ATLAS_TUNING.megaTileMeters).toFixed(6)};
const float CR_MEGA_COS = ${Math.cos((CLIFF_ROCK_ATLAS_TUNING.megaRotationDeg * Math.PI) / 180).toFixed(6)};
const float CR_MEGA_SIN = ${Math.sin((CLIFF_ROCK_ATLAS_TUNING.megaRotationDeg * Math.PI) / 180).toFixed(6)};
const float CR_CLOSE_INV = ${(1.0 / CLIFF_ROCK_ATLAS_TUNING.closeTileMeters).toFixed(6)};
const float CR_CLOSE_COS = ${Math.cos((CLIFF_ROCK_ATLAS_TUNING.closeRotationDeg * Math.PI) / 180).toFixed(6)};
const float CR_CLOSE_SIN = ${Math.sin((CLIFF_ROCK_ATLAS_TUNING.closeRotationDeg * Math.PI) / 180).toFixed(6)};
const float CR_CLOSE_FADE_START = ${CLIFF_ROCK_ATLAS_TUNING.closeFadeStart.toFixed(1)};
const float CR_CLOSE_FADE_END = ${CLIFF_ROCK_ATLAS_TUNING.closeFadeEnd.toFixed(1)};
const float CR_FAR_INV = ${(1.0 / CLIFF_ROCK_ATLAS_TUNING.farCliffTileMeters).toFixed(6)};
const float CR_FAR_MEGA_INV = ${(1.0 / CLIFF_ROCK_ATLAS_TUNING.farMegaTileMeters).toFixed(6)};
const float CR_FAR_MEGA_COS = ${Math.cos((CLIFF_ROCK_ATLAS_TUNING.farMegaRotationDeg * Math.PI) / 180).toFixed(6)};
const float CR_FAR_MEGA_SIN = ${Math.sin((CLIFF_ROCK_ATLAS_TUNING.farMegaRotationDeg * Math.PI) / 180).toFixed(6)};
const float CR_FAR_FADE_START = ${CLIFF_ROCK_ATLAS_TUNING.farCliffFadeStart.toFixed(1)};
const float CR_FAR_FADE_END = ${CLIFF_ROCK_ATLAS_TUNING.farCliffFadeEnd.toFixed(1)};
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

struct TerrainDetailSample {
  vec3 albedo;
  vec2 tangentXY;
  float height;
  float closeFade;
  float macroFade;
};

vec3 computeSlopeCompensatedDetailPos(vec3 worldPos, vec3 worldNormal) {
  return vec3(
    worldPos.x - worldNormal.x * (worldPos.y * 0.58),
    worldPos.y,
    worldPos.z - worldNormal.z * (worldPos.y * 0.58)
  );
}

/**
 * Dual-scale hardware-mipmapped alpine turf detail lookup (replaces heavy per-pixel FBM):
 * - Macro pasture/heather scale (~31m, rotated 37 deg) faded cleanly across 320-440m.
 * - Close tussock/soil scale (~7.5m) faded cleanly across 180-260m.
 * Guarded by macroFade/closeFade so distant mountains skip texture reads completely.
 */
TerrainDetailSample sampleDualScaleTerrainDetail(vec3 worldPos, float camDist) {
  TerrainDetailSample ds;
  ds.albedo = vec3(0.5);
  ds.tangentXY = vec2(0.0);
  ds.height = 0.5;
  ds.macroFade = 1.0 - smoothstep(TD_MACRO_FADE_START, TD_MACRO_FADE_END, camDist);
  ds.closeFade = 1.0 - smoothstep(TD_CLOSE_FADE_START, TD_CLOSE_FADE_END, camDist);

  if (ds.macroFade <= 0.005) {
    return ds;
  }

  vec2 macroXZ = vec2(
    worldPos.x * TD_MACRO_COS - worldPos.z * TD_MACRO_SIN,
    worldPos.x * TD_MACRO_SIN + worldPos.z * TD_MACRO_COS
  );
  vec2 macroUv = macroXZ * TD_MACRO_INV;
  vec4 macroAlb = texture2D(uTerrainDetailAlbedo, macroUv);
  vec2 macroN = texture2D(uTerrainDetailNormal, macroUv).xy * 2.0 - 1.0;
  // Counter-rotate macro tangent normal by -37 deg back into world XZ frame
  vec2 macroWorldN = vec2(
    macroN.x * TD_MACRO_COS + macroN.y * TD_MACRO_SIN,
    -macroN.x * TD_MACRO_SIN + macroN.y * TD_MACRO_COS
  );

  vec3 dualAlb = macroAlb.rgb;
  float dualH = macroAlb.a;
  vec2 dualXY = macroWorldN * 0.62;

  if (ds.closeFade > 0.005) {
    vec2 closeUv = worldPos.xz * TD_CLOSE_INV;
    vec4 closeAlb = texture2D(uTerrainDetailAlbedo, closeUv);
    vec2 closeN = texture2D(uTerrainDetailNormal, closeUv).xy * 2.0 - 1.0;
    dualAlb = mix(macroAlb.rgb, macroAlb.rgb * 0.44 + closeAlb.rgb * 0.56, ds.closeFade);
    dualH = mix(macroAlb.a, macroAlb.a * 0.42 + closeAlb.a * 0.58, ds.closeFade);
    dualXY += closeN * (0.76 * ds.closeFade);
  }

  ds.albedo = dualAlb;
  ds.tangentXY = dualXY;
  ds.height = dualH;
  return ds;
}

/**
 * Applies crisp dual-scale tiled albedo modulation (+-18-25% contrast biased toward
 * alpine olive/heather) plus subtle early scree/thin-soil mottling on steeper/convex ridges.
 */
vec3 applyAlpineMeadowDetailSample(
  vec3 baseGrass,
  TerrainDetailSample ds,
  vec3 worldNormal
) {
  float detailWeight = ds.macroFade * RK_MEADOW_DETAIL_STR;
  if (detailWeight <= 0.005) {
    return baseGrass;
  }

  float steepness = clamp(1.0 - abs(worldNormal.y), 0.0, 1.0);
  vec3 centered = (ds.albedo - vec3(0.5)) * 2.0;

  // Rich saturation-preserving alpine turf modulation (avoids chalky Screen washout on sunlit hills)
  float contrastScale = TD_ALBEDO_CONTRAST * (0.95 + steepness * 0.25);
  vec3 lushHollow = baseGrass * vec3(0.76, 0.84, 0.74);
  vec3 sunlitCrown = baseGrass * vec3(1.20, 1.15, 0.96);
  float turfT = clamp(0.5 + dot(centered, vec3(0.35, 0.45, 0.20)) * (contrastScale * 2.1), 0.0, 1.0);
  vec3 varied = mix(lushHollow, sunlitCrown, turfT);

  // Subtle olive/heather richness: cool deeper pockets in hollows, warm olive/heather on crests
  float pocketMask = 1.0 - smoothstep(0.18, 0.50, ds.height);
  float crestMask = smoothstep(0.54, 0.86, ds.height);
  varied = mix(varied, varied * vec3(0.84, 0.90, 0.80), pocketMask * 0.32);
  varied = mix(varied, varied * vec3(1.08, 1.04, 0.88), crestMask * 0.24);

  // Subtle early scree / thin-soil mottling on steeper or convex grassy ridges
  float ridgeBreak = smoothstep(0.14, 0.44, steepness + (ds.height - 0.5) * 0.32) *
                     smoothstep(0.48, 0.84, ds.height);
  vec3 thinSoilCol = mix(RK_SCREE_SOIL_COL * 1.25, RK_SCREE_GRAVEL_COL * 1.05, smoothstep(0.55, 0.88, ds.height));
  varied = mix(varied, thinSoilCol, ridgeBreak * TD_RIDGE_SCREE_BOOST * (0.65 + 0.55 * steepness));

  return clamp(mix(baseGrass, varied, detailWeight), 0.02, 1.0);
}

/**
 * Multi-scale alpine hillside turf & ground detail driven by startup-generated
 * seamless 512x512 detail albedo + normal maps (faded cleanly by 440m).
 */
vec3 applyAlpineMeadowDetail(vec3 baseGrass, vec3 worldPos, vec3 worldNormal, float camDist) {
  TerrainDetailSample ds = sampleDualScaleTerrainDetail(computeSlopeCompensatedDetailPos(worldPos, normalize(worldNormal)), camDist);
  return applyAlpineMeadowDetailSample(baseGrass, ds, worldNormal);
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

vec2 rkWarpCliffPlaneUV(vec2 wallUV) {
  vec2 lowWarp = vec2(
    rkNoise2(wallUV * 0.0087 + vec2(3.7, 9.1)) - 0.5,
    rkNoise2(wallUV * 0.0079 + vec2(14.3, 2.8)) - 0.5
  ) * 26.0;
  vec2 midWarp = vec2(
    rkNoise2(wallUV * 0.023 + vec2(7.9, 5.2)) - 0.5,
    rkNoise2(wallUV * 0.020 + vec2(1.4, 11.6)) - 0.5
  ) * 9.0;
  return wallUV + lowWarp + midWarp;
}

void sampleCliffAtlasPlane(
  vec2 wallUV,
  float closeWeight,
  out vec4 outPack,
  out vec2 outNormalXY
) {
  vec2 warpedUV = rkWarpCliffPlaneUV(wallUV);

  vec2 macroRotUV = vec2(
    warpedUV.x * CR_MACRO_COS - warpedUV.y * CR_MACRO_SIN,
    warpedUV.x * CR_MACRO_SIN + warpedUV.y * CR_MACRO_COS
  );
  vec2 macroUv = macroRotUV * CR_MACRO_INV;
  vec4 mPack = texture2D(uCliffRockPack, macroUv);
  vec2 mN = texture2D(uCliffRockNormal, macroUv).xy * 2.0 - 1.0;
  vec2 mRotN = vec2(
    mN.x * CR_MACRO_COS + mN.y * CR_MACRO_SIN,
    -mN.x * CR_MACRO_SIN + mN.y * CR_MACRO_COS
  );

  vec2 megaSrc = warpedUV + vec2(31.7, 19.3);
  vec2 megaRotUV = vec2(
    megaSrc.x * CR_MEGA_COS - megaSrc.y * CR_MEGA_SIN,
    megaSrc.x * CR_MEGA_SIN + megaSrc.y * CR_MEGA_COS
  );
  vec2 megaUv = megaRotUV * CR_MEGA_INV;
  vec4 gPack = texture2D(uCliffRockPack, megaUv);
  vec2 gN = texture2D(uCliffRockNormal, megaUv).xy * 2.0 - 1.0;
  vec2 gRotN = vec2(
    gN.x * CR_MEGA_COS + gN.y * CR_MEGA_SIN,
    -gN.x * CR_MEGA_SIN + gN.y * CR_MEGA_COS
  );

  float megaMix = mix(
    0.28,
    0.74,
    smoothstep(0.20, 0.80, rkNoise2(wallUV * 0.0135 + vec2(6.1, 3.4)))
  );
  float hComb = mix(mPack.r, gPack.r, megaMix);
  float crevLinear = mix(mPack.g, gPack.g, megaMix * 0.65);
  float crevMaster = mix(crevLinear, clamp(mPack.g * (0.58 + 0.62 * gPack.g), 0.0, 1.0), 0.48);
  float shelfComb = clamp(mPack.b * mix(0.62, 1.24, gPack.r), 0.0, 1.0);
  float minComb = mix(mPack.a, gPack.a, megaMix * 0.55);
  vec4 basePack = vec4(hComb, crevMaster, shelfComb, minComb);
  vec2 baseN2 = normalize(vec3(mix(mRotN, gRotN, megaMix * 0.72), 1.0)).xy;

  if (closeWeight > 0.01) {
    vec2 rotUV = vec2(
      wallUV.x * CR_CLOSE_COS - wallUV.y * CR_CLOSE_SIN,
      wallUV.x * CR_CLOSE_SIN + wallUV.y * CR_CLOSE_COS
    );
    vec2 closeUv = rotUV * CR_CLOSE_INV;
    vec4 cPack = texture2D(uCliffRockPack, closeUv);
    vec2 cN = texture2D(uCliffRockNormal, closeUv).xy * 2.0 - 1.0;
    // Counter-rotate close tangent normal back into plane frame
    vec2 cRotN = vec2(
      cN.x * CR_CLOSE_COS + cN.y * CR_CLOSE_SIN,
      -cN.x * CR_CLOSE_SIN + cN.y * CR_CLOSE_COS
    );
    outPack = mix(basePack, basePack * 0.56 + cPack * 0.44, closeWeight);
    outNormalXY = normalize(vec3(baseN2 * 0.72 + cRotN * (0.68 * closeWeight), 1.0)).xy;
  } else {
    outPack = basePack;
    outNormalXY = baseN2;
  }
}

/**
 * Evaluates fractured alpine bedrock from the startup-baked anisotropic cliff atlas
 * using fast dual-scale biplanar projection (skips minor plane taps on aligned walls),
 * crisp dihedral crevice darkening, and thin stepped micro-ledge dust/moss.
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
  vec3 baseN = normalize(worldNormal);

  float rkCamDist = length(worldPos - cameraPosition);
  float closeW = 1.0 - smoothstep(CR_CLOSE_FADE_START, CR_CLOSE_FADE_END, rkCamDist);

  vec2 biW = pow(abs(baseN.xz), vec2(3.0));
  float biSum = biW.x + biW.y;
  biW = biSum > 1e-4 ? (biW / biSum) : vec2(0.5, 0.5);

  vec4 pack = vec4(0.5);
  vec2 nZY = vec2(0.0);
  vec2 nXY = vec2(0.0);
  if (biW.x > 0.93) {
    sampleCliffAtlasPlane(worldPos.zy, closeW, pack, nZY);
    biW = vec2(1.0, 0.0);
  } else if (biW.y > 0.93) {
    sampleCliffAtlasPlane(worldPos.xy, closeW, pack, nXY);
    biW = vec2(0.0, 1.0);
  } else {
    vec4 packZY;
    vec4 packXY;
    sampleCliffAtlasPlane(worldPos.zy, closeW, packZY, nZY);
    sampleCliffAtlasPlane(worldPos.xy, closeW, packXY, nXY);
    pack = packZY * biW.x + packXY * biW.y;
  }

  vec3 worldPert = biW.x * vec3(0.0, nZY.y, nZY.x) + biW.y * vec3(nXY.x, nXY.y, 0.0);
  vec3 tangGrad = worldPert - baseN * dot(worldPert, baseN);
  vec3 pertN = normalize(baseN + tangGrad * (RK_BUMP_STRENGTH * (1.85 + 0.85 * ridgeSharp)));

  float h0 = pack.r;
  float creviceVis = pack.g;
  float shelfMask = pack.b;
  float mineral = pack.a;

  // Crisp fractured slab tones with bevel highlights strictly along sharp ridge crests
  vec3 softDark = mix(uRockDark, uRockBase, 0.14);
  vec3 rockCol = mix(softDark, uRockBase, smoothstep(0.14, 0.66, h0));
  rockCol = mix(rockCol, uRockLight, smoothstep(0.74, 0.97, h0) * 0.44);
  rockCol *= (0.93 + 0.14 * mineral);

  // Restrained 25-35m macro weathering so distant cliffs never look blotchy
  float macroWeather = rkFbm2(worldPos.xz * RK_WEATHER_FREQ + vec2(worldPos.y * 0.025, 5.4));
  vec3 warmSlate = mix(rockCol, RK_WEATHER_COL, RK_WEATHER_STR * 0.52);
  vec3 coolSlate = rockCol * vec3(0.95, 0.98, 1.04);
  rockCol = mix(coolSlate, warmSlate, smoothstep(0.32, 0.78, macroWeather));

  // Large-scale (~80-130m) buttress/couloir relief breaks up huge uniform cliff faces
  float macroButtress = rkFbm2(
    vec2((worldPos.x * 0.68 - worldPos.z * 0.73) * 0.013, worldPos.y * 0.0075 + 2.7)
  );
  rockCol *= mix(0.89, 1.10, smoothstep(0.22, 0.80, macroButtress));
  creviceVis = clamp(creviceVis + smoothstep(0.58, 0.88, macroButtress) * 0.18, 0.0, 1.0);

  // Crisp dihedral fracture & couloir darkening
  float creviceSmooth = smoothstep(0.18, 0.82, creviceVis);
  float fissureAO = mix(1.0 - RK_CREVICE_AO * 1.45, 1.0, creviceSmooth);
  rockCol = mix(uRockDark * 0.68, rockCol, smoothstep(0.12, 0.55, creviceVis)) * fissureAO;

  // Dust/lichen/moss restricted strictly to thin stepped micro-ledges
  float ledgeMask = smoothstep(RK_LEDGE_THRESH, RK_LEDGE_THRESH + 0.22, pertN.y) *
                    smoothstep(0.32, 0.76, shelfMask);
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
  res.creviceAO = 1.0 - creviceSmooth;
  res.grit = h0;
  res.lipNoise = lipNoise;
  res.perturbedWorldNormal = pertN;
  return res;
}

/**
 * Dual-scale warped far-mountain cliff buttress & couloir relief (460m..1480m)
 * so huge alpine faces keep non-repeating sunlit structure beyond the near rock cutoff.
 */
void evalFarMountainCliffRelief(
  vec3 worldPos,
  vec3 baseN,
  float camDist,
  float farWeight,
  inout vec3 inoutPertN,
  inout float inoutRockNormalW,
  inout float inoutCreviceLightAO,
  inout vec3 inoutDiffuseRgb
) {
  float distFade = (1.0 - smoothstep(CR_FAR_FADE_START, CR_FAR_FADE_END, camDist)) * farWeight;
  float steepMask = 1.0 - smoothstep(0.46, 0.64, baseN.y);
  float w = distFade * steepMask;
  if (w <= 0.01) return;
  bool useZY = abs(baseN.x) >= abs(baseN.z);
  vec2 planeUV = useZY ? worldPos.zy : worldPos.xy;
  vec2 warpedFarUV = rkWarpCliffPlaneUV(planeUV);

  vec2 uv1 = vec2(
    warpedFarUV.x * CR_MACRO_COS - warpedFarUV.y * CR_MACRO_SIN,
    warpedFarUV.x * CR_MACRO_SIN + warpedFarUV.y * CR_MACRO_COS
  ) * CR_FAR_INV;
  vec4 pk1 = texture2D(uCliffRockPack, uv1);
  vec2 nm1 = texture2D(uCliffRockNormal, uv1).xy * 2.0 - 1.0;
  vec2 nm1Rot = vec2(
    nm1.x * CR_MACRO_COS + nm1.y * CR_MACRO_SIN,
    -nm1.x * CR_MACRO_SIN + nm1.y * CR_MACRO_COS
  );

  vec2 farMegaSrc = warpedFarUV + vec2(47.3, 23.1);
  vec2 uv2 = vec2(
    farMegaSrc.x * CR_FAR_MEGA_COS - farMegaSrc.y * CR_FAR_MEGA_SIN,
    farMegaSrc.x * CR_FAR_MEGA_SIN + farMegaSrc.y * CR_FAR_MEGA_COS
  ) * CR_FAR_MEGA_INV;
  vec4 pk2 = texture2D(uCliffRockPack, uv2);
  vec2 nm2 = texture2D(uCliffRockNormal, uv2).xy * 2.0 - 1.0;
  vec2 nm2Rot = vec2(
    nm2.x * CR_FAR_MEGA_COS + nm2.y * CR_FAR_MEGA_SIN,
    -nm2.x * CR_FAR_MEGA_SIN + nm2.y * CR_FAR_MEGA_COS
  );

  float farMegaMix = mix(
    0.32,
    0.76,
    smoothstep(0.20, 0.80, rkNoise2(planeUV * 0.0095 + vec2(4.2, 8.7)))
  );
  vec2 nm = normalize(vec3(mix(nm1Rot, nm2Rot, farMegaMix * 0.75), 1.0)).xy;
  vec3 wp = useZY ? vec3(0.0, nm.y, nm.x) : vec3(nm.x, nm.y, 0.0);
  vec3 tg = wp - baseN * dot(wp, baseN);
  inoutPertN = normalize(baseN + tg * (RK_BUMP_STRENGTH * 1.35));
  inoutRockNormalW = max(inoutRockNormalW, w * 0.82);

  float crev = mix(mix(pk1.g, pk2.g, farMegaMix * 0.65), clamp(pk1.g * (0.60 + 0.60 * pk2.g), 0.0, 1.0), 0.45);
  float farButtress = mix(
    0.91,
    1.08,
    smoothstep(0.25, 0.78, rkNoise2(vec2(planeUV.x * 0.0085, planeUV.y * 0.0055) + vec2(9.1, 3.3)))
  );
  float farCrevice = mix(0.76, 1.06, smoothstep(0.20, 0.82, crev)) * farButtress;
  inoutCreviceLightAO = mix(inoutCreviceLightAO, clamp(farCrevice, 0.72, 1.0), w);
  inoutDiffuseRgb *= mix(1.0, farCrevice, w * 0.65);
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
  float tnRawWarp = tnMacroWarp * RK_MACRO_WARP_AMP + tnMicroWarp * RK_MICRO_WARP_AMP;
  float tnSteepWarpDamp = smoothstep(0.36, 0.58, tnEffectiveUp);
  float tnDampedWarp = tnRawWarp > 0.0 ? tnRawWarp * tnSteepWarpDamp : tnRawWarp;
  float tnSteepRockBias = (1.0 - smoothstep(0.34, 0.50, tnEffectiveUp)) * 0.16;
  tnWarpedUp = tnEffectiveUp + tnDampedWarp - tnSteepRockBias;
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
 * Hardware-mipmapped dual-scale normal perturbation snippet for the main 20m terrain mesh.
 * - Reuses the already-computed `rockWorldNormalVar` from `evalStylizedTriplanarRock`
 *   so `rockHeight()` runs only ONCE per fragment inside the dynamic rock branch.
 * - Reuses the pre-sampled dual-scale tangent normal `detailTangVar` from `color_fragment`
 *   (or samples once on demand when omitted), eliminating per-pixel procedural meadow FBM.
 * - Zero dFdx/dFdy seams.
 */
export function buildTerrainRockNormalPerturbGlsl(
  worldPosVar: string,
  worldNormalVar: string,
  rockWeightVar: string,
  rockWorldNormalVar?: string,
  camDistVar = 'camDist',
  detailTangVar?: string,
  detailFadeVar?: string
): string {
  const rockNormalExpr = rockWorldNormalVar
    ? `normalize(${rockWorldNormalVar})`
    : `normalize(${worldNormalVar})`;
  const detailFetchGlsl =
    detailTangVar && detailFadeVar
      ? `vec2 tnDetXY = ${detailTangVar};
    float tnDetFade = ${detailFadeVar};`
      : `TerrainDetailSample tnDetSample = sampleDualScaleTerrainDetail(${worldPosVar}, ${camDistVar});
    vec2 tnDetXY = tnDetSample.tangentXY;
    float tnDetFade = tnDetSample.macroFade * RK_MEADOW_DETAIL_STR;`;
  return /* glsl */ `
{
  vec3 tnBase = normalize(${worldNormalVar});
  vec3 tnFinalW = tnBase;
  float tnRockW = clamp(${rockWeightVar}, 0.0, 1.0);
  float tnGrassW = 1.0 - tnRockW;
  if (tnGrassW > 0.01) {
    ${detailFetchGlsl}
    if (tnDetFade > 0.005) {
      vec3 tnT = vec3(1.0, 0.0, 0.0) - tnBase * tnBase.x;
      float tnTLen = length(tnT);
      tnT = tnTLen > 1e-4 ? (tnT / tnTLen) : vec3(0.0, 0.0, 1.0);
      vec3 tnB = normalize(cross(tnT, tnBase));
      float tnDistCalm = 0.52 + 0.48 * (1.0 - smoothstep(45.0, 175.0, ${camDistVar}));
      float tnPertAmp = TD_NORMAL_STR * tnDetFade * tnGrassW * tnDistCalm;
      tnFinalW = normalize(tnBase + (tnT * tnDetXY.x + tnB * tnDetXY.y) * tnPertAmp);
    }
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
