/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyCropKind,
  classifyOpenMapTilesSplat,
} from './terrainChunkBuilder.ts';
import {
  FOLIAGE_TINT_OLIVE_BASE,
  FOLIAGE_TINT_ORCHARD_BASE,
  scatterChunkFoliage,
} from './foliageScatterBuilder.ts';
import {
  BIOME_ATLAS_LAYERS,
  BIOME_ATLAS_SIZE,
  BIOME_LAYER_NORMAL_STRENGTHS,
  generateBiomeAtlasPixels,
} from './BiomeAtlas.ts';
import {
  CONTROL_TEXTURE_SIZE,
  FOLIAGE_INSTANCE_STRIDE,
  SPLAT_TEXTURE_SIZE,
} from './terrainTypes.ts';
import { getFoliagePresetCapacities } from './FoliageScatter.ts';

function makeFlatPadHeights(segments: number, elev = 0): Float32Array {
  const arr = new Float32Array((segments + 3) * (segments + 3));
  arr.fill(elev);
  return arr;
}

function makeFarmlandSplat(): Uint8Array {
  const splat = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  for (let i = 0; i < SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE; i++) {
    splat[i * 4 + 2] = 255; // 100% farmland
  }
  return splat;
}

function makeForestSplat(): Uint8Array {
  const splat = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  for (let i = 0; i < SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE; i++) {
    splat[i * 4 + 1] = 255; // 100% forest
  }
  return splat;
}

test('classifyOpenMapTilesSplat restricts urban strictly to core urban classes', () => {
  for (const cls of ['residential', 'commercial', 'industrial', 'retail']) {
    assert.equal(classifyOpenMapTilesSplat('landuse', cls), 'urban');
  }
  for (const cls of ['suburb', 'neighbourhood', 'railway', 'hospital', 'school', 'stadium', 'cemetery']) {
    assert.equal(
      classifyOpenMapTilesSplat('landuse', cls),
      null,
      `Expected ${cls} NOT to be classified as urban cobbles`
    );
  }
});

test('classifyCropKind detects OpenFreeMap orchard and vineyard polygons from class and subclass', () => {
  assert.equal(classifyCropKind('landcover', 'farmland', 'orchard'), 1);
  assert.equal(classifyCropKind('landcover', 'farmland', 'vineyard'), 2);
  assert.equal(classifyCropKind('landcover', 'farmland', undefined), 0);
  assert.equal(classifyCropKind('landuse', 'orchard', undefined), 1);
  assert.equal(classifyCropKind('landuse', 'vineyard', undefined), 2);
  assert.equal(classifyCropKind('landuse', 'farmland', 'orchard'), 1);
  assert.equal(classifyCropKind('landuse', 'farmland', 'vineyard'), 2);
  assert.equal(classifyCropKind('landuse', 'residential', 'orchard'), 1);
  assert.equal(classifyCropKind('landcover', 'wood', undefined), 0);
});

test('scatterChunkFoliage places compact olive-tinted orchard grids inside cropMask=1 open farmland', () => {
  const cropMask = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE);
  cropMask.fill(1); // orchard

  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);
  // Paint a horizontal road band through the middle of the chunk
  for (let x = 0; x < CONTROL_TEXTURE_SIZE; x++) {
    for (let z = 122; z <= 134; z++) {
      controlRgba[(z * CONTROL_TEXTURE_SIZE + x) * 4] = 255;
    }
  }

  const res = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM: 256,
    segments: 16,
    padHeights: makeFlatPadHeights(16),
    baseElevationM: 400,
    splatRgba: makeFarmlandSplat(),
    controlRgba,
    cropMask,
    biomeAridity: 0.68, // Mediterranean arid -> silvery olive-sage tint
    densityScale: 1.0,
  });

  const treeCount = res.broadleaf.length / FOLIAGE_INSTANCE_STRIDE;
  assert.ok(treeCount >= 180 && treeCount <= 680, `Expected dense orchard grid, got ${treeCount}`);
  assert.equal(res.conifer.length, 0, 'Orchard should not spawn conifers');

  for (let i = 0; i < treeCount; i++) {
    const o = i * FOLIAGE_INSTANCE_STRIDE;
    const scale = res.broadleaf[o + 3];
    const tint = res.broadleaf[o + 5];
    const z = res.broadleaf[o + 2];
    assert.ok(scale >= 0.34 && scale <= 0.55, `Expected compact orchard scale, got ${scale}`);
    assert.ok(
      tint >= FOLIAGE_TINT_OLIVE_BASE && tint < FOLIAGE_TINT_ORCHARD_BASE,
      `Expected silvery olive-sage tint encoding, got ${tint}`
    );
    assert.ok(z < 121.5 || z > 135.0, `Expected orchard trees to respect road mask, got z=${z}`);
  }
});

test('scatterChunkFoliage places parallel vineyard rows inside cropMask=2', () => {
  const cropMask = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE);
  cropMask.fill(2); // vineyard

  const res = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM: 256,
    segments: 16,
    padHeights: makeFlatPadHeights(16),
    baseElevationM: 400,
    splatRgba: makeFarmlandSplat(),
    controlRgba: new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4),
    cropMask,
    biomeAridity: 0.55,
    densityScale: 1.0,
  });

  assert.equal(res.broadleaf.length, 0, 'Vineyard should not spawn full trees');
  assert.equal(res.conifer.length, 0, 'Vineyard should not spawn conifers');
  const vineCount = res.shrub.length / FOLIAGE_INSTANCE_STRIDE;
  assert.ok(vineCount >= 200, `Expected neat vineyard shrub rows, got ${vineCount}`);
  for (let i = 0; i < vineCount; i++) {
    const s = res.shrub[i * FOLIAGE_INSTANCE_STRIDE + 3];
    assert.ok(s >= 0.95 && s <= 1.32, `Expected 1.1-1.5m vine cluster scale, got ${s}`);
  }
});

test('tree and billboard scales are clamped without double distantBoost stacking', () => {
  const splat = makeForestSplat();
  const ctrl = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);

  const lod0 = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM: 256,
    segments: 16,
    padHeights: makeFlatPadHeights(16),
    baseElevationM: 100,
    splatRgba: splat,
    controlRgba: ctrl,
    biomeAridity: 0.05,
    treeHeightScale: 1.65,
    coniferRatio: 0.5,
    densityScale: 1.0,
  });
  for (let i = 0; i < lod0.broadleaf.length / FOLIAGE_INSTANCE_STRIDE; i++) {
    const s = lod0.broadleaf[i * FOLIAGE_INSTANCE_STRIDE + 3];
    assert.ok(s >= 0.65 && s <= 1.251, `LOD 0 broadleaf scale out of bounds: ${s}`);
  }
  for (let i = 0; i < lod0.conifer.length / FOLIAGE_INSTANCE_STRIDE; i++) {
    const s = lod0.conifer[i * FOLIAGE_INSTANCE_STRIDE + 3];
    assert.ok(s >= 0.75 && s <= 1.481, `LOD 0 conifer scale out of bounds: ${s}`);
  }

  const lod1 = scatterChunkFoliage({
    lod: 1,
    minX: 0,
    minZ: 0,
    sizeM: 512,
    segments: 16,
    padHeights: makeFlatPadHeights(16),
    baseElevationM: 100,
    splatRgba: splat,
    controlRgba: ctrl,
    biomeAridity: 0.05,
    treeHeightScale: 1.65,
    coniferRatio: 0.5,
    densityScale: 1.0,
  });
  for (let i = 0; i < lod1.broadleaf.length / FOLIAGE_INSTANCE_STRIDE; i++) {
    const s = lod1.broadleaf[i * FOLIAGE_INSTANCE_STRIDE + 3];
    assert.ok(s >= 0.75 && s <= 1.281, `LOD 1 billboard scale out of bounds: ${s}`);
  }
  for (let i = 0; i < lod1.conifer.length / FOLIAGE_INSTANCE_STRIDE; i++) {
    const s = lod1.conifer[i * FOLIAGE_INSTANCE_STRIDE + 3];
    assert.ok(s >= 0.75 && s <= 1.281, `LOD 1 billboard scale out of bounds: ${s}`);
  }

  const ultraCaps = getFoliagePresetCapacities('ultra');
  const totalUltra =
    ultraCaps.broadleafMax +
    ultraCaps.coniferMax +
    ultraCaps.shrubMax +
    ultraCaps.rockMax +
    ultraCaps.billboardMax +
    ultraCaps.farmPropMax;
  assert.ok(totalUltra <= 26000, `Ultra foliage budget must stay <= 26000, got ${totalUltra}`);
});

test('farmland atlas layer softens furrow stripe amplitude while preserving normal strength ordering', () => {
  const albedo = generateBiomeAtlasPixels();
  assert.equal(albedo.length, BIOME_ATLAS_SIZE * BIOME_ATLAS_SIZE * BIOME_ATLAS_LAYERS * 4);
  assert.ok(
    BIOME_LAYER_NORMAL_STRENGTHS[4] > BIOME_LAYER_NORMAL_STRENGTHS[2] &&
      BIOME_LAYER_NORMAL_STRENGTHS[2] > BIOME_LAYER_NORMAL_STRENGTHS[1] &&
      BIOME_LAYER_NORMAL_STRENGTHS[1] > BIOME_LAYER_NORMAL_STRENGTHS[0]
  );

  // Measure column-averaged luminance spread in layer 2 (farmland): softened furrows stay modest
  const layer2Off = 2 * BIOME_ATLAS_SIZE * BIOME_ATLAS_SIZE * 4;
  let minCol = Infinity;
  let maxCol = -Infinity;
  for (let x = 0; x < BIOME_ATLAS_SIZE; x++) {
    let sum = 0;
    for (let y = 0; y < BIOME_ATLAS_SIZE; y++) {
      const o = layer2Off + (y * BIOME_ATLAS_SIZE + x) * 4;
      sum += (albedo[o] * 0.299 + albedo[o + 1] * 0.587 + albedo[o + 2] * 0.114) / 255;
    }
    const avg = sum / BIOME_ATLAS_SIZE;
    if (avg < minCol) minCol = avg;
    if (avg > maxCol) maxCol = avg;
  }
  const spread = maxCol - minCol;
  assert.ok(
    spread < 0.16,
    `Expected softened farmland column furrow spread < 0.16, got ${spread.toFixed(4)}`
  );
});
