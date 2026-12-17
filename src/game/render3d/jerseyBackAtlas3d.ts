/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { RiderState } from '../types.ts';
import { extractJerseySurname, formatTeamJerseyShortName } from '../uciBibs.ts';
import { resolveRiderKitColors3D, type RiderKitColors } from './teamKitPalette3d.ts';

export const JERSEY_ATLAS_COLS = 16;
export const JERSEY_ATLAS_ROWS = 16;
export const JERSEY_ATLAS_CAPACITY = JERSEY_ATLAS_COLS * JERSEY_ATLAS_ROWS; // 256 unique riders
export const JERSEY_ATLAS_TILE_PX = 128;
export const JERSEY_ATLAS_SIZE_PX = JERSEY_ATLAS_COLS * JERSEY_ATLAS_TILE_PX; // 2048x2048

// Subtle 1px inset inside each 128x128 tile prevents bilinear/mipmap bleed between neighboring tiles
const TILE_INSET_UV = 1.5 / JERSEY_ATLAS_SIZE_PX;
const TILE_STEP_U = 1 / JERSEY_ATLAS_COLS;
const TILE_STEP_V = 1 / JERSEY_ATLAS_ROWS;
export const JERSEY_ATLAS_UV_SCALE_U = TILE_STEP_U - TILE_INSET_UV * 2;
export const JERSEY_ATLAS_UV_SCALE_V = TILE_STEP_V - TILE_INSET_UV * 2;

export interface JerseyTileUVOffset {
  u: number;
  v: number;
  slotIndex: number;
}

/**
 * Computes perceived sRGB luminance (`0..1`) of a Three.js Color so jersey back text
 * automatically selects razor-sharp light or dark ink against any team kit color.
 */
export function computePerceivedLuminance(color: THREE.Color): number {
  // Three.js Color stores linear components internally; convert gently to perceptual weight
  const r = Math.pow(Math.max(0, Math.min(1, color.r)), 1 / 2.2);
  const g = Math.pow(Math.max(0, Math.min(1, color.g)), 1 / 2.2);
  const b = Math.pow(Math.max(0, Math.min(1, color.b)), 1 / 2.2);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Converts a linear tile index (`0..255`) into the normalized `(uOffset, vOffset)` matching
 * Three.js's `CanvasTexture` (`flipY = true`, where canvas row 0 sits at the top `v = 1 - step`).
 */
export function computeAtlasTileUVOffset(slotIndex: number): JerseyTileUVOffset {
  const safeSlot = Math.max(0, Math.min(JERSEY_ATLAS_CAPACITY - 1, slotIndex | 0));
  const col = safeSlot % JERSEY_ATLAS_COLS;
  const rowFromTop = Math.floor(safeSlot / JERSEY_ATLAS_COLS);
  const rowFromBottom = JERSEY_ATLAS_ROWS - 1 - rowFromTop;
  return {
    u: col * TILE_STEP_U + TILE_INSET_UV,
    v: rowFromBottom * TILE_STEP_V + TILE_INSET_UV,
    slotIndex: safeSlot,
  };
}

/**
 * Draws a single 128x128 jersey-back decal tile onto the procedural roster atlas canvas:
 *   - Upper shoulders: Bold uppercase Team Name / Sponsor
 *   - Mid-back: Bold uppercase Rider Surname
 *   - Lower pockets: Twin side-by-side white UCI pinned paper race bib plates
 * Background stays transparent so the underlying flat-shaded 3D jersey & chest band show cleanly.
 */
function drawJerseyBackTile(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  teamShort: string,
  surname: string,
  bibText: string,
  jerseyLum: number,
  accentLum: number
): void {
  const S = JERSEY_ATLAS_TILE_PX;
  ctx.save();
  ctx.clearRect(ox, oy, S, S);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const drawFittedLabel = (
    text: string,
    centerY: number,
    maxW: number,
    startPx: number,
    minPx: number,
    bgLum: number
  ) => {
    const useDarkInk = bgLum > 0.56;
    const fillCol = useDarkInk ? '#0b1120' : '#ffffff';
    const strokeCol = useDarkInk ? 'rgba(255, 255, 255, 0.92)' : 'rgba(9, 13, 24, 0.94)';

    let fontPx = startPx;
    ctx.font = `900 ${fontPx}px "Arial Narrow", "Impact", "Helvetica Neue", system-ui, sans-serif`;
    let measured = ctx.measureText(text).width;
    while (measured > maxW && fontPx > minPx) {
      fontPx -= 1;
      ctx.font = `900 ${fontPx}px "Arial Narrow", "Impact", "Helvetica Neue", system-ui, sans-serif`;
      measured = ctx.measureText(text).width;
    }

    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(2.6, fontPx * 0.17);
    ctx.strokeStyle = strokeCol;
    ctx.strokeText(text, ox + S * 0.5, oy + centerY, maxW);
    ctx.fillStyle = fillCol;
    ctx.fillText(text, ox + S * 0.5, oy + centerY, maxW);
  };

  // 1. Upper Shoulders: Team Name / Sponsor (y = 19 -> v ≈ 0.85)
  drawFittedLabel(teamShort, 20, S - 16, 21, 12, jerseyLum);

  // 2. Mid-Back: Rider Surname (y = 54 -> v ≈ 0.58, spanning chest/back accent zone)
  drawFittedLabel(surname, 54, S - 12, 22, 12, accentLum);

  // 3. Lower Back Pockets: Twin UCI Pinned Paper Race Bibs (left + right pockets, y = 78..118)
  const bibW = 47;
  const bibH = 38;
  const bibY = 79;
  const leftBibX = ox + 12;
  const rightBibX = ox + S - 12 - bibW;
  const bibPositions = [leftBibX, rightBibX];

  const digitCount = bibText.length;
  const bibFontPx = digitCount >= 3 ? 23 : 27;

  for (let b = 0; b < bibPositions.length; b++) {
    const bx = bibPositions[b];
    const by = oy + bibY;

    // Crisp off-white UCI paper bib rectangle
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(bx, by, bibW, bibH);

    // Subtle dark frame border
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 2;
    ctx.strokeRect(bx + 1, by + 1, bibW - 2, bibH - 2);

    // Tiny corner safety-pin accents
    ctx.fillStyle = '#64748b';
    ctx.fillRect(bx + 3, by + 3, 2.5, 2.5);
    ctx.fillRect(bx + bibW - 5.5, by + 3, 2.5, 2.5);
    ctx.fillRect(bx + 3, by + bibH - 5.5, 2.5, 2.5);
    ctx.fillRect(bx + bibW - 5.5, by + bibH - 5.5, 2.5, 2.5);

    // Bold heavy black UCI race numeral
    ctx.font = `900 ${bibFontPx}px "Arial Narrow", "Roboto Condensed", "Helvetica Neue", sans-serif`;
    ctx.fillStyle = '#090d16';
    ctx.fillText(bibText, bx + bibW * 0.5, by + bibH * 0.52, bibW - 8);
  }

  ctx.restore();
}

/**
 * Manages the single shared procedural CanvasTexture atlas for all riders' 3D jersey backs.
 * Rebuilds strictly when the roster signature changes (race start, mode switch, jersey swap),
 * guaranteeing zero per-frame canvas work or heap allocations during racing.
 */
export class JerseyBackAtlas3D {
  public readonly texture: THREE.CanvasTexture | null;
  private readonly canvas: HTMLCanvasElement | null;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly tileMap = new Map<string, JerseyTileUVOffset>();
  private readonly fallbackTile: JerseyTileUVOffset = computeAtlasTileUVOffset(0);
  private readonly scratchKit: RiderKitColors = {
    jersey: new THREE.Color(),
    accent: new THREE.Color(),
    sleeve: new THREE.Color(),
    bib: new THREE.Color(),
    helmet: new THREE.Color(),
    skin: new THREE.Color(),
    sock: new THREE.Color(),
  };
  private cachedRosterCount = -1;
  private readonly cachedRosterIds: string[] = [];
  private readonly cachedRosterBibs: number[] = [];
  private readonly cachedRosterJerseys: Array<string | undefined> = [];
  private readonly cachedRosterTeams: Array<string | undefined> = [];
  private disposed = false;

  constructor() {
    if (typeof document === 'undefined') {
      this.canvas = null;
      this.ctx = null;
      this.texture = null;
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = JERSEY_ATLAS_SIZE_PX;
    canvas.height = JERSEY_ATLAS_SIZE_PX;
    const ctx = canvas.getContext('2d');
    this.canvas = canvas;
    this.ctx = ctx;

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    this.texture = tex;
  }

  /**
   * Synchronizes the roster texture atlas whenever the rider list, bibs, or active leader jerseys change.
   * Zero work or heap allocations when the roster matches the previous frame.
   */
  public syncRoster(riders: readonly RiderState[]): void {
    if (this.disposed) return;

    const limit = Math.min(riders.length, JERSEY_ATLAS_CAPACITY);
    let unchanged = limit === this.cachedRosterCount;
    if (unchanged) {
      for (let i = 0; i < limit; i++) {
        const r = riders[i];
        if (
          r.id !== this.cachedRosterIds[i] ||
          r.bib !== this.cachedRosterBibs[i] ||
          r.activeJersey !== this.cachedRosterJerseys[i] ||
          r.team !== this.cachedRosterTeams[i]
        ) {
          unchanged = false;
          break;
        }
      }
    }
    if (unchanged) return;

    this.cachedRosterCount = limit;
    for (let i = 0; i < limit; i++) {
      const r = riders[i];
      this.cachedRosterIds[i] = r.id;
      this.cachedRosterBibs[i] = r.bib;
      this.cachedRosterJerseys[i] = r.activeJersey;
      this.cachedRosterTeams[i] = r.team;
    }

    this.tileMap.clear();
    const ctx = this.ctx;
    if (ctx) {
      ctx.clearRect(0, 0, JERSEY_ATLAS_SIZE_PX, JERSEY_ATLAS_SIZE_PX);
    }

    for (let i = 0; i < limit; i++) {
      const r = riders[i];
      const offset = computeAtlasTileUVOffset(i);
      this.tileMap.set(r.id, offset);

      if (ctx) {
        resolveRiderKitColors3D(r, this.scratchKit);
        const jerseyLum = computePerceivedLuminance(this.scratchKit.jersey);
        const accentLum = computePerceivedLuminance(this.scratchKit.accent);
        const teamShort = formatTeamJerseyShortName(r.team, r.nationality, r.raceMode);
        const surname = extractJerseySurname(r.name);
        const bibText = String(Math.max(1, Math.round(r.bib || i + 1)));

        const col = i % JERSEY_ATLAS_COLS;
        const row = Math.floor(i / JERSEY_ATLAS_COLS);
        drawJerseyBackTile(
          ctx,
          col * JERSEY_ATLAS_TILE_PX,
          row * JERSEY_ATLAS_TILE_PX,
          teamShort,
          surname,
          bibText,
          jerseyLum,
          accentLum
        );
      }
    }

    if (this.texture) {
      this.texture.needsUpdate = true;
    }
  }

  public getTileOffset(riderId: string): JerseyTileUVOffset {
    return this.tileMap.get(riderId) ?? this.fallbackTile;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.tileMap.clear();
    this.texture?.dispose();
  }
}

/**
 * Builds a flat-shaded `MeshLambertMaterial` using cutout alpha-testing (`alphaTest: 0.28`,
 * `transparent: false` so all 180 instanced riders depth-sort accurately with zero alpha glitches)
 * and injects per-instance `aAtlasOffset` UV remapping via `onBeforeCompile`.
 */
export function createInstancedJerseyBackMaterial(
  atlasTexture: THREE.CanvasTexture | null
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    map: atlasTexture ?? undefined,
    transparent: false,
    alphaTest: 0.28,
    flatShading: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.FrontSide,
    fog: true,
  });

  mat.customProgramCacheKey = () => 'jersey-back-atlas-lambert-v1';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uAtlasScale = {
      value: new THREE.Vector2(JERSEY_ATLAS_UV_SCALE_U, JERSEY_ATLAS_UV_SCALE_V),
    };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <uv_pars_vertex>',
        `#include <uv_pars_vertex>
attribute vec2 aAtlasOffset;
uniform vec2 uAtlasScale;`
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
#ifdef USE_MAP
  vMapUv = uv * uAtlasScale + aAtlasOffset;
#endif`
      );
  };

  return mat;
}
