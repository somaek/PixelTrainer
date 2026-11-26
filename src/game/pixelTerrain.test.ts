import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeHorizonLayout,
  computeSlopeShearTransform,
  getGroundPalette,
  pixelHash,
  type RoadSurfaceType,
} from './pixelTerrain.ts';
import type { RouteTheme } from './types.ts';

const ALL_THEMES: RouteTheme[] = [
  'classic',
  'alpine',
  'coastal',
  'roubaix',
  'ardennes',
  'strade',
  'kyushu',
  'gyeongnam',
  'croatia',
  'poyang',
  'poland',
  'france',
];

const ALL_SURFACES: RoadSurfaceType[] = ['tarmac', 'cobbles', 'sterrato'];

describe('pixelTerrain horizon layout', () => {
  it('keeps baseRoadY at 0.62*height and prevents midground clipping across viewports and zooms', () => {
    const heights = [480, 540, 620, 720, 900];
    const zooms = [0.75, 1.0, 1.35];

    for (const h of heights) {
      for (const z of zooms) {
        const layout = computeHorizonLayout(h, z);
        assert.equal(layout.baseRoadY, h * 0.62);
        assert.ok(layout.roadThickness > 0);
        assert.ok(layout.flatRoadTopY < layout.baseRoadY);
        assert.ok(layout.flatRoadBottomY > layout.baseRoadY);
        assert.ok(layout.upperVergeHeight >= 20 && layout.upperVergeHeight <= 40);

        const overlap = layout.midBottomY - layout.flatVergeTopY;
        assert.ok(
          overlap >= 8 && overlap <= 30,
          `Expected modest midground overlap (8..30px) at h=${h}, z=${z}, got ${overlap}`
        );

        assert.ok(layout.farBottomY < layout.flatVergeTopY);
        assert.ok(layout.horizonApronY <= layout.midBottomY);
      }
    }
  });
});

describe('pixelTerrain slope shear transform', () => {
  const inverseMap = (
    m: ReturnType<typeof computeSlopeShearTransform>,
    x: number,
    y: number
  ) => {
    // Since a=1, c=0, d=1: x = u + e => u = x - e; y = b*u + v + f => v = y - b*u - f
    const u = x - m.e;
    const v = y - m.b * u - m.f;
    return { u, v };
  };

  it('locks v=0 strictly along climbed, descended, and flat road edges with zero seam across crests', () => {
    const scrollPx = 1234.5;
    const tileW = 128;

    // Uphill segment (x: 100 -> 160, y: 340 -> 319, slope = -0.35)
    const mClimb = computeSlopeShearTransform(100, 340, 160, 319, scrollPx, tileW);
    assert.ok(Math.abs(mClimb.b - -0.35) < 1e-9);
    const pStart = inverseMap(mClimb, 100, 340);
    const pMid = inverseMap(mClimb, 130, 329.5);
    const pCrestLeft = inverseMap(mClimb, 160, 319);
    assert.ok(Math.abs(pStart.v) < 1e-9);
    assert.ok(Math.abs(pMid.v) < 1e-9);
    assert.ok(Math.abs(pCrestLeft.v) < 1e-9);

    // Adjacent downhill segment starting at exact crest (x: 160 -> 220, y: 319 -> 343, slope = +0.4)
    const mDesc = computeSlopeShearTransform(160, 319, 220, 343, scrollPx, tileW);
    const pCrestRight = inverseMap(mDesc, 160, 319);
    const pEnd = inverseMap(mDesc, 220, 343);
    assert.ok(Math.abs(pCrestRight.v) < 1e-9);
    assert.ok(Math.abs(pEnd.v) < 1e-9);

    // C0 continuity at crest boundary x=160 for any depth y=319 + depth
    for (const depth of [0, 12, 26, 52]) {
      const left = inverseMap(mClimb, 160, 319 + depth);
      const right = inverseMap(mDesc, 160, 319 + depth);
      assert.ok(Math.abs(left.u - right.u) < 1e-9);
      assert.ok(Math.abs(left.v - right.v) < 1e-9);
    }
  });

  it('advances fixed tile features strictly along the incline vector as scrollPx increases', () => {
    const tileW = 128;
    const slope = -0.3; // climbing road: moving left (-dx) moves down (+0.3*dx)
    const m1 = computeSlopeShearTransform(100, 300, 200, 300 + slope * 100, 50, tileW);
    const m2 = computeSlopeShearTransform(100, 300, 200, 300 + slope * 100, 60, tileW);

    // Track a fixed tile texel (u=200, v=15) across +10px scroll
    const x1 = m1.a * 200 + m1.c * 15 + m1.e;
    const y1 = m1.b * 200 + m1.d * 15 + m1.f;
    const x2 = m2.a * 200 + m2.c * 15 + m2.e;
    const y2 = m2.b * 200 + m2.d * 15 + m2.f;

    assert.ok(Math.abs(x2 - x1 - -10) < 1e-9);
    assert.ok(Math.abs(y2 - y1 - -10 * slope) < 1e-9);
  });
});

describe('pixelTerrain ground palettes and deterministic hashing', () => {
  it('provides complete valid palettes for all 12 route themes and all 3 road surfaces', () => {
    for (const theme of ALL_THEMES) {
      for (const surface of ALL_SURFACES) {
        const p = getGroundPalette(theme, surface);
        assert.ok(p.mistRgba.startsWith('rgba('), `mistRgba invalid for ${theme}/${surface}`);
        for (const [key, val] of Object.entries(p)) {
          if (key === 'mistRgba') continue;
          assert.match(val, /^#[0-9a-fA-F]{6}$/, `${theme}/${surface}.${key} should be 6-digit hex`);
        }
      }
    }
  });

  it('produces deterministic [0, 1] values from pixelHash', () => {
    for (let x = -20; x <= 20; x += 5) {
      for (let y = 0; y <= 15; y += 3) {
        const a = pixelHash(x, y, 42);
        const b = pixelHash(x, y, 42);
        assert.equal(a, b);
        assert.ok(a >= 0 && a <= 1);
      }
    }
  });
});
