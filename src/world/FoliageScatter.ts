/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Instanced leaf-card forests, roadside shrubs, boulders, LOD 1 distant billboards,
 * and sparse open-farmland props for World Engine V2.
 *
 * Key architecture:
 *  - Procedurally constructs 4 primary low-poly archetypes (`broadleaf_tree`, `conifer_tree`,
 *    `shrub_bush`, `rock_boulder`) plus `lod1_billboard` (> 250 m) and ultra-sparse `farm_prop`
 *    once at boot with zero external `.glb`/image dependencies.
 *  - Uses `applySphericalCanopyNormals(geo, canopyCenter)` so crossed leaf cards shade softly
 *    like volumetric crowns instead of flat facets.
 *  - Extends `THREE.MeshStandardMaterial` via `onBeforeCompile` for GPU wind sway anchored at
 *    trunk bases (`swayWeight` grows quadratically above `y = 1.2`) with per-instance phase from
 *    `instanceMatrix[3].xz`, refracted Earth curvature drop, and matching aerial perspective haze.
 *  - Uses a contiguous zero-fragmentation chunk-slot pool (`FoliagePoolSlotAllocator`) with one
 *    `InstancedMesh` per archetype so all forests, bushes, and rocks stay within 5–6 draw calls.
 */

import * as THREE from 'three';
import type { GraphicsPresetTier } from '../game/render3d/graphicsPresets.ts';
import type { BiomePalette } from './BiomeAtlas.ts';
import {
  FOLIAGE_INSTANCE_STRIDE,
  type ChunkFoliageBuffers,
  type ChunkLod,
} from './terrainTypes.ts';

// ---------------------------------------------------------------------------
// Spherical Canopy Normal Bending (exported for unit tests)
// ---------------------------------------------------------------------------

/**
 * Points every vertex normal smoothly outward from `canopyCenter` with a subtle upward bias
 * so crossed leaf cards shade like soft, sunlit spherical tree crowns rather than flat planes.
 */
export function applySphericalCanopyNormals(
  geo: THREE.BufferGeometry,
  canopyCenter: THREE.Vector3,
  upwardBias = 0.28
): THREE.BufferGeometry {
  const posAttr = geo.getAttribute('position');
  if (!posAttr) return geo;

  const count = posAttr.count;
  const normals = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const dx = posAttr.getX(i) - canopyCenter.x;
    const dy = posAttr.getY(i) - canopyCenter.y;
    const dz = posAttr.getZ(i) - canopyCenter.z;
    let len = Math.hypot(dx, dy, dz);
    let nx = 0;
    let ny = 1;
    let nz = 0;
    if (len > 1e-5) {
      nx = dx / len;
      ny = dy / len + upwardBias;
      nz = dz / len;
      len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
    }
    normals[i * 3] = nx;
    normals[i * 3 + 1] = ny;
    normals[i * 3 + 2] = nz;
  }

  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return geo;
}

// ---------------------------------------------------------------------------
// Contiguous Zero-Fragmentation Chunk-Slot Pool Allocator (unit-testable)
// ---------------------------------------------------------------------------

export interface ChunkSlotSpan {
  key: string;
  start: number;
  count: number;
}

/**
 * Pure contiguous slot allocator backing each `InstancedMesh` pool.
 * On eviction, compacts trailing spans via typed-array `copyWithin` so fragmentation
 * never accumulates and `activeCount` is always exact with zero GC allocations.
 */
export class FoliagePoolSlotAllocator {
  public readonly capacity: number;
  private readonly spans: ChunkSlotSpan[] = [];
  private readonly byKey = new Map<string, number>();
  private activeCount = 0;

  constructor(capacity: number) {
    this.capacity = Math.max(1, Math.floor(capacity));
  }

  public getActiveCount(): number {
    return this.activeCount;
  }

  public getChunkCount(): number {
    return this.spans.length;
  }

  public hasChunk(key: string): boolean {
    return this.byKey.has(key);
  }

  public getSpan(key: string): Readonly<ChunkSlotSpan> | null {
    const idx = this.byKey.get(key);
    return idx !== undefined ? this.spans[idx] : null;
  }

  /**
   * Allocates a contiguous tail slice for `key` (truncating cleanly to remaining capacity).
   * If `key` is already allocated, caller should remove it first.
   */
  public allocate(key: string, requestedCount: number): ChunkSlotSpan | null {
    if (requestedCount <= 0) return null;
    const remaining = this.capacity - this.activeCount;
    if (remaining <= 0) return null;
    const count = Math.min(requestedCount, remaining);
    const span: ChunkSlotSpan = { key, start: this.activeCount, count };
    this.byKey.set(key, this.spans.length);
    this.spans.push(span);
    this.activeCount += count;
    return span;
  }

  /**
   * Removes `key` and returns the compaction range `{ dstStart, srcStart, srcEnd, removedCount }`
   * so the caller can call `copyWithin` directly on matrix/color buffers.
   */
  public remove(key: string): {
    dstStart: number;
    srcStart: number;
    srcEnd: number;
    removedCount: number;
  } | null {
    const idx = this.byKey.get(key);
    if (idx === undefined) return null;

    const span = this.spans[idx];
    const dstStart = span.start;
    const srcStart = span.start + span.count;
    const srcEnd = this.activeCount;
    const removedCount = span.count;

    this.spans.splice(idx, 1);
    this.byKey.delete(key);

    for (let i = idx; i < this.spans.length; i++) {
      this.spans[i].start -= removedCount;
      this.byKey.set(this.spans[i].key, i);
    }
    this.activeCount -= removedCount;

    return { dstStart, srcStart, srcEnd, removedCount };
  }

  public clear(): void {
    this.spans.length = 0;
    this.byKey.clear();
    this.activeCount = 0;
  }
}

// ---------------------------------------------------------------------------
// Preset capacity & scatter density helpers
// ---------------------------------------------------------------------------

export interface FoliagePresetCapacities {
  readonly densityScale: number;
  readonly broadleafMax: number;
  readonly coniferMax: number;
  readonly shrubMax: number;
  readonly rockMax: number;
  readonly billboardMax: number;
  readonly farmPropMax: number;
}

export function getFoliagePresetCapacities(tier: GraphicsPresetTier): FoliagePresetCapacities {
  switch (tier) {
    case 'low':
      return {
        densityScale: 0.55,
        broadleafMax: 1600,
        coniferMax: 2400,
        shrubMax: 1800,
        rockMax: 700,
        billboardMax: 1600,
        farmPropMax: 24,
      };
    case 'medium':
      return {
        densityScale: 0.8,
        broadleafMax: 3000,
        coniferMax: 4800,
        shrubMax: 3200,
        rockMax: 1100,
        billboardMax: 2600,
        farmPropMax: 36,
      };
    case 'high':
      return {
        densityScale: 1.0,
        broadleafMax: 4500,
        coniferMax: 7500,
        shrubMax: 4500,
        rockMax: 1600,
        billboardMax: 3400,
        farmPropMax: 48,
      };
    case 'ultra':
      // Strict <= 26k total active instance budget (sum = 25,948)
      return {
        densityScale: 1.0,
        broadleafMax: 5500,
        coniferMax: 9000,
        shrubMax: 5500,
        rockMax: 2000,
        billboardMax: 3900,
        farmPropMax: 48,
      };
  }
}

// ---------------------------------------------------------------------------
// Deterministic PRNG for procedural foliage meshes & textures
// ---------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Procedural 512x512 Foliage Atlas & 256x256 Distant Billboard Textures
// ---------------------------------------------------------------------------

function createCanvas2D(w: number, h: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return { canvas, ctx };
}

/**
 * Generates a 512x512 2x2 procedural foliage atlas:
 *  - Top-left    (u: 0..0.5, v: 0.5..1.0): Broadleaf leafy cluster (alpha-masked)
 *  - Top-right   (u: 0.5..1, v: 0.5..1.0): Conifer needle branch (alpha-masked)
 *  - Bottom-left (u: 0..0.5, v: 0.0..0.5): Shrub/wildflower sprig (alpha-masked)
 *  - Bottom-right(u: 0.5..1, v: 0.0..0.5): Opaque bark ridges (alpha = 1)
 */
function createFoliageAtlasTexture(maxAnisotropy: number): THREE.Texture {
  const c = createCanvas2D(512, 512);
  if (!c) {
    const fallback = new THREE.DataTexture(new Uint8Array([190, 210, 170, 255]), 1, 1);
    fallback.colorSpace = THREE.SRGBColorSpace;
    fallback.needsUpdate = true;
    return fallback;
  }

  const { canvas, ctx } = c;
  ctx.clearRect(0, 0, 512, 512);
  const rand = mulberry32(4219);

  // ---- Q0 (x: 0..256, y: 0..256 -> UV top-left: u 0..0.5, v 0.5..1.0) Broadleaf Cluster ----
  {
    ctx.save();
    ctx.beginPath();
    ctx.rect(4, 4, 248, 248);
    ctx.clip();

    // Inner dark twigs
    ctx.strokeStyle = 'rgba(72, 60, 44, 0.95)';
    ctx.lineCap = 'round';
    for (let i = 0; i < 6; i++) {
      const ang = -Math.PI * 0.5 + (i - 2.5) * 0.42;
      ctx.lineWidth = 4.5 - Math.abs(i - 2.5) * 0.5;
      ctx.beginPath();
      ctx.moveTo(128, 218);
      ctx.quadraticCurveTo(128 + Math.cos(ang) * 48, 150, 128 + Math.cos(ang) * 92, 118 + Math.sin(ang) * 72);
      ctx.stroke();
    }

    // 116 overlapping ovate leaves forming a dense sunlit organic crown cluster
    for (let i = 0; i < 116; i++) {
      const r = Math.sqrt(rand()) * 98;
      const th = rand() * Math.PI * 2;
      const lx = 128 + Math.cos(th) * r * 1.06;
      const ly = 126 + Math.sin(th) * r * 0.98;
      const rx = 13 + rand() * 14;
      const ry = 7.5 + rand() * 8;
      const rot = th + (rand() - 0.5) * 1.2;

      const distNorm = r / 98;
      const sunTop = Math.max(0, 1.0 - (ly - 26) / 200);
      const shade = Math.round(126 + distNorm * 66 + sunTop * 38 + (rand() - 0.5) * 28);
      const red = Math.min(255, Math.round(shade * (0.95 + sunTop * 0.09)));
      const green = Math.min(255, Math.round(shade * 1.12));
      const blue = Math.round(shade * 0.72);

      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(rot);
      ctx.fillStyle = `rgb(${red}, ${green}, ${blue})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();

      // Subtle warm sunlit midrib highlight
      ctx.strokeStyle = `rgba(248, 255, 205, 0.28)`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-rx * 0.65, 0);
      ctx.lineTo(rx * 0.65, 0);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  // ---- Q1 (x: 256..512, y: 0..256 -> UV top-right: u 0.5..1.0, v 0.5..1.0) Conifer Needles ----
  {
    ctx.save();
    ctx.beginPath();
    ctx.rect(260, 4, 248, 248);
    ctx.clip();

    const cx = 384;
    // Central woody bough + lateral shoots
    ctx.strokeStyle = 'rgb(90, 72, 54)';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx, 242);
    ctx.lineTo(cx, 26);
    ctx.stroke();

    // Layered pine/spruce needle fans radiating outward and upward
    for (let row = 0; row < 26; row++) {
      const t = row / 25;
      const yBase = 234 - t * 204;
      const span = (1.0 - t * 0.72) * 102 + 12;
      for (let side = -1; side <= 1; side += 2) {
        const subCount = 7;
        for (let s = 0; s < subCount; s++) {
          const sf = (s + rand() * 0.6) / subCount;
          const x0 = cx + side * sf * span * 0.75;
          const y0 = yBase - sf * 22;
          const needleLen = (18 + rand() * 18) * (1.0 - t * 0.35);
          const ang = -Math.PI * 0.5 + side * (0.55 + sf * 0.55 + (rand() - 0.5) * 0.25);
          const lum = Math.round(128 + sf * 74 + (1 - t) * 14 + (rand() - 0.5) * 26);
          ctx.strokeStyle = `rgb(${Math.round(lum * 0.88)}, ${Math.min(255, Math.round(lum * 1.08))}, ${Math.round(lum * 0.92)})`;
          ctx.lineWidth = 3.2 + (1 - sf) * 2.2;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x0 + Math.cos(ang) * needleLen, y0 + Math.sin(ang) * needleLen);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  // ---- Q2 (x: 0..256, y: 256..512 -> UV bottom-left: u 0..0.5, v 0..0.5) Shrub & Wildflower ----
  {
    ctx.save();
    ctx.beginPath();
    ctx.rect(4, 260, 248, 248);
    ctx.clip();

    // Branching woody base
    ctx.strokeStyle = 'rgb(84, 70, 50)';
    ctx.lineCap = 'round';
    for (let i = 0; i < 8; i++) {
      const ang = -Math.PI * 0.5 + (i - 3.5) * 0.26;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(128, 496);
      ctx.quadraticCurveTo(128 + Math.cos(ang) * 45, 420, 128 + Math.cos(ang) * 95, 365 + Math.sin(ang) * 65);
      ctx.stroke();
    }

    // Dense layered hedgerow / bramble / fern leaf cluster
    for (let i = 0; i < 132; i++) {
      const r = Math.sqrt(rand()) * 104;
      const th = -Math.PI * 0.06 - rand() * Math.PI * 0.88;
      const lx = 128 + Math.cos(th) * r * 1.12;
      const ly = 478 + Math.sin(th) * r * 1.76;
      if (ly < 270 || ly > 500) continue;

      const topNorm = 1 - (ly - 270) / 230;
      const shade = Math.round(122 + topNorm * 98 + (rand() - 0.5) * 30);
      const warmTip = topNorm > 0.55 ? 1.04 : 0.94;
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(th + (rand() - 0.5) * 1.0);
      ctx.fillStyle = `rgb(${Math.min(255, Math.round(shade * warmTip))}, ${Math.min(255, Math.round(shade * 1.13))}, ${Math.round(shade * 0.72)})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, 10.5 + rand() * 8.5, 6 + rand() * 5.2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Subtle sunlit wildflower & bronze seedhead flecks on upper tips
    const flowerColors = ['#fff2a8', '#e8cf78', '#f6f2d8', '#d4a66a'];
    for (let i = 0; i < 12; i++) {
      const fx = 48 + rand() * 160;
      const fy = 290 + rand() * 102;
      ctx.fillStyle = flowerColors[i % flowerColors.length];
      ctx.beginPath();
      ctx.arc(fx, fy, 2.8 + rand() * 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // ---- Q3 (x: 256..512, y: 256..512 -> UV bottom-right: u 0.5..1.0, v 0..0.5) Opaque Bark ----
  {
    ctx.save();
    ctx.fillStyle = '#a89684';
    ctx.fillRect(256, 256, 256, 256);
    for (let i = 0; i < 95; i++) {
      const bx = 256 + rand() * 256;
      const bw = 2 + rand() * 7;
      const shade = Math.round(110 + rand() * 85);
      ctx.fillStyle = `rgb(${shade}, ${Math.round(shade * 0.89)}, ${Math.round(shade * 0.78)})`;
      ctx.fillRect(bx, 256, bw, 256);
    }
    for (let i = 0; i < 140; i++) {
      const bx = 256 + rand() * 250;
      const by = 256 + rand() * 240;
      ctx.fillStyle = 'rgba(54, 42, 32, 0.35)';
      ctx.fillRect(bx, by, 2 + rand() * 3, 10 + rand() * 28);
    }
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.max(1, Math.min(8, Math.floor(maxAnisotropy)));
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a 256x256 distant tree silhouette texture for LOD 1 crossed-quad billboards (> 250 m).
 */
function createDistantBillboardTexture(maxAnisotropy: number): THREE.Texture {
  const c = createCanvas2D(256, 256);
  if (!c) {
    const fallback = new THREE.DataTexture(new Uint8Array([160, 195, 145, 255]), 1, 1);
    fallback.colorSpace = THREE.SRGBColorSpace;
    fallback.needsUpdate = true;
    return fallback;
  }

  const { canvas, ctx } = c;
  ctx.clearRect(0, 0, 256, 256);
  const rand = mulberry32(8831);

  // Tapered dark trunk anchored at bottom center
  ctx.fillStyle = '#5e4b3a';
  ctx.beginPath();
  ctx.moveTo(118, 254);
  ctx.lineTo(138, 254);
  ctx.lineTo(133, 145);
  ctx.lineTo(123, 145);
  ctx.closePath();
  ctx.fill();

  // Organic multi-lobe volumetric crown
  for (let i = 0; i < 110; i++) {
    const t = rand();
    const ang = rand() * Math.PI * 2;
    const rad = Math.sqrt(rand()) * 78;
    const cx = 128 + Math.cos(ang) * rad * 0.92;
    const cy = 104 + Math.sin(ang) * rad * 0.96 - t * 14;
    if (cy > 186 || cy < 16) continue;

    // Top-lit crown shading baked softly into silhouette
    const topLight = 1.0 - (cy - 16) / 170;
    const shade = Math.round(126 + topLight * 98 + (rand() - 0.5) * 28);
    ctx.fillStyle = `rgb(${Math.round(shade * 0.94)}, ${Math.min(255, Math.round(shade * 1.06))}, ${Math.round(shade * 0.84)})`;
    ctx.beginPath();
    ctx.arc(cx, cy, 12 + rand() * 14, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.max(1, Math.min(8, Math.floor(maxAnisotropy)));
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// Geometry Merge Utility (preserving position, normal, uv, color, aFoliageMask)
// ---------------------------------------------------------------------------

interface FoliageGeoPart {
  geo: THREE.BufferGeometry;
  foliageMask: number;
  baseShade?: number;
}

function mergeFoliageParts(parts: FoliageGeoPart[]): THREE.BufferGeometry {
  let totalVerts = 0;
  let totalIndices = 0;

  const nonIndexedParts = parts.map((p) => {
    const g = p.geo.index ? p.geo.toNonIndexed() : p.geo;
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const count = g.getAttribute('position').count;
    totalVerts += count;
    totalIndices += count;
    return { g, foliageMask: p.foliageMask, baseShade: p.baseShade ?? 1.0, count };
  });

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = new Float32Array(totalVerts * 3);
  const masks = new Float32Array(totalVerts);

  let vOff = 0;
  for (let p = 0; p < nonIndexedParts.length; p++) {
    const { g, foliageMask, baseShade, count } = nonIndexedParts[p];
    const pos = g.getAttribute('position');
    const norm = g.getAttribute('normal');
    const uv = g.getAttribute('uv');
    const col = g.getAttribute('color');

    for (let i = 0; i < count; i++) {
      const idx3 = (vOff + i) * 3;
      const idx2 = (vOff + i) * 2;
      positions[idx3] = pos.getX(i);
      positions[idx3 + 1] = pos.getY(i);
      positions[idx3 + 2] = pos.getZ(i);

      normals[idx3] = norm.getX(i);
      normals[idx3 + 1] = norm.getY(i);
      normals[idx3 + 2] = norm.getZ(i);

      uvs[idx2] = uv ? uv.getX(i) : 0.75;
      uvs[idx2 + 1] = uv ? uv.getY(i) : 0.25;

      if (col) {
        colors[idx3] = col.getX(i) * baseShade;
        colors[idx3 + 1] = col.getY(i) * baseShade;
        colors[idx3 + 2] = col.getZ(i) * baseShade;
      } else {
        colors[idx3] = baseShade;
        colors[idx3 + 1] = baseShade;
        colors[idx3 + 2] = baseShade;
      }

      masks[vOff + i] = foliageMask;
    }

    vOff += count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.setAttribute('aFoliageMask', new THREE.BufferAttribute(masks, 1));
  if (totalIndices > 0) {
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
  }
  return merged;
}

function remapGeometryUvs(
  geo: THREE.BufferGeometry,
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number
): THREE.BufferGeometry {
  const uv = geo.getAttribute('uv');
  if (!uv) return geo;
  for (let i = 0; i < uv.count; i++) {
    const u = uv.getX(i);
    const v = uv.getY(i);
    uv.setXY(i, uMin + u * (uMax - uMin), vMin + v * (vMax - vMin));
  }
  uv.needsUpdate = true;
  return geo;
}

function applyRadialCanopyAO(
  geo: THREE.BufferGeometry,
  center: THREE.Vector3,
  radius: number,
  minAo = 0.62
): void {
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const dx = pos.getX(i) - center.x;
    const dy = pos.getY(i) - center.y;
    const dz = pos.getZ(i) - center.z;
    const rNorm = Math.min(1, Math.hypot(dx, dy, dz) / Math.max(0.1, radius));
    const hBoost = Math.max(-0.12, Math.min(0.14, (dy / Math.max(0.1, radius)) * 0.16));
    const ao = Math.min(1.12, Math.max(minAo, minAo + rNorm * (1.0 - minAo) + hBoost));
    colors[i * 3] = ao;
    colors[i * 3 + 1] = ao;
    colors[i * 3 + 2] = ao;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

/**
 * Multiplies a rich vertical AO gradient (`minAo = 0.40` dark shaded trunk/base -> `1.0` sunlit tip)
 * into vertex colors so dense roadside tree walls show strong silhouette depth.
 */
function applyVerticalBaseToTipAO(
  geo: THREE.BufferGeometry,
  minAo = 0.40,
  maxAo = 1.0
): void {
  const pos = geo.getAttribute('position');
  const col = geo.getAttribute('color');
  if (!pos || !col) return;

  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const spanY = Math.max(0.01, maxY - minY);
  for (let i = 0; i < pos.count; i++) {
    const hNorm = Math.max(0, Math.min(1, (pos.getY(i) - minY) / spanY));
    // Smooth curve keeps lower trunk & understory dark while lifting crown tips
    const ao = minAo + (maxAo - minAo) * Math.pow(hNorm, 0.72);
    col.setXYZ(i, col.getX(i) * ao, col.getY(i) * ao, col.getZ(i) * ao);
  }
  col.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Procedural Archetype Builders (4 primary + LOD 1 billboard + farm prop)
// ---------------------------------------------------------------------------

/**
 * 1. Broadleaf tree: tapered trunk + 2 primary boughs + 18 crossed leaf cards
 *    with spherical canopy normal bending and interior crown AO.
 */
function buildBroadleafTreeGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(101);
  const parts: FoliageGeoPart[] = [];

  // Tapered main trunk (shorter clear bole so European oak/hedgerow crowns sit naturally lower)
  const trunk = new THREE.CylinderGeometry(0.14, 0.34, 4.0, 7, 3, false);
  trunk.translate(0, 1.95, 0);
  remapGeometryUvs(trunk, 0.52, 0.98, 0.02, 0.48);
  parts.push({ geo: trunk, foliageMask: 0.0, baseShade: 0.90 });

  // Two angled structural fork limbs inside crown
  for (let b = 0; b < 2; b++) {
    const limb = new THREE.CylinderGeometry(0.07, 0.15, 2.1, 5, 1, false);
    limb.translate(0, 1.05, 0);
    limb.rotateZ(b === 0 ? 0.52 : -0.48);
    limb.rotateY(b * 2.4 + 0.5);
    limb.translate(0, 2.75, 0);
    remapGeometryUvs(limb, 0.52, 0.98, 0.02, 0.48);
    parts.push({ geo: limb, foliageMask: 0.0, baseShade: 0.84 });
  }

  // 22 crossed curved leaf cards distributed in a fuller, lower-skirted organic oak/bocage dome
  const canopyCenter = new THREE.Vector3(0, 4.85, 0);
  const cardParts: THREE.BufferGeometry[] = [];
  const cardCount = 22;

  for (let i = 0; i < cardCount; i++) {
    const tier = i < 5 ? 0 : i < 12 ? 1 : i < 18 ? 2 : 3;
    const ringCount = tier === 0 ? 5 : tier === 1 ? 7 : tier === 2 ? 6 : 4;
    const ringIdx = tier === 0 ? i : tier === 1 ? i - 5 : tier === 2 ? i - 12 : i - 18;
    const angle = (ringIdx / ringCount) * Math.PI * 2 + tier * 0.58 + (rand() - 0.5) * 0.36;
    const radius =
      tier === 0
        ? 1.55 + rand() * 0.45
        : tier === 1
          ? 1.85 + rand() * 0.5
          : tier === 2
            ? 1.3 + rand() * 0.45
            : 0.45 + rand() * 0.35;
    const cy =
      tier === 0
        ? 2.85 + rand() * 0.65
        : tier === 1
          ? 4.15 + rand() * 0.75
          : tier === 2
            ? 5.55 + rand() * 0.8
            : 6.85 + rand() * 0.55;
    const cardW =
      tier === 3
        ? 2.6 + rand() * 0.55
        : tier === 0
          ? 2.55 + rand() * 0.6
          : 2.95 + rand() * 0.72;
    const cardH = cardW * (0.86 + rand() * 0.24);

    const card = new THREE.PlaneGeometry(cardW, cardH, 1, 1);
    remapGeometryUvs(card, 0.02, 0.48, 0.52, 0.98);
    card.rotateX((rand() - 0.5) * 0.82 + (tier === 3 ? -0.35 : 0.16));
    card.rotateY(angle + (i % 2 === 0 ? 0.44 : -0.44));
    card.rotateZ((rand() - 0.5) * 0.52);
    card.translate(Math.cos(angle) * radius, cy, Math.sin(angle) * radius);
    cardParts.push(card);
  }

  const canopy = mergeFoliageParts(cardParts.map((g) => ({ geo: g, foliageMask: 1.0 })));
  applySphericalCanopyNormals(canopy, canopyCenter, 0.32);
  applyRadialCanopyAO(canopy, canopyCenter, 3.3, 0.56);
  parts.push({ geo: canopy, foliageMask: 1.0, baseShade: 1.0 });

  const merged = mergeFoliageParts(parts);
  applyVerticalBaseToTipAO(merged, 0.42, 1.04);
  // Scale to realistic ~10.2m base height (8.5m..14.5m with instance scale)
  merged.scale(1.34, 1.34, 1.34);
  return merged;
}

/**
 * 2. Conifer tree: tapered trunk + 5 tiered whorls of angled needle-branch cards (20 cards)
 *    with spherical-conical canopy normal bending.
 */
function buildConiferTreeGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(202);
  const parts: FoliageGeoPart[] = [];

  const trunk = new THREE.CylinderGeometry(0.06, 0.28, 9.6, 6, 3, false);
  trunk.translate(0, 4.75, 0);
  remapGeometryUvs(trunk, 0.52, 0.98, 0.02, 0.48);
  parts.push({ geo: trunk, foliageMask: 0.0, baseShade: 0.86 });

  const canopyCenter = new THREE.Vector3(0, 5.8, 0);
  const branchGeos: THREE.BufferGeometry[] = [];
  const tiers = [
    { y: 2.3, r: 1.7, w: 2.4, h: 2.3, count: 5, tilt: 0.48 },
    { y: 4.1, r: 1.45, w: 2.15, h: 2.1, count: 5, tilt: 0.44 },
    { y: 5.9, r: 1.12, w: 1.85, h: 1.85, count: 4, tilt: 0.38 },
    { y: 7.55, r: 0.78, w: 1.45, h: 1.6, count: 4, tilt: 0.32 },
    { y: 9.05, r: 0.25, w: 1.05, h: 1.55, count: 2, tilt: 0.14 },
  ];

  for (let t = 0; t < tiers.length; t++) {
    const tier = tiers[t];
    for (let i = 0; i < tier.count; i++) {
      const ang = (i / tier.count) * Math.PI * 2 + t * 0.62 + (rand() - 0.5) * 0.22;
      const card = new THREE.PlaneGeometry(tier.w, tier.h, 1, 1);
      remapGeometryUvs(card, 0.52, 0.98, 0.52, 0.98);
      card.rotateX(-tier.tilt + (rand() - 0.5) * 0.14);
      card.rotateY(ang);
      card.translate(
        Math.cos(ang) * tier.r * 0.68,
        tier.y + (rand() - 0.5) * 0.22,
        Math.sin(ang) * tier.r * 0.68
      );
      branchGeos.push(card);
    }
  }

  const canopy = mergeFoliageParts(branchGeos.map((g) => ({ geo: g, foliageMask: 1.0 })));
  applySphericalCanopyNormals(canopy, canopyCenter, 0.36);
  applyRadialCanopyAO(canopy, canopyCenter, 4.4, 0.56);
  parts.push({ geo: canopy, foliageMask: 1.0, baseShade: 1.0 });

  const merged = mergeFoliageParts(parts);
  applyVerticalBaseToTipAO(merged, 0.40, 1.0);
  // Scale to realistic ~13.2m base height (15m..26m on humid coastal routes with instance height scale)
  merged.scale(1.35, 1.35, 1.35);
  return merged;
}

/**
 * 3. Shrub / roadside bush: compact cluster of 9 crossed foliage cards with spherical normals.
 */
function buildShrubBushGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(303);
  const center = new THREE.Vector3(0, 0.58, 0);
  const cards: THREE.BufferGeometry[] = [];
  const count = 11;

  for (let i = 0; i < count; i++) {
    const isOuter = i < 7;
    const ang = (i / (isOuter ? 7 : 4)) * Math.PI * 2 + (isOuter ? 0 : 0.45) + (rand() - 0.5) * 0.35;
    const r = isOuter ? 0.42 + rand() * 0.24 : 0.14 + rand() * 0.14;
    const w = isOuter ? 1.28 + rand() * 0.36 : 1.18 + rand() * 0.28;
    const h = isOuter ? 1.04 + rand() * 0.28 : 1.22 + rand() * 0.24;

    const card = new THREE.PlaneGeometry(w, h, 1, 1);
    remapGeometryUvs(card, 0.02, 0.48, 0.02, 0.48);
    card.rotateX((rand() - 0.5) * 0.55 + (isOuter ? 0.18 : -0.15));
    card.rotateY(ang + (i % 2 === 0 ? 0.35 : -0.35));
    card.translate(Math.cos(ang) * r, h * 0.44 + (isOuter ? 0.02 : 0.24), Math.sin(ang) * r);
    cards.push(card);
  }

  const merged = mergeFoliageParts(cards.map((g) => ({ geo: g, foliageMask: 1.0 })));
  applySphericalCanopyNormals(merged, center, 0.42);
  applyRadialCanopyAO(merged, center, 1.15, 0.54);
  applyVerticalBaseToTipAO(merged, 0.44, 1.04);
  return merged;
}

/**
 * 4. Faceted, vertex-shaded rock boulder for steep roadcuts and arid biomes.
 */
function buildRockBoulderGeometry(): THREE.BufferGeometry {
  const raw = new THREE.IcosahedronGeometry(0.85, 1);
  const geo = raw.index ? raw.toNonIndexed() : raw;
  raw.dispose();

  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);

    // Deterministic multi-frequency ridge facet displacement
    const n1 = Math.sin(x * 3.7 + y * 2.3) * Math.cos(z * 3.1 - x * 1.9);
    const n2 = Math.sin(y * 5.9 + z * 4.7) * 0.5;
    const scale = 0.86 + n1 * 0.18 + n2 * 0.09;

    let nx = x * scale * 1.18;
    let ny = y * scale * 0.78;
    let nz = z * scale * 1.06;

    // Flatten underside so boulder sits embedded in sloped terrain
    if (ny < -0.18) {
      ny = -0.18 + (ny + 0.18) * 0.25;
    }
    ny += 0.32; // bottom rests near y = 0.0

    pos.setXYZ(i, nx, ny, nz);

    const topShade = Math.max(0.58, Math.min(1.12, 0.78 + ny * 0.24 + n1 * 0.12));
    colors[i * 3] = topShade;
    colors[i * 3 + 1] = topShade * 0.98;
    colors[i * 3 + 2] = topShade * 0.95;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const masks = new Float32Array(pos.count);
  geo.setAttribute('aFoliageMask', new THREE.BufferAttribute(masks, 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * 5. LOD 1 distant crossed-quad tree billboard (> 250 m), sharing GPU wind & biome tint.
 */
function buildDistantBillboardGeometry(): THREE.BufferGeometry {
  // Widen crown ~1.6x so ~45% fewer LOD 1 trees still read as continuous timber slopes
  const w = 15.6;
  const h = 14.0;
  const q1 = new THREE.PlaneGeometry(w, h, 1, 1);
  q1.translate(0, h * 0.48, 0);

  const q2 = new THREE.PlaneGeometry(w, h, 1, 1);
  q2.rotateY(Math.PI * 0.5);
  q2.translate(0, h * 0.48, 0);

  const merged = mergeFoliageParts([
    { geo: q1, foliageMask: 1.0, baseShade: 1.0 },
    { geo: q2, foliageMask: 1.0, baseShade: 0.96 },
  ]);
  applySphericalCanopyNormals(merged, new THREE.Vector3(0, h * 0.45, 0), 0.45);
  applyVerticalBaseToTipAO(merged, 0.42, 1.0);
  return merged;
}

/**
 * 6. Simple composite countryside barn/farmhouse for ultra-sparse open-farmland slots.
 */
function buildFarmPropGeometry(): THREE.BufferGeometry {
  const parts: FoliageGeoPart[] = [];

  // Plaster/stone barn walls
  const walls = new THREE.BoxGeometry(8.5, 4.4, 5.6);
  walls.translate(0, 2.2, 0);
  const wPos = walls.getAttribute('position');
  const wCol = new Float32Array(wPos.count * 3);
  for (let i = 0; i < wPos.count; i++) {
    const shade = wPos.getY(i) > 2.2 ? 0.92 : 0.78;
    wCol[i * 3] = 0.84 * shade;
    wCol[i * 3 + 1] = 0.8 * shade;
    wCol[i * 3 + 2] = 0.72 * shade;
  }
  walls.setAttribute('color', new THREE.BufferAttribute(wCol, 3));
  parts.push({ geo: walls, foliageMask: 0.0, baseShade: 1.0 });

  // Pitched terracotta gable roof (3-sided prism via CylinderGeometry radialSegments=3)
  const roof = new THREE.CylinderGeometry(3.4, 3.4, 9.1, 3, 1, false);
  roof.rotateZ(Math.PI * 0.5);
  roof.rotateX(Math.PI * 0.5);
  roof.scale(1.0, 0.62, 1.05);
  roof.translate(0, 5.35, 0);
  const rPos = roof.getAttribute('position');
  const rCol = new Float32Array(rPos.count * 3);
  for (let i = 0; i < rPos.count; i++) {
    rCol[i * 3] = 0.62;
    rCol[i * 3 + 1] = 0.27;
    rCol[i * 3 + 2] = 0.18;
  }
  roof.setAttribute('color', new THREE.BufferAttribute(rCol, 3));
  parts.push({ geo: roof, foliageMask: 0.0, baseShade: 1.0 });

  // Barn door accent
  const door = new THREE.BoxGeometry(2.2, 2.8, 0.2);
  door.translate(0, 1.4, 2.82);
  const dPos = door.getAttribute('position');
  const dCol = new Float32Array(dPos.count * 3);
  for (let i = 0; i < dPos.count; i++) {
    dCol[i * 3] = 0.34;
    dCol[i * 3 + 1] = 0.24;
    dCol[i * 3 + 2] = 0.17;
  }
  door.setAttribute('color', new THREE.BufferAttribute(dCol, 3));
  parts.push({ geo: door, foliageMask: 0.0, baseShade: 1.0 });

  return mergeFoliageParts(parts);
}

// ---------------------------------------------------------------------------
// Shared GPU Wind + Curvature + Aerial Haze Material Factory
// ---------------------------------------------------------------------------

export interface FoliageSharedUniforms {
  uTime: { value: number };
  uBarkTint: { value: THREE.Color };
  uBroadleafTint: { value: THREE.Color };
  uConiferTint: { value: THREE.Color };
  uShrubTint: { value: THREE.Color };
  uRockTint: { value: THREE.Color };
  uHazeColor: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  /** [hazeDensityPerM, hazeBaseY, hazeHeightFalloffM, aridity01] */
  uHazeAndBiome: { value: THREE.Vector4 };
  /** [mieStrength, maxHazeOpacity, wetness01, reserved] */
  uAtmoStyle: { value: THREE.Vector4 };
}

export function createFoliageSharedUniforms(palette: BiomePalette): FoliageSharedUniforms {
  const u: FoliageSharedUniforms = {
    uTime: { value: 0 },
    uBarkTint: { value: new THREE.Color(0.56, 0.47, 0.38) },
    uBroadleafTint: { value: new THREE.Color() },
    uConiferTint: { value: new THREE.Color() },
    uShrubTint: { value: new THREE.Color() },
    uRockTint: { value: new THREE.Color() },
    uHazeColor: { value: new THREE.Color(palette.hazeColor.r, palette.hazeColor.g, palette.hazeColor.b) },
    uSunDir: { value: new THREE.Vector3(0.55, 0.58, 0.6).normalize() },
    uSunColor: { value: new THREE.Color('#fff5db') },
    uHazeAndBiome: { value: new THREE.Vector4(0.000032, -20.0, 260.0, palette.aridity) },
    uAtmoStyle: { value: new THREE.Vector4(0.24, 0.94, 0.0, 0.0) },
  };
  applyPaletteToFoliageUniforms(u, palette);
  return u;
}

export function applyPaletteToFoliageUniforms(
  uniforms: FoliageSharedUniforms,
  palette: BiomePalette
): void {
  const aridity = palette.aridity;
  // Warm, vibrant sunlit greens for deciduous broadleafs & hedgerows while keeping conifers rich & deep
  uniforms.uBroadleafTint.value.setRGB(
    Math.min(1, palette.forestTint.r * 1.02 + palette.grassTint.r * 0.20 + aridity * 0.05),
    Math.min(1, palette.forestTint.g * 1.24 + palette.grassTint.g * 0.22),
    Math.min(1, palette.forestTint.b * 0.74 + palette.grassTint.b * 0.06)
  );
  uniforms.uConiferTint.value.setRGB(
    Math.min(1, palette.forestTint.r * 0.58),
    Math.min(1, palette.forestTint.g * 0.84),
    Math.min(1, palette.forestTint.b * 0.68)
  );
  uniforms.uShrubTint.value.setRGB(
    Math.min(1, palette.grassTint.r * 0.90 + palette.forestTint.r * 0.28 + aridity * 0.06),
    Math.min(1, palette.grassTint.g * 1.08 + palette.forestTint.g * 0.26),
    Math.min(1, palette.grassTint.b * 0.66 + palette.forestTint.b * 0.14)
  );
  uniforms.uRockTint.value.setRGB(
    palette.rockTint.r * 1.04,
    palette.rockTint.g * 1.04,
    palette.rockTint.b * 1.04
  );
  uniforms.uHazeColor.value.setRGB(palette.hazeColor.r, palette.hazeColor.g, palette.hazeColor.b);
  uniforms.uHazeAndBiome.value.w = aridity;
}

const FOLIAGE_VERT_PARS = /* glsl */ `
#include <common>
attribute float aFoliageMask;
uniform float uTime;
uniform float uWindStrength;
uniform float uSwayStartY;
varying float vFoliageMask;
varying vec3 vFoliageWorldPos;
varying vec3 vFoliageWorldNormal;
`;

const FOLIAGE_VERT_BEGIN = /* glsl */ `
#include <begin_vertex>
vFoliageMask = aFoliageMask;
{
  vec3 wn = objectNormal;
  #ifdef USE_INSTANCING
    wn = mat3(instanceMatrix) * wn;
  #endif
  vFoliageWorldNormal = normalize(mat3(modelMatrix) * wn);
}
if (uWindStrength > 0.0001) {
  float hAbove = max(0.0, position.y - uSwayStartY);
  float swayWeight = hAbove * hAbove * uWindStrength;
  vec2 instXZ = vec2(0.0);
  #ifdef USE_INSTANCING
    instXZ = instanceMatrix[3].xz;
  #endif
  float phase = instXZ.x * 0.19 + instXZ.y * 0.27;
  float gust = sin(uTime * 1.45 + phase) * 0.65 + sin(uTime * 2.85 + phase * 1.7 + position.y * 0.55) * 0.35;
  transformed.x += gust * swayWeight;
  transformed.z += cos(uTime * 1.18 + phase * 1.35) * 0.55 * swayWeight;
}
`;

const FOLIAGE_VERT_PROJECT = /* glsl */ `
vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
  mvPosition = batchingMatrix * mvPosition;
#endif
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
#endif
vec4 fWorldPos = modelMatrix * mvPosition;
vec2 fCamDeltaXZ = fWorldPos.xz - cameraPosition.xz;
float fCurvDrop = dot(fCamDeltaXZ, fCamDeltaXZ) / 14880000.0;
fWorldPos.y -= fCurvDrop;
vFoliageWorldPos = fWorldPos.xyz;
mvPosition = viewMatrix * fWorldPos;
gl_Position = projectionMatrix * mvPosition;
`;

const FOLIAGE_FRAG_PARS = /* glsl */ `
#include <common>
uniform vec3 uBarkTint;
uniform vec3 uCanopyTint;
uniform vec3 uHazeColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec4 uHazeAndBiome;
uniform vec4 uAtmoStyle;
varying float vFoliageMask;
varying vec3 vFoliageWorldPos;
varying vec3 vFoliageWorldNormal;
`;

const FOLIAGE_FRAG_COLOR = /* glsl */ `
#include <color_fragment>
diffuseColor.rgb *= mix(uBarkTint, uCanopyTint, vFoliageMask);
`;

const FOLIAGE_FRAG_HAZE = /* glsl */ `
#include <opaque_fragment>
{
  vec3 viewVec = vFoliageWorldPos - cameraPosition;
  float dist = length(viewVec);
  vec3 viewDir = viewVec / max(dist, 0.0001);

  // Cheap sunlit-vs-shadow canopy translucency: warm yellow-green sun crowns, deep cool emerald shade
  if (vFoliageMask > 0.05) {
    vec3 wn = normalize(vFoliageWorldNormal);
    float sunAlign = dot(wn, uSunDir);
    float sunWrap = smoothstep(-0.30, 0.85, sunAlign);
    float topSky = clamp(wn.y * 0.5 + 0.5, 0.0, 1.0);
    float backlit = pow(max(dot(viewDir, uSunDir), 0.0), 3.0) * smoothstep(-0.1, 0.6, uSunDir.y);
    float sunEnergy = clamp(dot(uSunColor, vec3(0.3, 0.55, 0.15)), 0.35, 1.25);
    vec3 contrastGrade = mix(vec3(0.84, 0.90, 0.95), vec3(1.14, 1.12, 0.92), sunWrap);
    gl_FragColor.rgb *= mix(vec3(1.0), contrastGrade, vFoliageMask * 0.72);
    float baseLum = dot(gl_FragColor.rgb, vec3(0.25, 0.65, 0.10));
    vec3 warmLeafScatter = vec3(0.20, 0.27, 0.05) * uSunColor * (sunWrap * 0.34 + backlit * 0.26 + topSky * 0.10) * sunEnergy;
    gl_FragColor.rgb += warmLeafScatter * baseLum * vFoliageMask;
  }

  float hazeDensity = uHazeAndBiome.x;
  float baseY = uHazeAndBiome.y;
  float heightFalloff = max(45.0, uHazeAndBiome.z);

  float avgHeight = max(0.0, 0.5 * (vFoliageWorldPos.y + cameraPosition.y) - baseY);
  float heightScale = 0.42 + 0.58 * exp(-avgHeight / heightFalloff);
  float effDist = max(0.0, dist - 300.0);
  float hazeFactor = clamp(1.0 - exp(-effDist * hazeDensity * heightScale), 0.0, uAtmoStyle.y);

  float luma = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 cooledRgb = mix(gl_FragColor.rgb, vec3(luma), hazeFactor * 0.22);

  float sunDot = max(dot(viewDir, uSunDir), 0.0);
  float mieGlow = pow(sunDot, 6.0) * uAtmoStyle.x * smoothstep(0.08, 0.75, hazeFactor);
  vec3 scatterTint = uHazeColor + uSunColor * mieGlow;

  gl_FragColor.rgb = mix(cooledRgb, scatterTint, hazeFactor);
}
`;

function createFoliageMaterial(options: {
  cacheKey: string;
  shared: FoliageSharedUniforms;
  canopyTintUniform: { value: THREE.Color };
  barkTintUniform?: { value: THREE.Color };
  map?: THREE.Texture | null;
  alphaTest?: number;
  doubleSide?: boolean;
  roughness?: number;
  windStrength: number;
  swayStartY: number;
}): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: options.map ?? null,
    alphaTest: options.alphaTest ?? 0,
    side: options.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
    roughness: options.roughness ?? 0.86,
    metalness: 0.0,
    vertexColors: true,
    fog: false,
  });

  mat.customProgramCacheKey = () => options.cacheKey;

  const barkTint = options.barkTintUniform ?? options.shared.uBarkTint;
  const canopyTint = options.canopyTintUniform;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = options.shared.uTime;
    shader.uniforms.uWindStrength = { value: options.windStrength };
    shader.uniforms.uSwayStartY = { value: options.swayStartY };
    shader.uniforms.uBarkTint = barkTint;
    shader.uniforms.uCanopyTint = canopyTint;
    shader.uniforms.uHazeColor = options.shared.uHazeColor;
    shader.uniforms.uSunDir = options.shared.uSunDir;
    shader.uniforms.uSunColor = options.shared.uSunColor;
    shader.uniforms.uHazeAndBiome = options.shared.uHazeAndBiome;
    shader.uniforms.uAtmoStyle = options.shared.uAtmoStyle;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', FOLIAGE_VERT_PARS)
      .replace('#include <begin_vertex>', FOLIAGE_VERT_BEGIN)
      .replace('#include <project_vertex>', FOLIAGE_VERT_PROJECT);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', FOLIAGE_FRAG_PARS)
      .replace('#include <color_fragment>', FOLIAGE_FRAG_COLOR)
      .replace('#include <opaque_fragment>', FOLIAGE_FRAG_HAZE);
  };

  return mat;
}

// ---------------------------------------------------------------------------
// InstancedMesh Pool Wrapper
// ---------------------------------------------------------------------------

interface ArchetypePool {
  readonly mesh: THREE.InstancedMesh;
  readonly allocator: FoliagePoolSlotAllocator;
  readonly material: THREE.MeshStandardMaterial;
  readonly geometry: THREE.BufferGeometry;
}

const SCRATCH_POS = new THREE.Vector3();
const SCRATCH_QUAT = new THREE.Quaternion();
const SCRATCH_SCALE = new THREE.Vector3();
const SCRATCH_MAT4 = new THREE.Matrix4();
const SCRATCH_COLOR = new THREE.Color();
const Y_AXIS = new THREE.Vector3(0, 1, 0);

function createArchetypePool(
  name: string,
  geometry: THREE.BufferGeometry,
  material: THREE.MeshStandardMaterial,
  capacity: number,
  castShadow: boolean,
  receiveShadow: boolean
): ArchetypePool {
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = name;
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  // Pre-allocate instanceColor attribute once so GPU buffer layout never changes
  const colorArr = new Float32Array(capacity * 3);
  colorArr.fill(1.0);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(colorArr, 3);
  mesh.instanceColor.needsUpdate = true;

  return {
    mesh,
    allocator: new FoliagePoolSlotAllocator(capacity),
    material,
    geometry,
  };
}

function writePackedInstancesToPool(
  pool: ArchetypePool,
  chunkKey: string,
  packed: Float32Array,
  tintMode: 'foliage' | 'shrub' | 'rock' | 'neutral'
): void {
  removeChunkFromPool(pool, chunkKey);
  const instanceCount = Math.floor(packed.length / FOLIAGE_INSTANCE_STRIDE);
  if (instanceCount <= 0) return;

  const span = pool.allocator.allocate(chunkKey, instanceCount);
  if (!span) return;

  const start = span.start;
  const count = span.count;
  for (let i = 0; i < count; i++) {
    const o = i * FOLIAGE_INSTANCE_STRIDE;
    const x = packed[o];
    const y = packed[o + 1];
    const z = packed[o + 2];
    const s = packed[o + 3];
    const rotY = packed[o + 4];
    const tint = packed[o + 5];

    SCRATCH_POS.set(x, y, z);
    SCRATCH_QUAT.setFromAxisAngle(Y_AXIS, rotY);
    SCRATCH_SCALE.set(s, s, s);
    SCRATCH_MAT4.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
    pool.mesh.setMatrixAt(start + i, SCRATCH_MAT4);

    if (tintMode === 'foliage') {
      if (tint >= 4.0) {
        // Humid orchard-green crown tint
        const t = Math.max(0, Math.min(1, tint - 4.0));
        SCRATCH_COLOR.setRGB(0.76 + t * 0.18, 0.90 + t * 0.16, 0.68 + (1.0 - t) * 0.16);
      } else if (tint >= 2.0) {
        // Mediterranean silvery olive-sage tint (Jaén / Tuscany olive groves)
        const t = Math.max(0, Math.min(1, tint - 2.0));
        SCRATCH_COLOR.setRGB(0.76 + t * 0.14, 0.88 + t * 0.10, 0.72 + (1.0 - t) * 0.12);
      } else {
        // Natural warm/cool sunlit variation across individual trees
        const r = 0.84 + tint * 0.28;
        const g = 0.88 + (1.0 - Math.abs(tint - 0.5) * 1.2) * 0.22;
        const b = 0.82 + (1.0 - tint) * 0.22;
        SCRATCH_COLOR.setRGB(r, g, b);
      }
    } else if (tintMode === 'shrub') {
      // Roadside shrubs lean subtly brighter/warmer for rich speed cues
      const r = 0.86 + tint * 0.3;
      const g = 0.9 + tint * 0.2;
      const b = 0.78 + (1.0 - tint) * 0.22;
      SCRATCH_COLOR.setRGB(r, g, b);
    } else if (tintMode === 'rock') {
      const shade = 0.78 + tint * 0.36;
      SCRATCH_COLOR.setRGB(shade, shade * 0.99, shade * 0.96);
    } else {
      const shade = 0.9 + tint * 0.18;
      SCRATCH_COLOR.setRGB(shade, shade, shade);
    }
    pool.mesh.setColorAt(start + i, SCRATCH_COLOR);
  }

  pool.mesh.count = pool.allocator.getActiveCount();
  pool.mesh.instanceMatrix.needsUpdate = true;
  if (pool.mesh.instanceColor) {
    pool.mesh.instanceColor.needsUpdate = true;
  }
}

function removeChunkFromPool(pool: ArchetypePool, chunkKey: string): void {
  const moved = pool.allocator.remove(chunkKey);
  if (!moved) return;

  const { dstStart, srcStart, srcEnd } = moved;
  if (srcStart < srcEnd) {
    const matArr = pool.mesh.instanceMatrix.array as Float32Array;
    matArr.copyWithin(dstStart * 16, srcStart * 16, srcEnd * 16);
    if (pool.mesh.instanceColor) {
      const colArr = pool.mesh.instanceColor.array as Float32Array;
      colArr.copyWithin(dstStart * 3, srcStart * 3, srcEnd * 3);
    }
  }

  pool.mesh.count = pool.allocator.getActiveCount();
  pool.mesh.instanceMatrix.needsUpdate = true;
  if (pool.mesh.instanceColor) {
    pool.mesh.instanceColor.needsUpdate = true;
  }
}

function clearPool(pool: ArchetypePool): void {
  pool.allocator.clear();
  pool.mesh.count = 0;
  pool.mesh.instanceMatrix.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Main World Engine V2 FoliageScatter Controller
// ---------------------------------------------------------------------------

export interface FoliageScatterStats {
  drawCalls: number;
  broadleafCount: number;
  coniferCount: number;
  shrubCount: number;
  rockCount: number;
  billboardCount: number;
  farmPropCount: number;
  totalInstances: number;
}

/**
 * Manages all instanced foliage, boulders, distant LOD 1 tree billboards, and sparse farm props
 * across streaming World Engine V2 terrain chunks within 5–6 total draw calls.
 */
export class FoliageScatter {
  public readonly root = new THREE.Group();
  public readonly uniforms: FoliageSharedUniforms;

  private readonly atlasTexture: THREE.Texture;
  private readonly billboardTexture: THREE.Texture;
  private readonly broadleafGeo: THREE.BufferGeometry;
  private readonly coniferGeo: THREE.BufferGeometry;
  private readonly shrubGeo: THREE.BufferGeometry;
  private readonly rockGeo: THREE.BufferGeometry;
  private readonly billboardGeo: THREE.BufferGeometry;
  private readonly farmPropGeo: THREE.BufferGeometry;

  private readonly broadleafMat: THREE.MeshStandardMaterial;
  private readonly coniferMat: THREE.MeshStandardMaterial;
  private readonly shrubMat: THREE.MeshStandardMaterial;
  private readonly rockMat: THREE.MeshStandardMaterial;
  private readonly billboardMat: THREE.MeshStandardMaterial;
  private readonly farmPropMat: THREE.MeshStandardMaterial;

  private broadleafPool: ArchetypePool;
  private coniferPool: ArchetypePool;
  private shrubPool: ArchetypePool;
  private rockPool: ArchetypePool;
  private billboardPool: ArchetypePool;
  private farmPropPool: ArchetypePool;

  /** Cache of LOD 1 chunk payloads so overlap suppression can toggle billboards cleanly. */
  private readonly lod1Cache = new Map<
    string,
    {
      combinedTrees: Float32Array;
      rock: Float32Array;
      visible: boolean;
      bounds?: { minX: number; maxX: number; minZ: number; maxZ: number };
    }
  >();
  private presetTier: GraphicsPresetTier;
  private disposed = false;

  constructor(
    palette: BiomePalette,
    presetTier: GraphicsPresetTier = 'high',
    maxAnisotropy = 4
  ) {
    this.root.name = 'v2-foliage-scatter';
    this.presetTier = presetTier;
    this.uniforms = createFoliageSharedUniforms(palette);

    this.atlasTexture = createFoliageAtlasTexture(maxAnisotropy);
    this.billboardTexture = createDistantBillboardTexture(maxAnisotropy);

    this.broadleafGeo = buildBroadleafTreeGeometry();
    this.coniferGeo = buildConiferTreeGeometry();
    this.shrubGeo = buildShrubBushGeometry();
    this.rockGeo = buildRockBoulderGeometry();
    this.billboardGeo = buildDistantBillboardGeometry();
    this.farmPropGeo = buildFarmPropGeometry();

    const whiteColor = { value: new THREE.Color(1, 1, 1) };

    this.broadleafMat = createFoliageMaterial({
      cacheKey: 'v2-foliage-wind-alpha-v1',
      shared: this.uniforms,
      canopyTintUniform: this.uniforms.uBroadleafTint,
      map: this.atlasTexture,
      alphaTest: 0.45,
      doubleSide: true,
      roughness: 0.86,
      windStrength: 0.011,
      swayStartY: 1.2,
    });

    this.coniferMat = createFoliageMaterial({
      cacheKey: 'v2-foliage-wind-alpha-v1',
      shared: this.uniforms,
      canopyTintUniform: this.uniforms.uConiferTint,
      map: this.atlasTexture,
      alphaTest: 0.45,
      doubleSide: true,
      roughness: 0.88,
      windStrength: 0.0085,
      swayStartY: 1.2,
    });

    this.shrubMat = createFoliageMaterial({
      cacheKey: 'v2-foliage-wind-alpha-v1',
      shared: this.uniforms,
      canopyTintUniform: this.uniforms.uShrubTint,
      map: this.atlasTexture,
      alphaTest: 0.45,
      doubleSide: true,
      roughness: 0.85,
      windStrength: 0.055,
      swayStartY: 0.14,
    });

    this.billboardMat = createFoliageMaterial({
      cacheKey: 'v2-foliage-wind-alpha-v1',
      shared: this.uniforms,
      canopyTintUniform: this.uniforms.uBroadleafTint,
      map: this.billboardTexture,
      alphaTest: 0.42,
      doubleSide: true,
      roughness: 0.9,
      windStrength: 0.009,
      swayStartY: 1.2,
    });

    this.rockMat = createFoliageMaterial({
      cacheKey: 'v2-foliage-opaque-v1',
      shared: this.uniforms,
      canopyTintUniform: this.uniforms.uRockTint,
      barkTintUniform: this.uniforms.uRockTint,
      map: null,
      alphaTest: 0,
      doubleSide: false,
      roughness: 0.92,
      windStrength: 0.0,
      swayStartY: 0.0,
    });

    this.farmPropMat = createFoliageMaterial({
      cacheKey: 'v2-foliage-opaque-v1',
      shared: this.uniforms,
      canopyTintUniform: whiteColor,
      barkTintUniform: whiteColor,
      map: null,
      alphaTest: 0,
      doubleSide: false,
      roughness: 0.84,
      windStrength: 0.0,
      swayStartY: 0.0,
    });

    const caps = getFoliagePresetCapacities(presetTier);
    this.broadleafPool = this.mountPool('v2-broadleaf-trees', this.broadleafGeo, this.broadleafMat, caps.broadleafMax, true, true);
    this.coniferPool = this.mountPool('v2-conifer-trees', this.coniferGeo, this.coniferMat, caps.coniferMax, true, true);
    this.shrubPool = this.mountPool('v2-shrub-bushes', this.shrubGeo, this.shrubMat, caps.shrubMax, false, true);
    this.rockPool = this.mountPool('v2-rock-boulders', this.rockGeo, this.rockMat, caps.rockMax, false, true);
    this.billboardPool = this.mountPool('v2-lod1-tree-billboards', this.billboardGeo, this.billboardMat, caps.billboardMax, false, false);
    this.farmPropPool = this.mountPool('v2-farmland-props', this.farmPropGeo, this.farmPropMat, caps.farmPropMax, true, true);
  }

  private mountPool(
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.MeshStandardMaterial,
    capacity: number,
    castShadow: boolean,
    receiveShadow: boolean
  ): ArchetypePool {
    const pool = createArchetypePool(name, geometry, material, capacity, castShadow, receiveShadow);
    this.root.add(pool.mesh);
    return pool;
  }

  public setPalette(palette: BiomePalette): void {
    applyPaletteToFoliageUniforms(this.uniforms, palette);
  }

  public setMaxAnisotropy(maxAnisotropy: number): void {
    const aniso = Math.max(1, Math.min(8, Math.floor(maxAnisotropy)));
    this.atlasTexture.anisotropy = aniso;
    this.atlasTexture.needsUpdate = true;
    this.billboardTexture.anisotropy = aniso;
    this.billboardTexture.needsUpdate = true;
  }

  public setGraphicsPreset(tier: GraphicsPresetTier): void {
    if (this.disposed || this.presetTier === tier) return;
    this.presetTier = tier;
    this.lod1Cache.clear();

    const oldPools = [
      this.broadleafPool,
      this.coniferPool,
      this.shrubPool,
      this.rockPool,
      this.billboardPool,
      this.farmPropPool,
    ];
    for (let i = 0; i < oldPools.length; i++) {
      this.root.remove(oldPools[i].mesh);
      oldPools[i].mesh.dispose();
    }

    const caps = getFoliagePresetCapacities(tier);
    const shadowsOn = tier !== 'low';
    this.broadleafPool = this.mountPool('v2-broadleaf-trees', this.broadleafGeo, this.broadleafMat, caps.broadleafMax, shadowsOn, shadowsOn);
    this.coniferPool = this.mountPool('v2-conifer-trees', this.coniferGeo, this.coniferMat, caps.coniferMax, shadowsOn, shadowsOn);
    this.shrubPool = this.mountPool('v2-shrub-bushes', this.shrubGeo, this.shrubMat, caps.shrubMax, false, shadowsOn);
    this.rockPool = this.mountPool('v2-rock-boulders', this.rockGeo, this.rockMat, caps.rockMax, false, shadowsOn);
    this.billboardPool = this.mountPool('v2-lod1-tree-billboards', this.billboardGeo, this.billboardMat, caps.billboardMax, false, false);
    this.farmPropPool = this.mountPool('v2-farmland-props', this.farmPropGeo, this.farmPropMat, caps.farmPropMax, shadowsOn, shadowsOn);
  }

  private readonly lod0Bounds = new Map<string, { minX: number; maxX: number; minZ: number; maxZ: number }>();

  private filterBillboardsOutsideLod0(raw: Float32Array): Float32Array {
    if (raw.length === 0 || this.lod0Bounds.size === 0) return raw;
    const count = Math.floor(raw.length / FOLIAGE_INSTANCE_STRIDE);
    const bounds = Array.from(this.lod0Bounds.values());
    let kept = 0;
    const out = new Float32Array(raw.length);
    for (let i = 0; i < count; i++) {
      const o = i * FOLIAGE_INSTANCE_STRIDE;
      const x = raw[o];
      const z = raw[o + 2];
      let insideLod0 = false;
      for (let b = 0; b < bounds.length; b++) {
        const ab = bounds[b];
        if (x >= ab.minX && x <= ab.maxX && z >= ab.minZ && z <= ab.maxZ) {
          insideLod0 = true;
          break;
        }
      }
      if (!insideLod0) {
        const dst = kept * FOLIAGE_INSTANCE_STRIDE;
        out[dst] = raw[o];
        out[dst + 1] = raw[o + 1];
        out[dst + 2] = raw[o + 2];
        out[dst + 3] = raw[o + 3];
        out[dst + 4] = raw[o + 4];
        out[dst + 5] = raw[o + 5];
        kept++;
      }
    }
    return kept === count ? raw : out.subarray(0, kept * FOLIAGE_INSTANCE_STRIDE);
  }

  private refreshOverlappingLod1Chunks(target: { minX: number; maxX: number; minZ: number; maxZ: number }): void {
    for (const [k, cached] of this.lod1Cache.entries()) {
      if (!cached.visible) continue;
      const b = cached.bounds;
      if (
        b &&
        (b.maxX < target.minX || b.minX > target.maxX || b.maxZ < target.minZ || b.minZ > target.maxZ)
      ) {
        continue;
      }
      const filtered = this.filterBillboardsOutsideLod0(cached.combinedTrees);
      writePackedInstancesToPool(this.billboardPool, k, filtered, 'foliage');
    }
  }

  /**
   * Registers a newly mounted terrain chunk's worker-scattered foliage buffers into the pools.
   */
  public setChunkFoliage(
    chunkKey: string,
    lod: ChunkLod,
    foliage: ChunkFoliageBuffers,
    visible = true,
    chunkBounds?: { minX: number; minZ: number; sizeM: number }
  ): void {
    if (this.disposed || lod === 2) return;

    if (lod === 0) {
      if (chunkBounds) {
        const bounds = {
          minX: chunkBounds.minX,
          maxX: chunkBounds.minX + chunkBounds.sizeM,
          minZ: chunkBounds.minZ,
          maxZ: chunkBounds.minZ + chunkBounds.sizeM,
        };
        this.lod0Bounds.set(chunkKey, bounds);
        this.refreshOverlappingLod1Chunks(bounds);
      }
      writePackedInstancesToPool(this.broadleafPool, chunkKey, foliage.broadleaf, 'foliage');
      writePackedInstancesToPool(this.coniferPool, chunkKey, foliage.conifer, 'foliage');
      writePackedInstancesToPool(this.shrubPool, chunkKey, foliage.shrub, 'shrub');
      writePackedInstancesToPool(this.rockPool, chunkKey, foliage.rock, 'rock');
      writePackedInstancesToPool(this.farmPropPool, chunkKey, foliage.farmProp, 'neutral');
      return;
    }

    // LOD 1 (> 250 m): combine broadleaf + conifer into the single distant billboard pool
    const combinedLen = foliage.broadleaf.length + foliage.conifer.length;
    const combinedTrees = new Float32Array(combinedLen);
    if (foliage.broadleaf.length > 0) {
      combinedTrees.set(foliage.broadleaf, 0);
    }
    if (foliage.conifer.length > 0) {
      combinedTrees.set(foliage.conifer, foliage.broadleaf.length);
    }

    this.lod1Cache.set(chunkKey, {
      combinedTrees,
      rock: foliage.rock,
      visible,
      bounds: chunkBounds
        ? {
            minX: chunkBounds.minX,
            maxX: chunkBounds.minX + chunkBounds.sizeM,
            minZ: chunkBounds.minZ,
            maxZ: chunkBounds.minZ + chunkBounds.sizeM,
          }
        : undefined,
    });

    if (visible) {
      const filtered = this.filterBillboardsOutsideLod0(combinedTrees);
      writePackedInstancesToPool(this.billboardPool, chunkKey, filtered, 'foliage');
      writePackedInstancesToPool(this.rockPool, chunkKey, foliage.rock, 'rock');
    } else {
      removeChunkFromPool(this.billboardPool, chunkKey);
      removeChunkFromPool(this.rockPool, chunkKey);
    }
  }

  /**
   * Synchronizes LOD 1 billboard visibility when Ring 0 children cover/uncover a Ring 1 chunk
   * so distant billboards never overlap hero LOD 0 trees.
   */
  public setChunkVisibility(chunkKey: string, lod: ChunkLod, visible: boolean): void {
    if (this.disposed || lod !== 1) return;
    const cached = this.lod1Cache.get(chunkKey);
    if (!cached || cached.visible === visible) return;
    cached.visible = visible;

    if (visible) {
      const filtered = this.filterBillboardsOutsideLod0(cached.combinedTrees);
      writePackedInstancesToPool(this.billboardPool, chunkKey, filtered, 'foliage');
      writePackedInstancesToPool(this.rockPool, chunkKey, cached.rock, 'rock');
    } else {
      removeChunkFromPool(this.billboardPool, chunkKey);
      removeChunkFromPool(this.rockPool, chunkKey);
    }
  }

  public removeChunk(chunkKey: string): void {
    if (this.disposed) return;
    const prevLod0 = this.lod0Bounds.get(chunkKey);
    this.lod0Bounds.delete(chunkKey);
    this.lod1Cache.delete(chunkKey);
    removeChunkFromPool(this.broadleafPool, chunkKey);
    removeChunkFromPool(this.coniferPool, chunkKey);
    removeChunkFromPool(this.shrubPool, chunkKey);
    removeChunkFromPool(this.rockPool, chunkKey);
    removeChunkFromPool(this.billboardPool, chunkKey);
    removeChunkFromPool(this.farmPropPool, chunkKey);
    if (prevLod0) {
      this.refreshOverlappingLod1Chunks(prevLod0);
    }
  }

  public clearAll(): void {
    if (this.disposed) return;
    this.lod0Bounds.clear();
    this.lod1Cache.clear();
    clearPool(this.broadleafPool);
    clearPool(this.coniferPool);
    clearPool(this.shrubPool);
    clearPool(this.rockPool);
    clearPool(this.billboardPool);
    clearPool(this.farmPropPool);
  }

  /**
   * Advances GPU wind animation with zero CPU instance matrix updates.
   */
  public update(dtSeconds: number): void {
    if (this.disposed) return;
    this.uniforms.uTime.value += Math.max(0, Math.min(0.1, dtSeconds));
  }

  public getStats(): FoliageScatterStats {
    const broadleafCount = this.broadleafPool.allocator.getActiveCount();
    const coniferCount = this.coniferPool.allocator.getActiveCount();
    const shrubCount = this.shrubPool.allocator.getActiveCount();
    const rockCount = this.rockPool.allocator.getActiveCount();
    const billboardCount = this.billboardPool.allocator.getActiveCount();
    const farmPropCount = this.farmPropPool.allocator.getActiveCount();

    const drawCalls =
      (broadleafCount > 0 ? 1 : 0) +
      (coniferCount > 0 ? 1 : 0) +
      (shrubCount > 0 ? 1 : 0) +
      (rockCount > 0 ? 1 : 0) +
      (billboardCount > 0 ? 1 : 0) +
      (farmPropCount > 0 ? 1 : 0);

    return {
      drawCalls,
      broadleafCount,
      coniferCount,
      shrubCount,
      rockCount,
      billboardCount,
      farmPropCount,
      totalInstances:
        broadleafCount + coniferCount + shrubCount + rockCount + billboardCount + farmPropCount,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.lod1Cache.clear();

    const pools = [
      this.broadleafPool,
      this.coniferPool,
      this.shrubPool,
      this.rockPool,
      this.billboardPool,
      this.farmPropPool,
    ];
    for (let i = 0; i < pools.length; i++) {
      this.root.remove(pools[i].mesh);
      pools[i].mesh.dispose();
    }

    this.broadleafGeo.dispose();
    this.coniferGeo.dispose();
    this.shrubGeo.dispose();
    this.rockGeo.dispose();
    this.billboardGeo.dispose();
    this.farmPropGeo.dispose();

    this.broadleafMat.dispose();
    this.coniferMat.dispose();
    this.shrubMat.dispose();
    this.rockMat.dispose();
    this.billboardMat.dispose();
    this.farmPropMat.dispose();

    this.atlasTexture.dispose();
    this.billboardTexture.dispose();
  }
}
