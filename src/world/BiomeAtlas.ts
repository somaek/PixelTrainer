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

export const BIOME_ATLAS_SIZE = 512;
export const BIOME_ATLAS_LAYERS = 5;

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

export const BIOME_PALETTES: Readonly<Record<BiomePaletteId, BiomePalette>> = {
  flanders_wet: {
    id: 'flanders_wet',
    label: 'Flanders Classics (Wet Maritime)',
    grassTint: { r: 0.42, g: 0.56, b: 0.28 },
    forestTint: { r: 0.21, g: 0.34, b: 0.18 },
    farmTint: { r: 0.48, g: 0.43, b: 0.29 },
    urbanTint: { r: 0.54, g: 0.53, b: 0.51 },
    rockTint: { r: 0.44, g: 0.45, b: 0.46 },
    vergeTint: { r: 0.45, g: 0.41, b: 0.32 },
    hazeColor: { r: 0.72, g: 0.79, b: 0.86 },
    aridity: 0.14,
  },
  alps_alpine: {
    id: 'alps_alpine',
    label: 'Alpine High Mountain',
    grassTint: { r: 0.44, g: 0.57, b: 0.31 },
    forestTint: { r: 0.18, g: 0.31, b: 0.20 },
    farmTint: { r: 0.54, g: 0.50, b: 0.33 },
    urbanTint: { r: 0.58, g: 0.57, b: 0.55 },
    rockTint: { r: 0.52, g: 0.53, b: 0.55 },
    vergeTint: { r: 0.52, g: 0.49, b: 0.42 },
    hazeColor: { r: 0.68, g: 0.80, b: 0.93 },
    aridity: 0.28,
  },
  tuscany_warm: {
    id: 'tuscany_warm',
    label: 'Mediterranean / Strade Bianche',
    grassTint: { r: 0.56, g: 0.57, b: 0.31 },
    forestTint: { r: 0.28, g: 0.38, b: 0.21 },
    farmTint: { r: 0.68, g: 0.58, b: 0.36 },
    urbanTint: { r: 0.66, g: 0.60, b: 0.52 },
    rockTint: { r: 0.62, g: 0.57, b: 0.49 },
    vergeTint: { r: 0.74, g: 0.68, b: 0.55 },
    hazeColor: { r: 0.79, g: 0.85, b: 0.91 },
    aridity: 0.56,
  },
  arid_high_plains: {
    id: 'arid_high_plains',
    label: 'Arid High Plains / Steppe',
    grassTint: { r: 0.66, g: 0.59, b: 0.38 },
    forestTint: { r: 0.36, g: 0.40, b: 0.26 },
    farmTint: { r: 0.72, g: 0.60, b: 0.40 },
    urbanTint: { r: 0.64, g: 0.58, b: 0.51 },
    rockTint: { r: 0.64, g: 0.52, b: 0.43 },
    vergeTint: { r: 0.71, g: 0.61, b: 0.47 },
    hazeColor: { r: 0.84, g: 0.82, b: 0.77 },
    aridity: 0.84,
  },
};

export interface BiomeSelectionInput {
  latitudeDeg: number;
  meanElevationM: number;
  maxElevationM?: number;
  /** Optional De Martonne aridity index (e.g., `< 15` arid, `15..28` Mediterranean, `>= 28` humid). */
  aridityIndex?: number | null;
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

  let baseId: BiomePaletteId;

  if (hint.includes('desert') || hint.includes('arid') || hint.includes('canyon') || hint.includes('steppe')) {
    baseId = 'arid_high_plains';
  } else if (hint.includes('alpine') || hint.includes('dolomit') || hint.includes('pyrene') || hint.includes('mountain')) {
    baseId = 'alps_alpine';
  } else if (hint.includes('flanders') || hint.includes('roubaix') || hint.includes('cobble') || hint.includes('nordic') || hint.includes('brit')) {
    baseId = 'flanders_wet';
  } else if (hint.includes('tuscany') || hint.includes('strade') || hint.includes('mediterranean') || hint.includes('provence') || hint.includes('spain') || hint.includes('coastal')) {
    baseId = 'tuscany_warm';
  } else if (aridityIdx !== null && aridityIdx < 16) {
    baseId = 'arid_high_plains';
  } else if (meanElev >= 950 || maxElev >= 1450) {
    baseId = 'alps_alpine';
  } else if (aridityIdx !== null && aridityIdx < 28) {
    baseId = 'tuscany_warm';
  } else if (absLat >= 48.5) {
    baseId = 'flanders_wet';
  } else if (absLat >= 32 && absLat <= 45) {
    baseId = meanElev >= 800 && aridityIdx !== null && aridityIdx < 22 ? 'arid_high_plains' : 'tuscany_warm';
  } else if (absLat < 32) {
    baseId = aridityIdx !== null && aridityIdx >= 30 ? 'flanders_wet' : 'tuscany_warm';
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

  // Blend aridity gently from real Open-Meteo climate index if provided
  if (aridityIdx !== null) {
    const climateAridity = clamp(1 - (aridityIdx - 8) / 36, 0.08, 0.92);
    aridity = lerp(aridity, climateAridity, 0.45);
  }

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

/**
 * Generates raw seamless RGBA8 pixel data for the 5-layer biome atlas (`size * size * 5 * 4` bytes).
 * Each layer is encoded in neutral albedo/detail values centered around mid-high luminance so
 * regional `BiomePalette` tints multiply cleanly without over-darkening.
 */
export function generateBiomeAtlasPixels(size = BIOME_ATLAS_SIZE): Uint8Array {
  const layerStride = size * size * 4;
  const data = new Uint8Array(layerStride * BIOME_ATLAS_LAYERS);
  const invSize = 1 / size;

  for (let py = 0; py < size; py++) {
    const v = py * invSize;
    for (let px = 0; px < size; px++) {
      const u = px * invSize;
      const pOff = (py * size + px) * 4;

      // -----------------------------------------------------------------------
      // Layer 0: Meadow grass micro-detail (tufts, blade grain, clover patches)
      // -----------------------------------------------------------------------
      {
        const macro = periodicFbm(u, v, 8, 3, 11);
        const tuft = periodicFbm(u, v, 24, 3, 29);
        const blade = periodicValueNoise(u, v * 2.0, 64, 47);
        const speck = hash2Periodic(px, py, size, 61);
        const shade = clamp(0.66 + (macro - 0.5) * 0.34 + (tuft - 0.5) * 0.24 + (blade - 0.5) * 0.16, 0.35, 1.0);
        const warmShift = (macro - 0.5) * 0.08 + (speck - 0.5) * 0.04;
        const off = 0 * layerStride + pOff;
        data[off] = toByte(clamp(shade * (0.94 + warmShift), 0, 1));
        data[off + 1] = toByte(clamp(shade * 1.03, 0, 1));
        data[off + 2] = toByte(clamp(shade * (0.85 - warmShift * 0.5), 0, 1));
        data[off + 3] = toByte(clamp(0.76 + (0.5 - tuft) * 0.18, 0.45, 0.98)); // detail roughness hint
      }

      // -----------------------------------------------------------------------
      // Layer 1: Forest floor / pine needle / loam detail
      // -----------------------------------------------------------------------
      {
        const loam = periodicFbm(u, v, 8, 4, 103);
        const needlesA = periodicValueNoise(u + v * 0.5, v - u * 0.5, 48, 127);
        const needlesB = periodicValueNoise(u - v * 0.5, v + u * 0.5, 64, 149);
        const moss = smoothstepRange(0.56, 0.82, periodicFbm(u, v, 12, 3, 173));
        const base = clamp(0.58 + (loam - 0.5) * 0.36 + ((needlesA + needlesB) * 0.5 - 0.5) * 0.22, 0.28, 0.96);
        const off = 1 * layerStride + pOff;
        data[off] = toByte(clamp(lerp(base * 0.92, base * 0.84, moss), 0, 1));
        data[off + 1] = toByte(clamp(lerp(base * 0.96, base * 1.05, moss), 0, 1));
        data[off + 2] = toByte(clamp(lerp(base * 0.78, base * 0.76, moss), 0, 1));
        data[off + 3] = toByte(clamp(0.84 + (0.5 - loam) * 0.14, 0.55, 0.98));
      }

      // -----------------------------------------------------------------------
      // Layer 2: Plowed farmland / crop row texture
      // -----------------------------------------------------------------------
      {
        const warp = (periodicFbm(u, v, 4, 2, 211) - 0.5) * 0.018;
        const furrowPhase = (u + warp) * Math.PI * 2 * 24; // 24 periodic rows per tile
        const furrow = 0.5 + 0.5 * Math.sin(furrowPhase);
        const clod = periodicFbm(u, v, 32, 3, 229);
        const macroField = periodicFbm(u, v, 4, 3, 251);
        const rowTone = 0.74 + (furrow - 0.5) * 0.26 + (clod - 0.5) * 0.18 + (macroField - 0.5) * 0.16;
        const cropTip = smoothstepRange(0.62, 0.95, furrow) * 0.14;
        const off = 2 * layerStride + pOff;
        data[off] = toByte(clamp(rowTone * (1.00 - cropTip * 0.35), 0, 1));
        data[off + 1] = toByte(clamp(rowTone * (0.96 + cropTip * 0.55), 0, 1));
        data[off + 2] = toByte(clamp(rowTone * (0.80 - cropTip * 0.20), 0, 1));
        data[off + 3] = toByte(clamp(0.82 + (0.5 - furrow) * 0.12, 0.55, 0.98));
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
        data[off] = toByte(clamp(finalLuma + warmStone, 0, 1));
        data[off + 1] = toByte(clamp(finalLuma + warmStone * 0.3, 0, 1));
        data[off + 2] = toByte(clamp(finalLuma - warmStone * 0.6, 0, 1));
        data[off + 3] = toByte(clamp(lerp(0.64, 0.94, mortar), 0.4, 0.98));
      }

      // -----------------------------------------------------------------------
      // Layer 4: Fractured cliff rock detail (strata + Voronoi cracks + ridges)
      // -----------------------------------------------------------------------
      {
        const strataWarp = (periodicFbm(u, v, 6, 3, 401) - 0.5) * 0.12;
        const strata = 0.5 + 0.5 * Math.sin((v + strataWarp) * Math.PI * 2 * 10);
        const ridge = periodicRidgedFbm(u, v, 10, 4, 419);
        const vor = periodicVoronoiEdge(u, v, 12, 439);
        const crack = 1 - smoothstepRange(0.02, 0.09, vor.edgeDist);
        const micro = periodicFbm(u, v, 40, 2, 461);
        let rockLuma = 0.60 + (ridge - 0.5) * 0.34 + (strata - 0.5) * 0.16 + (micro - 0.5) * 0.14;
        rockLuma += (vor.cellId - 0.5) * 0.10;
        rockLuma = lerp(rockLuma, 0.24, crack * 0.78);
        const mineralShift = (vor.cellId - 0.5) * 0.05;
        const off = 4 * layerStride + pOff;
        data[off] = toByte(clamp(rockLuma + mineralShift, 0, 1));
        data[off + 1] = toByte(clamp(rockLuma, 0, 1));
        data[off + 2] = toByte(clamp(rockLuma - mineralShift * 0.7, 0, 1));
        data[off + 3] = toByte(clamp(0.86 - ridge * 0.12 + crack * 0.1, 0.55, 0.98));
      }
    }
  }

  return data;
}

function smoothstepRange(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

const cachedAtlasPixelsBySize = new Map<number, Uint8Array>();

/**
 * Creates a reusable `512x512` 5-layer `THREE.DataArrayTexture` ready for WebGL2 `sampler2DArray`.
 */
export function createBiomeAtlasTexture(
  maxAnisotropy = 4,
  size = BIOME_ATLAS_SIZE
): THREE.DataArrayTexture {
  let pixels = cachedAtlasPixelsBySize.get(size);
  if (!pixels) {
    pixels = generateBiomeAtlasPixels(size);
    cachedAtlasPixelsBySize.set(size, pixels);
  }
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
