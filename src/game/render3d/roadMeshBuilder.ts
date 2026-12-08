/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { CourseBanner, CourseRoute, RouteTheme } from '../types.ts';
import { getSectorAtDistance } from '../track.ts';
import { resolveRouteBanners } from '../stageRace.ts';
import { resolveCourseSceneryConfig } from '../scenerySelector.ts';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';

export type Render3DStylePreset = 'n64' | 'gamecube';

export const ROAD_WIDTH_METERS = 7.5;
export const ROAD_HALF_WIDTH_METERS = ROAD_WIDTH_METERS * 0.5; // 3.75m
export const ROAD_SURFACE_ELEV_M = 0.12;
export const VERGE_WIDTH_METERS = 10.0;
export const VERGE_OUTER_HALF_WIDTH_METERS = ROAD_HALF_WIDTH_METERS + VERGE_WIDTH_METERS; // 13.75m
export const EMBANKMENT_OUTER_HALF_WIDTH_METERS = VERGE_OUTER_HALF_WIDTH_METERS; // 13.75m

const ROAD_TILE_LENGTH_METERS = 8.0;
const VERGE_TILE_LENGTH_METERS = 10.0;
const GROUND_PLANE_SIZE_METERS = 1800;
const GROUND_TILE_SIZE_METERS = 48;

export interface BuiltCourseMeshes {
  root: THREE.Group;
  groundMesh: THREE.Mesh;
  groundTexture: THREE.CanvasTexture;
  groundTileSizeM: number;
  textures: THREE.Texture[];
  applyStylePreset: (preset: Render3DStylePreset, maxAnisotropy: number) => void;
  dispose: () => void;
}

type RoadSurfaceKind = 'tarmac' | 'cobbles' | 'sterrato';

function deterministicNoise(x: number, y: number, seed: number): number {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function parseHexColor(hex: string): [number, number, number] {
  const c = new THREE.Color(hex);
  const rgb = { r: 0, g: 0, b: 0 };
  c.getRGB(rgb, THREE.SRGBColorSpace);
  return [clampByte(rgb.r * 255), clampByte(rgb.g * 255), clampByte(rgb.b * 255)];
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function finalizeTileTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates crisp retro 128x128 tarmac texture with subtle pixel grain,
 * solid white edge lines, and a classic dashed center line.
 */
function createTarmacTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;

  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Subtle 2x2 texel grain for crisp retro N64/GC readability
      const gx = x >> 1;
      const gy = y >> 1;
      const n = deterministicNoise(gx, gy, 11) - 0.5;
      // Subtle wheel-track wear darkening around 1/4 and 3/4 road width
      const u = x / size;
      const trackL = Math.exp(-Math.pow((u - 0.28) / 0.11, 2));
      const trackR = Math.exp(-Math.pow((u - 0.72) / 0.11, 2));
      const wear = (trackL + trackR) * 8;
      const base = 84 - wear + n * 16;

      const idx = (y * size + x) * 4;
      data[idx] = clampByte(base);
      data[idx + 1] = clampByte(base + 2);
      data[idx + 2] = clampByte(base + 6);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Subtle asphalt edge curb darkening
  ctx.fillStyle = 'rgba(26, 30, 36, 0.55)';
  ctx.fillRect(0, 0, 4, size);
  ctx.fillRect(size - 4, 0, 4, size);

  // Crisp solid edge lines
  ctx.fillStyle = '#e8ecf0';
  ctx.fillRect(6, 0, 3, size);
  ctx.fillRect(size - 9, 0, 3, size);

  // Classic dashed centerline
  ctx.fillStyle = '#f2e8b8';
  ctx.fillRect(size / 2 - 2, 16, 4, 48);
  ctx.fillRect(size / 2 - 2, 80, 4, 32);

  return finalizeTileTexture(canvas);
}

/**
 * Generates crisp retro 128x128 Paris-Roubaix granite cobblestone pavé texture.
 */
function createCobblesTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;

  // Dark earthy mortar base
  ctx.fillStyle = '#3b352d';
  ctx.fillRect(0, 0, size, size);

  const rows = 16;
  const cols = 12;
  const rowH = size / rows;
  const colW = size / cols;

  for (let r = 0; r < rows; r++) {
    const stagger = (r % 2) * (colW * 0.5);
    for (let c = -1; c <= cols; c++) {
      const n1 = deterministicNoise(c + 17, r, 37);
      const n2 = deterministicNoise(c + 53, r, 73);
      const shade = 92 + Math.floor(n1 * 48);
      const warm = Math.floor((n2 - 0.5) * 18);

      const x = Math.round(c * colW + stagger);
      const y = Math.round(r * rowH);
      const w = Math.max(2, Math.round(colW) - 2);
      const h = Math.max(2, Math.round(rowH) - 2);

      // Stone body
      ctx.fillStyle = `rgb(${clampByte(shade + warm)}, ${clampByte(shade + warm * 0.6)}, ${clampByte(shade - warm * 0.4)})`;
      ctx.fillRect(x + 1, y + 1, w, h);

      // Crisp top highlight bevel
      ctx.fillStyle = `rgba(235, 232, 224, ${0.14 + n2 * 0.14})`;
      ctx.fillRect(x + 1, y + 1, w, 2);

      // Bottom shadow edge
      ctx.fillStyle = 'rgba(20, 18, 15, 0.32)';
      ctx.fillRect(x + 1, y + h - 1, w, 1);
    }
  }

  // Dusty earthen shoulder strips along the edges of the pavé crown
  ctx.fillStyle = 'rgba(116, 98, 72, 0.58)';
  ctx.fillRect(0, 0, 7, size);
  ctx.fillRect(size - 7, 0, 7, size);

  return finalizeTileTexture(canvas);
}

/**
 * Generates crisp retro 128x128 Strade Bianche white gravel (sterrato) texture.
 */
function createSterratoTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const gx = x >> 1;
      const gy = y >> 1;
      const n = deterministicNoise(gx, gy, 91) - 0.5;
      const pebble = deterministicNoise(x, y, 131);
      const u = x / size;

      // Packed lighter tire tracks & warmer dusty loose gravel center/edges
      const rutL = Math.exp(-Math.pow((u - 0.30) / 0.10, 2));
      const rutR = Math.exp(-Math.pow((u - 0.70) / 0.10, 2));
      const rutBoost = (rutL + rutR) * 14;
      const edgeDust = Math.max(0, 1 - Math.min(u, 1 - u) / 0.12) * 18;
      const pebbleBump = pebble > 0.88 ? 16 : pebble < 0.08 ? -18 : 0;

      const idx = (y * size + x) * 4;
      data[idx] = clampByte(206 + rutBoost - edgeDust * 0.4 + n * 20 + pebbleBump);
      data[idx + 1] = clampByte(192 + rutBoost - edgeDust * 0.65 + n * 18 + pebbleBump);
      data[idx + 2] = clampByte(162 + rutBoost - edgeDust * 0.95 + n * 16 + pebbleBump);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  return finalizeTileTexture(canvas);
}

/**
 * Generates crisp retro 64x64 biome-colored verge shoulder texture (narrow gravel lip near tarmac
 * blending smoothly into natural earthy grass/meadow across the 10m sloped apron).
 */
function createVergeTexture(landColorHex: string): THREE.CanvasTexture {
  const size = 64;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  const [rawR, rawG, rawB] = parseHexColor(landColorHex);

  // Soften toward natural earthy roadside foliage/grass (never harsh neon green or bright blue)
  const earthR = 114;
  const earthG = 118;
  const earthB = 82;
  const lr = rawR * 0.78 + earthR * 0.22;
  const lg = Math.min(168, rawG * 0.78 + earthG * 0.22);
  const lb = Math.min(rawG * 0.85, rawB * 0.78 + earthB * 0.22);

  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1); // 0 = inner edge near tarmac, 1 = outer 10m verge edge
      const coarse = deterministicNoise(x >> 2, y >> 2, 199) - 0.5;
      const n = deterministicNoise(x >> 1, y >> 1, 211) - 0.5;
      const speck = deterministicNoise(x, y, 251) > 0.86 ? 10 : 0;

      // Narrow ~1.2m compacted gravel/dirt lip right beside the asphalt (u < 0.14)
      const gravelBlend = Math.max(0, 1 - u / 0.14);
      const gr = 144 + n * 16 + coarse * 8;
      const gg = 136 + n * 16 + coarse * 8;
      const gb = 118 + n * 12 + coarse * 6;

      // Subtle natural earth-grass mottling across the outer 10m apron
      const br = lr + coarse * 18 + n * 14 + speck;
      const bg = lg + coarse * 20 + n * 16 + speck;
      const bb = lb + coarse * 12 + n * 10 + speck * 0.5;

      const idx = (y * size + x) * 4;
      data[idx] = clampByte(br * (1 - gravelBlend) + gr * gravelBlend);
      data[idx + 1] = clampByte(bg * (1 - gravelBlend) + gg * gravelBlend);
      data[idx + 2] = clampByte(bb * (1 - gravelBlend) + gb * gravelBlend);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = finalizeTileTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/**
 * Generates a coarse retro 128x128 biome-colored patchwork terrain texture for the base ground plane.
 */
function createBiomeGroundTexture(landColorHex: string): THREE.CanvasTexture {
  const size = 128;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  const [lr, lg, lb] = parseHexColor(landColorHex);
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Subtle low-frequency retro field patches + pixel grain
      const patchX = x >> 4;
      const patchY = y >> 4;
      const patchShift = (deterministicNoise(patchX, patchY, 307) - 0.5) * 18;
      const fine = (deterministicNoise(x >> 2, y >> 2, 353) - 0.5) * 14;

      const idx = (y * size + x) * 4;
      data[idx] = clampByte(lr * 0.94 + patchShift + fine);
      data[idx + 1] = clampByte(lg * 0.96 + patchShift + fine);
      data[idx + 2] = clampByte(lb * 0.92 + patchShift * 0.7 + fine * 0.7);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  return finalizeTileTexture(canvas);
}

type ArchKind = 'start' | 'kom' | 'sprint' | 'finish';

interface ArchSpec {
  kind: ArchKind;
  distM: number;
  label: string;
  sublabel?: string;
}

function createArchBannerTexture(spec: ArchSpec): THREE.CanvasTexture {
  const w = 256;
  const h = 64;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d')!;

  if (spec.kind === 'start') {
    ctx.fillStyle = '#183b7a';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#f5c430';
    ctx.fillRect(0, 0, w, 7);
    ctx.fillRect(0, h - 7, w, 7);
  } else if (spec.kind === 'kom') {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, w, h);
    // Classic Tour polka dots
    ctx.fillStyle = '#dc2626';
    for (let y = 8; y < h; y += 18) {
      const rowOffset = (Math.floor(y / 18) % 2) * 14;
      for (let x = 8 + rowOffset; x < w; x += 28) {
        ctx.beginPath();
        ctx.arc(x, y, 5.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
    ctx.fillRect(28, 12, w - 56, h - 24);
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 3;
    ctx.strokeRect(28, 12, w - 56, h - 24);
  } else if (spec.kind === 'sprint') {
    ctx.fillStyle = '#0f8a48';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(0, 0, w, 7);
    ctx.fillRect(0, h - 7, w, 7);
    // Diagonal speed stripes at ends
    ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
    for (let i = 0; i < 3; i++) {
      ctx.fillRect(8 + i * 10, 10, 5, h - 20);
      ctx.fillRect(w - 13 - i * 10, 10, 5, h - 20);
    }
  } else {
    // Finish checkered banner
    ctx.fillStyle = '#111827';
    ctx.fillRect(0, 0, w, h);
    const sq = 8;
    for (let x = 0; x < w; x += sq) {
      const even = (x / sq) % 2 === 0;
      ctx.fillStyle = even ? '#f8fafc' : '#111827';
      ctx.fillRect(x, 0, sq, sq);
      ctx.fillStyle = even ? '#111827' : '#f8fafc';
      ctx.fillRect(x, h - sq, sq, sq);
    }
    ctx.fillStyle = '#b91c1c';
    ctx.fillRect(0, sq, w, h - sq * 2);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 22px monospace';
  const mainY = spec.sublabel ? h * 0.41 : h * 0.52;
  ctx.fillText(spec.label.slice(0, 20), w * 0.5, mainY);

  if (spec.sublabel) {
    ctx.fillStyle = spec.kind === 'finish' ? '#fde047' : '#e2e8f0';
    ctx.font = 'bold 12px monospace';
    ctx.fillText(spec.sublabel.slice(0, 28), w * 0.5, h * 0.72);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createRoadStripTexture(kind: ArchKind): THREE.CanvasTexture {
  const w = 128;
  const h = 32;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d')!;

  if (kind === 'finish') {
    const sq = 8;
    for (let y = 0; y < h; y += sq) {
      for (let x = 0; x < w; x += sq) {
        const white = ((x / sq + y / sq) & 1) === 0;
        ctx.fillStyle = white ? '#f8fafc' : '#111827';
        ctx.fillRect(x, y, sq, sq);
      }
    }
  } else if (kind === 'kom') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(0, 0, w, 6);
    ctx.fillRect(0, h - 6, w, 6);
  } else if (kind === 'sprint') {
    ctx.fillStyle = '#10b981';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 10, w, 12);
  } else {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 8, w, 16);
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(0, 0, w, 6);
    ctx.fillRect(0, h - 6, w, 6);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function resolveSurfaceIndex(distM: number, course: CourseRoute): number {
  const clamped = Math.max(0, Math.min(course.totalDistanceKm * 1000, distM));
  const sector = getSectorAtDistance(clamped, course);
  const roadType: RoadSurfaceKind = sector?.roadType || 'tarmac';
  if (roadType === 'cobbles') return 1;
  if (roadType === 'sterrato') return 2;
  return 0;
}

function buildRoadRibbonGeometry(spline: CourseSpline3D, course: CourseRoute): THREE.BufferGeometry {
  const n = spline.sampleCount;
  const positions = new Float32Array(n * 2 * 3);
  const normals = new Float32Array(n * 2 * 3);
  const uvs = new Float32Array(n * 2 * 2);

  const frame = createRoadFrame3D();

  for (let i = 0; i < n; i++) {
    const distM = spline.getSampleDistance(i);
    spline.sampleRoadFrame(distM, 0, frame);

    const surfaceY = frame.position.y + ROAD_SURFACE_ELEV_M;
    const lx = frame.position.x - frame.right.x * ROAD_HALF_WIDTH_METERS;
    const ly = surfaceY;
    const lz = frame.position.z - frame.right.z * ROAD_HALF_WIDTH_METERS;

    const rx = frame.position.x + frame.right.x * ROAD_HALF_WIDTH_METERS;
    const ry = surfaceY;
    const rz = frame.position.z + frame.right.z * ROAD_HALF_WIDTH_METERS;

    const baseV = i * 2;
    const pIdx = baseV * 3;
    positions[pIdx] = lx;
    positions[pIdx + 1] = ly;
    positions[pIdx + 2] = lz;
    positions[pIdx + 3] = rx;
    positions[pIdx + 4] = ry;
    positions[pIdx + 5] = rz;

    normals[pIdx] = frame.up.x;
    normals[pIdx + 1] = frame.up.y;
    normals[pIdx + 2] = frame.up.z;
    normals[pIdx + 3] = frame.up.x;
    normals[pIdx + 4] = frame.up.y;
    normals[pIdx + 5] = frame.up.z;

    const vCoord = distM / ROAD_TILE_LENGTH_METERS;
    const uvIdx = baseV * 2;
    uvs[uvIdx] = 0;
    uvs[uvIdx + 1] = vCoord;
    uvs[uvIdx + 2] = 1;
    uvs[uvIdx + 3] = vCoord;
  }

  const segCount = Math.max(0, n - 1);
  const indices = new Uint32Array(segCount * 6);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));

  let runStartIdx = 0;
  let runSurface = segCount > 0 ? resolveSurfaceIndex(spline.getSampleDistance(0) + spline.stepM * 0.5, course) : 0;

  for (let i = 0; i < segCount; i++) {
    const midDist = spline.getSampleDistance(i) + spline.stepM * 0.5;
    const surface = resolveSurfaceIndex(midDist, course);

    const a0 = i * 2;
    const b0 = a0 + 1;
    const a1 = a0 + 2;
    const b1 = a0 + 3;

    const idxOffset = i * 6;
    // Counter-clockwise upward-facing triangles
    indices[idxOffset] = a0;
    indices[idxOffset + 1] = b0;
    indices[idxOffset + 2] = b1;
    indices[idxOffset + 3] = a0;
    indices[idxOffset + 4] = b1;
    indices[idxOffset + 5] = a1;

    if (surface !== runSurface) {
      geom.addGroup(runStartIdx * 6, (i - runStartIdx) * 6, runSurface);
      runStartIdx = i;
      runSurface = surface;
    }
  }
  if (segCount > 0) {
    geom.addGroup(runStartIdx * 6, (segCount - runStartIdx) * 6, runSurface);
  }

  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Builds wide 10m sloped grassy/gravel verge aprons on BOTH sides of the road,
 * sloping gently from road-edge height (+0.10m) down to -2.0m at the outer edge (13.75m)
 * so the road tucks seamlessly into the -1.4m carved terrain trench on crests and switchbacks.
 */
function buildVergeAndEmbankmentGeometry(spline: CourseSpline3D): THREE.BufferGeometry {
  const n = spline.sampleCount;
  // 6 vertices per cross-section:
  // Left apron (3): outer (-13.75m, -2.0m), mid (-6.75m, -0.34m), innerEdge (-3.75m, +0.10m)
  // Right apron (3): innerEdge (+3.75m, +0.10m), mid (+6.75m, -0.34m), outer (+13.75m, -2.0m)
  const vertsPerRow = 6;
  const positions = new Float32Array(n * vertsPerRow * 3);
  const colors = new Float32Array(n * vertsPerRow * 3);
  const uvs = new Float32Array(n * vertsPerRow * 2);

  const midHalfWidth = ROAD_HALF_WIDTH_METERS + 3.0; // 6.75m
  const outerHalfWidth = VERGE_OUTER_HALF_WIDTH_METERS; // 13.75m (10m wide apron per side)
  const innerEdgeY = ROAD_SURFACE_ELEV_M - 0.02; // +0.10m (flush under tarmac curb, zero z-fighting)

  const offsets = [
    -outerHalfWidth,
    -midHalfWidth,
    -ROAD_HALF_WIDTH_METERS,
    ROAD_HALF_WIDTH_METERS,
    midHalfWidth,
    outerHalfWidth,
  ];
  const yDrops = [-2.0, -0.34, innerEdgeY, innerEdgeY, -0.34, -2.0];
  // Clamped [0..1] U coordinates across the 10m apron (0 = gravel lip at tarmac, 1 = outer grass skirt)
  const uCoords = [1.0, 0.30, 0.0, 0.0, 0.30, 1.0];
  // Gentle grounding shading gradient from shoulder into the terrain seam
  const shades = [0.84, 0.96, 1.0, 1.0, 0.96, 0.84];

  const frame = createRoadFrame3D();

  for (let i = 0; i < n; i++) {
    const distM = spline.getSampleDistance(i);
    spline.sampleRoadFrame(distM, 0, frame);
    const vCoord = distM / VERGE_TILE_LENGTH_METERS;

    for (let k = 0; k < vertsPerRow; k++) {
      const vIdx = i * vertsPerRow + k;
      const pIdx = vIdx * 3;
      const lat = offsets[k];
      positions[pIdx] = frame.position.x + frame.right.x * lat;
      positions[pIdx + 1] = frame.position.y + yDrops[k];
      positions[pIdx + 2] = frame.position.z + frame.right.z * lat;

      const s = shades[k];
      colors[pIdx] = s;
      colors[pIdx + 1] = s;
      colors[pIdx + 2] = s;

      const uvIdx = vIdx * 2;
      uvs[uvIdx] = uCoords[k];
      uvs[uvIdx + 1] = vCoord;
    }
  }

  const segCount = Math.max(0, n - 1);
  // 4 quads per segment (2 left, 2 right) => 4 * 6 = 24 indices per segment
  const indices = new Uint32Array(segCount * 24);
  const quadPairs: ReadonlyArray<[number, number]> = [
    [0, 1],
    [1, 2],
    [3, 4],
    [4, 5],
  ];

  let out = 0;
  for (let i = 0; i < segCount; i++) {
    const row0 = i * vertsPerRow;
    const row1 = (i + 1) * vertsPerRow;
    for (let q = 0; q < quadPairs.length; q++) {
      const [aOff, bOff] = quadPairs[q];
      const a0 = row0 + aOff;
      const b0 = row0 + bOff;
      const a1 = row1 + aOff;
      const b1 = row1 + bOff;
      indices[out++] = a0;
      indices[out++] = b0;
      indices[out++] = b1;
      indices[out++] = a0;
      indices[out++] = b1;
      indices[out++] = a1;
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return geom;
}

function collectCourseArchSpecs(course: CourseRoute): ArchSpec[] {
  const specs: ArchSpec[] = [];
  const totalM = Math.max(100, (course.totalDistanceKm || 10) * 1000);

  // 1. Start / KM 0 Arch
  specs.push({
    kind: 'start',
    distM: 0,
    label: 'START • KM 0',
    sublabel: course.startLocation || course.name,
  });

  // 2. Intermediate KOM & Sprint arches from course data
  const banners: CourseBanner[] = resolveRouteBanners(course);
  for (const banner of banners) {
    const distM = banner.distanceKm * 1000;
    if (distM <= 30 || distM >= totalM - 30) continue;
    if (banner.type === 'kom') {
      const catLabel = banner.category ? banner.category.toUpperCase() : 'KOM';
      specs.push({
        kind: 'kom',
        distM,
        label: `KOM • ${catLabel}`,
        sublabel: banner.name,
      });
    } else {
      specs.push({
        kind: 'sprint',
        distM,
        label: 'SPRINT',
        sublabel: banner.name,
      });
    }
  }

  // 3. Finish Arch
  specs.push({
    kind: 'finish',
    distM: totalM,
    label: 'FINISH',
    sublabel: course.finishFeature || course.finishLocation || `${course.totalDistanceKm.toFixed(1)} KM`,
  });

  return specs;
}

function buildOverheadArchGroup(
  spec: ArchSpec,
  spline: CourseSpline3D,
  sharedPillarGeom: THREE.BoxGeometry,
  sharedCapGeom: THREE.BoxGeometry,
  sharedBannerGeom: THREE.BoxGeometry,
  sharedLineGeom: THREE.PlaneGeometry,
  geometriesToDispose: THREE.BufferGeometry[],
  materialsToDispose: THREE.Material[],
  texturesToDispose: THREE.Texture[]
): THREE.Group {
  const group = new THREE.Group();
  const frame = createRoadFrame3D();
  spline.sampleRoadFrame(spec.distM, 0, frame);

  // Build plumb vertical basis aligned strictly perpendicular to road spline:
  // X = frame.right (horizontal across road), Y = worldUp (0,1,0), Z = -horizForward
  const xAxis = new THREE.Vector3(frame.right.x, 0, frame.right.z).normalize();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const zAxis = new THREE.Vector3().crossVectors(xAxis, yAxis).normalize();

  const basis = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  const gantry = new THREE.Group();
  gantry.position.set(frame.position.x, frame.position.y + ROAD_SURFACE_ELEV_M, frame.position.z);
  gantry.quaternion.setFromRotationMatrix(basis);

  const pillarColor =
    spec.kind === 'finish'
      ? 0xe2e8f0
      : spec.kind === 'kom'
      ? 0xdc2626
      : spec.kind === 'sprint'
      ? 0x10b981
      : 0x2563eb;
  const accentColor =
    spec.kind === 'finish'
      ? 0xfacc15
      : spec.kind === 'kom'
      ? 0xf8fafc
      : spec.kind === 'sprint'
      ? 0xfacc15
      : 0xf5c430;

  const pillarMat = new THREE.MeshLambertMaterial({ color: pillarColor });
  const capMat = new THREE.MeshLambertMaterial({ color: accentColor });
  materialsToDispose.push(pillarMat, capMat);

  const pillarHalfSpan = ROAD_HALF_WIDTH_METERS + 0.72; // 4.47m outside tarmac edges
  const leftPillar = new THREE.Mesh(sharedPillarGeom, pillarMat);
  leftPillar.position.set(-pillarHalfSpan, 2.3, 0);
  gantry.add(leftPillar);

  const rightPillar = new THREE.Mesh(sharedPillarGeom, pillarMat);
  rightPillar.position.set(pillarHalfSpan, 2.3, 0);
  gantry.add(rightPillar);

  const leftCap = new THREE.Mesh(sharedCapGeom, capMat);
  leftCap.position.set(-pillarHalfSpan, 6.22, 0);
  gantry.add(leftCap);

  const rightCap = new THREE.Mesh(sharedCapGeom, capMat);
  rightCap.position.set(pillarHalfSpan, 6.22, 0);
  gantry.add(rightCap);

  const bannerTex = createArchBannerTexture(spec);
  texturesToDispose.push(bannerTex);

  const sideBannerMat = new THREE.MeshLambertMaterial({ color: pillarColor });
  const faceBannerMat = new THREE.MeshLambertMaterial({
    map: bannerTex,
    emissive: new THREE.Color(0x222222),
  });
  materialsToDispose.push(sideBannerMat, faceBannerMat);

  // BoxGeometry material order: +X, -X, +Y, -Y, +Z (facing oncoming riders), -Z (rear)
  const bannerBoard = new THREE.Mesh(sharedBannerGeom, [
    sideBannerMat,
    sideBannerMat,
    sideBannerMat,
    sideBannerMat,
    faceBannerMat,
    faceBannerMat,
  ]);
  bannerBoard.position.set(0, 5.25, 0);
  gantry.add(bannerBoard);
  group.add(gantry);

  // Road painted timing strip lying strictly flush along the road plane (right, up, -tangent)
  const roadTex = createRoadStripTexture(spec.kind);
  texturesToDispose.push(roadTex);
  const roadStripMat = new THREE.MeshLambertMaterial({
    map: roadTex,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  materialsToDispose.push(roadStripMat);

  const rRight = new THREE.Vector3(frame.right.x, frame.right.y, frame.right.z).normalize();
  const rUp = new THREE.Vector3(frame.up.x, frame.up.y, frame.up.z).normalize();
  const rBack = new THREE.Vector3(-frame.tangent.x, -frame.tangent.y, -frame.tangent.z).normalize();
  const roadBasis = new THREE.Matrix4().makeBasis(rRight, rUp, rBack);

  const stripMesh = new THREE.Mesh(sharedLineGeom, roadStripMat);
  stripMesh.position.set(
    frame.position.x + frame.up.x * 0.03,
    frame.position.y + ROAD_SURFACE_ELEV_M + frame.up.y * 0.03,
    frame.position.z + frame.up.z * 0.03
  );
  // PlaneGeometry lies in XY facing +Z; rotate -90 deg around X in local road space so it lies in XZ facing +Y (road up)
  const localLayFlat = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
  roadBasis.multiply(localLayFlat);
  stripMesh.quaternion.setFromRotationMatrix(roadBasis);
  group.add(stripMesh);

  void geometriesToDispose; // shared geometries disposed once by parent
  return group;
}

/**
 * Builds the extruded 3D road ribbon, verge/embankment apron, overhead course arches,
 * and biome-colored base ground plane for a CourseSpline3D.
 */
export function buildCourseRoadMeshes(
  spline: CourseSpline3D,
  course: CourseRoute,
  themeOverride?: RouteTheme
): BuiltCourseMeshes {
  const root = new THREE.Group();
  root.name = `course-road-${course.id}`;

  const scenery = resolveCourseSceneryConfig(course, themeOverride ?? course.theme);
  const landColorHex = scenery.preset.landColor || '#4d7c4a';

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];

  // 1. Road Surface Textures & Materials (Tarmac, Cobbles, Sterrato)
  const tarmacTex = createTarmacTexture();
  const cobblesTex = createCobblesTexture();
  const sterratoTex = createSterratoTexture();
  textures.push(tarmacTex, cobblesTex, sterratoTex);

  const tarmacMat = new THREE.MeshLambertMaterial({ map: tarmacTex });
  const cobblesMat = new THREE.MeshLambertMaterial({ map: cobblesTex });
  const sterratoMat = new THREE.MeshLambertMaterial({ map: sterratoTex });
  materials.push(tarmacMat, cobblesMat, sterratoMat);

  const roadGeom = buildRoadRibbonGeometry(spline, course);
  geometries.push(roadGeom);
  const roadMesh = new THREE.Mesh(roadGeom, [tarmacMat, cobblesMat, sterratoMat]);
  roadMesh.name = 'road-ribbon';
  roadMesh.frustumCulled = false;
  root.add(roadMesh);

  // 2. Grassy/Gravel Verge Apron + Grounded Embankment Skirt
  const vergeTex = createVergeTexture(landColorHex);
  textures.push(vergeTex);
  const vergeMat = new THREE.MeshLambertMaterial({
    map: vergeTex,
    vertexColors: true,
  });
  materials.push(vergeMat);

  const vergeGeom = buildVergeAndEmbankmentGeometry(spline);
  geometries.push(vergeGeom);
  const vergeMesh = new THREE.Mesh(vergeGeom, vergeMat);
  vergeMesh.name = 'road-verge-apron';
  vergeMesh.frustumCulled = false;
  root.add(vergeMesh);

  // 3. Overhead Arches (Start/KM 0, KOM, Sprint, Finish)
  const archesGroup = new THREE.Group();
  archesGroup.name = 'course-arches';
  const sharedPillarGeom = new THREE.BoxGeometry(0.42, 7.6, 0.42);
  const sharedCapGeom = new THREE.BoxGeometry(0.62, 0.34, 0.62);
  const sharedBannerGeom = new THREE.BoxGeometry(ROAD_WIDTH_METERS + 2.1, 1.35, 0.48);
  const sharedLineGeom = new THREE.PlaneGeometry(ROAD_WIDTH_METERS - 0.15, 1.45);
  geometries.push(sharedPillarGeom, sharedCapGeom, sharedBannerGeom, sharedLineGeom);

  const archSpecs = collectCourseArchSpecs(course);
  for (const spec of archSpecs) {
    const archGroup = buildOverheadArchGroup(
      spec,
      spline,
      sharedPillarGeom,
      sharedCapGeom,
      sharedBannerGeom,
      sharedLineGeom,
      geometries,
      materials,
      textures
    );
    archesGroup.add(archGroup);
  }
  root.add(archesGroup);

  // 4. Coarse Biome Base Ground Plane (horizon foundation before Step 3 DEM terrain)
  const groundTexture = createBiomeGroundTexture(landColorHex);
  groundTexture.repeat.set(
    GROUND_PLANE_SIZE_METERS / GROUND_TILE_SIZE_METERS,
    GROUND_PLANE_SIZE_METERS / GROUND_TILE_SIZE_METERS
  );
  textures.push(groundTexture);

  const groundGeom = new THREE.PlaneGeometry(GROUND_PLANE_SIZE_METERS, GROUND_PLANE_SIZE_METERS, 1, 1);
  groundGeom.rotateX(-Math.PI / 2);
  geometries.push(groundGeom);

  const groundMat = new THREE.MeshLambertMaterial({ map: groundTexture });
  materials.push(groundMat);

  const groundMesh = new THREE.Mesh(groundGeom, groundMat);
  groundMesh.name = 'biome-base-ground';
  groundMesh.position.y = -3.0;
  groundMesh.frustumCulled = false;

  const applyStylePreset = (preset: Render3DStylePreset, maxAnisotropy: number) => {
    const isN64 = preset === 'n64';
    const aniso = isN64 ? 1 : Math.min(8, Math.max(1, maxAnisotropy));
    for (let i = 0; i < textures.length; i++) {
      const tex = textures[i];
      if (isN64) {
        tex.magFilter = THREE.NearestFilter;
        tex.minFilter = THREE.NearestFilter;
        tex.generateMipmaps = false;
      } else {
        tex.magFilter = THREE.LinearFilter;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.generateMipmaps = true;
      }
      tex.anisotropy = aniso;
      tex.needsUpdate = true;
    }
  };

  const dispose = () => {
    for (let i = 0; i < geometries.length; i++) {
      geometries[i].dispose();
    }
    for (let i = 0; i < materials.length; i++) {
      materials[i].dispose();
    }
    for (let i = 0; i < textures.length; i++) {
      textures[i].dispose();
    }
  };

  return {
    root,
    groundMesh,
    groundTexture,
    groundTileSizeM: GROUND_TILE_SIZE_METERS,
    textures,
    applyStylePreset,
    dispose,
  };
}
