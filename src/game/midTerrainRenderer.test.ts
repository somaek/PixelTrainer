/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BAND_PARALLAX,
  BIOME_PROP_TEMPLATES,
  CURATED_MID_BIOME_PALETTES,
  DROP_OFF_REL_ELEV_THRESHOLD_M,
  LABEL_BAND_DESATURATION,
  MID_BAND_HAZE_RATIOS,
  MID_HORIZON_OFFSET,
  MID_PROP_BAND_SCALES,
  MID_PROP_EXTENDED_BASE_PX,
  MID_VERTICAL_SCALE,
  PIXEL_SCALE,
  PrecomputedMidBand,
  PrecomputedMidPropSlot,
  PrecomputedMidScene,
  ROAD_CUT_REL_ELEV_THRESHOLD_M,
  SATELLITE_TINT_WEIGHT,
  SHADED_FACET_COOL_SHIFT,
  SUNLIT_FACET_WARM_SHIFT,
  UNIVERSAL_ROCK_PROP_TEMPLATES,
  binarySearchFirstVisiblePolygon,
  buildSegmentPalette,
  computeUrbanZonesCacheHash,
  drawMidTerrain,
  drawRoadsideDropOffParapets,
  formatMidLayerToggleToast,
  getOrBuildBiomePropAtlas,
  getOrBuildPrecomputedMidScene,
  resolveBiomeParapetStyle,
  resolveMidBiomeId,
  resolveVisibleRoadsideDropOffSpans,
  sampleDropOffVergeSuppression,
} from './midTerrainRenderer.ts';
import { FarTerrainProfile, MidLandCover, MidTerrainBand, SceneryBiomeId } from './types.ts';

function buildTestProfileWithMidCrossSlopes(): FarTerrainProfile {
  const distM: number[] = [];
  const n = 60;
  for (let i = 0; i < n; i++) {
    distM.push(-2000 + i * 125);
  }

  const makeMidBand = (offsetKm: number): MidTerrainBand => {
    const elevationsM: number[] = [];
    const roadElevM: number[] = [];
    const tintColors: string[] = [];
    const cover: MidLandCover[] = [];

    for (let i = 0; i < n; i++) {
      const rEle = 400;
      roadElevM.push(rEle);
      if (i >= 10 && i <= 18) {
        // Steep Road Cut span: relElev = +36m (> +18m)
        elevationsM.push(rEle + 36 + Math.sin(i * 0.6) * 10);
        tintColors.push('#788084');
        cover.push('rock');
      } else if (i >= 24 && i <= 32) {
        // Balcony Drop-Off span: relElev = -28m (< -12m)
        elevationsM.push(rEle - 28);
        tintColors.push('#54784c');
        cover.push('meadow');
      } else if (i >= 36 && i <= 42) {
        // Flat water shoreline run
        elevationsM.push(rEle - 8);
        tintColors.push('#306c8e');
        cover.push('water');
      } else {
        // Rolling forested hillside with sunlit and shaded slopes
        elevationsM.push(rEle + 25 + Math.sin(i * 0.45) * 40);
        tintColors.push('#446e48');
        cover.push('forest');
      }
    }

    return {
      offsetKm,
      distM: distM.slice(),
      elevationsM,
      roadElevM,
      tintColors,
      cover,
    };
  };

  return {
    version: 3,
    startOffsetM: -25000,
    sampleStepM: 250,
    lookSide: 1,
    bands: [
      {
        offsetKm: 28,
        elevationsM: [900, 950, 920],
        colors: ['#607080', '#607080', '#607080'],
        isWater: [false, false, false],
      },
    ],
    meanLat: 45.0,
    midSampleStepM: 125,
    midLeadInM: 2000,
    midLeadOutM: 2000,
    midBands: [makeMidBand(1.1), makeMidBand(0.45), makeMidBand(0.15)],
  };
}

test('midTerrainRenderer tuning constants match half-res polygon spec and 10 curated biome palettes', () => {
  assert.equal(PIXEL_SCALE, 0.5);
  assert.ok(MID_VERTICAL_SCALE > 0);
  assert.equal(MID_HORIZON_OFFSET.length, 3);
  assert.deepEqual([...BAND_PARALLAX], [0.42, 0.6, 0.78]);
  assert.deepEqual([...MID_BAND_HAZE_RATIOS], [0.18, 0.09, 0.0]);
  assert.equal(SATELLITE_TINT_WEIGHT, 0.25);
  assert.equal(LABEL_BAND_DESATURATION, 0.15);
  assert.equal(SUNLIT_FACET_WARM_SHIFT, 0.12);
  assert.equal(SHADED_FACET_COOL_SHIFT, 0.14);
  assert.equal(ROAD_CUT_REL_ELEV_THRESHOLD_M, 18);
  assert.equal(DROP_OFF_REL_ELEV_THRESHOLD_M, -12);

  const requiredBiomes: SceneryBiomeId[] = [
    'alpine',
    'arid',
    'city',
    'desert',
    'east-asia',
    'french-countryside',
    'mediterranean',
    'nordic',
    'northern-classics',
    'tuscany',
  ];
  const requiredCovers: MidLandCover[] = [
    'forest',
    'meadow',
    'farmland',
    'rock',
    'snow',
    'water',
    'arid',
  ];

  for (const biome of requiredBiomes) {
    assert.ok(CURATED_MID_BIOME_PALETTES[biome], `Missing biome palette for ${biome}`);
    for (const cover of requiredCovers) {
      assert.match(
        CURATED_MID_BIOME_PALETTES[biome][cover],
        /^#[0-9a-f]{6}$/i,
        `Invalid hex color for ${biome}.${cover}`
      );
    }
  }
});

test('buildSegmentPalette blends 25% satellite tint, softens saturation by 15%, and shifts sunlit/shaded facets', () => {
  const pal = buildSegmentPalette({
    biome: 'alpine',
    cover: 'forest',
    avgSatelliteRgb: { r: 80, g: 130, b: 84 },
    hazeRatio: 0.09,
    skyHorizonColorHex: '#dff2fb',
  });

  assert.match(pal.baseHex, /^#[0-9a-f]{6}$/);
  assert.match(pal.sunlitFacetHex, /^#[0-9a-f]{6}$/);
  assert.match(pal.shadedFacetHex, /^#[0-9a-f]{6}$/);
  assert.match(pal.upperStrataHex, /^#[0-9a-f]{6}$/);
  assert.match(pal.lowerStrataHex, /^#[0-9a-f]{6}$/);

  // Sunlit facet (+12% warm shift) must be brighter than base, and shaded facet (-14% cool shift) darker than base
  const baseLuma = pal.baseRgb.r * 0.299 + pal.baseRgb.g * 0.587 + pal.baseRgb.b * 0.114;
  const litLuma = pal.sunlitRgb.r * 0.299 + pal.sunlitRgb.g * 0.587 + pal.sunlitRgb.b * 0.114;
  const shadedLuma = pal.shadedRgb.r * 0.299 + pal.shadedRgb.g * 0.587 + pal.shadedRgb.b * 0.114;
  assert.ok(litLuma > baseLuma, 'Sunlit facet should be brighter than base fill');
  assert.ok(shadedLuma < baseLuma, 'Shaded facet should be darker than base fill');
});

test('getOrBuildPrecomputedMidScene caches world-space polygons, facets, strata ribbons, water highlights, roadCuts, and dropOffs in WeakMap', () => {
  const profile = buildTestProfileWithMidCrossSlopes();

  const alpineScene1 = getOrBuildPrecomputedMidScene(profile, 'alpine');
  const alpineScene2 = getOrBuildPrecomputedMidScene(profile, 'alpine-foothills');
  assert.ok(alpineScene1);
  // WeakMap returns the exact same precomputed object instance on repeated lookups for the same biome
  assert.equal(alpineScene1, alpineScene2);
  assert.equal(alpineScene1.parapetStyle, 'stone-parapet');
  assert.equal(alpineScene1.bands.length, 3);

  // Verify biome parapet style mapping
  assert.equal(resolveBiomeParapetStyle('tuscany'), 'stone-parapet');
  assert.equal(resolveBiomeParapetStyle('nordic'), 'timber-rail');
  assert.equal(resolveBiomeParapetStyle('east-asia'), 'timber-rail');
  assert.equal(resolveBiomeParapetStyle('city'), 'steel-guardrail');
  assert.equal(resolveBiomeParapetStyle('arid'), 'steel-guardrail');
  assert.equal(resolveMidBiomeId('strade'), 'tuscany');

  // Verify band ordering (1.1 km -> 0.45 km -> 0.15 km), facets, strata ribbons, and water highlights
  assert.deepEqual(
    alpineScene1.bands.map((b) => b.offsetKm),
    [1.1, 0.45, 0.15]
  );

  for (const band of alpineScene1.bands) {
    assert.ok(band.vertices.length > 20);
    assert.ok(band.segments.length >= 3);
    const landSegs = band.segments.filter((s) => s.cover !== 'water');
    const waterSegs = band.segments.filter((s) => s.cover === 'water');
    assert.ok(landSegs.some((s) => s.upperStrataPolygon !== null && s.lowerStrataPolygon !== null));
    assert.ok(landSegs.some((s) => s.sunlitFacets.length > 0 || s.shadedFacets.length > 0));
    assert.ok(waterSegs.some((s) => s.waterHighlights.length >= 2));
  }

  // Verify 0.15 km band (`bands[2]`) precomputed roadCutSpans (relElev > +18m) and dropOffSpans (relElev < -12m)
  const nearBand = alpineScene1.bands[2];
  assert.ok(nearBand.roadCutSpans.length >= 1, 'Expected precomputed roadCutSpan on 0.15 km band');
  assert.ok(nearBand.dropOffSpans.length >= 1, 'Expected precomputed dropOffSpan on 0.15 km band');
  assert.equal(nearBand.dropOffSpans[0].parapetStyle, 'stone-parapet');
  assert.ok(nearBand.dropOffSpans[0].postPolygons.length > 0);

  // On balcony dropOff vertices, 0.15 km band crest dips below the far verge anchor (relY > 0)
  const hasDippingVertices = nearBand.vertices.some(
    (v) => v.relElevM < DROP_OFF_REL_ELEV_THRESHOLD_M && v.relY > 0
  );
  assert.ok(hasDippingVertices, 'Drop-off span vertices on 0.15 km band should dip below road verge (relY > 0)');
});

test('binarySearchFirstVisiblePolygon, formatMidLayerToggleToast, and drawMidTerrain execute polygon-only rendering cleanly', () => {
  const items = [
    { minWorldX: 0, maxWorldX: 90 },
    { minWorldX: 90, maxWorldX: 180 },
    { minWorldX: 180, maxWorldX: 300 },
    { minWorldX: 300, maxWorldX: 450 },
  ];
  assert.equal(binarySearchFirstVisiblePolygon(items, 120), 1);
  assert.equal(binarySearchFirstVisiblePolygon(items, 310), 3);
  assert.equal(binarySearchFirstVisiblePolygon(items, 500), 4);

  assert.equal(formatMidLayerToggleToast(true), 'Mid: Procedural DEM');
  assert.equal(formatMidLayerToggleToast(false), 'Mid: Static PNG');

  const profile = buildTestProfileWithMidCrossSlopes();
  let fillCalls = 0;
  let translateCalls: Array<[number, number]> = [];

  const mockCtx = {
    imageSmoothingEnabled: true,
    fillStyle: '#000000',
    save() {},
    restore() {},
    scale() {},
    translate(dx: number, dy: number) {
      translateCalls.push([dx, dy]);
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {
      fillCalls++;
    },
    clearRect() {},
    drawImage() {},
  } as unknown as CanvasRenderingContext2D;

  const drew = drawMidTerrain({
    ctx: mockCtx,
    width: 1000,
    height: 600,
    farTerrain: profile,
    cameraDistanceMeters: 1500,
    sceneryDistanceMeters: 1500,
    activeTheme: 'alpine',
    skyHorizonColorHex: '#dff2fb',
    flatVergeTopY: 340,
  });

  assert.equal(drew, true);
  assert.ok(fillCalls > 10, 'Expected polygon fill calls across the 3 midground bands');
  assert.equal(translateCalls.length, 3, 'Expected 1 integer-snapped translation per midground band');
  for (const [tx, ty] of translateCalls) {
    assert.equal(tx, Math.round(tx), 'scrollOffsetPx must be integer-snapped');
    assert.equal(ty, Math.round(ty), 'verticalOffsetPx must be integer-snapped');
  }

  // Verify drawMidTerrain also renders procedural DEM midground (and caches in WeakMap) when
  // activeRoute has a legacy v2 farTerrain (no midBands yet) or while Z=12 tiles are still loading
  const legacyV2Far: FarTerrainProfile = {
    version: 2,
    startOffsetM: -25000,
    sampleStepM: 250,
    lookSide: 1,
    bands: [
      {
        offsetKm: 6,
        elevationsM: new Array(140).fill(0).map((_, i) => 450 + Math.sin(i * 0.2) * 180),
        colors: new Array(140).fill('#4a6e4c'),
        isWater: new Array(140).fill(false),
      },
    ],
  };

  let fallbackFillCalls = 0;
  const fallbackMockCtx = {
    ...mockCtx,
    fill() {
      fallbackFillCalls++;
    },
  } as unknown as CanvasRenderingContext2D;

  const drewLegacy = drawMidTerrain({
    ctx: fallbackMockCtx,
    width: 1000,
    height: 600,
    farTerrain: legacyV2Far,
    course: {
      id: 'test-alpine-route',
      name: 'Test Alpine Route',
      description: '',
      totalDistanceKm: 12,
      totalAscentMeters: 600,
      maxGradient: 9,
      theme: 'alpine',
      sectors: [
        { id: 's1', name: 'Valley', startKm: 0, endKm: 4, description: '', avgGradient: 1.5, maxGradient: 3 },
        { id: 's2', name: 'Col', startKm: 4, endKm: 9, description: '', avgGradient: 7.5, maxGradient: 9 },
        { id: 's3', name: 'Descent', startKm: 9, endKm: 12, description: '', avgGradient: -5.5, maxGradient: 0 },
      ],
    },
    getRoadElevationAtDistM: (d) => 300 + Math.max(0, d) * 0.04,
    cameraDistanceMeters: 2500,
    sceneryDistanceMeters: 2500,
    activeTheme: 'alpine',
    skyHorizonColorHex: '#dff2fb',
    flatVergeTopY: 340,
  });

  assert.equal(drewLegacy, true, 'drawMidTerrain should synthesize and render DEM midBands for v2/loading courses');
  assert.ok(fallbackFillCalls > 10, 'Expected polygon fills on synthesized DEM midground');
});

test('10-biome 0° vertical prop atlas, extended bases, ecological placement rules, and urbanZone suppression on 0.15 km band', () => {
  assert.deepEqual([...MID_PROP_BAND_SCALES], [0.45, 0.72, 1.0]);
  assert.ok(MID_PROP_EXTENDED_BASE_PX >= 6 && MID_PROP_EXTENDED_BASE_PX <= 10);

  const requiredBiomes: SceneryBiomeId[] = [
    'alpine',
    'arid',
    'city',
    'desert',
    'east-asia',
    'french-countryside',
    'mediterranean',
    'nordic',
    'northern-classics',
    'tuscany',
  ];

  assert.equal(UNIVERSAL_ROCK_PROP_TEMPLATES.length, 3);
  for (const tmpl of UNIVERSAL_ROCK_PROP_TEMPLATES) {
    assert.ok(tmpl.foundationDepthPx >= MID_PROP_EXTENDED_BASE_PX);
    assert.ok(tmpl.aboveGroundH > 0);
  }

  for (const biome of requiredBiomes) {
    const templates = BIOME_PROP_TEMPLATES[biome];
    assert.ok(templates, `Missing prop templates for ${biome}`);
    assert.equal(templates.length, 6, `Expected 6 distinct prop templates for ${biome}`);
    const uniqueKeys = new Set(templates.map((t) => t.spriteKey));
    assert.equal(uniqueKeys.size, 6, `Duplicate sprite keys in ${biome}`);
    for (const tmpl of templates) {
      assert.ok(
        tmpl.foundationDepthPx >= 6 && tmpl.foundationDepthPx <= 10,
        `Template ${tmpl.spriteKey} must have 6-10px extended foundation base`
      );
      assert.ok(
        tmpl.aboveGroundH > 0,
        `Template ${tmpl.spriteKey} must have positive aboveGroundH`
      );
    }

    const atlas1 = getOrBuildBiomePropAtlas(biome, '#dff2fb');
    const atlas2 = getOrBuildBiomePropAtlas(biome, '#dff2fb');
    assert.equal(atlas1, atlas2, `Expected cached prop atlas for ${biome}`);
    assert.equal(atlas1.spritesByKey.size, 9, `Expected 6 biome + 3 universal sprites in atlas for ${biome}`);
    for (const sprite of atlas1.spritesByKey.values()) {
      assert.equal(
        sprite.boxH,
        sprite.anchorY + sprite.foundationDepthPx,
        `Sprite ${sprite.spriteKey} boxH must equal anchorY + foundationDepthPx`
      );
    }
  }

  // Build an ecological test profile covering forest below treeline, near-treeline forest,
  // above-treeline alpine zone, farmland/meadow, rock cliff, water, and drop-off spans
  const distM: number[] = [];
  const n = 100;
  for (let i = 0; i < n; i++) {
    distM.push(i * 125);
  }

  // meanLat = 45 => treelineM = 2100m, snowlineM = 2850m
  const makeEcoBand = (offsetKm: number): MidTerrainBand => {
    const elevationsM: number[] = [];
    const roadElevM: number[] = [];
    const tintColors: string[] = [];
    const cover: MidLandCover[] = [];

    for (let i = 0; i < n; i++) {
      if (i < 16) {
        // Low-elevation forest well below treeline (1200m < 1850m)
        roadElevM.push(1180);
        elevationsM.push(1200 + Math.sin(i * 0.3) * 8);
        tintColors.push('#3e6442');
        cover.push('forest');
      } else if (i < 30) {
        // Forest within 250m of treeline (at meanLat=45, treelineM=1890m, so 1760m is inside [1640m, 1890m])
        roadElevM.push(1745);
        elevationsM.push(1760 + Math.sin(i * 0.25) * 4);
        tintColors.push('#385a3e');
        cover.push('forest');
      } else if (i < 44) {
        // Above treeline (2200m > 1890m): must have ZERO tall trees or structures
        roadElevM.push(2185);
        elevationsM.push(2200 + Math.sin(i * 0.2) * 6);
        tintColors.push('#7a8078');
        cover.push('meadow');
      } else if (i < 60) {
        // Gentle farmland/meadow valley (500m)
        roadElevM.push(485);
        elevationsM.push(500 + Math.sin(i * 0.2) * 5);
        tintColors.push('#72904a');
        cover.push(i % 2 === 0 ? 'farmland' : 'meadow');
      } else if (i < 74) {
        // Rock cover / cliff zone
        roadElevM.push(900);
        elevationsM.push(925);
        tintColors.push('#7a7e82');
        cover.push('rock');
      } else if (i < 86) {
        // Water run (must have ZERO props)
        roadElevM.push(405);
        elevationsM.push(398);
        tintColors.push('#306c8e');
        cover.push('water');
      } else {
        // Balcony drop-off on 0.15 km band (relElev = -25m < -12m: must have ZERO props)
        roadElevM.push(800);
        elevationsM.push(775);
        tintColors.push('#54784c');
        cover.push('forest');
      }
    }

    return {
      offsetKm,
      distM: distM.slice(),
      elevationsM,
      roadElevM,
      tintColors,
      cover,
    };
  };

  const ecoProfile: FarTerrainProfile = {
    version: 3,
    startOffsetM: 0,
    sampleStepM: 250,
    lookSide: 1,
    bands: [],
    meanLat: 45.0,
    midSampleStepM: 125,
    midLeadInM: 0,
    midLeadOutM: 0,
    midBands: [makeEcoBand(1.1), makeEcoBand(0.45), makeEcoBand(0.15)],
  };

  const ruralScene: PrecomputedMidScene | null = getOrBuildPrecomputedMidScene(ecoProfile, 'tuscany', []);
  if (!ruralScene) {
    assert.fail('Expected PrecomputedMidScene for ecoProfile');
  }

  // Verify props exist on all 3 bands and strictly obey ecological rules
  for (let bIdx = 0; bIdx < 3; bIdx++) {
    const band: PrecomputedMidBand = ruralScene.bands[bIdx];
    assert.equal(band.propSlots.length > 0, true, `Expected precomputed propSlots on band ${bIdx}`);

    for (let sIdx = 0; sIdx < band.propSlots.length; sIdx++) {
      const slot: PrecomputedMidPropSlot = band.propSlots[sIdx];
      assert.equal(slot.bandIndex, bIdx);
      assert.equal(slot.drawX, Math.round(slot.drawX), 'Prop drawX must be integer-snapped');
      assert.equal(slot.drawY, Math.round(slot.drawY), 'Prop drawY must be integer-snapped');

      // 1. Water span (distM in [74*125, 85*125] = [9250, 10625]): zero props
      assert.equal(
        slot.distM >= 74.5 * 125 && slot.distM <= 85 * 125,
        false,
        `Found unexpected prop ${slot.spriteKey} over water at distM=${slot.distM}`
      );

      // 2. Drop-off span on 0.15 km band (distM in [86.5 * 125, 99 * 125] = [10812.5, 12375]): zero props
      if (bIdx === 2) {
        assert.equal(
          slot.distM >= 86.5 * 125 && slot.distM <= 99 * 125,
          false,
          `Found unexpected prop ${slot.spriteKey} floating over 0.15 km drop-off at distM=${slot.distM}`
        );
      }

      // 3. Above treelineM (elevM >= 1890m): zero tall trees or structures
      if (slot.elevM >= 1890) {
        assert.equal(
          slot.category === 'rock-outcrop' || slot.category === 'alpine-scrub',
          true,
          `Unexpected tall prop (${slot.category}: ${slot.spriteKey}) above treeline at elevM=${slot.elevM}`
        );
      }

      // 4. Rock cover zone (distM in [61*125, 73*125]): only rock-outcrop
      if (slot.distM >= 61 * 125 && slot.distM <= 73 * 125) {
        assert.equal(
          slot.category,
          'rock-outcrop',
          `Rock cover span must only receive rock-outcrop props, got ${slot.category} (${slot.spriteKey})`
        );
      }

      // 5. 1.1 km band (bIdx === 0) must only have treeline silhouette clusters or rock outcrops
      if (bIdx === 0) {
        assert.equal(
          slot.category === 'tree-cluster' ||
            slot.category === 'treeline-conifer' ||
            slot.category === 'rock-outcrop',
          true,
          `1.1 km band must not stamp tiny fences or barns (${slot.category})`
        );
      }
    }
  }

  // Verify near-treeline forest span ([21*125, 25*125] = [2625, 3125], beyond the 2-pass 5-tap Gaussian step boundary) uses treeline-conifer sprites
  const nearTreelineProps = ruralScene.bands[1].propSlots.filter(
    (s) => s.distM >= 21 * 125 && s.distM <= 25 * 125
  );
  assert.ok(nearTreelineProps.length > 0, 'Expected props in near-treeline forest span');
  assert.ok(
    nearTreelineProps.every((s) => s.category === 'treeline-conifer'),
    'Forest within 250m below treelineM should select treeline-conifer sprites'
  );

  // Verify buildingRenderer.ts urbanZones coordination on the 0.15 km band (`bands[2]`):
  // When an active urbanZone covers [0, 8000], rural structures and dense foreground trees on 0.15 km are suppressed
  const urbanZones = [{ startM: 0, endM: 8000, density: 'city' as const }];
  assert.notEqual(computeUrbanZonesCacheHash([]), computeUrbanZonesCacheHash(urbanZones));

  const urbanScene: PrecomputedMidScene | null = getOrBuildPrecomputedMidScene(
    ecoProfile,
    'tuscany',
    urbanZones,
    1.0
  );
  if (!urbanScene) {
    assert.fail('Expected PrecomputedMidScene for urbanScene');
  }
  assert.notEqual(urbanScene, ruralScene, 'Different urbanZones hash must cache a distinct PrecomputedMidScene');

  const nearBandRuralInZone = ruralScene.bands[2].propSlots.filter((s) => s.distM >= 0 && s.distM <= 7400);
  const nearBandUrbanInZone = urbanScene.bands[2].propSlots.filter((s) => s.distM >= 0 && s.distM <= 7400);

  assert.ok(
    nearBandRuralInZone.some(
      (s) => s.category === 'tree-cluster' || s.category === 'lone-tree' || s.category === 'structure'
    ),
    'Rural scene should contain foreground trees or rural structures on 0.15 km band outside urbanZone'
  );
  for (let i = 0; i < nearBandUrbanInZone.length; i++) {
    const slot: PrecomputedMidPropSlot = nearBandUrbanInZone[i];
    assert.equal(
      slot.category !== 'structure' &&
        slot.category !== 'tree-cluster' &&
        slot.category !== 'treeline-conifer' &&
        slot.category !== 'lone-tree',
      true,
      `Urban zone on 0.15 km band must suppress rural buildings and dense foreground trees, found ${slot.category}`
    );
  }

  // Verify drawMidTerrain blits visible prop sprites via drawImage at integer logical coordinates
  let propDrawImageCalls = 0;
  const mockCtx = {
    imageSmoothingEnabled: true,
    fillStyle: '#000000',
    save() {},
    restore() {},
    scale() {},
    translate() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {},
    clearRect() {},
    drawImage(_img: unknown, dx: number, dy: number, dw: number, dh: number) {
      propDrawImageCalls++;
      assert.equal(dx, Math.round(dx), 'drawImage dx must be integer-snapped');
      assert.equal(dy, Math.round(dy), 'drawImage dy must be integer-snapped');
      assert.equal(dw, Math.round(dw), 'drawImage dw must be integer-snapped');
      assert.equal(dh, Math.round(dh), 'drawImage dh must be integer-snapped');
    },
  } as unknown as CanvasRenderingContext2D;

  drawMidTerrain({
    ctx: mockCtx,
    width: 1000,
    height: 600,
    farTerrain: ecoProfile,
    cameraDistanceMeters: 1000,
    sceneryDistanceMeters: 1000,
    activeTheme: 'tuscany',
    skyHorizonColorHex: '#dff2fb',
    flatVergeTopY: 340,
    urbanZones: [],
  });

  assert.ok(propDrawImageCalls > 1, 'Expected drawMidTerrain to blit visible prop sprites onto offscreen buffer');
});

test('road-cut rocky cliffs split long climbs with organic grassy gaps and drop-off parapets build regional detail layers', () => {
  const profile = buildTestProfileWithMidCrossSlopes();

  // 1. Stone parapet biome (alpine) + organic road-cut cliff bluff layers
  const alpineScene = getOrBuildPrecomputedMidScene(profile, 'alpine');
  assert.ok(alpineScene);
  const nearAlpine = alpineScene.bands[2];
  assert.ok(
    nearAlpine.roadCutSpans.length >= 2,
    `Expected long steep road-cut climb to split into multiple organic bluffs with grassy gaps, got ${nearAlpine.roadCutSpans.length}`
  );
  // Verify genuine grassy hillside gap between adjacent bluffs
  const gapPx = nearAlpine.roadCutSpans[1].minWorldX - nearAlpine.roadCutSpans[0].maxWorldX;
  assert.ok(gapPx >= 28, `Expected organic grassy gap (>= 28px) between cliff bluffs, got ${gapPx}px`);

  const bluff = nearAlpine.roadCutSpans[0];
  assert.ok(bluff.crestProfile.length >= 5, 'Expected sampled crestProfile for prop clearance');
  assert.ok(bluff.outlinePolygon.points.length >= 6, 'Expected charcoal silhouette outline polygon');
  assert.ok(bluff.sunlitFacetPolygons.length >= 1, 'Expected sunlit diagonal rock fracture facets');
  assert.ok(bluff.shadedStrataPolygons.length >= 1, 'Expected shaded angular rock strata planes');
  assert.ok(bluff.buttressPolygons.length >= 1, 'Expected irregular geological crevice polygons');
  assert.ok(bluff.earthSubsoilPolygon.points.length >= 6, 'Expected exposed dark topsoil undercut polygon');
  assert.ok(bluff.turfHighlightPolygons.length >= 1, 'Expected sunlit overhanging turf highlight polygons');
  assert.ok(bluff.screePolygons.length >= 1, 'Expected grounded scree boulders at cliff base');

  const stoneDrop = nearAlpine.dropOffSpans[0];
  assert.equal(stoneDrop.parapetStyle, 'stone-parapet');
  assert.ok(stoneDrop.outlinePolygons.length >= 1);
  assert.ok(stoneDrop.detailLightPolygons.length >= 1, 'Expected alternating sunlit masonry stones');
  assert.ok(stoneDrop.detailShadowPolygons.length >= 2, 'Expected mortar courses and shaded masonry blocks');
  assert.ok(stoneDrop.postHighlightPolygons.length >= 1, 'Expected sunlit pier capstones');

  // 2. Timber dual-rail biome (nordic)
  const nordicScene = getOrBuildPrecomputedMidScene(profile, 'nordic');
  assert.ok(nordicScene);
  const timberDrop = nordicScene.bands[2].dropOffSpans[0];
  assert.equal(timberDrop.parapetStyle, 'timber-rail');
  assert.ok(timberDrop.secondaryRailPolygons.length >= 1, 'Expected lower open-air timber rail & end wings');
  assert.ok(timberDrop.postPolygons.length >= 2, 'Expected periodic timber posts');
  assert.ok(timberDrop.postHighlightPolygons.length >= 2, 'Expected beveled timber post highlights');

  // 3. Steel W-beam guardrail biome (arid)
  const aridScene = getOrBuildPrecomputedMidScene(profile, 'arid');
  assert.ok(aridScene);
  const steelDrop = aridScene.bands[2].dropOffSpans[0];
  assert.equal(steelDrop.parapetStyle, 'steel-guardrail');
  assert.ok(steelDrop.secondaryRailPolygons.length >= 2, 'Expected downturned steel end terminals');
  assert.ok(steelDrop.detailShadowPolygons.length >= 1, 'Expected concave W-beam center shadow channel');
  assert.ok(steelDrop.detailLightPolygons.length >= 1, 'Expected metallic lower W-beam flange glint');
  assert.ok(steelDrop.accentPolygons.length >= 1, 'Expected amber highway delineator reflector studs');

  // 4. Verify drawMidTerrain executes road-cut cliff & all 3 drop-off parapet render paths cleanly
  for (const theme of ['alpine', 'nordic', 'arid'] as const) {
    let fillCount = 0;
    const mockCtx = {
      imageSmoothingEnabled: true,
      fillStyle: '#000000',
      save() {},
      restore() {},
      scale() {},
      translate() {},
      clip() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      closePath() {},
      fill() {
        fillCount++;
      },
      fillRect() {},
      clearRect() {},
      drawImage() {},
    } as unknown as CanvasRenderingContext2D;

    const drew = drawMidTerrain({
      ctx: mockCtx,
      width: 1200,
      height: 640,
      farTerrain: profile,
      cameraDistanceMeters: 800,
      sceneryDistanceMeters: 800,
      activeTheme: theme,
      skyHorizonColorHex: '#cfe9f8',
      flatVergeTopY: 360,
    });
    assert.equal(drew, true, `Expected drawMidTerrain to render ${theme}`);
    assert.ok(fillCount > 20, `Expected layered cliff and parapet fills for ${theme}, got ${fillCount}`);
  }
});

test('drawRoadsideDropOffParapets hugs sloped road edge for all regional styles and respects urban/finish exclusions', () => {
  const profile = buildTestProfileWithMidCrossSlopes();
  const scene = getOrBuildPrecomputedMidScene(profile, 'alpine');
  assert.ok(scene);
  const dropSpan = scene.bands[2].dropOffSpans[0];
  assert.ok(dropSpan, 'Expected a drop-off span in test profile');
  const midDistM = (dropSpan.startDistM + dropSpan.endDistM) * 0.5;

  // Steep descent curve: road Y rises steeply as distance increases (slope = +1.8px per meter)
  const slopedRoadCenterY = (dist: number) => 420 + (dist - midDistM) * 1.8;

  for (const theme of ['alpine', 'nordic', 'arid'] as const) {
    const lineYs: number[] = [];
    let strokeCalls = 0;
    let fillCalls = 0;
    const mockCtx = {
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      save() {},
      restore() {},
      beginPath() {},
      moveTo(_x: number, y: number) {
        lineYs.push(y);
      },
      lineTo(_x: number, y: number) {
        lineYs.push(y);
      },
      closePath() {},
      fill() {
        fillCalls++;
      },
      fillRect() {
        fillCalls++;
      },
      stroke() {
        strokeCalls++;
      },
    } as unknown as CanvasRenderingContext2D;

    const drew = drawRoadsideDropOffParapets({
      ctx: mockCtx,
      width: 1200,
      cameraDistance: midDistM,
      cameraX: 456,
      pixelsPerMeter: 24,
      zoom: 1.0,
      roadThickness: 52,
      getRoadCenterY: slopedRoadCenterY,
      farTerrain: profile,
      activeTheme: theme,
      skyHorizonColorHex: '#cfe9f8',
    });

    assert.equal(drew, true, `Expected drawRoadsideDropOffParapets to draw for ${theme}`);
    assert.ok(fillCalls > 5 && strokeCalls > 2, `Expected fills & strokes for ${theme}`);
    const minY = Math.min(...lineYs);
    const maxY = Math.max(...lineYs);
    assert.ok(
      maxY - minY > 40,
      `Expected roadside guardrail Y range to follow sloped descent (>40px), got ${(maxY - minY).toFixed(1)}px`
    );
  }

  // Verify complete suppression when an urban zone covers the drop-off span
  const mockCtxSilent = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {},
    fillRect() {},
    stroke() {},
  } as unknown as CanvasRenderingContext2D;

  const drewInUrban = drawRoadsideDropOffParapets({
    ctx: mockCtxSilent,
    width: 1200,
    cameraDistance: midDistM,
    cameraX: 456,
    pixelsPerMeter: 24,
    zoom: 1.0,
    roadThickness: 52,
    getRoadCenterY: slopedRoadCenterY,
    farTerrain: profile,
    urbanZones: [
      {
        startM: dropSpan.startDistM - 50,
        endM: dropSpan.endDistM + 50,
        density: 'town',
      },
    ],
    activeTheme: 'arid',
    skyHorizonColorHex: '#cfe9f8',
  });
  assert.equal(drewInUrban, false, 'Expected roadside drop-off guardrail to be suppressed inside urban zones');
});

test('resolveVisibleRoadsideDropOffSpans and sampleDropOffVergeSuppression suppress upper roadside grass across cliff railings', () => {
  const profile = buildTestProfileWithMidCrossSlopes();
  const scene = getOrBuildPrecomputedMidScene(profile, 'alpine');
  assert.ok(scene);
  const dropSpan = scene.bands[2].dropOffSpans[0];
  assert.ok(dropSpan, 'Expected a drop-off span in test profile');

  // Position camera right near the start edge of the drop-off span so both outside grass and cliff body are on screen
  const spans = resolveVisibleRoadsideDropOffSpans({
    width: 1200,
    cameraDistance: dropSpan.startDistM,
    cameraX: 456,
    pixelsPerMeter: 24,
    farTerrain: profile,
    activeTheme: 'alpine',
  });

  assert.ok(spans.length >= 1, 'Expected at least one visible drop-off span');
  const s = spans[0];
  assert.ok(Math.abs(s.startScreenX - 456) < 1, 'Expected span startScreenX aligned with cameraX');
  assert.equal(sampleDropOffVergeSuppression(spans, s.startScreenX - 100), 0, 'Expected full grass well before cliff span');
  const wingMidSupp = sampleDropOffVergeSuppression(spans, s.startScreenX);
  assert.ok(wingMidSupp > 0 && wingMidSupp < 1, `Expected smooth wing transition at span start, got ${wingMidSupp}`);
  assert.equal(
    sampleDropOffVergeSuppression(spans, s.startScreenX + s.wingPx + 40),
    1,
    'Expected full upper-verge grass suppression inside the cliff railing body'
  );

  // Verify urban zones cancel drop-off verge suppression in exact lockstep with parapet suppression
  const urbanSuppressedSpans = resolveVisibleRoadsideDropOffSpans({
    width: 1200,
    cameraDistance: dropSpan.startDistM,
    cameraX: 456,
    pixelsPerMeter: 24,
    farTerrain: profile,
    urbanZones: [
      {
        startM: dropSpan.startDistM - 50,
        endM: dropSpan.endDistM + 50,
        density: 'town',
      },
    ],
    activeTheme: 'alpine',
  });
  assert.equal(urbanSuppressedSpans.length, 0, 'Expected no drop-off verge suppression inside urban zones');
  assert.equal(sampleDropOffVergeSuppression(urbanSuppressedSpans, 600), 0);
});


