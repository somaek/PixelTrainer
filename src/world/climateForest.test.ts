/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildOpenMeteoArchiveUrl,
  computeDeMartonneClimate,
  deriveClimateForestProfile,
  formatClimateTelemetry,
} from './ClimateLookup.ts';
import { getFoliagePresetCapacities } from './FoliageScatter.ts';
import { scatterChunkFoliage } from './foliageScatterBuilder.ts';
import {
  classifyDarkConiferCanopy,
  promoteForestWeightInSplat,
} from './terrainChunkBuilder.ts';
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
  const control = new Uint8Array(4 * 2);

  // Pixel 0: open grass eligible for promotion
  splat.set([255, 0, 0, 0], 0);
  control.set([0, 0], 0);
  const shifted0 = promoteForestWeightInSplat(splat, control, 0, redwoodConf, 0.02);
  assert.ok(shifted0 > 180, `expected major shift into G forest floor, got ${shifted0}`);
  assert.equal(splat[0] + splat[1] + splat[2] + splat[3], 255);
  assert.equal(splat[1], shifted0);

  // Pixel 1: water masked -> reject
  splat.set([255, 0, 0, 0], 4);
  control.set([0, 30], 2);
  assert.equal(promoteForestWeightInSplat(splat, control, 1, redwoodConf, 0.02), 0);

  // Pixel 2: road masked -> reject
  splat.set([255, 0, 0, 0], 8);
  control.set([235, 0], 4);
  assert.equal(promoteForestWeightInSplat(splat, control, 2, redwoodConf, 0.02), 0);

  // Pixel 3: urban & farmland masked -> reject
  splat.set([80, 0, 0, 175], 12);
  control.set([0, 0], 6);
  assert.equal(promoteForestWeightInSplat(splat, control, 3, redwoodConf, 0.02), 0);

  // High aridity dampens promotion dramatically (`1 - aridity * 0.75`)
  const splatArid = new Uint8Array([255, 0, 0, 0]);
  const controlArid = new Uint8Array([0, 0]);
  const shiftedArid = promoteForestWeightInSplat(splatArid, controlArid, 0, redwoodConf, 0.95);
  assert.ok(shiftedArid < shifted0 * 0.4, `expected arid shift (${shiftedArid}) << humid shift (${shifted0})`);
});

test('foliageScatterBuilder tightens forested roadside setback and thins far woods', () => {
  const segs = 24;
  const padHeights = new Float32Array((segs + 3) * (segs + 3)).fill(0);
  const splat = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const control = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 2);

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
      const o = (pz * CONTROL_TEXTURE_SIZE + px) * 2;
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
    controlRg: control,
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
