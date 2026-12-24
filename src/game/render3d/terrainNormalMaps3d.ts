/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';

export type TerrainNormalBiomeFamily =
  | 'alpine'
  | 'temperate'
  | 'arid'
  | 'mediterranean';

export const TERRAIN_NORMAL_MAP_SIZE = 256;

export interface TerrainNormalMapPair {
  readonly family: TerrainNormalBiomeFamily;
  readonly groundNormalMap: THREE.DataTexture;
  readonly rockNormalMap: THREE.DataTexture;
}

export interface VergeNormalMapOptions {
  readonly isAridShoulder?: boolean;
  readonly isAustralia?: boolean;
  readonly omitGravelLip?: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function hash2D(x: number, y: number, seed: number): number {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function periodicValueNoise2D(
  u: number,
  v: number,
  periodX: number,
  periodY: number,
  seed: number
): number {
  const x = u * periodX;
  const y = v * periodY;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const x0 = ((ix % periodX) + periodX) % periodX;
  const x1 = (x0 + 1) % periodX;
  const y0 = ((iy % periodY) + periodY) % periodY;
  const y1 = (y0 + 1) % periodY;

  const n00 = hash2D(x0, y0, seed);
  const n10 = hash2D(x1, y0, seed);
  const n01 = hash2D(x0, y1, seed);
  const n11 = hash2D(x1, y1, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

/**
 * Maps an original-world `SceneryBiomeId` into one of four distinct procedural
 * terrain normal-map families.
 */
export function resolveTerrainNormalBiomeFamily(
  biomeId?: string | null
): TerrainNormalBiomeFamily {
  const key = (biomeId ?? '').toLowerCase();
  if (key === 'alpine' || key === 'nordic') return 'alpine';
  if (key === 'arid' || key === 'desert') return 'arid';
  if (key === 'mediterranean' || key === 'tuscany') return 'mediterranean';
  return 'temperate';
}

/**
 * Converts a tileable scalar heightfield (`size x size`, values ~0..1) into an
 * OpenGL tangent-space normal map (`THREE.DataTexture`, linear `NoColorSpace`).
 */
export function buildNormalMapFromHeightfield(
  heights: Float32Array,
  size: number,
  strength: number,
  wrapS: THREE.Wrapping = THREE.RepeatWrapping,
  wrapT: THREE.Wrapping = THREE.RepeatWrapping
): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const clampEdgeS = wrapS === THREE.ClampToEdgeWrapping;
  const clampEdgeT = wrapT === THREE.ClampToEdgeWrapping;

  for (let y = 0; y < size; y++) {
    const ym = clampEdgeT ? Math.max(0, y - 1) : (y - 1 + size) % size;
    const yp = clampEdgeT ? Math.min(size - 1, y + 1) : (y + 1) % size;
    const rowM = ym * size;
    const rowC = y * size;
    const rowP = yp * size;

    for (let x = 0; x < size; x++) {
      const xm = clampEdgeS ? Math.max(0, x - 1) : (x - 1 + size) % size;
      const xp = clampEdgeS ? Math.min(size - 1, x + 1) : (x + 1) % size;

      // Sobel 3x3 gradient filter for smooth, alias-resistant bevels
      const tl = heights[rowM + xm];
      const tc = heights[rowM + x];
      const tr = heights[rowM + xp];
      const ml = heights[rowC + xm];
      const mr = heights[rowC + xp];
      const bl = heights[rowP + xm];
      const bc = heights[rowP + x];
      const br = heights[rowP + xp];

      const gx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * 0.25 * strength;
      const gy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * 0.25 * strength;

      let nx = -gx;
      let ny = -gy;
      let nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (rowC + x) * 4;
      data[idx] = clamp(Math.round((nx * 0.5 + 0.5) * 255), 0, 255);
      data[idx + 1] = clamp(Math.round((ny * 0.5 + 0.5) * 255), 0, 255);
      data[idx + 2] = clamp(Math.round((nz * 0.5 + 0.5) * 255), 0, 255);
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = wrapS;
  tex.wrapT = wrapT;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a tileable biome-aware procedural ground normal map (turf hummocks,
 * alpine moss ridges, arid wind-rippled soil/tussocks, or Mediterranean scrub).
 */
export function buildBiomeGroundNormalMap(
  family: TerrainNormalBiomeFamily,
  size: number = TERRAIN_NORMAL_MAP_SIZE
): THREE.DataTexture {
  const heights = new Float32Array(size * size);

  const resScale = size / TERRAIN_NORMAL_MAP_SIZE;
  let strength = 8.4 * resScale;
  if (family === 'alpine') strength = 9.0 * resScale;
  else if (family === 'arid') strength = 5.4 * resScale;
  else if (family === 'mediterranean') strength = 8.0 * resScale;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      let h = 0.5;

      if (family === 'alpine') {
        // Coarser sub-alpine turf hummocks, mossy pillows & embedded scree pebbles
        const warpX = (periodicValueNoise2D(u, v, 4, 4, 7103) - 0.5) * 0.08;
        const warpY = (periodicValueNoise2D(u, v, 4, 4, 7121) - 0.5) * 0.08;
        const wu = (u + warpX + 1) % 1;
        const wv = (v + warpY + 1) % 1;
        const hummock = periodicValueNoise2D(wu, wv, 7, 7, 7151);
        const ridged = 1.0 - Math.abs(periodicValueNoise2D(wu, wv, 13, 13, 7177) * 2.0 - 1.0);
        const clump = periodicValueNoise2D(u, v, 24, 24, 7211);
        const scree = periodicValueNoise2D(u, v, 48, 48, 7243);
        h = hummock * 0.36 + ridged * 0.28 + clump * 0.22 + scree * 0.14;
      } else if (family === 'arid') {
        // Wind-rippled soil, dry-grass tussocks & crisp baked-earth desiccation seams
        const rippleWarp = (periodicValueNoise2D(u, v, 5, 5, 7307) - 0.5) * 0.14;
        const ripples =
          Math.sin(((u * 10.0 + v * 3.0) + rippleWarp * 2.5) * Math.PI * 2) * 0.5 + 0.5;
        const tussock = periodicValueNoise2D(u, v, 11, 11, 7331);
        const crackBase = Math.abs(periodicValueNoise2D(u, v, 14, 14, 7369) * 2.0 - 1.0);
        const crack = smoothstep01(crackBase * 4.5);
        const grit = periodicValueNoise2D(u, v, 44, 44, 7393);
        h = ripples * 0.26 + tussock * 0.30 + crack * 0.26 + grit * 0.18;
      } else if (family === 'mediterranean') {
        // Warm stony scrubland mounds with limestone gravel pockets
        const warp = (periodicValueNoise2D(u, v, 6, 6, 7411) - 0.5) * 0.06;
        const mound = periodicValueNoise2D((u + warp + 1) % 1, v, 8, 8, 7433);
        const scrub = periodicValueNoise2D(u, v, 18, 18, 7457);
        const gravel = periodicValueNoise2D(u, v, 36, 36, 7481);
        const grit = hash2D(x, y, 7499);
        const pebbleBump = gravel > 0.72 ? (gravel - 0.72) * 1.4 : 0;
        h = mound * 0.36 + scrub * 0.30 + gravel * 0.20 + grit * 0.06 + pebbleBump * 0.22;
      } else {
        // Temperate meadow / pasture turf mounds & soft organic grass clumping
        const warpX = (periodicValueNoise2D(u, v, 5, 5, 7517) - 0.5) * 0.06;
        const warpY = (periodicValueNoise2D(u, v, 5, 5, 7541) - 0.5) * 0.06;
        const roll = periodicValueNoise2D((u + warpX + 1) % 1, (v + warpY + 1) % 1, 6, 6, 7561);
        const turf = periodicValueNoise2D(u, v, 16, 16, 7583);
        const blades = periodicValueNoise2D(u, v, 38, 30, 7603);
        const fine = hash2D(x, y, 7621);
        h = roll * 0.38 + turf * 0.32 + blades * 0.22 + fine * 0.08;
      }

      heights[y * size + x] = h;
    }
  }

  return buildNormalMapFromHeightfield(heights, size, strength);
}

/**
 * Generates a tileable biome-aware stratified rock/scree slope normal map for
 * steep hillsides so rocky faces catch directional sunlight crisply.
 */
export function buildBiomeRockNormalMap(
  family: TerrainNormalBiomeFamily,
  size: number = TERRAIN_NORMAL_MAP_SIZE
): THREE.DataTexture {
  const heights = new Float32Array(size * size);

  const resScale = size / TERRAIN_NORMAL_MAP_SIZE;
  let strength = 8.2 * resScale;
  if (family === 'alpine') strength = 8.6 * resScale;
  else if (family === 'arid') strength = 6.8 * resScale;
  else if (family === 'mediterranean') strength = 6.6 * resScale;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      let h = 0.5;

      if (family === 'alpine') {
        // Bold fractured granite/gneiss diagonal ledges & crisp scree crevices
        const warp = (periodicValueNoise2D(u, v, 4, 4, 8101) - 0.5) * 0.12;
        const diagV = (v + u * 0.25 + warp + 2) % 1;
        const ledge = periodicValueNoise2D(u, diagV, 6, 20, 8123);
        const shelfStep = Math.sin(diagV * 12.0 * Math.PI * 2 + warp * 8.0) * 0.5 + 0.5;
        const fracture = 1.0 - Math.abs(periodicValueNoise2D(u, v, 14, 14, 8147) * 2.0 - 1.0);
        const scree = periodicValueNoise2D(u, v, 36, 36, 8167);
        const grit = hash2D(x, y, 8191);
        h = ledge * 0.30 + shelfStep * 0.22 + fracture * 0.24 + scree * 0.18 + grit * 0.06;
      } else if (family === 'arid') {
        // Horizontal sedimentary sandstone bedding planes & carved wind striations
        const warp = (periodicValueNoise2D(u, v, 5, 3, 8219) - 0.5) * 0.07;
        const bedV = (v + warp + 1) % 1;
        const strata = periodicValueNoise2D(u, bedV, 5, 28, 8237);
        const terrace = smoothstep01((Math.sin(bedV * 14.0 * Math.PI * 2) + 1.0) * 0.5);
        const fissure = smoothstep01(Math.abs(periodicValueNoise2D(u, v, 18, 8, 8263) * 2.0 - 1.0) * 3.5);
        const talus = periodicValueNoise2D(u, v, 40, 40, 8287);
        h = strata * 0.34 + terrace * 0.24 + fissure * 0.24 + talus * 0.18;
      } else if (family === 'mediterranean') {
        // Blocky pale limestone benches & karst joints
        const warp = (periodicValueNoise2D(u, v, 5, 5, 8311) - 0.5) * 0.09;
        const bench = periodicValueNoise2D(u, (v + warp + 1) % 1, 7, 18, 8329);
        const karstX = smoothstep01(Math.abs(periodicValueNoise2D(u, v, 16, 12, 8353) * 2.0 - 1.0) * 3.2);
        const gravel = periodicValueNoise2D(u, v, 34, 34, 8377);
        const grit = hash2D(x, y, 8389);
        h = bench * 0.34 + karstX * 0.30 + gravel * 0.24 + grit * 0.12;
      } else {
        // Layered temperate shale / cut-bank earth seams
        const warp = (periodicValueNoise2D(u, v, 5, 5, 8419) - 0.5) * 0.08;
        const strata = periodicValueNoise2D(u, (v + warp + 1) % 1, 8, 22, 8431);
        const pocket = periodicValueNoise2D(u, v, 18, 18, 8447);
        const grit = periodicValueNoise2D(u, v, 44, 44, 8467);
        h = strata * 0.42 + pocket * 0.32 + grit * 0.26;
      }

      heights[y * size + x] = h;
    }
  }

  return buildNormalMapFromHeightfield(heights, size, strength);
}

/**
 * Builds a paired ground + steep-slope rock normal map set for an original-world biome family.
 */
export function buildTerrainNormalMapPair(
  family: TerrainNormalBiomeFamily,
  size: number = TERRAIN_NORMAL_MAP_SIZE
): TerrainNormalMapPair {
  return {
    family,
    groundNormalMap: buildBiomeGroundNormalMap(family, size),
    rockNormalMap: buildBiomeRockNormalMap(family, size),
  };
}

/**
 * Generates a 256x256 linear tangent-space normal map aligned to `createVergeTexture`'s
 * exact gravel-lip width, wavy dirt seam, and grass-blade layout.
 * `wrapS = ClampToEdgeWrapping` (u = 0 inner road edge -> 1 outer verge edge),
 * `wrapT = RepeatWrapping` (v repeats every 10m along the road).
 */
export function buildVergeNormalMap(
  options: VergeNormalMapOptions = {},
  size: number = TERRAIN_NORMAL_MAP_SIZE
): THREE.DataTexture {
  const { isAridShoulder = false, isAustralia = false, omitGravelLip = false } = options;
  const heights = new Float32Array(size * size);
  const resScale = size / TERRAIN_NORMAL_MAP_SIZE;
  const strength = (isAridShoulder || isAustralia ? 5.0 : 4.6) * resScale;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1);

      const broadPatch = periodicValueNoise2D(u, v, 5, 6, 199) - 0.5;
      const medClump = periodicValueNoise2D(u, v, 14, 16, 211) - 0.5;
      const bladeStreak = periodicValueNoise2D(u, v, 42, 14, 229) - 0.5;
      const fineGrit = hash2D(x, y, 241) - 0.5;
      const pebbleRoll = hash2D(x, y, 251);

      // Base grass/soil heightfield matching createVergeTexture mottling
      let grassH =
        0.5 +
        broadPatch * 0.22 +
        medClump * 0.26 +
        bladeStreak * 0.30 +
        fineGrit * 0.14;

      if (omitGravelLip) {
        // Recessed dirt-gutter trough along road edge rising onto a bumpy overhanging grass-bank lip
        const edgeWave =
          (periodicValueNoise2D(0.075, v, 4, 7, 263) - 0.5) * 0.024 +
          (periodicValueNoise2D(0.175, v, 4, 19, 277) - 0.5) * 0.014;
        const gutterEnd = 0.042 + edgeWave;
        const gutterMask =
          u < gutterEnd ? 1 - smoothstep01(u / Math.max(0.012, gutterEnd)) : 0;
        const troughDip = Math.exp(-Math.pow((u - gutterEnd * 0.48) / 0.018, 2)) * 0.24;
        const bankLip = Math.exp(-Math.pow((u - (gutterEnd + 0.016)) / 0.022, 2)) * 0.14;
        const soilH = 0.46 + medClump * 0.22 + fineGrit * 0.28 + (pebbleRoll > 0.88 ? 0.18 : 0);
        heights[y * size + x] =
          (grassH + bankLip) * (1 - gutterMask * 0.78) + soilH * (gutterMask * 0.78) - troughDip;
        continue;
      }

      const edgeWave =
        (periodicValueNoise2D(0.075, v, 4, 7, 263) - 0.5) * 0.048 +
        (periodicValueNoise2D(0.175, v, 4, 19, 277) - 0.5) * 0.026;
      const gravelEnd = 0.095 + edgeWave;
      const gravelFade = 0.095;
      const gravelBlend =
        u <= gravelEnd
          ? 1.0
          : u < gravelEnd + gravelFade
            ? 1.0 - smoothstep01((u - gravelEnd) / gravelFade)
            : 0.0;

      // Crushed gravel pebbles hugging the tarmac edge with subtle inner gutter crease
      let pebbleH = 0;
      if (pebbleRoll > 0.86) pebbleH = 0.26;
      else if (pebbleRoll < 0.12) pebbleH = -0.18;
      const gutterDip = Math.exp(-Math.pow((u - 0.022) / 0.016, 2)) * 0.14;
      const gravelH = 0.44 + medClump * 0.18 + fineGrit * 0.28 + pebbleH - gutterDip;

      // Recessed dirt/root seam right along the grass-gravel edge
      const seamBand = Math.exp(-Math.pow((u - (gravelEnd + 0.035)) / 0.042, 2));
      grassH -= seamBand * 0.22;

      heights[y * size + x] = grassH * (1 - gravelBlend) + gravelH * gravelBlend;
    }
  }

  return buildNormalMapFromHeightfield(
    heights,
    size,
    strength,
    THREE.ClampToEdgeWrapping,
    THREE.RepeatWrapping
  );
}
