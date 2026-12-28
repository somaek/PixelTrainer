/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { SceneryBiomeId } from '../types.ts';

export type RegionalCityStyle =
  | 'european-classic'
  | 'north-american-metro'
  | 'east-asian-metro'
  | 'mediterranean-town';

export type UrbanArchetypeId =
  | 'haussmann'
  | 'townhouse'
  | 'commercial'
  | 'tower'
  | 'towerBroad'
  | 'gable'
  | 'block';

export interface RegionalCityPalette {
  style: RegionalCityStyle;
  streetwallWallPalette: readonly number[];
  streetwallRoofPalette: readonly number[];
  townhouseWallPalette: readonly number[];
  townhouseRoofPalette: readonly number[];
  commercialWallPalette: readonly number[];
  commercialRoofPalette: readonly number[];
  towerWallPalette: readonly number[];
  towerRoofPalette: readonly number[];
  /** Typical mid-rise streetwall height range (meters) */
  streetwallHeightMinM: number;
  streetwallHeightMaxM: number;
  /** Distant skyline tower height range (meters) */
  towerHeightMinM: number;
  towerHeightMaxM: number;
  /** Probability of placing taller modern towers closer to the avenue */
  closeTowerShare: number;
}

export const REGIONAL_CITY_PALETTES: Record<RegionalCityStyle, RegionalCityPalette> = {
  'european-classic': {
    style: 'european-classic',
    // Parisian Lutetian limestone, warm cream, ochre-sand, pale pearl-grey
    streetwallWallPalette: [0xe6decb, 0xdcd2bc, 0xede5d4, 0xd4c8b2, 0xe0d6c2, 0xcfc4ae],
    // Slate zinc blue-grey mansard roofs
    streetwallRoofPalette: [0x4c5a69, 0x3f4c59, 0x5c6978, 0x37424f, 0x53606e],
    townhouseWallPalette: [0xdcccb4, 0xc99c80, 0xb8765c, 0xe3d8c5, 0xaba296, 0xc7b69d],
    townhouseRoofPalette: [0x3d4450, 0x6b3f33, 0x4b5360, 0x7a4838, 0x333942],
    commercialWallPalette: [0xd4d6d9, 0xc3c8ce, 0xdedbd4, 0xb5bcc4, 0xcac6bc],
    commercialRoofPalette: [0x47505c, 0x3b434f, 0x58606b],
    // La Défense / Montparnasse steel-and-glass & modern stone/concrete skyline towers in varied tones
    towerWallPalette: [0x8ea3b8, 0x7b93ab, 0xa8b5c2, 0xc4c7cc, 0x6f8396, 0xb8b5ae, 0x8e99a6, 0xd0cec8],
    towerRoofPalette: [0x384654, 0x4b5c6e, 0x2f3b47, 0x545b63],
    streetwallHeightMinM: 17.5,
    streetwallHeightMaxM: 28.0,
    towerHeightMinM: 52.0,
    towerHeightMaxM: 108.0,
    closeTowerShare: 0.06,
  },
  'north-american-metro': {
    style: 'north-american-metro',
    // Limestone, red/brown brick, warm concrete urban blocks
    streetwallWallPalette: [0xc7b9a5, 0xa6614a, 0xb8b4ac, 0x965742, 0xd1c7b8, 0x8f8a82],
    streetwallRoofPalette: [0x3a404a, 0x4a5059, 0x2d323b, 0x555b63],
    townhouseWallPalette: [0xa85b44, 0x914c38, 0xcbbca6, 0xb58d6d, 0x7f6e62],
    townhouseRoofPalette: [0x343a42, 0x474e57, 0x523930],
    commercialWallPalette: [0xbec5cc, 0xa9b2bc, 0xd1d4d8, 0x9ea5ad, 0xc4bfb6],
    commercialRoofPalette: [0x39424d, 0x4a5460, 0x2e3640],
    // Clean downtown glass, silver-slate, warm concrete, and charcoal skyscrapers
    towerWallPalette: [0x7e99b3, 0x6b88a6, 0x9fb0bf, 0xc2c5ca, 0x5c738a, 0xb5b1a8, 0x8894a1, 0xcfcac2],
    towerRoofPalette: [0x2e3b4a, 0x425263, 0x394857, 0x4c5259],
    streetwallHeightMinM: 18.0,
    streetwallHeightMaxM: 34.0,
    towerHeightMinM: 56.0,
    towerHeightMaxM: 132.0,
    closeTowerShare: 0.24,
  },
  'east-asian-metro': {
    style: 'east-asian-metro',
    // Crisp architectural light concrete, off-white tile, cool slate
    streetwallWallPalette: [0xdfe3e6, 0xcfd4d9, 0xe8e6df, 0xbcc3cc, 0xd6d2c9],
    streetwallRoofPalette: [0x3d4652, 0x4e5866, 0x2e3642],
    townhouseWallPalette: [0xe3dfd6, 0xc9c3b8, 0xd4cfc5, 0xb5afa4],
    townhouseRoofPalette: [0x2c3440, 0x3a4452, 0x232a34],
    commercialWallPalette: [0xd0d7de, 0xbec7d1, 0xe1e5e8, 0xaab5c2],
    commercialRoofPalette: [0x36414f, 0x465261, 0x2b3440],
    towerWallPalette: [0x8aa4bd, 0x7691ad, 0xafbfd0, 0xcdd2d8, 0x94a6b8, 0xd6d3cc, 0x708399],
    towerRoofPalette: [0x334152, 0x445569, 0x2a3542, 0x4e5863],
    streetwallHeightMinM: 19.0,
    streetwallHeightMaxM: 36.0,
    towerHeightMinM: 58.0,
    towerHeightMaxM: 128.0,
    closeTowerShare: 0.26,
  },
  'mediterranean-town': {
    style: 'mediterranean-town',
    // Warm stucco, ochre, terracotta-blush, sunlit ivory
    streetwallWallPalette: [0xeddcc2, 0xe8c796, 0xdfa77c, 0xf0e4cf, 0xdcb486, 0xe4c29b],
    streetwallRoofPalette: [0xa65035, 0x8f422b, 0xb55d3e, 0x7d3b27],
    townhouseWallPalette: [0xecd5ad, 0xe3b685, 0xf2e6d3, 0xd49268, 0xdec29b],
    townhouseRoofPalette: [0xa85236, 0x94462d, 0xbd6242],
    commercialWallPalette: [0xe3dcd0, 0xd4cbc0, 0xc9c5bc, 0xdfd4c3],
    commercialRoofPalette: [0x755343, 0x525760, 0x8c553d],
    towerWallPalette: [0xa2b0bd, 0x8d9fae, 0xc4c8cc, 0xc9c0b3, 0x7c8e9e, 0xd4cdc2],
    towerRoofPalette: [0x444e59, 0x56616e, 0x4b5159],
    streetwallHeightMinM: 14.0,
    streetwallHeightMaxM: 23.0,
    towerHeightMinM: 44.0,
    towerHeightMaxM: 82.0,
    closeTowerShare: 0.05,
  },
};

export function inferRegionalCityStyle(
  lat: number | undefined,
  lon: number | undefined,
  biomeId: SceneryBiomeId
): RegionalCityStyle {
  if (biomeId === 'east-asia') return 'east-asian-metro';
  if (typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon)) {
    if (lon < -50 && lon > -145 && lat > 18 && lat < 64) {
      return 'north-american-metro';
    }
    if (lon > 98 && lon < 152 && lat > 16 && lat < 52) {
      return 'east-asian-metro';
    }
    if (lat >= 34 && lat <= 44.4 && lon >= -10 && lon <= 28) {
      return 'mediterranean-town';
    }
  }
  if (biomeId === 'mediterranean' || biomeId === 'tuscany') {
    return 'mediterranean-town';
  }
  return 'european-classic';
}

function mergeSimpleGeometries(geoms: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const expanded: Array<{ pos: Float32Array; norm: Float32Array; uv: Float32Array }> = [];
  let totalVerts = 0;

  for (let i = 0; i < geoms.length; i++) {
    const src = geoms[i].index ? geoms[i].toNonIndexed() : geoms[i];
    if (!src.getAttribute('normal')) src.computeVertexNormals();
    const pAttr = src.getAttribute('position') as THREE.BufferAttribute;
    const nAttr = src.getAttribute('normal') as THREE.BufferAttribute;
    const uAttr = src.getAttribute('uv') as THREE.BufferAttribute | undefined;
    const count = pAttr.count;
    const pos = new Float32Array(count * 3);
    const norm = new Float32Array(count * 3);
    const uv = new Float32Array(count * 2);
    for (let v = 0; v < count; v++) {
      pos[v * 3] = pAttr.getX(v);
      pos[v * 3 + 1] = pAttr.getY(v);
      pos[v * 3 + 2] = pAttr.getZ(v);
      norm[v * 3] = nAttr.getX(v);
      norm[v * 3 + 1] = nAttr.getY(v);
      norm[v * 3 + 2] = nAttr.getZ(v);
      if (uAttr) {
        uv[v * 2] = uAttr.getX(v);
        uv[v * 2 + 1] = uAttr.getY(v);
      }
    }
    expanded.push({ pos, norm, uv });
    totalVerts += count;
    if (src !== geoms[i]) src.dispose();
    geoms[i].dispose();
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outUv = new Float32Array(totalVerts * 2);
  let cursor = 0;
  for (let i = 0; i < expanded.length; i++) {
    outPos.set(expanded[i].pos, cursor * 3);
    outNorm.set(expanded[i].norm, cursor * 3);
    outUv.set(expanded[i].uv, cursor * 2);
    cursor += expanded[i].pos.length / 3;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Generates a tileable procedural facade texture for a given urban architectural archetype.
 * Works cleanly in both browser and headless Node tests (returns null if no 2D canvas context).
 */
export function createUrbanFacadeTexture(
  kind: 'haussmann' | 'townhouse' | 'commercial' | 'tower' | 'towerBroad',
  maxAnisotropy: number
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  if (kind === 'haussmann') {
    // Classic Parisian limestone facade: rusticated ground arcade + 5 tall shuttered floors + cornice lines
    ctx.fillStyle = '#ece9e1';
    ctx.fillRect(0, 0, 256, 512);

    // Subtle horizontal stone ashlar courses
    ctx.fillStyle = 'rgba(110, 102, 88, 0.14)';
    for (let y = 0; y < 512; y += 16) {
      ctx.fillRect(0, y, 256, 1.5);
    }

    // Ground floor stone plinth & tall storefront arches (bottom 18%)
    ctx.fillStyle = '#d3cec2';
    ctx.fillRect(0, 418, 256, 94);
    ctx.fillStyle = '#b9b2a4';
    ctx.fillRect(0, 414, 256, 6);

    for (let col = 0; col < 4; col++) {
      const cx = 14 + col * 62;
      // Arched cafe/boutique opening
      ctx.fillStyle = '#2d3540';
      ctx.fillRect(cx, 434, 42, 78);
      ctx.beginPath();
      ctx.arc(cx + 21, 434, 21, Math.PI, 0);
      ctx.fill();
      // Warm interior shop glow hint
      ctx.fillStyle = col % 2 === 0 ? 'rgba(235, 198, 130, 0.42)' : 'rgba(195, 212, 226, 0.25)';
      ctx.fillRect(cx + 4, 440, 34, 66);
      // Shopfront transom bar
      ctx.fillStyle = '#d8d2c5';
      ctx.fillRect(cx, 456, 42, 4);
    }

    // 5 upper stories of tall French windows with dark shutters & iron balcony lines
    const floorRows = 5;
    const topPad = 24;
    const floorH = (404 - topPad) / floorRows;
    for (let r = 0; r < floorRows; r++) {
      const fy = topPad + r * floorH;
      // Decorative stone stringcourse / balcony line on 2nd and 5th floor (authentic Haussmann!)
      if (r === 0 || r === 3) {
        ctx.fillStyle = '#c4bdb0';
        ctx.fillRect(0, fy + floorH - 12, 256, 5);
        ctx.fillStyle = '#333b44';
        ctx.fillRect(0, fy + floorH - 22, 256, 2);
        for (let bx = 6; bx < 256; bx += 10) {
          ctx.fillRect(bx, fy + floorH - 22, 2, 11);
        }
      }

      for (let col = 0; col < 5; col++) {
        const wx = 12 + col * 49;
        const wy = fy + 10;
        const ww = 28;
        const wh = floorH - 20;

        // Shutters flanking each tall window
        ctx.fillStyle = 'rgba(72, 82, 92, 0.34)';
        ctx.fillRect(wx - 5, wy, 4, wh);
        ctx.fillRect(wx + ww + 1, wy, 4, wh);

        // Dark glass pane with subtle sky gradient
        const lit = ((r * 7 + col * 11) % 13) === 0;
        ctx.fillStyle = lit ? '#e5cb90' : '#2a3645';
        ctx.fillRect(wx, wy, ww, wh);
        if (!lit) {
          ctx.fillStyle = 'rgba(150, 178, 206, 0.28)';
          ctx.fillRect(wx + 2, wy + 2, ww - 4, wh * 0.42);
        }
        // French mullion cross
        ctx.fillStyle = '#e5e0d5';
        ctx.fillRect(wx + ww * 0.5 - 1, wy, 2, wh);
        ctx.fillRect(wx, wy + wh * 0.48, ww, 2);
        // Stone lintel & sill
        ctx.fillStyle = '#f5f2ea';
        ctx.fillRect(wx - 2, wy - 3, ww + 4, 3);
        ctx.fillStyle = '#b9b1a3';
        ctx.fillRect(wx - 2, wy + wh, ww + 4, 3);
      }
    }

    // Upper cornice shadow band
    ctx.fillStyle = '#b4aca0';
    ctx.fillRect(0, 0, 256, 14);
    ctx.fillStyle = 'rgba(30, 34, 40, 0.22)';
    ctx.fillRect(0, 14, 256, 6);
  } else if (kind === 'townhouse') {
    // Tidy 3-4 story European town facade with crisp shuttered windows & doorway
    ctx.fillStyle = '#eae6de';
    ctx.fillRect(0, 0, 256, 512);

    ctx.fillStyle = 'rgba(95, 86, 75, 0.12)';
    for (let y = 0; y < 512; y += 22) {
      ctx.fillRect(0, y, 256, 1.5);
    }

    // Stone base plinth
    ctx.fillStyle = '#c5beb2';
    ctx.fillRect(0, 444, 256, 68);

    const rows = 4;
    const cols = 4;
    for (let r = 0; r < rows; r++) {
      const fy = 28 + r * 102;
      for (let c = 0; c < cols; c++) {
        const wx = 18 + c * 58;
        const wy = fy + 14;
        const isDoor = r === rows - 1 && c === 1;
        if (isDoor) {
          ctx.fillStyle = '#4c382c';
          ctx.fillRect(wx - 2, wy + 8, 36, 94);
          ctx.fillStyle = '#d8d0c4';
          ctx.fillRect(wx - 5, wy + 4, 42, 5);
          continue;
        }
        const ww = 32;
        const wh = 56;
        ctx.fillStyle = 'rgba(65, 76, 86, 0.32)';
        ctx.fillRect(wx - 6, wy, 5, wh);
        ctx.fillRect(wx + ww + 1, wy, 5, wh);

        const lit = ((r * 5 + c * 9) % 11) === 0;
        ctx.fillStyle = lit ? '#e8cf94' : '#2d3a4a';
        ctx.fillRect(wx, wy, ww, wh);
        if (!lit) {
          ctx.fillStyle = 'rgba(155, 182, 208, 0.25)';
          ctx.fillRect(wx + 2, wy + 2, ww - 4, wh * 0.45);
        }
        ctx.fillStyle = '#ebe6dc';
        ctx.fillRect(wx + ww * 0.5 - 1, wy, 2, wh);
        ctx.fillRect(wx, wy + wh * 0.5 - 1, ww, 2);
        ctx.fillStyle = '#f2eee6';
        ctx.fillRect(wx - 2, wy - 4, ww + 4, 4);
      }
    }
  } else if (kind === 'commercial') {
    // Modern precast concrete & horizontal ribbon-window commercial mid-rise
    ctx.fillStyle = '#e5e7ea';
    ctx.fillRect(0, 0, 256, 512);

    // Ground lobby glazing
    ctx.fillStyle = '#2b3948';
    ctx.fillRect(0, 444, 256, 68);
    ctx.fillStyle = 'rgba(182, 208, 232, 0.34)';
    for (let x = 8; x < 248; x += 48) {
      ctx.fillRect(x, 452, 38, 56);
    }

    const floors = 8;
    const floorH = 426 / floors;
    for (let f = 0; f < floors; f++) {
      const fy = 12 + f * floorH;
      // Concrete spandrel band
      ctx.fillStyle = '#cfd4da';
      ctx.fillRect(0, fy, 256, floorH * 0.38);
      ctx.fillStyle = 'rgba(35, 45, 58, 0.16)';
      ctx.fillRect(0, fy + floorH * 0.38, 256, 2);

      // Ribbon glass strip
      const gy = fy + floorH * 0.42;
      const gh = floorH * 0.52;
      ctx.fillStyle = '#293d52';
      ctx.fillRect(0, gy, 256, gh);

      for (let col = 0; col < 8; col++) {
        const px = col * 32;
        const hash = (f * 17 + col * 13) % 19;
        if (hash < 3) {
          ctx.fillStyle = 'rgba(240, 220, 165, 0.52)';
          ctx.fillRect(px + 2, gy + 2, 28, gh - 4);
        } else if (hash % 2 === 0) {
          ctx.fillStyle = 'rgba(155, 192, 224, 0.30)';
          ctx.fillRect(px + 2, gy + 2, 28, gh * 0.52);
        }
        // Vertical mullion
        ctx.fillStyle = '#b9c1ca';
        ctx.fillRect(px, gy, 2, gh);
      }
    }
  } else if (kind === 'towerBroad') {
    // Clean modern precast concrete / stone-frame & ribbon-glass high-rise office tower
    ctx.fillStyle = '#dde1e5';
    ctx.fillRect(0, 0, 256, 512);

    const floors = 16;
    const floorH = 512 / floors;
    for (let f = 0; f < floors; f++) {
      const fy = f * floorH;
      const isMechFloor = f === 0 || f === 15;
      if (isMechFloor) {
        ctx.fillStyle = '#535e6b';
        ctx.fillRect(0, fy, 256, floorH);
        ctx.fillStyle = '#8b95a1';
        for (let lx = 4; lx < 256; lx += 10) {
          ctx.fillRect(lx, fy + 4, 3, floorH - 8);
        }
        continue;
      }

      // Crisp light precast concrete spandrel band
      ctx.fillStyle = '#d3d7dc';
      ctx.fillRect(0, fy, 256, floorH * 0.42);
      ctx.fillStyle = 'rgba(40, 48, 58, 0.14)';
      ctx.fillRect(0, fy + floorH * 0.42, 256, 1.5);

      // Clean dark-tinted horizontal ribbon glazing
      const gy = fy + floorH * 0.44;
      const gh = floorH * 0.56;
      ctx.fillStyle = '#3c5064';
      ctx.fillRect(0, gy, 256, gh);

      for (let col = 0; col < 8; col++) {
        const px = col * 32;
        const hash = (f * 19 + col * 29) % 23;
        if (hash < 3) {
          ctx.fillStyle = '#dcd1b0';
          ctx.fillRect(px + 3, gy + 1.5, 24, gh - 3);
        } else if (hash < 10) {
          ctx.fillStyle = '#738ea8';
          ctx.fillRect(px + 3, gy + 1.5, 24, gh * 0.55);
        }
      }
    }

    // Architectural concrete vertical piers (clean modern grid)
    ctx.fillStyle = '#cfd4da';
    for (let col = 0; col <= 8; col++) {
      ctx.fillRect(col * 32 - 2.5, 0, 5, 512);
    }
  } else {
    // High-rise glass & steel curtain-wall skyline tower
    ctx.fillStyle = '#486078';
    ctx.fillRect(0, 0, 256, 512);

    const floors = 18;
    const floorH = 512 / floors;
    for (let f = 0; f < floors; f++) {
      const fy = f * floorH;
      const isMechFloor = f === 0 || f === 9 || f === 17;
      if (isMechFloor) {
        ctx.fillStyle = '#2f3d4d';
        ctx.fillRect(0, fy, 256, floorH);
        ctx.fillStyle = '#607387';
        for (let lx = 0; lx < 256; lx += 8) {
          ctx.fillRect(lx, fy + 3, 2, floorH - 6);
        }
        continue;
      }

      // Metallic spandrel slab
      ctx.fillStyle = '#8fa3b8';
      ctx.fillRect(0, fy, 256, floorH * 0.28);

      // Reflective curtain wall bays
      const gy = fy + floorH * 0.28;
      const gh = floorH * 0.72;
      for (let col = 0; col < 10; col++) {
        const px = col * 25.6;
        const hash = (f * 23 + col * 31) % 29;
        if (hash < 4) {
          // Warm interior office lighting
          ctx.fillStyle = '#dfd0a8';
        } else if (hash < 13) {
          // Sky reflection highlight
          ctx.fillStyle = '#9bb8d4';
        } else {
          // Deep blue-slate architectural glass
          ctx.fillStyle = '#4f6d8a';
        }
        ctx.fillRect(px + 1.5, gy + 1, 22.6, gh - 2);
      }
    }

    // Crisp vertical steel curtain-wall fins
    ctx.fillStyle = 'rgba(218, 228, 238, 0.42)';
    for (let col = 0; col <= 10; col++) {
      ctx.fillRect(col * 25.6 - 0.8, 0, 1.6, 512);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = Math.max(1, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

export interface BuildUrbanArchetypeOptions {
  /**
   * When true (Scenery Pass 2), anchors wall geometry cleanly at `y = 0.0` (instead of `-0.06`)
   * so instance base `minY - 0.25m` is the exact physical bottom of the sloped foundation plinth.
   */
  groundedBase?: boolean;
}

/**
 * Builds paired unit-scale (1x1x1) composite geometries for each urban architectural archetype.
 * By default (`groundedBase = false`), includes a `-0.06` unit buried foundation skirt for legacy placement;
 * when `groundedBase = true`, walls start cleanly at `y = 0.0` for multi-point slope grounding.
 */
export function buildUrbanArchetypeGeometries(
  kind: 'haussmann' | 'townhouse' | 'commercial' | 'tower' | 'towerBroad',
  options?: BuildUrbanArchetypeOptions
): {
  wall: THREE.BufferGeometry;
  roof: THREE.BufferGeometry;
} {
  const grounded = options?.groundedBase === true;

  if (kind === 'haussmann') {
    // Primary stone body (y = -0.06..0.78 legacy, or 0.0..0.78 grounded) + protruding cornice trim + ground stone plinth
    const body = grounded
      ? new THREE.BoxGeometry(1.0, 0.78, 1.0)
      : new THREE.BoxGeometry(1.0, 0.84, 1.0);
    body.translate(0, grounded ? 0.39 : 0.36, 0);

    const plinth = grounded
      ? new THREE.BoxGeometry(1.015, 0.10, 1.015)
      : new THREE.BoxGeometry(1.03, 0.16, 1.03);
    plinth.translate(0, grounded ? 0.05 : 0.02, 0);

    const cornice = new THREE.BoxGeometry(1.06, 0.045, 1.06);
    cornice.translate(0, 0.77, 0);

    // Chamfered French slate mansard roof (y = 0.78..0.98) + dormers + chimney stack
    const mansard = new THREE.CylinderGeometry(0.56, 0.73, 0.21, 4);
    mansard.rotateY(Math.PI / 4);
    mansard.translate(0, 0.885, 0);

    const topCap = new THREE.BoxGeometry(0.76, 0.025, 0.76);
    topCap.translate(0, 0.99, 0);

    const dormerFront = new THREE.BoxGeometry(0.18, 0.11, 0.12);
    dormerFront.translate(-0.22, 0.86, 0.44);

    const dormerFront2 = new THREE.BoxGeometry(0.18, 0.11, 0.12);
    dormerFront2.translate(0.22, 0.86, 0.44);

    const chimney = new THREE.BoxGeometry(0.11, 0.12, 0.11);
    chimney.translate(0.24, 1.03, -0.18);

    return {
      wall: mergeSimpleGeometries([body, plinth, cornice]),
      roof: mergeSimpleGeometries([mansard, topCap, dormerFront, dormerFront2, chimney]),
    };
  }

  if (kind === 'townhouse') {
    const body = grounded
      ? new THREE.BoxGeometry(1.0, 0.74, 1.0)
      : new THREE.BoxGeometry(1.0, 0.80, 1.0);
    body.translate(0, grounded ? 0.37 : 0.34, 0);

    const eave = new THREE.BoxGeometry(1.05, 0.04, 1.05);
    eave.translate(0, 0.73, 0);

    // Pitched hip/gable roof with chimney
    const roofPyr = new THREE.CylinderGeometry(0.18, 0.76, 0.26, 4);
    roofPyr.rotateY(Math.PI / 4);
    roofPyr.translate(0, 0.87, 0);

    const chimney = new THREE.BoxGeometry(0.12, 0.14, 0.12);
    chimney.translate(-0.22, 0.96, -0.16);

    return {
      wall: mergeSimpleGeometries([body, eave]),
      roof: mergeSimpleGeometries([roofPyr, chimney]),
    };
  }

  if (kind === 'commercial') {
    // Wide podium + main commercial block + slight setback upper terrace
    const podium = grounded
      ? new THREE.BoxGeometry(1.015, 0.16, 1.015)
      : new THREE.BoxGeometry(1.04, 0.22, 1.04);
    podium.translate(0, grounded ? 0.08 : 0.05, 0);

    const mainShaft = new THREE.BoxGeometry(0.98, 0.70, 0.98);
    mainShaft.translate(0, 0.50, 0);

    const upperStep = new THREE.BoxGeometry(0.84, 0.14, 0.84);
    upperStep.translate(0, 0.91, 0);

    // Roof parapet + mechanical penthouse
    const parapet = new THREE.BoxGeometry(0.88, 0.035, 0.88);
    parapet.translate(0, 0.985, 0);

    const penthouse = new THREE.BoxGeometry(0.42, 0.08, 0.36);
    penthouse.translate(0.08, 1.03, -0.06);

    return {
      wall: mergeSimpleGeometries([podium, mainShaft, upperStep]),
      roof: mergeSimpleGeometries([parapet, penthouse]),
    };
  }

  if (kind === 'towerBroad') {
    // Clean flat-top modern precast/concrete & glass high-rise slab (zero spire)
    const plinth = grounded
      ? new THREE.BoxGeometry(1.015, 0.08, 1.015)
      : new THREE.BoxGeometry(1.03, 0.14, 1.03);
    plinth.translate(0, grounded ? 0.04 : 0.01, 0);

    const shaft = new THREE.BoxGeometry(1.0, 0.94, 1.0);
    shaft.translate(0, 0.51, 0);

    const topTrim = new THREE.BoxGeometry(1.025, 0.026, 1.025);
    topTrim.translate(0, 0.967, 0);

    const parapet = new THREE.BoxGeometry(1.02, 0.032, 1.02);
    parapet.translate(0, 0.996, 0);

    const hvacBox = new THREE.BoxGeometry(0.54, 0.038, 0.42);
    hvacBox.translate(-0.06, 1.026, 0.04);

    return {
      wall: mergeSimpleGeometries([plinth, shaft, topTrim]),
      roof: mergeSimpleGeometries([parapet, hvacBox]),
    };
  }

  // Clean flat-top rectangular glass curtain-wall skyscraper slab (zero spire, understated silhouette)
  const podium = grounded
    ? new THREE.BoxGeometry(1.01, 0.08, 1.01)
    : new THREE.BoxGeometry(1.02, 0.14, 1.02);
  podium.translate(0, grounded ? 0.04 : 0.01, 0);

  const mainShaft = new THREE.BoxGeometry(0.98, 0.94, 0.98);
  mainShaft.translate(0, 0.51, 0);

  const roofParapet = new THREE.BoxGeometry(1.00, 0.032, 1.00);
  roofParapet.translate(0, 0.996, 0);

  const mechPenthouse = new THREE.BoxGeometry(0.38, 0.048, 0.32);
  mechPenthouse.translate(0.10, 1.032, -0.08);

  return {
    wall: mergeSimpleGeometries([podium, mainShaft]),
    roof: mergeSimpleGeometries([roofParapet, mechPenthouse]),
  };
}

// ============================================================================
// Scenery Pass 2: Multi-Point Slope Grounding & Metric-Scaled Facade Shader
// ============================================================================

/** Sub-grade burial margin below `minY` so downhill building corners never float on steep cuts. */
export const BUILDING_SLOPE_EMBED_M = 0.25;
/** Minimum vertical wall clearance guaranteed between `maxY` (uphill ground) and the roof eave (1 full storey). */
export const MIN_BUILDING_EAVE_CLEARANCE_M = 3.0;
/** Footprint edge length threshold above which intermediate perimeter elevation points are sampled (~10 m spacing). */
export const BUILDING_EDGE_SUBDIVIDE_THRESHOLD_M = 12.0;
export const BUILDING_EDGE_SAMPLE_STEP_M = 10.0;

export function getArchetypeEaveFraction(archKind: UrbanArchetypeId): number {
  switch (archKind) {
    case 'haussmann':
      return 0.78;
    case 'townhouse':
      return 0.74;
    case 'commercial':
    case 'tower':
    case 'towerBroad':
    case 'gable':
      return 0.98;
    case 'block':
    default:
      return 1.0;
  }
}

export interface ArchetypeFacadeMetrics {
  bayWidthTargetM: number;
  storeyHeightTargetM: number;
  styleId: number;
  eaveFrac: number;
}

export function getArchetypeFacadeMetrics(archKind: UrbanArchetypeId): ArchetypeFacadeMetrics {
  const eaveFrac = getArchetypeEaveFraction(archKind);
  switch (archKind) {
    case 'townhouse':
      return { bayWidthTargetM: 2.85, storeyHeightTargetM: 3.0, styleId: 1, eaveFrac };
    case 'haussmann':
      return { bayWidthTargetM: 3.0, storeyHeightTargetM: 3.15, styleId: 2, eaveFrac };
    case 'commercial':
      return { bayWidthTargetM: 3.1, storeyHeightTargetM: 3.2, styleId: 3, eaveFrac };
    case 'tower':
    case 'towerBroad':
      return { bayWidthTargetM: 3.0, storeyHeightTargetM: 3.2, styleId: 4, eaveFrac };
    case 'gable':
    case 'block':
    default:
      return { bayWidthTargetM: 2.9, storeyHeightTargetM: 3.0, styleId: 0, eaveFrac };
  }
}

export interface BuildingSlopeGroundingInput {
  x: number;
  z: number;
  widthM: number;
  depthM: number;
  nominalHeightM: number;
  yawRad: number;
  archKind: UrbanArchetypeId;
  sampleGroundHeight: (wx: number, wz: number) => number;
  centerGroundY?: number;
}

export interface BuildingSlopeGroundingResult {
  minY: number;
  maxY: number;
  baseY: number;
  totalScaleY: number;
  wallHeightM: number;
  plinthHeightM: number;
  eaveWorldY: number;
  eaveClearanceAboveMaxYM: number;
  sampleCount: number;
}

/**
 * Multi-point build-time terrain grounding across a rotated building footprint:
 * samples the center, all 4 corners, and intermediate perimeter points every ~10 m on edges > 12 m.
 * Anchors `baseY = minY - 0.25 m`, records `plinthHeightM = max(0, maxY - baseY)`, and guarantees
 * the roof eave clears `maxY` by at least one full storey (`>= 3.0 m`).
 */
export function computeBuildingSlopeGrounding(
  input: BuildingSlopeGroundingInput
): BuildingSlopeGroundingResult | null {
  const {
    x,
    z,
    widthM,
    depthM,
    nominalHeightM,
    yawRad,
    archKind,
    sampleGroundHeight,
    centerGroundY,
  } = input;

  const safeW = Number.isFinite(widthM) && widthM > 0 ? widthM : 6.0;
  const safeD = Number.isFinite(depthM) && depthM > 0 ? depthM : 6.0;
  const safeH = Number.isFinite(nominalHeightM) && nominalHeightM > 0 ? nominalHeightM : 6.0;
  const hw = safeW * 0.5;
  const hd = safeD * 0.5;
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);

  let minY = Infinity;
  let maxY = -Infinity;
  let sampleCount = 0;

  const recordSample = (yVal: number): void => {
    if (!Number.isFinite(yVal)) return;
    if (yVal < minY) minY = yVal;
    if (yVal > maxY) maxY = yVal;
    sampleCount++;
  };

  const cY =
    typeof centerGroundY === 'number' && Number.isFinite(centerGroundY)
      ? centerGroundY
      : sampleGroundHeight(x, z);
  recordSample(cY);

  const stepsX =
    safeW > BUILDING_EDGE_SUBDIVIDE_THRESHOLD_M
      ? Math.max(2, Math.ceil(safeW / BUILDING_EDGE_SAMPLE_STEP_M))
      : 1;
  const stepsZ =
    safeD > BUILDING_EDGE_SUBDIVIDE_THRESHOLD_M
      ? Math.max(2, Math.ceil(safeD / BUILDING_EDGE_SAMPLE_STEP_M))
      : 1;

  const sampleLocal = (lx: number, lz: number): void => {
    // Matches `Quaternion.setFromAxisAngle(UP_Y, yawRad)`: local (lx, lz) -> world (x + lx*cosY + lz*sinY, z - lx*sinY + lz*cosY)
    const wx = x + lx * cosY + lz * sinY;
    const wz = z - lx * sinY + lz * cosY;
    recordSample(sampleGroundHeight(wx, wz));
  };

  // Front (-hd) & back (+hd) edges including all 4 corners
  for (let ix = 0; ix <= stepsX; ix++) {
    const lx = -hw + (ix / stepsX) * safeW;
    sampleLocal(lx, -hd);
    sampleLocal(lx, hd);
  }
  // Interior points along left (-hw) & right (+hw) edges (corners already sampled above)
  for (let iz = 1; iz < stepsZ; iz++) {
    const lz = -hd + (iz / stepsZ) * safeD;
    sampleLocal(-hw, lz);
    sampleLocal(hw, lz);
  }

  if (sampleCount === 0 || !Number.isFinite(minY) || !Number.isFinite(maxY)) {
    return null;
  }

  const refCenterY = Number.isFinite(cY) ? cY : (minY + maxY) * 0.5;
  const eaveFrac = getArchetypeEaveFraction(archKind);
  const baseY = minY - BUILDING_SLOPE_EMBED_M;
  const plinthHeightM = Math.max(0, maxY - baseY);
  const nominalEaveWorldY = refCenterY + safeH * eaveFrac;
  const minRequiredEaveWorldY = maxY + MIN_BUILDING_EAVE_CLEARANCE_M;
  const eaveWorldY = Math.max(nominalEaveWorldY, minRequiredEaveWorldY);
  const wallHeightM = Math.max(MIN_BUILDING_EAVE_CLEARANCE_M, eaveWorldY - baseY);
  const totalScaleY = wallHeightM / eaveFrac;
  const eaveClearanceAboveMaxYM = eaveWorldY - maxY;

  return {
    minY,
    maxY,
    baseY,
    totalScaleY,
    wallHeightM,
    plinthHeightM,
    eaveWorldY,
    eaveClearanceAboveMaxYM,
    sampleCount,
  };
}

export interface MetricFacadeGrid {
  bayCount: number;
  storeyCount: number;
  bayWidthM: number;
  storeyHeightM: number;
}

/**
 * Computes integer bay & storey counts for a physical wall length and above-plinth storey height
 * so windows hold consistent ~2.8–3.2 m bay widths and ~3.0–3.2 m floor heights without partial-window clipping.
 */
export function computeMetricFacadeGrid(
  wallLengthM: number,
  abovePlinthHeightM: number,
  bayWidthTargetM = 3.0,
  storeyHeightTargetM = 3.1
): MetricFacadeGrid {
  const safeBayTarget =
    Number.isFinite(bayWidthTargetM) && bayWidthTargetM > 0.25 ? bayWidthTargetM : 3.0;
  const safeStoreyTarget =
    Number.isFinite(storeyHeightTargetM) && storeyHeightTargetM > 0.25 ? storeyHeightTargetM : 3.1;
  const safeWallM =
    Number.isFinite(wallLengthM) && wallLengthM > 0.1 ? wallLengthM : safeBayTarget;
  const safeHeightM =
    Number.isFinite(abovePlinthHeightM) && abovePlinthHeightM > 0.1
      ? abovePlinthHeightM
      : safeStoreyTarget;

  const bayCount = Math.max(1, Math.round(safeWallM / safeBayTarget));
  const storeyCount = Math.max(1, Math.round(safeHeightM / safeStoreyTarget));
  return {
    bayCount,
    storeyCount,
    bayWidthM: safeWallM / bayCount,
    storeyHeightM: safeHeightM / storeyCount,
  };
}

export interface ComputeMetricFacadeUvInput {
  /** Normalized horizontal position along the wall face `[0..1]`. */
  uFrac: number;
  /** Physical height above the building's `baseY` (`minY - 0.25 m`). */
  heightAboveBaseM: number;
  /** Physical length of this wall face in metres (`widthM` or `depthM`). */
  wallLengthM: number;
  /** Physical eave height above `baseY` in metres (`totalScaleY * eaveFrac`). */
  eaveHeightM: number;
  /** Sloped foundation plinth height above `baseY` in metres. */
  plinthHeightM: number;
  bayWidthTargetM?: number;
  storeyHeightTargetM?: number;
}

export interface ComputedMetricFacadeUv {
  inPlinth: boolean;
  bayCount: number;
  storeyCount: number;
  bayWidthM: number;
  storeyHeightM: number;
  bayIndex: number;
  storeyIndex: number;
  bayUvX: number;
  storeyUvY: number;
}

export function computeMetricFacadeUv(input: ComputeMetricFacadeUvInput): ComputedMetricFacadeUv {
  const safePlinth =
    Number.isFinite(input.plinthHeightM) && input.plinthHeightM > 0 ? input.plinthHeightM : 0;
  const safeEave =
    Number.isFinite(input.eaveHeightM) && input.eaveHeightM > safePlinth + 0.5
      ? input.eaveHeightM
      : safePlinth + MIN_BUILDING_EAVE_CLEARANCE_M;
  const grid = computeMetricFacadeGrid(
    input.wallLengthM,
    safeEave - safePlinth,
    input.bayWidthTargetM,
    input.storeyHeightTargetM
  );
  const clampedU = Number.isFinite(input.uFrac)
    ? Math.min(0.999999, Math.max(0, input.uFrac))
    : 0;
  const yM = Number.isFinite(input.heightAboveBaseM) ? input.heightAboveBaseM : 0;
  const inPlinth = yM < safePlinth;
  const vFrac = inPlinth
    ? 0
    : Math.min(0.999999, Math.max(0, (yM - safePlinth) / Math.max(0.5, safeEave - safePlinth)));

  const bayCoord = clampedU * grid.bayCount;
  const storeyCoord = vFrac * grid.storeyCount;
  const bayIndex = Math.min(grid.bayCount - 1, Math.max(0, Math.floor(bayCoord)));
  const storeyIndex = Math.min(grid.storeyCount - 1, Math.max(0, Math.floor(storeyCoord)));
  return {
    inPlinth,
    bayCount: grid.bayCount,
    storeyCount: grid.storeyCount,
    bayWidthM: grid.bayWidthM,
    storeyHeightM: grid.storeyHeightM,
    bayIndex,
    storeyIndex,
    bayUvX: bayCoord - bayIndex,
    storeyUvY: storeyCoord - storeyIndex,
  };
}

export interface ApplyMetricFacadeShaderOptions {
  archKind: UrbanArchetypeId;
  /** Shared `0.0` / `1.0` uniform toggling Pass 2 metric facades vs. legacy stretched canvas atlas. */
  enabledUniform: { value: number };
  cacheKey?: string;
}

const METRIC_FACADE_GLSL = /* glsl */ `
float mfHash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float mfHash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

float mfNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = mfHash12(i);
  float b = mfHash12(i + vec2(1.0, 0.0));
  float c = mfHash12(i + vec2(0.0, 1.0));
  float d = mfHash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float mfFbm2(vec2 p) {
  float v = mfNoise2(p) * 0.65;
  v += mfNoise2(p * 2.13 + vec2(17.1, 31.7)) * 0.35;
  return v;
}

vec3 evaluateMetricFacade(
  vec3 wallBaseRgb,
  vec4 bldgMetrics,
  float bldgSeed,
  vec3 localPos,
  vec3 localNorm,
  float eaveFrac,
  float bayTargetM,
  float storeyTargetM,
  float styleId
) {
  float widthM = max(1.5, bldgMetrics.x);
  float depthM = max(1.5, bldgMetrics.y);
  float totalH = max(1.5, bldgMetrics.z);
  float plinthH = max(0.0, bldgMetrics.w);
  float eaveH = max(plinthH + 2.5, totalH * eaveFrac);
  float yM = localPos.y * totalH;

  // Subtle ground-contact AO darkening near the lowest foundation edge
  float groundContactAo = mix(0.72, 1.0, smoothstep(0.0, 1.25, max(0.0, yM)));

  float absNx = abs(localNorm.x);
  float absNy = abs(localNorm.y);
  float absNz = abs(localNorm.z);

  float wallLenM = absNz >= absNx ? widthM : depthM;
  float rawU = absNz >= absNx
    ? (localNorm.z >= 0.0 ? localPos.x : -localPos.x) + 0.5
    : (localNorm.x >= 0.0 ? -localPos.z : localPos.z) + 0.5;
  float uFrac = clamp(rawU, 0.0, 0.9999);
  float faceId = absNz >= absNx
    ? (localNorm.z >= 0.0 ? 0.0 : 2.0)
    : (localNorm.x >= 0.0 ? 1.0 : 3.0);
  float wallX = uFrac * wallLenM;
  float seedMod = fract(bldgSeed * 0.173) * 61.0;
  vec2 seedOff = vec2(seedMod + faceId * 13.7, seedMod * 0.71 + faceId * 5.3);

  float wallDeriv = max(fwidth(wallX), fwidth(yM));
  float fineTexVis = 1.0 - smoothstep(0.09, 0.36, wallDeriv);
  float medTexVis = 1.0 - smoothstep(0.35, 1.25, wallDeriv);

  // Horizontal cornice / podium ledges or end-gable apex triangles above the eave line
  if (absNy > 0.72 || yM > eaveH + 0.04) {
    float gPatina = mfFbm2(vec2(wallX * 0.45, yM * 0.45) + seedOff);
    float gGrit = mfNoise2(vec2(wallX * 3.6, yM * 3.6) + seedOff);
    float courseBand = 0.95 + 0.05 * sin(yM * 14.0);
    vec3 apexRgb = wallBaseRgb * courseBand * mix(1.0, 0.88 + 0.22 * gPatina, 0.65 * medTexVis);
    apexRgb *= mix(1.0, 0.93 + 0.14 * gGrit, fineTexVis);
    float ridgeShade = mix(0.86, 1.0, 1.0 - smoothstep(eaveH, totalH + 0.2, yM) * 0.55);
    return apexRgb * ridgeShade * (absNy > 0.72 ? 0.86 : 0.96);
  }

  // Below plinthHeight: staggered rough stone/concrete foundation with moss/damp darkening
  if (yM < plinthH) {
    vec3 stoneTint = mix(wallBaseRgb * 0.50, vec3(0.26, 0.27, 0.28), 0.52);
    float rowH = 0.38;
    float rowIdx = floor(yM / rowH);
    float rowF = fract(yM / rowH);
    float blockW = 0.72;
    float blockCoord = (wallX + mod(rowIdx, 2.0) * blockW * 0.5) / blockW;
    float blockIdx = floor(blockCoord);
    float blockF = fract(blockCoord);
    float hJoint = smoothstep(0.06, 0.14, min(rowF, 1.0 - rowF));
    float vJoint = smoothstep(0.05, 0.12, min(blockF, 1.0 - blockF));
    float mortarMask = mix(1.0, hJoint * vJoint, fineTexVis);
    float blockVar = mfHash12(vec2(blockIdx + seedOff.x, rowIdx + seedOff.y));
    float stoneGrain = mfNoise2(vec2(wallX * 4.2, yM * 4.2) + seedOff);
    float dampNoise = mfFbm2(vec2(wallX * 0.7, yM * 0.8) + seedOff);
    float dampBand = (1.0 - smoothstep(0.0, 0.85, yM)) * (0.45 + 0.55 * dampNoise);
    float sillCap = smoothstep(plinthH - 0.16, plinthH - 0.03, yM);

    vec3 plinthCol = stoneTint * mix(0.84, 1.12, blockVar);
    plinthCol *= mix(0.68, 1.0, 1.0 - mortarMask);
    plinthCol *= mix(1.0, 0.90 + 0.20 * stoneGrain, fineTexVis);
    // Subtle moss/damp green-slate tint at the base of sloped stone walls
    plinthCol = mix(plinthCol, vec3(0.18, 0.21, 0.17), clamp(dampBand * 0.42 * medTexVis, 0.0, 0.42));
    plinthCol = mix(plinthCol, mix(wallBaseRgb * 0.68, vec3(0.45, 0.44, 0.42), 0.35), sillCap * 0.68);
    return plinthCol * groundContactAo;
  }

  float storeySpanH = max(2.5, eaveH - plinthH);
  float vFrac = clamp((yM - plinthH) / storeySpanH, 0.0, 0.9999);

  float bayCount = max(1.0, floor(wallLenM / max(0.5, bayTargetM) + 0.5));
  float storeyCount = max(1.0, floor(storeySpanH / max(0.5, storeyTargetM) + 0.5));

  float bayCoord = uFrac * bayCount;
  float storeyCoord = vFrac * storeyCount;
  float bayIdx = floor(bayCoord);
  float storeyIdx = floor(storeyCoord);
  vec2 cell = vec2(fract(bayCoord), fract(storeyCoord));

  // Screen-space derivative filter fades fine mullions/panes/grain smoothly at distance (zero shimmer)
  float cellFootprint = max(fwidth(bayCoord), fwidth(storeyCoord));
  float detailVis = 1.0 - smoothstep(0.22, 0.68, cellFootprint);
  float grainVis = detailVis * medTexVis;

  float isTower = step(3.5, styleId);
  float isCommercial = step(2.5, styleId) * (1.0 - isTower);
  float isHaussmann = step(1.5, styleId) * (1.0 - step(2.5, styleId));
  float isTraditional = (1.0 - isTower) * (1.0 - isCommercial);
  float isGroundFloor = (1.0 - step(0.5, storeyIdx)) * step(1.5, storeyCount);

  // Metric-scale plaster/stucco/masonry weathering (medium patina mottling + fine grit)
  float patina = mfFbm2(vec2(wallX * 0.42, yM * 0.42) + seedOff);
  float stuccoGrit = mfNoise2(vec2(wallX * 3.8, yM * 3.8) + seedOff);
  vec3 masonryRgb = wallBaseRgb;
  masonryRgb *= mix(1.0, 0.88 + 0.22 * patina, 0.85 * medTexVis);
  masonryRgb *= mix(1.0, 0.92 + 0.16 * stuccoGrit, 0.72 * fineTexVis * detailVis);

  // Brick running-bond courses on warm/terracotta traditional walls vs dressed stone joints on pale walls
  float isBrick = isTraditional * smoothstep(0.06, 0.12, wallBaseRgb.r - wallBaseRgb.b);
  if (isTraditional > 0.5 && fineTexVis > 0.01) {
    if (isBrick > 0.05) {
      float bRowH = 0.095;
      float bColW = 0.24;
      float bRowIdx = floor((yM - plinthH) / bRowH);
      float bRowF = fract((yM - plinthH) / bRowH);
      float bColCoord = (wallX + mod(bRowIdx, 2.0) * bColW * 0.5) / bColW;
      float bColIdx = floor(bColCoord);
      float bColF = fract(bColCoord);
      float bMortar = (1.0 - smoothstep(0.0, 0.14, min(bRowF, 1.0 - bRowF))) +
                      (1.0 - smoothstep(0.0, 0.09, min(bColF, 1.0 - bColF)));
      float bJitter = mfHash12(vec2(bColIdx + seedOff.x, bRowIdx + seedOff.y));
      vec3 brickRgb = masonryRgb * mix(0.84, 1.15, bJitter);
      vec3 mortarRgb = mix(wallBaseRgb * 0.72, vec3(0.56, 0.54, 0.50), 0.58);
      brickRgb = mix(brickRgb, mortarRgb, clamp(bMortar, 0.0, 1.0) * 0.55);
      masonryRgb = mix(masonryRgb, brickRgb, isBrick * fineTexVis * detailVis);
    } else {
      // Dressed limestone / weathered stucco courses on pale plaster facades
      float sRowH = 0.48;
      float sRowIdx = floor((yM - plinthH) / sRowH);
      float sRowF = fract((yM - plinthH) / sRowH);
      float sJointH = 1.0 - smoothstep(0.0, 0.06, min(sRowF, 1.0 - sRowF));
      float sBlockCoord = (wallX + mod(sRowIdx, 2.0) * 0.45) / 0.90;
      float sBlockF = fract(sBlockCoord);
      float sJointV = 1.0 - smoothstep(0.0, 0.035, min(sBlockF, 1.0 - sBlockF));
      float sShade = 0.96 + 0.06 * mfHash12(vec2(floor(sBlockCoord) + seedOff.x, sRowIdx + seedOff.y));
      float sJoint = clamp(sJointH * 0.75 + sJointV * 0.45, 0.0, 1.0);
      masonryRgb *= mix(1.0, sShade * (1.0 - sJoint * 0.14), fineTexVis * detailVis);
    }
  } else {
    // Subtle precast panel / ashlar courses on commercial & tower cladding
    float ashlar = 0.965 + 0.035 * sin((yM - plinthH) * 16.0);
    masonryRgb *= ashlar;
  }

  // Slight vertical rain/soot drip streaks under the roof eave cornice (top 0.75m below eaveH)
  float eaveProx = 1.0 - smoothstep(0.0, 0.75, max(0.0, eaveH - yM));
  float eaveStreak = mfNoise2(vec2(wallX * 2.6, yM * 0.35) + seedOff + vec2(3.1, 9.7));
  float eaveGrime = eaveProx * (0.45 + 0.55 * eaveStreak) * 0.24 * medTexVis;
  masonryRgb *= (1.0 - eaveGrime);

  // Uneven dirt/splash-back mottling rising 0.0 - 1.1m above plinthH
  float splashNoise = mfFbm2(vec2(wallX * 1.1, yM * 1.4) + seedOff + vec2(11.3, 4.9));
  float splashBand = (1.0 - smoothstep(0.0, 1.1, max(0.0, yM - plinthH))) *
                     (0.35 + 0.65 * splashNoise);
  masonryRgb = mix(masonryRgb, masonryRgb * vec3(0.68, 0.66, 0.61), clamp(splashBand * 0.42 * medTexVis, 0.0, 0.42));

  if (isGroundFloor > 0.5 && styleId >= 0.5) {
    // Slightly darker rusticated ground-floor band on town & urban buildings
    masonryRgb *= 0.86;
  }

  // Window / shopfront aperture bounds per architectural style
  float winHalfW = mix(0.23, 0.37, max(isCommercial, isTower));
  float winBot = mix(0.20, 0.28, max(isCommercial, isTower));
  float winTop = mix(0.78, 0.86, max(isHaussmann, isTower));
  if (isGroundFloor > 0.5 && (styleId >= 1.5 || (styleId >= 0.5 && wallLenM >= 10.5))) {
    winHalfW = max(winHalfW, 0.31);
    winBot = 0.04;
    winTop = 0.82;
  }

  float aaX = clamp(fwidth(bayCoord) * 1.15, 0.012, 0.16);
  float aaY = clamp(fwidth(storeyCoord) * 1.15, 0.012, 0.16);
  float inX = 1.0 - smoothstep(winHalfW - aaX, winHalfW + aaX, abs(cell.x - 0.5));
  float inY = smoothstep(winBot - aaY, winBot + aaY, cell.y) *
              (1.0 - smoothstep(winTop - aaY, winTop + aaY, cell.y));
  float winMask = inX * inY;

  // Stone sill bar, drop-shadow, and subtle downward rain-runoff streaks below each window
  if (isTower < 0.5) {
    float sillWidth = winHalfW + 0.035;
    float inSillX = 1.0 - smoothstep(sillWidth - aaX, sillWidth + aaX, abs(cell.x - 0.5));
    float sillBar = inSillX *
                    smoothstep(winBot - 0.055 - aaY, winBot - 0.042, cell.y) *
                    (1.0 - smoothstep(winBot - 0.008, winBot + aaY, cell.y));
    vec3 sillCol = mix(wallBaseRgb * 0.88, vec3(0.74, 0.72, 0.67), 0.52) * (0.94 + 0.12 * stuccoGrit);
    masonryRgb = mix(masonryRgb, sillCol, sillBar * detailVis * (1.0 - isGroundFloor * 0.65));

    float belowSill = (1.0 - smoothstep(0.0, 0.18, max(0.0, winBot - 0.04 - cell.y))) *
                      step(cell.y, winBot - 0.035);
    float edgeRunoff = 0.55 + 0.45 * smoothstep(winHalfW * 0.3, winHalfW, abs(cell.x - 0.5));
    float runoffNoise = 0.55 + 0.45 * mfNoise2(vec2(wallX * 5.2, storeyIdx * 3.1) + seedOff);
    float sillDropAo = (1.0 - smoothstep(0.0, 0.05, max(0.0, winBot - 0.045 - cell.y))) *
                       step(cell.y, winBot - 0.042) * inSillX * 0.24;
    float stain = (belowSill * inSillX * edgeRunoff * runoffNoise * 0.18 + sillDropAo) *
                  grainVis * (1.0 - isGroundFloor * 0.7);
    masonryRgb *= (1.0 - clamp(stain, 0.0, 0.34));
  }

  // Deterministic per-(building, face, bay, storey) variation hash
  float seedBase = floor(bldgSeed) + faceId * 137.0;
  float h1 = mfHash13(vec3(seedBase, bayIdx * 1.7 + 3.0, storeyIdx * 2.3 + 7.0));
  float h2 = mfHash13(vec3(seedBase + 19.0, bayIdx * 3.1 + 11.0, storeyIdx * 1.3 + 5.0));

  // Glass interior states: dark slate, cool sky reflection, warm indoor glow, or closed blinds/shutters
  float isWarmLit = step(0.86, h1);
  float isShuttered = (1.0 - isTower) * (1.0 - isCommercial) * (1.0 - isGroundFloor) * step(h1, 0.16);

  vec3 darkGlass = mix(vec3(0.11, 0.15, 0.21), vec3(0.17, 0.25, 0.34), h2);
  float skyReflect = smoothstep(winBot, winTop, cell.y) * (0.28 + 0.34 * h2);
  vec3 coolGlass = mix(darkGlass, vec3(0.46, 0.58, 0.71), skyReflect);
  vec3 warmGlass = mix(vec3(0.82, 0.69, 0.42), vec3(0.93, 0.81, 0.54), h2);
  vec3 shutterCol = mix(wallBaseRgb * 0.50, vec3(0.22, 0.26, 0.30), 0.56);

  vec3 paneRgb = mix(coolGlass, warmGlass, isWarmLit);
  paneRgb = mix(paneRgb, shutterCol, isShuttered);

  // Subtle recessed top/side shadow inside the window aperture so panes sit behind the wall plane
  float recessTop = smoothstep(winTop - 0.10, winTop, cell.y);
  float recessSide = smoothstep(winHalfW - 0.055, winHalfW, abs(cell.x - 0.5));
  float recessAo = 1.0 - clamp(recessTop * 0.38 + recessSide * 0.26, 0.0, 0.48);
  paneRgb *= recessAo;

  // Entrance door on ground-floor bay 1 of low/mid-rise townhouses & cottages
  if (isGroundFloor > 0.5 && isTower < 0.5 && isCommercial < 0.5 && abs(bayIdx - min(1.0, bayCount - 1.0)) < 0.25 && faceId < 1.5) {
    vec3 doorRgb = mix(vec3(0.21, 0.15, 0.12), warmGlass * 0.72, step(0.62, cell.y) * 0.35);
    paneRgb = doorRgb * mix(0.88, 1.0, recessAo);
  }

  // Crisp window mullions & stone sill/lintel accent on traditional facades
  if (isTower < 0.5 && isCommercial < 0.5 && isShuttered < 0.5) {
    float mullionV = 1.0 - smoothstep(0.012, 0.012 + aaX, abs(cell.x - 0.5));
    float mullionH = 1.0 - smoothstep(0.014, 0.014 + aaY, abs(cell.y - mix(winBot, winTop, 0.54)));
    float mullion = max(mullionV, mullionH) * (1.0 - isGroundFloor * 0.6);
    paneRgb = mix(paneRgb, mix(wallBaseRgb * 0.90, vec3(0.82, 0.80, 0.76), 0.5), mullion * 0.65);
  }

  // Flanking shutter slats outside window frame on Haussmann & townhouse facades
  if ((isHaussmann > 0.5 || abs(styleId - 1.0) < 0.25) && isGroundFloor < 0.5) {
    float flankX = smoothstep(winHalfW, winHalfW + 0.02, abs(cell.x - 0.5)) *
                   (1.0 - smoothstep(winHalfW + 0.075, winHalfW + 0.095, abs(cell.x - 0.5)));
    float slat = 0.88 + 0.12 * sin(cell.y * 120.0);
    masonryRgb = mix(masonryRgb, shutterCol * slat, flankX * inY * 0.58 * detailVis);
  }

  // Subtle floor stringcourse / balcony shadow line on Haussmann & commercial facades
  if (isHaussmann > 0.5 || isCommercial > 0.5 || isTower > 0.5) {
    float slabBand = 1.0 - smoothstep(0.0, 0.055 + aaY, cell.y);
    masonryRgb *= mix(1.0, 0.82, slabBand * detailVis);
  }

  float groundFloorAo = mix(0.85, 1.0, smoothstep(0.0, 1.45, yM - plinthH));
  vec3 finalRgb = mix(masonryRgb, paneRgb, winMask * detailVis) * groundFloorAo * groundContactAo;
  return finalRgb;
}
`;

/**
 * Chains metric-scaled bay/storey UVs, sloped foundation plinth shading, and per-window variation
 * onto a `MeshLambertMaterial` while preserving legacy canvas-atlas behavior when `enabledUniform` is `0`.
 */
export function applyMetricFacadeShader<T extends THREE.Material>(
  material: T,
  options: ApplyMetricFacadeShaderOptions
): T {
  const { archKind, enabledUniform, cacheKey = archKind } = options;
  const metrics = getArchetypeFacadeMetrics(archKind);

  const prevOnBeforeCompile =
    material.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile
      ? material.onBeforeCompile
      : null;
  const prevCacheKey =
    typeof material.customProgramCacheKey === 'function'
      ? material.customProgramCacheKey.bind(material)
      : null;

  material.onBeforeCompile = (shader, renderer) => {
    if (prevOnBeforeCompile) {
      prevOnBeforeCompile.call(material, shader, renderer);
    }

    shader.uniforms.uFacadeV2Enabled = enabledUniform;
    shader.uniforms.uFacadeEaveFrac = { value: metrics.eaveFrac };
    shader.uniforms.uFacadeBayTargetM = { value: metrics.bayWidthTargetM };
    shader.uniforms.uFacadeStoreyTargetM = { value: metrics.storeyHeightTargetM };
    shader.uniforms.uFacadeStyleId = { value: metrics.styleId };

    shader.vertexShader =
      `attribute vec4 aBuildingMetrics;\n` +
      `attribute float aBuildingSeed;\n` +
      `varying vec4 vBldgMetrics;\n` +
      `varying float vBldgSeed;\n` +
      `varying vec3 vBldgLocalPos;\n` +
      `varying vec3 vBldgLocalNorm;\n` +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vBldgMetrics = aBuildingMetrics;
        vBldgSeed = aBuildingSeed;
        vBldgLocalPos = position;
        vBldgLocalNorm = normal;`
      );

    shader.fragmentShader =
      `uniform float uFacadeV2Enabled;\n` +
      `uniform float uFacadeEaveFrac;\n` +
      `uniform float uFacadeBayTargetM;\n` +
      `uniform float uFacadeStoreyTargetM;\n` +
      `uniform float uFacadeStyleId;\n` +
      `varying vec4 vBldgMetrics;\n` +
      `varying float vBldgSeed;\n` +
      `varying vec3 vBldgLocalPos;\n` +
      `varying vec3 vBldgLocalNorm;\n` +
      METRIC_FACADE_GLSL +
      shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          `if (uFacadeV2Enabled < 0.5) {
            #include <map_fragment>
          }`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          if (uFacadeV2Enabled >= 0.5 && vBldgMetrics.z > 0.1) {
            diffuseColor.rgb = evaluateMetricFacade(
              diffuseColor.rgb,
              vBldgMetrics,
              vBldgSeed,
              vBldgLocalPos,
              vBldgLocalNorm,
              uFacadeEaveFrac,
              uFacadeBayTargetM,
              uFacadeStoreyTargetM,
              uFacadeStyleId
            );
          }`
        );
  };

  const suffix = `mf-v2-${cacheKey}`;
  material.customProgramCacheKey = () => {
    const base = prevCacheKey ? prevCacheKey() : '';
    return base ? `${base}|${suffix}` : suffix;
  };

  return material;
}
