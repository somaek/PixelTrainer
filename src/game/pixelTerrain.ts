/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { RoadsideTextureId, RouteTheme } from './types.ts';

export type RoadSurfaceType = 'tarmac' | 'cobbles' | 'sterrato';

const PRESET_TO_ROADSIDE_TEXTURE: Record<string, RoadsideTextureId> = {
  alpine: 'alpine',
  'northern-classics': 'roubaix',
  'french-countryside': 'france',
  tuscany: 'strade',
  mediterranean: 'coastal',
  arid: 'arid',
  desert: 'middleeast',
  'east-asia': 'gyeongnam',
  nordic: 'poland',
  city: 'classic',
  'alpine-foothills': 'france',
  'front-range': 'arid',
  ardennes: 'ardennes',
};

export function resolveRoadsidePaletteKey(theme: RouteTheme | RoadsideTextureId | string): RoadsideTextureId {
  if (theme in THEME_GROUND_PALETTES) {
    return theme as RoadsideTextureId;
  }
  if (theme in PRESET_TO_ROADSIDE_TEXTURE) {
    return PRESET_TO_ROADSIDE_TEXTURE[theme];
  }
  return 'classic';
}

export interface HorizonLayout {
  baseRoadY: number;
  roadThickness: number;
  flatRoadTopY: number;
  flatRoadBottomY: number;
  upperVergeHeight: number;
  flatVergeTopY: number;
  elevRatio: number;
  skyShiftY: number;
  farRenderHeight: number;
  midRenderHeight: number;
  farShiftY: number;
  midShiftY: number;
  farTopY: number;
  farBottomY: number;
  midTopY: number;
  midBottomY: number;
  horizonApronY: number;
}

/**
 * Computes unified vertical anchor coordinates tying sky, far mountains, taller ~550px (~65% viewport)
 * midground hills/trees, feathered upper verge, and the undulating road into a 16-bit side-scroller
 * vertical elevation parallax system driven by smoothed `elevRatio` in [0.0, 1.0].
 *
 * - Sky: Static (0px vertical shift).
 * - Far Background (Mountains): Subtle vertical shift (moves down ~40-60px from valley to summit).
 * - Midground (Hills/Trees): Rendered at ~550px (~65% viewport height) with strong vertical shift
 *   (moves down ~180-220px from valley to summit).
 * - Valley-to-Summit Reveal: At elevRatio = 0.0 (valleys), the midground sits high enough that its
 *   hill crests mostly cover the far mountains (enclosed valley feel) while its bottom edge remains
 *   well below the road/verge (zero gap). At elevRatio = 1.0 (summits), the midground drops down
 *   ~200px while far mountains drop only ~50px, revealing the far mountain range and open sky above.
 */
export function computeHorizonLayout(
  height: number,
  zoom: number = 1.0,
  elevRatio: number = 0.0
): HorizonLayout {
  const clampedZoom = Math.max(0.45, Math.min(2.2, zoom));
  const clampedElevRatio = Number.isFinite(elevRatio)
    ? Math.max(0, Math.min(1, elevRatio))
    : 0;
  const baseRoadY = height * 0.62;
  const roadThickness = Math.round(52 * Math.max(0.72, Math.min(1.30, clampedZoom)));
  const flatRoadTopY = baseRoadY - roadThickness / 2;
  const flatRoadBottomY = baseRoadY + roadThickness / 2;

  // Compact upper roadside verge (~30px at 1.0x)
  const upperVergeHeight = Math.round(30 * Math.max(0.82, Math.min(1.14, clampedZoom)));
  const flatVergeTopY = flatRoadTopY - upperVergeHeight;

  // Taller midground layer: ~550px on a standard ~846px viewport (~65% of viewport height),
  // with a 520px floor when the bottom elevation profile drawer reduces the race canvas height,
  // giving plenty of vertical headroom across 180-220px travel without ever exposing a bottom gap.
  const midRenderHeight = Math.max(520, Math.round(height * 0.65));
  const farRenderHeight = Math.max(280, Math.round(height * 0.46));

  // Vertical travel from valley (0.0) to summit (1.0):
  // - Sky: 0px
  // - Far Mountains: ~50px (clamped to 40-60px range)
  // - Midground Hills/Trees: ~200px (clamped to 180-220px range)
  const skyShiftY = 0;
  const farMaxShiftY = Math.round(Math.max(40, Math.min(60, 50 * (height / 846))));
  const midMaxShiftY = Math.round(Math.max(180, Math.min(220, 200 * (height / 846))));
  const farShiftY = Math.round(farMaxShiftY * clampedElevRatio);
  const midShiftY = Math.round(midMaxShiftY * clampedElevRatio);

  // At elevRatio = 0.0 (valleys), position midground high enough near the top of the viewport
  // so its hill crests mostly cover the far mountains (enclosed valley feel), while its bottom
  // reaches +115..125px below flatRoadTopY so steep road dips never expose a gap.
  // At elevRatio = 1.0 (summits), midground drops ~180-220px while far mountains drop only ~40-60px,
  // revealing the full far mountain range and open sky above while keeping ~85-135px of midground
  // hills, trees, and villages visible above the road verge.
  const valleyMidTopY = Math.round(flatVergeTopY - midRenderHeight * 0.72);
  const valleyMidBottomY = valleyMidTopY + midRenderHeight;

  const valleyFarTopY = Math.round(valleyMidTopY + midRenderHeight * 0.08);
  const valleyFarBottomY = valleyFarTopY + farRenderHeight;

  const farTopY = valleyFarTopY + farShiftY;
  const farBottomY = valleyFarBottomY + farShiftY;
  const midTopY = valleyMidTopY + midShiftY;
  const midBottomY = valleyMidBottomY + midShiftY;

  // Continuous meadow apron begins behind the bottom apron of mid.png, always below flatVergeTopY
  const horizonApronY = Math.max(Math.round(flatVergeTopY + 4), midBottomY - 20);

  return {
    baseRoadY,
    roadThickness,
    flatRoadTopY,
    flatRoadBottomY,
    upperVergeHeight,
    flatVergeTopY,
    elevRatio: clampedElevRatio,
    skyShiftY,
    farRenderHeight,
    midRenderHeight,
    farShiftY,
    midShiftY,
    farTopY,
    farBottomY,
    midTopY,
    midBottomY,
    horizonApronY,
  };
}

export interface GroundPalette {
  mistRgba: string;
  meadowApron: string;
  meadowStripe: string;
  vergeHighlight: string;
  vergeMid: string;
  vergeDeep: string;
  vergeTuft: string;
  vergeFlowerA: string;
  vergeFlowerB: string;
  shoulderLight: string;
  shoulderMid: string;
  shoulderDark: string;
  fgTop: string;
  fgMid: string;
  fgDeep: string;
  fgShadow: string;
  fgSilhouette: string;
  centerLineColor: string;
  centerLineShadow: string;
}

const THEME_GROUND_PALETTES: Record<RoadsideTextureId, GroundPalette> = {
  poland: {
    mistRgba: 'rgba(205, 228, 244, 0.24)',
    meadowApron: '#4a4416',
    meadowStripe: '#3f3811',
    vergeHighlight: '#788128', // Sunlit boreal moss grass matching bottom of mid-nordic.png
    vergeMid: '#56521b',       // Olive-moss & peat loam matching mid-nordic.png ground band
    vergeDeep: '#3d350f',      // Deep Nordic peat earth
    vergeTuft: '#2a2409',      // Shaded peat & moss shadow
    vergeFlowerA: '#7a7d78',   // Weathered grey Nordic granite stone fleck
    vergeFlowerB: '#858f2e',   // Bright sunlit moss tuft
    shoulderLight: '#94938c',  // Pale crushed Nordic granite gravel
    shoulderMid: '#686761',
    shoulderDark: '#3c372c',
    fgTop: '#4a4416',          // Upper embankment matching mid-nordic.png floor
    fgMid: '#3c340e',
    fgDeep: '#31290a',         // Deep peat band matching bottom edge of mid-nordic.png
    fgShadow: '#231d07',
    fgSilhouette: '#171305',
    centerLineColor: '#edf2f7',
    centerLineShadow: '#1e293b',
  },
  france: {
    mistRgba: 'rgba(254, 243, 199, 0.22)',
    meadowApron: '#498212',
    meadowStripe: '#3d700e',
    vergeHighlight: '#6ca622',
    vergeMid: '#4c8615',
    vergeDeep: '#31600c',
    vergeTuft: '#204507',
    vergeFlowerA: '#facc15', // Tour sunflowers
    vergeFlowerB: '#a855f7', // Provençal lavender
    shoulderLight: '#ddd1b6', // Warm French limestone grit
    shoulderMid: '#ada083',
    shoulderDark: '#706550',
    fgTop: '#366b0e',
    fgMid: '#26510a',
    fgDeep: '#193a07',
    fgShadow: '#102805',
    fgSilhouette: '#0a1a03',
    centerLineColor: '#f1f5f9',
    centerLineShadow: '#1e293b',
  },
  poyang: {
    mistRgba: 'rgba(209, 250, 229, 0.26)',
    meadowApron: '#358830',
    meadowStripe: '#2c7528',
    vergeHighlight: '#56ae46',
    vergeMid: '#3a8f34',
    vergeDeep: '#246824',
    vergeTuft: '#164b19',
    vergeFlowerA: '#f472b6', // Poyang lotus pink
    vergeFlowerB: '#fde047', // Rapeseed gold
    shoulderLight: '#c4b89e',
    shoulderMid: '#948972',
    shoulderDark: '#5f5747',
    fgTop: '#2a7428',
    fgMid: '#1e581f',
    fgDeep: '#144017',
    fgShadow: '#0c2b0f',
    fgSilhouette: '#071c0a',
    centerLineColor: '#f6d860',
    centerLineShadow: '#1e293b',
  },
  croatia: {
    mistRgba: 'rgba(224, 242, 254, 0.22)',
    meadowApron: '#9c8f3d',
    meadowStripe: '#8b7f35',
    vergeHighlight: '#b9aa53',
    vergeMid: '#9c8e3d',
    vergeDeep: '#766b2b',
    vergeTuft: '#59501e',
    vergeFlowerA: '#f5f5f4', // Adriatic karst stone fleck
    vergeFlowerB: '#a3e635', // Olive herb sprig
    shoulderLight: '#dcd6c8', // Pale Dalmatian limestone gravel
    shoulderMid: '#b0a998',
    shoulderDark: '#756f62',
    fgTop: '#887b33',
    fgMid: '#685e25',
    fgDeep: '#4c441a',
    fgShadow: '#342f11',
    fgSilhouette: '#26220c',
    centerLineColor: '#f1f5f9',
    centerLineShadow: '#1e293b',
  },
  kyushu: {
    mistRgba: 'rgba(253, 230, 138, 0.20)',
    meadowApron: '#398b04',
    meadowStripe: '#317a04',
    vergeHighlight: '#5eb414',
    vergeMid: '#3a8c06',
    vergeDeep: '#286606',
    vergeTuft: '#1b4704',
    vergeFlowerA: '#ef4444', // Fallen momiji maple leaf
    vergeFlowerB: '#f59e0b', // Golden ginkgo leaf
    shoulderLight: '#c8bea6', // Warm volcanic stone gravel
    shoulderMid: '#998f79',
    shoulderDark: '#635c4d',
    fgTop: '#2e7506',
    fgMid: '#215805',
    fgDeep: '#163f04',
    fgShadow: '#0e2b03',
    fgSilhouette: '#081c02',
    centerLineColor: '#f6d860',
    centerLineShadow: '#1e293b',
  },
  gyeongnam: {
    mistRgba: 'rgba(186, 230, 253, 0.24)',
    meadowApron: '#7e8c48',
    meadowStripe: '#6e7e3e',
    vergeHighlight: '#96a458', // Sunlit coastal grass matching bottom of mid-east-asia.png
    vergeMid: '#7c8b46',       // Warm olive coastal meadow
    vergeDeep: '#546b2f',      // Shaded coastal shrub & tuft green
    vergeTuft: '#364d21',      // Deep foliage shadow
    vergeFlowerA: '#c0a878',   // Sandy coastal earth patch
    vergeFlowerB: '#ef4444',   // Coastal camellia blossom
    shoulderLight: '#ccb484',  // Warm sandy coastal track grit
    shoulderMid: '#9c8860',
    shoulderDark: '#63563d',
    fgTop: '#6c7d3b',
    fgMid: '#4f632b',
    fgDeep: '#384b1f',
    fgShadow: '#263516',
    fgSilhouette: '#1a2610',
    centerLineColor: '#f6d860',
    centerLineShadow: '#1e293b',
  },
  strade: {
    mistRgba: 'rgba(244, 232, 198, 0.24)',
    meadowApron: '#948b14',
    meadowStripe: '#847c11',
    vergeHighlight: '#b8a436',
    vergeMid: '#968d12',
    vergeDeep: '#726c0e',
    vergeTuft: '#534f0b',
    vergeFlowerA: '#c89840', // Warm Tuscan ochre grass patch
    vergeFlowerB: '#e8d8a8', // Dry sunlit straw fleck
    shoulderLight: '#d8c3a5',
    shoulderMid: '#ae9674',
    shoulderDark: '#735f43',
    fgTop: '#827a11',
    fgMid: '#645e0d',
    fgDeep: '#48440a',
    fgShadow: '#323007',
    fgSilhouette: '#222105',
    centerLineColor: '#fef3c7',
    centerLineShadow: '#451a03',
  },
  roubaix: {
    mistRgba: 'rgba(148, 163, 184, 0.26)',
    meadowApron: '#4a3d2d',
    meadowStripe: '#3f3426',
    vergeHighlight: '#6b6d4c', // Muted olive-sage Flemish verge grass tufts
    vergeMid: '#524634',       // Damp Flemish plowed loam matching bottom of mid-northern-classics.png
    vergeDeep: '#3d3326',      // Wet furrow brown earth
    vergeTuft: '#2a2219',      // Deep soil shadow
    vergeFlowerA: '#7a8759',   // Damp olive-green grass blades
    vergeFlowerB: '#7a888e',   // Overcast rain-puddle sheen
    shoulderLight: '#8a8579',  // Damp pale Flemish grit
    shoulderMid: '#635c50',    // Wet compacted earth-gravel shoulder
    shoulderDark: '#3b332a',   // Muddy roadside gutter
    fgTop: '#4c4030',          // Upper foreground embankment matching bottom of mid png
    fgMid: '#3c3225',          // Mid plowed damp loam
    fgDeep: '#2e251c',         // Deep wet furrow slope
    fgShadow: '#201913',       // Dark damp earth shadow
    fgSilhouette: '#16110d',   // Bottom silhouette edge
    centerLineColor: '#cbd5e1',
    centerLineShadow: '#1e293b',
  },
  alpine: {
    mistRgba: 'rgba(186, 230, 253, 0.24)',
    meadowApron: '#6f9654',
    meadowStripe: '#61874a',
    vergeHighlight: '#85ab63',
    vergeMid: '#689050',
    vergeDeep: '#486d3e',
    vergeTuft: '#305038',
    vergeFlowerA: '#f8fafc', // Alpine edelweiss
    vergeFlowerB: '#60a5fa', // Mountain gentian
    shoulderLight: '#cbd5e1',
    shoulderMid: '#94a3b8',
    shoulderDark: '#475569',
    fgTop: '#587f49',
    fgMid: '#3f633b',
    fgDeep: '#2c4a31',
    fgShadow: '#1e3525',
    fgSilhouette: '#132419',
    centerLineColor: '#f1f5f9',
    centerLineShadow: '#1e293b',
  },
  ardennes: {
    mistRgba: 'rgba(203, 213, 225, 0.24)',
    meadowApron: '#2a6c2e',
    meadowStripe: '#225b26',
    vergeHighlight: '#458e44',
    vergeMid: '#2d7231',
    vergeDeep: '#1e5222',
    vergeTuft: '#143a18',
    vergeFlowerA: '#fde047',
    vergeFlowerB: '#f8fafc',
    shoulderLight: '#b6b1a5',
    shoulderMid: '#858075',
    shoulderDark: '#524f48',
    fgTop: '#225925',
    fgMid: '#18431b',
    fgDeep: '#113013',
    fgShadow: '#0b200d',
    fgSilhouette: '#081809',
    centerLineColor: '#f1f5f9',
    centerLineShadow: '#1e293b',
  },
  coastal: {
    mistRgba: 'rgba(186, 230, 253, 0.22)',
    meadowApron: '#257d42',
    meadowStripe: '#1f6c38',
    vergeHighlight: '#46a35c',
    vergeMid: '#2a8446',
    vergeDeep: '#1a5f31',
    vergeTuft: '#124423',
    vergeFlowerA: '#fb7185', // Coastal bougainvillea
    vergeFlowerB: '#fde047',
    shoulderLight: '#e2d9c5', // Sunlit coastal sand/stone
    shoulderMid: '#b5ab96',
    shoulderDark: '#787061',
    fgTop: '#206b37',
    fgMid: '#165028',
    fgDeep: '#0f3a1d',
    fgShadow: '#092613',
    fgSilhouette: '#071d0e',
    centerLineColor: '#f8fafc',
    centerLineShadow: '#1e293b',
  },
  classic: {
    mistRgba: 'rgba(219, 234, 254, 0.22)',
    meadowApron: '#247c37',
    meadowStripe: '#1e6b2f',
    vergeHighlight: '#45a14e',
    vergeMid: '#28823b',
    vergeDeep: '#195e28',
    vergeTuft: '#11431c',
    vergeFlowerA: '#fef08a',
    vergeFlowerB: '#f8fafc',
    shoulderLight: '#c4baa6',
    shoulderMid: '#948a77',
    shoulderDark: '#60584b',
    fgTop: '#1f6a2f',
    fgMid: '#155022',
    fgDeep: '#0f3918',
    fgShadow: '#092610',
    fgSilhouette: '#071c0c',
    centerLineColor: '#f6d860',
    centerLineShadow: '#1e293b',
  },
  arid: {
    mistRgba: 'rgba(225, 200, 162, 0.24)',
    meadowApron: '#c6985e',
    meadowStripe: '#b68850',
    vergeHighlight: '#dca554',
    vergeMid: '#c6985e',
    vergeDeep: '#9e7240',
    vergeTuft: '#728068', // Blue-grey sagebrush tuft
    vergeFlowerA: '#555b32', // Dry olive bushland scrub
    vergeFlowerB: '#e3b261', // Golden dry bunchgrass highlight
    shoulderLight: '#d9ae74', // Sun-baked ranch dirt shoulder
    shoulderMid: '#bd8f56',
    shoulderDark: '#7a5833',
    fgTop: '#78856d',
    fgMid: '#555b32',
    fgDeep: '#3d4223',
    fgShadow: '#2b2e18',
    fgSilhouette: '#1c1e0f',
    centerLineColor: '#fef3c7',
    centerLineShadow: '#1e293b',
  },
  middleeast: {
    mistRgba: 'rgba(242, 205, 158, 0.24)',
    meadowApron: '#d89854',
    meadowStripe: '#c88848',
    vergeHighlight: '#e8aa62', // Sunlit desert sand matching bottom of mid-desert.png
    vergeMid: '#d89854',       // Warm golden desert sand floor
    vergeDeep: '#b8763c',      // Shaded warm ochre sand
    vergeTuft: '#4a5c24',      // Olive desert scrub tuft
    vergeFlowerA: '#b55e3c',   // Red-rock sandstone pebble
    vergeFlowerB: '#6d7f32',   // Prickly pear & desert scrub highlight
    shoulderLight: '#e6b272',  // Sunlit desert sand shoulder
    shoulderMid: '#c88848',
    shoulderDark: '#8c4e28',
    fgTop: '#c88446',
    fgMid: '#9e5d32',
    fgDeep: '#763e24',
    fgShadow: '#4e2718',
    fgSilhouette: '#2f160d',
    centerLineColor: '#fef3c7',
    centerLineShadow: '#1e293b',
  },
};

export function getGroundPalette(
  theme: RouteTheme | RoadsideTextureId,
  _roadType: RoadSurfaceType = 'tarmac'
): GroundPalette {
  const key = resolveRoadsidePaletteKey(theme);
  return THEME_GROUND_PALETTES[key] || THEME_GROUND_PALETTES.classic;
}

/** Deterministic integer hash for crisp pixel-art dithering and foliage placement */
export function pixelHash(x: number, y: number, seed: number = 0): number {
  let n = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

/** Smooth periodic 2D value noise in [0, 1], wrapping seamlessly across periodX in X */
function periodicTileNoise(
  x: number,
  y: number,
  periodX: number,
  seed: number
): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const x0 = ((xi % periodX) + periodX) % periodX;
  const x1 = (x0 + 1) % periodX;
  const n00 = pixelHash(x0, yi, seed);
  const n10 = pixelHash(x1, yi, seed);
  const n01 = pixelHash(x0, yi + 1, seed);
  const n11 = pixelHash(x1, yi + 1, seed);
  const nx0 = n00 + (n10 - n00) * u;
  const nx1 = n01 + (n11 - n01) * u;
  return nx0 + (nx1 - nx0) * v;
}

/** Multi-octave periodic fBm in [0, 1], seamlessly tileable across periodX */
function periodicTileFbm(
  x: number,
  y: number,
  basePeriodX: number,
  octaves: number,
  seed: number
): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let freq = 1;
  for (let o = 0; o < octaves; o++) {
    sum +=
      periodicTileNoise(
        x * freq,
        y * freq,
        Math.max(1, Math.round(basePeriodX * freq)),
        seed + o * 31
      ) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

/** Linearly blends two 6-digit hex colors for cohesive intermediate painterly tones */
function blendHex(hexA: string, hexB: string, t: number): string {
  const c = Math.max(0, Math.min(1, t));
  const a = parseInt(hexA.replace('#', ''), 16);
  const b = parseInt(hexB.replace('#', ''), 16);
  const r = Math.round(((a >> 16) & 255) + (((b >> 16) & 255) - ((a >> 16) & 255)) * c);
  const g = Math.round(((a >> 8) & 255) + (((b >> 8) & 255) - ((a >> 8) & 255)) * c);
  const bl = Math.round((a & 255) + ((b & 255) - (a & 255)) * c);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${bl.toString(16).padStart(2, '0')}`;
}

interface CachedTerrainTiles {
  vergeTile: HTMLCanvasElement;
  foregroundTile: HTMLCanvasElement;
  apronTile: HTMLCanvasElement;
  asphaltTile: HTMLCanvasElement;
}

const terrainTileCache = new Map<string, CachedTerrainTiles>();

function buildTerrainTiles(
  theme: RouteTheme,
  roadType: RoadSurfaceType
): CachedTerrainTiles | null {
  if (typeof document === 'undefined') return null;
  const roadsideKey = resolveRoadsidePaletteKey(theme);
  const key = `${roadsideKey}:${roadType}`;
  const existing = terrainTileCache.get(key);
  if (existing) return existing;

  const p = getGroundPalette(roadsideKey);
  const px = 2; // Unified 2x2 pixel texel size matching 16-bit cyclists & sculpted hills

  // Derived intermediate painterly tones for smooth 16-bit cel-shaded terrain transitions
  const vergeSunMid = blendHex(p.vergeMid, p.vergeHighlight, 0.52);
  const vergeShadeMid = blendHex(p.vergeMid, p.vergeDeep, 0.48);
  const fgTopSun = blendHex(p.fgTop, p.vergeMid, 0.45);
  const fgTopMid = blendHex(p.fgTop, p.fgMid, 0.5);
  const fgMidDeep = blendHex(p.fgMid, p.fgDeep, 0.5);
  const fgDeepShad = blendHex(p.fgDeep, p.fgShadow, 0.52);

  const isAridGrassland = roadsideKey === 'arid';
  const isDesert = roadsideKey === 'middleeast';

  // 1. Upper Verge Tile (512x64) — volumetric grassy verge, dry sagebrush grassland, OR golden desert sand
  const vergeTile = document.createElement('canvas');
  vergeTile.width = 512;
  vergeTile.height = 64;
  const vCtx = vergeTile.getContext('2d');
  if (vCtx) {
    vCtx.imageSmoothingEnabled = false;
    const GW = 256;
    const GH = 32;
    if (isAridGrassland) {
      // Exact dry grassland & sandy ranch earth palette matched to bottom of mid-arid.png (#c89860 / #b88850 / #a07040)
      const aridEarthRamp = ['#98683c', '#a87848', '#b4844e', '#bc8c54', '#c2925a', '#c89860', '#d0a068'];
      for (let gy = 0; gy < GH; gy++) {
        const vNorm = gy / (GH - 1);
        for (let gx = 0; gx < GW; gx++) {
          const swell = periodicTileFbm(gx / 32, gy / 8, 8, 3, 211);
          const fine = periodicTileNoise(gx / 10, gy / 4, 26, 223);
          const dither = ((gx + gy) & 1) === 0 ? 0.02 : -0.02;
          // Top edge anchors seamlessly to #c89860 (mid-arid.png floor), gently shading toward road shoulder
          const edgeBias = vNorm < 0.35 ? 0.06 : vNorm > 0.84 ? -0.12 : 0.02;
          const val = Math.max(
            0,
            Math.min(0.999, 0.56 + (swell - 0.5) * 0.30 + (fine - 0.5) * 0.10 + edgeBias + dither)
          );
          const band = Math.floor(val * aridEarthRamp.length);
          vCtx.fillStyle = aridEarthRamp[band];
          vCtx.fillRect(gx * px, gy * px, px, px);
        }
      }

      // Scattered dry grass patches & sunlit sandy dirt streaks matching mid-arid.png ground plane
      for (let cellX = 0; cellX < 14; cellX++) {
        const rx = Math.floor((cellX * 18 + pixelHash(cellX, 3, 231) * 12) % GW) * px;
        const ry = (5 + Math.floor(pixelHash(cellX, 7, 233) * (GH - 10))) * px;
        const rw = (6 + Math.floor(pixelHash(cellX, 11, 237) * 10)) * px;
        vCtx.fillStyle = '#98683c';
        vCtx.fillRect(rx, ry + px, rw, px);
        vCtx.fillStyle = '#d4a66a';
        vCtx.fillRect(rx + 2, ry, Math.max(4, rw - 4), px);
      }

      // Golden dry bunchgrass clumps & silvery-olive sagebrush pockets across the upper verge
      for (let cellX = 0; cellX < 10; cellX++) {
        const h = pixelHash(cellX, 19, 239);
        const x = Math.floor((cellX * 25 + 6 + pixelHash(cellX, 29, 241) * 16) % (GW - 10)) * px;
        const y = (7 + Math.floor(pixelHash(cellX, 37, 243) * (GH - 14))) * px;
        if (h > 0.46) {
          // Golden dry bunchgrass tuft (fanning sunlit stalks with dark root shadow)
          vCtx.fillStyle = '#483818';
          vCtx.fillRect(x, y + px, 10, px);
          vCtx.fillStyle = '#886030';
          vCtx.fillRect(x, y, 10, px);
          vCtx.fillStyle = '#c89048';
          vCtx.fillRect(x - 2, y - px, 4, px);
          vCtx.fillRect(x + 2, y - px * 2, 4, px * 2);
          vCtx.fillRect(x + 8, y - px, 4, px);
          vCtx.fillStyle = '#e2b05e';
          vCtx.fillRect(x + 2, y - px * 2, 2, px);
          vCtx.fillRect(x + 8, y - px, 2, px);
        } else {
          // Blue-grey & olive sagebrush bush matching mid-arid.png bottom row
          vCtx.fillStyle = '#383018';
          vCtx.fillRect(x, y + px, 10, px);
          vCtx.fillStyle = '#585038';
          vCtx.fillRect(x, y, 10, px);
          vCtx.fillStyle = '#706848';
          vCtx.fillRect(x + 2, y - px, 6, px);
          vCtx.fillStyle = '#888060';
          vCtx.fillRect(x, y - px, px, px);
          vCtx.fillRect((x + 4) % 512, y - px * 2, px, px);
          vCtx.fillRect((x + 8) % 512, y - px, px, px);
        }
      }
    } else if (isDesert) {
      // Warm golden desert sand floor matched to bottom of mid-desert.png (#d89858 / #d89850 / #c88848 / #c07840)
      const desertSandRamp = ['#b06e38', '#be7c40', '#c88848', '#d0904e', '#d89854', '#e0a05a', '#e8aa62'];
      for (let gy = 0; gy < GH; gy++) {
        const vNorm = gy / (GH - 1);
        for (let gx = 0; gx < GW; gx++) {
          const swell = periodicTileFbm(gx / 36, gy / 8, 7, 3, 311);
          const ripple = periodicTileNoise(gx / 12, gy / 4, 21, 317);
          const dither = ((gx + gy) & 1) === 0 ? 0.02 : -0.02;
          // Top edge anchors seamlessly to #d89854 (mid-desert.png floor)
          const edgeBias = vNorm < 0.35 ? 0.06 : vNorm > 0.84 ? -0.10 : 0.02;
          const val = Math.max(
            0,
            Math.min(0.999, 0.58 + (swell - 0.5) * 0.28 + (ripple - 0.5) * 0.10 + edgeBias + dither)
          );
          const band = Math.floor(val * desertSandRamp.length);
          vCtx.fillStyle = desertSandRamp[band];
          vCtx.fillRect(gx * px, gy * px, px, px);
        }
      }

      // Wind-swept sand ridges & sunlit ochre streaks
      for (let cellX = 0; cellX < 14; cellX++) {
        const rx = Math.floor((cellX * 18 + pixelHash(cellX, 5, 331) * 12) % GW) * px;
        const ry = (4 + Math.floor(pixelHash(cellX, 11, 337) * (GH - 9))) * px;
        const rw = (7 + Math.floor(pixelHash(cellX, 17, 341) * 10)) * px;
        vCtx.fillStyle = '#b4723a';
        vCtx.fillRect(rx, ry + px, rw, px);
        vCtx.fillStyle = '#ebb26c';
        vCtx.fillRect(rx + 2, ry, Math.max(4, rw - 4), px);
      }

      // Scattered desert red-rock pebbles & olive desert scrub clumps matching mid-desert.png
      for (let cellX = 0; cellX < 10; cellX++) {
        const h = pixelHash(cellX, 23, 347);
        const x = Math.floor((cellX * 25 + 6 + pixelHash(cellX, 31, 353) * 16) % (GW - 10)) * px;
        const y = (7 + Math.floor(pixelHash(cellX, 41, 359) * (GH - 14))) * px;
        if (h > 0.45) {
          // Small warm red-rock / tan desert stone cluster
          vCtx.fillStyle = '#6c3220';
          vCtx.fillRect(x, y + px, 8, px);
          vCtx.fillStyle = '#9e4c30';
          vCtx.fillRect(x, y, 8, px);
          vCtx.fillStyle = '#c87246';
          vCtx.fillRect(x + 2, y - px, 4, px);
          vCtx.fillStyle = '#e49e64';
          vCtx.fillRect(x + 2, y - px, 2, px);
        } else {
          // Compact olive desert scrub bush
          vCtx.fillStyle = '#263012';
          vCtx.fillRect(x, y + px, 10, px);
          vCtx.fillStyle = '#3d4c1c';
          vCtx.fillRect(x, y, 10, px);
          vCtx.fillStyle = '#566828';
          vCtx.fillRect(x + 2, y - px, 6, px);
          vCtx.fillStyle = '#748836';
          vCtx.fillRect(x + 2, y - px, 2, px);
          vCtx.fillRect((x + 6) % 512, y - px * 2, 2, px);
        }
      }
    } else {
      const vergeRamp = [p.vergeTuft, p.vergeDeep, vergeShadeMid, p.vergeMid, vergeSunMid, p.vergeHighlight];
      for (let gy = 0; gy < GH; gy++) {
        for (let gx = 0; gx < GW; gx++) {
          // Gentle undulating meadow swells lit from upper-left (matches mid.png lighting!)
          const hC = periodicTileFbm(gx / 24, gy / 12, Math.round(GW / 24) || 10, 3, 17);
          const hR = periodicTileFbm((gx + 1) / 24, gy / 12, Math.round(GW / 24) || 10, 3, 17);
          const hD = periodicTileFbm(gx / 24, (gy + 1) / 12, Math.round(GW / 24) || 10, 3, 17);
          const slopeLit = -(hR - hC) * 5.2 - (hD - hC) * 2.6;
          // Blend cleanly from meadowApron tone at top toward slightly richer sunlit verge near road
          const depthBias = gy < 5 ? -0.06 : gy > 26 ? -0.14 : 0.04;
          const val = Math.max(0, Math.min(1, 0.52 + (hC - 0.5) * 0.58 + slopeLit + depthBias));
          const band = Math.min(vergeRamp.length - 1, Math.floor(val * vergeRamp.length));
          vCtx.fillStyle = vergeRamp[band];
          vCtx.fillRect(gx * px, gy * px, px, px);
        }
      }

      // Organic painterly multi-blade grass tufts & clustered meadow wildflower pockets
      for (let gx = 0; gx < GW; gx++) {
        for (let gy = 2; gy < GH - 2; gy++) {
          const h = pixelHash(gx, gy, 113);
          const x = gx * px;
          const y = gy * px;
          if (h > 0.968) {
            // Layered 4-blade 16-bit sunlit grass clump with soft ground shadow
            vCtx.fillStyle = p.vergeTuft;
            vCtx.fillRect(x, y + px, 8, px);
            vCtx.fillStyle = p.vergeDeep;
            vCtx.fillRect((x + 2) % 512, y, 4, px);
            vCtx.fillStyle = p.vergeHighlight;
            vCtx.fillRect(x, y - px, px, px * 2);
            vCtx.fillRect((x + 4) % 512, y - px, px, px);
            vCtx.fillStyle = vergeSunMid;
            vCtx.fillRect((x + 6) % 512, y, px, px);
          } else if (h < 0.0042 && gy >= 5 && gy <= 24) {
            // Clustered natural wildflower pocket (2–3 blooms on a leafy green pad)
            const bloom = h < 0.0021 ? p.vergeFlowerA : p.vergeFlowerB;
            vCtx.fillStyle = p.vergeDeep;
            vCtx.fillRect(x, y + px, 8, px);
            vCtx.fillStyle = bloom;
            vCtx.fillRect(x + 2, y, px, px);
            vCtx.fillRect((x + 6) % 512, y + (pixelHash(gx, gy, 19) > 0.5 ? -px : 0), px, px);
            if (pixelHash(gx, gy, 29) > 0.45) {
              vCtx.fillStyle = blendHex(bloom, '#ffffff', 0.35);
              vCtx.fillRect(x, y - px, px, px);
            }
          }
        }
      }
    }
  }

  // 2. Lower Foreground Embankment Tile (512x320) — 3.2x wider, sculpted 3D-lit rolling meadow OR Arabian dunes!
  // Matches the exact upper-left directional sunlight and quantized 16-bit painterly craft of mid.png.
  const foregroundTile = document.createElement('canvas');
  foregroundTile.width = 512;
  foregroundTile.height = 320;
  const fCtx = foregroundTile.getContext('2d');
  if (fCtx) {
    fCtx.imageSmoothingEnabled = false;
    const GW = 256;
    const GH = 160;

    if (isAridGrassland) {
      // Sculpted dry grassland, sandy ranch earth & sagebrush foreground embankment
      // Matches the bottom edge of mid-arid.png (#c89860 / #b88850 / #98683c / #504020)
      const aridFgRamp = [
        '#281e10',
        '#382a16',
        '#4c3a1e',
        '#644c28',
        '#7c5e34',
        '#946c3c',
        '#a87c46',
        '#b88850',
        '#c4945a',
        '#d0a068',
      ];

      for (let gy = 0; gy < GH; gy++) {
        const yNorm = gy / (GH - 1);
        let profileLight = 0;
        if (gy < 5) {
          profileLight = -0.08 * (1 - gy / 5);
        } else if (gy < 18) {
          const crestT = Math.sin(((gy - 5) / 13) * Math.PI);
          profileLight = 0.11 * crestT;
        }
        const baseVal = 0.89 - Math.pow(yNorm, 0.88) * 0.84 + profileLight;

        for (let gx = 0; gx < GW; gx++) {
          const swellC = periodicTileFbm(gx / 40, gy / 16, 6, 3, 251);
          const swellR = periodicTileFbm((gx + 1) / 40, gy / 16, 6, 3, 251);
          const swellD = periodicTileFbm(gx / 40, (gy + 1) / 16, 6, 3, 251);
          const grassPatch = periodicTileNoise(gx / 12, gy / 6, 21, 257);
          const slopeLit = -(swellR - swellC) * 4.0 - (swellD - swellC) * 2.0;
          const dither = ((gx + gy) & 1) === 0 ? 0.016 : -0.016;

          const contourVal =
            baseVal +
            (swellC - 0.5) * 0.28 +
            (grassPatch - 0.5) * 0.12 * (1 - yNorm * 0.35) +
            slopeLit * (1 - yNorm * 0.3) +
            dither;
          const clamped = Math.max(0, Math.min(0.999, contourVal));
          const band = Math.floor(clamped * aridFgRamp.length);
          fCtx.fillStyle = aridFgRamp[band];
          fCtx.fillRect(gx * px, gy * px, px, px);
        }
      }

      // Dry grassy turf streaks & sandy ranch earth texture
      for (let row = 0; row < 10; row++) {
        for (let col = 0; col < 6; col++) {
          const h = pixelHash(col, row, 263);
          if (h < 0.30) continue;
          const gx = Math.floor((col * 42 + pixelHash(col, row, 265) * 28) % (GW - 16));
          const gy = 7 + row * 10 + Math.floor(pixelHash(col, row, 267) * 6);
          if (gy >= GH - 18) continue;
          const rw = (8 + Math.floor(h * 12)) * px;
          const x = gx * px;
          const y = gy * px;
          fCtx.fillStyle = gy < 46 ? '#946c3c' : gy < 78 ? '#644c28' : '#382a16';
          fCtx.fillRect(x, y + px, rw, px);
          fCtx.fillStyle = gy < 46 ? '#d8a86c' : gy < 78 ? '#b88850' : '#7c5e34';
          fCtx.fillRect(x + 2, y, Math.max(4, rw - 4), px);
        }
      }

      // Dense, authentic mix of golden dry bunchgrass tufts, blue-grey sagebrush & olive scrub bushes (matching bottom of mid-arid.png!)
      const cellCols = 7;
      const cellRows = 4;
      for (let cy = 0; cy < cellRows; cy++) {
        for (let cx = 0; cx < cellCols; cx++) {
          const h = pixelHash(cx, cy, 271);
          const h2 = pixelHash(cx, cy, 277);
          const gx = Math.floor(cx * (GW / cellCols) + 4 + h2 * (GW / cellCols - 14));
          const gy = 10 + cy * 24 + Math.floor(pixelHash(cx, cy, 281) * 14);
          const x = gx * px;
          const y = gy * px;

          if (h > 0.50) {
            // Tall fanning golden dry bunchgrass clump (like the golden grass tufts in mid-arid.png)
            const rootDark = gy < 56 ? '#48361c' : '#281e10';
            const stalkMid = gy < 56 ? '#986c34' : '#684a24';
            const stalkGold = gy < 56 ? '#c89048' : '#9c7038';
            const stalkHi = gy < 56 ? '#e4b260' : '#bc8c4c';
            const bw = h > 0.76 ? 20 : 14;

            fCtx.fillStyle = rootDark;
            fCtx.fillRect(x, y + px, bw, px);
            fCtx.fillStyle = stalkMid;
            fCtx.fillRect(x, y - px, bw, px * 2);
            // Fanning vertical/angled bunchgrass blades
            fCtx.fillStyle = stalkGold;
            for (let bx = -2; bx <= bw; bx += 4) {
              const bh = ((bx === 2 || bx === 6 || bx === 10) ? 3 : 2) * px;
              fCtx.fillRect((x + bx + 512) % 512, y - bh, px, bh);
            }
            fCtx.fillStyle = stalkHi;
            fCtx.fillRect(x + 2, y - px * 3, px, px * 2);
            fCtx.fillRect((x + 6) % 512, y - px * 3, px, px);
            if (bw > 14) {
              fCtx.fillRect((x + 12) % 512, y - px * 3, px, px * 2);
            }
          } else {
            // Rounded blue-grey sagebrush & dry olive scrub bush (matching bottom foreground bushes of mid-arid.png)
            const isBlueSage = h < 0.25;
            const darkLeaf = gy < 56 ? '#342c18' : '#221c0e';
            const midLeaf = isBlueSage
              ? (gy < 56 ? '#5e5842' : '#464230')
              : (gy < 56 ? '#504424' : '#3a3018');
            const litLeaf = isBlueSage
              ? (gy < 56 ? '#787054' : '#5e5842')
              : (gy < 56 ? '#6c5c32' : '#504424');
            const hiLeaf = isBlueSage
              ? (gy < 56 ? '#928a6c' : '#787054')
              : (gy < 56 ? '#887442' : '#6c5c32');

            fCtx.fillStyle = darkLeaf;
            fCtx.fillRect(x - 2, y + px, 18, px);
            fCtx.fillRect(x, y - px, 14, px * 2);
            fCtx.fillStyle = midLeaf;
            fCtx.fillRect(x, y - px * 2, 14, px * 2);
            fCtx.fillRect(x + 2, y - px * 3, 10, px);
            fCtx.fillStyle = litLeaf;
            fCtx.fillRect(x, y - px * 2, 10, px);
            fCtx.fillRect(x + 2, y - px * 3, 8, px);
            fCtx.fillStyle = hiLeaf;
            fCtx.fillRect(x + 2, y - px * 3, 4, px);
            fCtx.fillRect((x + 8) % 512, y - px * 2, 2, px);
          }
        }
      }
    } else if (isDesert) {
      // Sculpted golden desert sand, red sandstone pebbles & olive desert scrub foreground embankment
      // Matches the bottom edge of mid-desert.png (#d89854 / #c88848 / #9e5d32 / #4e2718)
      const desertFgRamp = [
        '#361a10',
        '#4b2516',
        '#63321d',
        '#7c4124',
        '#96532c',
        '#ae6736',
        '#c27c40',
        '#ce8c4a',
        '#d89854',
        '#e4a860',
      ];

      for (let gy = 0; gy < GH; gy++) {
        const yNorm = gy / (GH - 1);
        let profileLight = 0;
        if (gy < 5) {
          profileLight = -0.08 * (1 - gy / 5);
        } else if (gy < 18) {
          const crestT = Math.sin(((gy - 5) / 13) * Math.PI);
          profileLight = 0.11 * crestT;
        }
        const baseVal = 0.90 - Math.pow(yNorm, 0.86) * 0.84 + profileLight;

        for (let gx = 0; gx < GW; gx++) {
          const swellC = periodicTileFbm(gx / 42, gy / 16, 6, 3, 367);
          const swellR = periodicTileFbm((gx + 1) / 42, gy / 16, 6, 3, 367);
          const swellD = periodicTileFbm(gx / 42, (gy + 1) / 16, 6, 3, 367);
          const ripple = periodicTileNoise(gx / 14, gy / 5, 18, 373);
          const slopeLit = -(swellR - swellC) * 4.2 - (swellD - swellC) * 2.1;
          const dither = ((gx + gy) & 1) === 0 ? 0.016 : -0.016;

          const contourVal =
            baseVal +
            (swellC - 0.5) * 0.28 +
            (ripple - 0.5) * 0.12 * (1 - yNorm * 0.35) +
            slopeLit * (1 - yNorm * 0.3) +
            dither;
          const clamped = Math.max(0, Math.min(0.999, contourVal));
          const band = Math.floor(clamped * desertFgRamp.length);
          fCtx.fillStyle = desertFgRamp[band];
          fCtx.fillRect(gx * px, gy * px, px, px);
        }
      }

      // Wind-rippled desert sand crests
      for (let row = 0; row < 10; row++) {
        for (let col = 0; col < 6; col++) {
          const h = pixelHash(col, row, 379);
          if (h < 0.30) continue;
          const gx = Math.floor((col * 42 + pixelHash(col, row, 383) * 28) % (GW - 16));
          const gy = 7 + row * 10 + Math.floor(pixelHash(col, row, 389) * 6);
          if (gy >= GH - 18) continue;
          const rw = (9 + Math.floor(h * 12)) * px;
          const x = gx * px;
          const y = gy * px;
          fCtx.fillStyle = gy < 46 ? '#ae6736' : gy < 78 ? '#7c4124' : '#4b2516';
          fCtx.fillRect(x, y + px, rw, px);
          fCtx.fillStyle = gy < 46 ? '#ebb068' : gy < 78 ? '#ce8c4a' : '#96532c';
          fCtx.fillRect(x + 2, y, Math.max(4, rw - 4), px);
        }
      }

      // Scattered desert red-rock stones & dark olive scrub clumps matching bottom of mid-desert.png
      const cellCols = 7;
      const cellRows = 4;
      for (let cy = 0; cy < cellRows; cy++) {
        for (let cx = 0; cx < cellCols; cx++) {
          const h = pixelHash(cx, cy, 397);
          const h2 = pixelHash(cx, cy, 401);
          const gx = Math.floor(cx * (GW / cellCols) + 4 + h2 * (GW / cellCols - 14));
          const gy = 10 + cy * 24 + Math.floor(pixelHash(cx, cy, 409) * 14);
          const x = gx * px;
          const y = gy * px;

          if (h > 0.48) {
            // Weathered red-rock sandstone cobble
            const rockDark = gy < 56 ? '#542416' : '#32140c';
            const rockMid = gy < 56 ? '#96482c' : '#6c321e';
            const rockLit = gy < 56 ? '#c46c42' : '#96482c';
            const rockHi = gy < 56 ? '#e29860' : '#bc6c42';
            const rw = h > 0.74 ? 16 : 12;

            fCtx.fillStyle = rockDark;
            fCtx.fillRect(x, y + px, rw, px);
            fCtx.fillStyle = rockMid;
            fCtx.fillRect(x, y - px, rw, px * 2);
            fCtx.fillStyle = rockLit;
            fCtx.fillRect(x + 2, y - px * 2, Math.max(6, rw - 4), px * 2);
            fCtx.fillStyle = rockHi;
            fCtx.fillRect(x + 2, y - px * 2, Math.max(4, Math.floor(rw * 0.45)), px);
          } else {
            // Compact olive desert scrub bush
            const darkLeaf = gy < 56 ? '#263012' : '#18200a';
            const midLeaf = gy < 56 ? '#3d4c1c' : '#2a3614';
            const litLeaf = gy < 56 ? '#586c28' : '#3f4e1e';
            const hiLeaf = gy < 56 ? '#768c38' : '#586c28';

            fCtx.fillStyle = darkLeaf;
            fCtx.fillRect(x - 2, y + px, 16, px);
            fCtx.fillStyle = midLeaf;
            fCtx.fillRect(x, y - px, 14, px * 2);
            fCtx.fillRect(x + 2, y - px * 2, 10, px);
            fCtx.fillStyle = litLeaf;
            fCtx.fillRect(x, y - px, 10, px);
            fCtx.fillRect(x + 2, y - px * 2, 8, px);
            fCtx.fillStyle = hiLeaf;
            fCtx.fillRect(x + 2, y - px * 2, 4, px);
          }
        }
      }
    } else {
      const fgRamp = [
        p.fgShadow,
        fgDeepShad,
        p.fgDeep,
        fgMidDeep,
        p.fgMid,
        fgTopMid,
        p.fgTop,
        fgTopSun,
        p.vergeMid,
      ];

      for (let gy = 0; gy < GH; gy++) {
        const yNorm = gy / (GH - 1);
        // Sculpted rural roadside embankment cross-section:
        //  - Shallow shaded drainage swale directly under road shoulder (gy = 0..7)
        //  - Sunlit grassy embankment crest catching daylight (gy = 7..17)
        //  - Broad rolling meadow sloping smoothly into calm dark foreground beneath HUD
        let profileLight = 0;
        if (gy < 8) {
          profileLight = -0.14 * (1 - gy / 8);
        } else if (gy < 20) {
          const crestT = Math.sin(((gy - 8) / 12) * Math.PI);
          profileLight = 0.14 * crestT;
        }
        // Base depth darkening down the viewport so HUD panels stay crisp & readable
        const baseVal = 0.78 - Math.pow(yNorm, 0.76) * 0.78 + profileLight;

        for (let gx = 0; gx < GW; gx++) {
          // Broad rolling meadow swells + medium grass contour undulations (periodic across 256 texels!)
          const swellC = periodicTileFbm(gx / 32, gy / 18, 8, 3, 41);
          const swellR = periodicTileFbm((gx + 1) / 32, gy / 18, 8, 3, 41);
          const swellD = periodicTileFbm(gx / 32, (gy + 1) / 18, 8, 3, 41);
          // Subtle mowing / wind-swept grass grain wave
          const grain = periodicTileFbm(gx / 12, gy / 8, 21, 2, 73);
          const slopeLit = -(swellR - swellC) * 4.4 - (swellD - swellC) * 2.4;

          // Organic contoured depth transition (zero straight horizontal bars!)
          const contourVal =
            baseVal +
            (swellC - 0.5) * 0.34 +
            (grain - 0.5) * 0.12 +
            slopeLit * (1 - yNorm * 0.45);
          const clamped = Math.max(0, Math.min(0.999, contourVal));
          const band = Math.floor(clamped * fgRamp.length);
          fCtx.fillStyle = fgRamp[band];
          fCtx.fillRect(gx * px, gy * px, px, px);
        }
      }

      // Painterly layered grass tufts, dark meadow hollows, and natural clustered wildflower drifts
      for (let gx = 0; gx < GW; gx++) {
        for (let gy = 5; gy < GH - 4; gy++) {
          const h = pixelHash(gx, gy, 37);
          const x = gx * px;
          const y = gy * px;

          if (h > 0.974) {
            // Sculpted 16-bit 4-blade meadow tuft shaded by depth zone
            const tipCol =
              gy < 24 ? p.vergeHighlight : gy < 52 ? p.vergeMid : gy < 88 ? p.fgTop : p.fgMid;
            const midCol =
              gy < 24 ? p.fgTop : gy < 52 ? p.fgMid : gy < 88 ? p.fgDeep : p.fgShadow;
            const rootCol = gy < 32 ? p.fgDeep : p.fgShadow;

            fCtx.fillStyle = rootCol;
            fCtx.fillRect(x, y + px, 10, px);
            fCtx.fillStyle = midCol;
            fCtx.fillRect(x, y, 8, px);
            fCtx.fillStyle = tipCol;
            fCtx.fillRect(x, y - px, px, px);
            fCtx.fillRect((x + 4) % 512, y - px * 2, px, px * 2);
            fCtx.fillRect((x + 8) % 512, y - px, px, px);
          } else if (h < 0.0028 && gy >= 9 && gy <= 56) {
            // Natural clustered wildflower drift (3–4 blooms on dark-green foliage cushion — never confetti!)
            const flower = h < 0.0014 ? p.vergeFlowerA : p.vergeFlowerB;
            const flowerHi = blendHex(flower, '#ffffff', 0.32);
            fCtx.fillStyle = p.fgDeep;
            fCtx.fillRect(x - 2, y + px, 12, px * 2);
            fCtx.fillStyle = p.fgMid;
            fCtx.fillRect(x, y, 10, px);
            fCtx.fillStyle = flower;
            fCtx.fillRect(x, y - px, px, px);
            fCtx.fillRect((x + 4) % 512, y, px, px);
            fCtx.fillRect((x + 8) % 512, y - px, px, px);
            fCtx.fillStyle = flowerHi;
            fCtx.fillRect((x + 4) % 512, y - px, px, px);
          } else if (h > 0.954 && h <= 0.960 && gy >= 10 && gy <= 90) {
            // Soft horizontal sunlit grass-blade stroke adding directional wind sweep
            fCtx.fillStyle = gy < 38 ? fgTopSun : gy < 72 ? fgTopMid : fgMidDeep;
            fCtx.fillRect(x, y, 6, px);
          }
        }
      }
    }
  }

  // 3. Horizon Apron Tile (256x64) — painterly undulating meadow OR golden desert floor behind mid.png on descents
  const apronTile = document.createElement('canvas');
  apronTile.width = 256;
  apronTile.height = 64;
  const aCtx = apronTile.getContext('2d');
  if (aCtx) {
    aCtx.imageSmoothingEnabled = false;
    const apronRamp = isDesert
      ? ['#cb8047', '#dc9753', '#e7a75f', '#efb972']
      : [p.vergeDeep, p.meadowStripe, p.meadowApron, vergeSunMid];
    for (let gy = 0; gy < 32; gy++) {
      for (let gx = 0; gx < 128; gx++) {
        const n = periodicTileFbm(gx / 20, gy / (isDesert ? 6 : 10), 6, 3, 79);
        const val = Math.max(0, Math.min(0.999, (isDesert ? 0.62 : 0.56) + (n - 0.5) * 0.58));
        aCtx.fillStyle = apronRamp[Math.floor(val * apronRamp.length)];
        aCtx.fillRect(gx * px, gy * px, px, px);
      }
    }
  }

  // 4. Wide 16-Bit Road Surface Tile (512x64) — 4x wider, painterly tarmac / cobbles / sterrato!
  const asphaltTile = document.createElement('canvas');
  asphaltTile.width = 512;
  asphaltTile.height = 64;
  const rCtx = asphaltTile.getContext('2d');
  if (rCtx) {
    rCtx.imageSmoothingEnabled = false;
    const GW = 256;
    const GH = 32;

    if (roadType === 'sterrato') {
      // Authentic Strade Bianche sunlit pale Tuscan limestone gravel (NOT flat dark mud!)
      const gravelRamp = ['#7b5d3f', '#92724f', '#ab8b65', '#c3a57d', '#d6bc96', '#e5d1b0'];
      for (let gy = 0; gy < GH; gy++) {
        const vNorm = gy / (GH - 1);
        // Two bright compacted tire tracks separated by a looser dusty center crown & shoulder berms
        const trackUpper = Math.exp(-Math.pow((vNorm - 0.27) / 0.13, 2));
        const trackLower = Math.exp(-Math.pow((vNorm - 0.70) / 0.13, 2));
        const edgeBerm = Math.pow(Math.abs(vNorm - 0.5) * 2, 2.4) * 0.26;
        const camber = (0.5 - vNorm) * 0.12;
        for (let gx = 0; gx < GW; gx++) {
          const patch = periodicTileFbm(gx / 22, gy / 10, 12, 3, 91);
          const grit = periodicTileFbm(gx / 5, gy / 3, 51, 2, 127);
          const val =
            0.52 +
            (trackUpper + trackLower) * 0.24 -
            edgeBerm +
            camber +
            (patch - 0.5) * 0.34 +
            (grit - 0.5) * 0.16;
          const band = Math.max(0, Math.min(gravelRamp.length - 1, Math.floor(val * gravelRamp.length)));
          rCtx.fillStyle = gravelRamp[band];
          rCtx.fillRect(gx * px, gy * px, px, px);
        }
      }
      // Sculpted pale limestone pebbles with subtle dark drop shadow along loose gravel strips
      for (let gx = 0; gx < GW; gx++) {
        for (let gy = 1; gy < GH - 1; gy++) {
          const h = pixelHash(gx, gy, 149);
          const inLooseZone = gy < 5 || gy > 25 || (gy >= 13 && gy <= 18);
          if (inLooseZone && h > 0.935) {
            const x = gx * px;
            const y = gy * px;
            rCtx.fillStyle = '#6c4f34';
            rCtx.fillRect(x, y + px, 4, px);
            rCtx.fillStyle = h > 0.968 ? '#f1e3c8' : '#d8c19d';
            rCtx.fillRect(x, y, 4, px);
          }
        }
      }
    } else if (roadType === 'cobbles') {
      // Rich 512x64 staggered Belgian/Northern-French granite pavé masonry
      rCtx.fillStyle = '#252f3e'; // deep dusty mortar bed
      rCtx.fillRect(0, 0, 512, 64);
      const stoneRows = 8;
      const stoneH = 8;
      // Subtle warm-grey, blue-slate, and mossy-ochre granite stone palette
      const stoneBodies = ['#5d6b7d', '#505e70', '#687382', '#61635f', '#4b5869', '#707b8a'];
      const stoneHighs = ['#8b99ab', '#7c8a9c', '#98a3b0', '#8d8f88', '#738294', '#a3aebd'];
      const stoneDarks = ['#343f4f', '#2b3645', '#3d4754', '#3b3d3a', '#283342', '#424c5c'];

      for (let row = 0; row < stoneRows; row++) {
        const sy = row * stoneH;
        const vNorm = (row + 0.5) / stoneRows;
        const crownLit = (row === 2 || row === 5) ? 1 : 0; // subtly worn wheel tracks
        let sx = (row % 2) * 8;
        let colIdx = 0;
        while (sx < 512) {
          const hLen = pixelHash(colIdx, row, 53);
          // Vary stone width organically (14, 16, or 18px) while wrapping cleanly at 512
          const rawW = hLen > 0.66 ? 18 : hLen > 0.33 ? 16 : 14;
          const sw = Math.min(rawW, 512 - sx);
          if (sw >= 8) {
            const hCol = pixelHash(colIdx + 17, row * 3, 61);
            const palIdx = Math.floor(hCol * stoneBodies.length) % stoneBodies.length;
            const body = crownLit && hCol > 0.4 ? stoneHighs[palIdx] : stoneBodies[palIdx];
            const hi = blendHex(stoneHighs[palIdx], '#cbd5e1', crownLit ? 0.35 : 0.15);
            const sh = stoneDarks[palIdx];

            // Stone main block with 2px mortar gap
            rCtx.fillStyle = body;
            rCtx.fillRect(sx + 1, sy + 1, sw - 2, stoneH - 2);
            // Upper-left 16-bit sunlit stone bevel
            rCtx.fillStyle = hi;
            rCtx.fillRect(sx + 1, sy + 1, Math.max(2, sw - 4), 2);
            rCtx.fillRect(sx + 1, sy + 1, 2, stoneH - 3);
            // Lower-right shadowed granite edge
            rCtx.fillStyle = sh;
            rCtx.fillRect(sx + 2, sy + stoneH - 3, sw - 3, 2);
            rCtx.fillRect(sx + sw - 2, sy + 2, 1, stoneH - 3);
          }
          sx += rawW;
          colIdx++;
        }
        // Subtle dusty earth/sand settled in the curb-edge cobble joints
        if (vNorm < 0.18 || vNorm > 0.82) {
          rCtx.fillStyle = 'rgba(148, 134, 112, 0.24)';
          rCtx.fillRect(0, sy + stoneH - 2, 512, 2);
        }
      }
    } else {
      // Painterly 512x64 weathered 16-bit European/Asian tarmac (ZERO TV-static noise!)
      const tarmacRamp = ['#232f3f', '#2b384a', '#324155', '#3b4a60', '#45556c', '#506178'];
      for (let gy = 0; gy < GH; gy++) {
        const vNorm = gy / (GH - 1);
        // Subtle cambered road lighting: sunlit upper crown, darker worn peloton tire tracks, shaded lower edge
        const camber = (0.42 - vNorm) * 0.22;
        const tireTrackA = Math.exp(-Math.pow((vNorm - 0.28) / 0.10, 2)) * -0.14;
        const tireTrackB = Math.exp(-Math.pow((vNorm - 0.68) / 0.10, 2)) * -0.14;
        const centerCrown = Math.exp(-Math.pow((vNorm - 0.48) / 0.11, 2)) * 0.10;
        const lowerEdgeShade = vNorm > 0.84 ? -0.16 * ((vNorm - 0.84) / 0.16) : 0;

        for (let gx = 0; gx < GW; gx++) {
          // Broad subtle macadam weathering + gentle longitudinal wear streaks (NO salt-and-pepper static!)
          const weather = periodicTileFbm(gx / 28, gy / 12, 9, 3, 107);
          const streak = periodicTileFbm(gx / 18, gy / 3.5, 14, 2, 131);
          const micro = periodicTileNoise(gx / 3, gy / 2.5, 85, 163);
          const val =
            0.52 +
            camber +
            tireTrackA +
            tireTrackB +
            centerCrown +
            lowerEdgeShade +
            (weather - 0.5) * 0.28 +
            (streak - 0.5) * 0.14 +
            (micro - 0.5) * 0.08;
          const band = Math.max(0, Math.min(tarmacRamp.length - 1, Math.floor(val * tarmacRamp.length)));
          rCtx.fillStyle = tarmacRamp[band];
          rCtx.fillRect(gx * px, gy * px, px, px);
        }
      }

      // 2 subtle weathered darker-asphalt resurfaced patches across the 512px road span
      const patches = [
        { x: 64, y: 8, w: 68, h: 16 },
        { x: 318, y: 34, w: 84, h: 18 },
      ];
      for (const patch of patches) {
        rCtx.fillStyle = 'rgba(26, 36, 51, 0.24)';
        rCtx.fillRect(patch.x, patch.y, patch.w, patch.h);
        rCtx.fillStyle = 'rgba(15, 23, 42, 0.34)';
        rCtx.fillRect(patch.x, patch.y, patch.w, 2);
        rCtx.fillRect(patch.x, patch.y + patch.h - 2, patch.w, 2);
        rCtx.fillStyle = 'rgba(148, 163, 184, 0.10)';
        rCtx.fillRect(patch.x + 2, patch.y + 2, patch.w - 4, 2);
      }

      // Delicate weathered bitumen tar-seal seams tilting smoothly with climbs & descents
      const cracks = [
        { x: 184, y: 12, segs: [[0, 0, 14], [14, 2, 10], [24, 0, 12]] },
        { x: 432, y: 42, segs: [[0, 0, 12], [12, -2, 16], [28, 0, 8]] },
      ];
      for (const cr of cracks) {
        for (const [dx, dy, len] of cr.segs) {
          rCtx.fillStyle = 'rgba(15, 23, 42, 0.36)';
          rCtx.fillRect(cr.x + dx, cr.y + dy, len, 2);
          rCtx.fillStyle = 'rgba(148, 163, 184, 0.12)';
          rCtx.fillRect(cr.x + dx, cr.y + dy - 2, len, 2);
        }
      }
    }
  }

  const bundle: CachedTerrainTiles = {
    vergeTile,
    foregroundTile,
    apronTile,
    asphaltTile,
  };
  terrainTileCache.set(key, bundle);
  if (terrainTileCache.size > 36) {
    const first = terrainTileCache.keys().next().value;
    if (first) terrainTileCache.delete(first);
  }
  return bundle;
}

export interface SlopeShearTransform {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

/**
 * Computes an affine vertical-shear matrix (pattern space -> canvas space) for a terrain strip
 * spanning [x0, x1] whose top anchor slopes linearly from y0 to y1 while scrolling by scrollPx.
 *
 * Forward mapping:
 *   x = u - uPhase
 *   y = slope * u + v + (y0 - vOffset - slope * (x0 + uPhase))
 *
 * Guarantees:
 * - Horizontal tile features (asphalt seams, cobble courses, depth bands) tilt at the exact road slope
 * - Vertical tile features (grass blades, wildflower stems) remain upright with gravity
 * - Along y = y0 + slope * (x - x0), v === vOffset everywhere
 * - Both u and v are 100% C0-continuous across every adjacent segment boundary (zero seams!)
 * - Advancing scrollPx slides features strictly along the incline vector (-dx, -slope * dx)
 */
export function computeSlopeShearTransform(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  scrollPx: number,
  tileWidth: number,
  vOffset: number = 0
): SlopeShearTransform {
  const dx = x1 - x0;
  const slope = Math.abs(dx) > 1e-6 ? (y1 - y0) / dx : 0;
  const uPhase = ((scrollPx % tileWidth) + tileWidth) % tileWidth;
  return {
    a: 1,
    b: slope,
    c: 0,
    d: 1,
    e: -uPhase,
    f: y0 - vOffset - slope * (x0 + uPhase),
  };
}

const tilePatternCache = new WeakMap<
  HTMLCanvasElement,
  { repeat?: CanvasPattern | null; 'repeat-x'?: CanvasPattern | null }
>();

function getOrCreateTilePattern(
  ctx: CanvasRenderingContext2D,
  tile: HTMLCanvasElement,
  repetition: 'repeat' | 'repeat-x'
): CanvasPattern | null {
  let entry = tilePatternCache.get(tile);
  if (!entry) {
    entry = {};
    tilePatternCache.set(tile, entry);
  }
  if (entry[repetition] !== undefined) {
    return entry[repetition] ?? null;
  }
  const created = ctx.createPattern(tile, repetition);
  entry[repetition] = created;
  return created;
}

/**
 * Helper to create a scroll-synced CanvasPattern translated horizontally by scrollPx
 * and anchored vertically to anchorY (used for flat horizon meadow apron behind mid.png).
 */
export function createScrolledPattern(
  ctx: CanvasRenderingContext2D,
  tile: HTMLCanvasElement,
  scrollPx: number,
  anchorY: number,
  repetition: 'repeat' | 'repeat-x' = 'repeat'
): CanvasPattern | null {
  const pattern = getOrCreateTilePattern(ctx, tile, repetition);
  if (!pattern) return null;
  if (typeof pattern.setTransform === 'function' && typeof DOMMatrix !== 'undefined') {
    const ox = -(((scrollPx % tile.width) + tile.width) % tile.width);
    pattern.setTransform(new DOMMatrix().translate(ox, anchorY));
  }
  return pattern;
}

/**
 * Fills a curved terrain ribbon (bounded by topEdge and bottomEdge) with a 16-bit CanvasPattern
 * that shears cleanly along every segment's exact gradient slope so road tarmac, cobbles,
 * upper meadow verges, and foreground depth bands tilt naturally up climbs and down descents.
 */
export function fillSlopedTerrainRibbon(
  ctx: CanvasRenderingContext2D,
  topEdge: Array<{ x: number; y: number }>,
  bottomEdge: Array<{ x: number; y: number }>,
  tile: HTMLCanvasElement | null,
  scrollPx: number,
  fallbackColor: string,
  options?: {
    repetition?: 'repeat' | 'repeat-x';
    stride?: number;
    vOffset?: number;
    baseFillColor?: string;
  }
) {
  const n = Math.min(topEdge.length, bottomEdge.length);
  if (n < 2) return;

  const repetition = options?.repetition ?? 'repeat';
  const stride = Math.max(1, options?.stride ?? 3);
  const vOffset = options?.vOffset ?? 0;

  // Always lay down solid base color first so anti-aliasing or repeat-x bounds never reveal gaps
  if (options?.baseFillColor || !tile || typeof DOMMatrix === 'undefined') {
    ctx.fillStyle = options?.baseFillColor || fallbackColor;
    ctx.beginPath();
    ctx.moveTo(topEdge[0].x, topEdge[0].y);
    for (let i = 1; i < n; i++) ctx.lineTo(topEdge[i].x, topEdge[i].y);
    for (let i = n - 1; i >= 0; i--) ctx.lineTo(bottomEdge[i].x, bottomEdge[i].y);
    ctx.closePath();
    ctx.fill();
  }

  if (!tile) return;
  const pattern = getOrCreateTilePattern(ctx, tile, repetition);
  if (!pattern || typeof pattern.setTransform !== 'function' || typeof DOMMatrix === 'undefined') {
    return;
  }

  const last = n - 1;
  ctx.save();
  ctx.fillStyle = pattern;

  for (let i = 0; i < last; i += stride) {
    const next = Math.min(last, i + stride);
    const t0 = topEdge[i];
    const t1 = topEdge[next];
    const b0 = bottomEdge[i];
    const b1 = bottomEdge[next];

    const dx = t1.x - t0.x;
    if (Math.abs(dx) < 1e-4) continue;
    // Skip fully collapsed zero-height ribbon spans (e.g., upper verge removed along cliff drop-offs)
    if (b0.y - t0.y <= 0.15 && b1.y - t1.y <= 0.15) continue;

    const slopeTop = (t1.y - t0.y) / dx;
    const slopeBot = (b1.y - b0.y) / dx;
    const m = computeSlopeShearTransform(
      t0.x,
      t0.y,
      t1.x,
      t1.y,
      scrollPx,
      tile.width,
      vOffset
    );
    pattern.setTransform(new DOMMatrix([m.a, m.b, m.c, m.d, m.e, m.f]));

    // Overlap right edge by 0.75px along extrapolated slope to eliminate subpixel anti-alias cracks
    const pad = next < last ? 0.75 : 0;
    const xRight = t1.x + pad;
    const yBotRight = b1.y + slopeBot * pad;
    const yTopRight = Math.min(yBotRight, t1.y + slopeTop * pad);

    ctx.beginPath();
    ctx.moveTo(t0.x, t0.y);
    ctx.lineTo(xRight, yTopRight);
    ctx.lineTo(xRight, yBotRight);
    ctx.lineTo(b0.x, b0.y);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

/**
 * Vertically shears a wide ground-hugging prop (fence, stone wall, lavender row, shoulder strip)
 * around (anchorX, anchorY) by road slope dy/dx so horizontal rails follow the hillside while
 * posts & stems stay upright.
 */
export function drawShearedAtSlope(
  ctx: CanvasRenderingContext2D,
  anchorX: number,
  anchorY: number,
  slope: number,
  drawFn: () => void
) {
  ctx.save();
  ctx.translate(anchorX, anchorY);
  if (Math.abs(slope) > 0.002) {
    ctx.transform(1, slope, 0, 1, 0, 0);
  }
  drawFn();
  ctx.restore();
}

export function getCachedTerrainTiles(
  theme: RouteTheme,
  roadType: RoadSurfaceType
): CachedTerrainTiles | null {
  return buildTerrainTiles(theme, roadType);
}

/**
 * Draws a crisp 16-bit soft ground contact shadow directly beneath roadside props & fans
 * so nothing looks pasted on or floating.
 */
export function drawGroundContactShadow(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  groundY: number,
  width: number,
  height: number = 4
) {
  const rx = Math.max(3, Math.round(width / 2));
  const ry = Math.max(2, Math.round(height / 2));
  const x = centerX - rx;
  const y = groundY - ry;
  ctx.fillStyle = 'rgba(8, 24, 10, 0.34)';
  ctx.fillRect(x + 2, y, Math.max(2, rx * 2 - 4), ry * 2);
  ctx.fillRect(x, y + 1, rx * 2, Math.max(1, ry * 2 - 2));
}

export interface AtmosphericPerspectiveStyle {
  /** Sky-tinted haze overlay drawn onto Far Background mountains (alpha 0.25) so they recede. */
  farHazeRgba: string;
  farHazeAlpha: number;
  /** Lighter cool atmospheric wash drawn onto Midground hills/trees (alpha 0.12) for foreground pop. */
  midHazeRgba: string;
  midHazeAlpha: number;
  /** Subtle vertical horizon fog band tint at the Far-to-Midground seam. */
  horizonFogPeakRgba: string;
  horizonFogMidRgba: string;
  horizonFogZeroRgba: string;
}

export const ATMOSPHERIC_FAR_HAZE_ALPHA = 0.25;
export const ATMOSPHERIC_MID_HAZE_ALPHA = 0.12;

/**
 * Returns theme-harmonized atmospheric perspective tints for far mountain recession,
 * midground cooling/desaturation, and horizon seam feathering.
 *
 * Clear daylight skies use classic sky-blue haze `rgba(135, 206, 235, 0.25 / 0.12)`,
 * while overcast Northern Classics and golden-hour Tuscany shift hue to match their skies.
 */
export function getAtmosphericPerspectiveStyle(theme: RouteTheme): AtmosphericPerspectiveStyle {
  let hazeR = 135;
  let hazeG = 206;
  let hazeB = 235;
  let fogR = 186;
  let fogG = 224;
  let fogB = 246;
  let fogPeakAlpha = 0.30;

  const roadsideKey = resolveRoadsidePaletteKey(theme);
  if (roadsideKey === 'roubaix' || roadsideKey === 'ardennes' || theme === 'city') {
    hazeR = 156;
    hazeG = 178;
    hazeB = 200;
    fogR = 184;
    fogG = 200;
    fogB = 216;
    fogPeakAlpha = 0.28;
  } else if (roadsideKey === 'strade') {
    hazeR = 224;
    hazeG = 192;
    hazeB = 158;
    fogR = 246;
    fogG = 214;
    fogB = 180;
    fogPeakAlpha = 0.28;
  } else if (roadsideKey === 'middleeast' || roadsideKey === 'arid') {
    hazeR = 232;
    hazeG = 194;
    hazeB = 152;
    fogR = 248;
    fogG = 218;
    fogB = 178;
    fogPeakAlpha = 0.28;
  }

  return {
    farHazeRgba: `rgba(${hazeR}, ${hazeG}, ${hazeB}, ${ATMOSPHERIC_FAR_HAZE_ALPHA})`,
    farHazeAlpha: ATMOSPHERIC_FAR_HAZE_ALPHA,
    midHazeRgba: `rgba(${hazeR}, ${hazeG}, ${hazeB}, ${ATMOSPHERIC_MID_HAZE_ALPHA})`,
    midHazeAlpha: ATMOSPHERIC_MID_HAZE_ALPHA,
    horizonFogPeakRgba: `rgba(${fogR}, ${fogG}, ${fogB}, ${fogPeakAlpha})`,
    horizonFogMidRgba: `rgba(${fogR}, ${fogG}, ${fogB}, ${(fogPeakAlpha * 0.5).toFixed(2)})`,
    horizonFogZeroRgba: `rgba(${fogR}, ${fogG}, ${fogB}, 0)`,
  };
}

export interface HorizonSeamBand {
  seamY: number;
  fogTopY: number;
  fogBottomY: number;
}

/**
 * Computes the vertical fog band positioned right where the lower slopes of the Far Background
 * meet the top ridgeline of the Midground across both valley (elevRatio = 0) and summit (elevRatio = 1).
 */
export function computeHorizonSeamBand(horizon: HorizonLayout): HorizonSeamBand {
  const midSkylineY = horizon.midTopY + horizon.midRenderHeight * 0.28;
  const minSeamY = horizon.farTopY + horizon.farRenderHeight * 0.28;
  const seamY = Math.round(Math.min(horizon.farBottomY, Math.max(minSeamY, midSkylineY)));
  const halfUp = Math.max(54, Math.round(horizon.farRenderHeight * 0.24));
  const halfDown = Math.max(32, Math.round(horizon.farRenderHeight * 0.14));
  const fogTopY = Math.max(0, seamY - halfUp);
  const fogBottomY = Math.max(fogTopY + 24, seamY + halfDown);
  return { seamY, fogTopY, fogBottomY };
}

/**
 * Draws a subtle vertical gradient fog band right where the bottom of the Far Background
 * meets the top of the Midground so distant mountains dissolve smoothly into the horizon seam.
 */
export function drawAtmosphericHorizonMist(
  ctx: CanvasRenderingContext2D,
  width: number,
  horizonOrFarBottomY: HorizonLayout | number,
  theme: RouteTheme,
  alpha: number = 1
) {
  if (alpha <= 0.01 || width <= 0) return;

  let mistTop: number;
  let mistBottom: number;
  if (typeof horizonOrFarBottomY === 'number') {
    if (!Number.isFinite(horizonOrFarBottomY)) return;
    mistTop = Math.max(0, horizonOrFarBottomY - 82);
    mistBottom = horizonOrFarBottomY + 28;
  } else {
    const band = computeHorizonSeamBand(horizonOrFarBottomY);
    mistTop = band.fogTopY;
    mistBottom = band.fogBottomY;
  }

  if (mistBottom <= mistTop) return;

  const atmo = getAtmosphericPerspectiveStyle(theme);
  const grad = ctx.createLinearGradient(0, mistTop, 0, mistBottom);
  grad.addColorStop(0, atmo.horizonFogZeroRgba);
  grad.addColorStop(0.42, atmo.horizonFogMidRgba);
  grad.addColorStop(0.70, atmo.horizonFogPeakRgba);
  grad.addColorStop(1, atmo.horizonFogZeroRgba);

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = grad;
  ctx.fillRect(0, mistTop, width, mistBottom - mistTop);
  ctx.restore();
}

/**
 * Draws an organic multi-lobe 16-bit grassy bank & sculpted hedgerow silhouette along the top edge
 * of the upper road verge so midground artwork blends seamlessly into the 1x ground plane.
 */
export function drawContouredVergeHorizonRim(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  roadThickness: number,
  upperVergeHeight: number,
  theme: RouteTheme,
  roadType: RoadSurfaceType,
  getDropOffSuppression?: (screenX: number) => number
) {
  const p = getGroundPalette(theme, roadType);
  const vergeSunMid = blendHex(p.vergeMid, p.vergeHighlight, 0.52);
  const stepMeters = 1.25;
  const startD =
    Math.floor((sceneryDistance - (cameraX + 90) / pixelsPerMeter) / stepMeters) * stepMeters;
  const endD = sceneryDistance + (width - cameraX + 90) / pixelsPerMeter;
  const slopeSamplePx = 12;

  ctx.save();
  for (let d = startD; d <= endD; d += stepMeters) {
    const sx = cameraX + (d - sceneryDistance) * pixelsPerMeter;
    if (sx < -52 || sx > width + 52) continue;

    const idx = Math.round(d / stepMeters);
    const h = pixelHash(idx, 19, 7);
    const h2 = pixelHash(idx, 23, 3);
    const h3 = pixelHash(idx, 31, 11);

    const moundW = 20 + Math.floor(h * 14) * 2;
    const moundH = 4 + Math.floor(h2 * 3) * 2;

    // Suppress upper verge grass mounds & hedgerows over cliffside drop-off spans so nothing floats above railings
    let vergeHeightHere = upperVergeHeight;
    let vergeHeightNext = upperVergeHeight;
    let suppressRimShrubs = false;
    if (getDropOffSuppression) {
      const sLeft = getDropOffSuppression(sx);
      const sMid = getDropOffSuppression(sx + moundW * 0.5);
      const sRight = getDropOffSuppression(sx + moundW);
      const maxS = Math.max(sLeft, sMid, sRight);
      if (maxS >= 0.25) continue;
      if (maxS > 0.02) {
        suppressRimShrubs = true;
        vergeHeightHere = upperVergeHeight * (1 - sLeft);
        vergeHeightNext = upperVergeHeight * (1 - getDropOffSuppression(sx + slopeSamplePx));
      }
    }

    const realD = cameraDistance + (sx - cameraX) / pixelsPerMeter;
    const vergeTopY = getRoadCenterY(realD) - roadThickness / 2 - vergeHeightHere;
    const yNext =
      getRoadCenterY(realD + slopeSamplePx / pixelsPerMeter) - roadThickness / 2 - vergeHeightNext;
    const slope = (yNext - vergeTopY) / slopeSamplePx;

    // Shear each sculpted bank & silhouette smoothly along the verge slope
    const vergePaletteKey = resolveRoadsidePaletteKey(theme);
    const isAridVerge = vergePaletteKey === 'arid';
    const isDesertVerge = vergePaletteKey === 'middleeast';
    drawShearedAtSlope(ctx, sx, vergeTopY, slope, () => {
      if (isAridVerge) {
        // Soft golden ranch earth swell seamlessly merging mid-arid.png floor (#c89860) into upper verge
        ctx.fillStyle = p.vergeMid;
        ctx.fillRect(-2, -moundH + 4, moundW + 6, moundH);
        ctx.fillStyle = p.vergeHighlight;
        ctx.fillRect(2, -moundH + 2, Math.max(6, Math.floor((moundW - 6) * 0.65)), 2);

        if (suppressRimShrubs) return;
        // Sagebrush shrub or golden dry bunchgrass clump along the top verge horizon
        if (h > 0.72) {
          const rx = 4 + Math.floor(h3 * 6);
          const rw = 14 + Math.floor(h2 * 8);
          const rh = 6 + Math.floor(h * 4);
          const ry = -rh + 4;

          ctx.fillStyle = 'rgba(40, 30, 16, 0.26)';
          ctx.fillRect(rx - 1, 4, rw + 3, 2);
          ctx.fillStyle = '#383018';
          ctx.fillRect(rx, ry + rh - 2, rw, 2);
          ctx.fillStyle = '#585038';
          ctx.fillRect(rx, ry + 2, rw, rh - 4);
          ctx.fillRect(rx + 2, ry, Math.max(6, rw - 6), 4);
          ctx.fillStyle = '#746c4e';
          ctx.fillRect(rx, ry + 2, Math.max(6, Math.floor(rw * 0.68)), Math.max(2, rh - 4));
          ctx.fillStyle = '#8e8666';
          ctx.fillRect(rx + 2, ry, Math.max(4, Math.floor(rw * 0.45)), 2);
        } else if (h < 0.24) {
          // Golden dry bunchgrass tuft
          const bx = 6 + Math.floor(h3 * 6);
          ctx.fillStyle = '#48361c';
          ctx.fillRect(bx, 1, 10, 2);
          ctx.fillStyle = '#b88440';
          ctx.fillRect(bx, -2, 10, 3);
          ctx.fillStyle = '#e2b05e';
          ctx.fillRect(bx + 1, -4, 2, 3);
          ctx.fillRect(bx + 5, -5, 2, 4);
          ctx.fillRect(bx + 8, -3, 2, 2);
        }
        return;
      }

      if (isDesertVerge) {
        // Warm desert sand swell seamlessly merging mid-desert.png floor (#d89854) into upper verge
        ctx.fillStyle = p.vergeMid;
        ctx.fillRect(-2, -moundH + 4, moundW + 6, moundH);
        ctx.fillStyle = p.vergeHighlight;
        ctx.fillRect(2, -moundH + 2, Math.max(6, Math.floor((moundW - 6) * 0.65)), 2);

        if (suppressRimShrubs) return;
        // Red-rock sandstone outcrop or olive desert scrub bush along the top verge horizon
        if (h > 0.72) {
          const rx = 4 + Math.floor(h3 * 6);
          const rw = 14 + Math.floor(h2 * 8);
          const rh = 6 + Math.floor(h * 4);
          const ry = -rh + 4;

          ctx.fillStyle = 'rgba(72, 32, 18, 0.26)';
          ctx.fillRect(rx - 1, 4, rw + 3, 2);
          ctx.fillStyle = '#5e2a18';
          ctx.fillRect(rx, ry + rh - 2, rw, 2);
          ctx.fillStyle = '#96482c';
          ctx.fillRect(rx, ry + 2, rw, rh - 4);
          ctx.fillRect(rx + 2, ry, Math.max(6, rw - 6), 4);
          ctx.fillStyle = '#c46c42';
          ctx.fillRect(rx, ry + 2, Math.max(6, Math.floor(rw * 0.65)), Math.max(2, rh - 4));
          ctx.fillStyle = '#e49a60';
          ctx.fillRect(rx + 2, ry, Math.max(4, Math.floor(rw * 0.45)), 2);
        } else if (h < 0.26) {
          // Compact olive desert scrub bush
          const bx = 6 + Math.floor(h3 * 6);
          ctx.fillStyle = '#263012';
          ctx.fillRect(bx, 1, 10, 2);
          ctx.fillStyle = '#4a5c24';
          ctx.fillRect(bx, -2, 10, 3);
          ctx.fillStyle = '#748836';
          ctx.fillRect(bx + 2, -4, 6, 2);
        }
        return;
      }

      // Softly rounded multi-step grassy swell (upper-left lit, lower-right deep)
      ctx.fillStyle = p.vergeDeep;
      ctx.fillRect(-2, -moundH + 4, moundW + 6, moundH);
      ctx.fillStyle = p.vergeMid;
      ctx.fillRect(0, -moundH + 2, moundW, moundH - 2);
      ctx.fillStyle = vergeSunMid;
      ctx.fillRect(2, -moundH, Math.max(8, moundW - 8), 2);
      ctx.fillStyle = p.vergeHighlight;
      ctx.fillRect(4, -moundH, Math.max(4, Math.floor((moundW - 10) * 0.55)), 2);

      // Sculpted organic 3-lobe hedgerow shrub (replaces boxy 3-rect block!)
      if (!suppressRimShrubs && h > 0.70) {
        const bx = 4 + Math.floor(h3 * 6);
        const bw = 16 + Math.floor(h2 * 10);
        const bh = 8 + Math.floor(h * 6);
        const by = -bh + 4;

        // Soft cast shadow on grass beneath shrub
        ctx.fillStyle = 'rgba(8, 24, 10, 0.28)';
        ctx.fillRect(bx, 4, bw + 2, 2);

        // Deep shadowed lower-right foliage mass (stepped rounded silhouette)
        ctx.fillStyle = p.vergeTuft;
        ctx.fillRect(bx, by + 4, bw, bh - 2);
        ctx.fillRect(bx + 2, by + 2, bw - 4, bh);
        ctx.fillRect(bx + 4, by, Math.max(6, bw - 10), 4);

        // Mid shaded leafy body (organic twin puffs)
        ctx.fillStyle = p.vergeDeep;
        ctx.fillRect(bx, by + 2, bw - 2, bh - 4);
        ctx.fillRect(bx + 2, by, Math.max(6, bw - 8), bh - 4);

        // Upper-left sunlit leafy lobes
        ctx.fillStyle = p.vergeMid;
        ctx.fillRect(bx + 2, by + 2, Math.max(6, Math.floor(bw * 0.65)), Math.max(4, bh - 6));
        ctx.fillRect(bx + 4, by, Math.max(4, Math.floor(bw * 0.45)), 4);

        // Crisp upper-left sunlit leaf rim highlights
        ctx.fillStyle = p.vergeHighlight;
        ctx.fillRect(bx + 4, by, Math.max(4, Math.floor(bw * 0.34)), 2);
        ctx.fillRect(bx + 2, by + 2, 4, 2);

        if (h > 0.86) {
          ctx.fillStyle = h2 > 0.5 ? p.vergeFlowerA : p.vergeFlowerB;
          ctx.fillRect(bx + 4, by + 2, 2, 2);
          ctx.fillRect(bx + Math.max(6, bw - 8), by + 4, 2, 2);
        }
      }
    });
  }
  ctx.restore();
}

/**
 * Draws feathered 16-bit gravel/earth shoulders, subtle crumbled tarmac lip, and overhanging
 * sunlit/shaded grass tufts along both top and bottom road edges, sheared along the exact grade.
 */
export function drawGravelRoadShoulders(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  roadThickness: number,
  theme: RouteTheme,
  roadType: RoadSurfaceType,
  getDropOffSuppression?: (screenX: number) => number
) {
  const p = getGroundPalette(theme, roadType);
  const stepMeters = 0.65;
  const startD =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / stepMeters) * stepMeters;
  const endD = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;
  const segW = Math.max(4, Math.ceil(stepMeters * pixelsPerMeter) + 2);

  ctx.save();
  for (let d = startD; d <= endD; d += stepMeters) {
    const sx = cameraX + (d - sceneryDistance) * pixelsPerMeter;
    if (sx < -32 || sx > width + 32) continue;
    const realD = cameraDistance + (sx - cameraX) / pixelsPerMeter;
    const cy = getRoadCenterY(realD);
    const cyNext = getRoadCenterY(realD + segW / pixelsPerMeter);
    const slope = (cyNext - cy) / segW;
    const yTop = cy - roadThickness / 2;
    const yBot = cy + roadThickness / 2;
    const idx = Math.round(d / stepMeters);
    const h = pixelHash(idx, 41, 5);
    const h2 = pixelHash(idx, 67, 13);
    const h3 = pixelHash(idx, 83, 21);

    // Top shoulder sheared along exact road slope
    const shoulderPaletteKey = resolveRoadsidePaletteKey(theme);
    const isAridShoulder = shoulderPaletteKey === 'arid';
    const isDesertShoulder = shoulderPaletteKey === 'middleeast';
    const isCliffDropOffEdge =
      getDropOffSuppression ? getDropOffSuppression(sx + segW * 0.5) >= 0.35 : false;
    drawShearedAtSlope(ctx, sx, yTop, slope, () => {
      if (isCliffDropOffEdge) {
        // Clean narrow cliff-edge stone/gravel shoulder curb directly beneath the parapet/guardrail
        // with zero grass overhang or green turf tufts above the drop-off edge
        ctx.fillStyle = p.shoulderDark;
        ctx.fillRect(0, -4, segW, 1);
        ctx.fillStyle = p.shoulderMid;
        ctx.fillRect(0, -3, segW, 3);
        ctx.fillStyle = p.shoulderDark;
        ctx.fillRect(0, -1, segW, 1);
        const pebX = Math.floor(h * 4) * 2;
        ctx.fillStyle = p.shoulderLight;
        ctx.fillRect(pebX, -3, 4, 1);
        return;
      }

      if (isAridShoulder) {
        // Sandy ranch dirt shoulder with dry golden grass blades & sage pebbles along upper road edge
        ctx.fillStyle = p.vergeDeep;
        ctx.fillRect(0, -7, segW, 3);
        ctx.fillStyle = p.shoulderMid;
        ctx.fillRect(0, -5, segW, 5);
        ctx.fillStyle = p.shoulderDark;
        ctx.fillRect(0, -2, segW, 2);

        const pebX = Math.floor(h * 4) * 2;
        ctx.fillStyle = p.shoulderLight;
        ctx.fillRect(pebX, -6, 6, 2);
        if (h > 0.42) {
          ctx.fillStyle = '#d8a454';
          ctx.fillRect(Math.min(segW - 4, pebX + 2), -8, 4, 3);
        }
        if (h3 > 0.62) {
          ctx.fillStyle = '#706848';
          ctx.fillRect(Math.min(segW - 2, pebX + 6), -6, 4, 2);
        }
        return;
      }

      if (isDesertShoulder) {
        // Wind-blown golden desert sand shoulder with red-rock grit along upper road edge
        ctx.fillStyle = p.vergeDeep;
        ctx.fillRect(0, -7, segW, 3);
        ctx.fillStyle = p.shoulderMid;
        ctx.fillRect(0, -5, segW, 5);
        ctx.fillStyle = p.shoulderDark;
        ctx.fillRect(0, -2, segW, 2);

        const pebX = Math.floor(h * 4) * 2;
        ctx.fillStyle = p.shoulderLight;
        ctx.fillRect(pebX, -6, 6, 2);
        if (h > 0.45) {
          ctx.fillStyle = '#b55e3c';
          ctx.fillRect(Math.min(segW - 4, pebX + 2), -7, 4, 2);
        }
        if (h3 > 0.64) {
          ctx.fillStyle = '#566828';
          ctx.fillRect(Math.min(segW - 2, pebX + 6), -6, 4, 2);
        }
        return;
      }

      // Soft grass-to-gravel transition shadow + irregular overhanging turf edge
      ctx.fillStyle = p.vergeDeep;
      ctx.fillRect(0, -8, segW, 3);
      ctx.fillStyle = p.vergeTuft;
      ctx.fillRect(0, -6, segW, 2);

      // Multi-tone gravel/earth shoulder bed
      ctx.fillStyle = p.shoulderMid;
      ctx.fillRect(0, -5, segW, 5);
      ctx.fillStyle = p.shoulderDark;
      ctx.fillRect(0, -2, segW, 2);

      // Sunlit gravel pebble clusters catching upper-left light
      const pebX = Math.floor(h * 4) * 2;
      ctx.fillStyle = p.shoulderLight;
      ctx.fillRect(pebX, -5, 4, 2);
      if (h3 > 0.42) {
        ctx.fillRect(Math.min(segW - 2, pebX + 6), -3, 2, 2);
      }
      // Organic overhanging sunlit grass blades creeping onto the upper gravel lip
      if (h > 0.36) {
        const gx = Math.floor(h2 * 5) * 2;
        ctx.fillStyle = p.vergeMid;
        ctx.fillRect(gx, -7, 4, 3);
        ctx.fillStyle = p.vergeHighlight;
        ctx.fillRect(gx, -8, 2, 2);
      }
    });

    // Bottom shoulder sheared along exact road slope
    drawShearedAtSlope(ctx, sx, yBot, slope, () => {
      if (isAridShoulder) {
        // Beveled road curb -> sun-baked ranch dirt shoulder -> dry bunchgrass & sage embankment lip
        ctx.fillStyle = roadType === 'sterrato' ? '#5e442b' : '#26303d';
        ctx.fillRect(0, 0, segW, 2);
        ctx.fillStyle = p.shoulderMid;
        ctx.fillRect(0, 2, segW, 5);
        ctx.fillStyle = p.shoulderDark;
        ctx.fillRect(0, 5, segW, 2);
        const pebX = Math.floor(h2 * 4) * 2;
        ctx.fillStyle = p.shoulderLight;
        ctx.fillRect(pebX, 2, 6, 2);
        if (h3 < 0.48) {
          ctx.fillStyle = '#c89048';
          ctx.fillRect(Math.min(segW - 2, pebX + 4), 5, 4, 3);
        }
        ctx.fillStyle = '#644c28';
        ctx.fillRect(0, 7, segW, 2);
        return;
      }

      if (isDesertShoulder) {
        // Beveled road curb -> sunlit desert sand shoulder -> red-rock sandstone grit embankment lip
        ctx.fillStyle = roadType === 'sterrato' ? '#5e442b' : '#26303d';
        ctx.fillRect(0, 0, segW, 2);
        ctx.fillStyle = p.shoulderMid;
        ctx.fillRect(0, 2, segW, 5);
        ctx.fillStyle = p.shoulderDark;
        ctx.fillRect(0, 5, segW, 2);
        const pebX = Math.floor(h2 * 4) * 2;
        ctx.fillStyle = p.shoulderLight;
        ctx.fillRect(pebX, 2, 6, 2);
        if (h3 < 0.48) {
          ctx.fillStyle = '#b55e3c';
          ctx.fillRect(Math.min(segW - 2, pebX + 4), 5, 4, 3);
        }
        ctx.fillStyle = '#7c4124';
        ctx.fillRect(0, 7, segW, 2);
        return;
      }

      // Crisp 2px dark road-edge thickness bevel (gives tarmac real slab depth!)
      ctx.fillStyle = roadType === 'sterrato' ? '#5e442b' : '#1e293b';
      ctx.fillRect(0, 0, segW, 2);

      // Sun-dusted gravel/dirt shoulder berm
      ctx.fillStyle = p.shoulderMid;
      ctx.fillRect(0, 2, segW, 5);
      ctx.fillStyle = p.shoulderDark;
      ctx.fillRect(0, 5, segW, 2);

      // Individual sunlit gravel stones
      const pebX = Math.floor(h2 * 4) * 2;
      ctx.fillStyle = p.shoulderLight;
      ctx.fillRect(pebX, 2, 4, 2);
      if (h3 < 0.55) {
        ctx.fillStyle = p.shoulderDark;
        ctx.fillRect(Math.min(segW - 2, pebX + 4), 4, 4, 2);
      }

      // Recessed embankment shadow + overhanging grass tufts along the lower shoulder edge
      ctx.fillStyle = p.fgShadow;
      ctx.fillRect(0, 7, segW, 2);
      if (h2 > 0.32) {
        const gx = Math.floor(h * 5) * 2;
        ctx.fillStyle = p.fgDeep;
        ctx.fillRect(gx, 6, 6, 3);
        ctx.fillStyle = p.fgTop;
        ctx.fillRect(gx + 2, 5, 2, 2);
      }
    });
  }
  ctx.restore();
}

/**
 * Draws a graceful, low-profile 1.28x fast foreground parallax layer of wind-swept tapered grass
 * blades and subtle wildflower stems along the very bottom edge (no boxy rectangles!).
 */
export function drawForegroundParallaxPassby(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  sceneryDistance: number,
  pixelsPerMeter: number,
  theme: RouteTheme,
  roadType: RoadSurfaceType
) {
  const p = getGroundPalette(theme, roadType);
  const fgScrollDist = sceneryDistance * 1.28;
  const spacingMeters = 2.4;
  const startD = Math.floor((fgScrollDist - 80 / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endD = fgScrollDist + (width + 80) / pixelsPerMeter;

  ctx.save();
  for (let d = startD; d <= endD; d += spacingMeters) {
    const sx = (d - fgScrollDist) * pixelsPerMeter;
    if (sx < -44 || sx > width + 44) continue;
    const idx = Math.round(d / spacingMeters);
    const h = pixelHash(idx, 89, 17);
    const h2 = pixelHash(idx, 97, 29);
    const h3 = pixelHash(idx, 103, 43);

    const moundH = 6 + Math.floor(h * 8);
    const moundW = 24 + Math.floor(h2 * 20);
    const baseY = height;

    const fgPaletteKey = resolveRoadsidePaletteKey(theme);
    if (fgPaletteKey === 'arid') {
      // Layered sagebrush shrubs & fanning dry golden bunchgrass rushing past at 1.28x along the bottom edge
      const shrubH = 8 + Math.floor(h * 10);
      const shrubW = 22 + Math.floor(h2 * 22);
      ctx.fillStyle = p.fgSilhouette;
      ctx.fillRect(sx, baseY - Math.max(4, shrubH - 4), shrubW, Math.max(4, shrubH - 4));
      ctx.fillRect(sx + 4, baseY - shrubH + 2, Math.max(8, shrubW - 8), 4);
      ctx.fillRect(sx + 8, baseY - shrubH, Math.max(6, shrubW - 16), 2);
      // Sagebrush / dry olive rim highlights
      ctx.fillStyle = p.fgDeep;
      ctx.fillRect(sx + 2, baseY - shrubH + 4, Math.max(6, Math.floor(shrubW * 0.58)), 2);
      ctx.fillStyle = h > 0.5 ? p.fgTop : p.fgMid;
      ctx.fillRect(sx + 6, baseY - shrubH, Math.max(4, Math.floor((shrubW - 12) * 0.5)), 2);

      // Fanning golden dry bunchgrass stalks rising beside the sagebrush
      if (h3 > 0.35) {
        const bx = sx + Math.floor(shrubW * 0.55);
        const by = baseY - shrubH;
        ctx.fillStyle = '#684a24';
        ctx.fillRect(bx, by - 5, 2, 7);
        ctx.fillRect(bx - 3, by - 7, 2, 5);
        ctx.fillRect(bx + 3, by - 6, 2, 4);
        ctx.fillStyle = '#c89048';
        ctx.fillRect(bx - 3, by - 8, 2, 3);
        ctx.fillRect(bx, by - 7, 2, 3);
        ctx.fillRect(bx + 3, by - 7, 2, 2);
      }
      continue;
    }

    if (fgPaletteKey === 'middleeast') {
      // Stepped red-rock sandstone boulders & olive desert scrub rushing past at 1.28x along the bottom edge
      const rockH = 8 + Math.floor(h * 10);
      const rockW = 24 + Math.floor(h2 * 22);
      ctx.fillStyle = p.fgSilhouette;
      ctx.fillRect(sx, baseY - Math.max(4, rockH - 4), rockW, Math.max(4, rockH - 4));
      ctx.fillRect(sx + 4, baseY - rockH + 2, Math.max(8, rockW - 8), 4);
      ctx.fillRect(sx + 8, baseY - rockH, Math.max(6, rockW - 16), 2);
      // Warm sandstone rim highlights
      ctx.fillStyle = p.fgDeep;
      ctx.fillRect(sx + 2, baseY - rockH + 4, Math.max(6, Math.floor(rockW * 0.6)), 2);
      ctx.fillStyle = p.fgMid;
      ctx.fillRect(sx + 6, baseY - rockH, Math.max(4, Math.floor((rockW - 12) * 0.5)), 2);

      // Compact olive desert scrub tuft tucked beside the rock
      if (h3 > 0.42) {
        const bx = sx + Math.floor(rockW * 0.6);
        const by = baseY - rockH;
        ctx.fillStyle = '#263012';
        ctx.fillRect(bx, by - 4, 8, 5);
        ctx.fillStyle = '#4a5c24';
        ctx.fillRect(bx + 1, by - 6, 6, 3);
        ctx.fillStyle = '#748836';
        ctx.fillRect(bx + 2, by - 7, 3, 2);
      }
      continue;
    }

    // Tapered dark meadow silhouette base (stepped rounded curve, zero boxy blocks)
    ctx.fillStyle = p.fgSilhouette;
    ctx.fillRect(sx, baseY - Math.max(4, moundH - 4), moundW, Math.max(4, moundH - 4));
    ctx.fillRect(sx + 4, baseY - moundH + 2, Math.max(8, moundW - 8), 4);
    ctx.fillRect(sx + 8, baseY - moundH, Math.max(6, moundW - 16), 2);

    // Subtle upper-left sunlit rim on the rounded grass bank
    ctx.fillStyle = p.fgDeep;
    ctx.fillRect(sx + 4, baseY - moundH + 2, Math.max(6, Math.floor((moundW - 8) * 0.55)), 2);

    // Individual tapered, slightly wind-angled grass blades rising smoothly out of the silhouette
    const bladeCount = 3 + Math.floor(h3 * 3);
    for (let b = 0; b < bladeCount; b++) {
      const bh = pixelHash(idx * 7 + b, 131, 5);
      const bx = sx + 4 + Math.floor(((b + 0.5) / bladeCount) * (moundW - 8));
      const bladeH = 6 + Math.floor(bh * 10);
      const lean = bh > 0.5 ? 2 : -2;

      ctx.fillStyle = p.fgSilhouette;
      ctx.fillRect(bx, baseY - moundH - Math.floor(bladeH * 0.5), 2, Math.ceil(bladeH * 0.6));
      ctx.fillStyle = p.fgDeep;
      ctx.fillRect(bx + lean, baseY - moundH - bladeH + 2, 2, Math.max(2, Math.floor(bladeH * 0.5)));
      ctx.fillStyle = p.fgMid;
      ctx.fillRect(bx + lean, baseY - moundH - bladeH, 2, 2);
    }

    // Occasional delicate rim-lit wildflower stalk along the bottom border
    if (h > 0.78) {
      const fx = sx + Math.floor(moundW * 0.42);
      const fy = baseY - moundH - 10;
      ctx.fillStyle = p.fgDeep;
      ctx.fillRect(fx, fy + 2, 2, 10);
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = h2 > 0.5 ? p.vergeFlowerA : p.vergeFlowerB;
      ctx.fillRect(fx - 1, fy, 4, 2);
      ctx.fillRect(fx, fy - 2, 2, 2);
      ctx.globalAlpha = 1;
    }
  }
  ctx.restore();
}

/**
 * Draws a subtle, slope-sheared physical 16-bit road transition seam right at a sector
 * surface boundary (tarmac <-> cobbles, tarmac <-> sterrato, or cobbles <-> sterrato).
 * Anchored directly to boundaryScreenX so the seam stays locked to the scrolling road
 * surface with zero skating.
 */
export function drawRoadSurfaceTransitionSeam(
  ctx: CanvasRenderingContext2D,
  boundaryScreenX: number,
  boundaryMeters: number,
  cameraDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  roadThickness: number,
  getRoadCenterY: (dist: number) => number,
  fromRoadType: RoadSurfaceType,
  toRoadType: RoadSurfaceType
) {
  if (fromRoadType === toRoadType) return;
  const realD = cameraDistance + (boundaryScreenX - cameraX) / pixelsPerMeter;
  const yCenter = getRoadCenterY(realD);
  const samplePx = 12;
  const yNext = getRoadCenterY(realD + samplePx / pixelsPerMeter);
  const slope = (yNext - yCenter) / samplePx;
  const halfH = Math.max(12, Math.round(roadThickness / 2));
  const seamSeed = Math.abs(Math.round(boundaryMeters));

  drawShearedAtSlope(ctx, boundaryScreenX, yCenter, slope, () => {
    const involvesCobbles = fromRoadType === 'cobbles' || toRoadType === 'cobbles';
    const involvesSterrato = fromRoadType === 'sterrato' || toRoadType === 'sterrato';

    if (involvesCobbles) {
      // Direction pointing into the cobble sector (+1 = right, -1 = left)
      const cobbleDir = toRoadType === 'cobbles' ? 1 : -1;

      // Subtle recessed dark bitumen expansion / mortar seam
      ctx.fillStyle = 'rgba(15, 23, 42, 0.46)';
      ctx.fillRect(-1, -halfH + 1, 2, halfH * 2 - 2);

      // Staggered granite header course (edging setts) anchoring the pavé sector
      const stoneBodies = ['#64748b', '#505e70', '#6e7b8b', '#4b5869'];
      const stoneHighs = ['#94a3b8', '#8b99ab', '#a3aebd', '#7c8a9c'];
      const stoneDarks = ['#2b3645', '#343f4f', '#252f3e', '#384454'];
      const blockH = 7;
      let rowIdx = 0;

      for (let sy = -halfH + 2; sy < halfH - 3; sy += blockH) {
        const h = pixelHash(seamSeed + rowIdx * 13, rowIdx, 71);
        const h2 = pixelHash(seamSeed + rowIdx * 7, rowIdx + 5, 83);
        const bh = Math.min(blockH - 1, halfH - 2 - sy);
        if (bh < 3) break;

        const sw = h > 0.55 ? 8 : 6;
        const jitterX = Math.round((h2 - 0.5) * 2);
        const sx = cobbleDir > 0 ? 1 + jitterX : -1 - sw + jitterX;
        const palIdx = Math.floor(h * stoneBodies.length) % stoneBodies.length;

        // Mortar pocket behind sett
        ctx.fillStyle = 'rgba(20, 28, 40, 0.52)';
        ctx.fillRect(sx - 1, sy, sw + 2, bh + 1);
        // Granite sett body
        ctx.fillStyle = stoneBodies[palIdx];
        ctx.fillRect(sx, sy, sw, bh);
        // Upper-left sunlit stone bevel
        ctx.fillStyle = stoneHighs[palIdx];
        ctx.fillRect(sx, sy, Math.max(2, sw - 2), 2);
        ctx.fillRect(sx, sy, 2, Math.max(2, bh - 1));
        // Lower-right shadow bevel
        ctx.fillStyle = stoneDarks[palIdx];
        ctx.fillRect(sx + 1, sy + bh - 1, sw - 1, 1);

        // Occasional second staggered sett trailing into the cobbles for organic meshing
        if (h2 > 0.45) {
          const sx2 = cobbleDir > 0 ? sx + sw + 2 : sx - 6;
          ctx.fillStyle = 'rgba(100, 116, 139, 0.52)';
          ctx.fillRect(sx2, sy + 1, 4, Math.max(2, bh - 2));
          ctx.fillStyle = 'rgba(203, 213, 225, 0.30)';
          ctx.fillRect(sx2, sy + 1, 2, 2);
        }

        // Subtle asphalt lip wear / dusty flecks on the opposite (tarmac/gravel) side
        if (h > 0.35) {
          const dustX = cobbleDir > 0 ? -4 - Math.floor(h2 * 5) : 3 + Math.floor(h2 * 5);
          ctx.fillStyle = involvesSterrato
            ? 'rgba(214, 188, 150, 0.48)'
            : 'rgba(148, 163, 184, 0.24)';
          ctx.fillRect(dustX, sy + 2, 2, 2);
        }

        rowIdx++;
      }
    }

    if (involvesSterrato) {
      // Direction pointing into the sterrato sector (+1 = right, -1 = left)
      const gravelDir = toRoadType === 'sterrato' ? 1 : -1;

      // Subtle warm limestone dust wash drifting slightly onto the adjacent road
      const dustGrad = ctx.createLinearGradient(-16 * gravelDir, 0, 16 * gravelDir, 0);
      dustGrad.addColorStop(0, 'rgba(214, 188, 150, 0)');
      dustGrad.addColorStop(0.45, 'rgba(214, 188, 150, 0.22)');
      dustGrad.addColorStop(0.75, 'rgba(214, 188, 150, 0.16)');
      dustGrad.addColorStop(1, 'rgba(214, 188, 150, 0)');
      ctx.fillStyle = dustGrad;
      ctx.fillRect(-16, -halfH + 1, 32, halfH * 2 - 2);

      // Subtle peloton tire-track dust streaks carried a short distance past the seam
      const trackYOffsets = [-Math.round(halfH * 0.42), Math.round(halfH * 0.38)];
      for (const ty of trackYOffsets) {
        ctx.fillStyle = 'rgba(229, 209, 176, 0.22)';
        const streakX = gravelDir > 0 ? -12 : 0;
        ctx.fillRect(streakX, ty - 2, 12, 4);
      }

      // Organic irregular asphalt-to-gravel crumbled edge + scattered limestone pebbles
      const pebbleCount = Math.max(14, Math.round(halfH * 0.85));
      for (let i = 0; i < pebbleCount; i++) {
        const h1 = pixelHash(seamSeed + i * 19, i, 97);
        const h2 = pixelHash(seamSeed + i * 31, i + 3, 109);
        const h3 = pixelHash(seamSeed + i * 43, i + 7, 127);

        const py = Math.round(-halfH + 2 + h1 * (halfH * 2 - 6));
        // Concentrate pebbles near x = 0 with a natural tail onto the tarmac side
        const rawOffset = (h2 * h2) * 14;
        const px = Math.round(h3 > 0.34 ? gravelDir * (rawOffset * 0.75) : -gravelDir * (rawOffset * 0.95));
        const pw = h1 > 0.65 ? 4 : 2;

        // Crumbled dark tarmac lip flecks right near x = 0 when bordering tarmac
        if (!involvesCobbles && Math.abs(px) <= 3 && h3 < 0.42) {
          ctx.fillStyle = 'rgba(30, 41, 59, 0.42)';
          ctx.fillRect(px - gravelDir * 2, py, 4, 2);
        }

        // Shadowed pale limestone gravel speck
        ctx.fillStyle = 'rgba(108, 79, 52, 0.42)';
        ctx.fillRect(px, py + 2, pw, 2);
        ctx.fillStyle = h2 > 0.55 ? 'rgba(241, 227, 200, 0.78)' : 'rgba(195, 165, 125, 0.68)';
        ctx.fillRect(px, py, pw, 2);
      }
    }
  });
}
