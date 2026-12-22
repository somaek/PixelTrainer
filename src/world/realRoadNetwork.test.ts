/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyOsmTransportationRoad,
  mergeOsmRoadsIntoControlRgba,
  OSM_ROAD_WATER_GUARD_BYTE,
  packSplatAndWaterMasks,
  promoteForestWeightInSplat,
} from './terrainChunkBuilder.ts';
import {
  CONTROL_TEXTURE_SIZE,
  FOLIAGE_INSTANCE_STRIDE,
  getControlTextureSizeForLod,
  LOD0_CONTROL_TEXTURE_SIZE,
  SPLAT_TEXTURE_SIZE,
  type BuildingFootprint,
} from './terrainTypes.ts';
import { scatterChunkFoliage } from './foliageScatterBuilder.ts';
import { buildChunkTownMesh } from './TownBuilder.ts';
import {
  createTerrainChunkMaterial,
  createTerrainSharedUniforms,
  TERRAIN_MATERIAL_CACHE_KEY,
} from './TerrainMaterial.ts';
import { BIOME_PALETTES } from './BiomeAtlas.ts';
import * as THREE from 'three';

function makeRectBuilding(cx: number, cz: number, w = 10, d = 8, h = 8): BuildingFootprint {
  const hx = w * 0.5;
  const hz = d * 0.5;
  return {
    rings: new Float32Array([cx - hx, cz - hz, cx + hx, cz - hz, cx + hx, cz + hz, cx - hx, cz + hz]),
    ringLengths: new Uint16Array([4]),
    baseY: 0,
    height: h,
  };
}

test('getControlTextureSizeForLod uses 512 on LOD 0 and 256 on LOD 1 & 2', () => {
  assert.equal(getControlTextureSizeForLod(0), LOD0_CONTROL_TEXTURE_SIZE);
  assert.equal(getControlTextureSizeForLod(0), 512);
  assert.equal(getControlTextureSizeForLod(1), CONTROL_TEXTURE_SIZE);
  assert.equal(getControlTextureSizeForLod(1), 256);
  assert.equal(getControlTextureSizeForLod(2), CONTROL_TEXTURE_SIZE);
  assert.equal(getControlTextureSizeForLod(2), 256);
});

test('classifyOsmTransportationRoad filters tunnels/non-roads and maps paved & unpaved widths', () => {
  // Skipped tunnels & non-road classes
  assert.equal(classifyOsmTransportationRoad({ class: 'secondary', brunnel: 'tunnel' }), null);
  assert.equal(classifyOsmTransportationRoad({ class: 'minor', brunnel: 'tunnel' }), null);
  for (const cls of ['rail', 'transit', 'ferry', 'aerialway', 'pier', 'steps']) {
    assert.equal(classifyOsmTransportationRoad({ class: cls }), null, `expected ${cls} to be skipped`);
  }
  assert.equal(classifyOsmTransportationRoad(undefined), null);
  assert.equal(classifyOsmTransportationRoad({}), null);

  // Unpaved tracks, paths, and explicitly unpaved minor/service roads
  assert.deepEqual(classifyOsmTransportationRoad({ class: 'track' }), {
    bucket: 'unpaved',
    widthM: 3.2,
    isBridge: false,
  });
  assert.deepEqual(classifyOsmTransportationRoad({ class: 'path', brunnel: 'bridge' }), {
    bucket: 'unpaved',
    widthM: 2.0,
    isBridge: true,
  });
  assert.deepEqual(classifyOsmTransportationRoad({ class: 'minor', surface: 'unpaved' }), {
    bucket: 'unpaved',
    widthM: 4.2,
    isBridge: false,
  });
  assert.deepEqual(classifyOsmTransportationRoad({ class: 'service', surface: 'unpaved' }), {
    bucket: 'unpaved',
    widthM: 4.2,
    isBridge: false,
  });

  // Paved classes
  assert.deepEqual(classifyOsmTransportationRoad({ class: 'motorway' }), {
    bucket: 'paved',
    widthM: 10.5,
    isBridge: false,
  });
  assert.deepEqual(classifyOsmTransportationRoad({ class: 'trunk', brunnel: 'bridge' }), {
    bucket: 'paved',
    widthM: 10.5,
    isBridge: true,
  });
  assert.deepEqual(classifyOsmTransportationRoad({ class: 'primary' }), {
    bucket: 'paved',
    widthM: 7.8,
    isBridge: false,
  });
  assert.deepEqual(classifyOsmTransportationRoad({ class: 'secondary' }), {
    bucket: 'paved',
    widthM: 7.8,
    isBridge: false,
  });
  assert.deepEqual(classifyOsmTransportationRoad({ class: 'tertiary' }), {
    bucket: 'paved',
    widthM: 6.4,
    isBridge: false,
  });
  assert.deepEqual(classifyOsmTransportationRoad({ class: 'minor' }), {
    bucket: 'paved',
    widthM: 5.2,
    isBridge: false,
  });
  assert.deepEqual(classifyOsmTransportationRoad({ class: 'service' }), {
    bucket: 'paved',
    widthM: 3.6,
    isBridge: false,
  });
});

test('mergeOsmRoadsIntoControlRgba copies RGB without alpha premult, guards water, allows bridges, and clears unpaved under paved', () => {
  const size = 4;
  const controlRgba = new Uint8Array(size * size * 4);
  const nonBridge = new Uint8Array(size * size * 4);
  const bridge = new Uint8Array(size * size * 4);

  // Pixel 0: dry, paved only (R=220, G=0, A=255 opaque canvas alpha must NOT leak into controlRgba.A)
  nonBridge.set([220, 0, 0, 255], 0);
  // Pixel 1: dry, unpaved only (R=0, G=190, A=255)
  nonBridge.set([0, 190, 0, 255], 4);
  // Pixel 2: junction (R=200 paved + G=180 unpaved -> paved wins, unpaved cleared to 0)
  nonBridge.set([200, 180, 0, 255], 8);
  // Pixel 3: strong anti-aliased paved over unpaved (R=150 paved + G=210 unpaved -> paved wins >= 128)
  nonBridge.set([150, 210, 0, 255], 12);
  // Pixel 4: water (> 0.30) with non-bridge paved road -> suppressed
  controlRgba[16 + 1] = OSM_ROAD_WATER_GUARD_BYTE + 20;
  nonBridge.set([255, 0, 0, 255], 16);
  // Pixel 5: water (> 0.30) with bridge paved road -> preserved!
  controlRgba[20 + 1] = 255;
  nonBridge.set([255, 0, 0, 255], 20);
  bridge.set([240, 0, 0, 255], 20);
  // Pixel 6: dry, faint paved anti-aliased edge (R=24) over full unpaved track (G=255) -> unpaved stays
  nonBridge.set([24, 255, 0, 255], 24);
  // Pixel 7: preserve existing R (GPX road) and G (water) untouched
  controlRgba[28 + 0] = 177;
  controlRgba[28 + 1] = 42;
  nonBridge.set([100, 0, 0, 255], 28);

  mergeOsmRoadsIntoControlRgba(controlRgba, size, nonBridge, bridge);

  assert.deepEqual([controlRgba[2], controlRgba[3]], [220, 0]);
  assert.deepEqual([controlRgba[6], controlRgba[7]], [0, 190]);
  assert.deepEqual([controlRgba[10], controlRgba[11]], [200, 0]);
  assert.deepEqual([controlRgba[14], controlRgba[15]], [150, 0]);
  assert.deepEqual([controlRgba[18], controlRgba[19]], [0, 0]);
  assert.deepEqual([controlRgba[22], controlRgba[23]], [240, 0]);
  assert.deepEqual([controlRgba[26], controlRgba[27]], [24, 255]);
  assert.equal(controlRgba[28], 177);
  assert.equal(controlRgba[29], 42);
  assert.equal(controlRgba[30], 100);
});

test('packSplatAndWaterMasks bilinearly upsamples 256x256 water mask to 512x512 LOD 0 controlRgba', () => {
  const biome = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const urbanWater = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  for (let z = 0; z < SPLAT_TEXTURE_SIZE; z++) {
    for (let x = 0; x < SPLAT_TEXTURE_SIZE; x++) {
      const o = (z * SPLAT_TEXTURE_SIZE + x) * 4;
      biome[o] = 255; // grass
      urbanWater[o + 1] = x >= 128 ? 255 : 0; // water on east half
    }
  }

  const splat = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const ctrl512 = new Uint8Array(LOD0_CONTROL_TEXTURE_SIZE * LOD0_CONTROL_TEXTURE_SIZE * 4);
  packSplatAndWaterMasks(biome, urbanWater, splat, ctrl512, LOD0_CONTROL_TEXTURE_SIZE);

  // Far west dry, far east wet, midpoint interpolated smoothly
  assert.equal(ctrl512[(256 * 512 + 10) * 4 + 1], 0);
  assert.equal(ctrl512[(256 * 512 + 500) * 4 + 1], 255);
  const midVal = ctrl512[(256 * 512 + 255) * 4 + 1];
  assert.ok(midVal > 0 && midVal < 255, `expected bilinear shoreline value at 512x512, got ${midVal}`);
});

test('foliage scatter and promoteForestWeightInSplat reject OSM paved/unpaved channels including ~2m tree halo at 512x512', () => {
  const controlSize = LOD0_CONTROL_TEXTURE_SIZE;
  const ctrl = new Uint8Array(controlSize * controlSize * 4);
  const splat = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  for (let i = 0; i < SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE; i++) {
    splat[i * 4] = 40;
    splat[i * 4 + 1] = 215; // dense forest
  }

  // Paint vertical OSM paved road around x = 128m (px = 256 in 512x512 over 256m chunk -> 0.5m/texel)
  for (let pz = 0; pz < controlSize; pz++) {
    for (let px = 252; px <= 260; px++) {
      ctrl[(pz * controlSize + px) * 4 + 2] = 255; // paved: x in [126..130]
    }
    // Paint horizontal OSM unpaved track around z = 64m (pz = 128)
    if (pz >= 125 && pz <= 131) {
      for (let px = 0; px < controlSize; px++) {
        ctrl[(pz * controlSize + px) * 4 + 3] = 255; // unpaved: z in [62.5..65.5]
      }
    }
  }

  const res = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM: 256,
    segments: 32,
    padHeights: new Float32Array(35 * 35),
    baseElevationM: 150,
    splatRgba: splat,
    controlSize,
    controlRgba: ctrl,
    biomeAridity: 0.1,
    densityScale: 1.0,
  });

  // No shrubs/rocks on paved road [126..130] or unpaved track [62.5..65.5]
  for (const buf of [res.shrub, res.rock]) {
    for (let i = 0; i < buf.length; i += FOLIAGE_INSTANCE_STRIDE) {
      const x = buf[i];
      const z = buf[i + 2];
      assert.ok(x < 125.6 || x > 130.4, `shrub/rock leaked onto OSM paved road at x=${x.toFixed(2)}`);
      assert.ok(z < 62.1 || z > 65.9, `shrub/rock leaked onto OSM unpaved track at z=${z.toFixed(2)}`);
    }
  }

  // Tall trees respect ~2m extra halo beyond the paved edge [126..130] -> clear [124.2..131.8]
  for (const buf of [res.broadleaf, res.conifer]) {
    for (let i = 0; i < buf.length; i += FOLIAGE_INSTANCE_STRIDE) {
      const x = buf[i];
      const z = buf[i + 2];
      assert.ok(x < 124.2 || x > 131.8, `tall tree trunk within ~2m halo of paved road at x=${x.toFixed(2)}`);
      assert.ok(z < 60.7 || z > 67.3, `tall tree trunk within ~2m halo of unpaved track at z=${z.toFixed(2)}`);
    }
  }

  // promoteForestWeightInSplat maps 256px splat coordinate (128, 10) -> 512px control coordinate (256, 20)
  const testSplat = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const pavedPixelIdx = 10 * SPLAT_TEXTURE_SIZE + 128;
  testSplat[pavedPixelIdx * 4] = 255;
  assert.equal(promoteForestWeightInSplat(testSplat, ctrl, pavedPixelIdx, 0.9, 0.05, controlSize), 0);
});

test('TownBuilder rejects building centroids landing on osmPaved > 0.55', () => {
  const segments = 16;
  const padHeights = new Float32Array((segments + 3) * (segments + 3)).fill(20);
  const ctrl = new Uint8Array(LOD0_CONTROL_TEXTURE_SIZE * LOD0_CONTROL_TEXTURE_SIZE * 4);

  // Paint a paved street down the center (u in [0.42..0.58])
  for (let pz = 0; pz < LOD0_CONTROL_TEXTURE_SIZE; pz++) {
    for (let px = 0; px < LOD0_CONTROL_TEXTURE_SIZE; px++) {
      const u = px / (LOD0_CONTROL_TEXTURE_SIZE - 1);
      if (u >= 0.42 && u <= 0.58) {
        ctrl[(pz * LOD0_CONTROL_TEXTURE_SIZE + px) * 4 + 2] = 220; // ~0.86 > 0.55
      }
    }
  }

  const onStreet = makeRectBuilding(50, 50, 10, 8, 8);
  const besideStreet = makeRectBuilding(25, 50, 10, 8, 8);
  const mesh = buildChunkTownMesh({
    minX: 0,
    minZ: 0,
    sizeM: 100,
    segments,
    padHeights,
    controlSize: LOD0_CONTROL_TEXTURE_SIZE,
    controlRgba: ctrl,
    buildings: [onStreet, besideStreet],
  });
  assert.ok(mesh);
  assert.equal(mesh.buildingCount, 1);
});

test('TerrainMaterial reads RGBA controlMap once, fades OSM roads 450->1400m, and lowers wet road roughness', () => {
  const dummyArr = new THREE.DataArrayTexture(new Uint8Array(4), 1, 1, 1);
  const dummyTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
  const uniforms = createTerrainSharedUniforms(dummyArr, dummyArr, BIOME_PALETTES.tuscany_warm);
  const mat = createTerrainChunkMaterial({
    sharedUniforms: uniforms,
    splatMap: dummyTex,
    controlMap: dummyTex,
    satMap: dummyTex,
    hasSatMap: false,
  });

  assert.equal(mat.customProgramCacheKey(), TERRAIN_MATERIAL_CACHE_KEY);
  const fakeShader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
    fragmentShader:
      '#include <common>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>\n#include <opaque_fragment>\n',
  };
  mat.onBeforeCompile(fakeShader as never, {} as never);

  const ctrlFetches = fakeShader.fragmentShader.match(/texture2D\(uControlMap,/g) ?? [];
  assert.equal(ctrlFetches.length, 1, `expected single uControlMap fetch, got ${ctrlFetches.length}`);
  assert.match(fakeShader.fragmentShader, /smoothstep\(450\.0,\s*1400\.0,\s*v2CamDist\)/);
  assert.match(fakeShader.fragmentShader, /v2OsmPaved/);
  assert.match(fakeShader.fragmentShader, /v2OsmUnpaved/);
  assert.match(fakeShader.fragmentShader, /mix\(0\.48,\s*0\.38,/);

  mat.dispose();
  dummyArr.dispose();
  dummyTex.dispose();
});
