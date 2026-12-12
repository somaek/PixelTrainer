/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { SceneryBiomeId } from '../types.ts';
import type { Render3DStylePreset } from './roadMeshBuilder.ts';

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
  stylePreset: Render3DStylePreset,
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
  const isN64 = stylePreset === 'n64';
  tex.magFilter = isN64 ? THREE.NearestFilter : THREE.LinearFilter;
  tex.minFilter = isN64 ? THREE.NearestMipmapNearestFilter : THREE.LinearMipmapLinearFilter;
  tex.anisotropy = isN64 ? 1 : Math.max(1, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds paired unit-scale (1x1x1, bottom-center pivoted with -0.06 unit buried foundation skirt)
 * composite geometries for each urban architectural archetype.
 */
export function buildUrbanArchetypeGeometries(
  kind: 'haussmann' | 'townhouse' | 'commercial' | 'tower' | 'towerBroad'
): {
  wall: THREE.BufferGeometry;
  roof: THREE.BufferGeometry;
} {
  if (kind === 'haussmann') {
    // Primary stone body (y = -0.06..0.78) + protruding cornice trim + ground stone plinth
    const body = new THREE.BoxGeometry(1.0, 0.84, 1.0);
    body.translate(0, 0.36, 0);

    const plinth = new THREE.BoxGeometry(1.03, 0.16, 1.03);
    plinth.translate(0, 0.02, 0);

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
    const body = new THREE.BoxGeometry(1.0, 0.80, 1.0);
    body.translate(0, 0.34, 0);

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
    const podium = new THREE.BoxGeometry(1.04, 0.22, 1.04);
    podium.translate(0, 0.05, 0);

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
    const plinth = new THREE.BoxGeometry(1.03, 0.14, 1.03);
    plinth.translate(0, 0.01, 0);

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
  const podium = new THREE.BoxGeometry(1.02, 0.14, 1.02);
  podium.translate(0, 0.01, 0);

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
