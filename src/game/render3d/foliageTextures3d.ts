/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';

export type FoliageTextureFamily =
  | 'eucalyptus'
  | 'broadleaf'
  | 'conifer'
  | 'mediterranean'
  | 'shrub';

export const FOLIAGE_ATLAS_SIZE = 256;
export const GRASS_TUFT_TEX_SIZE = 256;

const cachedFoliagePixels = new Map<FoliageTextureFamily, Uint8Array>();
let cachedGrassPixels: Uint8Array | null = null;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function seededRand(seed: number, salt: number): number {
  let x = (seed ^ Math.imul(salt + 1, 0x9e3779b1)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35) >>> 0;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Stamps a smooth-edged botanical leaf / leaflet / needle into an RGBA pixel buffer
 * with subtle midrib shading and alpha anti-aliasing.
 */
function stampLeaf(
  data: Uint8Array,
  size: number,
  cx: number,
  cy: number,
  lengthPx: number,
  widthPx: number,
  angleRad: number,
  curveAmt: number,
  baseR: number,
  baseG: number,
  baseB: number,
  pointyPower = 0.72
): void {
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const pad = Math.ceil(Math.max(lengthPx, widthPx) + Math.abs(curveAmt) + 3);
  const minX = Math.max(0, Math.floor(cx - pad));
  const maxX = Math.min(size - 1, Math.ceil(cx + pad));
  const minY = Math.max(0, Math.floor(cy - pad));
  const maxY = Math.min(size - 1, Math.ceil(cy + pad));
  const invHalfL = 1 / Math.max(1, lengthPx * 0.5);
  const invHalfW = 1 / Math.max(1, widthPx * 0.5);

  for (let py = minY; py <= maxY; py++) {
    const dy = py - cy;
    for (let px = minX; px <= maxX; px++) {
      const dx = px - cx;
      // Project into local leaf space: u along length [-1..1], v across width [-1..1]
      const along = dx * cosA + dy * sinA;
      const across = -dx * sinA + dy * cosA;
      const u = along * invHalfL;
      if (u < -1.04 || u > 1.04) continue;

      const uClamped = clamp(u, -1, 1);
      const bend = curveAmt * (uClamped * uClamped - 0.35);
      // Leaf profile widens gently past base and tapers cleanly to tip
      const profile = Math.pow(Math.max(0, 1 - uClamped * uClamped), pointyPower);
      const v = (across - bend) * invHalfW;
      const absV = Math.abs(v);
      const edgeDist = profile - absV;
      if (edgeDist <= -0.18) continue;

      const alpha = smoothstep(-0.14, 0.14, edgeDist);
      if (alpha <= 0.01) continue;

      // Natural midrib highlight + sunlit tip gradient
      const ribShade = 1.0 - Math.exp(-absV * 4.5) * 0.08 + (1.0 - absV) * 0.06;
      const tipLight = 0.91 + (uClamped * 0.5 + 0.5) * 0.15;
      const shade = ribShade * tipLight;

      const r = clampByte(baseR * shade);
      const g = clampByte(baseG * shade);
      const b = clampByte(baseB * shade);

      const idx = (py * size + px) * 4;
      const prevA = data[idx + 3] / 255;
      // Painter's over composite preserving crisp high-alpha leaf fronts
      const outA = alpha + prevA * (1 - alpha);
      if (outA > 1e-4) {
        const wNew = alpha / outA;
        const wOld = 1 - wNew;
        data[idx] = clampByte(r * wNew + data[idx] * wOld);
        data[idx + 1] = clampByte(g * wNew + data[idx + 1] * wOld);
        data[idx + 2] = clampByte(b * wNew + data[idx + 2] * wOld);
        data[idx + 3] = clampByte(Math.max(prevA, alpha) * 255);
      }
    }
  }
}

/**
 * Stamps a slender woody twig segment beneath leaves so airy canopies show authentic fine branching.
 */
function stampTwig(
  data: Uint8Array,
  size: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  halfWidthPx: number,
  r: number,
  g: number,
  b: number
): void {
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - halfWidthPx - 2));
  const maxX = Math.min(size - 1, Math.ceil(Math.max(x0, x1) + halfWidthPx + 2));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - halfWidthPx - 2));
  const maxY = Math.min(size - 1, Math.ceil(Math.max(y0, y1) + halfWidthPx + 2));
  const vx = x1 - x0;
  const vy = y1 - y0;
  const lenSq = Math.max(1e-4, vx * vx + vy * vy);

  for (let py = minY; py <= maxY; py++) {
    for (let px = minX; px <= maxX; px++) {
      const t = clamp(((px - x0) * vx + (py - y0) * vy) / lenSq, 0, 1);
      const projX = x0 + vx * t;
      const projY = y0 + vy * t;
      const dist = Math.hypot(px - projX, py - projY);
      const localR = halfWidthPx * (1.0 - t * 0.45);
      const alpha = 1.0 - smoothstep(localR - 0.6, localR + 0.8, dist);
      if (alpha <= 0.01) continue;

      const idx = (py * size + px) * 4;
      const prevA = data[idx + 3] / 255;
      const outA = alpha + prevA * (1 - alpha);
      if (outA > 1e-4) {
        const wNew = alpha / outA;
        const wOld = 1 - wNew;
        data[idx] = clampByte(r * wNew + data[idx] * wOld);
        data[idx + 1] = clampByte(g * wNew + data[idx + 1] * wOld);
        data[idx + 2] = clampByte(b * wNew + data[idx + 2] * wOld);
        data[idx + 3] = clampByte(Math.max(prevA, alpha) * 255);
      }
    }
  }
}

/**
 * Dilates RGB colors outward into transparent texels so bilinear filtering & mipmaps
 * never bleed black fringes around alpha-cutout foliage silhouettes.
 */
function bleedOpaqueRgbIntoTransparentPixels(data: Uint8Array, size: number, passes = 4): void {
  const scratch = new Uint8Array(data.length);
  for (let pass = 0; pass < passes; pass++) {
    scratch.set(data);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        if (scratch[idx + 3] > 24) continue;
        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let count = 0;
        for (let oy = -1; oy <= 1; oy++) {
          const ny = y + oy;
          if (ny < 0 || ny >= size) continue;
          for (let ox = -1; ox <= 1; ox++) {
            const nx = x + ox;
            if (nx < 0 || nx >= size) continue;
            const nIdx = (ny * size + nx) * 4;
            if (scratch[nIdx + 3] > 24 || (pass > 0 && (scratch[nIdx] | scratch[nIdx + 1] | scratch[nIdx + 2]) > 0)) {
              sumR += scratch[nIdx];
              sumG += scratch[nIdx + 1];
              sumB += scratch[nIdx + 2];
              count++;
            }
          }
        }
        if (count > 0) {
          data[idx] = Math.round(sumR / count);
          data[idx + 1] = Math.round(sumG / count);
          data[idx + 2] = Math.round(sumB / count);
        }
      }
    }
  }

  // Backfill any far transparent background texels with the atlas average opaque color
  // so deep mipmap levels (4x4, 2x2, 1x1) stay bright and never bleed black fringes.
  let avgR = 0;
  let avgG = 0;
  let avgB = 0;
  let opaqueN = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] > 24) {
      avgR += data[i];
      avgG += data[i + 1];
      avgB += data[i + 2];
      opaqueN++;
    }
  }
  if (opaqueN > 0) {
    const fillR = Math.round(avgR / opaqueN);
    const fillG = Math.round(avgG / opaqueN);
    const fillB = Math.round(avgB / opaqueN);
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] <= 24 && (data[i] | data[i + 1] | data[i + 2]) === 0) {
        data[i] = fillR;
        data[i + 1] = fillG;
        data[i + 2] = fillB;
      }
    }
  }
}

function bakeFoliagePixels(family: FoliageTextureFamily): Uint8Array {
  const existing = cachedFoliagePixels.get(family);
  if (existing) return existing;

  const size = FOLIAGE_ATLAS_SIZE;
  const data = new Uint8Array(size * size * 4);
  const cx = size * 0.5;
  const cy = size * 0.5;

  if (family === 'eucalyptus') {
    // Open, feathery drooping Australian Gum / Eucalyptus sprays:
    // Pale silvery twigs radiating into pendulous narrow sickle-shaped lanceolate leaves with sky gaps.
    const seed = 4109;
    const branchCount = 7;
    const branchEnds: Array<{ x: number; y: number; ang: number }> = [];

    for (let b = 0; b < branchCount; b++) {
      const a = (b / branchCount) * Math.PI * 2 + (seededRand(seed, b * 11 + 1) - 0.5) * 0.42;
      const r = size * (0.20 + seededRand(seed, b * 11 + 2) * 0.16);
      const ex = cx + Math.cos(a) * r;
      const ey = cy + Math.sin(a) * r * 0.92;
      stampTwig(data, size, cx, cy, ex, ey, 2.2, 198, 190, 174);
      branchEnds.push({ x: ex, y: ey, ang: a });
      // Secondary fork
      const forkAng = a + (seededRand(seed, b * 11 + 3) < 0.5 ? -0.58 : 0.58);
      const fr = r * 0.58;
      const fx = ex + Math.cos(forkAng) * fr;
      const fy = ey + Math.sin(forkAng) * fr;
      stampTwig(data, size, ex, ey, fx, fy, 1.4, 192, 184, 168);
      branchEnds.push({ x: fx, y: fy, ang: forkAng });
    }

    // Pendulous sickle-shaped eucalyptus leaves clustered around branch tips (high-key neutral-sage)
    for (let i = 0; i < 195; i++) {
      const salt = i * 17 + 101;
      const host = branchEnds[i % branchEnds.length];
      const jitterRad = (seededRand(seed, salt + 1) * 0.16 + 0.02) * size;
      const jitterAng = seededRand(seed, salt + 2) * Math.PI * 2;
      const lx = clamp(host.x + Math.cos(jitterAng) * jitterRad, 18, size - 18);
      const ly = clamp(host.y + Math.sin(jitterAng) * jitterRad, 18, size - 18);
      // Keep an organic soft radial crown envelope so card edges never clip squarely
      if (Math.hypot(lx - cx, ly - cy) > size * 0.44) continue;

      // Drooping orientation biased downward (+Y in texture top-down space -> V=0 bottom in DataTexture, so -Y is downward)
      const droopAngle =
        -Math.PI * 0.5 + (seededRand(seed, salt + 3) - 0.5) * 1.45 + Math.cos(host.ang) * 0.35;
      const len = 24 + seededRand(seed, salt + 4) * 20;
      const wid = 5.5 + seededRand(seed, salt + 5) * 4.2;
      const curve = (seededRand(seed, salt + 6) - 0.5) * 10.5;
      const shade = 0.72 + seededRand(seed, salt + 7) * 0.28;
      const sunlit = ly > cy ? 1.04 : 0.94;
      stampLeaf(
        data,
        size,
        lx,
        ly,
        len,
        wid,
        droopAngle,
        curve,
        214 * shade * sunlit,
        228 * shade * sunlit,
        208 * shade * sunlit,
        0.58
      );
    }
  } else if (family === 'conifer') {
    // Feathered pine/spruce needle boughs radiating from central branch spines
    const seed = 5233;
    const boughs = 9;
    for (let b = 0; b < boughs; b++) {
      const ang = (b / boughs) * Math.PI * 2 + (seededRand(seed, b * 13 + 1) - 0.5) * 0.28;
      const reach = size * (0.28 + seededRand(seed, b * 13 + 2) * 0.14);
      const ex = cx + Math.cos(ang) * reach;
      const ey = cy + Math.sin(ang) * reach;
      stampTwig(data, size, cx, cy, ex, ey, 2.0, 146, 126, 108);

      // Dense fine needle pairs radiating along each bough
      const needles = 30;
      for (let n = 0; n < needles; n++) {
        const t = 0.14 + (n / needles) * 0.86;
        const bx = cx + (ex - cx) * t;
        const by = cy + (ey - cy) * t;
        const side = n % 2 === 0 ? 1 : -1;
        const nAng = ang + side * (0.48 + seededRand(seed, b * 100 + n * 7 + 1) * 0.55);
        const nLen = (16 + seededRand(seed, b * 100 + n * 7 + 2) * 16) * (1.1 - t * 0.35);
        const nWid = 3.8 + seededRand(seed, b * 100 + n * 7 + 3) * 2.4;
        const shade = 0.66 + t * 0.22 + seededRand(seed, b * 100 + n * 7 + 4) * 0.16;
        stampLeaf(
          data,
          size,
          bx + Math.cos(nAng) * nLen * 0.32,
          by + Math.sin(nAng) * nLen * 0.32,
          nLen,
          nWid,
          nAng,
          side * 2.2,
          208 * shade,
          228 * shade,
          206 * shade,
          0.45
        );
      }
    }
  } else if (family === 'mediterranean') {
    // Airy tufted umbrella-pine / olive / cypress sprigs
    const seed = 6311;
    for (let t = 0; t < 8; t++) {
      const a = (t / 8) * Math.PI * 2 + seededRand(seed, t * 9 + 1) * 0.35;
      const r = size * (0.18 + seededRand(seed, t * 9 + 2) * 0.17);
      stampTwig(data, size, cx, cy, cx + Math.cos(a) * r, cy + Math.sin(a) * r, 1.8, 166, 152, 132);
    }
    for (let i = 0; i < 210; i++) {
      const salt = i * 19 + 31;
      const r = Math.sqrt(seededRand(seed, salt + 1)) * size * 0.42;
      const a = seededRand(seed, salt + 2) * Math.PI * 2;
      const lx = cx + Math.cos(a) * r;
      const ly = cy + Math.sin(a) * r;
      const ang = a + (seededRand(seed, salt + 3) - 0.5) * 1.1;
      const len = 18 + seededRand(seed, salt + 4) * 14;
      const wid = 7.5 + seededRand(seed, salt + 5) * 4.5;
      const shade = 0.70 + (r / (size * 0.42)) * 0.14 + seededRand(seed, salt + 6) * 0.18;
      stampLeaf(
        data,
        size,
        lx,
        ly,
        len,
        wid,
        ang,
        (seededRand(seed, salt + 7) - 0.5) * 4.5,
        216 * shade,
        228 * shade,
        204 * shade,
        0.68
      );
    }
  } else if (family === 'shrub') {
    // Dense creekside native bush / wattle / hedgerow leaflets with bright outer tips
    const seed = 7417;
    for (let i = 0; i < 240; i++) {
      const salt = i * 13 + 73;
      const r = Math.sqrt(seededRand(seed, salt + 1)) * size * 0.43;
      const a = seededRand(seed, salt + 2) * Math.PI * 2;
      const lx = cx + Math.cos(a) * r;
      const ly = cy + Math.sin(a) * r;
      const ang = a + (seededRand(seed, salt + 3) - 0.5) * 1.3;
      const len = 14 + seededRand(seed, salt + 4) * 13;
      const wid = 7.0 + seededRand(seed, salt + 5) * 5.2;
      const topSun = smoothstep(size * 0.18, size * 0.82, ly);
      const shade = 0.66 + topSun * 0.18 + seededRand(seed, salt + 6) * 0.18;
      stampLeaf(
        data,
        size,
        lx,
        ly,
        len,
        wid,
        ang,
        (seededRand(seed, salt + 7) - 0.5) * 4.0,
        216 * shade,
        232 * shade,
        204 * shade,
        0.65
      );
    }
  } else {
    // Broadleaf (oak, beech, aspen, irrigated shade tree) layered leafy sprays
    const seed = 3191;
    for (let t = 0; t < 6; t++) {
      const a = (t / 6) * Math.PI * 2 + seededRand(seed, t * 7 + 1) * 0.4;
      const r = size * 0.24;
      stampTwig(data, size, cx, cy, cx + Math.cos(a) * r, cy + Math.sin(a) * r, 2.0, 152, 134, 114);
    }
    for (let i = 0; i < 185; i++) {
      const salt = i * 23 + 19;
      const r = Math.sqrt(seededRand(seed, salt + 1)) * size * 0.42;
      const a = seededRand(seed, salt + 2) * Math.PI * 2;
      const lx = cx + Math.cos(a) * r;
      const ly = cy + Math.sin(a) * r;
      const ang = a + (seededRand(seed, salt + 3) - 0.5) * 1.4;
      const len = 21 + seededRand(seed, salt + 4) * 15;
      const wid = 11 + seededRand(seed, salt + 5) * 7;
      const topSun = smoothstep(size * 0.18, size * 0.82, ly);
      const shade = 0.66 + topSun * 0.17 + seededRand(seed, salt + 6) * 0.19;
      stampLeaf(
        data,
        size,
        lx,
        ly,
        len,
        wid,
        ang,
        (seededRand(seed, salt + 7) - 0.5) * 4.5,
        214 * shade,
        232 * shade,
        206 * shade,
        0.78
      );
    }
  }

  bleedOpaqueRgbIntoTransparentPixels(data, size, 4);
  cachedFoliagePixels.set(family, data);
  return data;
}

/**
 * Generates a procedural 256x256 alpha-cutout multi-blade roadside grass & seed-head tuft texture.
 * Row y = 0 corresponds to UV v = 0 (ground root base); row y = size - 1 corresponds to UV v = 1 (sunlit tips).
 */
function bakeGrassTuftPixels(): Uint8Array {
  if (cachedGrassPixels) return cachedGrassPixels;

  const size = GRASS_TUFT_TEX_SIZE;
  const data = new Uint8Array(size * size * 4);
  const seed = 8831;

  // 34 overlapping curved grass blades fanning out naturally from root cluster
  const bladeCount = 34;
  for (let b = 0; b < bladeCount; b++) {
    const salt = b * 19 + 7;
    const rootX = size * (0.14 + seededRand(seed, salt + 1) * 0.72);
    const heightPx = size * (0.42 + seededRand(seed, salt + 2) * 0.52);
    const fanBias = (rootX / size - 0.5) * 76;
    const swayEnd = fanBias + (seededRand(seed, salt + 3) - 0.5) * 44;
    const baseHalfW = 2.4 + seededRand(seed, salt + 4) * 2.6;
    const hasSeedPlume = heightPx > size * 0.68 && seededRand(seed, salt + 5) < 0.52;
    const warmTint = 0.90 + seededRand(seed, salt + 6) * 0.18;

    const maxY = Math.min(size - 2, Math.floor(heightPx));
    for (let py = 0; py <= maxY; py++) {
      const t = py / Math.max(1, heightPx); // 0 = root base, 1 = blade tip
      // Quadratic natural arch outward
      const centerX = rootX + swayEnd * (t * t * 0.85 + t * 0.15);
      // Taper cleanly from base to needle point
      const halfW = Math.max(0.55, baseHalfW * Math.pow(1 - t, 0.78));
      const minX = Math.max(0, Math.floor(centerX - halfW - 2));
      const maxX = Math.min(size - 1, Math.ceil(centerX + halfW + 2));

      // Root occlusion at bottom -> sunlit bright golden-white tips at top
      const lum = (0.56 + 0.44 * smoothstep(0.0, 0.72, t)) * warmTint;
      const r = clampByte(244 * lum);
      const g = clampByte(240 * lum);
      const bCol = clampByte(224 * lum);

      for (let px = minX; px <= maxX; px++) {
        const dist = Math.abs(px - centerX);
        const alpha = 1.0 - smoothstep(halfW - 0.5, halfW + 0.9, dist);
        if (alpha <= 0.01) continue;
        const idx = (py * size + px) * 4;
        const prevA = data[idx + 3] / 255;
        const outA = alpha + prevA * (1 - alpha);
        if (outA > 1e-4) {
          const wNew = alpha / outA;
          const wOld = 1 - wNew;
          data[idx] = clampByte(r * wNew + data[idx] * wOld);
          data[idx + 1] = clampByte(g * wNew + data[idx + 1] * wOld);
          data[idx + 2] = clampByte(bCol * wNew + data[idx + 2] * wOld);
          data[idx + 3] = clampByte(Math.max(prevA, alpha) * 255);
        }
      }
    }

    // Feathery summer grass seed-head florets near tall stalk tips (iconic roadside dry-grass look)
    if (hasSeedPlume) {
      for (let f = 0; f < 6; f++) {
        const ft = 0.72 + (f / 6) * 0.25;
        const fy = ft * heightPx;
        const fx = rootX + swayEnd * (ft * ft * 0.85 + ft * 0.15) + (f % 2 === 0 ? -4.5 : 4.5);
        const fAng = Math.PI * 0.5 + (f % 2 === 0 ? 0.55 : -0.55);
        stampLeaf(data, size, fx, fy, 11, 4.4, fAng, 0, 250, 244, 224, 0.65);
      }
    }
  }

  bleedOpaqueRgbIntoTransparentPixels(data, size, 4);
  cachedGrassPixels = data;
  return data;
}

/**
 * Creates a fresh Three.js DataTexture for the requested botanical foliage atlas family.
 * Caller owns disposal; raw pixel generation is cached across calls.
 */
export function createFoliageAtlasTexture(
  family: FoliageTextureFamily,
  maxAnisotropy = 4
): THREE.DataTexture {
  const pixels = bakeFoliagePixels(family);
  const tex = new THREE.DataTexture(pixels, FOLIAGE_ATLAS_SIZE, FOLIAGE_ATLAS_SIZE, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.min(4, Math.max(1, maxAnisotropy));
  tex.needsUpdate = true;
  return tex;
}

/**
 * Creates a fresh Three.js DataTexture for multi-blade swaying roadside grass tufts.
 * Caller owns disposal; raw pixel generation is cached across calls.
 */
export function createGrassTuftTexture(maxAnisotropy = 4): THREE.DataTexture {
  const pixels = bakeGrassTuftPixels();
  const tex = new THREE.DataTexture(pixels, GRASS_TUFT_TEX_SIZE, GRASS_TUFT_TEX_SIZE, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.min(4, Math.max(1, maxAnisotropy));
  tex.needsUpdate = true;
  return tex;
}
