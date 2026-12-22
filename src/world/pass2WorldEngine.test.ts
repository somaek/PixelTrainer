/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BIOME_ATLAS_LAYERS,
  BIOME_LAYER_NORMAL_STRENGTHS,
  generateBiomeAtlasAndNormals,
  generateBiomeAtlasPixels,
  selectBiomePalette,
  sobelHeightfieldToNormalRgba,
} from './BiomeAtlas.ts';
import {
  computeTexelSnappedShadowPosition,
  getV2HazeDensityForWeather,
  V2_HAZE_DENSITY_CLEAR,
  V2_HAZE_DENSITY_OVERCAST,
  V2_HAZE_DENSITY_PARTLY_CLOUDY,
} from './AtmosphereSystem.ts';
import {
  computeChunkPriorityScore,
  computeDesiredRingChunks,
  getStreamingRingsForPreset,
  getSurroundingLod0ChunkKeys,
  isCoarseChunkFullyCovered,
  makeRingChunkKey,
} from './TerrainChunkManager.ts';
import {
  computeHorizonInnerDepressionMeters,
  computePaddedHorizonBounds,
  FAR_HORIZON_DEPRESS_INSET_M,
  FAR_HORIZON_DEPRESS_METERS,
  FAR_HORIZON_PAD_METERS,
  FAR_HORIZON_SAT_CANVAS_SIZE,
  isFarHorizonEnabledForPreset,
} from './FarHorizonLayer.ts';

test('selectBiomePalette picks regional palettes accurately by latitude, elevation, aridity, and weather', () => {
  const flanders = selectBiomePalette({
    latitudeDeg: 50.85,
    meanElevationM: 45,
    aridityIndex: 38,
    weatherPreset: 'overcast',
  });
  assert.equal(flanders.id, 'flanders_wet');
  assert.ok(flanders.aridity < 0.25);

  const alps = selectBiomePalette({
    latitudeDeg: 45.3,
    meanElevationM: 1650,
    maxElevationM: 2642,
    weatherPreset: 'clear',
  });
  assert.equal(alps.id, 'alps_alpine');

  const tuscany = selectBiomePalette({
    latitudeDeg: 43.3,
    meanElevationM: 310,
    aridityIndex: 22,
    weatherPreset: 'clear',
  });
  assert.equal(tuscany.id, 'tuscany_warm');

  const arid = selectBiomePalette({
    latitudeDeg: 38.5,
    meanElevationM: 1350,
    aridityIndex: 9,
    weatherPreset: 'clear',
  });
  assert.equal(arid.id, 'arid_high_plains');
  assert.ok(arid.aridity > 0.65);
});

test('generateBiomeAtlasPixels builds 5 seamless non-uniform RGBA layers', () => {
  const size = 64;
  const pixels = generateBiomeAtlasPixels(size);
  const layerBytes = size * size * 4;
  assert.equal(pixels.length, layerBytes * BIOME_ATLAS_LAYERS);

  for (let layer = 0; layer < BIOME_ATLAS_LAYERS; layer++) {
    const base = layer * layerBytes;
    let minR = 255;
    let maxR = 0;
    for (let i = 0; i < size * size; i++) {
      const r = pixels[base + i * 4];
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
    }
    assert.ok(maxR - minR >= 25, `Layer ${layer} should have visible procedural contrast`);

    // Verify seamless tileable continuity between opposite borders (px=0 vs px=size-1)
    let edgeDiffSum = 0;
    for (let py = 0; py < size; py++) {
      const leftOff = base + (py * size + 0) * 4;
      const rightOff = base + (py * size + (size - 1)) * 4;
      edgeDiffSum += Math.abs(pixels[leftOff] - pixels[rightOff]);
    }
    const meanEdgeDiff = edgeDiffSum / size;
    assert.ok(
      meanEdgeDiff < 42,
      `Layer ${layer} horizontal seam jump too large (${meanEdgeDiff.toFixed(1)})`
    );
  }
});

test('AtmosphereSystem weather haze density matches 100km vista calibration', () => {
  assert.equal(getV2HazeDensityForWeather('clear'), V2_HAZE_DENSITY_CLEAR);
  assert.equal(getV2HazeDensityForWeather('partly-cloudy'), V2_HAZE_DENSITY_PARTLY_CLOUDY);
  assert.equal(getV2HazeDensityForWeather('overcast'), V2_HAZE_DENSITY_OVERCAST);
  assert.equal(getV2HazeDensityForWeather('rain'), V2_HAZE_DENSITY_OVERCAST);
  assert.equal(getV2HazeDensityForWeather('misty'), V2_HAZE_DENSITY_OVERCAST);
  assert.equal(getV2HazeDensityForWeather('snow'), V2_HAZE_DENSITY_OVERCAST);
});

test('computeTexelSnappedShadowPosition snaps light-space UV to exact shadow texel grid', () => {
  const halfExtent = 60;
  const mapSize = 1024;
  const texel = (halfExtent * 2) / mapSize; // 0.1171875m

  const a = computeTexelSnappedShadowPosition(10.01, 5.0, -20.02, 0.55, 0.58, 0.60, halfExtent, mapSize);
  const b = computeTexelSnappedShadowPosition(10.02, 5.0, -20.01, 0.55, 0.58, 0.60, halfExtent, mapSize);

  assert.equal(a.texelSizeM, texel);
  assert.equal(a.lightSpaceU, b.lightSpaceU, 'Sub-texel movement must lock to identical light-space U');
  assert.equal(a.lightSpaceV, b.lightSpaceV, 'Sub-texel movement must lock to identical light-space V');

  const uRemainder = Math.abs(a.lightSpaceU / texel - Math.round(a.lightSpaceU / texel));
  const vRemainder = Math.abs(a.lightSpaceV / texel - Math.round(a.lightSpaceV / texel));
  assert.ok(uRemainder < 1e-9);
  assert.ok(vRemainder < 1e-9);
});

test('TerrainChunkManager 3-ring presets match Low, Medium, High, and Ultra specifications', () => {
  const low = getStreamingRingsForPreset('low');
  assert.equal(low.ring0.radiusM, 750);
  assert.equal(low.ring0.chunkSizeM, 512);
  assert.equal(low.ring0.segments, 32);
  assert.equal(low.ring1.radiusM, 2400);
  assert.equal(low.ring1.segments, 16);
  assert.equal(low.ring2, null);

  const med = getStreamingRingsForPreset('medium');
  assert.equal(med.ring0.radiusM, 950);
  assert.equal(med.ring0.segments, 40);
  assert.equal(med.ring1.radiusM, 3000);
  assert.equal(med.ring1.segments, 20);
  assert.ok(med.ring2);
  assert.equal(med.ring2.radiusM, 7500);
  assert.equal(med.ring2.chunkSizeM, 2048);
  assert.equal(med.ring2.segments, 12);

  const high = getStreamingRingsForPreset('high');
  assert.equal(high.ring0.radiusM, 1150);
  assert.equal(high.ring0.segments, 48);
  assert.equal(high.ring1.radiusM, 3800);
  assert.equal(high.ring1.segments, 24);
  assert.ok(high.ring2);
  assert.equal(high.ring2.radiusM, 11000);
  assert.equal(high.ring2.segments, 16);

  const highDesired = computeDesiredRingChunks(0, 0, 0, -1, high);
  const lod0Count = highDesired.filter((c) => c.lod === 0).length;
  assert.ok(lod0Count <= 24, `Expected <= 24 LOD 0 chunks on High/Ultra, got ${lod0Count}`);
});

test('TerrainChunkManager prioritizes forward LOD0 chunks, suppresses covered coarse tiles, and returns 4 surrounding LOD0 keys', () => {
  const ahead = computeChunkPriorityScore(0, 0, -500, 0, 0, 0, -1);
  const behind = computeChunkPriorityScore(0, 0, 500, 0, 0, 0, -1);
  assert.ok(ahead.priority < behind.priority, 'Chunk in front of camera must outrank chunk behind');

  const desired = computeDesiredRingChunks(0, 0, 0, -1, getStreamingRingsForPreset('low'));
  assert.ok(desired.length > 0);
  assert.equal(desired[0].lod, 0, 'Highest priority chunk must be LOD 0');

  // Ring 1 (0, 0) covers Ring 0 (0,0), (1,0), (0,1), (1,1)
  const loaded = new Set<string>([
    makeRingChunkKey(0, 0, 0),
    makeRingChunkKey(0, 1, 0),
    makeRingChunkKey(0, 0, 1),
  ]);
  assert.equal(isCoarseChunkFullyCovered(1, 0, 0, loaded), false);
  loaded.add(makeRingChunkKey(0, 1, 1));
  assert.equal(isCoarseChunkFullyCovered(1, 0, 0, loaded), true);

  // Surrounding 4 LOD 0 chunks near (100, 100) -> cells (-1,-1), (0,-1), (-1,0), (0,0)
  const surrounding = getSurroundingLod0ChunkKeys(100, 100, 512);
  assert.deepEqual(surrounding, [
    makeRingChunkKey(0, -1, -1),
    makeRingChunkKey(0, 0, -1),
    makeRingChunkKey(0, -1, 0),
    makeRingChunkKey(0, 0, 0),
  ]);
});

test('FarHorizonLayer preset gating, 2048px atlas, 100km padding, and Ring 2 inner 3000m depression math', () => {
  assert.equal(isFarHorizonEnabledForPreset('low'), false);
  assert.equal(isFarHorizonEnabledForPreset('medium'), true);
  assert.equal(isFarHorizonEnabledForPreset('high'), true);
  assert.equal(isFarHorizonEnabledForPreset('ultra'), true);
  assert.equal(FAR_HORIZON_SAT_CANVAS_SIZE, 2048);

  const bounds = computePaddedHorizonBounds(-1000, 3000, -2000, 4000);
  assert.equal(bounds.minX, -1000 - FAR_HORIZON_PAD_METERS);
  assert.equal(bounds.maxX, 3000 + FAR_HORIZON_PAD_METERS);
  assert.equal(bounds.widthM, 4000 + FAR_HORIZON_PAD_METERS * 2);
  assert.equal(bounds.depthM, 6000 + FAR_HORIZON_PAD_METERS * 2);

  // Outside Ring 2 - 1200m inset -> 0m depression; inside edge1 (10800m) -> 3000m; midpoint (12050m) -> 1500m
  assert.equal(computeHorizonInnerDepressionMeters(18000, 14500), 0);
  assert.equal(computeHorizonInnerDepressionMeters(14000, 14500), 0);
  assert.equal(computeHorizonInnerDepressionMeters(10000, 14500), FAR_HORIZON_DEPRESS_METERS);
  const midDist = 14500 - FAR_HORIZON_DEPRESS_INSET_M - 1250;
  const mid = computeHorizonInnerDepressionMeters(midDist, 14500);
  assert.ok(Math.abs(mid - FAR_HORIZON_DEPRESS_METERS * 0.5) < 0.01);
});

test('sobelHeightfieldToNormalRgba produces wrapping unit-length OpenGL normals with correct slope sign', () => {
  const size = 16;
  const hf = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Height increases smoothly along +u (x) so left-facing slope has negative nx
      hf[y * size + x] = Math.sin((x / size) * Math.PI * 2) * 0.5 + 0.5;
    }
  }
  const rgba = new Uint8Array(size * size * 4);
  sobelHeightfieldToNormalRgba(hf, size, 3.0, rgba, 0);

  // At x=0 (where height rises sharply toward x=1), nx should be < 0 (R < 128)
  const nx0 = (rgba[0] / 255) * 2 - 1;
  const ny0 = (rgba[1] / 255) * 2 - 1;
  const nz0 = (rgba[2] / 255) * 2 - 1;
  assert.ok(nx0 < -0.1, `Expected negative nx on ascending +u slope, got ${nx0}`);
  assert.ok(Math.abs(ny0) < 0.05, `Expected near-zero ny for pure u-wave, got ${ny0}`);
  assert.ok(nz0 > 0.2, `Expected positive nz pointing upward, got ${nz0}`);

  const len = Math.hypot(nx0, ny0, nz0);
  assert.ok(Math.abs(len - 1.0) < 0.03, `Expected unit normal length, got ${len}`);
});

test('generateBiomeAtlasAndNormals builds 5 valid normal layers with cliffRock strongest', () => {
  const size = 64;
  const { albedo, normals } = generateBiomeAtlasAndNormals(size);
  const layerBytes = size * size * 4;
  assert.equal(albedo.length, layerBytes * BIOME_ATLAS_LAYERS);
  assert.equal(normals.length, layerBytes * BIOME_ATLAS_LAYERS);

  const avgTilt: number[] = [];
  for (let layer = 0; layer < BIOME_ATLAS_LAYERS; layer++) {
    const base = layer * layerBytes;
    let tiltSum = 0;
    for (let i = 0; i < size * size; i++) {
      const off = base + i * 4;
      const nx = (normals[off] / 255) * 2 - 1;
      const ny = (normals[off + 1] / 255) * 2 - 1;
      const nz = (normals[off + 2] / 255) * 2 - 1;
      const len = Math.hypot(nx, ny, nz);
      assert.ok(nz > 0, `Layer ${layer} normal Z must stay positive`);
      assert.ok(Math.abs(len - 1.0) < 0.05, `Layer ${layer} normal must be near unit length (${len})`);
      assert.equal(normals[off + 3], 255);
      tiltSum += Math.hypot(nx, ny);
    }
    avgTilt.push(tiltSum / (size * size));
  }

  assert.ok(
    BIOME_LAYER_NORMAL_STRENGTHS[4] > BIOME_LAYER_NORMAL_STRENGTHS[2] &&
      BIOME_LAYER_NORMAL_STRENGTHS[2] > BIOME_LAYER_NORMAL_STRENGTHS[1] &&
      BIOME_LAYER_NORMAL_STRENGTHS[1] > BIOME_LAYER_NORMAL_STRENGTHS[0],
    'Expected strength ordering cliffRock > farmland > forest > grass'
  );
  assert.ok(
    avgTilt[4] > avgTilt[0] * 1.4,
    `Expected cliffRock normals (${avgTilt[4].toFixed(3)}) noticeably stronger than grass (${avgTilt[0].toFixed(3)})`
  );
});
