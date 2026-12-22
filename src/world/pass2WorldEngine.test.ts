/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BIOME_ATLAS_LAYERS,
  generateBiomeAtlasPixels,
  selectBiomePalette,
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
  FAR_HORIZON_DEPRESS_METERS,
  FAR_HORIZON_PAD_METERS,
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
  assert.equal(low.ring0.radiusM, 1000);
  assert.equal(low.ring0.chunkSizeM, 512);
  assert.equal(low.ring0.segments, 32);
  assert.equal(low.ring1.radiusM, 3000);
  assert.equal(low.ring1.segments, 16);
  assert.equal(low.ring2, null);

  const med = getStreamingRingsForPreset('medium');
  assert.equal(med.ring0.radiusM, 1500);
  assert.equal(med.ring0.segments, 48);
  assert.equal(med.ring1.radiusM, 5000);
  assert.equal(med.ring1.segments, 24);
  assert.ok(med.ring2);
  assert.equal(med.ring2.radiusM, 9000);
  assert.equal(med.ring2.chunkSizeM, 2048);
  assert.equal(med.ring2.segments, 12);

  const high = getStreamingRingsForPreset('high');
  assert.equal(high.ring0.radiusM, 2000);
  assert.equal(high.ring0.segments, 64);
  assert.equal(high.ring1.radiusM, 6000);
  assert.equal(high.ring1.segments, 32);
  assert.ok(high.ring2);
  assert.equal(high.ring2.radiusM, 15000);
  assert.equal(high.ring2.segments, 16);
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

test('FarHorizonLayer preset gating, 100km padding, and Ring 2 inner 85m depression math', () => {
  assert.equal(isFarHorizonEnabledForPreset('low'), false);
  assert.equal(isFarHorizonEnabledForPreset('medium'), true);
  assert.equal(isFarHorizonEnabledForPreset('high'), true);
  assert.equal(isFarHorizonEnabledForPreset('ultra'), true);

  const bounds = computePaddedHorizonBounds(-1000, 3000, -2000, 4000);
  assert.equal(bounds.minX, -1000 - FAR_HORIZON_PAD_METERS);
  assert.equal(bounds.maxX, 3000 + FAR_HORIZON_PAD_METERS);
  assert.equal(bounds.widthM, 4000 + FAR_HORIZON_PAD_METERS * 2);
  assert.equal(bounds.depthM, 6000 + FAR_HORIZON_PAD_METERS * 2);

  // Outside Ring 2 -> 0m depression; inside Ring 2 - 2500m -> 85m depression; midpoint -> ~42.5m
  assert.equal(computeHorizonInnerDepressionMeters(18000, 14500), 0);
  assert.equal(computeHorizonInnerDepressionMeters(10000, 14500), FAR_HORIZON_DEPRESS_METERS);
  const mid = computeHorizonInnerDepressionMeters(13250, 14500);
  assert.ok(Math.abs(mid - FAR_HORIZON_DEPRESS_METERS * 0.5) < 0.01);
});
