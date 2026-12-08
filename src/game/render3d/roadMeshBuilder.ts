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
export const VERGE_WIDTH_METERS = 12.25;
export const VERGE_MID_HALF_WIDTH_METERS = ROAD_HALF_WIDTH_METERS + 3.25; // 7.0m
export const VERGE_OUTER_HALF_WIDTH_METERS = ROAD_HALF_WIDTH_METERS + VERGE_WIDTH_METERS; // 16.0m
export const EMBANKMENT_OUTER_HALF_WIDTH_METERS = VERGE_OUTER_HALF_WIDTH_METERS; // 16.0m

const VERGE_INNER_Y_OFFSET = ROAD_SURFACE_ELEV_M - 0.02; // +0.10m
const VERGE_MID_Y_OFFSET = -0.34;
const VERGE_OUTER_Y_OFFSET = -2.0;

/**
 * Exact elevation profile of the attached +-16m grassy/earth road verge apron
 * so clutter, barriers, and spectators sit flush on the visible shoulder surface.
 */
export function sampleRoadVergeApronY(distToCenterM: number, roadY: number): number {
  if (distToCenterM <= ROAD_HALF_WIDTH_METERS) {
    return roadY + VERGE_INNER_Y_OFFSET;
  }
  if (distToCenterM <= VERGE_MID_HALF_WIDTH_METERS) {
    const t =
      (distToCenterM - ROAD_HALF_WIDTH_METERS) /
      (VERGE_MID_HALF_WIDTH_METERS - ROAD_HALF_WIDTH_METERS);
    return roadY + VERGE_INNER_Y_OFFSET + (VERGE_MID_Y_OFFSET - VERGE_INNER_Y_OFFSET) * t;
  }
  if (distToCenterM <= VERGE_OUTER_HALF_WIDTH_METERS) {
    const t =
      (distToCenterM - VERGE_MID_HALF_WIDTH_METERS) /
      (VERGE_OUTER_HALF_WIDTH_METERS - VERGE_MID_HALF_WIDTH_METERS);
    return roadY + VERGE_MID_Y_OFFSET + (VERGE_OUTER_Y_OFFSET - VERGE_MID_Y_OFFSET) * t;
  }
  return roadY + VERGE_OUTER_Y_OFFSET;
}

const ROAD_TILE_LENGTH_METERS = 8.0;
const VERGE_TILE_LENGTH_METERS = 10.0;
const GROUND_PLANE_SIZE_METERS = 1800;
const GROUND_TILE_SIZE_METERS = 48;

export type ArchKind3D = 'start' | 'kom' | 'sprint' | 'flamme-rouge' | 'finish';

export interface ArchMarker3D {
  kind: ArchKind3D;
  distM: number;
  label: string;
  sublabel?: string;
  worldX: number;
  worldY: number;
  worldZ: number;
}

export interface BuiltCourseMeshes {
  root: THREE.Group;
  groundMesh: THREE.Mesh;
  groundTexture: THREE.CanvasTexture;
  groundTileSizeM: number;
  textures: THREE.Texture[];
  archMarkers: ArchMarker3D[];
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

      // Narrow ~1.35m compacted gravel/dirt lip right beside the asphalt (u < 0.11)
      const gravelBlend = Math.max(0, 1 - u / 0.11);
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

interface ArchSpec {
  kind: ArchKind3D;
  distM: number;
  label: string;
  sublabel?: string;
}

/**
 * Generates crisp high-contrast 512x128 overhead arch banner textures legible from 80m+ down the road.
 */
function createArchBannerTexture(spec: ArchSpec): THREE.CanvasTexture {
  const w = 512;
  const h = 128;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d')!;

  if (spec.kind === 'start') {
    ctx.fillStyle = '#153675';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#fbbf24';
    ctx.fillRect(0, 0, w, 14);
    ctx.fillRect(0, h - 14, w, 14);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(0, 14, 34, h - 28);
    ctx.fillRect(w - 34, 14, 34, h - 28);
  } else if (spec.kind === 'kom') {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, w, h);
    // Classic Tour polka dots framing the central dark plaque
    ctx.fillStyle = '#dc2626';
    for (let y = 14; y < h; y += 30) {
      const rowOffset = (Math.floor(y / 30) % 2) * 24;
      for (let x = 14 + rowOffset; x < w; x += 48) {
        ctx.beginPath();
        ctx.arc(x, y, 10.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.fillStyle = 'rgba(15, 23, 42, 0.94)';
    ctx.fillRect(46, 16, w - 92, h - 32);
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 6;
    ctx.strokeRect(46, 16, w - 92, h - 32);
  } else if (spec.kind === 'sprint') {
    ctx.fillStyle = '#0d8242';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(0, 0, w, 14);
    ctx.fillRect(0, h - 14, w, 14);
    // High-contrast speed chevrons at ends
    ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
    for (let i = 0; i < 3; i++) {
      ctx.fillRect(16 + i * 20, 18, 10, h - 36);
      ctx.fillRect(w - 26 - i * 20, 18, 10, h - 36);
    }
  } else if (spec.kind === 'flamme-rouge') {
    // Classic red 1 KM Flamme Rouge banner
    ctx.fillStyle = '#b91c1c';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, w, 12);
    ctx.fillRect(0, h - 12, w, 12);
    // Iconic red kite diamond badges flanking the center
    const drawKite = (cx: number) => {
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.moveTo(cx, 24);
      ctx.lineTo(cx + 24, h * 0.5);
      ctx.lineTo(cx, h - 24);
      ctx.lineTo(cx - 24, h * 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#dc2626';
      ctx.beginPath();
      ctx.moveTo(cx, 32);
      ctx.lineTo(cx + 16, h * 0.5);
      ctx.lineTo(cx, h - 32);
      ctx.lineTo(cx - 16, h * 0.5);
      ctx.closePath();
      ctx.fill();
    };
    drawKite(62);
    drawKite(w - 62);
  } else {
    // Finish checkered banner
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, w, h);
    const sq = 16;
    for (let x = 0; x < w; x += sq) {
      const even = (x / sq) % 2 === 0;
      ctx.fillStyle = even ? '#f8fafc' : '#0f172a';
      ctx.fillRect(x, 0, sq, sq);
      ctx.fillStyle = even ? '#0f172a' : '#f8fafc';
      ctx.fillRect(x, h - sq, sq, sq);
    }
    ctx.fillStyle = '#b91c1c';
    ctx.fillRect(0, sq, w, h - sq * 2);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';

  const mainText = spec.label.slice(0, 18);
  ctx.font = 'bold 48px monospace';
  const mainY = spec.sublabel ? h * 0.40 : h * 0.52;
  ctx.lineWidth = 7;
  ctx.strokeStyle = 'rgba(9, 13, 22, 0.85)';
  ctx.strokeText(mainText, w * 0.5, mainY);
  ctx.fillStyle = spec.kind === 'flamme-rouge' ? '#fef08a' : '#ffffff';
  ctx.fillText(mainText, w * 0.5, mainY);

  if (spec.sublabel) {
    const subText = spec.sublabel.toUpperCase().slice(0, 26);
    ctx.font = 'bold 22px monospace';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(9, 13, 22, 0.85)';
    ctx.strokeText(subText, w * 0.5, h * 0.74);
    ctx.fillStyle =
      spec.kind === 'finish' || spec.kind === 'sprint' ? '#fde047' : '#f1f5f9';
    ctx.fillText(subText, w * 0.5, h * 0.74);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createRoadStripTexture(kind: ArchKind3D): THREE.CanvasTexture {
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
  } else if (kind === 'flamme-rouge') {
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 11, w, 10);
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

/**
 * Generates a single 4-row 256x256 road-chalk texture atlas for sparse climb markings
 * (batched into 1 merged BufferGeometry = 1 draw call for the entire course).
 */
function createRoadChalkAtlasTexture(): THREE.CanvasTexture {
  const size = 256;
  const rows = 4;
  const rowH = size / rows;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const labels = ['ALLEZ!', 'VAMOS!', 'ALLEZ! ALLEZ!', 'KOM ▲'];
  const colors = ['#f8fafc', '#fef08a', '#f8fafc', '#fecaca'];

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let r = 0; r < rows; r++) {
    const cy = r * rowH + rowH * 0.5;
    ctx.font = r === 2 ? 'bold 30px monospace' : 'bold 38px monospace';
    ctx.fillStyle = colors[r];
    ctx.fillText(labels[r], size * 0.5, cy);
  }

  // Subtle hand-painted asphalt chalk grain erosion
  const img = ctx.getImageData(0, 0, size, size);
  const data = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      if (data[idx + 3] > 20) {
        const grain = deterministicNoise(x >> 1, y >> 1, 977);
        if (grain < 0.22) {
          data[idx + 3] = Math.round(data[idx + 3] * 0.35);
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);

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

function collectAdaptiveRoadDistances(spline: CourseSpline3D, course: CourseRoute): Float64Array {
  const minD = spline.minDistM;
  const maxD = spline.maxDistM;

  const rawPins: number[] = [0, spline.totalDistanceM];
  if (Array.isArray(course.sectors)) {
    for (let i = 0; i < course.sectors.length; i++) {
      const s = course.sectors[i];
      if (Number.isFinite(s.startKm)) rawPins.push(s.startKm * 1000);
      if (Number.isFinite(s.endKm)) rawPins.push(s.endKm * 1000);
    }
  }
  rawPins.sort((a, b) => a - b);

  const pins: number[] = [];
  for (let i = 0; i < rawPins.length; i++) {
    const p = rawPins[i];
    if (p <= minD + 0.25 || p >= maxD - 0.25) continue;
    if (pins.length === 0 || p - pins[pins.length - 1] >= 0.25) {
      pins.push(p);
    }
  }

  const dists: number[] = [minD];
  let d = minD;
  let pinIdx = 0;

  while (d < maxD - 0.15) {
    let maxAbsCurv = Math.abs(spline.sampleCurvature(d));
    maxAbsCurv = Math.max(maxAbsCurv, Math.abs(spline.sampleCurvature(d + 8)));
    maxAbsCurv = Math.max(maxAbsCurv, Math.abs(spline.sampleCurvature(d + 16)));
    if (d - 8 > minD) {
      maxAbsCurv = Math.max(maxAbsCurv, Math.abs(spline.sampleCurvature(d - 8)));
    }

    const step = maxAbsCurv > 0.001 ? 2.0 : 6.0;
    let nextD = Math.min(maxD, d + step);

    while (pinIdx < pins.length && pins[pinIdx] <= d + 0.15) {
      pinIdx++;
    }
    if (pinIdx < pins.length && pins[pinIdx] <= nextD + 0.25) {
      nextD = pins[pinIdx];
      pinIdx++;
    }

    if (maxD - nextD < 0.2) {
      nextD = maxD;
    }

    if (nextD > dists[dists.length - 1] + 0.01) {
      dists.push(nextD);
    }
    d = nextD;
  }

  if (dists.length < 2) {
    dists.push(maxD);
  } else {
    dists[dists.length - 1] = maxD;
  }

  return Float64Array.from(dists);
}

function buildRoadRibbonGeometry(
  spline: CourseSpline3D,
  course: CourseRoute,
  dists: Float64Array
): THREE.BufferGeometry {
  const n = dists.length;
  const positions = new Float32Array(n * 2 * 3);
  const normals = new Float32Array(n * 2 * 3);
  const uvs = new Float32Array(n * 2 * 2);

  const frame = createRoadFrame3D();

  for (let i = 0; i < n; i++) {
    const distM = dists[i];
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
  let runSurface =
    segCount > 0 ? resolveSurfaceIndex(0.5 * (dists[0] + dists[1]), course) : 0;

  for (let i = 0; i < segCount; i++) {
    const midDist = 0.5 * (dists[i] + dists[i + 1]);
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
 * Builds wide 12.25m sloped grassy/gravel verge aprons on BOTH sides of the road (to +-16m),
 * sloping gently from road-edge height (+0.10m) down to -2.0m at the outer edge (16.0m)
 * so the road tucks seamlessly beneath the -1.6m carved terrain trench on crests and switchbacks.
 */
function buildVergeAndEmbankmentGeometry(
  spline: CourseSpline3D,
  dists: Float64Array
): THREE.BufferGeometry {
  const n = dists.length;
  // 6 vertices per cross-section:
  // Left apron (3): outer (-16.0m, -2.0m), mid (-7.0m, -0.34m), innerEdge (-3.75m, +0.10m)
  // Right apron (3): innerEdge (+3.75m, +0.10m), mid (+7.0m, -0.34m), outer (+16.0m, -2.0m)
  const vertsPerRow = 6;
  const positions = new Float32Array(n * vertsPerRow * 3);
  const colors = new Float32Array(n * vertsPerRow * 3);
  const uvs = new Float32Array(n * vertsPerRow * 2);

  const midHalfWidth = VERGE_MID_HALF_WIDTH_METERS; // 7.0m
  const outerHalfWidth = VERGE_OUTER_HALF_WIDTH_METERS; // 16.0m (12.25m wide apron per side)
  const innerEdgeY = VERGE_INNER_Y_OFFSET; // +0.10m (flush under tarmac curb, zero z-fighting)

  const offsets = [
    -outerHalfWidth,
    -midHalfWidth,
    -ROAD_HALF_WIDTH_METERS,
    ROAD_HALF_WIDTH_METERS,
    midHalfWidth,
    outerHalfWidth,
  ];
  const yDrops = [
    VERGE_OUTER_Y_OFFSET,
    VERGE_MID_Y_OFFSET,
    innerEdgeY,
    innerEdgeY,
    VERGE_MID_Y_OFFSET,
    VERGE_OUTER_Y_OFFSET,
  ];
  // Clamped [0..1] U coordinates across the 12.25m apron (0 = gravel lip at tarmac, 1 = outer grass skirt)
  const uCoords = [1.0, 0.265, 0.0, 0.0, 0.265, 1.0];
  // Gentle grounding shading gradient from shoulder into the terrain seam
  const shades = [0.84, 0.96, 1.0, 1.0, 0.96, 0.84];

  const frame = createRoadFrame3D();

  for (let i = 0; i < n; i++) {
    const distM = dists[i];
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
    label: 'KM 0',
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

  // 3. 1 KM Flamme Rouge Arch (when stage is >= 2.5 km and clear of other arches)
  const flammeDistM = totalM - 1000;
  if (totalM >= 2500 && flammeDistM > 300) {
    const conflictsWithBanner = specs.some((s) => Math.abs(s.distM - flammeDistM) < 140);
    if (!conflictsWithBanner) {
      specs.push({
        kind: 'flamme-rouge',
        distM: flammeDistM,
        label: '1 KM',
        sublabel: 'FLAMME ROUGE',
      });
    }
  }

  // 4. Finish Arch
  specs.push({
    kind: 'finish',
    distM: totalM,
    label: 'FINISH',
    sublabel: course.finishFeature || course.finishLocation || `${course.totalDistanceKm.toFixed(1)} KM`,
  });

  specs.sort((a, b) => a.distM - b.distM);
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
  texturesToDispose: THREE.Texture[],
  outMarkers: ArchMarker3D[]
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
  const gantryY = frame.position.y + ROAD_SURFACE_ELEV_M;
  gantry.position.set(frame.position.x, gantryY, frame.position.z);
  gantry.quaternion.setFromRotationMatrix(basis);

  outMarkers.push({
    kind: spec.kind,
    distM: spec.distM,
    label: spec.label,
    sublabel: spec.sublabel,
    worldX: frame.position.x,
    worldY: gantryY + 6.7,
    worldZ: frame.position.z,
  });

  const pillarColor =
    spec.kind === 'finish'
      ? 0xe2e8f0
      : spec.kind === 'flamme-rouge'
      ? 0xb91c1c
      : spec.kind === 'kom'
      ? 0xdc2626
      : spec.kind === 'sprint'
      ? 0x10b981
      : 0x2563eb;
  const accentColor =
    spec.kind === 'finish'
      ? 0xfacc15
      : spec.kind === 'flamme-rouge'
      ? 0xf8fafc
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
    emissive: new THREE.Color(0x2a2a2a),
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
    polygonOffsetUnits: -4,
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
 * Builds one single batched BufferGeometry (1 draw call total) of sparse road-surface climb chalk decals
 * (`ALLEZ!`, `VAMOS!`, `KOM ▲`) painted flush onto climbing tarmac stretches.
 */
function buildClimbChalkMesh(
  spline: CourseSpline3D,
  course: CourseRoute,
  archSpecs: ArchSpec[],
  geometriesToDispose: THREE.BufferGeometry[],
  materialsToDispose: THREE.Material[],
  texturesToDispose: THREE.Texture[]
): THREE.Mesh | null {
  const totalM = spline.totalDistanceM;
  if (totalM < 600) return null;

  const placements: Array<{ distM: number; row: number }> = [];
  const frame = createRoadFrame3D();
  const isClearOfArches = (d: number) => archSpecs.every((a) => Math.abs(a.distM - d) > 55);
  const isTarmacAt = (d: number) => resolveSurfaceIndex(d, course) === 0;

  // Add a crisp KOM chalk callout 180m before each KOM arch and ALLEZ! 220m before Finish
  for (let i = 0; i < archSpecs.length; i++) {
    const a = archSpecs[i];
    if (a.kind === 'kom' && a.distM > 260) {
      const d = a.distM - 180;
      if (isClearOfArches(d) && isTarmacAt(d)) {
        placements.push({ distM: d, row: 3 }); // KOM ▲
      }
    } else if (a.kind === 'finish' && a.distM > 320) {
      const d = a.distM - 220;
      if (isClearOfArches(d) && isTarmacAt(d)) {
        placements.push({ distM: d, row: 2 }); // ALLEZ! ALLEZ!
      }
    }
  }

  // Sparse climb chalk every ~380m on steep climbing tarmac (>= 4.5% grade), capped to 40 decals
  for (let d = 320; d < totalM - 260 && placements.length < 40; d += 380) {
    if (!isClearOfArches(d) || !isTarmacAt(d)) continue;
    if (placements.some((p) => Math.abs(p.distM - d) < 160)) continue;
    spline.sampleRoadFrame(d, 0, frame);
    if (frame.grade >= 0.045) {
      const row = Math.floor(deterministicNoise(Math.round(d), 17, 613) * 3); // 0..2
      placements.push({ distM: d, row });
    }
  }

  if (placements.length === 0) return null;

  const decalHalfW = 2.4;
  const decalHalfL = 0.72;
  const vertCount = placements.length * 4;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = new Uint32Array(placements.length * 6);

  for (let i = 0; i < placements.length; i++) {
    const { distM, row } = placements[i];
    spline.sampleRoadFrame(distM, 0, frame);
    const cx = frame.position.x + frame.up.x * 0.028;
    const cy = frame.position.y + ROAD_SURFACE_ELEV_M + frame.up.y * 0.028;
    const cz = frame.position.z + frame.up.z * 0.028;

    const rx = frame.right.x * decalHalfW;
    const ry = frame.right.y * decalHalfW;
    const rz = frame.right.z * decalHalfW;
    const tx = frame.tangent.x * decalHalfL;
    const ty = frame.tangent.y * decalHalfL;
    const tz = frame.tangent.z * decalHalfL;

    // 4 corners oriented so oncoming riders read chalk right-side-up along +tangent
    const baseV = i * 4;
    const p = baseV * 3;
    // v0: back-left, v1: back-right, v2: front-right, v3: front-left
    positions[p] = cx - rx - tx;
    positions[p + 1] = cy - ry - ty;
    positions[p + 2] = cz - rz - tz;

    positions[p + 3] = cx + rx - tx;
    positions[p + 4] = cy + ry - ty;
    positions[p + 5] = cz + rz - tz;

    positions[p + 6] = cx + rx + tx;
    positions[p + 7] = cy + ry + ty;
    positions[p + 8] = cz + rz + tz;

    positions[p + 9] = cx - rx + tx;
    positions[p + 10] = cy - ry + ty;
    positions[p + 11] = cz - rz + tz;

    // Atlas row r (0 = top row -> v in [0.75..1.0] with CanvasTexture flipY = true)
    const vTop = 1 - row * 0.25;
    const vBot = vTop - 0.25;
    const uv = baseV * 2;
    uvs[uv] = 0;
    uvs[uv + 1] = vBot;
    uvs[uv + 2] = 1;
    uvs[uv + 3] = vBot;
    uvs[uv + 4] = 1;
    uvs[uv + 5] = vTop;
    uvs[uv + 6] = 0;
    uvs[uv + 7] = vTop;

    const idx = i * 6;
    indices[idx] = baseV;
    indices[idx + 1] = baseV + 1;
    indices[idx + 2] = baseV + 2;
    indices[idx + 3] = baseV;
    indices[idx + 4] = baseV + 2;
    indices[idx + 5] = baseV + 3;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  geom.computeBoundingSphere();
  geometriesToDispose.push(geom);

  const chalkTex = createRoadChalkAtlasTexture();
  texturesToDispose.push(chalkTex);

  const chalkMat = new THREE.MeshBasicMaterial({
    map: chalkTex,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  materialsToDispose.push(chalkMat);

  const mesh = new THREE.Mesh(geom, chalkMat);
  mesh.name = 'road-climb-chalk-decals';
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * Builds the extruded 3D road ribbon, verge/embankment apron, overhead course arches,
 * sparse climb road chalk decals, and biome-colored base ground plane for a CourseSpline3D.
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
  const archMarkers: ArchMarker3D[] = [];

  // 1. Road Surface Textures & Materials (Tarmac, Cobbles, Sterrato)
  const tarmacTex = createTarmacTexture();
  const cobblesTex = createCobblesTexture();
  const sterratoTex = createSterratoTexture();
  textures.push(tarmacTex, cobblesTex, sterratoTex);

  const tarmacMat = new THREE.MeshLambertMaterial({
    map: tarmacTex,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  const cobblesMat = new THREE.MeshLambertMaterial({
    map: cobblesTex,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  const sterratoMat = new THREE.MeshLambertMaterial({
    map: sterratoTex,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  materials.push(tarmacMat, cobblesMat, sterratoMat);

  const roadDists = collectAdaptiveRoadDistances(spline, course);
  const roadGeom = buildRoadRibbonGeometry(spline, course, roadDists);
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

  const vergeGeom = buildVergeAndEmbankmentGeometry(spline, roadDists);
  geometries.push(vergeGeom);
  const vergeMesh = new THREE.Mesh(vergeGeom, vergeMat);
  vergeMesh.name = 'road-verge-apron';
  vergeMesh.frustumCulled = false;
  root.add(vergeMesh);

  // 3. Overhead Arches (Start/KM 0, KOM, Sprint, 1 KM Flamme Rouge, Finish)
  const archesGroup = new THREE.Group();
  archesGroup.name = 'course-arches';
  const sharedPillarGeom = new THREE.BoxGeometry(0.42, 7.6, 0.42);
  const sharedCapGeom = new THREE.BoxGeometry(0.62, 0.34, 0.62);
  const sharedBannerGeom = new THREE.BoxGeometry(ROAD_WIDTH_METERS + 2.1, 1.45, 0.48);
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
      textures,
      archMarkers
    );
    archesGroup.add(archGroup);
  }
  root.add(archesGroup);

  // 4. Batched Climb Road-Surface Chalk Decals (1 single draw call)
  const chalkMesh = buildClimbChalkMesh(
    spline,
    course,
    archSpecs,
    geometries,
    materials,
    textures
  );
  if (chalkMesh) {
    root.add(chalkMesh);
  }

  // 5. Coarse Biome Base Ground Plane (horizon foundation before Step 3 DEM terrain)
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
    archMarkers,
    applyStylePreset,
    dispose,
  };
}
