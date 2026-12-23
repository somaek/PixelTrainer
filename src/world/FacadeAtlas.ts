/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Procedural regional 1024x1024 4x4 facade & roof texture atlas (`THREE.CanvasTexture`, sRGB)
 * for World Engine V2 single-draw-call-per-chunk towns.
 *
 * Atlas cell layout (in WebGL UV space with `flipY = true`, where `aAtlasCell = (col * 0.25, row * 0.25)`):
 *   - Rows 0..2 (12 cells, col 0..3): regional wall & window bays (right-side-up: sill at v=0, lintel at v=1)
 *   - Row 3 (4 cells, col 0..3):      regional roof tiles:
 *       col 0: slate roof tiles
 *       col 1: terracotta barrel/clay roof tiles
 *       col 2: standing-seam Alpine dark metal roof
 *       col 3: weathered shingle / aged clay roof
 *
 * Zero external asset dependencies; paints crisply at startup using offscreen Canvas2D.
 */

import * as THREE from 'three';
import type { BiomePaletteId } from './BiomeAtlas.ts';

export const FACADE_ATLAS_SIZE = 1024;
export const FACADE_ATLAS_GRID = 4;
export const FACADE_CELL_SIZE = FACADE_ATLAS_SIZE / FACADE_ATLAS_GRID; // 256 px
/** Dedicated dressed-stone belfry / bell-tower wall cell (zero residential apartment windows). */
export const FACADE_BELFRY_WALL_COL = 3;
export const FACADE_BELFRY_WALL_ROW = 2;

export type FacadeWallStyle =
  | 'flanders_brick'
  | 'tuscany_stucco'
  | 'alpine_chalet'
  | 'arid_plaster';

export interface RegionalFacadeSpec {
  readonly biomeId: BiomePaletteId;
  readonly wallStyle: FacadeWallStyle;
  readonly wallColors: readonly [string, string, string, string];
  readonly trimColor: string;
  readonly shutterColors: readonly [string, string, string];
  readonly stonePlinthColor: string;
  readonly belfryStoneColor: string;
  readonly roofPalette: readonly [string, string, string, string];
  /** Preferred roof column weights (`0=slate, 1=terracotta, 2=metal, 3=shingle`). */
  readonly preferredRoofCols: readonly [number, number, number, number];
}

export const REGIONAL_FACADE_SPECS: Readonly<Record<BiomePaletteId, RegionalFacadeSpec>> = {
  flanders_wet: {
    biomeId: 'flanders_wet',
    wallStyle: 'flanders_brick',
    // col 0: French ivory crépi, col 1: Breton granite stone, col 2: pale ochre plaster, col 3: muted heritage brick
    wallColors: ['#e7dfd0', '#9f9687', '#dfd0b4', '#8c5744'],
    trimColor: '#efe9dc',
    shutterColors: ['#2e404e', '#3a4e40', '#5a4638'],
    stonePlinthColor: '#767066',
    belfryStoneColor: '#918b7f',
    roofPalette: ['#343c46', '#925239', '#3a424b', '#5c4f46'],
    preferredRoofCols: [0, 0, 0, 1],
  },
  tuscany_warm: {
    biomeId: 'tuscany_warm',
    wallStyle: 'tuscany_stucco',
    wallColors: ['#cda168', '#d6b682', '#c4875a', '#dfd0b4'],
    trimColor: '#efe6d5',
    shutterColors: ['#4a5e44', '#634935', '#526558'],
    stonePlinthColor: '#a69882',
    belfryStoneColor: '#bfb096',
    roofPalette: ['#4a4e54', '#a85738', '#4d5054', '#9a6544'],
    preferredRoofCols: [1, 1, 3, 1],
  },
  alps_alpine: {
    biomeId: 'alps_alpine',
    wallStyle: 'alpine_chalet',
    wallColors: ['#dfd9cc', '#c7a474', '#d4ccbc', '#a67b4d'],
    trimColor: '#69492f',
    shutterColors: ['#34503d', '#6e2d29', '#4a3a2c'],
    stonePlinthColor: '#7a7b7c',
    belfryStoneColor: '#9a9b97',
    roofPalette: ['#3e454e', '#8e4f38', '#333a42', '#645447'],
    preferredRoofCols: [2, 0, 3, 2],
  },
  arid_high_plains: {
    biomeId: 'arid_high_plains',
    wallStyle: 'arid_plaster',
    wallColors: ['#d6be9c', '#c8a47e', '#dfd1bc', '#be9572'],
    trimColor: '#c9b79f',
    shutterColors: ['#5f4b3c', '#4b5a5c', '#6e4e39'],
    stonePlinthColor: '#9c8a74',
    belfryStoneColor: '#bba487',
    roofPalette: ['#525356', '#aa5f3e', '#585552', '#8f6b4e'],
    preferredRoofCols: [1, 3, 1, 3],
  },
};

export function getRegionalFacadeSpec(biomeId: BiomePaletteId): RegionalFacadeSpec {
  return REGIONAL_FACADE_SPECS[biomeId] ?? REGIONAL_FACADE_SPECS.alps_alpine;
}

/**
 * Maps a WebGL UV cell `(col, row)` (where `row = 0` is bottom of UV space and `row = 3` is top,
 * matching `THREE.CanvasTexture` default `flipY = true`) to Canvas2D pixel top-left `(px, py)`.
 */
export function atlasCellToCanvasOrigin(col: number, row: number): { px: number; py: number } {
  const c = Math.max(0, Math.min(FACADE_ATLAS_GRID - 1, Math.floor(col)));
  const r = Math.max(0, Math.min(FACADE_ATLAS_GRID - 1, Math.floor(row)));
  return {
    px: c * FACADE_CELL_SIZE,
    py: (FACADE_ATLAS_GRID - 1 - r) * FACADE_CELL_SIZE,
  };
}

function hashCell(a: number, b: number, c: number): number {
  let h = (Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 1442695041)) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 1274126177) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function paintBrickWall(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  size: number,
  baseColor: string,
  seed: number
): void {
  ctx.fillStyle = baseColor;
  ctx.fillRect(x0, y0, size, size);

  const courseH = 12;
  const brickW = 28;
  ctx.fillStyle = 'rgba(218, 210, 196, 0.28)';
  for (let y = 0; y < size; y += courseH) {
    ctx.fillRect(x0, y0 + y, size, 1.5);
    const rowIdx = Math.floor(y / courseH);
    const offset = (rowIdx % 2) * (brickW * 0.5);
    for (let x = -brickW; x < size + brickW; x += brickW) {
      const bx = x + offset;
      if (bx >= 0 && bx < size) {
        ctx.fillRect(x0 + bx, y0 + y, 1.5, courseH);
      }
      const shade = hashCell(seed + rowIdx, Math.floor(bx), 13);
      if (shade > 0.62) {
        ctx.fillStyle = 'rgba(20, 10, 8, 0.14)';
        ctx.fillRect(x0 + Math.max(0, bx + 2), y0 + y + 2, Math.min(brickW - 3, size - bx - 2), courseH - 3);
        ctx.fillStyle = 'rgba(218, 210, 196, 0.28)';
      } else if (shade < 0.28) {
        ctx.fillStyle = 'rgba(245, 224, 200, 0.09)';
        ctx.fillRect(x0 + Math.max(0, bx + 2), y0 + y + 2, Math.min(brickW - 3, size - bx - 2), courseH - 3);
        ctx.fillStyle = 'rgba(218, 210, 196, 0.28)';
      }
    }
  }
}

function paintStuccoWall(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  size: number,
  baseColor: string,
  seed: number
): void {
  ctx.fillStyle = baseColor;
  ctx.fillRect(x0, y0, size, size);

  // Subtle organic plaster mottling & sun weathering
  for (let i = 0; i < 90; i++) {
    const px = hashCell(seed, i, 1) * size;
    const py = hashCell(seed, i, 2) * size;
    const rad = 14 + hashCell(seed, i, 3) * 34;
    const bright = hashCell(seed, i, 4) > 0.5;
    ctx.fillStyle = bright ? 'rgba(255, 248, 232, 0.06)' : 'rgba(65, 44, 24, 0.06)';
    ctx.beginPath();
    ctx.arc(x0 + px, y0 + py, rad, 0, Math.PI * 2);
    ctx.fill();
  }
  // Subtle horizontal floor band cornice
  ctx.fillStyle = 'rgba(255, 250, 240, 0.24)';
  ctx.fillRect(x0, y0 + 2, size, 6);
  ctx.fillStyle = 'rgba(60, 42, 24, 0.18)';
  ctx.fillRect(x0, y0 + 8, size, 3);
}

function paintAlpineWall(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  size: number,
  baseColor: string,
  row: number,
  plinthColor: string,
  seed: number
): void {
  if (row === 0) {
    // Ground floor: pale Alpine plaster with stone plinth at base
    paintStuccoWall(ctx, x0, y0, size, baseColor, seed);
    const plinthH = Math.floor(size * 0.24);
    ctx.fillStyle = plinthColor;
    ctx.fillRect(x0, y0 + size - plinthH, size, plinthH);
    ctx.fillStyle = 'rgba(35, 36, 38, 0.25)';
    for (let y = size - plinthH; y < size; y += 16) {
      ctx.fillRect(x0, y0 + y, size, 2);
      const off = ((y / 16) % 2) * 18;
      for (let x = off; x < size; x += 36) {
        ctx.fillRect(x0 + x, y0 + y, 2, 16);
      }
    }
  } else {
    // Upper chalet floor: horizontal warm larch timber planks + corner beam accents
    ctx.fillStyle = baseColor;
    ctx.fillRect(x0, y0, size, size);
    const plankH = 16;
    for (let y = 0; y < size; y += plankH) {
      const shade = hashCell(seed, y, 29);
      ctx.fillStyle = shade > 0.5 ? 'rgba(255, 232, 198, 0.08)' : 'rgba(42, 24, 10, 0.14)';
      ctx.fillRect(x0, y0 + y, size, plankH - 2);
      ctx.fillStyle = 'rgba(38, 22, 10, 0.34)';
      ctx.fillRect(x0, y0 + y + plankH - 2, size, 2);
    }
    // Vertical timber trim posts at cell edges
    ctx.fillStyle = 'rgba(68, 43, 24, 0.55)';
    ctx.fillRect(x0, y0, 10, size);
    ctx.fillRect(x0 + size - 10, y0, 10, size);
  }
}

function paintWindowBay(
  ctx: CanvasRenderingContext2D,
  wx: number,
  wy: number,
  ww: number,
  wh: number,
  trimColor: string,
  shutterColor: string | null,
  hasBalcony: boolean,
  litWarm: boolean
): void {
  // Subtle recessed drop shadow behind window & sill
  ctx.fillStyle = 'rgba(12, 16, 22, 0.32)';
  ctx.fillRect(wx - 3, wy + 3, ww + 6, wh + 6);

  // Exterior shutters if regional style uses them
  if (shutterColor) {
    const sw = Math.max(12, Math.floor(ww * 0.28));
    for (const sx of [wx - sw - 2, wx + ww + 2]) {
      ctx.fillStyle = shutterColor;
      ctx.fillRect(sx, wy + 2, sw, wh - 2);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
      for (let ly = wy + 8; ly < wy + wh - 6; ly += 7) {
        ctx.fillRect(sx + 2, ly, sw - 4, 2);
      }
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(sx + 0.75, wy + 2.75, sw - 1.5, wh - 3.5);
    }
  }

  // Outer window casing / surround
  ctx.fillStyle = trimColor;
  ctx.fillRect(wx - 4, wy - 5, ww + 8, wh + 9);

  // Deep interior glass gradient (cool sky reflection or soft warm indoor glow)
  const grad = ctx.createLinearGradient(wx, wy, wx, wy + wh);
  if (litWarm) {
    grad.addColorStop(0, '#5a626b');
    grad.addColorStop(0.55, '#8c7d5c');
    grad.addColorStop(1, '#5d4e38');
  } else {
    grad.addColorStop(0, '#2c3d4f');
    grad.addColorStop(0.52, '#3d5164');
    grad.addColorStop(1, '#1d2834');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(wx + 2, wy + 2, ww - 4, wh - 4);

  // Diagonal sky-pane highlight sheen
  ctx.fillStyle = 'rgba(205, 228, 248, 0.14)';
  ctx.beginPath();
  ctx.moveTo(wx + 3, wy + 3);
  ctx.lineTo(wx + ww * 0.62, wy + 3);
  ctx.lineTo(wx + 3, wy + wh * 0.56);
  ctx.closePath();
  ctx.fill();

  // Crisp mullions & transom bar
  ctx.fillStyle = trimColor;
  const midX = Math.round(wx + ww * 0.5) - 2;
  const barY = Math.round(wy + wh * 0.42) - 2;
  ctx.fillRect(midX, wy + 1, 4, wh - 2);
  ctx.fillRect(wx + 1, barY, ww - 2, 4);

  // Stone lintel & protruding sill
  ctx.fillStyle = trimColor;
  ctx.fillRect(wx - 7, wy - 7, ww + 14, 6);
  ctx.fillRect(wx - 6, wy + wh + 2, ww + 12, 7);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
  ctx.fillRect(wx - 6, wy + wh + 9, ww + 12, 4);

  // Optional Alpine timber balcony railing beneath upper windows
  if (hasBalcony) {
    const bx = wx - 16;
    const bw = ww + 32;
    const by = wy + wh - 12;
    const bh = 30;
    ctx.fillStyle = '#5a3b22';
    ctx.fillRect(bx, by, bw, 5);
    ctx.fillRect(bx, by + bh - 5, bw, 6);
    for (let px = bx + 4; px < bx + bw - 4; px += 9) {
      ctx.fillStyle = '#6d482a';
      ctx.fillRect(px, by + 4, 4, bh - 8);
    }
  }
}

function paintStoneMasonryWall(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  size: number,
  baseColor: string,
  seed: number
): void {
  ctx.fillStyle = baseColor;
  ctx.fillRect(x0, y0, size, size);

  // Coursed European granite & fieldstone blocks with lime mortar joints
  const courseH = 16;
  for (let y = 0; y < size; y += courseH) {
    const rowIdx = Math.floor(y / courseH);
    const h = courseH;
    let x = -((rowIdx * 17) % 28);
    let colIdx = 0;
    while (x < size) {
      const stoneW = 22 + Math.floor(hashCell(seed + rowIdx, colIdx, 19) * 24);
      const tone = hashCell(seed + rowIdx, colIdx, 43);
      if (tone > 0.68) {
        ctx.fillStyle = 'rgba(244, 236, 222, 0.14)';
      } else if (tone < 0.30) {
        ctx.fillStyle = 'rgba(42, 46, 52, 0.18)';
      } else if (tone > 0.48 && tone < 0.56) {
        // Subtle warm ochre/lichen stone accent
        ctx.fillStyle = 'rgba(156, 134, 96, 0.14)';
      } else {
        ctx.fillStyle = 'rgba(92, 86, 78, 0.10)';
      }
      const bx = Math.max(0, x + 2);
      const bw = Math.min(stoneW - 3, size - bx);
      if (bw > 0) {
        ctx.fillRect(x0 + bx, y0 + y + 2, bw, h - 3);
      }
      // Pale lime mortar joints
      ctx.fillStyle = 'rgba(222, 214, 198, 0.34)';
      if (x >= 0 && x < size) {
        ctx.fillRect(x0 + x, y0 + y, 2, h);
      }
      x += stoneW;
      colIdx++;
    }
    ctx.fillStyle = 'rgba(222, 214, 198, 0.34)';
    ctx.fillRect(x0, y0 + y, size, 2);
  }

  // Subtle dressed-stone stringcourse along top & bottom of floor bay
  ctx.fillStyle = 'rgba(232, 225, 210, 0.22)';
  ctx.fillRect(x0, y0 + 2, size, 5);
}

function paintVillageDoorwayBay(
  ctx: CanvasRenderingContext2D,
  wx: number,
  yBottom: number,
  ww: number,
  dh: number,
  trimColor: string,
  doorColor: string
): void {
  const dy = yBottom - dh;
  // Recessed stone doorframe
  ctx.fillStyle = 'rgba(14, 16, 20, 0.28)';
  ctx.fillRect(wx - 3, dy + 2, ww + 6, dh);
  ctx.fillStyle = trimColor;
  ctx.fillRect(wx - 5, dy - 6, ww + 10, dh + 6);
  // Timber/painted village door panel with small upper glass fanlight
  ctx.fillStyle = doorColor;
  ctx.fillRect(wx + 2, dy + 2, ww - 4, dh - 2);
  ctx.fillStyle = '#324455';
  ctx.fillRect(wx + 6, dy + 6, ww - 12, Math.floor(dh * 0.22));
  // Recessed door stiles
  ctx.strokeStyle = 'rgba(20, 16, 12, 0.36)';
  ctx.lineWidth = 2;
  ctx.strokeRect(wx + 7, dy + Math.floor(dh * 0.34), ww - 14, Math.floor(dh * 0.54));
  // Stone lintel
  ctx.fillStyle = trimColor;
  ctx.fillRect(wx - 7, dy - 8, ww + 14, 6);
}

function paintBelfryStoneCell(
  ctx: CanvasRenderingContext2D,
  spec: RegionalFacadeSpec,
  x0: number,
  y0: number,
  size: number,
  seed: number
): void {
  // Dressed ashlar stone courses across the entire tower face
  paintStoneMasonryWall(ctx, x0, y0, size, spec.belfryStoneColor, seed + 511);

  // Heavy alternating stone corner quoins & subtle buttress shadow along left/right edges
  const quoinH = 22;
  for (let y = 0; y < size; y += quoinH) {
    const alt = Math.floor(y / quoinH) % 2 === 0;
    const qw = alt ? 20 : 13;
    ctx.fillStyle = alt ? 'rgba(238, 232, 218, 0.24)' : 'rgba(218, 210, 196, 0.16)';
    ctx.fillRect(x0, y0 + y + 1, qw, quoinH - 2);
    ctx.fillRect(x0 + size - qw, y0 + y + 1, qw, quoinH - 2);
    ctx.fillStyle = 'rgba(24, 24, 28, 0.20)';
    ctx.fillRect(x0 + qw, y0 + y, 2, quoinH);
    ctx.fillRect(x0 + size - qw - 2, y0 + y, 2, quoinH);
  }

  // Horizontal dressed-stone belt course
  ctx.fillStyle = 'rgba(240, 234, 222, 0.28)';
  ctx.fillRect(x0, y0 + size - 14, size, 6);
  ctx.fillStyle = 'rgba(22, 22, 26, 0.26)';
  ctx.fillRect(x0, y0 + size - 8, size, 4);

  // Single narrow centered arched louvered bell-chamber lancet (NO residential window grid)
  const archW = 46;
  const archH = 128;
  const cx = x0 + size * 0.5;
  const topY = y0 + 52;
  const leftX = Math.round(cx - archW * 0.5);
  const archR = archW * 0.5;

  // Stone voussoir arch surround
  ctx.fillStyle = 'rgba(232, 224, 208, 0.55)';
  ctx.beginPath();
  ctx.arc(cx, topY + archR, archR + 7, Math.PI, 0, false);
  ctx.lineTo(leftX + archW + 7, topY + archH + 6);
  ctx.lineTo(leftX - 7, topY + archH + 6);
  ctx.closePath();
  ctx.fill();

  // Deep dark bell-chamber interior recess
  ctx.fillStyle = '#1d2228';
  ctx.beginPath();
  ctx.arc(cx, topY + archR, archR, Math.PI, 0, false);
  ctx.lineTo(leftX + archW, topY + archH);
  ctx.lineTo(leftX, topY + archH);
  ctx.closePath();
  ctx.fill();

  // Horizontal weathered dark oak acoustic louvers inside the lancet opening
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, topY + archR, archR - 2, Math.PI, 0, false);
  ctx.lineTo(leftX + archW - 2, topY + archH - 2);
  ctx.lineTo(leftX + 2, topY + archH - 2);
  ctx.closePath();
  ctx.clip();
  for (let ly = topY + 12; ly < topY + archH; ly += 11) {
    ctx.fillStyle = 'rgba(92, 82, 72, 0.42)';
    ctx.fillRect(leftX, ly, archW, 4);
    ctx.fillStyle = 'rgba(8, 10, 14, 0.65)';
    ctx.fillRect(leftX, ly + 4, archW, 3);
  }
  ctx.restore();
}

function paintFacadeCell(
  ctx: CanvasRenderingContext2D,
  spec: RegionalFacadeSpec,
  col: number,
  row: number
): void {
  const { px: x0, py: y0 } = atlasCellToCanvasOrigin(col, row);
  const size = FACADE_CELL_SIZE;
  const seed = col * 73 + row * 197 + spec.wallStyle.length * 31;

  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, size, size);
  ctx.clip();

  // Universal dressed-stone belfry / bell-tower cell at (col = 3, row = 2) across all biomes
  if (col === FACADE_BELFRY_WALL_COL && row === FACADE_BELFRY_WALL_ROW) {
    paintBelfryStoneCell(ctx, spec, x0, y0, size, seed);
    ctx.restore();
    return;
  }

  // Keep per-column architectural identity consistent across rows for northern/western European villages
  const baseColor =
    spec.wallStyle === 'flanders_brick'
      ? spec.wallColors[col % spec.wallColors.length]
      : spec.wallColors[(col + row) % spec.wallColors.length];

  if (spec.wallStyle === 'flanders_brick') {
    if (col === 0 || col === 2) {
      // Col 0: French cream/ivory crépi; Col 2: pale warm ochre plaster
      paintStuccoWall(ctx, x0, y0, size, baseColor, seed);
      if (row === 0) {
        // Subtle weathered limestone ground plinth
        const plinthH = Math.floor(size * 0.16);
        ctx.fillStyle = spec.stonePlinthColor;
        ctx.fillRect(x0, y0 + size - plinthH, size, plinthH);
        ctx.fillStyle = 'rgba(255, 250, 240, 0.20)';
        ctx.fillRect(x0, y0 + size - plinthH, size, 3);
      }
    } else if (col === 1) {
      // Col 1: Weathered Brittany / Northern European granite & fieldstone masonry
      paintStoneMasonryWall(ctx, x0, y0, size, baseColor, seed);
    } else {
      // Col 3 (rows 0..1): Muted heritage northern brick
      paintBrickWall(ctx, x0, y0, size, baseColor, seed);
    }
  } else if (spec.wallStyle === 'alpine_chalet') {
    paintAlpineWall(ctx, x0, y0, size, baseColor, row, spec.stonePlinthColor, seed);
  } else {
    paintStuccoWall(ctx, x0, y0, size, baseColor, seed);
  }

  // Subtle top eaves shadow & bottom floor-line banding inside every cell
  ctx.fillStyle = 'rgba(15, 18, 24, 0.11)';
  ctx.fillRect(x0, y0, size, 9);
  ctx.fillStyle = 'rgba(15, 18, 24, 0.14)';
  ctx.fillRect(x0, y0 + size - 7, size, 7);

  // Paint 2 evenly spaced architectural bays across the 3.2m x 3.0m tile
  const isMixedEuroVillage = spec.wallStyle === 'flanders_brick';
  const useShutters =
    spec.wallStyle === 'tuscany_stucco' ||
    (spec.wallStyle === 'alpine_chalet' && col % 2 === 0) ||
    (isMixedEuroVillage && (col === 0 || col === 2));
  const shutterColor = useShutters
    ? spec.shutterColors[(col + row) % spec.shutterColors.length]
    : null;
  const hasBalcony = spec.wallStyle === 'alpine_chalet' && row >= 1 && col % 2 === 1;

  // Tighter domestic window proportions on European village houses (no giant office-block glass walls)
  const ww = isMixedEuroVillage ? (useShutters ? 42 : 46) : useShutters ? 48 : 56;
  const wh = isMixedEuroVillage ? (row === 0 ? 80 : 74) : row === 0 ? 96 : 86;
  const wy = Math.round(y0 + (size - wh) * 0.44);

  // Brick/limestone window quoin surround for Brittany granite cottages (col 1)
  const windowTrim =
    isMixedEuroVillage && col === 1 ? '#b4927a' : spec.trimColor;

  for (let bay = 0; bay < 2; bay++) {
    const centerX = x0 + (bay === 0 ? size * 0.26 : size * 0.74);
    const wx = Math.round(centerX - ww * 0.5);
    if (isMixedEuroVillage && row === 0 && bay === 0 && (col === 0 || col === 1)) {
      const doorColor = spec.shutterColors[(col + 1) % spec.shutterColors.length];
      paintVillageDoorwayBay(ctx, wx, y0 + size - 6, ww + 2, 114, windowTrim, doorColor);
      continue;
    }
    const litWarm = hashCell(seed, bay, 91) > 0.76;
    paintWindowBay(ctx, wx, wy, ww, wh, windowTrim, shutterColor, hasBalcony, litWarm);
  }

  ctx.restore();
}

function paintRoofCell(
  ctx: CanvasRenderingContext2D,
  spec: RegionalFacadeSpec,
  col: number
): void {
  // Row 3 in WebGL UV space -> top row (py = 0) of Canvas2D
  const { px: x0, py: y0 } = atlasCellToCanvasOrigin(col, 3);
  const size = FACADE_CELL_SIZE;
  const baseColor = spec.roofPalette[col % spec.roofPalette.length];

  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, size, size);
  ctx.clip();

  ctx.fillStyle = baseColor;
  ctx.fillRect(x0, y0, size, size);

  if (col === 0) {
    // Col 0: Crisp dark European slate tiles
    const rowH = 18;
    const tileW = 24;
    for (let y = 0; y < size; y += rowH) {
      const rIdx = Math.floor(y / rowH);
      const off = (rIdx % 2) * (tileW * 0.5);
      for (let x = -tileW; x < size + tileW; x += tileW) {
        const tx = x + off;
        const h = hashCell(col + 11, rIdx, Math.floor(tx));
        ctx.fillStyle = h > 0.55 ? 'rgba(255, 255, 255, 0.08)' : 'rgba(8, 12, 18, 0.16)';
        ctx.fillRect(x0 + tx + 1, y0 + y + 1, tileW - 2, rowH - 3);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
        ctx.fillRect(x0 + tx, y0 + y + rowH - 2, tileW, 2);
        ctx.fillRect(x0 + tx, y0 + y, 1.5, rowH);
      }
    }
  } else if (col === 1) {
    // Col 1: Terracotta clay barrel tiles (Tuscany / Southern Europe)
    const ridgeW = 16;
    const courseH = 22;
    for (let x = 0; x < size; x += ridgeW) {
      const grad = ctx.createLinearGradient(x0 + x, y0, x0 + x + ridgeW, y0);
      grad.addColorStop(0, 'rgba(35, 14, 6, 0.34)');
      grad.addColorStop(0.38, 'rgba(255, 212, 168, 0.16)');
      grad.addColorStop(0.75, 'rgba(220, 128, 72, 0.06)');
      grad.addColorStop(1, 'rgba(35, 14, 6, 0.38)');
      ctx.fillStyle = grad;
      ctx.fillRect(x0 + x, y0, ridgeW, size);
    }
    for (let y = 0; y < size; y += courseH) {
      ctx.fillStyle = 'rgba(38, 16, 8, 0.32)';
      ctx.fillRect(x0, y0 + y, size, 2.5);
      for (let x = 0; x < size; x += ridgeW) {
        const h = hashCell(col + 37, Math.floor(y / courseH), Math.floor(x / ridgeW));
        if (h > 0.65) {
          ctx.fillStyle = 'rgba(255, 224, 190, 0.11)';
          ctx.fillRect(x0 + x + 2, y0 + y + 3, ridgeW - 4, courseH - 5);
        } else if (h < 0.25) {
          ctx.fillStyle = 'rgba(42, 18, 10, 0.14)';
          ctx.fillRect(x0 + x + 2, y0 + y + 3, ridgeW - 4, courseH - 5);
        }
      }
    }
  } else if (col === 2) {
    // Col 2: Standing-seam Alpine dark metal roof
    const seamW = 28;
    for (let x = 0; x < size; x += seamW) {
      const grad = ctx.createLinearGradient(x0 + x, y0, x0 + x + seamW, y0);
      grad.addColorStop(0, 'rgba(220, 234, 248, 0.14)');
      grad.addColorStop(0.14, 'rgba(0, 0, 0, 0.0)');
      grad.addColorStop(0.86, 'rgba(0, 0, 0, 0.18)');
      grad.addColorStop(1, 'rgba(12, 16, 22, 0.45)');
      ctx.fillStyle = grad;
      ctx.fillRect(x0 + x, y0, seamW, size);
      // Raised metal rib
      ctx.fillStyle = 'rgba(180, 198, 214, 0.28)';
      ctx.fillRect(x0 + x + 1, y0, 2, size);
      ctx.fillStyle = 'rgba(8, 12, 16, 0.42)';
      ctx.fillRect(x0 + x + 3, y0, 2, size);
    }
  } else {
    // Col 3: Weathered timber / aged shingle roof
    const rowH = 16;
    const shingleW = 20;
    for (let y = 0; y < size; y += rowH) {
      const rIdx = Math.floor(y / rowH);
      const off = (rIdx % 2) * 10;
      for (let x = -shingleW; x < size + shingleW; x += shingleW) {
        const sx = x + off;
        const h = hashCell(col + 71, rIdx, Math.floor(sx));
        ctx.fillStyle = h > 0.5 ? 'rgba(245, 225, 195, 0.09)' : 'rgba(20, 14, 10, 0.18)';
        ctx.fillRect(x0 + sx + 1, y0 + y + 1, shingleW - 2, rowH - 2);
        ctx.fillStyle = 'rgba(18, 12, 8, 0.30)';
        ctx.fillRect(x0 + sx, y0 + y + rowH - 2, shingleW, 2);
      }
    }
  }

  ctx.restore();
}

/**
 * Generates a crisp `1024x1024` `4x4` `THREE.CanvasTexture` (sRGB, mipmaps, anisotropy)
 * for the given regional biome preset. Falls back cleanly to a `DataTexture` in non-DOM Node tests.
 */
export function createRegionalFacadeAtlasTexture(
  biomeId: BiomePaletteId,
  maxAnisotropy = 4
): THREE.Texture {
  const spec = getRegionalFacadeSpec(biomeId);

  if (typeof document === 'undefined') {
    const data = new Uint8Array(4 * 4 * 4);
    data.fill(200);
    const tex = new THREE.DataTexture(data, 4, 4, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  const canvas = document.createElement('canvas');
  canvas.width = FACADE_ATLAS_SIZE;
  canvas.height = FACADE_ATLAS_SIZE;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Paint Rows 0..2 (12 regional wall & window cells)
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < FACADE_ATLAS_GRID; col++) {
        paintFacadeCell(ctx, spec, col, row);
      }
    }
    // Paint Row 3 (4 regional roof tile types: slate, terracotta, standing-seam metal, shingle)
    for (let col = 0; col < FACADE_ATLAS_GRID; col++) {
      paintRoofCell(ctx, spec, col);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = Math.max(1, Math.min(16, Math.floor(maxAnisotropy)));
  tex.needsUpdate = true;
  return tex;
}

/**
 * Lazy per-biome cache for procedural facade/roof atlases with deterministic GPU disposal.
 */
export class FacadeAtlasCache {
  private readonly cache = new Map<BiomePaletteId, THREE.Texture>();
  private maxAnisotropy: number;

  constructor(maxAnisotropy = 4) {
    this.maxAnisotropy = Math.max(1, Math.min(16, Math.floor(maxAnisotropy)));
  }

  public getTexture(biomeId: BiomePaletteId): THREE.Texture {
    let tex = this.cache.get(biomeId);
    if (!tex) {
      tex = createRegionalFacadeAtlasTexture(biomeId, this.maxAnisotropy);
      this.cache.set(biomeId, tex);
    }
    return tex;
  }

  public setMaxAnisotropy(maxAnisotropy: number): void {
    this.maxAnisotropy = Math.max(1, Math.min(16, Math.floor(maxAnisotropy)));
    for (const tex of this.cache.values()) {
      tex.anisotropy = this.maxAnisotropy;
      tex.needsUpdate = true;
    }
  }

  public dispose(): void {
    for (const tex of this.cache.values()) {
      tex.dispose();
    }
    this.cache.clear();
  }
}
