/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Deterministic worker-side ecological foliage & boulder scatter for World Engine V2.
 *
 * Strictly consumes the chunk's `splatRgba`, `controlRg`, and carved heightfield
 * (`padHeights`) to emit zero-copy packed `Float32Array` buffers (`[x, y, z, scale, rotY, colorTint]`)
 * for LOD 0 and LOD 1 chunks.
 *
 * Ecological rules enforced:
 *  - Asset-free water & road: hard-reject if `waterMask > 0.02`, `roadMask > 0.85`,
 *    `urban > 0.55`, or `slope > 42 deg`.
 *  - Busy roadside band: when `roadMask` is in `[0.18, 0.75]`, boost shrub/bush/wildflower
 *    probability by `2.5x` for strong peripheral speed cues.
 *  - Open farmland rule: when `splat.b` (farmland) `> 0.60`, clear interior trees completely
 *    (`0` probability); allow hedgerow/bush lines ONLY along sharp `splat.b` boundary gradients,
 *    plus an ultra-sparse (`0.002` per chunk) placement slot for a simple farmhouse/tractor prop.
 *  - Rainfall / aridity cutoff: as `biomeAridity` rises from `0.0` (wet Flanders/Alps) toward
 *    `1.0` (arid Spain/Colorado), smoothly shift weights from broadleaf/conifer trees to low
 *    scrub bushes and roadside boulders.
 */

import {
  CONTROL_TEXTURE_SIZE,
  createEmptyChunkFoliageBuffers,
  SPLAT_TEXTURE_SIZE,
  type ChunkFoliageBuffers,
  type ChunkLod,
} from './terrainTypes.ts';

export interface ScatterChunkFoliageParams {
  lod: ChunkLod;
  minX: number;
  minZ: number;
  sizeM: number;
  segments: number;
  /** Padded `(segments + 3) x (segments + 3)` carved elevation grid (local Y meters). */
  padHeights: Float32Array;
  /** Reference elevation (m ASL) so conifer vs. broadleaf responds to real altitude. */
  baseElevationM: number;
  /** Normalized `256*256*4` RGBA biome splat buffer (R=grass, G=forest, B=farmland, A=urban). */
  splatRgba: Uint8Array;
  /** `256*256*2` RG control buffer (R=roadbed mask, G=water mask). */
  controlRg: Uint8Array;
  /** Regional biome aridity (`0` = wet/lush, `1` = arid/scrub). */
  biomeAridity: number;
  /** Preset density multiplier (`~0.35..1.15`). */
  densityScale: number;
  /** Optional deterministic chunk seed offset (defaults to 0). */
  seedOffset?: number;
}

const MAX_SLOPE_DEG = 42.0;
const COS_MAX_SLOPE = Math.cos((MAX_SLOPE_DEG * Math.PI) / 180);
const WATER_REJECT_THRESHOLD = 0.02;
const ROAD_REJECT_THRESHOLD = 0.85;
const TREE_ROAD_REJECT_THRESHOLD = 0.72;
const URBAN_REJECT_THRESHOLD = 0.55;
const OPEN_FARMLAND_THRESHOLD = 0.6;
const FARMLAND_BORDER_GRADIENT_THRESHOLD = 0.16;
const FARM_PROP_CHUNK_PROBABILITY = 0.002;
const ROADSIDE_BAND_MIN = 0.18;
const ROADSIDE_BAND_MAX = 0.75;
const ROADSIDE_SHRUB_BOOST = 2.5;
const TWO_PI = Math.PI * 2;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function hash2D(ix: number, iz: number, salt: number): number {
  let h = (Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul(salt | 0, 1442695041)) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 1274126177) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function valueNoise2D(wx: number, wz: number, freq: number, salt: number): number {
  const x = wx * freq;
  const z = wz * freq;
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const fx = x - x0;
  const fz = z - z0;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);

  const n00 = hash2D(x0, z0, salt);
  const n10 = hash2D(x0 + 1, z0, salt);
  const n01 = hash2D(x0, z0 + 1, salt);
  const n11 = hash2D(x0 + 1, z0 + 1, salt);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sz;
}

interface SplatSample {
  grass: number;
  forest: number;
  farmland: number;
  urban: number;
  farmGrad: number;
}

function sampleSplatAndFarmGrad(splatRgba: Uint8Array, u: number, v: number): SplatSample {
  const res = SPLAT_TEXTURE_SIZE;
  const px = clamp(Math.floor(u * res), 0, res - 1);
  const pz = clamp(Math.floor(v * res), 0, res - 1);
  const o = (pz * res + px) * 4;

  const r = splatRgba[o];
  const g = splatRgba[o + 1];
  const b = splatRgba[o + 2];
  const a = splatRgba[o + 3];
  const sum = r + g + b + a;
  const inv = sum > 0 ? 1 / sum : 1 / 255;

  // Estimate farmland boundary gradient across a 2-texel stencil (~4m on LOD 0)
  const pxL = Math.max(0, px - 2);
  const pxR = Math.min(res - 1, px + 2);
  const pzU = Math.max(0, pz - 2);
  const pzD = Math.min(res - 1, pz + 2);
  const bL = splatRgba[(pz * res + pxL) * 4 + 2] / 255;
  const bR = splatRgba[(pz * res + pxR) * 4 + 2] / 255;
  const bU = splatRgba[(pzU * res + px) * 4 + 2] / 255;
  const bD = splatRgba[(pzD * res + px) * 4 + 2] / 255;
  const farmGrad = Math.hypot(bR - bL, bD - bU);

  return {
    grass: r * inv,
    forest: g * inv,
    farmland: b * inv,
    urban: a * inv,
    farmGrad,
  };
}

interface ControlSample {
  roadMask: number;
  waterMask: number;
  /** Maximum water mask across a 1-texel safety halo so trunks/canopies never overhang water. */
  waterHaloMax: number;
  /** Maximum road mask across a 1-texel safety halo so wide tree trunks stay off asphalt. */
  roadHaloMax: number;
}

function sampleControlWithHalo(controlRg: Uint8Array, u: number, v: number): ControlSample {
  const res = CONTROL_TEXTURE_SIZE;
  const fx = clamp(u, 0, 1) * (res - 1);
  const fz = clamp(v, 0, 1) * (res - 1);
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(res - 1, x0 + 1);
  const z1 = Math.min(res - 1, z0 + 1);
  const tx = fx - x0;
  const tz = fz - z0;

  const i00 = (z0 * res + x0) * 2;
  const i10 = (z0 * res + x1) * 2;
  const i01 = (z1 * res + x0) * 2;
  const i11 = (z1 * res + x1) * 2;

  const rTop = controlRg[i00] + (controlRg[i10] - controlRg[i00]) * tx;
  const rBot = controlRg[i01] + (controlRg[i11] - controlRg[i01]) * tx;
  const roadMask = (rTop + (rBot - rTop) * tz) / 255;

  const wTop = controlRg[i00 + 1] + (controlRg[i10 + 1] - controlRg[i00 + 1]) * tx;
  const wBot = controlRg[i01 + 1] + (controlRg[i11 + 1] - controlRg[i01 + 1]) * tx;
  const waterMask = (wTop + (wBot - wTop) * tz) / 255;

  // 1-texel safety halo prevents edge-straddling trees/bushes from encroaching on rivers or tarmac
  const px = Math.round(fx);
  const pz = Math.round(fz);
  const pxL = Math.max(0, px - 1);
  const pxR = Math.min(res - 1, px + 1);
  const pzU = Math.max(0, pz - 1);
  const pzD = Math.min(res - 1, pz + 1);

  const wCenter = controlRg[(pz * res + px) * 2 + 1];
  const wL = controlRg[(pz * res + pxL) * 2 + 1];
  const wR = controlRg[(pz * res + pxR) * 2 + 1];
  const wU = controlRg[(pzU * res + px) * 2 + 1];
  const wD = controlRg[(pzD * res + px) * 2 + 1];
  const waterHaloMax = Math.max(waterMask, Math.max(wCenter, wL, wR, wU, wD) / 255);

  const rCenter = controlRg[(pz * res + px) * 2];
  const rL = controlRg[(pz * res + pxL) * 2];
  const rR = controlRg[(pz * res + pxR) * 2];
  const rU = controlRg[(pzU * res + px) * 2];
  const rD = controlRg[(pzD * res + px) * 2];
  const roadHaloMax = Math.max(roadMask, Math.max(rCenter, rL, rR, rU, rD) / 255);

  return { roadMask, waterMask, waterHaloMax, roadHaloMax };
}

function sampleHeightAndSlopeCos(
  padHeights: Float32Array,
  segments: number,
  sizeM: number,
  u: number,
  v: number
): { y: number; cosSlope: number } {
  const padDim = segments + 3;
  const cellM = sizeM / segments;
  const gx = clamp(u, 0, 1) * segments + 1;
  const gz = clamp(v, 0, 1) * segments + 1;
  const x0 = Math.floor(gx);
  const z0 = Math.floor(gz);
  const x1 = Math.min(padDim - 1, x0 + 1);
  const z1 = Math.min(padDim - 1, z0 + 1);
  const tx = gx - x0;
  const tz = gz - z0;

  const h00 = padHeights[z0 * padDim + x0];
  const h10 = padHeights[z0 * padDim + x1];
  const h01 = padHeights[z1 * padDim + x0];
  const h11 = padHeights[z1 * padDim + x1];
  const y = h00 + (h10 - h00) * tx + (h01 + (h11 - h01) * tx - (h00 + (h10 - h00) * tx)) * tz;

  // Central-difference slope at nearest interior grid node
  const cx = clamp(Math.round(gx), 1, segments + 1);
  const cz = clamp(Math.round(gz), 1, segments + 1);
  const dhdx = (padHeights[cz * padDim + (cx + 1)] - padHeights[cz * padDim + (cx - 1)]) / (2 * cellM);
  const dhdz = (padHeights[(cz + 1) * padDim + cx] - padHeights[(cz - 1) * padDim + cx]) / (2 * cellM);
  const cosSlope = 1 / Math.hypot(dhdx, 1, dhdz);

  return { y, cosSlope };
}

/**
 * Generates deterministic, ecologically-valid foliage and boulder instance arrays for a chunk.
 * Runs in the Web Worker with zero Three.js/DOM dependencies.
 */
export function scatterChunkFoliage(params: ScatterChunkFoliageParams): ChunkFoliageBuffers {
  const {
    lod,
    minX,
    minZ,
    sizeM,
    segments,
    padHeights,
    baseElevationM,
    splatRgba,
    controlRg,
  } = params;

  if (lod === 2 || sizeM <= 0) {
    return createEmptyChunkFoliageBuffers();
  }

  const aridity = clamp(
    Number.isFinite(params.biomeAridity) ? params.biomeAridity : 0.25,
    0,
    1
  );
  const densityScale = clamp(
    Number.isFinite(params.densityScale) ? params.densityScale : 1.0,
    0.2,
    1.5
  );
  const seedOffset = params.seedOffset ?? 0;

  // Aridity-driven ecological shift (wet Flanders/Alps -> arid Spain/Colorado)
  const treeAridityFactor = clamp(1.0 - aridity * 0.88, 0.08, 1.0);
  const scrubAridityFactor = 0.72 + aridity * 1.15;
  const rockAridityFactor = 0.32 + aridity * 1.9;

  // LOD 0: dense hero forests, busy roadside shrubs, boulders
  // LOD 1: sparser distant forest trees for crossed-quad billboards + large arid outcrops
  const gridStepM = lod === 0 ? 10.5 : 24.0;
  const maxBroadleaf = lod === 0 ? Math.round(750 * densityScale) : Math.round(420 * densityScale);
  const maxConifer = lod === 0 ? Math.round(750 * densityScale) : Math.round(420 * densityScale);
  const maxShrub = lod === 0 ? Math.round(680 * densityScale) : 0;
  const maxRock = lod === 0 ? Math.round(240 * densityScale) : Math.round(60 * densityScale);

  const broadleaf: number[] = [];
  const conifer: number[] = [];
  const shrub: number[] = [];
  const rock: number[] = [];
  const farmProp: number[] = [];

  const minCellX = Math.floor(minX / gridStepM);
  const maxCellX = Math.floor((minX + sizeM) / gridStepM);
  const minCellZ = Math.floor(minZ / gridStepM);
  const maxCellZ = Math.floor((minZ + sizeM) / gridStepM);

  // Track best open-farmland spot for the ultra-sparse 0.002/chunk farmhouse/tractor prop
  let farmPropCandidateX = 0;
  let farmPropCandidateY = 0;
  let farmPropCandidateZ = 0;
  let hasFarmPropCandidate = false;

  const pushInstance = (
    target: number[],
    cap: number,
    x: number,
    y: number,
    z: number,
    scale: number,
    rotY: number,
    colorTint: number
  ): boolean => {
    if (target.length / 6 >= cap) return false;
    target.push(x, y, z, scale, rotY, colorTint);
    return true;
  };

  for (let cz = minCellZ; cz <= maxCellZ; cz++) {
    for (let cx = minCellX; cx <= maxCellX; cx++) {
      const jx = 0.14 + hash2D(cx, cz, 11 + seedOffset) * 0.72;
      const jz = 0.14 + hash2D(cx, cz, 23 + seedOffset) * 0.72;
      const wx = (cx + jx) * gridStepM;
      const wz = (cz + jz) * gridStepM;

      if (wx < minX || wx >= minX + sizeM || wz < minZ || wz >= minZ + sizeM) {
        continue;
      }

      const u = (wx - minX) / sizeM;
      const v = (wz - minZ) / sizeM;

      const ctrl = sampleControlWithHalo(controlRg, u, v);
      // Hard Rule 1: Asset-free water & road
      if (ctrl.waterMask > WATER_REJECT_THRESHOLD || ctrl.waterHaloMax > WATER_REJECT_THRESHOLD) {
        continue;
      }
      if (ctrl.roadMask > ROAD_REJECT_THRESHOLD) {
        continue;
      }

      const splat = sampleSplatAndFarmGrad(splatRgba, u, v);
      if (splat.urban > URBAN_REJECT_THRESHOLD) {
        continue;
      }

      const { y, cosSlope } = sampleHeightAndSlopeCos(padHeights, segments, sizeM, u, v);
      if (!Number.isFinite(y) || cosSlope < COS_MAX_SLOPE) {
        continue;
      }

      const isOpenFarmland = splat.farmland > OPEN_FARMLAND_THRESHOLD;
      const isFarmlandBorder = isOpenFarmland && splat.farmGrad >= FARMLAND_BORDER_GRADIENT_THRESHOLD;
      const isRoadsideBand =
        ctrl.roadMask >= ROADSIDE_BAND_MIN && ctrl.roadMask <= ROADSIDE_BAND_MAX;

      // Record a flat, dry, non-road interior farmland candidate for the ultra-sparse farm prop
      if (
        lod === 0 &&
        !hasFarmPropCandidate &&
        isOpenFarmland &&
        splat.farmland > 0.75 &&
        ctrl.roadMask < 0.12 &&
        cosSlope > 0.985
      ) {
        farmPropCandidateX = wx;
        farmPropCandidateY = y;
        farmPropCandidateZ = wz;
        hasFarmPropCandidate = true;
      }

      const roll = hash2D(cx, cz, 37 + seedOffset);
      const scaleRoll = hash2D(cx, cz, 53 + seedOffset);
      const rotRoll = hash2D(cx, cz, 71 + seedOffset);
      const tintRoll = hash2D(cx, cz, 89 + seedOffset);

      // Compute biome-driven probabilities
      let treeProb = 0;
      let shrubProb = 0;
      let rockProb = 0;

      if (isOpenFarmland) {
        // Hard Rule 3: Open farmland clears interior trees completely (0 probability)
        treeProb = 0;
        // Allow hedgerow/bush lines ONLY along sharp farmland boundary gradients
        shrubProb = isFarmlandBorder ? 0.42 * densityScale : 0;
        rockProb = 0;
      } else {
        // Forest + meadow/grassland tree probability modulated by aridity & coherent grove patches
        const groveNoise = valueNoise2D(wx, wz, 0.0085, 131);
        const meadowGrove = groveNoise > 0.62 ? (groveNoise - 0.62) / 0.38 : 0;
        const rawTreeBase =
          splat.forest * (lod === 0 ? 0.72 : 0.62) +
          splat.grass * (lod === 0 ? 0.045 + meadowGrove * 0.24 : 0.035 + meadowGrove * 0.18);
        treeProb = rawTreeBase * treeAridityFactor * densityScale;

        // Keep wide tree trunks safely back from immediate road asphalt edge
        if (ctrl.roadMask > TREE_ROAD_REJECT_THRESHOLD || ctrl.roadHaloMax > ROAD_REJECT_THRESHOLD) {
          treeProb = 0;
        }

        // Base shrub/bush probability
        const rawShrubBase =
          splat.forest * 0.18 +
          splat.grass * (0.095 + aridity * 0.12) +
          splat.farmland * 0.04;
        shrubProb = rawShrubBase * scrubAridityFactor * densityScale;

        // Hard Rule 2: Busy roadside band boosts shrub/bush/wildflower probability by 2.5x
        if (isRoadsideBand) {
          shrubProb = Math.min(0.88, shrubProb * ROADSIDE_SHRUB_BOOST + 0.16 * densityScale);
        }

        // Boulders favor steeper slopes (> 15 deg), rocky cuts, and arid biomes
        const slopeSteepness = clamp((1.0 - cosSlope) / (1.0 - COS_MAX_SLOPE), 0, 1);
        const rawRockBase =
          (0.012 + slopeSteepness * 0.24) * rockAridityFactor +
          (isRoadsideBand ? 0.025 * (0.5 + aridity) : 0);
        rockProb = rawRockBase * densityScale;
      }

      // Normalize combined probability so archetypes never exceed 1.0
      const totalProb = treeProb + shrubProb + rockProb;
      const probScale = totalProb > 0.94 ? 0.94 / totalProb : 1.0;
      const pTree = treeProb * probScale;
      const pShrub = shrubProb * probScale;
      const pRock = rockProb * probScale;

      if (roll < pTree) {
        // Choose conifer vs broadleaf from altitude + aridity + coherent species patch noise
        const worldElevM = baseElevationM + y;
        const altConiferBias = clamp((worldElevM - 550) / 950, 0, 0.72);
        const speciesNoise = valueNoise2D(wx, wz, 0.005, 197);
        const coniferThreshold = clamp(0.24 + altConiferBias - aridity * 0.14, 0.12, 0.85);
        const isConifer = speciesNoise < coniferThreshold;

        const scale = (0.78 + scaleRoll * 0.56) * (1.0 - aridity * 0.18);
        const rotY = rotRoll * TWO_PI;
        if (isConifer) {
          pushInstance(conifer, maxConifer, wx, y - 0.14, wz, scale, rotY, tintRoll);
        } else {
          pushInstance(broadleaf, maxBroadleaf, wx, y - 0.14, wz, scale, rotY, tintRoll);
        }
      } else if (lod === 0 && roll < pTree + pShrub) {
        const roadsideBoostScale = isRoadsideBand ? 0.82 + scaleRoll * 0.55 : 0.72 + scaleRoll * 0.52;
        // Encode slight wildflower tint richness in upper range [0.55..1.0] for roadside shrubs
        const tint = isRoadsideBand ? 0.45 + tintRoll * 0.55 : tintRoll * 0.65;
        pushInstance(
          shrub,
          maxShrub,
          wx,
          y - 0.08,
          wz,
          roadsideBoostScale,
          rotRoll * TWO_PI,
          tint
        );
      } else if (roll < pTree + pShrub + pRock) {
        const rockScale = (0.55 + scaleRoll * 0.95) * (lod === 1 ? 1.4 : 1.0);
        pushInstance(rock, maxRock, wx, y - 0.18, wz, rockScale, rotRoll * TWO_PI, tintRoll);
      }

      // Extra roadside micro-cluster pass on LOD 0 so the [0.18..0.75] verge band feels rich & fast
      if (lod === 0 && isRoadsideBand && !isOpenFarmland && shrub.length / 6 < maxShrub) {
        const extraProb = Math.min(0.76, 0.28 * ROADSIDE_SHRUB_BOOST * scrubAridityFactor * densityScale);
        for (let k = 0; k < 2; k++) {
          if (shrub.length / 6 >= maxShrub) break;
          const kSalt = k * 79;
          const subRoll = hash2D(cx, cz, 211 + kSalt + seedOffset);
          if (subRoll >= extraProb) continue;
          const sx = (cx + 0.08 + hash2D(cx, cz, 223 + kSalt + seedOffset) * 0.84) * gridStepM;
          const sz = (cz + 0.08 + hash2D(cx, cz, 239 + kSalt + seedOffset) * 0.84) * gridStepM;
          if (sx < minX || sx >= minX + sizeM || sz < minZ || sz >= minZ + sizeM) continue;
          const su = (sx - minX) / sizeM;
          const sv = (sz - minZ) / sizeM;
          const sCtrl = sampleControlWithHalo(controlRg, su, sv);
          if (
            sCtrl.waterMask <= WATER_REJECT_THRESHOLD &&
            sCtrl.waterHaloMax <= WATER_REJECT_THRESHOLD &&
            sCtrl.roadMask >= ROADSIDE_BAND_MIN &&
            sCtrl.roadMask <= ROADSIDE_BAND_MAX
          ) {
            const sSplat = sampleSplatAndFarmGrad(splatRgba, su, sv);
            if (sSplat.urban <= URBAN_REJECT_THRESHOLD && sSplat.farmland <= OPEN_FARMLAND_THRESHOLD) {
              const sElev = sampleHeightAndSlopeCos(padHeights, segments, sizeM, su, sv);
              if (Number.isFinite(sElev.y) && sElev.cosSlope >= COS_MAX_SLOPE) {
                const sScale = 0.68 + hash2D(cx, cz, 251 + kSalt + seedOffset) * 0.58;
                const sRot = hash2D(cx, cz, 263 + kSalt + seedOffset) * TWO_PI;
                const sTint = 0.5 + hash2D(cx, cz, 277 + kSalt + seedOffset) * 0.5;
                pushInstance(shrub, maxShrub, sx, sElev.y - 0.08, sz, sScale, sRot, sTint);
              }
            }
          }
        }
      }
    }
  }

  // Ultra-sparse (0.002 per chunk) farmhouse/tractor prop placement on open farmland
  if (lod === 0 && hasFarmPropCandidate) {
    const chunkCellX = Math.round(minX / sizeM);
    const chunkCellZ = Math.round(minZ / sizeM);
    const farmRoll = hash2D(chunkCellX, chunkCellZ, 997 + seedOffset);
    if (farmRoll < FARM_PROP_CHUNK_PROBABILITY) {
      const farmRot = hash2D(chunkCellX, chunkCellZ, 1009 + seedOffset) * TWO_PI;
      const farmScale = 0.9 + hash2D(chunkCellX, chunkCellZ, 1013 + seedOffset) * 0.25;
      const farmTint = hash2D(chunkCellX, chunkCellZ, 1021 + seedOffset);
      farmProp.push(
        farmPropCandidateX,
        farmPropCandidateY - 0.12,
        farmPropCandidateZ,
        farmScale,
        farmRot,
        farmTint
      );
    }
  }

  return {
    broadleaf: new Float32Array(broadleaf),
    conifer: new Float32Array(conifer),
    shrub: new Float32Array(shrub),
    rock: new Float32Array(rock),
    farmProp: new Float32Array(farmProp),
  };
}
