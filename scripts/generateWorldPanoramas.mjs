/**
 * True 2.5D Volumetric Heightfield 16-Bit Pixel-Art Landscape Generator
 * ---------------------------------------------------------------------
 * Replaces 1D sine-wave ribbons with genuine 3D-projected periodic heightfields:
 *   - 3D-embedded periodic Simplex/Value & Ridged Multifractal noise (zero seams, zero mirroring)
 *   - True 2.5D back-to-front depth projection (overlapping ridges, folding spurs, receding valleys)
 *   - True 3D surface normals + directional sun lighting + cast ridge-to-valley terrain shadows
 *   - Crisp painterly cel-shaded tonal bands (no noisy uniform checkerboard dithering)
 *   - 3D-projected organic forest canopy blankets, contour-hugging tea/rice terraces,
 *     perspective-foreshortened patchwork fields, hedgerows, rocky crags, and grounded regional
 *     rural architecture (zero Disneyland castles or oversized cartoon icons).
 *
 * Outputs 2880x220 midgrounds (4x wide) and 2880x260 far mountain panoramas (4x wide).
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// ---------------- PNG Encoder (8-bit RGBA) ----------------
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tb = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([tb, data])), 0);
  return Buffer.concat([len, tb, data, crcBuf]);
}
function encodePng(w, h, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = w * 4 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * w * 4, (y + 1) * w * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------- Color & Math Helpers ----------------
function hex(h, a = 255) {
  const n = parseInt(h.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
}
function lerpColor(a, b, t) {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
    255,
  ];
}
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Deterministic hash [0, 1)
function hash3(ix, iy, iz, seed) {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 2147483647) + Math.imul(seed, 1597334677);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function hash2(ix, iy, seed = 1) {
  let n = Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(seed | 0, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

// Smooth 3D value noise in [-1, 1]
function noise3(x, y, z, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const c000 = hash3(ix, iy, iz, seed);
  const c100 = hash3(ix + 1, iy, iz, seed);
  const c010 = hash3(ix, iy + 1, iz, seed);
  const c110 = hash3(ix + 1, iy + 1, iz, seed);
  const c001 = hash3(ix, iy, iz + 1, seed);
  const c101 = hash3(ix + 1, iy, iz + 1, seed);
  const c011 = hash3(ix, iy + 1, iz + 1, seed);
  const c111 = hash3(ix + 1, iy + 1, iz + 1, seed);

  const x00 = c000 + (c100 - c000) * ux;
  const x10 = c010 + (c110 - c010) * ux;
  const x01 = c001 + (c101 - c001) * ux;
  const x11 = c011 + (c111 - c011) * ux;
  const y0 = x00 + (x10 - x00) * uy;
  const y1 = x01 + (x11 - x01) * uy;
  return (y0 + (y1 - y0) * uz) * 2 - 1;
}

// Periodic circular-embedded 3D fBM in [0, 1] — strictly periodic in u ∈ [0, 1)
function periodicFbm(u, z, freqX, freqZ, octaves, seed) {
  const ang = u * Math.PI * 2;
  const r = freqX / (Math.PI * 2);
  let cx = Math.cos(ang) * r;
  let cy = Math.sin(ang) * r;
  let cz = z * freqZ;
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += (noise3(cx, cy, cz, seed + o * 31) * 0.5 + 0.5) * amp;
    norm += amp;
    cx *= 2.02;
    cy *= 2.02;
    cz *= 2.02;
    amp *= 0.5;
  }
  return sum / norm;
}

// Periodic Ridged Multifractal in [0, 1] — creates sharp mountain arêtes, diagonal buttresses & gullies!
function periodicRidged(u, z, freqX, freqZ, octaves, sharpness, seed) {
  const ang = u * Math.PI * 2;
  const r = freqX / (Math.PI * 2);
  let cx = Math.cos(ang) * r;
  let cy = Math.sin(ang) * r;
  let cz = z * freqZ;
  let sum = 0;
  let amp = 0.55;
  let weight = 1.0;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    const n = noise3(cx, cy, cz, seed + o * 53);
    let signal = 1.0 - Math.abs(n);
    signal = Math.pow(Math.max(0, signal), sharpness);
    signal *= weight;
    weight = clamp(signal * 1.85, 0.25, 1.0);
    sum += signal * amp;
    norm += amp;
    cx *= 2.07;
    cy *= 2.07;
    cz *= 2.07;
    amp *= 0.48;
  }
  return clamp(sum / norm, 0, 1);
}

function periodicDist(u, centerU) {
  let d = u - centerU;
  while (d > 0.5) d -= 1.0;
  while (d < -0.5) d += 1.0;
  return d;
}

// ---------------- Logical 2x2 Pixel Canvas ----------------
class PixelCanvas {
  constructor(outW, outH, scale = 2) {
    this.outW = outW;
    this.outH = outH;
    this.scale = scale;
    this.pw = Math.floor(outW / scale);
    this.ph = Math.floor(outH / scale);
    this.buf = Buffer.alloc(outW * outH * 4, 0);
  }

  set(lx, ly, color) {
    if (ly < 0 || ly >= this.ph) return;
    const x = ((Math.round(lx) % this.pw) + this.pw) % this.pw;
    const y = Math.round(ly);
    const s = this.scale;
    const a = color[3] === undefined ? 255 : color[3];
    if (a <= 0) return;

    for (let dy = 0; dy < s; dy++) {
      const py = y * s + dy;
      if (py < 0 || py >= this.outH) continue;
      for (let dx = 0; dx < s; dx++) {
        const px = x * s + dx;
        const idx = (py * this.outW + px) * 4;
        if (a === 255) {
          this.buf[idx] = color[0];
          this.buf[idx + 1] = color[1];
          this.buf[idx + 2] = color[2];
          this.buf[idx + 3] = 255;
        } else {
          const fa = a / 255;
          const da = this.buf[idx + 3] / 255;
          const oa = fa + da * (1 - fa);
          if (oa > 0) {
            this.buf[idx] = Math.round((color[0] * fa + this.buf[idx] * da * (1 - fa)) / oa);
            this.buf[idx + 1] = Math.round((color[1] * fa + this.buf[idx + 1] * da * (1 - fa)) / oa);
            this.buf[idx + 2] = Math.round((color[2] * fa + this.buf[idx + 2] * da * (1 - fa)) / oa);
            this.buf[idx + 3] = Math.round(oa * 255);
          }
        }
      }
    }
  }

  fillRect(lx, ly, w, h, color) {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        this.set(lx + dx, ly + dy, color);
      }
    }
  }

  save(filepath) {
    fs.mkdirSync(path.dirname(filepath), { recursive: true });
    const png = encodePng(this.outW, this.outH, this.buf);
    fs.writeFileSync(filepath, png);
    return png.length;
  }
}

// Quantize scalar [0, 1] into clean crisp painterly cel-shaded bands (no noisy checkerboard!)
function pickBand(val, ramp) {
  const c = clamp(val, 0, 0.9999);
  return ramp[Math.floor(c * ramp.length)];
}

// ============================================================================
// PART 1: TRUE 2.5D VOLUMETRIC FAR MOUNTAIN RANGE RENDERER (2880 x 260)
// ============================================================================
function renderFarMountainPanorama(cfg) {
  const canvas = new PixelCanvas(2880, 260, 2);
  const PW = canvas.pw; // 1440
  const PH = canvas.ph; // 130
  const NZ = 140;       // 140 sub-pixel depth slices -> zero horizontal banding!

  const H = new Float32Array(NZ * PW);
  const rockField = new Float32Array(NZ * PW);

  for (let zi = 0; zi < NZ; zi++) {
    const zNorm = zi / (NZ - 1); // 0 = farthest back, 1 = closest foothills
    // Create 3 distinct overlapping geological mountain chains separated by deep valleys!
    const chainWave =
      0.72 +
      0.28 * Math.pow(Math.sin(zNorm * Math.PI * 2.65 + 0.35), 2);

    for (let x = 0; x < PW; x++) {
      const u = x / PW;
      const warpU = (u + (periodicFbm(u, zNorm * 1.3, 4.5, 1.5, 2, cfg.seed + 7) - 0.5) * 0.042 + 1) % 1;
      const warpZ = zNorm + (periodicFbm(u, zNorm * 1.4, 5.5, 1.8, 2, cfg.seed + 19) - 0.5) * 0.12;

      const ridgedMain = periodicRidged(warpU, warpZ, cfg.freqX, cfg.freqZ, 5, cfg.sharpness, cfg.seed);
      const ridgedSub = periodicRidged(warpU, warpZ + 3.1, cfg.freqX * 2.1, cfg.freqZ * 2.0, 3, 1.65, cfg.seed + 91);
      const broadMass = periodicFbm(u, zNorm, cfg.broadFreqX || 5.0, 1.4, 3, cfg.seed + 131);

      let elev = (ridgedMain * cfg.ridgeWeight + broadMass * (1 - cfg.ridgeWeight)) * 0.82 + ridgedSub * 0.18;

      const depthProfile = cfg.depthProfile ? cfg.depthProfile(zNorm) : (1.14 - zNorm * 0.64);
      elev *= depthProfile * chainWave;

      if (cfg.modifyHeight) {
        elev = cfg.modifyHeight(u, zNorm, elev);
      }

      H[zi * PW + x] = Math.max(0, elev);
      rockField[zi * PW + x] = ridgedSub;
    }
  }

  // Far mountain layer must always render solid mountain massifs & lower slopes all the way
  // to its bottom edge so when mid.png drops ~200px on climbs (elevRatio -> 1.0), no water line floats in the sky.
  const waterLevelY = null;

  // Draw subtle volcanic steam plume behind Mount Aso caldera
  if (cfg.steamPlume) {
    const { u: su, baseH, heightPx, driftPx } = cfg.steamPlume;
    const cx = Math.round(su * PW);
    const topY = Math.round(PH - baseH);
    const sLight = hex('#f2f8fc', 180);
    const sMid = hex('#d9eaf4', 115);
    const sSoft = hex('#c0dced', 60);
    for (let dy = 0; dy < heightPx; dy++) {
      const t = dy / heightPx;
      const ly = topY - dy;
      const dxCenter = t * driftPx + Math.sin(t * 4.5) * 3;
      const hw = 7 + t * 18;
      for (let ox = -Math.ceil(hw); ox <= Math.ceil(hw); ox++) {
        const nx = ox / hw;
        const wisp = periodicFbm((cx + ox) / PW, t * 2.0, 34, 4, 2, cfg.seed + 501);
        const dens = (1 - nx * nx) * (1 - t * 0.72) * (0.55 + wisp * 0.65);
        if (dens > 0.34) {
          canvas.set(cx + dxCenter + ox, ly, dens > 0.62 ? sLight : dens > 0.46 ? sMid : sSoft);
        }
      }
    }
  }

  let waterDrawn = false;
  const waterSlice = Math.round(((cfg.waterSlice ?? 42) / 68) * NZ);

  // Track highest painted pixel per column so rim highlights ONLY appear on true skylines/ridge silhouettes!
  const skyTopY = new Int16Array(PW).fill(PH);
  const prevSliceTopY = new Int16Array(PW).fill(PH);

  // Low-angle dramatic directional sun from upper-left-front for crisp sculpted 3D mountain facets!
  const sunX = -0.82;
  const sunY = 0.42;
  const sunZ = 0.38;

  for (let zi = 0; zi < NZ; zi++) {
    const zNorm = zi / (NZ - 1);
    const baseScreenY = cfg.farBaseY + zNorm * (PH + 14 - cfg.farBaseY);
    const vScale = cfg.heightScale * (1.08 - zNorm * 0.28);

    if (waterLevelY !== null && !waterDrawn && zi >= waterSlice) {
      waterDrawn = true;
      for (let y = waterLevelY; y < PH; y++) {
        const wt = (y - waterLevelY) / Math.max(1, PH - waterLevelY);
        const wCol = pickBand(wt, cfg.waterRamp);
        for (let x = 0; x < PW; x++) {
          let c = wCol;
          const hVal = hash2(Math.floor(x / 5), y, cfg.seed + 88);
          if (y > waterLevelY + 1 && hVal > 0.968) {
            c = cfg.waterSparkle;
          } else if (y === waterLevelY) {
            c = cfg.waterRamp[0];
          }
          canvas.set(x, y, c);
        }
      }
      prevSliceTopY.fill(waterLevelY);
    }

    for (let x = 0; x < PW; x++) {
      const h = H[zi * PW + x];
      const topY = Math.round(baseScreenY - h * vScale);
      if (topY >= PH) continue;

      // Strong 3D surface normal for crisp sunlit vs deeply shadowed mountain planes
      const xL = (x - 2 + PW) % PW;
      const xR = (x + 2) % PW;
      const zB = Math.max(0, zi - 2);
      const zF = Math.min(NZ - 1, zi + 2);

      const dHdx = (H[zi * PW + xR] - H[zi * PW + xL]) * 30.0;
      const dHdz = (H[zF * PW + x] - H[zB * PW + x]) * 6.5;
      const invLen = 1 / Math.sqrt(dHdx * dHdx + 1.0 + dHdz * dHdz);
      const nx = -dHdx * invLen;
      const ny = 1.0 * invLen;
      const nz = -dHdz * invLen;

      const ndotl = nx * sunX + ny * sunY + nz * sunZ;

      // Real cast terrain shadows from higher ridges toward upper-left sun
      let inShadow = 0;
      for (let step = 1; step <= 9; step++) {
        const sx = (x - step * 4 + PW) % PW;
        const sz = Math.max(0, zi - Math.floor(step * 0.9));
        if (H[sz * PW + sx] > h + step * 0.036) {
          inShadow = 1;
          break;
        }
      }

      const slopeSteep = Math.sqrt(dHdx * dHdx + dHdz * dHdz);
      // Crisp high-contrast lighting range [0, 1] -> populates ALL ramp tones from deep shadow to bright sun!
      const lit = clamp(ndotl * 1.12 + 0.14 - inShadow * 0.30, 0, 1);

      const isFoothill = zNorm > (cfg.foothillStart ?? 0.56);
      const isSnowOrAsh =
        cfg.snowLine !== undefined &&
        h > cfg.snowLine + (rockField[zi * PW + x] - 0.5) * 0.14 &&
        slopeSteep < (cfg.snowMaxSlope ?? 2.8);
      const isExposedRock = slopeSteep > (cfg.rockSlope ?? 1.25) || h > (cfg.rockLine ?? 0.68);

      let col;
      if (isSnowOrAsh && !isFoothill) {
        col = pickBand(lit, cfg.snowRamp);
      } else if (isFoothill) {
        col = pickBand(lit, cfg.foothillRamp);
      } else if (isExposedRock) {
        col = pickBand(lit, cfg.rockRamp);
      } else {
        col = pickBand(lit, cfg.midMountainRamp);
      }

      // Quantize atmospheric haze into 4 broad range depths so interior slices NEVER stripe!
      const hazeBand = Math.floor((1.0 - zNorm) * 4) / 4;
      const haze = smoothstep(0.15, 0.95, hazeBand) * (cfg.hazeStrength ?? 0.34);
      if (haze > 0.02) {
        col = lerpColor(col, cfg.hazeColor, haze);
      }

      // True ridge silhouette detection (only if rising significantly above previous ridge or sky!)
      const isTrueSilhouette = topY < skyTopY[x] || topY < prevSliceTopY[x] - 2;
      if (topY < skyTopY[x]) skyTopY[x] = topY;

      const nextBaseY = Math.min(PH, Math.round(baseScreenY + 10));
      const fillBottom = zi === NZ - 1 ? PH : Math.min(PH, Math.max(topY + 10, nextBaseY));

      const isCrestTree = isFoothill && cfg.hasFoothillTrees && h > 0.08 && isTrueSilhouette;
      const treeSpike = isCrestTree ? Math.floor(hash2(x, Math.floor(zi / 3), cfg.seed + 303) * 2.8) : 0;

      for (let y = topY - treeSpike; y < fillBottom; y++) {
        if (y < 0 || y >= PH) continue;
        let pCol = col;
        if (isTrueSilhouette && y === topY - treeSpike && lit > 0.66 && !isFoothill && cfg.rimColor) {
          pCol = lerpColor(col, cfg.rimColor, 0.42);
        } else if (isFoothill && y > topY + 1) {
          const canopyNoise = hash2(Math.floor(x / 3), Math.floor(y / 2), cfg.seed + 419);
          if (canopyNoise > 0.74) {
            pCol = cfg.foothillRamp[Math.max(0, Math.floor(lit * cfg.foothillRamp.length) - 1)];
          }
        }
        canvas.set(x, y, pCol);
      }

      prevSliceTopY[x] = topY;
    }
  }

  return canvas;
}

// ============================================================================
// PART 2: TRUE 2.5D VOLUMETRIC MIDGROUND LANDSCAPE RENDERER (2880 x 220)
// ============================================================================

// Grounded, realistic 16-bit rural building & botanical sprite painters
function drawRuralBuilding(canvas, cx, baseY, style, scale = 1, seed = 1) {
  const s = scale;
  const w = Math.max(4, Math.round((style.w || 8) * s));
  const h = Math.max(3, Math.round((style.h || 5) * s));
  const left = Math.round(cx - w / 2);
  const top = Math.round(baseY - h);

  // Subtle ground shadow right under foundation
  canvas.fillRect(left - 1, baseY, w + 2, 1, style.shadow);

  // Walls (sunlit left face + shaded right side for 3D volume!)
  const split = Math.max(2, Math.round(w * 0.62));
  canvas.fillRect(left, top, split, h, style.wallSun);
  canvas.fillRect(left + split, top, w - split, h, style.wallShade);

  // Pitched roof with eaves
  const roofH = Math.max(2, Math.round((style.roofH || 3) * s));
  for (let ry = 0; ry < roofH; ry++) {
    const inset = Math.floor((ry / Math.max(1, roofH)) * Math.floor(w * 0.26));
    const y = top - 1 - ry;
    for (let rx = left - 1 + inset; rx <= left + w - inset; rx++) {
      const isSunSide = rx < left + split;
      canvas.set(rx, y, isSunSide ? style.roofSun : style.roofShade);
    }
  }

  // Tiny dark pixel windows (only if wide enough)
  if (w >= 6 && h >= 4) {
    canvas.set(left + 1, top + 1, style.win);
    if (split >= 4) canvas.set(left + 3, top + 1, style.win);
    if (w - split >= 3) canvas.set(left + split + 1, top + 1, style.win);
  }
}

function drawTree(canvas, cx, baseY, kind, h, palette, seed) {
  const height = Math.max(3, Math.round(h));
  if (kind === 'cypress') {
    // Slender iconic Tuscan/Mediterranean cypress
    canvas.set(cx, baseY, palette.trunk);
    for (let dy = 1; dy <= height; dy++) {
      const t = dy / height;
      const hw = t > 0.82 ? 0 : t > 0.15 ? 1 : 0;
      for (let dx = -hw; dx <= hw; dx++) {
        canvas.set(cx + dx, baseY - dy, dx < 0 ? palette.sun : dx === 0 ? palette.mid : palette.deep);
      }
    }
    return;
  }

  if (kind === 'poplar') {
    // Tall slender northern European windbreak poplar
    canvas.set(cx, baseY, palette.trunk);
    canvas.set(cx, baseY - 1, palette.trunk);
    for (let dy = 2; dy <= height; dy++) {
      const t = (dy - 2) / Math.max(1, height - 2);
      const hw = t > 0.85 ? 0 : t > 0.2 ? 1 : 1;
      for (let dx = -hw; dx <= hw; dx++) {
        const col = dx < 0 && t > 0.3 ? palette.sun : dx > 0 ? palette.deep : palette.mid;
        canvas.set(cx + dx, baseY - dy, col);
      }
    }
    return;
  }

  if (kind === 'conifer') {
    // Layered triangular pine/cedar/spruce
    canvas.set(cx, baseY, palette.trunk);
    for (let dy = 1; dy <= height; dy++) {
      const t = dy / height;
      const halfW = Math.max(0, Math.round((1 - t) * (height * 0.36)));
      for (let dx = -halfW; dx <= halfW; dx++) {
        const col = dx < 0 ? palette.sun : dx > Math.floor(halfW * 0.3) ? palette.deep : palette.mid;
        canvas.set(cx + dx, baseY - dy, col);
      }
    }
    return;
  }

  if (kind === 'bamboo') {
    // Vertical Kyushu/Poyang bamboo stalks with feathery tops
    const stalks = 3;
    for (let i = 0; i < stalks; i++) {
      const ox = (i - 1) * 2;
      const sh = height - (i === 1 ? 0 : 2);
      for (let dy = 0; dy < sh; dy++) {
        canvas.set(cx + ox, baseY - dy, dy % 3 === 0 ? palette.sun : palette.mid);
      }
      canvas.set(cx + ox - 1, baseY - sh, palette.sun);
      canvas.set(cx + ox + 1, baseY - sh + 1, palette.deep);
    }
    return;
  }

  // Broadleaf / Oak / Olive / Maple / Umbrella pine (organic rounded 3D crown)
  canvas.set(cx, baseY, palette.trunk);
  const rx = Math.max(2, Math.round(height * 0.48));
  const ry = Math.max(2, Math.round(height * 0.42));
  const cy = baseY - Math.round(height * 0.62);
  for (let dy = -ry; dy <= ry; dy++) {
    for (let dx = -rx; dx <= rx; dx++) {
      const d = (dx * dx) / (rx * rx + 0.3) + (dy * dy) / (ry * ry + 0.3);
      if (d <= 1.0 + (hash2(cx + dx, cy + dy, seed) - 0.5) * 0.25) {
        // Directional 3D spherical crown shading (upper-left lit, lower-right deep)
        const crownLit = -dx / (rx + 1) * 0.55 - dy / (ry + 1) * 0.55;
        const col = crownLit > 0.22 ? palette.sun : crownLit < -0.18 ? palette.deep : palette.mid;
        canvas.set(cx + dx, cy + dy, col);
      }
    }
  }
}

function renderMidgroundPanorama(cfg) {
  const canvas = new PixelCanvas(2880, 360, 2);
  const PW = canvas.pw; // 1440
  const PH = canvas.ph; // 180
  const NZ = 160;       // 160 sub-pixel depth slices across 180 logical rows -> zero horizontal scanlines!

  const H = new Float32Array(NZ * PW);
  const smoothH = new Float32Array(NZ * PW);
  const forestMap = new Float32Array(NZ * PW);
  const fieldTypeMap = new Uint8Array(NZ * PW);
  const hedgeMap = new Uint8Array(NZ * PW);
  const roadMap = new Uint8Array(NZ * PW);

  for (let zi = 0; zi < NZ; zi++) {
    const zNorm = zi / (NZ - 1);
    // Distinct overlapping rolling hill chains separated by sheltered valleys across taller 360px depth
    const ridgeWave = 0.74 + 0.26 * Math.pow(Math.sin(zNorm * Math.PI * 3.1 + 0.4), 2);
    for (let x = 0; x < PW; x++) {
      const u = x / PW;
      const wu = (u + (periodicFbm(u, zNorm * 1.2, 4.0, 1.4, 2, cfg.seed + 11) - 0.5) * 0.038 + 1) % 1;
      const wz = zNorm + (periodicFbm(u, zNorm * 1.3, 5.0, 1.6, 2, cfg.seed + 23) - 0.5) * 0.11;

      const ridged = periodicRidged(wu, wz, cfg.freqX, cfg.freqZ, 4, cfg.sharpness ?? 1.55, cfg.seed);
      const rolling = periodicFbm(wu, wz, cfg.freqX * 0.78, cfg.freqZ * 0.85, 3, cfg.seed + 47);
      let elev = ridged * (cfg.ridgeMix ?? 0.52) + rolling * (1 - (cfg.ridgeMix ?? 0.52));

      const frontTaper = 1.0 - smoothstep(0.84, 1.0, zNorm);
      const depthAmp = (0.98 - zNorm * 0.36) * frontTaper * ridgeWave;
      elev *= depthAmp;
      let sElev = rolling * depthAmp;

      if (cfg.modifyHeight) {
        elev = cfg.modifyHeight(u, zNorm, elev);
        sElev = cfg.modifyHeight(u, zNorm, sElev);
      }

      H[zi * PW + x] = Math.max(0, elev);
      smoothH[zi * PW + x] = Math.max(0, sElev);

      const fNoise = periodicFbm(u, zNorm * 1.5, cfg.forestFreqX ?? 11, 2.8, 3, cfg.seed + 211);
      forestMap[zi * PW + x] = fNoise;

      if (cfg.hasPatchwork) {
        const fx = u * (cfg.fieldFreqX ?? 22) + (periodicFbm(u, zNorm, 5, 1.4, 2, cfg.seed + 311) - 0.5) * 1.6;
        const fz = zNorm * ((cfg.fieldFreqZ ?? 4.8) * 1.35) + (periodicFbm(u, zNorm, 6, 1.4, 2, cfg.seed + 317) - 0.5) * 0.55;
        const cellX = Math.floor(fx);
        const cellZ = Math.floor(fz);
        const fracX = fx - cellX;
        const fracZ = fz - cellZ;
        const cellHash = hash2(cellX, cellZ, cfg.seed + 331);
        fieldTypeMap[zi * PW + x] = cellHash < 0.34 ? 1 : cellHash < 0.62 ? 2 : cellHash < 0.80 ? 3 : 0;

        // Delicate 1px organic field borders / hedgerows (never thick dark bars!)
        const borderDist = Math.min(fracX, 1 - fracX, fracZ * 1.8, (1 - fracZ) * 1.8);
        const hw = Math.min(0.022, (cfg.hedgeWidth ?? 0.05) * 0.36);
        if (borderDist < hw && zNorm > 0.24 && zNorm < 0.92) {
          hedgeMap[zi * PW + x] = 1;
        }
      }

      if (cfg.hasGravelLanes) {
        const laneZ = 0.52 + Math.sin(u * Math.PI * 2 * 3 + 0.7) * 0.14 + Math.cos(u * Math.PI * 2 * 5) * 0.06;
        if (Math.abs(zNorm - laneZ) < 0.015 && elev > 0.06 && elev < 0.52) {
          roadMap[zi * PW + x] = 1;
        }
      }
    }
  }

  const effectiveFarBaseY = Math.min(cfg.farBaseY, 60);
  const effectiveHeightScale = Math.max(cfg.heightScale, 36);

  let waterDrawn = false;
  const waterSlice = Math.round(((cfg.waterSlice ?? 25) / 56) * NZ);
  const waterSliceZ = waterSlice / Math.max(1, NZ - 1);
  const waterLevelY =
    cfg.waterLevelY != null
      ? Math.round(effectiveFarBaseY + waterSliceZ * (PH - 5 - effectiveFarBaseY) - 5)
      : null;
  const propCandidates = [];

  const skyTopY = new Int16Array(PW).fill(PH);
  const prevSliceTopY = new Int16Array(PW).fill(PH);

  // Dramatic upper-left directional sun for sculpted 3D hill volume!
  const sunX = -0.82;
  const sunY = 0.44;
  const sunZ = 0.36;

  for (let zi = 0; zi < NZ; zi++) {
    const zNorm = zi / (NZ - 1);
    const baseScreenY = effectiveFarBaseY + zNorm * (PH - 5 - effectiveFarBaseY);
    const vScale = effectiveHeightScale * (1.06 - zNorm * 0.22);

    if (waterLevelY !== null && !waterDrawn && zi >= waterSlice) {
      waterDrawn = true;
      for (let y = waterLevelY; y < PH - 6; y++) {
        const wt = (y - waterLevelY) / Math.max(1, PH - 6 - waterLevelY);
        const wCol = pickBand(wt, cfg.waterRamp);
        for (let x = 0; x < PW; x++) {
          let c = wCol;
          if (y > waterLevelY + 1 && hash2(Math.floor(x / 4), y, cfg.seed + 71) > 0.968) {
            c = cfg.waterSparkle;
          }
          canvas.set(x, y, c);
        }
      }
      prevSliceTopY.fill(waterLevelY);
    }

    for (let x = 0; x < PW; x++) {
      const h = H[zi * PW + x];
      const topY = Math.round(baseScreenY - h * vScale);
      if (topY >= PH) continue;

      const xL = (x - 2 + PW) % PW;
      const xR = (x + 2) % PW;
      const zB = Math.max(0, zi - 2);
      const zF = Math.min(NZ - 1, zi + 2);
      const dHdx = (H[zi * PW + xR] - H[zi * PW + xL]) * 28.0;
      const dHdz = (H[zF * PW + x] - H[zB * PW + x]) * 6.0;
      const invLen = 1 / Math.sqrt(dHdx * dHdx + 1.0 + dHdz * dHdz);
      const nx = -dHdx * invLen;
      const ny = 1.0 * invLen;
      const nz = -dHdz * invLen;

      const ndotl = nx * sunX + ny * sunY + nz * sunZ;

      let inShadow = 0;
      for (let step = 1; step <= 8; step++) {
        const sx = (x - step * 4 + PW) % PW;
        const sz = Math.max(0, zi - Math.floor(step * 0.8));
        if (H[sz * PW + sx] > h + step * 0.036) {
          inShadow = 1;
          break;
        }
      }

      const slopeSteep = Math.sqrt(dHdx * dHdx + dHdz * dHdz);
      // High-contrast 3D hill shading so every ridge has sunlit faces & deep cool shadows!
      const lit = clamp(ndotl * 1.15 + 0.14 - inShadow * 0.28, 0, 1);

      const fVal = forestMap[zi * PW + x];
      const isForested =
        fVal > (cfg.forestThreshold ?? 0.56) &&
        zNorm < 0.86 &&
        h > 0.05 &&
        roadMap[zi * PW + x] === 0;
      const isRocky = cfg.rockRamp && slopeSteep > (cfg.rockSlope ?? 1.55) && h > 0.28;
      const isTerraced =
        cfg.hasTerraces &&
        !isForested &&
        zNorm > 0.34 &&
        zNorm < 0.87 &&
        h > 0.07 &&
        h < 0.48 &&
        fVal < (cfg.terraceMaxForest ?? 0.45);

      let col;
      if (roadMap[zi * PW + x] === 1 && cfg.gravelColor) {
        col = lit > 0.45 ? cfg.gravelColor[0] : cfg.gravelColor[1];
      } else if (isRocky) {
        col = pickBand(lit, cfg.rockRamp);
      } else if (isForested) {
        col = pickBand(lit, cfg.forestRamp);
      } else if (isTerraced) {
        // Clean curved contour-following tea / rice terraces from smoothH (zero blotches!)
        const sh = smoothH[zi * PW + x];
        const stepPhase = (sh * (cfg.terraceSteps ?? 22)) % 1;
        if (stepPhase < 0.15) {
          col = lerpColor(cfg.terraceWallColor, pickBand(lit, cfg.hillRamp), 0.25);
        } else {
          col = pickBand(clamp(lit + 0.06, 0, 1), cfg.terraceRamp);
        }
      } else {
        const fType = fieldTypeMap[zi * PW + x];
        if (fType === 1 && cfg.fieldRampA && zNorm > 0.24 && zNorm < 0.88) {
          col = pickBand(lit, cfg.fieldRampA);
        } else if (fType === 2 && cfg.fieldRampB && zNorm > 0.24 && zNorm < 0.88) {
          col = pickBand(lit, cfg.fieldRampB);
        } else if (fType === 3 && cfg.fieldRampC && zNorm > 0.24 && zNorm < 0.88) {
          col = pickBand(lit, cfg.fieldRampC);
        } else {
          col = pickBand(lit, cfg.hillRamp);
        }
      }

      if (hedgeMap[zi * PW + x] === 1 && !isForested && cfg.hedgeColor) {
        col = lit > 0.48 ? cfg.hedgeColor[0] : cfg.hedgeColor[1];
      }

      // Quantize atmospheric haze into 3 broad bands so slopes stay painterly and solid
      const hazeBand = Math.floor((1.0 - zNorm) * 3) / 3;
      const haze = smoothstep(0.25, 0.95, hazeBand) * (cfg.hazeStrength ?? 0.26);
      if (haze > 0.02) {
        col = lerpColor(col, cfg.hazeColor, haze);
      }

      if (zNorm > 0.86) {
        const blendT = smoothstep(0.86, 0.98, zNorm);
        col = lerpColor(col, cfg.meadowApron, blendT);
      }

      const isTrueSilhouette = topY < skyTopY[x] || topY < prevSliceTopY[x] - 2;
      if (topY < skyTopY[x]) skyTopY[x] = topY;

      const nextBaseY = Math.min(PH, Math.round(baseScreenY + 9));
      const fillBottom = zi === NZ - 1 ? PH : Math.min(PH, Math.max(topY + 9, nextBaseY));

      const canopySpike = isForested && isTrueSilhouette ? Math.floor(hash2(Math.floor(x / 2), Math.floor(zi / 3), cfg.seed + 601) * 3.0) : 0;
      const startY = topY - canopySpike;

      for (let y = startY; y < fillBottom; y++) {
        if (y < 0 || y >= PH) continue;
        let pCol = col;
        if (isForested) {
          // Cohesive rounded 3D forest canopy crown clusters
          const cx = Math.floor(x / 4);
          const cy = Math.floor(y / 3);
          const tuft = hash2(cx, cy, cfg.seed + 701);
          if (isTrueSilhouette && y <= topY && lit > 0.55) {
            pCol = cfg.forestRamp[cfg.forestRamp.length - 1];
          } else if (tuft > 0.74) {
            pCol = cfg.forestRamp[Math.max(0, Math.floor(lit * cfg.forestRamp.length) - 1)];
          } else if (tuft < 0.16 && lit > 0.38) {
            pCol = cfg.forestRamp[Math.min(cfg.forestRamp.length - 1, Math.floor(lit * cfg.forestRamp.length) + 1)];
          }
          // Cohesive 4x3 tree-crown autumn foliage pockets (never stray single pixels!)
          if (cfg.autumnAccent && tuft > 0.84 && zNorm > 0.36 && zNorm < 0.82) {
            const aCluster = periodicFbm((cx * 4) / PW, zNorm * 2, 14, 4, 2, cfg.seed + 911);
            if (aCluster > (cfg.autumnThreshold ?? 0.68)) {
              pCol = tuft > 0.92 ? cfg.autumnAccent[0] : cfg.autumnAccent[1];
            }
          }
        } else if (zNorm > 0.90) {
          if (hash2(x, y, cfg.seed + 811) > 0.88) {
            pCol = cfg.meadowStripe;
          }
        }
        canvas.set(x, y, pCol);
      }

      prevSliceTopY[x] = topY;

      // Collect natural shelves across both upper-mid hills (visible on summits) & lower valley slopes (revealed in valleys)
      if (
        zi % 7 === 0 &&
        x % 18 === 0 &&
        zNorm >= 0.36 &&
        zNorm <= 0.85 &&
        topY > 22 &&
        topY < PH - 16 &&
        Math.abs(dHdx) < 0.9
      ) {
        propCandidates.push({ x, y: topY, zNorm, h, isForested, isTerraced, lit });
      }
    }

    if (waterLevelY !== null && zi === waterSlice + 5) {
      for (let x = 0; x < PW; x++) {
        const sy = Math.round(baseScreenY - H[zi * PW + x] * vScale);
        if (Math.abs(sy - waterLevelY) <= 1) {
          canvas.set(x, waterLevelY, cfg.shoreColor || hex('#d8e6dc'));
        }
      }
    }
  }

  // --- Place Grounded Regional Farmsteads & Organic Natural Tree Groves ---
  const usedZones = new Set();
  const usedGroveSlots = new Set();
  for (const c of propCandidates) {
    const depthTier = c.zNorm < 0.60 ? 0 : 1; // Tier 0: upper-mid hill shelf (visible on climbs); Tier 1: lower valley shelf
    const zone = Math.floor(c.x / 180); // 8 wide zones across 2880px
    const zoneKey = `${depthTier}:${zone}`;
    const zoneHash = hash2(zone + depthTier * 19, 17, cfg.seed + 997);

    // 1. Quiet authentic rural farmstead / hamlet across upper-mid & lower valley shelves
    if (
      !usedZones.has(zoneKey) &&
      !c.isForested &&
      c.zNorm > 0.38 &&
      c.zNorm < 0.82 &&
      zoneHash > 0.32 &&
      Math.abs((c.x % 180) - 90) < 42
    ) {
      usedZones.add(zoneKey);
      const bScale = 0.68 + (c.zNorm - 0.38) * 0.92;
      const count = zoneHash > 0.70 ? 3 : 2;
      for (let k = 0; k < count; k++) {
        const bx = c.x + (k - 1) * Math.round(12 * bScale);
        const by = c.y + (k % 2);
        const style = k === 0 && cfg.barnStyle ? cfg.barnStyle : cfg.houseStyle;
        drawRuralBuilding(canvas, bx, by, style, bScale * (k === 0 ? 1.05 : 0.85), cfg.seed + zone * 13 + depthTier * 31 + k);
      }
      if (cfg.accentTree) {
        drawTree(canvas, c.x - Math.round(16 * bScale), c.y + 1, cfg.accentTree.kind, Math.round(8 * bScale), cfg.accentTree.pal, cfg.seed + zone + depthTier * 7);
        drawTree(canvas, c.x + Math.round(18 * bScale), c.y + 1, cfg.accentTree.kind, Math.round(7 * bScale), cfg.accentTree.pal, cfg.seed + zone + depthTier * 7 + 5);
      }
      continue;
    }

    // 2. Organic clustered regional groves (jittered positions & heights — never straight fence rows!)
    if (cfg.regionalGroves && c.zNorm > 0.36 && c.zNorm < 0.85 && !c.isForested) {
      const slot = Math.floor(c.x / 72);
      const slotKey = `${depthTier}:${slot}`;
      const gHash = hash2(slot + depthTier * 29, 31, cfg.seed + 1103);
      if (!usedGroveSlots.has(slotKey) && gHash > ((cfg.groveChance ?? 0.82) * 0.52)) {
        usedGroveSlots.add(slotKey);
        const tScale = 0.68 + (c.zNorm - 0.36) * 0.92;
        const g = cfg.regionalGroves[Math.floor(gHash * 100) % cfg.regionalGroves.length];
        const count = g.count || 4;
        const step = Math.round((g.spacing || 6) * tScale);
        for (let k = 0; k < count; k++) {
          const jx = Math.round((hash2(slot, k * 7 + depthTier * 11, cfg.seed) - 0.5) * 4);
          const jy = Math.round((hash2(slot, k * 13 + depthTier * 17, cfg.seed) - 0.5) * 3);
          const tx = c.x + (k - Math.floor(count / 2)) * step + jx;
          const ty = c.y + jy;
          const th = Math.round((g.height || 8) * tScale * (0.78 + hash2(tx, k, cfg.seed) * 0.36));
          drawTree(canvas, tx, ty, g.kind, th, g.pal, cfg.seed + k * 7 + depthTier * 13);
        }
      }
    }
  }

  // Soft bottom meadow apron tie-in (bottom 8 logical px = 16 output px)
  for (let y = PH - 9; y < PH; y++) {
    const t = smoothstep(PH - 9, PH - 2, y);
    for (let x = 0; x < PW; x++) {
      const idx = (y * 2 * canvas.outW + x * 2) * 4;
      const cur = [canvas.buf[idx], canvas.buf[idx + 1], canvas.buf[idx + 2], 255];
      const base = hash2(x, y, cfg.seed + 1409) > 0.84 ? cfg.meadowStripe : cfg.meadowApron;
      canvas.set(x, y, lerpColor(cur, base, t));
    }
  }

  return canvas;
}

// ============================================================================
// PART 3: REGIONAL THEME CONFIGURATIONS (ALL 12 THEMES)
// ============================================================================

const FAR_CONFIGS = {
  kyushu: {
    seed: 101,
    freqX: 8.5,
    freqZ: 2.2,
    broadFreqX: 4.5,
    sharpness: 1.85,
    ridgeWeight: 0.72,
    farBaseY: 66,
    heightScale: 68,
    foothillStart: 0.54,
    hasFoothillTrees: true,
    snowLine: 1.5, // Autumn Kyushu volcanic peaks — no snow cap
    snowMaxSlope: 0,
    rockLine: 0.62,
    rockSlope: 1.15,
    hazeStrength: 0.34,
    hazeColor: hex('#84acc9'),
    valleyMistColor: hex('#99bdd6'),
    rimColor: hex('#bdd2e0'),
    waterLevelY: 102,
    waterSlice: 44,
    waterRamp: [hex('#1c6ca6'), hex('#2982be'), hex('#429ed4')],
    waterSparkle: hex('#a6dcf7'),
    snowRamp: [hex('#5e7282'), hex('#738896'), hex('#8a9eab'), hex('#a2b5c2')],
    rockRamp: [hex('#2f445c'), hex('#415b75'), hex('#56738e'), hex('#6e8ca6'), hex('#8ba6bd')],
    midMountainRamp: [hex('#25444f'), hex('#335b63'), hex('#457376'), hex('#5d8c8a'), hex('#7aa49f')],
    foothillRamp: [hex('#122a26'), hex('#1b3d34'), hex('#255243'), hex('#346954'), hex('#478066')],
    steamPlume: { u: 0.215, baseH: 98, heightPx: 22, driftPx: 28 },
    modifyHeight(u, z, elev) {
      // Mount Aso signature broad volcanic caldera massif (u ~ 0.22, far-back z ~ 0.15..0.5)
      const dAso = periodicDist(u, 0.22);
      const zAso = Math.exp(-Math.pow((z - 0.26) / 0.24, 2));
      const asoOuter = Math.exp(-(dAso * dAso) / (0.075 * 0.075)) * 0.52 * zAso;
      const asoBowl = Math.exp(-(dAso * dAso) / (0.025 * 0.025)) * 0.16 * zAso;
      elev += asoOuter - asoBowl;

      // Mount Yufu sharp twin-peaked volcanic cone (u ~ 0.52)
      const dYufu = periodicDist(u, 0.52);
      const zYufu = Math.exp(-Math.pow((z - 0.22) / 0.22, 2));
      elev += Math.exp(-(dYufu * dYufu) / (0.042 * 0.042)) * 0.46 * zYufu;

      // Mount Kuju sweeping highland range (u ~ 0.78)
      const dKuju = periodicDist(u, 0.78);
      const zKuju = Math.exp(-Math.pow((z - 0.30) / 0.26, 2));
      elev += Math.exp(-(dKuju * dKuju) / (0.068 * 0.068)) * 0.40 * zKuju;

      // Smoothly slope mountain flanks down into Beppu Bay inlets (zero vertical cliffs!)
      const zBay = smoothstep(0.40, 0.62, z);
      if (zBay > 0) {
        const dBay1 = periodicDist(u, 0.63);
        const dBay2 = periodicDist(u, 0.92);
        const bayCarve = (Math.exp(-(dBay1 * dBay1) / (0.055 * 0.055)) * 0.75 +
                          Math.exp(-(dBay2 * dBay2) / (0.042 * 0.042)) * 0.65) * zBay;
        elev = Math.max(0.01, elev * (1 - clamp(bayCarve, 0, 0.92)));
      }
      return elev;
    },
  },

  gyeongnam: {
    seed: 202,
    freqX: 9.0,
    freqZ: 2.3,
    broadFreqX: 5.0,
    sharpness: 1.9,
    ridgeWeight: 0.74,
    farBaseY: 68,
    heightScale: 62,
    foothillStart: 0.48,
    hasFoothillTrees: false,
    rockLine: 0.76,
    rockSlope: 1.4,
    hazeStrength: 0.42,
    hazeColor: hex('#7aa2b8'),
    valleyMistColor: hex('#8cb2c4'),
    rimColor: hex('#9ec2cc'),
    waterLevelY: 103,
    waterSlice: 46,
    waterRamp: [hex('#2a6c94'), hex('#3784ae'), hex('#4f9ec4')],
    waterSparkle: hex('#a8d8ee'),
    rockRamp: [hex('#3b6273'), hex('#4f798a'), hex('#6691a1'), hex('#80aab8')],
    midMountainRamp: [hex('#355e66'), hex('#46747d'), hex('#5b8b94'), hex('#74a3ab')],
    foothillRamp: [hex('#1c4234'), hex('#255642'), hex('#326d52'), hex('#428462'), hex('#559972')],
    modifyHeight(u, z, elev) {
      const zBay = smoothstep(0.36, 0.58, z);
      if (zBay > 0) {
        const d1 = periodicDist(u, 0.34);
        const d2 = periodicDist(u, 0.79);
        const carve = (Math.exp(-(d1 * d1) / (0.065 * 0.065)) * 0.82 +
                       Math.exp(-(d2 * d2) / (0.055 * 0.055)) * 0.78) * zBay;
        elev *= (1 - clamp(carve, 0, 0.93));
      }
      return elev;
    },
  },

  alpine: {
    seed: 303,
    freqX: 10.5,
    freqZ: 2.5,
    broadFreqX: 5.5,
    sharpness: 2.15,
    ridgeWeight: 0.80,
    farBaseY: 62,
    heightScale: 78,
    foothillStart: 0.62,
    hasFoothillTrees: true,
    snowLine: 0.56,
    snowMaxSlope: 2.4,
    rockLine: 0.38,
    rockSlope: 1.05,
    hazeStrength: 0.32,
    hazeColor: hex('#9bbcd8'),
    valleyMistColor: hex('#b5cfe6'),
    rimColor: hex('#f1f7fc'),
    snowRamp: [hex('#8ea9c4'), hex('#b8cde0'), hex('#dce8f4'), hex('#f5f9fd')],
    rockRamp: [hex('#2f3d52'), hex('#43556e'), hex('#5e728c'), hex('#7d92ab'), hex('#9db0c7')],
    midMountainRamp: [hex('#2c4454'), hex('#3d5a69'), hex('#547380'), hex('#71909c')],
    foothillRamp: [hex('#132c24'), hex('#1c3f32'), hex('#275441'), hex('#356b52'), hex('#478265')],
  },

  strade: {
    seed: 404,
    freqX: 7.0,
    freqZ: 1.9,
    broadFreqX: 4.0,
    sharpness: 1.45,
    ridgeWeight: 0.55,
    farBaseY: 74,
    heightScale: 48,
    foothillStart: 0.55,
    hasFoothillTrees: false,
    rockLine: 0.85,
    rockSlope: 1.8,
    hazeStrength: 0.48,
    hazeColor: hex('#c7b8a8'),
    valleyMistColor: hex('#d9c9b4'),
    rimColor: hex('#e5d5bc'),
    rockRamp: [hex('#6d646b'), hex('#857b80'), hex('#9e9396'), hex('#b8adaa')],
    midMountainRamp: [hex('#6c6978'), hex('#827e8a'), hex('#9a959e'), hex('#b4aeb2')],
    foothillRamp: [hex('#5e5d4a'), hex('#747056'), hex('#8c8564'), hex('#a59b76'), hex('#bba97e')],
  },

  ardennes: {
    seed: 505,
    freqX: 7.5,
    freqZ: 2.0,
    broadFreqX: 4.2,
    sharpness: 1.5,
    ridgeWeight: 0.58,
    farBaseY: 72,
    heightScale: 52,
    foothillStart: 0.45,
    hasFoothillTrees: true,
    rockLine: 0.90,
    rockSlope: 2.0,
    hazeStrength: 0.44,
    hazeColor: hex('#9db0bf'),
    valleyMistColor: hex('#b4c4d0'),
    rimColor: hex('#b5c9c0'),
    rockRamp: [hex('#445661'), hex('#5a6e78'), hex('#738891'), hex('#8fa2ab')],
    midMountainRamp: [hex('#3c575c'), hex('#4d6b6e'), hex('#638282'), hex('#7d9b98')],
    foothillRamp: [hex('#1c3828'), hex('#264c34'), hex('#336243'), hex('#447853'), hex('#578e65')],
  },

  coastal: {
    seed: 606,
    freqX: 8.0,
    freqZ: 2.1,
    broadFreqX: 4.5,
    sharpness: 1.75,
    ridgeWeight: 0.68,
    farBaseY: 72,
    heightScale: 54,
    foothillStart: 0.54,
    hasFoothillTrees: false,
    rockLine: 0.58,
    rockSlope: 1.25,
    hazeStrength: 0.36,
    hazeColor: hex('#95c4e2'),
    valleyMistColor: hex('#abd2eb'),
    rimColor: hex('#dbeaf4'),
    waterLevelY: 98,
    waterSlice: 42,
    waterRamp: [hex('#1874b5'), hex('#248ed1'), hex('#41aae4')],
    waterSparkle: hex('#bce8fc'),
    rockRamp: [hex('#5e6d7a'), hex('#788794'), hex('#96a3ad'), hex('#b5bfc7')],
    midMountainRamp: [hex('#496e7d'), hex('#5e8591'), hex('#779da6'), hex('#94b6bc')],
    foothillRamp: [hex('#24573e'), hex('#326e4e'), hex('#448760'), hex('#5ca075')],
    modifyHeight(u, z, elev) {
      const zBay = smoothstep(0.32, 0.56, z);
      if (zBay > 0) {
        const d1 = periodicDist(u, 0.25);
        const d2 = periodicDist(u, 0.68);
        const carve = (Math.exp(-(d1 * d1) / (0.09 * 0.09)) * 0.90 +
                       Math.exp(-(d2 * d2) / (0.08 * 0.08)) * 0.88) * zBay;
        elev *= (1 - clamp(carve, 0, 0.96));
      }
      return elev;
    },
  },

  roubaix: {
    seed: 707,
    freqX: 6.0,
    freqZ: 1.6,
    broadFreqX: 3.5,
    sharpness: 1.35,
    ridgeWeight: 0.42,
    farBaseY: 84,
    heightScale: 30,
    foothillStart: 0.42,
    hasFoothillTrees: true,
    rockLine: 0.95,
    rockSlope: 2.4,
    hazeStrength: 0.50,
    hazeColor: hex('#aab7c4'),
    valleyMistColor: hex('#becad4'),
    rimColor: hex('#c7d1d9'),
    rockRamp: [hex('#58636d'), hex('#6e7982'), hex('#859099'), hex('#9ea8b0')],
    midMountainRamp: [hex('#5a6b6e'), hex('#6e7f80'), hex('#859694'), hex('#9eada9')],
    foothillRamp: [hex('#34472c'), hex('#445c38'), hex('#587347'), hex('#6e8a59')],
    modifyHeight(u, z, elev) {
      // One subtle distant Northern French mining slag heap (terril) on the far horizon!
      const dTerril = periodicDist(u, 0.61);
      const zTerril = Math.exp(-Math.pow((z - 0.35) / 0.16, 2));
      elev += Math.exp(-(dTerril * dTerril) / (0.022 * 0.022)) * 0.38 * zTerril;
      return elev;
    },
  },

  classic: {
    seed: 808,
    freqX: 7.5,
    freqZ: 2.0,
    broadFreqX: 4.5,
    sharpness: 1.55,
    ridgeWeight: 0.60,
    farBaseY: 72,
    heightScale: 52,
    foothillStart: 0.52,
    hasFoothillTrees: true,
    rockLine: 0.78,
    rockSlope: 1.5,
    hazeStrength: 0.40,
    hazeColor: hex('#9bc2df'),
    valleyMistColor: hex('#b3d2e8'),
    rimColor: hex('#cfe2ee'),
    rockRamp: [hex('#4e6478'), hex('#647b8f'), hex('#7d94a6'), hex('#98aebf')],
    midMountainRamp: [hex('#446b75'), hex('#57818a'), hex('#6e989e'), hex('#8ab0b5')],
    foothillRamp: [hex('#1d4b31'), hex('#29623f'), hex('#387a4f'), hex('#4b9362'), hex('#61ab76')],
  },

  poland: {
    seed: 909,
    freqX: 8.2,
    freqZ: 2.1,
    broadFreqX: 4.2,
    sharpness: 1.65,
    ridgeWeight: 0.58,
    farBaseY: 76,
    heightScale: 42, // gentle distant Beskid / Carpathian foothills behind Polish plains
    foothillStart: 0.48,
    hasFoothillTrees: true,
    snowLine: 1.5,
    snowMaxSlope: 0,
    rockLine: 0.84,
    rockSlope: 1.8,
    hazeStrength: 0.40,
    hazeColor: hex('#9ec2de'),
    valleyMistColor: hex('#b9d6eb'),
    rimColor: hex('#dce9f3'),
    snowRamp: [hex('#8aa4ba'), hex('#a3bbd0'), hex('#bdd1e2'), hex('#d8e6f0')],
    rockRamp: [hex('#3c5266'), hex('#50697d'), hex('#698296'), hex('#859db0'), hex('#a4b9c9')],
    midMountainRamp: [hex('#2d5254'), hex('#3d6969'), hex('#53827e'), hex('#6e9c96')],
    foothillRamp: [hex('#193d24'), hex('#245431'), hex('#326e3f'), hex('#43874e'), hex('#58a05f')],
  },

  france: {
    seed: 1010,
    freqX: 6.8,
    freqZ: 1.8,
    broadFreqX: 3.6,
    sharpness: 1.42,
    ridgeWeight: 0.44,
    farBaseY: 82,
    heightScale: 32, // gentle distant French hills & Vosges/Burgundy ridges (Alpine stages use alpine theme)
    foothillStart: 0.44,
    hasFoothillTrees: true,
    snowLine: 1.5,
    snowMaxSlope: 0,
    rockLine: 0.92,
    rockSlope: 2.2,
    hazeStrength: 0.44,
    hazeColor: hex('#a8c7df'),
    valleyMistColor: hex('#c2d9ea'),
    rimColor: hex('#dce9f2'),
    snowRamp: [hex('#90a6b8'), hex('#a7bac9'), hex('#c0d0dc'), hex('#d8e3ec')],
    rockRamp: [hex('#4e667c'), hex('#637d94'), hex('#7c95ab'), hex('#97aec2'), hex('#b3c5d4')],
    midMountainRamp: [hex('#3f686d'), hex('#527f81'), hex('#699795'), hex('#83afab')],
    foothillRamp: [hex('#275427'), hex('#356c30'), hex('#46853c'), hex('#5c9d4a'), hex('#75b45c')],
  },

  poyang: {
    seed: 1111,
    freqX: 9.5,
    freqZ: 2.2,
    broadFreqX: 5.0,
    sharpness: 1.95,
    ridgeWeight: 0.75,
    farBaseY: 68,
    heightScale: 62,
    foothillStart: 0.56,
    hasFoothillTrees: true,
    rockLine: 0.66,
    rockSlope: 1.3,
    hazeStrength: 0.45,
    hazeColor: hex('#9bc7c9'),
    valleyMistColor: hex('#b4d8d8'),
    rimColor: hex('#cfe6e4'),
    waterLevelY: 100,
    waterSlice: 44,
    waterRamp: [hex('#21889e'), hex('#32a1b5'), hex('#4dbac9')],
    waterSparkle: hex('#b5eef4'),
    rockRamp: [hex('#3c686e'), hex('#4f7e84'), hex('#67969c'), hex('#84b0b5')],
    midMountainRamp: [hex('#356664'), hex('#487d79'), hex('#5f9690'), hex('#7bb0a9')],
    foothillRamp: [hex('#194a36'), hex('#246145'), hex('#327b56'), hex('#45966a'), hex('#5cb07f')],
    modifyHeight(u, z, elev) {
      const zBay = smoothstep(0.38, 0.60, z);
      if (zBay > 0) {
        const d1 = periodicDist(u, 0.30);
        const d2 = periodicDist(u, 0.74);
        const carve = (Math.exp(-(d1 * d1) / (0.08 * 0.08)) * 0.86 +
                       Math.exp(-(d2 * d2) / (0.075 * 0.075)) * 0.84) * zBay;
        elev *= (1 - clamp(carve, 0, 0.94));
      }
      return elev;
    },
  },

  croatia: {
    seed: 1212,
    freqX: 10.0,
    freqZ: 2.4,
    broadFreqX: 5.0,
    sharpness: 2.05,
    ridgeWeight: 0.78,
    farBaseY: 66,
    heightScale: 66,
    foothillStart: 0.56,
    hasFoothillTrees: false,
    rockLine: 0.42,
    rockSlope: 1.05,
    hazeStrength: 0.36,
    hazeColor: hex('#9fc0d6'),
    valleyMistColor: hex('#b8d2e2'),
    rimColor: hex('#dce6ec'),
    waterLevelY: 100,
    waterSlice: 44,
    waterRamp: [hex('#167cc4'), hex('#2494db'), hex('#41adeb')],
    waterSparkle: hex('#bde8fc'),
    rockRamp: [hex('#5e6c7c'), hex('#778594'), hex('#94a0ad'), hex('#b2bcc6'), hex('#cdd4dc')],
    midMountainRamp: [hex('#5d6e68'), hex('#73857c'), hex('#8d9d92'), hex('#a9b6aa')],
    foothillRamp: [hex('#4d5e37'), hex('#637544'), hex('#7c8c53'), hex('#96a366')],
    modifyHeight(u, z, elev) {
      const zBay = smoothstep(0.36, 0.58, z);
      if (zBay > 0) {
        const d1 = periodicDist(u, 0.45);
        const d2 = periodicDist(u, 0.88);
        const carve = (Math.exp(-(d1 * d1) / (0.095 * 0.095)) * 0.88 +
                       Math.exp(-(d2 * d2) / (0.07 * 0.07)) * 0.84) * zBay;
        elev *= (1 - clamp(carve, 0, 0.94));
      }
      return elev;
    },
  },
};

// Midground Theme Configurations (ALL 12 themes, 2880x220, grounded regional detail)
const MID_CONFIGS = {
  kyushu: {
    seed: 2101,
    freqX: 9.0,
    freqZ: 2.6,
    sharpness: 1.55,
    ridgeMix: 0.54,
    farBaseY: 54,
    heightScale: 58,
    meadowApron: hex('#398b04'),
    meadowStripe: hex('#317a04'),
    hazeStrength: 0.24,
    hazeColor: hex('#6fa388'),
    forestThreshold: 0.52,
    forestFreqX: 12,
    hasTerraces: true,
    terraceSteps: 24,
    terraceMaxForest: 0.48,
    terraceWallColor: hex('#1e5208'),
    terraceRamp: [hex('#2e7a0c'), hex('#439c14'), hex('#5eb81d'), hex('#78cc2b')],
    hillRamp: [hex('#1c520d'), hex('#296e10'), hex('#3b8d12'), hex('#51ab19'), hex('#6ac225')],
    forestRamp: [hex('#103119'), hex('#194722'), hex('#245f2c'), hex('#327837'), hex('#449144')],
    autumnAccent: [hex('#c93a1d'), hex('#e09018')], // natural autumn momiji & ginkgo pockets inside cedar woods
    autumnThreshold: 0.62,
    houseStyle: { w: 9, h: 5, roofH: 3, wallSun: hex('#e5dfd0'), wallShade: hex('#b5ae9e'), roofSun: hex('#3b4652'), roofShade: hex('#232a33'), win: hex('#2b333d'), shadow: hex('#1b4704') },
    barnStyle: { w: 10, h: 5, roofH: 3, wallSun: hex('#785c42'), wallShade: hex('#523d2b'), roofSun: hex('#46505c'), roofShade: hex('#2a313a'), win: hex('#261d15'), shadow: hex('#1b4704') },
    accentTree: { kind: 'conifer', pal: { trunk: hex('#3d2b1f'), sun: hex('#3c7d36'), mid: hex('#255c27'), deep: hex('#153b1a') } },
    groveChance: 0.82,
    regionalGroves: [
      { kind: 'bamboo', count: 3, spacing: 5, height: 9, pal: { trunk: hex('#3c6e1b'), sun: hex('#7cc42b'), mid: hex('#4f991a'), deep: hex('#2e630f') } },
      { kind: 'broadleaf', count: 3, spacing: 6, height: 7, pal: { trunk: hex('#422c1d'), sun: hex('#e05224'), mid: hex('#b83118'), deep: hex('#7a1e10') } },
      { kind: 'conifer', count: 4, spacing: 5, height: 9, pal: { trunk: hex('#3b281c'), sun: hex('#3b7834'), mid: hex('#245725'), deep: hex('#143819') } },
    ],
  },

  gyeongnam: {
    seed: 2202,
    freqX: 8.5,
    freqZ: 2.5,
    sharpness: 1.65,
    ridgeMix: 0.60,
    farBaseY: 56,
    heightScale: 54,
    meadowApron: hex('#1f7a38'),
    meadowStripe: hex('#19692f'),
    hazeStrength: 0.26,
    hazeColor: hex('#689ea8'),
    forestThreshold: 0.46,
    forestFreqX: 11,
    waterLevelY: 82,
    waterSlice: 25,
    waterRamp: [hex('#1c6a96'), hex('#2882b0'), hex('#3d9bc4')],
    waterSparkle: hex('#a8ddf5'),
    shoreColor: hex('#c7d4c2'),
    rockSlope: 1.45,
    rockRamp: [hex('#4a5c5e'), hex('#637575'), hex('#7e8f8c'), hex('#9aa8a4')],
    hillRamp: [hex('#164d2b'), hex('#1e6635'), hex('#298242'), hex('#3b9c52'), hex('#51b366')],
    forestRamp: [hex('#0f3822'), hex('#174f2d'), hex('#21693a'), hex('#2f8249'), hex('#429a5c')],
    houseStyle: { w: 8, h: 4, roofH: 2, wallSun: hex('#e8e5dc'), wallShade: hex('#bbb8ae'), roofSun: hex('#2f649e'), roofShade: hex('#1f446e'), win: hex('#25313d'), shadow: hex('#124a22') },
    barnStyle: { w: 8, h: 4, roofH: 2, wallSun: hex('#e5e2d9'), wallShade: hex('#b8b5ab'), roofSun: hex('#b54632'), roofShade: hex('#822f20'), win: hex('#25313d'), shadow: hex('#124a22') },
    accentTree: { kind: 'conifer', pal: { trunk: hex('#423023'), sun: hex('#378548'), mid: hex('#226334'), deep: hex('#134222') } },
    groveChance: 0.85,
    regionalGroves: [
      { kind: 'conifer', count: 4, spacing: 5, height: 8, pal: { trunk: hex('#423023'), sun: hex('#398a4a'), mid: hex('#236635'), deep: hex('#134523') } },
    ],
    modifyHeight(u, z, elev) {
      // Scenic South Sea coastal coves opening at u ~ 0.28 and u ~ 0.74
      if (z < 0.72) {
        const d1 = periodicDist(u, 0.28);
        const d2 = periodicDist(u, 0.74);
        const cove = Math.exp(-(d1 * d1) / (0.062 * 0.062)) * 0.84 +
                     Math.exp(-(d2 * d2) / (0.055 * 0.055)) * 0.80;
        elev *= (1 - clamp(cove, 0, 0.90));
      }
      return elev;
    },
  },

  poland: {
    seed: 2303,
    freqX: 7.0,
    freqZ: 2.1,
    sharpness: 1.38,
    ridgeMix: 0.36,
    farBaseY: 66,
    heightScale: 32, // broad gently rolling Polish farmland
    meadowApron: hex('#3d8824'),
    meadowStripe: hex('#33761e'),
    hazeStrength: 0.26,
    hazeColor: hex('#86aba2'),
    forestThreshold: 0.58,
    forestFreqX: 11,
    hasPatchwork: true,
    fieldFreqX: 24,
    fieldFreqZ: 5.5,
    hedgeWidth: 0.06,
    hedgeColor: [hex('#2d6620'), hex('#1b4515')],
    hillRamp: [hex('#255c1c'), hex('#337522'), hex('#449129'), hex('#59ab33'), hex('#72bf41')],
    fieldRampA: [hex('#8c7a2c'), hex('#a89436'), hex('#c7b144'), hex('#dec95b')], // Polish golden wheat
    fieldRampB: [hex('#306b21'), hex('#40852a'), hex('#529e34'), hex('#69b543')], // lush clover
    fieldRampC: [hex('#5e4e34'), hex('#756242'), hex('#8f7852'), hex('#a68e66')], // tilled farmland
    forestRamp: [hex('#14381b'), hex('#1d4f24'), hex('#28692f'), hex('#36823c'), hex('#499b4d')],
    houseStyle: { w: 9, h: 5, roofH: 3, wallSun: hex('#e6dfd1'), wallShade: hex('#b8b0a0'), roofSun: hex('#9e4229'), roofShade: hex('#6e2b19'), win: hex('#2b2f36'), shadow: hex('#215216') },
    barnStyle: { w: 11, h: 5, roofH: 3, wallSun: hex('#8c6746'), wallShade: hex('#61452d'), roofSun: hex('#5e4e44'), roofShade: hex('#3d322b'), win: hex('#291d14'), shadow: hex('#215216') },
    accentTree: { kind: 'broadleaf', pal: { trunk: hex('#453222'), sun: hex('#5ea339'), mid: hex('#3d7d26'), deep: hex('#245418') } },
    groveChance: 0.83,
    regionalGroves: [
      { kind: 'conifer', count: 4, spacing: 5, height: 9, pal: { trunk: hex('#3b2a1d'), sun: hex('#3c7d36'), mid: hex('#255c24'), deep: hex('#153d18') } },
      { kind: 'broadleaf', count: 3, spacing: 6, height: 8, pal: { trunk: hex('#d9d4c7'), sun: hex('#6db342'), mid: hex('#4b8c2c'), deep: hex('#2d611c') } }, // silver birch!
    ],
  },

  france: {
    seed: 2404,
    freqX: 6.4,
    freqZ: 1.9,
    sharpness: 1.32,
    ridgeMix: 0.28,
    farBaseY: 72,
    heightScale: 24, // broad, gently undulating French agricultural farmland plains!
    meadowApron: hex('#498212'),
    meadowStripe: hex('#3d700e'),
    hazeStrength: 0.28,
    hazeColor: hex('#a1b894'),
    forestThreshold: 0.64,
    forestFreqX: 11,
    hasPatchwork: true,
    fieldFreqX: 28,
    fieldFreqZ: 6.2,
    hedgeWidth: 0.065, // authentic French bocage hedgerows
    hedgeColor: [hex('#346110'), hex('#1f4008')],
    hillRamp: [hex('#2d590e'), hex('#3d7312'), hex('#518f17'), hex('#68aa21'), hex('#82bf30')],
    fieldRampA: [hex('#9e8729'), hex('#b89e34'), hex('#d1b743'), hex('#e3cb59')], // golden French wheat & barley
    fieldRampB: [hex('#3a6912'), hex('#4d8518'), hex('#62a122'), hex('#7ab830')], // green pasture & vineyards
    fieldRampC: [hex('#756645'), hex('#8c7b55'), hex('#a39067'), hex('#b8a57a')], // warm plowed loam & harvested hay
    forestRamp: [hex('#1a3d14'), hex('#25541c'), hex('#336e24'), hex('#44872e'), hex('#59a13c')],
    houseStyle: { w: 9, h: 5, roofH: 3, wallSun: hex('#e6dcc6'), wallShade: hex('#bfb299'), roofSun: hex('#b55e3b'), roofShade: hex('#823f24'), win: hex('#333840'), shadow: hex('#284f0a') },
    barnStyle: { w: 11, h: 5, roofH: 3, wallSun: hex('#d6cbb4'), wallShade: hex('#a89d87'), roofSun: hex('#6c6e75'), roofShade: hex('#484a52'), win: hex('#2d3138'), shadow: hex('#284f0a') },
    accentTree: { kind: 'broadleaf', pal: { trunk: hex('#4d3927'), sun: hex('#68a32b'), mid: hex('#477d1c'), deep: hex('#2a520e') } },
    groveChance: 0.80,
    regionalGroves: [
      { kind: 'poplar', count: 5, spacing: 5, height: 10, pal: { trunk: hex('#4a3929'), sun: hex('#6aa632'), mid: hex('#497d20'), deep: hex('#2d5412') } },
      { kind: 'broadleaf', count: 3, spacing: 7, height: 8, pal: { trunk: hex('#4d3927'), sun: hex('#659c2a'), mid: hex('#45751b'), deep: hex('#294d0e') } },
    ],
  },

  strade: {
    seed: 2505,
    freqX: 8.2,
    freqZ: 2.5,
    sharpness: 1.52,
    ridgeMix: 0.52,
    farBaseY: 56,
    heightScale: 54,
    meadowApron: hex('#8a5a26'),
    meadowStripe: hex('#784c1f'),
    hazeStrength: 0.26,
    hazeColor: hex('#bfa884'),
    forestThreshold: 0.64,
    forestFreqX: 12,
    hasPatchwork: true,
    fieldFreqX: 22,
    fieldFreqZ: 5.0,
    hedgeWidth: 0.05,
    hedgeColor: [hex('#5c5928'), hex('#3d3d18')],
    hasGravelLanes: true, // winding white Strade Bianche farm lanes!
    gravelColor: [hex('#e6dbc5'), hex('#c2b499')],
    hillRamp: [hex('#5e431f'), hex('#785728'), hex('#966e33'), hex('#b38742'), hex('#cca156')],
    fieldRampA: [hex('#8c6d28'), hex('#a88632'), hex('#c4a03f'), hex('#dbb853')], // golden Tuscan wheat
    fieldRampB: [hex('#5d612a'), hex('#737836'), hex('#8c9145'), hex('#a5a858')], // olive slopes
    fieldRampC: [hex('#734625'), hex('#8c572e'), hex('#a66a3a'), hex('#bd7f4c')], // Crete Senesi sienna earth
    forestRamp: [hex('#2d401e'), hex('#3d5428'), hex('#4f6b35'), hex('#648245'), hex('#7b9959')],
    houseStyle: { w: 9, h: 6, roofH: 2, wallSun: hex('#e6d3b3'), wallShade: hex('#bda786'), roofSun: hex('#b85230'), roofShade: hex('#85361d'), win: hex('#3b2d22'), shadow: hex('#523414') },
    barnStyle: { w: 11, h: 5, roofH: 2, wallSun: hex('#d9c29e'), wallShade: hex('#b09876'), roofSun: hex('#a64a2b'), roofShade: hex('#75301a'), win: hex('#3b2d22'), shadow: hex('#523414') },
    accentTree: { kind: 'cypress', pal: { trunk: hex('#3d2c1e'), sun: hex('#3f5e2c'), mid: hex('#2a421d'), deep: hex('#182910') } },
    groveChance: 0.78,
    regionalGroves: [
      { kind: 'cypress', count: 5, spacing: 5, height: 11, pal: { trunk: hex('#3d2c1e'), sun: hex('#43632e'), mid: hex('#2b451e'), deep: hex('#182910') } },
      { kind: 'broadleaf', count: 4, spacing: 6, height: 6, pal: { trunk: hex('#4d3c2b'), sun: hex('#8a9c65'), mid: hex('#6c7d4d'), deep: hex('#4d5c35') } }, // silver-green olives
    ],
  },

  croatia: {
    seed: 2606,
    freqX: 8.8,
    freqZ: 2.5,
    sharpness: 1.65,
    ridgeMix: 0.58,
    farBaseY: 56,
    heightScale: 54,
    meadowApron: hex('#9c8f3d'),
    meadowStripe: hex('#8b7f35'),
    hazeStrength: 0.26,
    hazeColor: hex('#b5b99e'),
    forestThreshold: 0.62,
    forestFreqX: 12,
    hasPatchwork: true,
    fieldFreqX: 22,
    fieldFreqZ: 5.0,
    hedgeWidth: 0.055,
    hedgeColor: [hex('#d4cfc2'), hex('#9e9a8d')], // authentic pale Dalmatian dry-stone suhozid walls!
    rockSlope: 1.25,
    rockRamp: [hex('#7a7d76'), hex('#94968e'), hex('#b0b0a7'), hex('#cccbc0')],
    waterLevelY: 84,
    waterSlice: 24,
    waterRamp: [hex('#167cc4'), hex('#2494db'), hex('#42aef0')],
    waterSparkle: hex('#bde8fc'),
    shoreColor: hex('#dedad0'),
    hillRamp: [hex('#665e28'), hex('#7f7531'), hex('#998d3c'), hex('#b3a64b'), hex('#c9bc5f')],
    fieldRampA: [hex('#7d6f32'), hex('#96863d'), hex('#b09e4a'), hex('#c7b45c')],
    fieldRampB: [hex('#5e6b32'), hex('#73823e'), hex('#8a994d'), hex('#a1b060')],
    fieldRampC: [hex('#8c7a48'), hex('#a39058'), hex('#baaa6c'), hex('#cfc082')],
    forestRamp: [hex('#344a24'), hex('#45612f'), hex('#59783d'), hex('#6f914e')],
    houseStyle: { w: 8, h: 5, roofH: 2, wallSun: hex('#ede9df'), wallShade: hex('#c4bfb4'), roofSun: hex('#c45735'), roofShade: hex('#8f3a20'), win: hex('#33363b'), shadow: hex('#5e5623') },
    accentTree: { kind: 'cypress', pal: { trunk: hex('#423426'), sun: hex('#466931'), mid: hex('#2f4a20'), deep: hex('#1c2e12') } },
    groveChance: 0.80,
    regionalGroves: [
      { kind: 'cypress', count: 4, spacing: 5, height: 10, pal: { trunk: hex('#423426'), sun: hex('#466931'), mid: hex('#2f4a20'), deep: hex('#1c2e12') } },
      { kind: 'broadleaf', count: 4, spacing: 6, height: 6, pal: { trunk: hex('#4d4030'), sun: hex('#87995f'), mid: hex('#6b7a4a'), deep: hex('#4d5934') } },
    ],
    modifyHeight(u, z, elev) {
      if (z < 0.68) {
        const d1 = periodicDist(u, 0.42);
        const d2 = periodicDist(u, 0.86);
        const cove = Math.exp(-(d1 * d1) / (0.065 * 0.065)) * 0.85 +
                     Math.exp(-(d2 * d2) / (0.055 * 0.055)) * 0.80;
        elev *= (1 - clamp(cove, 0, 0.92));
      }
      return elev;
    },
  },

  alpine: {
    seed: 2707,
    freqX: 9.2,
    freqZ: 2.6,
    sharpness: 1.72,
    ridgeMix: 0.62,
    farBaseY: 54,
    heightScale: 60,
    meadowApron: hex('#1c6334'),
    meadowStripe: hex('#16522b'),
    hazeStrength: 0.25,
    hazeColor: hex('#6c999c'),
    forestThreshold: 0.48,
    forestFreqX: 12,
    rockSlope: 1.32,
    rockRamp: [hex('#495763'), hex('#627280'), hex('#7e8f9e'), hex('#9cadbc')],
    hillRamp: [hex('#144726'), hex('#1d5e31'), hex('#29783e'), hex('#39914e'), hex('#4eab62')],
    forestRamp: [hex('#0d2b1b'), hex('#143f26'), hex('#1d5432'), hex('#296b40'), hex('#388251')],
    houseStyle: { w: 9, h: 5, roofH: 3, wallSun: hex('#b59065'), wallShade: hex('#856644'), roofSun: hex('#545b63'), roofShade: hex('#363b42'), win: hex('#26211c'), shadow: hex('#0f3d1f') },
    barnStyle: { w: 8, h: 4, roofH: 3, wallSun: hex('#7d5d3e'), wallShade: hex('#573f28'), roofSun: hex('#4e545c'), roofShade: hex('#31353b'), win: hex('#241c15'), shadow: hex('#0f3d1f') },
    accentTree: { kind: 'conifer', pal: { trunk: hex('#3b2a1e'), sun: hex('#2e7044'), mid: hex('#1c5231'), deep: hex('#103620') } },
    groveChance: 0.80,
    regionalGroves: [
      { kind: 'conifer', count: 5, spacing: 4, height: 10, pal: { trunk: hex('#3b2a1e'), sun: hex('#2f7345'), mid: hex('#1d5432'), deep: hex('#103620') } },
    ],
  },

  ardennes: {
    seed: 2808,
    freqX: 8.6,
    freqZ: 2.5,
    sharpness: 1.56,
    ridgeMix: 0.54,
    farBaseY: 54,
    heightScale: 56,
    meadowApron: hex('#2a6c2e'),
    meadowStripe: hex('#225b26'),
    hazeStrength: 0.28,
    hazeColor: hex('#799694'),
    forestThreshold: 0.44, // densely wooded Wallonian valleys!
    forestFreqX: 11,
    hasPatchwork: true,
    fieldFreqX: 20,
    fieldFreqZ: 4.5,
    hedgeWidth: 0.07,
    hedgeColor: [hex('#214f23'), hex('#143616')],
    hillRamp: [hex('#1c4d21'), hex('#27632b'), hex('#357d38'), hex('#479648'), hex('#5cad5a')],
    fieldRampA: [hex('#2e6b2d'), hex('#3d8239'), hex('#4f9948'), hex('#63b05a')],
    fieldRampB: [hex('#497330'), hex('#5c8a3d'), hex('#71a14d'), hex('#88b861')],
    fieldRampC: [hex('#3c6129'), hex('#4d7835'), hex('#618f44'), hex('#76a656')],
    forestRamp: [hex('#112e1a'), hex('#194224'), hex('#245930'), hex('#31703e'), hex('#42874e')],
    houseStyle: { w: 9, h: 5, roofH: 3, wallSun: hex('#d4d2cc'), wallShade: hex('#a6a49e'), roofSun: hex('#404954'), roofShade: hex('#282f38'), win: hex('#22272e'), shadow: hex('#17421a') },
    accentTree: { kind: 'broadleaf', pal: { trunk: hex('#3d2f23'), sun: hex('#43823d'), mid: hex('#2b612a'), deep: hex('#18401b') } },
    groveChance: 0.82,
    regionalGroves: [
      { kind: 'broadleaf', count: 4, spacing: 6, height: 9, pal: { trunk: hex('#3d2f23'), sun: hex('#478741'), mid: hex('#2e632d'), deep: hex('#1a421d') } },
      { kind: 'conifer', count: 4, spacing: 5, height: 9, pal: { trunk: hex('#38291e'), sun: hex('#346e38'), mid: hex('#204f26'), deep: hex('#123318') } },
    ],
  },

  roubaix: {
    seed: 2909,
    freqX: 6.5,
    freqZ: 2.0,
    sharpness: 1.35,
    ridgeMix: 0.35,
    farBaseY: 70,
    heightScale: 26, // authentic broad flat northern French / Flemish agricultural plain!
    meadowApron: hex('#3f6212'),
    meadowStripe: hex('#355310'),
    hazeStrength: 0.30,
    hazeColor: hex('#909e94'),
    forestThreshold: 0.68,
    forestFreqX: 12,
    hasPatchwork: true,
    fieldFreqX: 28,
    fieldFreqZ: 6.0,
    hedgeWidth: 0.06,
    hedgeColor: [hex('#344d15'), hex('#21330c')],
    hillRamp: [hex('#2d4711'), hex('#3d5e15'), hex('#4f781c'), hex('#649126'), hex('#7ba834')],
    fieldRampA: [hex('#5e492e'), hex('#735b3a'), hex('#8a6e48'), hex('#a1835a')], // tilled Picardie loam
    fieldRampB: [hex('#7d7533'), hex('#968d3f'), hex('#b0a54d'), hex('#c7bc5f')], // pale northern wheat
    fieldRampC: [hex('#3c591a'), hex('#4d7022'), hex('#60872c'), hex('#769e3a')], // winter barley
    forestRamp: [hex('#203614'), hex('#2d4a1b'), hex('#3c6124'), hex('#4e7830')],
    houseStyle: { w: 10, h: 5, roofH: 3, wallSun: hex('#a8513b'), wallShade: hex('#7a3726'), roofSun: hex('#4d494a'), roofShade: hex('#302d2e'), win: hex('#24262b'), shadow: hex('#263d0b') }, // Flemish red-brick farmhouse!
    barnStyle: { w: 12, h: 5, roofH: 3, wallSun: hex('#994a36'), wallShade: hex('#6e3222'), roofSun: hex('#5e534d'), roofShade: hex('#3d3531'), win: hex('#241d19'), shadow: hex('#263d0b') },
    accentTree: { kind: 'poplar', pal: { trunk: hex('#453a2e'), sun: hex('#61852e'), mid: hex('#45631e'), deep: hex('#2c4212') } },
    groveChance: 0.78,
    regionalGroves: [
      { kind: 'poplar', count: 6, spacing: 5, height: 11, pal: { trunk: hex('#453a2e'), sun: hex('#658a30'), mid: hex('#486620'), deep: hex('#2d4512') } },
    ],
  },

  poyang: {
    seed: 3010,
    freqX: 8.6,
    freqZ: 2.5,
    sharpness: 1.58,
    ridgeMix: 0.54,
    farBaseY: 56,
    heightScale: 52,
    meadowApron: hex('#358830'),
    meadowStripe: hex('#2c7528'),
    hazeStrength: 0.28,
    hazeColor: hex('#7fb5a8'),
    forestThreshold: 0.54,
    forestFreqX: 12,
    hasTerraces: true,
    terraceSteps: 22,
    terraceMaxForest: 0.48,
    terraceWallColor: hex('#225c22'),
    terraceRamp: [hex('#2f7d2f'), hex('#42993d'), hex('#5bb34f'), hex('#77c967')],
    waterLevelY: 84,
    waterSlice: 25,
    waterRamp: [hex('#21889e'), hex('#32a1b5'), hex('#4dbac9')],
    waterSparkle: hex('#b5eef4'),
    shoreColor: hex('#659c5b'), // marshy reed bank
    hillRamp: [hex('#1f5922'), hex('#2b732c'), hex('#3a8f38'), hex('#4eab48'), hex('#66c25d')],
    forestRamp: [hex('#123b21'), hex('#1b522c'), hex('#276b39'), hex('#358549'), hex('#489e5d')],
    houseStyle: { w: 8, h: 5, roofH: 3, wallSun: hex('#eceae2'), wallShade: hex('#c2c0b8'), roofSun: hex('#44505c'), roofShade: hex('#2a323b'), win: hex('#262d36'), shadow: hex('#1c521b') },
    accentTree: { kind: 'bamboo', pal: { trunk: hex('#3b6e26'), sun: hex('#75ba47'), mid: hex('#4d9130'), deep: hex('#2e611c') } },
    groveChance: 0.82,
    regionalGroves: [
      { kind: 'bamboo', count: 4, spacing: 5, height: 10, pal: { trunk: hex('#3b6e26'), sun: hex('#75ba47'), mid: hex('#4d9130'), deep: hex('#2e611c') } },
      { kind: 'broadleaf', count: 3, spacing: 7, height: 8, pal: { trunk: hex('#453526'), sun: hex('#56a34e'), mid: hex('#387d36'), deep: hex('#215422') } },
    ],
    modifyHeight(u, z, elev) {
      if (z < 0.70) {
        const d1 = periodicDist(u, 0.32);
        const d2 = periodicDist(u, 0.78);
        const lake = Math.exp(-(d1 * d1) / (0.075 * 0.075)) * 0.86 +
                     Math.exp(-(d2 * d2) / (0.065 * 0.065)) * 0.82;
        elev *= (1 - clamp(lake, 0, 0.92));
      }
      return elev;
    },
  },

  coastal: {
    seed: 3111,
    freqX: 8.4,
    freqZ: 2.4,
    sharpness: 1.60,
    ridgeMix: 0.56,
    farBaseY: 56,
    heightScale: 52,
    meadowApron: hex('#257d42'),
    meadowStripe: hex('#1f6c38'),
    hazeStrength: 0.25,
    hazeColor: hex('#7eb0bf'),
    forestThreshold: 0.56,
    forestFreqX: 11,
    rockSlope: 1.38,
    rockRamp: [hex('#6d7370'), hex('#878d88'), hex('#a3a8a0'), hex('#c0c4ba')],
    waterLevelY: 82,
    waterSlice: 24,
    waterRamp: [hex('#167cc4'), hex('#2494db'), hex('#42aef0')],
    waterSparkle: hex('#bde8fc'),
    shoreColor: hex('#e6dec8'),
    hillRamp: [hex('#1a542e'), hex('#246e3b'), hex('#328a4b'), hex('#45a65e'), hex('#5dbf75')],
    forestRamp: [hex('#123d23'), hex('#1b5430'), hex('#276e3f'), hex('#368750')],
    houseStyle: { w: 8, h: 5, roofH: 2, wallSun: hex('#f2f0ea'), wallShade: hex('#c9c7c0'), roofSun: hex('#c45a3b'), roofShade: hex('#8f3d25'), win: hex('#2c3a47'), shadow: hex('#164d28') },
    accentTree: { kind: 'broadleaf', pal: { trunk: hex('#4d3c2b'), sun: hex('#4ea358'), mid: hex('#327d3e'), deep: hex('#1e5428') } },
    groveChance: 0.82,
    regionalGroves: [
      { kind: 'broadleaf', count: 3, spacing: 6, height: 8, pal: { trunk: hex('#4d3c2b'), sun: hex('#52a65c'), mid: hex('#348040'), deep: hex('#1f5729') } },
      { kind: 'cypress', count: 3, spacing: 5, height: 9, pal: { trunk: hex('#423326'), sun: hex('#3e733b'), mid: hex('#285227'), deep: hex('#173618') } },
    ],
    modifyHeight(u, z, elev) {
      if (z < 0.70) {
        const d1 = periodicDist(u, 0.24);
        const d2 = periodicDist(u, 0.66);
        const cove = Math.exp(-(d1 * d1) / (0.075 * 0.075)) * 0.88 +
                     Math.exp(-(d2 * d2) / (0.068 * 0.068)) * 0.84;
        elev *= (1 - clamp(cove, 0, 0.93));
      }
      return elev;
    },
  },

  classic: {
    seed: 3212,
    freqX: 8.2,
    freqZ: 2.4,
    sharpness: 1.52,
    ridgeMix: 0.50,
    farBaseY: 56,
    heightScale: 52,
    meadowApron: hex('#247c37'),
    meadowStripe: hex('#1e6b2f'),
    hazeStrength: 0.25,
    hazeColor: hex('#7ca699'),
    forestThreshold: 0.54,
    forestFreqX: 11,
    hasPatchwork: true,
    fieldFreqX: 24,
    fieldFreqZ: 5.5,
    hedgeWidth: 0.065,
    hedgeColor: [hex('#1c5425'), hex('#113818')],
    hillRamp: [hex('#195226'), hex('#246b31'), hex('#32873e'), hex('#45a34e'), hex('#5cbd64')],
    fieldRampA: [hex('#7e8230'), hex('#999c3c'), hex('#b3b54a'), hex('#c9ca5d')],
    fieldRampB: [hex('#25692d'), hex('#33823a'), hex('#459c49'), hex('#5ab55c')],
    fieldRampC: [hex('#4e7532'), hex('#618c3f'), hex('#76a34f'), hex('#8dba63')],
    forestRamp: [hex('#10381c'), hex('#184f26'), hex('#236933'), hex('#318242'), hex('#439c55')],
    houseStyle: { w: 9, h: 5, roofH: 3, wallSun: hex('#e6e0d5'), wallShade: hex('#bab4a8'), roofSun: hex('#9e4c36'), roofShade: hex('#6e3222'), win: hex('#2b3138'), shadow: hex('#144a20') },
    accentTree: { kind: 'broadleaf', pal: { trunk: hex('#453425'), sun: hex('#4fa148'), mid: hex('#337a32'), deep: hex('#1e5220') } },
    groveChance: 0.83,
    regionalGroves: [
      { kind: 'broadleaf', count: 4, spacing: 6, height: 8, pal: { trunk: hex('#453425'), sun: hex('#52a64b'), mid: hex('#357d34'), deep: hex('#1f5421') } },
    ],
  },
};

// CLI runner: optional filter args (e.g. `node scripts/generateWorldPanoramas.mjs kyushu`)
const args = process.argv.slice(2);
const filterThemes = args.length > 0 ? new Set(args) : null;

const themes = Object.keys(MID_CONFIGS);
for (const theme of themes) {
  if (filterThemes && !filterThemes.has(theme)) continue;

  const farCfg = FAR_CONFIGS[theme];
  if (farCfg) {
    const farCanvas = renderFarMountainPanorama(farCfg);
    const farPath = path.resolve(`public/assets/backgrounds/${theme}/far.png`);
    const bytes = farCanvas.save(farPath);
    console.log(`[FAR] ${theme.padEnd(10)} -> 2880x260 (${(bytes / 1024).toFixed(1)} KB)`);
  }

  const midCfg = MID_CONFIGS[theme];
  const midCanvas = renderMidgroundPanorama(midCfg);
  const midPath = path.resolve(`public/assets/backgrounds/${theme}/mid.png`);
  const bytes = midCanvas.save(midPath);
  console.log(`[MID] ${theme.padEnd(10)} -> 2880x360 (${(bytes / 1024).toFixed(1)} KB)`);
}
