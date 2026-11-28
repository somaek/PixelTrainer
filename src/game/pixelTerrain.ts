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
  arid: 'middleeast',
  'east-asia': 'kyushu',
  nordic: 'poland',
  city: 'classic',
  'alpine-foothills': 'france',
  'front-range': 'middleeast',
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
    mistRgba: 'rgba(219, 238, 255, 0.24)',
    meadowApron: '#3d8824',
    meadowStripe: '#33761e',
    vergeHighlight: '#5ca92c',
    vergeMid: '#418c24',
    vergeDeep: '#29681b',
    vergeTuft: '#1b4f15',
    vergeFlowerA: '#ef4444', // Polish field poppy
    vergeFlowerB: '#fef08a', // Meadow dandelion
    shoulderLight: '#c4b8a0',
    shoulderMid: '#948973',
    shoulderDark: '#5e5545',
    fgTop: '#2f7221',
    fgMid: '#215819',
    fgDeep: '#163f13',
    fgShadow: '#0d2b0d',
    fgSilhouette: '#081b09',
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
    meadowApron: '#1f7a38',
    meadowStripe: '#19692f',
    vergeHighlight: '#3aa04f',
    vergeMid: '#21823b',
    vergeDeep: '#155c28',
    vergeTuft: '#0e421c',
    vergeFlowerA: '#ef4444', // Camellia dongbaek blossom
    vergeFlowerB: '#fef08a',
    shoulderLight: '#c4bfb2',
    shoulderMid: '#948f83',
    shoulderDark: '#615d54',
    fgTop: '#1a682e',
    fgMid: '#124e22',
    fgDeep: '#0d3818',
    fgShadow: '#082510',
    fgSilhouette: '#061c0c',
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
    mistRgba: 'rgba(148, 163, 184, 0.25)',
    meadowApron: '#3f6212',
    meadowStripe: '#355310',
    vergeHighlight: '#5c8422',
    vergeMid: '#426515',
    vergeDeep: '#2e490d',
    vergeTuft: '#1f3308',
    vergeFlowerA: '#d97706',
    vergeFlowerB: '#a16207',
    shoulderLight: '#a89f8d',
    shoulderMid: '#78716c',
    shoulderDark: '#44403c',
    fgTop: '#365212',
    fgMid: '#273c0d',
    fgDeep: '#1c2b09',
    fgShadow: '#121d06',
    fgSilhouette: '#0d1504',
    centerLineColor: '#e2e8f0',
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
  middleeast: {
    mistRgba: 'rgba(248, 218, 178, 0.26)',
    meadowApron: '#e7a75f',
    meadowStripe: '#da9752',
    vergeHighlight: '#f2c37c',
    vergeMid: '#e7a75f',
    vergeDeep: '#cb8047',
    vergeTuft: '#944741',
    vergeFlowerA: '#5a6c27', // Sparse olive desert scrub
    vergeFlowerB: '#ac543c', // Red sandstone rock fleck
    shoulderLight: '#f4cf8e', // Windblown pale golden sand drift
    shoulderMid: '#d99652',
    shoulderDark: '#8c4734',
    fgTop: '#d8924d',
    fgMid: '#b5673d',
    fgDeep: '#843f32',
    fgShadow: '#54231e',
    fgSilhouette: '#351414',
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

  const isDesert = roadsideKey === 'middleeast';

  // 1. Upper Verge Tile (512x64) — volumetric grassy verge OR wind-rippled Arabian desert sand
  const vergeTile = document.createElement('canvas');
  vergeTile.width = 512;
  vergeTile.height = 64;
  const vCtx = vergeTile.getContext('2d');
  if (vCtx) {
    vCtx.imageSmoothingEnabled = false;
    const GW = 256;
    const GH = 32;
    if (isDesert) {
      // Exact palette matched to bottom edge of Middle_east_d8b86704.png (#e7a75f / #cb8047 / #ac543c)
      const sandRamp = ['#cb8047', '#da934f', '#e3a059', '#e7a75f', '#ecb169', '#f2c37c'];
      for (let gy = 0; gy < GH; gy++) {
        const vNorm = gy / (GH - 1);
        for (let gx = 0; gx < GW; gx++) {
          // Broad, calm horizontal wind-sculpted desert sand ripples
          const ripple = periodicTileFbm(gx / 36, gy / 7, 7, 3, 211);
          const fine = periodicTileNoise(gx / 10, gy / 4, 26, 223);
          const dither = ((gx + gy) & 1) === 0 ? 0.02 : -0.02;
          // Top edge seamlessly anchors to #e7a75f (mid.png floor), gently warming toward tarmac lip
          const edgeBias = vNorm < 0.32 ? 0.05 : vNorm > 0.84 ? -0.14 : 0.03;
          const val = Math.max(
            0,
            Math.min(0.999, 0.56 + (ripple - 0.5) * 0.28 + (fine - 0.5) * 0.08 + edgeBias + dither)
          );
          const band = Math.floor(val * sandRamp.length);
          vCtx.fillStyle = sandRamp[band];
          vCtx.fillRect(gx * px, gy * px, px, px);
        }
      }

      // Clean horizontal sunlit sand ripple highlights
      for (let cellX = 0; cellX < 12; cellX++) {
        const rx = Math.floor((cellX * 21 + pixelHash(cellX, 3, 231) * 14) % GW) * px;
        const ry = (6 + Math.floor(pixelHash(cellX, 7, 233) * (GH - 12))) * px;
        const rw = (8 + Math.floor(pixelHash(cellX, 11, 237) * 10)) * px;
        vCtx.fillStyle = '#cb8047';
        vCtx.fillRect(rx, ry + px, rw, px);
        vCtx.fillStyle = '#f2c37c';
        vCtx.fillRect(rx + 2, ry, Math.max(4, rw - 4), px);
      }

      // Sparse, well-spaced cel-shaded sandstone clusters & olive scrub (matches mid.png rhythm!)
      for (let cellX = 0; cellX < 6; cellX++) {
        const h = pixelHash(cellX, 19, 239);
        const x = Math.floor((cellX * 42 + 8 + pixelHash(cellX, 29, 241) * 24) % (GW - 8)) * px;
        const y = (9 + Math.floor(pixelHash(cellX, 37, 243) * (GH - 16))) * px;
        if (h > 0.52) {
          vCtx.fillStyle = '#4d1f1f';
          vCtx.fillRect(x, y + px, 10, px);
          vCtx.fillStyle = '#844033';
          vCtx.fillRect(x, y, 10, px);
          vCtx.fillStyle = '#ac543c';
          vCtx.fillRect(x + 2, y - px, 6, px);
          vCtx.fillStyle = '#e7a75f';
          vCtx.fillRect(x + 2, y - px, 4, px);
        } else if (h < 0.34) {
          vCtx.fillStyle = '#844033';
          vCtx.fillRect(x, y + px, 6, px);
          vCtx.fillStyle = '#3a461a';
          vCtx.fillRect(x, y, 6, px);
          vCtx.fillStyle = '#5a6c27';
          vCtx.fillRect(x, y - px, px, px);
          vCtx.fillRect((x + 4) % 512, y - px, px, px);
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

    if (isDesert) {
      // Sculpted Arabian golden sand & terracotta sandstone foreground embankment
      // Matches the sweeping open desert dunes and clean 16-bit palette of Middle_east_d8b86704.png
      const desertFgRamp = [
        '#351414',
        '#4d1f1f',
        '#692d25',
        '#843f32',
        '#9f4e39',
        '#b8643f',
        '#cb8047',
        '#dc9854',
        '#e7a75f',
        '#f1c17a',
      ];

      for (let gy = 0; gy < GH; gy++) {
        const yNorm = gy / (GH - 1);
        let profileLight = 0;
        if (gy < 5) {
          profileLight = -0.09 * (1 - gy / 5);
        } else if (gy < 18) {
          const crestT = Math.sin(((gy - 5) / 13) * Math.PI);
          profileLight = 0.12 * crestT;
        }
        // Keep the visible golden sand plain bright & open near the road, sloping into warm canyon shadow at bottom
        const baseVal = 0.89 - Math.pow(yNorm, 0.86) * 0.86 + profileLight;

        for (let gx = 0; gx < GW; gx++) {
          // Broad sweeping sand dunes + gentle wind-sculpted ridges (periodic across 256 texels)
          const duneC = periodicTileFbm(gx / 44, gy / 18, 6, 3, 251);
          const duneR = periodicTileFbm((gx + 1) / 44, gy / 18, 6, 3, 251);
          const duneD = periodicTileFbm(gx / 44, (gy + 1) / 18, 6, 3, 251);
          const windWave = Math.sin((gx / GW) * Math.PI * 2 * 4 + gy * 0.22 + duneC * 2.6) * 0.055;
          const slopeLit = -(duneR - duneC) * 4.2 - (duneD - duneC) * 2.2;
          const dither = ((gx + gy) & 1) === 0 ? 0.016 : -0.016;

          const contourVal =
            baseVal +
            (duneC - 0.5) * 0.30 +
            windWave * (1 - yNorm * 0.35) +
            slopeLit * (1 - yNorm * 0.3) +
            dither;
          const clamped = Math.max(0, Math.min(0.999, contourVal));
          const band = Math.floor(clamped * desertFgRamp.length);
          fCtx.fillStyle = desertFgRamp[band];
          fCtx.fillRect(gx * px, gy * px, px, px);
        }
      }

      // Sweeping horizontal sunlit sand ripple strokes (gives crisp 16-bit wind-blown desert texture)
      for (let row = 0; row < 10; row++) {
        for (let col = 0; col < 5; col++) {
          const h = pixelHash(col, row, 263);
          if (h < 0.35) continue;
          const gx = Math.floor((col * 51 + pixelHash(col, row, 265) * 34) % (GW - 16));
          const gy = 8 + row * 10 + Math.floor(pixelHash(col, row, 267) * 6);
          if (gy >= GH - 18) continue;
          const rw = (10 + Math.floor(h * 14)) * px;
          const x = gx * px;
          const y = gy * px;
          fCtx.fillStyle = gy < 46 ? '#cb8047' : gy < 78 ? '#843f32' : '#54231e';
          fCtx.fillRect(x, y + px, rw, px);
          fCtx.fillStyle = gy < 46 ? '#f4cf8e' : gy < 78 ? '#dc9854' : '#9f4e39';
          fCtx.fillRect(x + 2, y, Math.max(4, rw - 4), px);
        }
      }

      // Cell-spaced sculpted sandstone rock clusters & sparse olive scrub (natural open desert rhythm!)
      const cellCols = 5;
      const cellRows = 3;
      for (let cy = 0; cy < cellRows; cy++) {
        for (let cx = 0; cx < cellCols; cx++) {
          const h = pixelHash(cx, cy, 271);
          const h2 = pixelHash(cx, cy, 277);
          const gx = Math.floor(cx * (GW / cellCols) + 8 + h2 * (GW / cellCols - 22));
          const gy = 14 + cy * 28 + Math.floor(pixelHash(cx, cy, 281) * 16);
          const x = gx * px;
          const y = gy * px;

          if (h > 0.56) {
            // Hand-crafted cel-shaded sandstone outcrop (matches mid.png rock style with sunlit crest & dark outline)
            const darkOut = gy < 54 ? '#4d1f1f' : '#351414';
            const rockSh = gy < 54 ? '#844033' : '#54231e';
            const rockMid = gy < 54 ? '#ac543c' : '#75342b';
            const rockLit = gy < 54 ? '#e7a75f' : '#b8643f';
            const rockHi = gy < 54 ? '#f4cf8e' : '#d8924d';
            const wide = h > 0.78;
            const bw = wide ? 26 : 16;

            // Cast ochre sand shadow + dark base outline
            fCtx.fillStyle = gy < 54 ? '#b8643f' : '#4d1f1f';
            fCtx.fillRect(x + 2, y + px * 2, bw + 6, px);
            fCtx.fillStyle = darkOut;
            fCtx.fillRect(x - 2, y + px, bw + 4, px);
            // Main stepped rock silhouette
            fCtx.fillStyle = rockSh;
            fCtx.fillRect(x, y - px, bw, px * 2);
            fCtx.fillRect(x + 4, y - px * 3, Math.max(8, bw - 8), px * 2);
            if (wide) {
              fCtx.fillRect(x + 8, y - px * 4, 10, px);
            }
            // Sunlit terracotta face
            fCtx.fillStyle = rockMid;
            fCtx.fillRect(x, y - px, Math.floor(bw * 0.68), px * 2);
            fCtx.fillRect(x + 4, y - px * 3, Math.floor((bw - 8) * 0.72), px * 2);
            // Warm golden sunlit top ridge
            fCtx.fillStyle = rockLit;
            fCtx.fillRect(x + 4, y - px * 3, Math.floor((bw - 8) * 0.48), px);
            fCtx.fillRect(x + 2, y - px, 4, px);
            fCtx.fillStyle = rockHi;
            fCtx.fillRect(x + 6, y - (wide ? px * 4 : px * 3), 6, px);
          } else if (h < 0.28) {
            // Hardy sparse olive desert scrub cluster
            const darkLeaf = gy < 54 ? '#2f300e' : '#1f230a';
            const midLeaf = gy < 54 ? '#3a461a' : '#2a3412';
            const hiLeaf = gy < 54 ? '#5a6c27' : '#41501b';

            fCtx.fillStyle = '#4d1f1f';
            fCtx.fillRect(x, y + px, 10, px);
            fCtx.fillStyle = darkLeaf;
            fCtx.fillRect(x, y, 10, px);
            fCtx.fillStyle = midLeaf;
            fCtx.fillRect(x + 2, y - px, 6, px);
            fCtx.fillStyle = hiLeaf;
            fCtx.fillRect(x, y - px, px, px);
            fCtx.fillRect((x + 4) % 512, y - px * 2, px, px * 2);
            fCtx.fillRect((x + 8) % 512, y - px, px, px);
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
  const pattern = ctx.createPattern(tile, repetition);
  if (!pattern) return null;
  if (typeof pattern.setTransform === 'function' && typeof DOMMatrix !== 'undefined') {
    const ox = -(((scrollPx % tile.width) + tile.width) % tile.width);
    pattern.setTransform(new DOMMatrix().translate(Math.round(ox), Math.round(anchorY)));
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
  const pattern = ctx.createPattern(tile, repetition);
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
    const yTopRight = t1.y + slopeTop * pad;
    const yBotRight = b1.y + slopeBot * pad;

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
  const x = Math.round(centerX - rx);
  const y = Math.round(groundY - ry);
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
  } else if (roadsideKey === 'middleeast') {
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
  roadType: RoadSurfaceType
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
    const sx = Math.round(cameraX + (d - sceneryDistance) * pixelsPerMeter);
    if (sx < -52 || sx > width + 52) continue;
    const realD = cameraDistance + (sx - cameraX) / pixelsPerMeter;
    const vergeTopY = getRoadCenterY(realD) - roadThickness / 2 - upperVergeHeight;
    const yNext =
      getRoadCenterY(realD + slopeSamplePx / pixelsPerMeter) - roadThickness / 2 - upperVergeHeight;
    const slope = (yNext - vergeTopY) / slopeSamplePx;

    const idx = Math.round(d / stepMeters);
    const h = pixelHash(idx, 19, 7);
    const h2 = pixelHash(idx, 23, 3);
    const h3 = pixelHash(idx, 31, 11);

    const moundW = 20 + Math.floor(h * 14) * 2;
    const moundH = 4 + Math.floor(h2 * 3) * 2;

    // Shear each sculpted bank & silhouette smoothly along the verge slope
    const isDesertVerge = resolveRoadsidePaletteKey(theme) === 'middleeast';
    drawShearedAtSlope(ctx, sx, vergeTopY, slope, () => {
      if (isDesertVerge) {
        // Soft, low golden windblown sand swell seamlessly merging mid.png floor (#e7a75f) into upper verge
        ctx.fillStyle = p.vergeMid;
        ctx.fillRect(-2, -moundH + 4, moundW + 6, moundH);
        ctx.fillStyle = p.vergeHighlight;
        ctx.fillRect(2, -moundH + 2, Math.max(6, Math.floor((moundW - 6) * 0.65)), 2);

        // Rare low red sandstone rock cluster or sparse olive desert scrub (zero busy horizontal wall!)
        if (h > 0.90) {
          const rx = 4 + Math.floor(h3 * 6);
          const rw = 14 + Math.floor(h2 * 8);
          const rh = 6 + Math.floor(h * 4);
          const ry = -rh + 4;

          ctx.fillStyle = 'rgba(77, 31, 31, 0.26)';
          ctx.fillRect(rx - 1, 4, rw + 3, 2);
          ctx.fillStyle = '#4d1f1f';
          ctx.fillRect(rx, ry + rh - 2, rw, 2);
          ctx.fillStyle = '#844033';
          ctx.fillRect(rx, ry + 2, rw, rh - 4);
          ctx.fillRect(rx + 2, ry, Math.max(6, rw - 6), 4);
          ctx.fillStyle = '#ac543c';
          ctx.fillRect(rx, ry + 2, Math.max(6, Math.floor(rw * 0.68)), Math.max(2, rh - 4));
          ctx.fillRect(rx + 2, ry, Math.max(4, Math.floor(rw * 0.52)), 2);
          ctx.fillStyle = '#e7a75f';
          ctx.fillRect(rx + 2, ry, Math.max(4, Math.floor(rw * 0.34)), 2);
        } else if (h < 0.08) {
          const bx = 6 + Math.floor(h3 * 6);
          ctx.fillStyle = '#2f300e';
          ctx.fillRect(bx, 1, 8, 2);
          ctx.fillStyle = '#3a461a';
          ctx.fillRect(bx + 1, -1, 6, 2);
          ctx.fillStyle = '#5a6c27';
          ctx.fillRect(bx, -3, 2, 2);
          ctx.fillRect(bx + 4, -3, 2, 2);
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
      if (h > 0.70) {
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
  roadType: RoadSurfaceType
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
    const isDesertShoulder = resolveRoadsidePaletteKey(theme) === 'middleeast';
    drawShearedAtSlope(ctx, sx, yTop, slope, () => {
      if (isDesertShoulder) {
        // Warm windblown desert sand shoulder drifting softly onto the desert highway tarmac edge
        ctx.fillStyle = p.vergeDeep;
        ctx.fillRect(0, -7, segW, 3);
        ctx.fillStyle = p.shoulderMid;
        ctx.fillRect(0, -5, segW, 5);
        ctx.fillStyle = p.shoulderDark;
        ctx.fillRect(0, -2, segW, 2);

        // Windblown pale golden sand drift tongues & terracotta pebbles
        const pebX = Math.floor(h * 4) * 2;
        ctx.fillStyle = p.shoulderLight;
        ctx.fillRect(pebX, -6, 6, 2);
        if (h > 0.45) {
          ctx.fillRect(Math.min(segW - 4, pebX + 2), -2, 6, 2);
        }
        if (h3 > 0.68) {
          ctx.fillStyle = '#844033';
          ctx.fillRect(Math.min(segW - 2, pebX + 6), -4, 4, 2);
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
      if (isDesertShoulder) {
        // Beveled road curb -> sun-baked desert sand berm -> terracotta sandstone gravel lip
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
          ctx.fillStyle = '#ac543c';
          ctx.fillRect(Math.min(segW - 2, pebX + 4), 4, 4, 2);
        }
        ctx.fillStyle = '#844033';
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
    const sx = Math.round((d - fgScrollDist) * pixelsPerMeter);
    if (sx < -44 || sx > width + 44) continue;
    const idx = Math.round(d / spacingMeters);
    const h = pixelHash(idx, 89, 17);
    const h2 = pixelHash(idx, 97, 29);
    const h3 = pixelHash(idx, 103, 43);

    const moundH = 6 + Math.floor(h * 8);
    const moundW = 24 + Math.floor(h2 * 20);
    const baseY = height;

    if (resolveRoadsidePaletteKey(theme) === 'middleeast') {
      // Stepped dark desert sandstone canyon rocks & sparse hardy desert scrub rushing past at 1.28x
      const rockH = 8 + Math.floor(h * 10);
      const rockW = 22 + Math.floor(h2 * 22);
      ctx.fillStyle = p.fgSilhouette;
      ctx.fillRect(sx, baseY - Math.max(4, rockH - 4), rockW, Math.max(4, rockH - 4));
      ctx.fillRect(sx + 4, baseY - rockH + 2, Math.max(8, rockW - 8), 4);
      ctx.fillRect(sx + 8, baseY - rockH, Math.max(6, rockW - 18), 2);
      // Warm terracotta rim highlight along upper-left boulder facet
      ctx.fillStyle = p.fgShadow;
      ctx.fillRect(sx + 2, baseY - rockH + 4, Math.max(6, Math.floor(rockW * 0.52)), 2);
      ctx.fillStyle = p.fgDeep;
      ctx.fillRect(sx + 6, baseY - rockH, Math.max(4, Math.floor((rockW - 14) * 0.45)), 2);

      // Occasional low thorny desert scrub silhouette beside rock
      if (h3 > 0.62) {
        const bx = sx + Math.floor(rockW * 0.62);
        const by = baseY - rockH;
        ctx.fillStyle = '#262b0d';
        ctx.fillRect(bx, by - 4, 2, 6);
        ctx.fillRect(bx - 2, by - 6, 2, 4);
        ctx.fillRect(bx + 2, by - 5, 2, 3);
        ctx.fillStyle = '#47561e';
        ctx.fillRect(bx - 2, by - 6, 2, 2);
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
