/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Procedural 5-layer seamless biome texture atlas (`THREE.DataArrayTexture`, 512x512x5)
 * and regional `BiomePalette` presets for World Engine V2 terrain shading.
 *
 * Atlas layers:
 *   0: meadow grass micro-detail
 *   1: forest floor / pine needle / loam detail
 *   2: plowed farmland / crop row texture
 *   3: paved urban / cobblestone courtyard texture
 *   4: fractured cliff rock detail
 *
 * Pure pixel synthesis runs with zero DOM/external image dependencies so it is
 * deterministic, offline-safe, and unit-testable in Node.
 */

import * as THREE from 'three';
import type { WeatherPresetId } from '../game/render3d/weatherService3d.ts';
import {
  deriveRegionalRockTint,
  ROCK_TINT_ALPINE_HEX,
  ROCK_TINT_MEDITERRANEAN_HEX,
  ROCK_TINT_TEMPERATE_HEX,
} from './ClimateLookup.ts';

export const BIOME_ATLAS_SIZE = 512;
export const BIOME_ATLAS_LAYERS = 5;

/**
 * Per-layer tangent-space Sobel normal strengths tuned for raking ~28°-32° sunlight:
 *   0: grass     — medium-soft organic turf clumps and directional tufts
 *   1: forest    — bumpy loam, roots, and leaf litter
 *   2: farmland  — crisp parallel furrow / crop-row ridges
 *   3: urban     — subtle paving/cobble seams
 *   4: cliffRock — strong, sharp angular strata and fractured crevices
 */
export const BIOME_LAYER_NORMAL_STRENGTHS: readonly [number, number, number, number, number] = [
  1.8,
  2.4,
  2.5,
  2.0,
  5.4,
];

export type BiomePaletteId =
  | 'flanders_wet'
  | 'alps_alpine'
  | 'tuscany_warm'
  | 'arid_high_plains';

export interface RgbTuple {
  r: number;
  g: number;
  b: number;
}

export interface BiomePalette {
  id: BiomePaletteId;
  label: string;
  grassTint: RgbTuple;
  forestTint: RgbTuple;
  farmTint: RgbTuple;
  urbanTint: RgbTuple;
  rockTint: RgbTuple;
  vergeTint: RgbTuple;
  hazeColor: RgbTuple;
  /** Regional aridity factor (`0` = lush/wet maritime, `1` = dry/arid). */
  aridity: number;
}

const ALPINE_ROCK_RGB: RgbTuple = deriveRegionalRockTint({ meanTempC: 6, aridity: 0.25, lat: 46 });
const MED_ROCK_RGB: RgbTuple = deriveRegionalRockTint({ meanTempC: 16, aridity: 0.55, lat: 40 });
const TEMP_ROCK_RGB: RgbTuple = deriveRegionalRockTint({ meanTempC: 12, aridity: 0.45, lat: 42 });

export const BIOME_PALETTES: Readonly<Record<BiomePaletteId, BiomePalette>> = {
  flanders_wet: {
    id: 'flanders_wet',
    label: 'Flanders Classics (Wet Maritime)',
    grassTint: { r: 0.24, g: 0.44, b: 0.16 },
    forestTint: { r: 0.08, g: 0.19, b: 0.08 },
    farmTint: { r: 0.48, g: 0.43, b: 0.29 },
    urbanTint: { r: 0.54, g: 0.53, b: 0.51 },
    rockTint: { r: ALPINE_ROCK_RGB.r, g: ALPINE_ROCK_RGB.g, b: ALPINE_ROCK_RGB.b },
    vergeTint: { r: 0.41, g: 0.39, b: 0.31 },
    hazeColor: { r: 0.72, g: 0.79, b: 0.86 },
    aridity: 0.14,
  },
  alps_alpine: {
    id: 'alps_alpine',
    label: 'Alpine High Mountain',
    grassTint: { r: 0.24, g: 0.43, b: 0.17 },
    forestTint: { r: 0.07, g: 0.18, b: 0.09 },
    farmTint: { r: 0.54, g: 0.50, b: 0.33 },
    urbanTint: { r: 0.58, g: 0.57, b: 0.55 },
    rockTint: { r: ALPINE_ROCK_RGB.r, g: ALPINE_ROCK_RGB.g, b: ALPINE_ROCK_RGB.b },
    vergeTint: { r: 0.47, g: 0.45, b: 0.39 },
    hazeColor: { r: 0.68, g: 0.80, b: 0.93 },
    aridity: 0.28,
  },
  tuscany_warm: {
    id: 'tuscany_warm',
    label: 'Mediterranean / Strade Bianche',
    grassTint: { r: 0.38, g: 0.46, b: 0.20 },
    forestTint: { r: 0.17, g: 0.29, b: 0.13 },
    farmTint: { r: 0.68, g: 0.58, b: 0.36 },
    urbanTint: { r: 0.66, g: 0.60, b: 0.52 },
    rockTint: { r: MED_ROCK_RGB.r, g: MED_ROCK_RGB.g, b: MED_ROCK_RGB.b },
    vergeTint: { r: 0.74, g: 0.68, b: 0.55 },
    hazeColor: { r: 0.79, g: 0.85, b: 0.91 },
    aridity: 0.56,
  },
  arid_high_plains: {
    id: 'arid_high_plains',
    label: 'Arid High Plains / Steppe',
    grassTint: { r: 0.50, g: 0.46, b: 0.27 },
    forestTint: { r: 0.24, g: 0.30, b: 0.18 },
    farmTint: { r: 0.72, g: 0.60, b: 0.40 },
    urbanTint: { r: 0.64, g: 0.58, b: 0.51 },
    rockTint: { r: TEMP_ROCK_RGB.r, g: TEMP_ROCK_RGB.g, b: TEMP_ROCK_RGB.b },
    vergeTint: { r: 0.71, g: 0.61, b: 0.47 },
    hazeColor: { r: 0.84, g: 0.82, b: 0.77 },
    aridity: 0.84,
  },
};

export { ROCK_TINT_ALPINE_HEX, ROCK_TINT_MEDITERRANEAN_HEX, ROCK_TINT_TEMPERATE_HEX };

export interface BiomeSelectionInput {
  latitudeDeg: number;
  meanElevationM: number;
  maxElevationM?: number;
  /** Optional De Martonne aridity index (e.g., `< 15` arid, `15..28` Mediterranean, `>= 28` humid). */
  aridityIndex?: number | null;
  /** Optional normalized climate aridity (`0` = humid coastal/conifer, `1` = arid/desert). */
  climateAridity01?: number | null;
  /** Optional annual mean temperature (°C) from Open-Meteo archive. */
  meanTempC?: number | null;
  /** Optional active weather preset influencing wet/overcast maritime tone. */
  weatherPreset?: WeatherPresetId;
  /** Optional route theme or biome hint (e.g. 'flanders', 'alpine', 'desert', 'tuscany'). */
  themeHint?: string | null;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  return {
    r: lerp(a.r, b.r, t),
    g: lerp(a.g, b.g, t),
    b: lerp(a.b, b.b, t),
  };
}

/**
 * Selects the regional `BiomePalette` from route latitude, elevation, aridity, and weather.
 * Returns a fresh copy with subtle weather-driven wetness/aridity modulation.
 */
export function selectBiomePalette(input: BiomeSelectionInput): BiomePalette {
  const absLat = Math.abs(Number.isFinite(input.latitudeDeg) ? input.latitudeDeg : 46);
  const meanElev = Number.isFinite(input.meanElevationM) ? input.meanElevationM : 150;
  const maxElev = Number.isFinite(input.maxElevationM) ? input.maxElevationM! : meanElev;
  const aridityIdx =
    typeof input.aridityIndex === 'number' && Number.isFinite(input.aridityIndex)
      ? input.aridityIndex
      : null;
  const hint = (input.themeHint ?? '').toLowerCase();

  const climateArid01 =
    typeof input.climateAridity01 === 'number' && Number.isFinite(input.climateAridity01)
      ? clamp(input.climateAridity01, 0, 1)
      : aridityIdx !== null
      ? clamp(1.0 - (aridityIdx - 8.0) / 38.0, 0, 1)
      : null;

  let baseId: BiomePaletteId;

  if (hint.includes('desert') || hint.includes('arid') || hint.includes('canyon') || hint.includes('steppe')) {
    baseId = 'arid_high_plains';
  } else if (hint.includes('alpine') || hint.includes('dolomit') || hint.includes('pyrene') || hint.includes('mountain')) {
    baseId = 'alps_alpine';
  } else if (hint.includes('flanders') || hint.includes('roubaix') || hint.includes('cobble') || hint.includes('nordic') || hint.includes('brit')) {
    baseId = 'flanders_wet';
  } else if (hint.includes('tuscany') || hint.includes('strade') || hint.includes('mediterranean') || hint.includes('provence') || hint.includes('spain')) {
    baseId = 'tuscany_warm';
  } else if (climateArid01 !== null) {
    // Drive biome selection directly from real rainfall/aridity & elevation
    if (climateArid01 >= 0.68) {
      baseId = 'arid_high_plains';
    } else if (climateArid01 >= 0.45) {
      baseId = 'tuscany_warm';
    } else if (meanElev >= 950 || maxElev >= 1450) {
      baseId = 'alps_alpine';
    } else if (climateArid01 < 0.25) {
      baseId = 'flanders_wet';
    } else {
      baseId = meanElev >= 550 ? 'alps_alpine' : 'flanders_wet';
    }
  } else if (meanElev >= 950 || maxElev >= 1450) {
    baseId = 'alps_alpine';
  } else if (absLat >= 48.5) {
    baseId = 'flanders_wet';
  } else if (absLat >= 32 && absLat <= 45) {
    baseId = 'tuscany_warm';
  } else if (absLat < 32) {
    baseId = 'tuscany_warm';
  } else {
    baseId = 'alps_alpine';
  }

  const base = BIOME_PALETTES[baseId];
  let aridity = base.aridity;
  let grassTint = { ...base.grassTint };
  let forestTint = { ...base.forestTint };
  let farmTint = { ...base.farmTint };
  let urbanTint = { ...base.urbanTint };
  let rockTint = { ...base.rockTint };
  let vergeTint = { ...base.vergeTint };
  let hazeColor = { ...base.hazeColor };

  // Smoothly interpolate biome tints from real Open-Meteo climate aridity when available
  if (climateArid01 !== null) {
    const hasExactClimate = typeof input.climateAridity01 === 'number' && Number.isFinite(input.climateAridity01);
    aridity = hasExactClimate ? climateArid01 : lerp(aridity, climateArid01, 0.55);

    if (aridity < 0.25) {
      // Humid Coastal / Conifer: rich deep forest greens & cool mossy loam understory
      const humidT = 1.0 - aridity / 0.25;
      grassTint = lerpRgb(grassTint, { r: 0.19, g: 0.38, b: 0.14 }, humidT * 0.65);
      forestTint = lerpRgb(forestTint, { r: 0.055, g: 0.145, b: 0.068 }, humidT * 0.85);
      vergeTint = lerpRgb(vergeTint, { r: 0.27, g: 0.28, b: 0.23 }, humidT * 0.72);
    } else if (aridity < 0.45) {
      const tempT = (aridity - 0.25) / 0.20;
      grassTint = lerpRgb(
        { r: 0.23, g: 0.43, b: 0.16 },
        { r: 0.31, g: 0.44, b: 0.19 },
        tempT
      );
      forestTint = lerpRgb(
        { r: 0.075, g: 0.18, b: 0.082 },
        { r: 0.115, g: 0.23, b: 0.105 },
        tempT
      );
    } else if (aridity < 0.68) {
      const medT = (aridity - 0.45) / 0.23;
      grassTint = lerpRgb(grassTint, BIOME_PALETTES.tuscany_warm.grassTint, 0.45 + medT * 0.25);
      forestTint = lerpRgb(forestTint, BIOME_PALETTES.tuscany_warm.forestTint, 0.45 + medT * 0.25);
    } else {
      const aridT = (aridity - 0.68) / 0.32;
      grassTint = lerpRgb(BIOME_PALETTES.tuscany_warm.grassTint, BIOME_PALETTES.arid_high_plains.grassTint, aridT);
      forestTint = lerpRgb(BIOME_PALETTES.tuscany_warm.forestTint, BIOME_PALETTES.arid_high_plains.forestTint, aridT);
      vergeTint = lerpRgb(vergeTint, BIOME_PALETTES.arid_high_plains.vergeTint, aridT * 0.75);
    }

    if (typeof input.meanTempC === 'number' && Number.isFinite(input.meanTempC) && input.meanTempC < 10) {
      const coolT = clamp((10 - input.meanTempC) / 14, 0, 0.55);
      forestTint = lerpRgb(forestTint, { r: 0.06, g: 0.15, b: 0.09 }, coolT * 0.45);
    }
  }

  // Derive regional cliff rock geology tint from climate temperature, aridity, and latitude
  const effectiveRockTempC =
    typeof input.meanTempC === 'number' && Number.isFinite(input.meanTempC)
      ? input.meanTempC
      : absLat >= 50 || meanElev >= 1100
      ? 7.5
      : baseId === 'tuscany_warm'
      ? 15.0
      : 12.0;
  const regionalRock = deriveRegionalRockTint({
    meanTempC: effectiveRockTempC,
    aridity,
    lat: input.latitudeDeg,
  });
  rockTint = { r: regionalRock.r, g: regionalRock.g, b: regionalRock.b };

  // Modulate slightly for wet/overcast classics vs dry sunny skies
  if (input.weatherPreset === 'rain' || input.weatherPreset === 'overcast' || input.weatherPreset === 'misty') {
    const wetBlend = input.weatherPreset === 'rain' ? 0.22 : 0.14;
    aridity = clamp(aridity * (1 - wetBlend), 0.05, 0.95);
    grassTint = lerpRgb(grassTint, { r: 0.34, g: 0.48, b: 0.25 }, wetBlend);
    vergeTint = lerpRgb(vergeTint, { r: 0.36, g: 0.33, b: 0.26 }, wetBlend);
    hazeColor = lerpRgb(hazeColor, { r: 0.67, g: 0.73, b: 0.79 }, wetBlend * 1.4);
  } else if (input.weatherPreset === 'snow') {
    aridity = clamp(aridity * 0.65, 0.1, 0.9);
    grassTint = lerpRgb(grassTint, { r: 0.72, g: 0.77, b: 0.80 }, 0.45);
    rockTint = lerpRgb(rockTint, { r: 0.64, g: 0.68, b: 0.72 }, 0.35);
    hazeColor = { r: 0.78, g: 0.84, b: 0.90 };
  }

  return {
    id: base.id,
    label: base.label,
    grassTint,
    forestTint,
    farmTint,
    urbanTint,
    rockTint,
    vergeTint,
    hazeColor,
    aridity,
  };
}

// ---------------------------------------------------------------------------
// Tileable deterministic integer hash & periodic value/fBm/Voronoi noise
// ---------------------------------------------------------------------------

function hash2Periodic(ix: number, iy: number, period: number, seed: number): number {
  const px = ((ix % period) + period) % period;
  const py = ((iy % period) + period) % period;
  let h = (Math.imul(px, 374761393) ^ Math.imul(py, 668265263) ^ Math.imul(seed, 1442695041)) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 1274126177) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function periodicValueNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const n00 = hash2Periodic(x0, y0, period, seed);
  const n10 = hash2Periodic(x0 + 1, y0, period, seed);
  const n01 = hash2Periodic(x0, y0 + 1, period, seed);
  const n11 = hash2Periodic(x0 + 1, y0 + 1, period, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function hash2PeriodicAniso(
  ix: number,
  iy: number,
  periodX: number,
  periodY: number,
  seed: number
): number {
  const px = ((ix % periodX) + periodX) % periodX;
  const py = ((iy % periodY) + periodY) % periodY;
  let h = (Math.imul(px, 374761393) ^ Math.imul(py, 668265263) ^ Math.imul(seed, 1442695041)) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 1274126177) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function periodicValueNoiseAniso(
  u: number,
  v: number,
  periodU: number,
  periodV: number,
  seed: number
): number {
  const x = u * periodU;
  const y = v * periodV;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const n00 = hash2PeriodicAniso(x0, y0, periodU, periodV, seed);
  const n10 = hash2PeriodicAniso(x0 + 1, y0, periodU, periodV, seed);
  const n01 = hash2PeriodicAniso(x0, y0 + 1, periodU, periodV, seed);
  const n11 = hash2PeriodicAniso(x0 + 1, y0 + 1, periodU, periodV, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function periodicFbm(
  u: number,
  v: number,
  basePeriod: number,
  octaves: number,
  seed: number
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += periodicValueNoise(u, v, freq, seed + o * 97) * amp;
    norm += amp;
    freq *= 2;
    amp *= 0.5;
  }
  return norm > 0 ? sum / norm : 0.5;
}

function periodicRidgedFbm(
  u: number,
  v: number,
  basePeriod: number,
  octaves: number,
  seed: number
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = basePeriod;
  for (let o = 0; o < octaves; o++) {
    const n = periodicValueNoise(u, v, freq, seed + o * 131);
    const ridge = 1 - Math.abs(n * 2 - 1);
    sum += ridge * ridge * amp;
    norm += amp;
    freq *= 2;
    amp *= 0.5;
  }
  return norm > 0 ? sum / norm : 0.5;
}

function periodicVoronoiEdge(
  u: number,
  v: number,
  cells: number,
  seed: number
): { minDist: number; edgeDist: number; cellId: number } {
  const x = u * cells;
  const y = v * cells;
  const cx = Math.floor(x);
  const cy = Math.floor(y);

  let d1 = 1e9;
  let d2 = 1e9;
  let bestId = 0;

  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const gx = cx + ox;
      const gy = cy + oy;
      const jx = hash2Periodic(gx, gy, cells, seed);
      const jy = hash2Periodic(gx, gy, cells, seed + 53);
      const px = gx + 0.15 + jx * 0.7;
      const py = gy + 0.15 + jy * 0.7;
      const dx = px - x;
      const dy = py - y;
      const d = Math.hypot(dx, dy);
      if (d < d1) {
        d2 = d1;
        d1 = d;
        bestId = hash2Periodic(gx, gy, cells, seed + 199);
      } else if (d < d2) {
        d2 = d;
      }
    }
  }

  return { minDist: d1, edgeDist: d2 - d1, cellId: bestId };
}

function toByte(v: number): number {
  return clamp(Math.round(v * 255), 0, 255);
}

export interface BiomeAtlasPixelBundle {
  albedo: Uint8Array;
  normals: Uint8Array;
}

/**
 * Runs a wrapping 3x3 Sobel filter over a tileable scalar heightfield (`size * size`)
 * and encodes OpenGL tangent-space normals `(nx, ny, nz)` into RGBA8 (`0..255`).
 * Tangent axes align with UV (`+u` = East/`+X`, `+v` = South/`+Z`, `flipY = false`).
 */
export function sobelHeightfieldToNormalRgba(
  heightfield: Float32Array,
  size: number,
  strength: number,
  outRgba: Uint8Array,
  outOffset = 0
): void {
  const s = strength * 0.125; // normalize Sobel kernel weight sum (1+2+1) * 2 = 8
  for (let py = 0; py < size; py++) {
    const ym = (py - 1 + size) % size;
    const yp = (py + 1) % size;
    const rowM = ym * size;
    const row0 = py * size;
    const rowP = yp * size;

    for (let px = 0; px < size; px++) {
      const xm = (px - 1 + size) % size;
      const xp = (px + 1) % size;

      const tl = heightfield[rowM + xm];
      const t = heightfield[rowM + px];
      const tr = heightfield[rowM + xp];
      const l = heightfield[row0 + xm];
      const r = heightfield[row0 + xp];
      const bl = heightfield[rowP + xm];
      const b = heightfield[rowP + px];
      const br = heightfield[rowP + xp];

      // Positive dH/du tilts normal toward -u; positive dH/dv tilts normal toward -v
      const dHdu = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dHdv = (bl + 2 * b + br) - (tl + 2 * t + tr);
      const nx = -dHdu * s;
      const ny = -dHdv * s;
      const nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);

      const off = outOffset + (row0 + px) * 4;
      outRgba[off] = toByte(nx * invLen * 0.5 + 0.5);
      outRgba[off + 1] = toByte(ny * invLen * 0.5 + 0.5);
      outRgba[off + 2] = toByte(nz * invLen * 0.5 + 0.5);
      outRgba[off + 3] = 255;
    }
  }
}

/**
 * Generates seamless RGBA8 albedo and matching Sobel tangent-space normal atlas pixels
 * (`size * size * 5 * 4` bytes each) from the exact same underlying procedural heightfields.
 */
export function generateBiomeAtlasAndNormals(size = BIOME_ATLAS_SIZE): BiomeAtlasPixelBundle {
  const pixelCount = size * size;
  const layerStride = pixelCount * 4;
  const albedo = new Uint8Array(layerStride * BIOME_ATLAS_LAYERS);
  const normals = new Uint8Array(layerStride * BIOME_ATLAS_LAYERS);
  const heightFields: Float32Array[] = [
    new Float32Array(pixelCount),
    new Float32Array(pixelCount),
    new Float32Array(pixelCount),
    new Float32Array(pixelCount),
    new Float32Array(pixelCount),
  ];
  const invSize = 1 / size;

  for (let py = 0; py < size; py++) {
    const v = py * invSize;
    for (let px = 0; px < size; px++) {
      const u = px * invSize;
      const cellIdx = py * size + px;
      const pOff = cellIdx * 4;

      // -----------------------------------------------------------------------
      // Layer 0: Meadow grass micro-detail (tufts, blade grain, clover patches)
      // -----------------------------------------------------------------------
      {
        const macro = periodicFbm(u, v, 8, 3, 11);
        const tuft = periodicFbm(u, v, 24, 3, 29);
        const blade = periodicValueNoise(u, v * 2.0, 64, 47);
        const speck = hash2Periodic(px, py, size, 61);
        const shade = clamp(0.64 + (macro - 0.5) * 0.44 + (tuft - 0.5) * 0.34 + (blade - 0.5) * 0.26, 0.24, 1.0);
        const warmShift = (macro - 0.5) * 0.10 + (speck - 0.5) * 0.05;
        const off = 0 * layerStride + pOff;
        albedo[off] = toByte(clamp(shade * (0.93 + warmShift), 0, 1));
        albedo[off + 1] = toByte(clamp(shade * 1.05, 0, 1));
        albedo[off + 2] = toByte(clamp(shade * (0.82 - warmShift * 0.5), 0, 1));
        albedo[off + 3] = toByte(clamp(0.76 + (0.5 - tuft) * 0.22, 0.42, 0.98));
        heightFields[0][cellIdx] = macro * 0.36 + tuft * 0.42 + blade * 0.22;
      }

      // -----------------------------------------------------------------------
      // Layer 1: Forest floor / pine needle / loam detail
      // -----------------------------------------------------------------------
      {
        const loam = periodicFbm(u, v, 8, 4, 103);
        const needlesA = periodicValueNoise(u + v * 0.5, v - u * 0.5, 48, 127);
        const needlesB = periodicValueNoise(u - v * 0.5, v + u * 0.5, 64, 149);
        const needles = (needlesA + needlesB) * 0.5;
        const moss = smoothstepRange(0.52, 0.80, periodicFbm(u, v, 12, 3, 173));
        const base = clamp(0.54 + (loam - 0.5) * 0.46 + (needles - 0.5) * 0.34, 0.20, 0.96);
        const off = 1 * layerStride + pOff;
        albedo[off] = toByte(clamp(lerp(base * 0.90, base * 0.80, moss), 0, 1));
        albedo[off + 1] = toByte(clamp(lerp(base * 0.96, base * 1.08, moss), 0, 1));
        albedo[off + 2] = toByte(clamp(lerp(base * 0.74, base * 0.72, moss), 0, 1));
        albedo[off + 3] = toByte(clamp(0.84 + (0.5 - loam) * 0.18, 0.52, 0.98));
        heightFields[1][cellIdx] = loam * 0.48 + needles * 0.36 + moss * 0.16;
      }

      // -----------------------------------------------------------------------
      // Layer 2: Softened farmland / subtle tilled soil & organic texture
      // -----------------------------------------------------------------------
      {
        const warp = (periodicFbm(u, v, 4, 2, 211) - 0.5) * 0.028;
        const furrowPhase = (u + warp) * Math.PI * 2 * 24; // 24 periodic rows per tile
        const furrow = 0.5 + 0.5 * Math.sin(furrowPhase);
        const clod = periodicFbm(u, v, 32, 3, 229);
        const soilMid = periodicFbm(u, v, 12, 3, 241);
        const macroField = periodicFbm(u, v, 4, 3, 251);
        const rowTone =
          0.76 +
          (furrow - 0.5) * 0.10 +
          (clod - 0.5) * 0.22 +
          (soilMid - 0.5) * 0.16 +
          (macroField - 0.5) * 0.18;
        const cropTip = smoothstepRange(0.62, 0.95, furrow) * 0.05;
        const off = 2 * layerStride + pOff;
        albedo[off] = toByte(clamp(rowTone * (1.00 - cropTip * 0.30), 0, 1));
        albedo[off + 1] = toByte(clamp(rowTone * (0.96 + cropTip * 0.48), 0, 1));
        albedo[off + 2] = toByte(clamp(rowTone * (0.80 - cropTip * 0.18), 0, 1));
        albedo[off + 3] = toByte(clamp(0.84 + (0.5 - furrow) * 0.05, 0.55, 0.98));
        heightFields[2][cellIdx] = furrow * 0.24 + clod * 0.38 + soilMid * 0.22 + macroField * 0.16;
      }

      // -----------------------------------------------------------------------
      // Layer 3: Paved urban / cobblestone courtyard texture
      // -----------------------------------------------------------------------
      {
        const cols = 16;
        const rows = 24;
        const rowIdx = Math.floor(v * rows);
        const stagger = (rowIdx & 1) ? 0.5 : 0.0;
        const cx = u * cols + stagger;
        const cy = v * rows;
        const fx = cx - Math.floor(cx);
        const fy = cy - Math.floor(cy);
        const cellX = ((Math.floor(cx) % cols) + cols) % cols;
        const cellY = ((rowIdx % rows) + rows) % rows;
        const stoneVar = hash2Periodic(cellX, cellY, Math.max(cols, rows), 307);
        const edgeDist = Math.min(Math.min(fx, 1 - fx) * 1.15, Math.min(fy, 1 - fy));
        const mortar = 1 - smoothstepRange(0.045, 0.115, edgeDist);
        const grain = periodicFbm(u, v, 32, 3, 331);
        const stoneLuma = 0.74 + (stoneVar - 0.5) * 0.24 + (grain - 0.5) * 0.12;
        const finalLuma = lerp(stoneLuma, 0.34 + grain * 0.12, mortar);
        const warmStone = (stoneVar - 0.5) * 0.06;
        const off = 3 * layerStride + pOff;
        albedo[off] = toByte(clamp(finalLuma + warmStone, 0, 1));
        albedo[off + 1] = toByte(clamp(finalLuma + warmStone * 0.3, 0, 1));
        albedo[off + 2] = toByte(clamp(finalLuma - warmStone * 0.6, 0, 1));
        albedo[off + 3] = toByte(clamp(lerp(0.64, 0.94, mortar), 0.4, 0.98));
        heightFields[3][cellIdx] = lerp(0.84 + (stoneVar - 0.5) * 0.14 + (grain - 0.5) * 0.08, 0.12 + grain * 0.08, mortar);
      }

      // -----------------------------------------------------------------------
      // Layer 4: Vertically striated cliff rock (erosion fissures, dark crevices, subtle strata)
      // High frequency along U with low frequency along V carves vertical cliff flutes & cracks
      // in triplanar ZY/XY projections while subtle sinusoidal bands add horizontal bedding ledges.
      // -----------------------------------------------------------------------
      {
        const fissureWarp = (periodicFbm(u, v, 4, 2, 403) - 0.5) * 0.036;
        const uWarped = u + fissureWarp;

        // Primary & secondary vertical erosion flutes/fissures (anisotropic 20x4 & 40x8)
        const fluteA = periodicValueNoiseAniso(uWarped, v, 20, 4, 419);
        const fluteB = periodicValueNoiseAniso(uWarped, v, 40, 8, 431);
        const vertFlute = fluteA * 0.56 + fluteB * 0.44;
        const fissureA = Math.pow(1 - Math.abs(fluteA * 2 - 1), 3.0);
        const fissureB = Math.pow(1 - Math.abs(fluteB * 2 - 1), 3.5);
        const vertCrevice = clamp(fissureA * 0.68 + fissureB * 0.54, 0, 1);

        // Razor-narrow vertical joint cracks carving deep dark shadowed seams
        const jointField = periodicValueNoiseAniso(uWarped + 0.13, v, 14, 3, 449);
        const jointRidge = 1 - Math.abs(jointField * 2 - 1);
        const jointCrack = smoothstepRange(0.84, 0.96, jointRidge);

        // Secondary angular rock block fracture (subtle weight so faces stay striated, not blotchy)
        const vor = periodicVoronoiEdge(u, v, 8, 439);
        const crossCrack = (1 - smoothstepRange(0.014, 0.052, vor.edgeDist)) * 0.30;
        const totalCrevice = clamp(Math.max(vertCrevice * 0.78, jointCrack * 0.96, crossCrack), 0, 1);

        // Subtle horizontal sedimentary strata bands (varying along V, gently warped along U)
        const strataWarp = (periodicValueNoiseAniso(u, v, 4, 6, 401) - 0.5) * 0.042;
        const strataMacro = 0.5 + 0.5 * Math.sin((v + strataWarp) * Math.PI * 2 * 7);
        const strataFine = 0.5 + 0.5 * Math.sin((v + strataWarp * 1.4) * Math.PI * 2 * 19 + 1.1);
        const strata = strataMacro * 0.65 + strataFine * 0.35;
        const strataShelf = smoothstepRange(0.18, 0.32, strataMacro);

        // Fine mineral grit & crystalline micro-relief
        const micro = periodicFbm(u, v, 40, 2, 461);

        let rockLuma =
          0.66 +
          (vertFlute - 0.5) * 0.28 +
          (strata - 0.5) * 0.14 +
          (strataShelf - 0.5) * 0.08 +
          (micro - 0.5) * 0.12 +
          (vor.cellId - 0.5) * 0.06;
        // Deep narrow shadowed crevices pull down sharply for crisp raking-light contrast
        rockLuma = lerp(rockLuma, 0.13, totalCrevice * 0.90);

        // Keep rock base nearly neutral so regional uRockTint (limestone/slate/sandstone) stays true
        const mineralShift = (vor.cellId - 0.5) * 0.025 + (strataFine - 0.5) * 0.018;
        const off = 4 * layerStride + pOff;
        albedo[off] = toByte(clamp(rockLuma + mineralShift, 0, 1));
        albedo[off + 1] = toByte(clamp(rockLuma, 0, 1));
        albedo[off + 2] = toByte(clamp(rockLuma - mineralShift * 0.8, 0, 1));
        albedo[off + 3] = toByte(clamp(0.76 + totalCrevice * 0.20 + (0.5 - vertFlute) * 0.06, 0.62, 0.98));

        const rockHeight =
          vertFlute * 0.50 +
          strataShelf * 0.22 +
          strata * 0.10 +
          vor.cellId * 0.08 +
          micro * 0.10;
        heightFields[4][cellIdx] = clamp(lerp(rockHeight, 0.01, totalCrevice * 0.96), 0, 1);
      }
    }
  }

  for (let layer = 0; layer < BIOME_ATLAS_LAYERS; layer++) {
    sobelHeightfieldToNormalRgba(
      heightFields[layer],
      size,
      BIOME_LAYER_NORMAL_STRENGTHS[layer],
      normals,
      layer * layerStride
    );
  }

  return { albedo, normals };
}

/**
 * Generates raw seamless RGBA8 albedo pixel data for the 5-layer biome atlas (`size * size * 5 * 4` bytes).
 * Retained for callers/tests requesting albedo only.
 */
export function generateBiomeAtlasPixels(size = BIOME_ATLAS_SIZE): Uint8Array {
  return getCachedBiomeAtlasBundle(size).albedo;
}

/**
 * Generates raw seamless RGBA8 tangent-space normal map data for the 5-layer biome atlas.
 */
export function generateBiomeNormalAtlasPixels(size = BIOME_ATLAS_SIZE): Uint8Array {
  return getCachedBiomeAtlasBundle(size).normals;
}

function smoothstepRange(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

const cachedAtlasBundleBySize = new Map<number, BiomeAtlasPixelBundle>();

function getCachedBiomeAtlasBundle(size: number): BiomeAtlasPixelBundle {
  let bundle = cachedAtlasBundleBySize.get(size);
  if (!bundle) {
    bundle = generateBiomeAtlasAndNormals(size);
    cachedAtlasBundleBySize.set(size, bundle);
  }
  return bundle;
}

/**
 * Creates a reusable `512x512` 5-layer `THREE.DataArrayTexture` ready for WebGL2 `sampler2DArray`.
 */
export function createBiomeAtlasTexture(
  maxAnisotropy = 4,
  size = BIOME_ATLAS_SIZE
): THREE.DataArrayTexture {
  const pixels = getCachedBiomeAtlasBundle(size).albedo;
  const texture = new THREE.DataArrayTexture(pixels, size, size, BIOME_ATLAS_LAYERS);
  texture.format = THREE.RGBAFormat;
  texture.type = THREE.UnsignedByteType;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = Math.max(1, Math.min(16, Math.floor(maxAnisotropy)));
  texture.needsUpdate = true;
  return texture;
}

/**
 * Creates the matching linear-space `512x512` 5-layer `THREE.DataArrayTexture` of tangent-space
 * Sobel normal maps (`NoColorSpace`) for `uBiomeNormalAtlas`.
 */
export function createBiomeNormalAtlasTexture(
  maxAnisotropy = 4,
  size = BIOME_ATLAS_SIZE
): THREE.DataArrayTexture {
  const pixels = getCachedBiomeAtlasBundle(size).normals;
  const texture = new THREE.DataArrayTexture(pixels, size, size, BIOME_ATLAS_LAYERS);
  texture.format = THREE.RGBAFormat;
  texture.type = THREE.UnsignedByteType;
  texture.colorSpace = THREE.NoColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = Math.max(1, Math.min(16, Math.floor(maxAnisotropy)));
  texture.needsUpdate = true;
  return texture;
}
