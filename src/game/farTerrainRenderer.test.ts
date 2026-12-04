/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PIXEL_SCALE,
  USE_NATIVE_DPR,
  PRECOMPUTED_VERTEX_STEP_PX,
  VERTICAL_EXAGGERATION,
  HORIZON_Y_RATIO,
  SATELLITE_PALETTE_WEIGHT,
  BIOME_PALETTE_WEIGHT,
  FAR_BAND_SCROLL_RATES,
  FAR_BAND_HAZE_RATIOS,
  GAUSSIAN_5TAP_KERNEL,
  GAUSSIAN_3TAP_LIGHT_KERNEL,
  preSmoothBandElevations,
  shouldApply6KmTreelineCrest,
  selectDistantFarBands,
  computeWindowRegionalSatelliteTint,
  buildBandPolygonPalette,
  quantizeChannel5Bit,
  sampleFarTerrainBandAtDistance,
  computeRidgeScreenY,
  parseHexRgb,
  getOrBuildPrecomputedFarBands,
} from './farTerrainRenderer.ts';
import { computeHorizonLayout } from './pixelTerrain.ts';
import { formatFarLayerToggleToast } from './pixelRenderer.ts';
import { CourseRoute, FarTerrainBand, FarTerrainProfile } from './types.ts';

test('farTerrainRenderer tuning constants match 3-layer 16-bit SNES polygon spec', () => {
  assert.equal(PIXEL_SCALE, 1.0);
  assert.equal(USE_NATIVE_DPR, false);
  assert.equal(PRECOMPUTED_VERTEX_STEP_PX, 4);
  assert.ok(VERTICAL_EXAGGERATION > 0);
  assert.ok(HORIZON_Y_RATIO > 0.2 && HORIZON_Y_RATIO < 0.8);
  assert.equal(SATELLITE_PALETTE_WEIGHT, 0.30);
  assert.equal(BIOME_PALETTE_WEIGHT, 0.70);
  assert.deepEqual([...FAR_BAND_SCROLL_RATES], [0.06, 0.12, 0.22]);
  assert.deepEqual([...FAR_BAND_HAZE_RATIOS], [0.55, 0.35, 0.18]);
  assert.deepEqual([...GAUSSIAN_5TAP_KERNEL], [0.1, 0.2, 0.4, 0.2, 0.1]);
  assert.deepEqual([...GAUSSIAN_3TAP_LIGHT_KERNEL], [0.15, 0.70, 0.15]);
});

test('preSmoothBandElevations smooths spiky peaks with 5-tap Gaussian on 6km/14km and 3-tap on 28km while keeping water strictly locked', () => {
  const rawBand: FarTerrainBand = {
    offsetKm: 6,
    elevationsM: [0, 0, 500, 950, 500, 720, 720],
    colors: ['#1a4b70', '#1a4b70', '#486848', '#587858', '#486848', '#507050', '#507050'],
    isWater: [true, true, false, false, false, false, false],
  };

  const smoothed28Km = preSmoothBandElevations({ ...rawBand, offsetKm: 28 }, 0);
  const smoothed6Km = preSmoothBandElevations(rawBand, 2);

  // Water samples remain strictly locked to 0m
  assert.equal(smoothed28Km.elevationsM[0], 0);
  assert.equal(smoothed28Km.elevationsM[1], 0);
  assert.equal(smoothed6Km.elevationsM[0], 0);
  assert.equal(smoothed6Km.elevationsM[1], 0);

  // 28 km (1 light pass) retains more summit height at index 3 than 6 km (2 passes of 5-tap Gaussian)
  assert.ok(smoothed28Km.elevationsM[3] < 950 && smoothed28Km.elevationsM[3] > 800);
  assert.ok(smoothed6Km.elevationsM[3] < smoothed28Km.elevationsM[3]);
});

test('selectDistantFarBands keeps only the 3 farthest bands (28 km, 14 km, 6 km) and omits 2.5 km', () => {
  const fourBands: FarTerrainBand[] = [
    { offsetKm: 28, elevationsM: [1800], colors: ['#708090'], isWater: [false] },
    { offsetKm: 14, elevationsM: [1400], colors: ['#607080'], isWater: [false] },
    { offsetKm: 6, elevationsM: [900], colors: ['#506858'], isWater: [false] },
    { offsetKm: 2.5, elevationsM: [450], colors: ['#486048'], isWater: [false] },
  ];

  const distant = selectDistantFarBands(fourBands);
  assert.equal(distant.length, 3);
  assert.deepEqual(
    distant.map((b) => b.offsetKm),
    [28, 14, 6]
  );
});

test('sampleFarTerrainBandAtDistance smoothly interpolates elevation with Catmull-Rom spline and deterministic shoulder curve', () => {
  const band: FarTerrainBand = {
    offsetKm: 14,
    elevationsM: [400, 500, 900, 700, 600],
    colors: ['#306030', '#406838', '#708060', '#506048', '#405040'],
    isWater: [false, false, false, false, false],
  };

  const at250 = sampleFarTerrainBandAtDistance(band, 250, 250, false);
  const at375 = sampleFarTerrainBandAtDistance(band, 250, 375, false);
  const at500 = sampleFarTerrainBandAtDistance(band, 250, 500, false);

  assert.equal(at250.elevationM, 500);
  assert.equal(at500.elevationM, 900);
  assert.ok(
    at375.elevationM > 650 && at375.elevationM < 760,
    `Catmull-Rom midpoint (${at375.elevationM}) should smoothly bridge 500m and 900m`
  );
  assert.ok(at375.slopeDeltaM > 0, 'rising left-to-right slope should be positive');

  // Deterministic alpine shoulder undulation produces identical value across repeated calls
  const cragA = sampleFarTerrainBandAtDistance(band, 250, 333, true);
  const cragB = sampleFarTerrainBandAtDistance(band, 250, 333, true);
  assert.equal(cragA.elevationM, cragB.elevationM);
});

test('computeWindowRegionalSatelliteTint and buildBandPolygonPalette blend 30% satellite + 70% biome with softened 28km facet contrast', () => {
  const band: FarTerrainBand = {
    offsetKm: 14,
    elevationsM: [800, 950, 1100, 900],
    colors: ['#8a7854', '#94825c', '#9c8862', '#8e7c58'],
    isWater: [false, false, false, false],
  };

  const { avgRgb } = computeWindowRegionalSatelliteTint(band, 250, 0, 750);
  assert.ok(avgRgb.r > avgRgb.b, 'Averaged warm regional satellite tint should preserve warm R > B');

  const horizonHex = '#dff2fb';
  const horizonRgb = parseHexRgb(horizonHex);

  const farPal = buildBandPolygonPalette({
    regionalSatelliteRgb: avgRgb,
    biomeTheme: 'alpine',
    skyHorizonColorHex: horizonHex,
    bandIndex: 0, // 28 km (55% haze, softened ~12-15% facet contrast)
  });
  const nearPal = buildBandPolygonPalette({
    regionalSatelliteRgb: avgRgb,
    biomeTheme: 'alpine',
    skyHorizonColorHex: horizonHex,
    bandIndex: 2, // 6 km (18% haze, crisp sculptural contrast)
  });

  // 6 km lit facet tone has crisp sculptural contrast over shadow base
  const nearLitLuma =
    0.299 * nearPal.litFacetRgb.r +
    0.587 * nearPal.litFacetRgb.g +
    0.114 * nearPal.litFacetRgb.b;
  const nearShadowLuma =
    0.299 * nearPal.shadowTopRgb.r +
    0.587 * nearPal.shadowTopRgb.g +
    0.114 * nearPal.shadowTopRgb.b;
  const farLitLuma =
    0.299 * farPal.litFacetRgb.r +
    0.587 * farPal.litFacetRgb.g +
    0.114 * farPal.litFacetRgb.b;
  const farShadowLuma =
    0.299 * farPal.shadowTopRgb.r +
    0.587 * farPal.shadowTopRgb.g +
    0.114 * farPal.shadowTopRgb.b;

  const nearDelta = nearLitLuma - nearShadowLuma;
  const farDelta = farLitLuma - farShadowLuma;

  assert.ok(
    nearDelta > 15,
    `Expected 6km sunlit facet delta (${nearDelta.toFixed(1)}) to have crisp sculptural contrast`
  );
  assert.ok(
    farDelta > 4 && farDelta < nearDelta * 0.65,
    `Expected 28km sunlit facet delta (${farDelta.toFixed(1)}) to be softer than 6km (${nearDelta.toFixed(1)})`
  );

  // 28 km band (55% haze) sits closer to horizon sky color than 6 km band (18% haze)
  const distFar = Math.hypot(
    farPal.shadowTopRgb.r - horizonRgb.r,
    farPal.shadowTopRgb.g - horizonRgb.g,
    farPal.shadowTopRgb.b - horizonRgb.b
  );
  const distNear = Math.hypot(
    nearPal.shadowTopRgb.r - horizonRgb.r,
    nearPal.shadowTopRgb.g - horizonRgb.g,
    nearPal.shadowTopRgb.b - horizonRgb.b
  );
  assert.ok(distFar < distNear, '28km band (55% haze) must blend closer to horizon sky than 6km band (18% haze)');

  // Palette colors are quantized to 5-bit SNES channels
  assert.equal(nearPal.litFacetRgb.r, quantizeChannel5Bit(nearPal.litFacetRgb.r));
  assert.equal(nearPal.shadowTopRgb.g, quantizeChannel5Bit(nearPal.shadowTopRgb.g));
  assert.ok(nearPal.lowerSlopeShadowHex.startsWith('#'));
  assert.ok(nearPal.deepCragShadowHex.startsWith('#'));
  assert.ok(nearPal.litCreaseShadowHex.startsWith('#'));
  assert.ok(nearPal.shadowRibHighlightHex.startsWith('#'));
  assert.ok(nearPal.canopyPocketShadowHex.startsWith('#'));
  assert.ok(nearPal.valleyMistUpperHex.startsWith('#'));
  assert.ok(nearPal.valleyMistLowerHex.startsWith('#'));
  assert.ok(nearPal.snowShadowHex.startsWith('#'));
});

test('computeRidgeScreenY and computeHorizonLayout reveal distant ridges above mid-*.png as you climb', () => {
  const height = 846;
  const valleyHorizon = computeHorizonLayout(height, 1.0, 0.0);
  const summitHorizon = computeHorizonLayout(height, 1.0, 1.0);

  const valleyFarHorizonLogicalY = Math.round(
    (valleyHorizon.farTopY + valleyHorizon.farRenderHeight * 0.62) * PIXEL_SCALE
  );
  const summitFarHorizonLogicalY = Math.round(
    (summitHorizon.farTopY + summitHorizon.farRenderHeight * 0.62) * PIXEL_SCALE
  );

  const valleyMidSkylineLogicalY = Math.round(
    (valleyHorizon.midTopY + valleyHorizon.midRenderHeight * 0.28) * PIXEL_SCALE
  );
  const summitMidSkylineLogicalY = Math.round(
    (summitHorizon.midTopY + summitHorizon.midRenderHeight * 0.28) * PIXEL_SCALE
  );

  const baseElevM = 200;
  const valleyRefElev = baseElevM * 0.85 + 200 * 0.15;
  const summitRefElev = baseElevM * 0.85 + 1400 * 0.15;

  const ridgeTopValleyY = computeRidgeScreenY({
    sampleElevM: 1600,
    riderElevM: valleyRefElev,
    bandHorizonY: valleyFarHorizonLogicalY,
    bandIndex: 1,
    offscreenHeight: Math.ceil(height * PIXEL_SCALE),
    isWater: false,
  });

  const ridgeTopSummitY = computeRidgeScreenY({
    sampleElevM: 1600,
    riderElevM: summitRefElev,
    bandHorizonY: summitFarHorizonLogicalY,
    bandIndex: 1,
    offscreenHeight: Math.ceil(height * PIXEL_SCALE),
    isWater: false,
  });

  const visibleAboveMidAtValley = valleyMidSkylineLogicalY - ridgeTopValleyY;
  const visibleAboveMidAtSummit = summitMidSkylineLogicalY - ridgeTopSummitY;

  assert.ok(
    visibleAboveMidAtSummit > visibleAboveMidAtValley + 40,
    `Expected climbing from valley to summit to reveal significantly more ridge height above mid-*.png (${visibleAboveMidAtValley}px -> ${visibleAboveMidAtSummit}px)`
  );
});

test('formatFarLayerToggleToast reports 3 distant bands vs fallback vs static PNG', () => {
  const routeWith4StoredBands = {
    id: 'test-bands',
    name: 'Alpine Test',
    description: '',
    totalDistanceKm: 10,
    totalAscentMeters: 500,
    maxGradient: 8,
    sectors: [],
    farTerrain: {
      sampleStepM: 250,
      lookSide: 1,
      bands: [
        { offsetKm: 28, elevationsM: [1000], colors: ['#607080'], isWater: [false] },
        { offsetKm: 14, elevationsM: [900], colors: ['#586878'], isWater: [false] },
        { offsetKm: 6, elevationsM: [750], colors: ['#506858'], isWater: [false] },
        { offsetKm: 2.5, elevationsM: [600], colors: ['#486048'], isWater: [false] },
      ],
    },
  } as CourseRoute;

  const routeWithoutBands = {
    ...routeWith4StoredBands,
    farTerrain: undefined,
  } as CourseRoute;

  assert.equal(
    formatFarLayerToggleToast(true, routeWith4StoredBands),
    'Far: Satellite Ridges (3 bands)'
  );
  assert.equal(
    formatFarLayerToggleToast(true, routeWithoutBands),
    'Far: Satellite Ridges (fallback → Static PNG)'
  );
  assert.equal(formatFarLayerToggleToast(false, routeWith4StoredBands), 'Far: Static PNG');
});

test('startOffsetM = -25000 resolves negative distances before KM 0 without flat clamping and mirrors outer ~2 km at array edges', () => {
  const elevationsM = Array.from({ length: 120 }, (_, i) => 500 + (i % 9) * 90 + i * 2);
  const colors = elevationsM.map(() => '#587058');
  const isWater = elevationsM.map(() => false);
  const band: FarTerrainBand = {
    offsetKm: 14,
    elevationsM,
    colors,
    isWater,
  };

  // Sample across negative lead-in world distances (-6000m, -4000m, -2000m, 0m) with startOffsetM = -25000
  const sNeg6k = sampleFarTerrainBandAtDistance(band, 250, -6000, false, -25000);
  const sNeg4k = sampleFarTerrainBandAtDistance(band, 250, -4000, false, -25000);
  const sNeg2k = sampleFarTerrainBandAtDistance(band, 250, -2000, false, -25000);
  const sZero = sampleFarTerrainBandAtDistance(band, 250, 0, false, -25000);

  assert.notEqual(sNeg6k.elevationM, sNeg4k.elevationM);
  assert.notEqual(sNeg4k.elevationM, sNeg2k.elevationM);
  assert.notEqual(sNeg2k.elevationM, sZero.elevationM);
  assert.equal(sZero.elevationM, elevationsM[100]); // (-0 - (-25000)) / 250 = index 100

  // Beyond -25000m (e.g. -25750m and -26500m), outer ~2 km mirroring produces undulating terrain rather than flat clamping
  const sBeyond1 = sampleFarTerrainBandAtDistance(band, 250, -25750, false, -25000);
  const sBeyond2 = sampleFarTerrainBandAtDistance(band, 250, -26500, false, -25000);
  assert.notEqual(sBeyond1.elevationM, elevationsM[0]);
  assert.notEqual(sBeyond1.elevationM, sBeyond2.elevationM);
});

test('shouldApply6KmTreelineCrest enables treeline teeth and canopy pockets on forested biomes below snowline', () => {
  for (const canopyBiome of [
    'east-asia',
    'french-countryside',
    'nordic',
    'northern-classics',
    'tuscany',
    'city',
  ] as const) {
    assert.equal(shouldApply6KmTreelineCrest(canopyBiome, 850, false), true);
    assert.equal(shouldApply6KmTreelineCrest(canopyBiome, 850, true), false);
    assert.equal(shouldApply6KmTreelineCrest(canopyBiome, 2400, false), false);
  }

  // Lower slopes of alpine (< 1750m) get conifer treeline teeth on the 6 km band; high alpine and desert do not
  assert.equal(shouldApply6KmTreelineCrest('alpine', 1400, false), true);
  assert.equal(shouldApply6KmTreelineCrest('alpine', 1950, false), false);
  assert.equal(shouldApply6KmTreelineCrest('desert', 600, false), false);
  assert.equal(shouldApply6KmTreelineCrest('arid', 600, false), false);
});

test('getOrBuildPrecomputedFarBands caches world-space kinked spurs, slope-aligned creases/ribs, and 6km canopy pockets', () => {
  const elevationsM = Array.from(
    { length: 80 },
    (_, i) => 600 + Math.round(Math.sin(i * 0.45) * 380) + (i % 7) * 45
  );
  const colors = elevationsM.map((e) => (e > 950 ? '#dce4ec' : '#587058'));
  const isWater = elevationsM.map(() => false);

  const profile: FarTerrainProfile = {
    version: 2,
    startOffsetM: -25000,
    sampleStepM: 250,
    lookSide: 1,
    bands: [
      { offsetKm: 28, elevationsM, colors, isWater },
      { offsetKm: 14, elevationsM, colors, isWater },
      { offsetKm: 6, elevationsM, colors, isWater },
      { offsetKm: 2.5, elevationsM, colors, isWater },
    ],
  };

  const forestedBandsA = getOrBuildPrecomputedFarBands(profile, 'french-countryside');
  const forestedBandsB = getOrBuildPrecomputedFarBands(profile, 'french-countryside');
  const desertBands = getOrBuildPrecomputedFarBands(profile, 'desert');

  // WeakMap + biome map returns the exact same precomputed array instance without re-subdividing
  assert.strictEqual(forestedBandsA, forestedBandsB);
  assert.notStrictEqual(forestedBandsA, desertBands);
  assert.equal(forestedBandsA.length, 3);

  for (const band of forestedBandsA) {
    assert.ok(band.vertices.length > 50);
    assert.ok(band.sunlitFacets.length > 0, 'Should precompute sunlit diagonal facets once in world space');
    assert.ok(band.rimSegments.length > 0, 'Should precompute 1px sunlit rim segments once in world space');

    // Sunlit facets use 4-segment kinked diagonal spur lines (at least 6 polygon points)
    assert.ok(
      band.sunlitFacets.some((f) => f.points.length >= 6),
      'Sunlit facets should include multi-segment kinked diagonal spur paths'
    );

    // Every precomputed vertex, facet, crease, rib, and canopy pocket has exact integer logical coordinates (worldX, relY)
    for (const v of band.vertices) {
      assert.equal(v.worldX, Math.round(v.worldX));
      assert.equal(v.relY, Math.round(v.relY));
      assert.equal(v.contourRelY, Math.round(v.contourRelY));
      assert.ok(v.contourRelY > v.relY, '2-tone contour line must sit below upper ridge crest');
    }
    const allPolygons = [
      ...band.sunlitFacets,
      ...band.secondaryShadowCrags,
      ...band.slopeShadowCreases,
      ...band.slopeHighlightRibs,
      ...band.canopyCrestPockets,
    ];
    for (const poly of allPolygons) {
      for (const pt of poly.points) {
        assert.equal(pt.worldX, Math.round(pt.worldX));
        assert.equal(pt.relY, Math.round(pt.relY));
      }
    }
  }

  // 14 km (index 1) and 6 km (index 2) bands have slope-aligned shadow creases and highlight ribs
  assert.equal(forestedBandsA[0].slopeShadowCreases.length, 0);
  assert.ok(forestedBandsA[1].slopeShadowCreases.length > 0);
  assert.ok(forestedBandsA[2].slopeShadowCreases.length > 0);
  assert.ok(forestedBandsA[1].slopeHighlightRibs.length > 0);
  assert.ok(forestedBandsA[2].slopeHighlightRibs.length > 0);

  // Tucked crest canopy pockets are precomputed on the 6 km band (index 2) ONLY for forested biomes
  assert.equal(forestedBandsA[0].canopyCrestPockets.length, 0);
  assert.equal(forestedBandsA[1].canopyCrestPockets.length, 0);
  assert.ok(
    forestedBandsA[2].canopyCrestPockets.length > 0,
    'Expected tucked crest canopy pockets along the upper third of the 6 km band in forested biomes'
  );
  assert.equal(
    desertBands[2].canopyCrestPockets.length,
    0,
    'Desert biome 6 km band must not have forested canopy pockets'
  );
});




