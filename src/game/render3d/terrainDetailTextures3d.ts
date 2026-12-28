import * as THREE from 'three';

/**
 * Tuning constants for the matte alpine terrain material and startup-generated
 * dual-scale seamless tiled detail albedo + normal map shader.
 */
export const TERRAIN_DETAIL_TUNING = {
  /** Matte surface roughness locked in 0.96..1.0 so sunlit slopes stay velvety matte */
  roughness: 0.98,
  /** Zero metallic reflectance on natural ground */
  metalness: 0.0,
  /** Close-up grass tussock & soil tile size in world meters */
  closeTileMeters: 7.5,
  /** Mid-ground pasture & heather macro tile size in world meters */
  macroTileMeters: 31.0,
  /** Rotation applied to macro tile UV (degrees) to break up any grid periodicity */
  macroRotationDeg: 37.0,
  /** Local tonal albedo contrast modulation (+-22% contrast biased toward olive/heather) */
  albedoContrast: 0.22,
  /** Blended tangent-space detail normal perturbation strength on grassy slopes */
  detailNormalStrength: 0.88,
  /** Close tussock detail fade start/end distances (meters) */
  closeFadeStart: 180.0,
  closeFadeEnd: 260.0,
  /** Macro pasture/heather detail fade start/end distances (meters) */
  macroFadeStart: 320.0,
  macroFadeEnd: 440.0,
  /** Subtle early scree/thin-soil mottle boost on convex/steeper grassy ridges */
  ridgeScreeBoost: 0.14,
  /** Resolution of startup-generated seamless DataTextures (square power-of-two) */
  textureSize: 512,
  /** Hardware anisotropic filtering target (clamped to renderer maxAnisotropy) */
  anisotropy: 4,
} as const;

export interface TerrainDetailTexturePair {
  /** 512x512 linear RGBA: RGB centered ~0.5 olive/heather detail albedo, A = normalized heightfield */
  albedoMap: THREE.DataTexture;
  /** 512x512 linear RGBA tangent-space normal map derived 1:1 via periodic 3x3 Sobel from the same heightfield */
  normalMap: THREE.DataTexture;
  /** Raw resolution (512) */
  size: number;
}

function hashGrid2D(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function quintic(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * 100% tileable periodic 2D value noise over u, v in [0, 1) with integer frequency `period`.
 * Guarantees exact value and derivative continuity across tile boundaries.
 */
function samplePeriodicValueNoise(
  u: number,
  v: number,
  period: number,
  seed: number
): number {
  const fu = u * period;
  const fv = v * period;
  const x0 = Math.floor(fu);
  const y0 = Math.floor(fv);
  const tx = quintic(fu - x0);
  const ty = quintic(fv - y0);

  const ix0 = ((x0 % period) + period) % period;
  const iy0 = ((y0 % period) + period) % period;
  const ix1 = (ix0 + 1) % period;
  const iy1 = (iy0 + 1) % period;

  const a = hashGrid2D(ix0, iy0, seed);
  const b = hashGrid2D(ix1, iy0, seed);
  const c = hashGrid2D(ix0, iy1, seed);
  const d = hashGrid2D(ix1, iy1, seed);

  const top = a + (b - a) * tx;
  const bot = c + (d - c) * tx;
  return top + (bot - top) * ty;
}

/**
 * Tileable periodic ridged tussock signal (crisp rounded tuft crowns with dark recessed hollows).
 */
function samplePeriodicTussock(u: number, v: number, period: number, seed: number): number {
  const n = samplePeriodicValueNoise(u, v, period, seed);
  const ridge = 1.0 - Math.abs(n * 2.0 - 1.0);
  return ridge * ridge;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Generates raw pixel buffers for the seamless alpine terrain detail albedo/height map
 * and its 1:1 Sobel-derived tangent-space normal map.
 */
export function synthesizeSeamlessTerrainDetailBuffers(
  size: number = TERRAIN_DETAIL_TUNING.textureSize
): {
  heightField: Float32Array;
  albedoRgba: Uint8Array;
  normalRgba: Uint8Array;
} {
  const count = size * size;
  const heightField = new Float32Array(count);
  const heatherField = new Float32Array(count);
  const invSize = 1.0 / size;

  let hSum = 0;
  for (let y = 0; y < size; y++) {
    const v = y * invSize;
    const rowOff = y * size;
    for (let x = 0; x < size; x++) {
      const u = x * invSize;

      // 1) Broad heather & turf density clumps (low-frequency periodic octaves)
      const hMacroA = samplePeriodicValueNoise(u, v, 4, 101);
      const hMacroB = samplePeriodicValueNoise(u, v, 8, 211);
      const heatherClump = hMacroA * 0.58 + hMacroB * 0.42;

      // Subtle periodic domain warp so tussocks & contour ripples never feel grid-aligned
      const warpU = (samplePeriodicValueNoise(u, v, 6, 307) - 0.5) * 0.055;
      const warpV = (samplePeriodicValueNoise(u, v, 6, 409) - 0.5) * 0.055;
      const wu = u + warpU;
      const wv = v + warpV;

      // 2) Crisp alpine grass tussocks (multi-frequency clumped tufts with shaded micro-indents)
      const tussockLarge = samplePeriodicTussock(wu, wv, 16, 521);
      const tussockMed = samplePeriodicTussock(wu, wv, 32, 643);
      const tussockFine = samplePeriodicTussock(u, v, 64, 757);
      const tussockCluster =
        tussockLarge * 0.42 + tussockMed * 0.36 + tussockFine * 0.22;

      // 3) Subtle soil grain & micro pebbles
      const grainA = samplePeriodicValueNoise(u, v, 128, 881);
      const grainB = samplePeriodicValueNoise(u, v, 256, 997);
      const soilGrain = grainA * 0.62 + grainB * 0.38;

      // 4) Faint horizontal contour-ripple variation (subtle terraced bands across slopes)
      const rippleWarp = samplePeriodicValueNoise(u, v, 4, 1103) * 1.4;
      const contourWave =
        0.5 +
        0.34 * Math.sin((v * 6.0 + rippleWarp * 0.35) * Math.PI * 2.0) +
        0.16 * Math.sin((v * 12.0 - rippleWarp * 0.25) * Math.PI * 2.0);

      // Combine into cohesive alpine turf heightfield (0..1)
      const rawH =
        heatherClump * 0.30 +
        tussockCluster * 0.50 +
        soilGrain * 0.08 +
        contourWave * 0.12;

      heightField[rowOff + x] = rawH;
      heatherField[rowOff + x] = heatherClump;
      hSum += rawH;
    }
  }

  // Re-center heightfield cleanly around 0.50 with rich local contrast
  const hMean = hSum / count;
  for (let i = 0; i < count; i++) {
    const centered = 0.5 + (heightField[i] - hMean) * 2.15;
    heightField[i] = clamp01(centered);
  }

  // Build RGBA detail albedo/height texture (RGB neutral-centered around 0.5 with subtle olive/heather tint, A = height)
  const albedoRgba = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    const h = heightField[i];
    const dh = h - 0.5;
    const heather = heatherField[i] - 0.5;

    // Raised tussock tips trend slightly warm dry-olive; hollows sink into cool earthy heather-shadow
    const r = clamp01(0.5 + dh * 0.84 + heather * 0.15);
    const g = clamp01(0.5 + dh * 0.88 - heather * 0.03);
    const b = clamp01(0.5 + dh * 0.72 - heather * 0.11);

    const o = i * 4;
    albedoRgba[o] = Math.round(r * 255);
    albedoRgba[o + 1] = Math.round(g * 255);
    albedoRgba[o + 2] = Math.round(b * 255);
    albedoRgba[o + 3] = Math.round(h * 255);
  }

  // Build matching tangent-space normal map via periodic 3x3 Sobel directly from heightField
  const normalRgba = new Uint8Array(count * 4);
  const mask = size - 1;
  const isPow2 = (size & mask) === 0;
  const wrapIdx = (idx: number): number =>
    isPow2 ? idx & mask : ((idx % size) + size) % size;
  const normalGain = 1.95;

  for (let y = 0; y < size; y++) {
    const ym1 = wrapIdx(y - 1) * size;
    const y0 = y * size;
    const yp1 = wrapIdx(y + 1) * size;

    for (let x = 0; x < size; x++) {
      const xm1 = wrapIdx(x - 1);
      const xp1 = wrapIdx(x + 1);

      const tl = heightField[ym1 + xm1];
      const t = heightField[ym1 + x];
      const tr = heightField[ym1 + xp1];
      const l = heightField[y0 + xm1];
      const r = heightField[y0 + xp1];
      const bl = heightField[yp1 + xm1];
      const b = heightField[yp1 + x];
      const br = heightField[yp1 + xp1];

      // 3x3 Sobel gradient
      const gx = tr + 2.0 * r + br - (tl + 2.0 * l + bl);
      const gy = bl + 2.0 * b + br - (tl + 2.0 * t + tr);

      let nx = -gx * normalGain;
      let ny = -gy * normalGain;
      let nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const o = (y0 + x) * 4;
      normalRgba[o] = Math.round(clamp01(nx * 0.5 + 0.5) * 255);
      normalRgba[o + 1] = Math.round(clamp01(ny * 0.5 + 0.5) * 255);
      normalRgba[o + 2] = Math.round(clamp01(nz * 0.5 + 0.5) * 255);
      normalRgba[o + 3] = 255;
    }
  }

  return { heightField, albedoRgba, normalRgba };
}

function configureDetailDataTexture(
  tex: THREE.DataTexture,
  maxAnisotropy: number
): THREE.DataTexture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.max(1, Math.min(TERRAIN_DETAIL_TUNING.anisotropy, maxAnisotropy));
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a fresh seamless 512x512 detail albedo + normal DataTexture pair (caller owns disposal).
 */
export function buildTerrainDetailTextures(
  maxAnisotropy: number = TERRAIN_DETAIL_TUNING.anisotropy,
  size: number = TERRAIN_DETAIL_TUNING.textureSize
): TerrainDetailTexturePair {
  const { albedoRgba, normalRgba } = synthesizeSeamlessTerrainDetailBuffers(size);

  const albedoMap = configureDetailDataTexture(
    new THREE.DataTexture(albedoRgba, size, size, THREE.RGBAFormat, THREE.UnsignedByteType),
    maxAnisotropy
  );
  const normalMap = configureDetailDataTexture(
    new THREE.DataTexture(normalRgba, size, size, THREE.RGBAFormat, THREE.UnsignedByteType),
    maxAnisotropy
  );

  return { albedoMap, normalMap, size };
}

let cachedStartupDetailPair: TerrainDetailTexturePair | null = null;

/**
 * Returns the startup-generated singleton seamless 512x512 detail albedo + normal map pair.
 * Created once at startup with zero network calls and shared across all terrain chunks.
 */
export function getOrCreateTerrainDetailTextures(
  maxAnisotropy: number = TERRAIN_DETAIL_TUNING.anisotropy
): TerrainDetailTexturePair {
  if (!cachedStartupDetailPair) {
    cachedStartupDetailPair = buildTerrainDetailTextures(maxAnisotropy);
  } else {
    const targetAniso = Math.max(1, Math.min(TERRAIN_DETAIL_TUNING.anisotropy, maxAnisotropy));
    if (cachedStartupDetailPair.albedoMap.anisotropy !== targetAniso) {
      cachedStartupDetailPair.albedoMap.anisotropy = targetAniso;
      cachedStartupDetailPair.normalMap.anisotropy = targetAniso;
      cachedStartupDetailPair.albedoMap.needsUpdate = true;
      cachedStartupDetailPair.normalMap.needsUpdate = true;
    }
  }
  return cachedStartupDetailPair;
}

/**
 * Tuning constants for the startup-baked seamless 512x512 anisotropic fractured
 * alpine cliff rock atlas (replaces heavy per-pixel 3D Voronoi loops).
 */
export const CLIFF_ROCK_ATLAS_TUNING = {
  textureSize: 512,
  macroTileMeters: 37.0,
  macroRotationDeg: 7.0,
  megaTileMeters: 113.0,
  megaRotationDeg: -17.0,
  closeTileMeters: 8.3,
  closeRotationDeg: 13.0,
  closeFadeStart: 190.0,
  closeFadeEnd: 340.0,
  farCliffTileMeters: 59.0,
  farMegaTileMeters: 167.0,
  farMegaRotationDeg: -14.0,
  farCliffFadeStart: 920.0,
  farCliffFadeEnd: 1480.0,
  anisotropy: 4,
} as const;

export interface CliffRockDetailTexturePair {
  /** 512x512 linear RGBA: R=slab height, G=crevice visibility AO, B=thin micro-ledge mask, A=mineral block tone */
  rockPackMap: THREE.DataTexture;
  /** 512x512 linear RGBA tangent-space normal map derived via periodic 3x3 Sobel */
  rockNormalMap: THREE.DataTexture;
  size: number;
}

/**
 * 100% tileable anisotropic periodic 2D value noise with independent integer periods.
 */
function samplePeriodicAnisoNoise(
  u: number,
  v: number,
  periodU: number,
  periodV: number,
  seed: number
): number {
  const fu = u * periodU;
  const fv = v * periodV;
  const x0 = Math.floor(fu);
  const y0 = Math.floor(fv);
  const tx = quintic(fu - x0);
  const ty = quintic(fv - y0);

  const ix0 = ((x0 % periodU) + periodU) % periodU;
  const iy0 = ((y0 % periodV) + periodV) % periodV;
  const ix1 = (ix0 + 1) % periodU;
  const iy1 = (iy0 + 1) % periodV;

  const a = hashGrid2D(ix0, iy0, seed);
  const b = hashGrid2D(ix1, iy0, seed);
  const c = hashGrid2D(ix0, iy1, seed);
  const d = hashGrid2D(ix1, iy1, seed);

  const top = a + (b - a) * tx;
  const bot = c + (d - c) * tx;
  return top + (bot - top) * ty;
}

/**
 * Generates raw pixel buffers for a seamless anisotropic fractured cliff rock atlas:
 * - Vertical erosion couloirs & angular buttress ribs (periodU > periodV)
 * - Conjugate tilted shear fractures using integer lattice combinations (zero Voronoi spots)
 * - Fine faceted rock grain that mipmaps cleanly across 200-1380m
 */
export function synthesizeSeamlessCliffRockBuffers(
  size: number = CLIFF_ROCK_ATLAS_TUNING.textureSize
): {
  heightField: Float32Array;
  rockPackRgba: Uint8Array;
  rockNormalRgba: Uint8Array;
} {
  const count = size * size;
  const heightField = new Float32Array(count);
  const jointField = new Float32Array(count);
  const buttressField = new Float32Array(count);
  const slabField = new Float32Array(count);
  const facetBField = new Float32Array(count);
  const invSize = 1.0 / size;

  let hSum = 0;
  for (let y = 0; y < size; y++) {
    const v = y * invSize;
    const rowOff = y * size;
    for (let x = 0; x < size; x++) {
      const u = x * invSize;

      // 1) Periodic domain warp
      const wu =
        u +
        (samplePeriodicValueNoise(u, v, 3, 2101) - 0.5) * 0.08 +
        (samplePeriodicValueNoise(u, v, 7, 2113) - 0.5) * 0.03;
      const wv = v + (samplePeriodicValueNoise(u, v, 4, 2129) - 0.5) * 0.06;

      // 2) Vertical erosion couloirs & angular buttress ribs (periodU > periodV)
      const ribA = 1.0 - Math.pow(Math.abs(samplePeriodicAnisoNoise(wu, wv, 6, 2, 2143) * 2.0 - 1.0), 0.72);
      const ribB = 1.0 - Math.pow(Math.abs(samplePeriodicAnisoNoise(wu, wv, 13, 4, 2161) * 2.0 - 1.0), 0.76);
      const buttress = ribA * 0.62 + ribB * 0.38;

      // 3) Conjugate tilted shear fractures & angular rock slabs (integer lattice combos wrap seamlessly)
      const u1 = wu * 2.0 + wv * 5.0;
      const v1 = wu * 5.0 - wv * 2.0;
      const crack1Raw = Math.abs(samplePeriodicValueNoise(u1, v1, 3, 2203) * 2.0 - 1.0);
      const crack1 = Math.pow(Math.min(1.0, crack1Raw * 1.45), 0.58);
      const slabStep1 = samplePeriodicAnisoNoise(u1, v1, 2, 4, 2221);

      const u2 = wu * 4.0 - wv * 3.0;
      const v2 = wu * 3.0 + wv * 4.0;
      const crack2Raw = Math.abs(samplePeriodicValueNoise(u2, v2, 4, 2237) * 2.0 - 1.0);
      const crack2 = Math.pow(Math.min(1.0, crack2Raw * 1.55), 0.62);

      // 4) Fine faceted rock grain
      const facetA = 1.0 - Math.abs(samplePeriodicValueNoise(wu, wv, 22, 2267) * 2.0 - 1.0);
      const facetB = samplePeriodicValueNoise(u, v, 44, 2293);

      // 5) Combine into angular fractured height
      const jointMin = Math.min(crack1, crack2 * 0.92 + 0.08);
      const rawH =
        buttress * 0.34 +
        slabStep1 * 0.22 +
        jointMin * 0.28 +
        facetA * 0.11 +
        facetB * 0.05;

      const idx = rowOff + x;
      heightField[idx] = rawH;
      jointField[idx] = jointMin;
      buttressField[idx] = buttress;
      slabField[idx] = slabStep1;
      facetBField[idx] = facetB;
      hSum += rawH;
    }
  }

  const hMean = hSum / count;
  for (let i = 0; i < count; i++) {
    heightField[i] = clamp01(0.5 + (heightField[i] - hMean) * 2.25);
  }

  const rockPackRgba = new Uint8Array(count * 4);
  const rockNormalRgba = new Uint8Array(count * 4);
  const mask = size - 1;
  const isPow2 = (size & mask) === 0;
  const wrapIdx = (idx: number): number =>
    isPow2 ? idx & mask : ((idx % size) + size) % size;
  const normalGain = 3.05;

  for (let y = 0; y < size; y++) {
    const ym1 = wrapIdx(y - 1) * size;
    const y0 = y * size;
    const yp1 = wrapIdx(y + 1) * size;

    for (let x = 0; x < size; x++) {
      const xm1 = wrapIdx(x - 1);
      const xp1 = wrapIdx(x + 1);

      const tl = heightField[ym1 + xm1];
      const t = heightField[ym1 + x];
      const tr = heightField[ym1 + xp1];
      const l = heightField[y0 + xm1];
      const r = heightField[y0 + xp1];
      const bl = heightField[yp1 + xm1];
      const b = heightField[yp1 + x];
      const br = heightField[yp1 + xp1];

      const gx = tr + 2.0 * r + br - (tl + 2.0 * l + bl);
      const gy = bl + 2.0 * b + br - (tl + 2.0 * t + tr);

      let nx = -gx * normalGain;
      let ny = -gy * normalGain;
      let nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = y0 + x;
      const o = idx * 4;
      rockNormalRgba[o] = Math.round(clamp01(nx * 0.5 + 0.5) * 255);
      rockNormalRgba[o + 1] = Math.round(clamp01(ny * 0.5 + 0.5) * 255);
      rockNormalRgba[o + 2] = Math.round(clamp01(nz * 0.5 + 0.5) * 255);
      rockNormalRgba[o + 3] = 255;

      const h = heightField[idx];
      const jointMin = jointField[idx];
      const buttress = buttressField[idx];
      const slabStep1 = slabField[idx];
      const facetB = facetBField[idx];

      // Thin stepped upward-facing micro-ledges only
      const upStep = clamp01((-gy) * 1.35) * clamp01((h - 0.34) * 1.8);
      // Crisp dihedral crevice visibility AO
      const creviceVis = clamp01(0.24 + 0.76 * Math.min(jointMin, 0.35 + buttress * 0.85));
      // Subtle block mineral variation
      const mineral = clamp01(0.5 + (slabStep1 - 0.5) * 0.65 + (facetB - 0.5) * 0.25);

      rockPackRgba[o] = Math.round(h * 255);
      rockPackRgba[o + 1] = Math.round(creviceVis * 255);
      rockPackRgba[o + 2] = Math.round(upStep * 255);
      rockPackRgba[o + 3] = Math.round(mineral * 255);
    }
  }

  return { heightField, rockPackRgba, rockNormalRgba };
}

/**
 * Builds a fresh seamless 512x512 cliff rock packed-mask + Sobel normal DataTexture pair (caller owns disposal).
 */
export function buildCliffRockDetailTextures(
  maxAnisotropy: number = CLIFF_ROCK_ATLAS_TUNING.anisotropy,
  size: number = CLIFF_ROCK_ATLAS_TUNING.textureSize
): CliffRockDetailTexturePair {
  const { rockPackRgba, rockNormalRgba } = synthesizeSeamlessCliffRockBuffers(size);
  const clampedAniso = Math.max(1, Math.min(CLIFF_ROCK_ATLAS_TUNING.anisotropy, maxAnisotropy));

  const rockPackMap = configureDetailDataTexture(
    new THREE.DataTexture(rockPackRgba, size, size, THREE.RGBAFormat, THREE.UnsignedByteType),
    clampedAniso
  );
  const rockNormalMap = configureDetailDataTexture(
    new THREE.DataTexture(rockNormalRgba, size, size, THREE.RGBAFormat, THREE.UnsignedByteType),
    clampedAniso
  );

  return { rockPackMap, rockNormalMap, size };
}

let cachedStartupCliffRockPair: CliffRockDetailTexturePair | null = null;

/**
 * Returns the startup-generated singleton seamless 512x512 cliff rock atlas pair.
 */
export function getOrCreateCliffRockDetailTextures(
  maxAnisotropy: number = CLIFF_ROCK_ATLAS_TUNING.anisotropy
): CliffRockDetailTexturePair {
  if (!cachedStartupCliffRockPair) {
    cachedStartupCliffRockPair = buildCliffRockDetailTextures(maxAnisotropy);
  } else {
    const targetAniso = Math.max(1, Math.min(CLIFF_ROCK_ATLAS_TUNING.anisotropy, maxAnisotropy));
    if (cachedStartupCliffRockPair.rockPackMap.anisotropy !== targetAniso) {
      cachedStartupCliffRockPair.rockPackMap.anisotropy = targetAniso;
      cachedStartupCliffRockPair.rockNormalMap.anisotropy = targetAniso;
      cachedStartupCliffRockPair.rockPackMap.needsUpdate = true;
      cachedStartupCliffRockPair.rockNormalMap.needsUpdate = true;
    }
  }
  return cachedStartupCliffRockPair;
}
