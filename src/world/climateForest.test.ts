/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildOpenMeteoArchiveUrl,
  computeDeMartonneClimate,
  computeElevationConiferRatio,
  computeTreelineElevationM,
  deriveClimateForestProfile,
  formatClimateTelemetry,
} from './ClimateLookup.ts';
import { getFoliagePresetCapacities } from './FoliageScatter.ts';
import { scatterChunkFoliage } from './foliageScatterBuilder.ts';
import {
  classifyDarkConiferCanopy,
  promoteForestWeightInSplat,
} from './terrainChunkBuilder.ts';
import { computeV2RoadMarkingVisibility } from '../game/render3d/roadMeshBuilder.ts';
import {
  CONTROL_TEXTURE_SIZE,
  FOLIAGE_INSTANCE_STRIDE,
  SPLAT_TEXTURE_SIZE,
  type RoadSegment2D,
} from './terrainTypes.ts';

function makeDailySeries(annualPrecipMm: number, meanTempC: number): {
  precip: number[];
  temp: number[];
} {
  const days = 365;
  const precip = new Array<number>(days).fill(annualPrecipMm / days);
  const temp = new Array<number>(days).fill(meanTempC);
  return { precip, temp };
}

test('buildOpenMeteoArchiveUrl uses trailing 365 days ending 7 days before today', () => {
  const now = new Date('2026-12-22T12:00:00Z');
  const url = buildOpenMeteoArchiveUrl(40.883, -123.984, now);
  assert.match(url, /^https:\/\/archive-api\.open-meteo\.com\/v1\/archive\?/);
  assert.match(url, /latitude=40\.8830&longitude=-123\.9840/);
  assert.match(url, /start_date=2025-12-16&end_date=2026-12-15/);
  assert.match(url, /daily=precipitation_sum,temperature_2m_mean&timezone=UTC/);
});

test('computeDeMartonneClimate classifies humid redwood vs temperate vs arid regimes', () => {
  // Humboldt County / Trinity Hwy: wet coastal conifer
  const humboldt = makeDailySeries(1650, 12.2);
  const h = computeDeMartonneClimate(humboldt.precip, humboldt.temp, 40.883, -123.984);
  assert.ok(h !== null);
  assert.ok(h.martonne > 70, `expected martonne > 70, got ${h.martonne}`);
  assert.equal(h.aridity, 0, 'humid coastal redwood should clamp aridity to 0.0');

  // Flanders: cool damp oceanic
  const flanders = makeDailySeries(840, 10.6);
  const f = computeDeMartonneClimate(flanders.precip, flanders.temp, 50.85, 3.6);
  assert.ok(f !== null);
  assert.ok(f.aridity >= 0.2 && f.aridity <= 0.4, `expected flanders arid ~0.30, got ${f.aridity}`);

  // Tuscany: warm Mediterranean
  const tuscany = makeDailySeries(760, 15.0);
  const t = computeDeMartonneClimate(tuscany.precip, tuscany.temp, 43.3, 11.3);
  assert.ok(t !== null);
  assert.ok(t.aridity >= 0.45 && t.aridity <= 0.65, `expected tuscany arid ~0.52, got ${t.aridity}`);

  // Arid southern Spain
  const spain = makeDailySeries(210, 18.5);
  const s = computeDeMartonneClimate(spain.precip, spain.temp, 37.1, -2.5);
  assert.ok(s !== null);
  assert.ok(s.aridity >= 0.95, `expected arid Spain >= 0.95, got ${s.aridity}`);

  assert.equal(formatClimateTelemetry(h), '1650mm 12.2C arid=0.00');
});

test('deriveClimateForestProfile maps humid_conifer to tall conifer-dominant profile', () => {
  const humid = deriveClimateForestProfile(0.05, 11.8, 260);
  assert.equal(humid.band, 'humid_conifer');
  assert.ok(humid.coniferRatio >= 0.78 && humid.coniferRatio <= 0.88, `coniferRatio=${humid.coniferRatio}`);
  assert.ok(humid.treeHeightScale >= 1.35 && humid.treeHeightScale <= 1.60, `height=${humid.treeHeightScale}`);

  const temperate = deriveClimateForestProfile(0.32, 11.0, 180);
  assert.equal(temperate.band, 'humid_temperate');
  assert.ok(temperate.coniferRatio < humid.coniferRatio);

  const arid = deriveClimateForestProfile(0.82, 18.0, 900);
  assert.equal(arid.band, 'arid');
  assert.ok(arid.forestDensityScale < temperate.forestDensityScale);
  assert.ok(arid.treeHeightScale < humid.treeHeightScale);
});

test('classifyDarkConiferCanopy & promoteForestWeightInSplat promote redwood canopy without touching masked pixels', () => {
  // Deep Pacific NW conifer pixel (dark olive-green)
  const redwoodConf = classifyDarkConiferCanopy(0.09, 0.16, 0.08);
  assert.ok(redwoodConf > 0.7, `expected strong conifer confidence, got ${redwoodConf}`);

  // Reject bright pasture, dry tan dirt, and deep neutral shadow
  assert.equal(classifyDarkConiferCanopy(0.38, 0.44, 0.25), 0);
  assert.equal(classifyDarkConiferCanopy(0.24, 0.19, 0.12), 0);
  assert.equal(classifyDarkConiferCanopy(0.08, 0.07, 0.09), 0);

  // Build synthetic 16x16 region: 75% grass pixels with dark-conifer satellite color, 25% masked
  const splat = new Uint8Array(4 * 4);
  const control = new Uint8Array(4 * 4);

  // Pixel 0: open grass eligible for promotion
  splat.set([255, 0, 0, 0], 0);
  control.set([0, 0, 0, 0], 0);
  const shifted0 = promoteForestWeightInSplat(splat, control, 0, redwoodConf, 0.02, CONTROL_TEXTURE_SIZE);
  assert.ok(shifted0 > 180, `expected major shift into G forest floor, got ${shifted0}`);
  assert.equal(splat[0] + splat[1] + splat[2] + splat[3], 255);
  assert.equal(splat[1], shifted0);

  // Pixel 1: water masked -> reject
  splat.set([255, 0, 0, 0], 4);
  control.set([0, 30, 0, 0], 4);
  assert.equal(promoteForestWeightInSplat(splat, control, 1, redwoodConf, 0.02, CONTROL_TEXTURE_SIZE), 0);

  // Pixel 2: road masked -> reject
  splat.set([255, 0, 0, 0], 8);
  control.set([235, 0, 0, 0], 8);
  assert.equal(promoteForestWeightInSplat(splat, control, 2, redwoodConf, 0.02, CONTROL_TEXTURE_SIZE), 0);

  // Pixel 3: urban & farmland masked -> reject
  splat.set([80, 0, 0, 175], 12);
  control.set([0, 0, 0, 0], 12);
  assert.equal(promoteForestWeightInSplat(splat, control, 3, redwoodConf, 0.02, CONTROL_TEXTURE_SIZE), 0);

  // High aridity dampens promotion dramatically (`1 - aridity * 0.75`)
  const splatArid = new Uint8Array([255, 0, 0, 0]);
  const controlArid = new Uint8Array([0, 0, 0, 0]);
  const shiftedArid = promoteForestWeightInSplat(splatArid, controlArid, 0, redwoodConf, 0.95, CONTROL_TEXTURE_SIZE);
  assert.ok(shiftedArid < shifted0 * 0.4, `expected arid shift (${shiftedArid}) << humid shift (${shifted0})`);
});

test('foliageScatterBuilder tightens forested roadside setback and thins far woods', () => {
  const segs = 24;
  const padHeights = new Float32Array((segs + 3) * (segs + 3)).fill(0);
  const splat = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const control = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);

  // Fill entire chunk as dense forest floor (G = 230, R = 25)
  for (let i = 0; i < SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE; i++) {
    const o = i * 4;
    splat[o] = 25;
    splat[o + 1] = 230;
    splat[o + 2] = 0;
    splat[o + 3] = 0;
  }

  // Straight road running north-south through x = 256 with left retaining wall (guardrail side)
  const halfWidth = 4.0;
  const roadSegments: RoadSegment2D[] = [
    {
      x0: 256,
      z0: 0,
      y0: 0,
      x1: 256,
      z1: 512,
      y1: 0,
      halfWidth,
      isBridgeOrTunnel: false,
      hasLeftRetainingWall: true,
      hasRightRetainingWall: false,
    },
  ];

  // Bake roadbed mask inside controlRg matching road center
  for (let pz = 0; pz < CONTROL_TEXTURE_SIZE; pz++) {
    for (let px = 0; px < CONTROL_TEXTURE_SIZE; px++) {
      const wx = (px / (CONTROL_TEXTURE_SIZE - 1)) * 512;
      const d = Math.abs(wx - 256);
      const o = (pz * CONTROL_TEXTURE_SIZE + px) * 4;
      if (d <= halfWidth) control[o] = 255;
      else if (d <= halfWidth + 6) control[o] = Math.round((1 - (d - halfWidth) / 6) * 200);
    }
  }

  const profile = deriveClimateForestProfile(0.02, 11.5, 220);
  const buffers = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM: 512,
    segments: segs,
    padHeights,
    baseElevationM: 220,
    splatRgba: splat,
    controlRgba: control,
    biomeAridity: 0.02,
    coniferRatio: profile.coniferRatio,
    treeHeightScale: profile.treeHeightScale,
    forestDensityScale: profile.forestDensityScale,
    densityScale: 1.0,
    roadSegments,
    seedOffset: 7,
  });

  let corridorTrees = 0;
  let farTrees = 0;
  let minLeftOffset = Infinity;
  let minRightOffset = Infinity;

  const inspectTrees = (arr: Float32Array) => {
    for (let i = 0; i < arr.length; i += FOLIAGE_INSTANCE_STRIDE) {
      const x = arr[i];
      const dx = x - 256;
      const d = Math.abs(dx);
      if (d >= halfWidth && d <= 70) corridorTrees++;
      if (d > 80) farTrees++;
      // Note: right-side of (+Z) tangent has x < 256 or x > 256 depending on cross product; check both setbacks respected
      if (dx < 0) minLeftOffset = Math.min(minLeftOffset, Math.abs(dx) - halfWidth);
      if (dx > 0) minRightOffset = Math.min(minRightOffset, dx - halfWidth);
    }
  };
  inspectTrees(buffers.conifer);
  inspectTrees(buffers.broadleaf);

  const coniferCount = buffers.conifer.length / FOLIAGE_INSTANCE_STRIDE;
  const broadleafCount = buffers.broadleaf.length / FOLIAGE_INSTANCE_STRIDE;
  assert.ok(coniferCount > broadleafCount * 2, `humid redwood chunk should be strongly conifer-dominant (${coniferCount} vs ${broadleafCount})`);
  assert.ok(corridorTrees > 20, `expected boosted roadside corridor trees, got ${corridorTrees}`);
  assert.ok(
    minLeftOffset >= 4.4 && minRightOffset >= 4.4,
    `trees must respect >= 4.5m setback (left=${minLeftOffset.toFixed(2)}, right=${minRightOffset.toFixed(2)})`
  );
  // Corridor area (~132m wide) should have notably higher density per meter than far forest (>80m)
  const corridorPerM = corridorTrees / (2 * (70 - 4.5));
  const farPerM = farTrees / (512 - 2 * 80);
  assert.ok(
    corridorPerM > farPerM * 1.4,
    `corridor density (${corridorPerM.toFixed(2)}/m) should far exceed distant thinned woods (${farPerM.toFixed(2)}/m)`
  );
});

test('Ultra foliage instance capacity budget stays strictly <= 26,000', () => {
  const ultra = getFoliagePresetCapacities('ultra');
  const totalUltra =
    ultra.broadleafMax +
    ultra.coniferMax +
    ultra.shrubMax +
    ultra.rockMax +
    ultra.billboardMax +
    ultra.farmPropMax;
  assert.ok(totalUltra <= 26_000, `Ultra total foliage capacity ${totalUltra} exceeds 26,000 cap`);
  assert.ok(totalUltra > 20_000, `Ultra total foliage capacity ${totalUltra} unexpectedly low`);
});

test('computeTreelineElevationM and computeElevationConiferRatio match Jaen, Alps, Trinity Hwy, and Arctic Norway', () => {
  const jaenTreeline = computeTreelineElevationM(37.78);
  const alpsTreeline = computeTreelineElevationM(46.0);
  const trinityTreeline = computeTreelineElevationM(40.88);
  const norwayTreeline = computeTreelineElevationM(68.7);

  assert.equal(jaenTreeline, 2949);
  assert.equal(alpsTreeline, 2250);
  assert.equal(trinityTreeline, 2685);
  assert.equal(norwayTreeline, 320);

  // Jaen warm lowlands (<900m): 0.00..0.06 conifers
  const jaenLow = computeElevationConiferRatio({
    aridity: 0.65,
    meanTempC: 16.5,
    lat: 37.78,
    elevationM: 550,
  });
  assert.ok(jaenLow >= 0.0 && jaenLow <= 0.06, `expected Jaen lowland <= 0.06, got ${jaenLow}`);

  // Jaen warm mountain ramp: 0.06 at 900m -> 0.55 at 1500m
  const jaen900 = computeElevationConiferRatio({
    aridity: 0.65,
    meanTempC: 16.5,
    lat: 37.78,
    elevationM: 900,
  });
  const jaen1200 = computeElevationConiferRatio({
    aridity: 0.65,
    meanTempC: 16.5,
    lat: 37.78,
    elevationM: 1200,
  });
  const jaen1500 = computeElevationConiferRatio({
    aridity: 0.65,
    meanTempC: 16.5,
    lat: 37.78,
    elevationM: 1500,
  });
  assert.ok(Math.abs(jaen900 - 0.06) < 1e-6);
  assert.ok(Math.abs(jaen1200 - 0.305) < 1e-3);
  assert.ok(Math.abs(jaen1500 - 0.55) < 1e-6);

  // Trinity Hwy / Humboldt humid coastal conifer belt: 0.75..0.88 down to sea level
  const trinityLow = computeElevationConiferRatio({
    aridity: 0.05,
    meanTempC: 12.2,
    lat: 40.88,
    elevationM: 200,
  });
  assert.ok(trinityLow >= 0.75 && trinityLow <= 0.88, `expected Trinity 0.75..0.88, got ${trinityLow}`);

  // Arctic Norway (68.7N): 0.55..0.80 below treeline with broadleaf mix in low valleys
  const norwayLow = computeElevationConiferRatio({
    aridity: 0.20,
    meanTempC: 4.5,
    lat: 68.7,
    elevationM: 80,
  });
  const norwayMid = computeElevationConiferRatio({
    aridity: 0.20,
    meanTempC: 4.5,
    lat: 68.7,
    elevationM: 220,
  });
  assert.ok(norwayLow >= 0.55 && norwayLow <= 0.80, `norwayLow=${norwayLow}`);
  assert.ok(norwayMid >= 0.55 && norwayMid <= 0.80, `norwayMid=${norwayMid}`);
  assert.ok(norwayMid > norwayLow, 'Arctic valley should mix more broadleaves than upper slope');
});

test('scatterChunkFoliage enforces Arctic treeline cutoff, Jaen warm lowland broadleafs, and broadleaf-only orchards', () => {
  const segs = 24;
  const padHeights = new Float32Array((segs + 3) * (segs + 3)).fill(0);
  const splat = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const control = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);

  for (let i = 0; i < SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE; i++) {
    const o = i * 4;
    splat[o] = 40;
    splat[o + 1] = 215;
    splat[o + 2] = 0;
    splat[o + 3] = 0;
  }

  // 1. Arctic Norway above treeline (321m + 60m = 381m; test at 450m -> zero trees, shrubs/rocks allowed)
  const arcticAbove = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM: 512,
    segments: segs,
    padHeights,
    baseElevationM: 450,
    splatRgba: splat,
    controlRgba: control,
    biomeAridity: 0.20,
    meanTempC: 4.5,
    originLat: 68.7,
    densityScale: 1.0,
    roadSegments: [],
    seedOffset: 11,
  });
  assert.equal(arcticAbove.conifer.length, 0, 'no conifers allowed above Arctic treeline');
  assert.equal(arcticAbove.broadleaf.length, 0, 'no broadleaves allowed above Arctic treeline');

  // 2. Jaen warm lowland orchard (cropMask === 1, baseElevationM: 450m, meanTempC: 16.5C)
  const orchardSplat = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const cropMask = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE).fill(1);
  for (let i = 0; i < SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE; i++) {
    const o = i * 4;
    orchardSplat[o] = 0;
    orchardSplat[o + 1] = 0;
    orchardSplat[o + 2] = 255;
    orchardSplat[o + 3] = 0;
  }
  const jaenOrchard = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM: 512,
    segments: segs,
    padHeights,
    baseElevationM: 450,
    splatRgba: orchardSplat,
    controlRgba: control,
    cropMask,
    biomeAridity: 0.65,
    meanTempC: 16.5,
    originLat: 37.78,
    densityScale: 1.0,
    roadSegments: [],
    seedOffset: 13,
  });
  assert.equal(jaenOrchard.conifer.length, 0, 'orchard grids must never spawn conifers');
  assert.ok(jaenOrchard.broadleaf.length > 0, 'orchard grid must spawn rounded broadleaf/olive trees');

  // 3. Jaen warm lowland forest/scrub (even with forest floor, sea-level/450m stays virtually pine-free)
  const jaenLowForest = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM: 512,
    segments: segs,
    padHeights,
    baseElevationM: 450,
    splatRgba: splat,
    controlRgba: control,
    biomeAridity: 0.65,
    meanTempC: 16.5,
    originLat: 37.78,
    densityScale: 1.0,
    roadSegments: [],
    seedOffset: 17,
  });
  const totalJaenTrees =
    (jaenLowForest.conifer.length + jaenLowForest.broadleaf.length) / FOLIAGE_INSTANCE_STRIDE;
  const jaenConifers = jaenLowForest.conifer.length / FOLIAGE_INSTANCE_STRIDE;
  assert.ok(totalJaenTrees > 0, 'expected broadleaf trees in warm lowland test patch');
  assert.ok(
    jaenConifers / totalJaenTrees <= 0.06,
    `expected Jaen lowland conifer share <= 6%, got ${jaenConifers}/${totalJaenTrees}`
  );
});

test('Atlantic Europe lowlands (Brittany, UK, Flanders) stay broadleaf-dominant while Pacific NW & Alps stay conifer-rich', () => {
  // Brittany D19 Plumaugat (48.25N, -2.23W, humid maritime aridity 0.14, 11.8C, 95m)
  const brittanyProfile = deriveClimateForestProfile(0.14, 11.8, 95, 48.25, -2.23);
  assert.equal(brittanyProfile.band, 'humid_temperate');
  assert.ok(
    brittanyProfile.coniferRatio >= 0.08 && brittanyProfile.coniferRatio <= 0.16,
    `expected Brittany broadleaf-dominant coniferRatio <= 0.16, got ${brittanyProfile.coniferRatio}`
  );
  assert.ok(
    brittanyProfile.treeHeightScale <= 1.20,
    `expected European oak scale <= 1.20, got ${brittanyProfile.treeHeightScale}`
  );

  // UK southern/central countryside (51.5N, -1.5W)
  const ukConifer = computeElevationConiferRatio({
    aridity: 0.18,
    meanTempC: 10.6,
    lat: 51.5,
    lon: -1.5,
    elevationM: 120,
  });
  assert.ok(ukConifer <= 0.16, `expected UK lowland coniferRatio <= 0.16, got ${ukConifer}`);

  // Pacific NW / Humboldt with explicit lon (-123.8W) remains redwood conifer-dominant
  const pnwProfile = deriveClimateForestProfile(0.05, 11.8, 220, 40.88, -123.8);
  assert.equal(pnwProfile.band, 'humid_conifer');
  assert.ok(pnwProfile.coniferRatio >= 0.78 && pnwProfile.coniferRatio <= 0.88);

  // High French Alps (Alpe d'Huez ~1450m, 45.09N, 6.07E, cool alpine) stays conifer-rich
  const alpsHigh = computeElevationConiferRatio({
    aridity: 0.22,
    meanTempC: 7.2,
    lat: 45.09,
    lon: 6.07,
    elevationM: 1450,
  });
  assert.ok(alpsHigh >= 0.55, `expected high Alps coniferRatio >= 0.55, got ${alpsHigh}`);

  // Worker scatter at Brittany coordinates produces predominantly broadleaf trees
  const segs = 24;
  const padHeights = new Float32Array((segs + 3) * (segs + 3)).fill(0);
  const splat = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const control = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);
  for (let i = 0; i < SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE; i++) {
    const o = i * 4;
    splat[o] = 60;
    splat[o + 1] = 195;
  }
  const brittanyScatter = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM: 512,
    segments: segs,
    padHeights,
    baseElevationM: 95,
    splatRgba: splat,
    controlRgba: control,
    biomeAridity: 0.14,
    meanTempC: 11.8,
    originLat: 48.25,
    originLon: -2.23,
    coniferRatio: brittanyProfile.coniferRatio,
    treeHeightScale: brittanyProfile.treeHeightScale,
    forestDensityScale: brittanyProfile.forestDensityScale,
    densityScale: 1.0,
    roadSegments: [],
    seedOffset: 23,
  });
  const bBroadleaf = brittanyScatter.broadleaf.length / FOLIAGE_INSTANCE_STRIDE;
  const bConifer = brittanyScatter.conifer.length / FOLIAGE_INSTANCE_STRIDE;
  assert.ok(bBroadleaf > bConifer * 4, `expected Brittany broadleaf (${bBroadleaf}) >> conifer (${bConifer})`);
});

test('computeV2RoadMarkingVisibility adapts lane paint from narrow rural lanes to wide highways and urban roads', () => {
  const narrow = computeV2RoadMarkingVisibility(5.0, false);
  assert.equal(narrow.centerOpacity, 0.0);
  assert.ok(narrow.edgeOpacity <= 0.20, `expected subtle narrow edge paint, got ${narrow.edgeOpacity}`);

  const ruralD = computeV2RoadMarkingVisibility(7.5, false);
  assert.ok(ruralD.centerOpacity > 0.15 && ruralD.centerOpacity <= 0.30, `rural D center=${ruralD.centerOpacity}`);
  assert.ok(ruralD.edgeOpacity > narrow.edgeOpacity && ruralD.edgeOpacity <= 0.42, `rural D edge=${ruralD.edgeOpacity}`);

  const highway = computeV2RoadMarkingVisibility(8.8, false);
  assert.ok(highway.centerOpacity >= 0.80, `highway center=${highway.centerOpacity}`);
  assert.ok(highway.edgeOpacity >= 0.80, `highway edge=${highway.edgeOpacity}`);

  const urban = computeV2RoadMarkingVisibility(7.5, true);
  assert.ok(urban.centerOpacity >= 0.80, `urban center=${urban.centerOpacity}`);
  assert.ok(urban.edgeOpacity >= 0.80, `urban edge=${urban.edgeOpacity}`);
});

