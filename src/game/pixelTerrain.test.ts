import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ATMOSPHERIC_FAR_HAZE_ALPHA,
  ATMOSPHERIC_MID_HAZE_ALPHA,
  computeHorizonLayout,
  computeHorizonSeamBand,
  computeSlopeShearTransform,
  createScrolledPattern,
  drawContouredVergeHorizonRim,
  drawForegroundParallaxPassby,
  drawGroundContactShadow,
  getAtmosphericPerspectiveStyle,
  getGroundPalette,
  pixelHash,
  type RoadSurfaceType,
} from './pixelTerrain.ts';
import {
  getCourseElevationBounds,
  computeTargetElevRatio,
  stepSmoothedElevRatio,
  MIN_COURSE_ELEVATION_RANGE_M,
  getActiveRoute,
} from './track.ts';
import {
  PARALLAX_FAR_SPEED_RATIO,
  PARALLAX_MID_SPEED_RATIO,
  SCENERY_SCROLL_MULTIPLIER,
  computeParallaxLayerScrollPx,
  computeRoadsidePropScreenX,
} from './pixelRenderer.ts';
import type { CourseRoute, RouteTheme } from './types.ts';

const ALL_THEMES: RouteTheme[] = [
  // 13 Scenery Presets
  'alpine',
  'northern-classics',
  'french-countryside',
  'tuscany',
  'mediterranean',
  'arid',
  'desert',
  'east-asia',
  'nordic',
  'city',
  'alpine-foothills',
  'front-range',
  'ardennes',
  // Legacy / Preserved Roadside Texture IDs
  'classic',
  'coastal',
  'roubaix',
  'strade',
  'kyushu',
  'gyeongnam',
  'croatia',
  'poyang',
  'poland',
  'france',
  'middleeast',
];

const ALL_SURFACES: RoadSurfaceType[] = ['tarmac', 'cobbles', 'sterrato'];

describe('course elevation normalization & smoothed elevRatio', () => {
  it('enforces a 100m minimum elevation range fallback on flat courses so they do not over-react', () => {
    const baseRoute = getActiveRoute();
    const flatRoute: CourseRoute = {
      ...baseRoute,
      id: 'flat-test-route',
      theme: 'roubaix',
      totalDistanceKm: 10,
      gpxProfile: {
        smoothingWindowMeters: 250,
        sampleStepMeters: 50,
        points: [
          { distanceKm: 0, rawElevationM: 40, smoothedElevationM: 40, gradient: 0 },
          { distanceKm: 5, rawElevationM: 55, smoothedElevationM: 55, gradient: 0.003 },
          { distanceKm: 10, rawElevationM: 45, smoothedElevationM: 45, gradient: -0.002 },
        ],
      },
    };

    const bounds = getCourseElevationBounds(flatRoute);
    assert.equal(bounds.minElev, 40);
    assert.equal(bounds.elevSpan, MIN_COURSE_ELEVATION_RANGE_M);
    assert.equal(bounds.maxElev, 140);

    // At 40m (lowest point), ratio is 0.0; at 55m (+15m rise on flat course), ratio is 0.15 (not 1.0!)
    assert.equal(computeTargetElevRatio(40, bounds), 0);
    assert.ok(Math.abs(computeTargetElevRatio(55, bounds) - 0.15) < 1e-6);
  });

  it('normalizes full mountain courses across [minElev, maxElev] to [0.0, 1.0] and lerps smoothly', () => {
    const baseRoute = getActiveRoute();
    const mountainRoute: CourseRoute = {
      ...baseRoute,
      id: 'alpine-test-route',
      theme: 'alpine',
      totalDistanceKm: 20,
      gpxProfile: {
        smoothingWindowMeters: 250,
        sampleStepMeters: 50,
        points: [
          { distanceKm: 0, rawElevationM: 500, smoothedElevationM: 500, gradient: 0 },
          { distanceKm: 10, rawElevationM: 1100, smoothedElevationM: 1100, gradient: 0.06 },
          { distanceKm: 20, rawElevationM: 1700, smoothedElevationM: 1700, gradient: 0.06 },
        ],
      },
    };

    const bounds = getCourseElevationBounds(mountainRoute);
    assert.equal(bounds.minElev, 500);
    assert.equal(bounds.maxElev, 1700);
    assert.equal(computeTargetElevRatio(500, bounds), 0);
    assert.ok(Math.abs(computeTargetElevRatio(1100, bounds) - 0.5) < 1e-6);
    assert.equal(computeTargetElevRatio(1700, bounds), 1);

    // Verify linear interpolation (lerp) smooths spikes and converges cleanly toward target
    let smoothed = 0;
    const step1 = stepSmoothedElevRatio(smoothed, 1.0, 0.1);
    assert.ok(Math.abs(step1 - 0.1) < 1e-6);
    for (let i = 0; i < 80; i++) {
      smoothed = stepSmoothedElevRatio(smoothed, 1.0, 0.1);
    }
    assert.ok(smoothed > 0.99);
  });
});

describe('pixelTerrain horizon layout & vertical elevation parallax', () => {
  it('renders midground at ~550px (~65% viewport height) with 40-60px far shift, 180-220px mid shift, valley-to-summit reveal, and zero road gap', () => {
    const heights = [600, 720, 846, 900];
    const zooms = [0.75, 1.0, 1.35];

    for (const h of heights) {
      for (const z of zooms) {
        const valley = computeHorizonLayout(h, z, 0.0);
        const summit = computeHorizonLayout(h, z, 1.0);

        assert.equal(valley.baseRoadY, h * 0.62);
        assert.equal(summit.baseRoadY, h * 0.62);
        assert.equal(valley.skyShiftY, 0);
        assert.equal(summit.skyShiftY, 0);

        // Midground height is ~65% of viewport height (~550px at h=846, min 520px)
        assert.equal(valley.midRenderHeight, Math.max(520, Math.round(h * 0.65)));
        if (h === 846) {
          assert.equal(valley.midRenderHeight, 550);
        }

        // Far background moves down ~40-60px from valley (0.0) to summit (1.0)
        const farTravel = summit.farBottomY - valley.farBottomY;
        assert.ok(
          farTravel >= 40 && farTravel <= 60,
          `Expected far mountain vertical shift in [40, 60]px at h=${h}, got ${farTravel}`
        );

        // Midground moves down ~180-220px from valley (0.0) to summit (1.0)
        const midTravel = summit.midBottomY - valley.midBottomY;
        assert.ok(
          midTravel >= 180 && midTravel <= 220,
          `Expected midground vertical shift in [180, 220]px at h=${h}, got ${midTravel}`
        );

        // Valley-to-Summit Reveal:
        // In valleys (elevRatio = 0.0), midground top sits above far mountain top to enclose the valley;
        // At summits (elevRatio = 1.0), midground drops ~140-160px more than far mountains to reveal peaks & sky.
        assert.ok(valley.midTopY < valley.farTopY);
        assert.ok(summit.midTopY > summit.farTopY + 80);

        // Zero gap behind road/verge at both valley (0.0) and summit (1.0)
        assert.ok(
          valley.midBottomY >= valley.flatRoadTopY + 36,
          `Expected no gap behind road in valley at h=${h}, midBottomY=${valley.midBottomY}, flatRoadTopY=${valley.flatRoadTopY}`
        );
        assert.ok(summit.midBottomY > valley.midBottomY);
      }
    }
  });

  it('uses 0.05x road speed for Far Background and 0.20x road speed for Midground horizontal parallax', () => {
    assert.equal(PARALLAX_FAR_SPEED_RATIO, 0.05);
    assert.equal(PARALLAX_MID_SPEED_RATIO, 0.20);
    const roadScrollPx = 1000 * 24; // 1000m at 24px/m
    assert.equal(computeParallaxLayerScrollPx(1000, 24, PARALLAX_FAR_SPEED_RATIO), roadScrollPx * 0.05);
    assert.equal(computeParallaxLayerScrollPx(1000, 24, PARALLAX_MID_SPEED_RATIO), roadScrollPx * 0.20);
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
  it('provides complete valid palettes for all presets & themes and keeps roadside textures locked across tarmac, cobbles, and sterrato', () => {
    for (const theme of ALL_THEMES) {
      const tarmacPal = getGroundPalette(theme, 'tarmac');
      const cobblesPal = getGroundPalette(theme, 'cobbles');
      const sterratoPal = getGroundPalette(theme, 'sterrato');

      // Roadside palette must stay 100% locked when road surface changes
      assert.deepEqual(
        cobblesPal,
        tarmacPal,
        `Roadside ground palette should not change when switching from tarmac to cobbles (${theme})`
      );
      assert.deepEqual(
        sterratoPal,
        tarmacPal,
        `Roadside ground palette should not change when switching from tarmac to sterrato (${theme})`
      );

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

describe('atmospheric perspective haze overlays & horizon seam feathering', () => {
  it('provides 0.25 far haze, 0.12 mid wash, and valid horizon fog stops across all 13 themes', () => {
    assert.equal(ATMOSPHERIC_FAR_HAZE_ALPHA, 0.25);
    assert.equal(ATMOSPHERIC_MID_HAZE_ALPHA, 0.12);

    for (const theme of ALL_THEMES) {
      const style = getAtmosphericPerspectiveStyle(theme);
      assert.equal(style.farHazeAlpha, 0.25);
      assert.equal(style.midHazeAlpha, 0.12);
      assert.ok(style.farHazeRgba.startsWith('rgba('), `farHazeRgba invalid for ${theme}`);
      assert.ok(style.midHazeRgba.startsWith('rgba('), `midHazeRgba invalid for ${theme}`);
      assert.ok(style.horizonFogPeakRgba.startsWith('rgba('), `horizonFogPeakRgba invalid for ${theme}`);
      assert.ok(style.horizonFogMidRgba.startsWith('rgba('), `horizonFogMidRgba invalid for ${theme}`);
      assert.ok(style.horizonFogZeroRgba.endsWith(', 0)'), `horizonFogZeroRgba should fade to 0 for ${theme}`);
    }

    // Clear daylight themes use classic sky-blue rgba(135, 206, 235, 0.25 / 0.12)
    for (const clearTheme of ['classic', 'alpine', 'france', 'poland', 'coastal'] as RouteTheme[]) {
      const style = getAtmosphericPerspectiveStyle(clearTheme);
      assert.equal(style.farHazeRgba, 'rgba(135, 206, 235, 0.25)');
      assert.equal(style.midHazeRgba, 'rgba(135, 206, 235, 0.12)');
    }

    // Middle East Desert uses warm sandy desert haze
    const desertAtmo = getAtmosphericPerspectiveStyle('middleeast');
    assert.equal(desertAtmo.farHazeRgba, 'rgba(232, 194, 152, 0.25)');
    assert.equal(desertAtmo.midHazeRgba, 'rgba(232, 194, 152, 0.12)');
  });

  it('anchors the horizon feathering fog band at the Far-to-Midground seam across valley and summit', () => {
    for (const h of [600, 720, 846, 900]) {
      for (const elevRatio of [0.0, 0.5, 1.0]) {
        const horizon = computeHorizonLayout(h, 1.0, elevRatio);
        const band = computeHorizonSeamBand(horizon);

        assert.ok(band.fogTopY >= 0, `fogTopY must be non-negative at h=${h}, elev=${elevRatio}`);
        assert.ok(
          band.fogTopY < band.seamY && band.seamY < band.fogBottomY,
          `expected fogTopY (${band.fogTopY}) < seamY (${band.seamY}) < fogBottomY (${band.fogBottomY})`
        );
        assert.ok(
          band.seamY <= horizon.farBottomY,
          `expected seamY (${band.seamY}) <= farBottomY (${horizon.farBottomY})`
        );
      }

      // Moving from valley (0.0) to summit (1.0) shifts the horizon seam band smoothly downward with the midground
      const valleyBand = computeHorizonSeamBand(computeHorizonLayout(h, 1.0, 0.0));
      const summitBand = computeHorizonSeamBand(computeHorizonLayout(h, 1.0, 1.0));
      assert.ok(
        summitBand.seamY > valleyBand.seamY,
        `expected summit seamY (${summitBand.seamY}) > valley seamY (${valleyBand.seamY}) at h=${h}`
      );
    }
  });
});

describe('continuous sub-pixel roadside scroll & pattern caching at 1x Smart Trainer speed', () => {
  it('advances roadside props and slope-sheared road tiles by exact uniform sub-pixel deltas across 60Hz frames with trainer connected (2.0x multiplier)', () => {
    assert.equal(SCENERY_SCROLL_MULTIPLIER, 2.0);

    const cameraX = 320;
    const pixelsPerMeter = 24;
    const propScrollMeters = 120;
    const riderSpeedMps = 10.7; // ~38.5 km/h non-integer speed
    const dt = 1 / 60;
    const distanceDeltaPerFrame = riderSpeedMps * dt; // ~0.1783333... m/frame
    const sceneryDeltaPerFrame = distanceDeltaPerFrame * SCENERY_SCROLL_MULTIPLIER; // ~0.3566666... m/frame
    const expectedPixelStep = sceneryDeltaPerFrame * pixelsPerMeter; // ~8.56 px/frame (fractional!)

    let distance = 100.0;
    let prevScreenX = computeRoadsidePropScreenX(
      propScrollMeters,
      distance * SCENERY_SCROLL_MULTIPLIER,
      cameraX,
      pixelsPerMeter
    );

    const tileW = 128;
    let prevShear = computeSlopeShearTransform(
      0,
      340,
      64,
      332,
      distance * SCENERY_SCROLL_MULTIPLIER * pixelsPerMeter - cameraX,
      tileW
    );

    for (let frame = 1; frame <= 120; frame++) {
      distance += distanceDeltaPerFrame;
      const sceneryDistance = distance * SCENERY_SCROLL_MULTIPLIER;
      const screenX = computeRoadsidePropScreenX(propScrollMeters, sceneryDistance, cameraX, pixelsPerMeter);

      // Every single 60Hz frame must advance by the exact fractional sub-pixel step (~8.56px) with zero 1px quantization jitter
      const stepPx = prevScreenX - screenX;
      assert.ok(
        Math.abs(stepPx - expectedPixelStep) < 1e-9,
        `Frame ${frame}: expected uniform sub-pixel step ${expectedPixelStep}, got ${stepPx}`
      );
      prevScreenX = screenX;

      const scrollPx = sceneryDistance * pixelsPerMeter - cameraX;
      const shear = computeSlopeShearTransform(0, 340, 64, 332, scrollPx, tileW);
      // Verify sub-pixel translation is preserved (not integer-rounded)
      assert.notEqual(shear.e, Math.round(shear.e));
      prevShear = shear;
    }
    assert.ok(prevShear.a === 1);
  });

  it('reuses cached CanvasPattern instances per tile canvas and preserves sub-pixel coordinates in roadside helpers', () => {
    const fakeTile = { width: 128, height: 64 } as unknown as HTMLCanvasElement;
    let createPatternCalls = 0;
    const fillRectCalls: Array<{ x: number; y: number; w: number; h: number }> = [];
    const translateCalls: Array<{ x: number; y: number }> = [];

    const fakePattern = {
      setTransform() {
        // no-op for headless test
      },
    } as unknown as CanvasPattern;

    const fakeCtx = {
      createPattern(img: CanvasImageSource) {
        if (img === fakeTile) createPatternCalls++;
        return fakePattern;
      },
      save() {},
      restore() {},
      translate(x: number, y: number) {
        translateCalls.push({ x, y });
      },
      transform() {},
      fillRect(x: number, y: number, w: number, h: number) {
        fillRectCalls.push({ x, y, w, h });
      },
      fillStyle: '' as string | CanvasPattern,
    } as unknown as CanvasRenderingContext2D;

    // Call createScrolledPattern multiple times across frames with fractional sub-pixel offsets
    const p1 = createScrolledPattern(fakeCtx, fakeTile, 14.37, 312.64);
    const p2 = createScrolledPattern(fakeCtx, fakeTile, 22.93, 312.64);
    const p3 = createScrolledPattern(fakeCtx, fakeTile, 31.49, 312.64);

    assert.equal(p1, fakePattern);
    assert.equal(p2, fakePattern);
    assert.equal(p3, fakePattern);
    assert.equal(createPatternCalls, 1, 'Expected CanvasPattern to be created once and cached per tile canvas');

    // Verify drawGroundContactShadow, drawContouredVergeHorizonRim, and drawForegroundParallaxPassby preserve sub-pixel coordinates
    fillRectCalls.length = 0;
    drawGroundContactShadow(fakeCtx, 123.45, 310.75, 24, 6);
    assert.ok(
      fillRectCalls.some((c) => Math.abs(c.x - (123.45 - 12)) < 1e-6 && Math.abs(c.y - (310.75 - 2)) < 1e-6),
      'Expected drawGroundContactShadow to preserve sub-pixel x and y coordinates'
    );

    translateCalls.length = 0;
    drawContouredVergeHorizonRim(
      fakeCtx,
      800,
      50.185,
      100.37, // fractional sceneryDistance
      320,
      24,
      (x) => 300.25 + x * 0.01,
      44,
      28,
      'alpine',
      'tarmac'
    );
    assert.ok(
      translateCalls.some((c) => c.x !== Math.round(c.x)),
      'Expected drawContouredVergeHorizonRim to translate to fractional sub-pixel screen X coordinates'
    );

    fillRectCalls.length = 0;
    drawForegroundParallaxPassby(
      fakeCtx,
      800,
      600,
      100.37, // fractional sceneryDistance
      24,
      'alpine',
      'tarmac'
    );
    assert.ok(
      fillRectCalls.some((c) => c.x !== Math.round(c.x)),
      'Expected drawForegroundParallaxPassby to draw at fractional sub-pixel screen X coordinates'
    );
  });
});

