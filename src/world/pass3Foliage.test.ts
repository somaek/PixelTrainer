/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { scatterChunkFoliage } from './foliageScatterBuilder.ts';
import {
  applySphericalCanopyNormals,
  FoliagePoolSlotAllocator,
  getFoliagePresetCapacities,
} from './FoliageScatter.ts';
import {
  RoadsideGrassRing,
  buildGrassRingBaseOffsets,
  evaluateExactTerrainTriangleHeight,
  getGrassRingPresetConfig,
} from './RoadsideGrassRing.ts';
import { BIOME_PALETTES } from './BiomeAtlas.ts';
import { buildTerrainChunkPayload } from './terrainChunkBuilder.ts';
import {
  collectChunkPayloadTransferables,
  CONTROL_TEXTURE_SIZE,
  FOLIAGE_INSTANCE_STRIDE,
  SPLAT_TEXTURE_SIZE,
} from './terrainTypes.ts';

function makeFlatHeights(segments: number, elev = 10): Float32Array {
  const padDim = segments + 3;
  const arr = new Float32Array(padDim * padDim);
  arr.fill(elev);
  return arr;
}

function makeUniformSplat(r: number, g: number, b: number, a: number): Uint8Array {
  const buf = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  for (let i = 0; i < SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE; i++) {
    const o = i * 4;
    buf[o] = r;
    buf[o + 1] = g;
    buf[o + 2] = b;
    buf[o + 3] = a;
  }
  return buf;
}

function makeUniformControl(roadByte: number, waterByte: number, osmPavedByte = 0, osmUnpavedByte = 0): Uint8Array {
  const buf = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);
  for (let i = 0; i < CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE; i++) {
    const o = i * 4;
    buf[o] = roadByte;
    buf[o + 1] = waterByte;
    buf[o + 2] = osmPavedByte;
    buf[o + 3] = osmUnpavedByte;
  }
  return buf;
}

test('scatterChunkFoliage enforces hard rejections on water, roadbed, urban, and steep slopes (> 42 deg)', () => {
  const segments = 32;
  const sizeM = 512;
  const flatHeights = makeFlatHeights(segments, 25);
  const forestSplat = makeUniformSplat(0, 255, 0, 0);

  // 1. Water rejection (waterMask > 0.02 -> byte > 5)
  const waterCtrl = makeUniformControl(0, 20);
  const waterResult = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM,
    segments,
    padHeights: flatHeights,
    baseElevationM: 100,
    splatRgba: forestSplat,
    controlRgba: waterCtrl,
    biomeAridity: 0.15,
    densityScale: 1.0,
  });
  assert.equal(waterResult.broadleaf.length, 0);
  assert.equal(waterResult.conifer.length, 0);
  assert.equal(waterResult.shrub.length, 0);
  assert.equal(waterResult.rock.length, 0);

  // 2. Roadbed rejection (roadMask > 0.85 -> byte >= 220)
  const roadCtrl = makeUniformControl(235, 0);
  const roadResult = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM,
    segments,
    padHeights: flatHeights,
    baseElevationM: 100,
    splatRgba: forestSplat,
    controlRgba: roadCtrl,
    biomeAridity: 0.15,
    densityScale: 1.0,
  });
  assert.equal(roadResult.broadleaf.length, 0);
  assert.equal(roadResult.conifer.length, 0);
  assert.equal(roadResult.shrub.length, 0);
  assert.equal(roadResult.rock.length, 0);

  // 3. Urban rejection (urban > 0.55)
  const urbanSplat = makeUniformSplat(80, 0, 0, 175);
  const dryCtrl = makeUniformControl(0, 0);
  const urbanResult = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM,
    segments,
    padHeights: flatHeights,
    baseElevationM: 100,
    splatRgba: urbanSplat,
    controlRgba: dryCtrl,
    biomeAridity: 0.15,
    densityScale: 1.0,
  });
  assert.equal(urbanResult.broadleaf.length, 0);
  assert.equal(urbanResult.conifer.length, 0);
  assert.equal(urbanResult.shrub.length, 0);
  assert.equal(urbanResult.rock.length, 0);

  // 4. Steep slope rejection (> 48 deg; tan(55 deg) ≈ 1.43)
  const padDim = segments + 3;
  const cellM = sizeM / segments;
  const cliffHeights = new Float32Array(padDim * padDim);
  const hillsideHeights = new Float32Array(padDim * padDim);
  for (let gz = 0; gz < padDim; gz++) {
    for (let gx = 0; gx < padDim; gx++) {
      cliffHeights[gz * padDim + gx] = gx * cellM * 1.45; // ~55.4 deg slope everywhere
      hillsideHeights[gz * padDim + gx] = gx * cellM * 1.0; // 45.0 deg slope (<= 48 deg)
    }
  }
  const cliffResult = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM,
    segments,
    padHeights: cliffHeights,
    baseElevationM: 100,
    splatRgba: forestSplat,
    controlRgba: dryCtrl,
    biomeAridity: 0.15,
    densityScale: 1.0,
  });
  assert.equal(cliffResult.broadleaf.length, 0);
  assert.equal(cliffResult.conifer.length, 0);
  assert.equal(cliffResult.shrub.length, 0);
  assert.equal(cliffResult.rock.length, 0);

  const hillsideResult = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM,
    segments,
    padHeights: hillsideHeights,
    baseElevationM: 100,
    splatRgba: forestSplat,
    controlRgba: dryCtrl,
    biomeAridity: 0.15,
    densityScale: 1.0,
  });
  assert.ok(
    hillsideResult.broadleaf.length + hillsideResult.conifer.length + hillsideResult.shrub.length > 0,
    'Expected 45 deg vegetated hillside to retain foliage under 48 deg cutoff'
  );
});

test('scatterChunkFoliage enforces open farmland rule (zero interior trees, border hedgerows only)', () => {
  const segments = 32;
  const sizeM = 512;
  const flatHeights = makeFlatHeights(segments, 15);
  const dryCtrl = makeUniformControl(0, 0);

  // Pure open farmland (no edges): 0 trees, 0 shrubs, 0 rocks
  const pureFarmSplat = makeUniformSplat(20, 0, 235, 0);
  const pureFarmRes = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM,
    segments,
    padHeights: flatHeights,
    baseElevationM: 80,
    splatRgba: pureFarmSplat,
    controlRgba: dryCtrl,
    biomeAridity: 0.2,
    densityScale: 1.0,
  });
  assert.equal(pureFarmRes.broadleaf.length, 0);
  assert.equal(pureFarmRes.conifer.length, 0);
  assert.equal(pureFarmRes.shrub.length, 0);
  assert.equal(pureFarmRes.rock.length, 0);

  // Split chunk: left half open farmland (x < 256), right half grass (x >= 256)
  // Expect hedgerow shrubs along the x ≈ 256 boundary and ZERO trees inside farmland half
  const splitSplat = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  for (let pz = 0; pz < SPLAT_TEXTURE_SIZE; pz++) {
    for (let px = 0; px < SPLAT_TEXTURE_SIZE; px++) {
      const o = (pz * SPLAT_TEXTURE_SIZE + px) * 4;
      if (px < SPLAT_TEXTURE_SIZE / 2) {
        splitSplat[o] = 15;
        splitSplat[o + 1] = 0;
        splitSplat[o + 2] = 240; // farmland
        splitSplat[o + 3] = 0;
      } else {
        splitSplat[o] = 255; // grass
        splitSplat[o + 1] = 0;
        splitSplat[o + 2] = 0;
        splitSplat[o + 3] = 0;
      }
    }
  }

  const splitRes = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM,
    segments,
    padHeights: flatHeights,
    baseElevationM: 80,
    splatRgba: splitSplat,
    controlRgba: dryCtrl,
    biomeAridity: 0.2,
    densityScale: 1.0,
  });

  // Verify ZERO trees appear in the farmland half (x < 252)
  for (const buf of [splitRes.broadleaf, splitRes.conifer]) {
    for (let i = 0; i < buf.length; i += FOLIAGE_INSTANCE_STRIDE) {
      assert.ok(buf[i] >= 252, `Expected no trees in open farmland, found tree at x=${buf[i]}`);
    }
  }
  // Verify hedgerow shrubs exist near the sharp farmland boundary (x in [240..256])
  let borderShrubs = 0;
  for (let i = 0; i < splitRes.shrub.length; i += FOLIAGE_INSTANCE_STRIDE) {
    const x = splitRes.shrub[i];
    if (x >= 240 && x <= 256) borderShrubs++;
    if (x < 236) {
      assert.fail(`Expected no interior farmland shrubs far from border, found shrub at x=${x}`);
    }
  }
  assert.ok(borderShrubs > 0, `Expected hedgerow shrubs along farmland border, got ${borderShrubs}`);
});

test('scatterChunkFoliage boosts roadside shrub density in [0.18..0.75] band and shifts smoothly with aridity', () => {
  const segments = 32;
  const sizeM = 512;
  const flatHeights = makeFlatHeights(segments, 20);
  const grassSplat = makeUniformSplat(255, 0, 0, 0);

  const openGrassCtrl = makeUniformControl(0, 0);
  const roadsideBandCtrl = makeUniformControl(Math.round(0.45 * 255), 0);

  const openRes = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM,
    segments,
    padHeights: flatHeights,
    baseElevationM: 120,
    splatRgba: grassSplat,
    controlRgba: openGrassCtrl,
    biomeAridity: 0.2,
    densityScale: 1.0,
  });
  const roadsideRes = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM,
    segments,
    padHeights: flatHeights,
    baseElevationM: 120,
    splatRgba: grassSplat,
    controlRgba: roadsideBandCtrl,
    biomeAridity: 0.2,
    densityScale: 1.0,
  });
  assert.ok(
    roadsideRes.shrub.length > openRes.shrub.length * 1.8,
    `Expected roadside shrub boost (${roadsideRes.shrub.length} vs ${openRes.shrub.length})`
  );

  // Aridity cutoff: wet Flanders (0.05) vs arid Spain/Colorado (0.95)
  const forestSplat = makeUniformSplat(60, 195, 0, 0);
  const wetRes = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM,
    segments,
    padHeights: flatHeights,
    baseElevationM: 300,
    splatRgba: forestSplat,
    controlRgba: openGrassCtrl,
    biomeAridity: 0.05,
    densityScale: 1.0,
  });
  const aridRes = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM,
    segments,
    padHeights: flatHeights,
    baseElevationM: 300,
    splatRgba: forestSplat,
    controlRgba: openGrassCtrl,
    biomeAridity: 0.95,
    densityScale: 1.0,
  });

  const wetTrees = (wetRes.broadleaf.length + wetRes.conifer.length) / FOLIAGE_INSTANCE_STRIDE;
  const aridTrees = (aridRes.broadleaf.length + aridRes.conifer.length) / FOLIAGE_INSTANCE_STRIDE;
  const wetRocks = wetRes.rock.length / FOLIAGE_INSTANCE_STRIDE;
  const aridRocks = aridRes.rock.length / FOLIAGE_INSTANCE_STRIDE;
  const wetShrubs = wetRes.shrub.length / FOLIAGE_INSTANCE_STRIDE;
  const aridShrubs = aridRes.shrub.length / FOLIAGE_INSTANCE_STRIDE;

  assert.ok(wetTrees > aridTrees * 3, `Expected wet biome trees (${wetTrees}) >> arid trees (${aridTrees})`);
  assert.ok(aridRocks > wetRocks * 2, `Expected arid biome boulders (${aridRocks}) >> wet boulders (${wetRocks})`);
  assert.ok(aridShrubs > wetShrubs, `Expected arid scrub shrubs (${aridShrubs}) > wet forest shrubs (${wetShrubs})`);

  // Determinism & LOD 2 empty check
  const wetRepeat = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM,
    segments,
    padHeights: flatHeights,
    baseElevationM: 300,
    splatRgba: forestSplat,
    controlRgba: openGrassCtrl,
    biomeAridity: 0.05,
    densityScale: 1.0,
  });
  assert.deepEqual(wetRes.broadleaf, wetRepeat.broadleaf);
  assert.deepEqual(wetRes.conifer, wetRepeat.conifer);

  const lod2Res = scatterChunkFoliage({
    lod: 2,
    minX: 0,
    minZ: 0,
    sizeM: 2048,
    segments: 16,
    padHeights: makeFlatHeights(16, 20),
    baseElevationM: 300,
    splatRgba: forestSplat,
    controlRgba: openGrassCtrl,
    biomeAridity: 0.05,
    densityScale: 1.0,
  });
  assert.equal(lod2Res.broadleaf.length, 0);
  assert.equal(lod2Res.conifer.length, 0);
  assert.equal(lod2Res.shrub.length, 0);
  assert.equal(lod2Res.rock.length, 0);
});

test('applySphericalCanopyNormals bends leaf-card normals smoothly outward with upward bias', () => {
  const geo = new THREE.PlaneGeometry(2, 2, 1, 1);
  geo.translate(2, 5, 0); // positioned east of center (0, 5, 0)
  const center = new THREE.Vector3(0, 5, 0);
  applySphericalCanopyNormals(geo, center, 0.3);

  const pos = geo.getAttribute('position');
  const norm = geo.getAttribute('normal');
  assert.equal(norm.count, pos.count);

  for (let i = 0; i < norm.count; i++) {
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    const len = Math.hypot(nx, ny, nz);
    assert.ok(Math.abs(len - 1) < 1e-4, `Expected unit normal, got len=${len}`);
    // Vertices are on +X side of center, so normal must point outward (+X)
    assert.ok(nx > 0.3, `Expected outward +X normal, got nx=${nx}`);
    // At y == center.y, upward bias ensures ny > 0
    if (Math.abs(pos.getY(i) - center.y) < 1e-4) {
      assert.ok(ny > 0.15, `Expected upward-biased normal, got ny=${ny}`);
    }
  }
  geo.dispose();
});

test('FoliagePoolSlotAllocator maintains contiguous zero-fragmentation slots across chunk mounts and evictions', () => {
  const pool = new FoliagePoolSlotAllocator(100);
  const a = pool.allocate('c0', 30);
  const b = pool.allocate('c1', 40);
  const c = pool.allocate('c2', 20);
  assert.deepEqual(a, { key: 'c0', start: 0, count: 30 });
  assert.deepEqual(b, { key: 'c1', start: 30, count: 40 });
  assert.deepEqual(c, { key: 'c2', start: 70, count: 20 });
  assert.equal(pool.getActiveCount(), 90);

  // Evict middle chunk c1 -> c2 compacts seamlessly down to start=30
  const moved = pool.remove('c1');
  assert.deepEqual(moved, { dstStart: 30, srcStart: 70, srcEnd: 90, removedCount: 40 });
  assert.equal(pool.getActiveCount(), 50);
  assert.equal(pool.hasChunk('c1'), false);
  assert.deepEqual(pool.getSpan('c2'), { key: 'c2', start: 30, count: 20 });

  // New allocation reuses freed capacity without leaking
  const d = pool.allocate('c3', 60); // clamps to remaining 50
  assert.deepEqual(d, { key: 'c3', start: 50, count: 50 });
  assert.equal(pool.getActiveCount(), 100);
});

test('Toroidal grass ring preset configs and stratified base offsets match Pass 3 specs', () => {
  assert.deepEqual(getGrassRingPresetConfig('low'), { count: 4000, boxSizeM: 96, halfExtentM: 48 });
  assert.deepEqual(getGrassRingPresetConfig('medium'), { count: 9000, boxSizeM: 120, halfExtentM: 60 });
  assert.deepEqual(getGrassRingPresetConfig('high'), { count: 16000, boxSizeM: 140, halfExtentM: 70 });
  assert.deepEqual(getGrassRingPresetConfig('ultra'), { count: 16000, boxSizeM: 140, halfExtentM: 70 });

  const offsets = buildGrassRingBaseOffsets(4000, 90);
  assert.equal(offsets.length, 4000 * 3);
  for (let i = 0; i < 4000; i++) {
    const ox = offsets[i * 3];
    const oz = offsets[i * 3 + 1];
    const seed = offsets[i * 3 + 2];
    assert.ok(ox >= -45 && ox <= 45, `offsetX out of bounds: ${ox}`);
    assert.ok(oz >= -45 && oz <= 45, `offsetZ out of bounds: ${oz}`);
    assert.ok(seed >= 0 && seed < 1, `seed out of bounds: ${seed}`);
  }

  // Preset foliage density scales monotonically from low -> ultra
  assert.ok(getFoliagePresetCapacities('low').densityScale < getFoliagePresetCapacities('medium').densityScale);
  assert.ok(getFoliagePresetCapacities('medium').densityScale < getFoliagePresetCapacities('high').densityScale);
  assert.ok(getFoliagePresetCapacities('high').densityScale <= getFoliagePresetCapacities('ultra').densityScale);
});

test('buildTerrainChunkPayload populates transferable foliage scatter buffers', () => {
  const splat = makeUniformSplat(40, 215, 0, 0);
  const ctrl = makeUniformControl(0, 0);
  const payload = buildTerrainChunkPayload({
    request: {
      requestId: 1,
      chunkKey: 'l0:0:0',
      lod: 0,
      minX: 0,
      minZ: 0,
      sizeM: 512,
      segments: 32,
      originLat: 46.0,
      originLon: 7.0,
      baseElevationM: 400,
      roadSegments: [],
      biomeAridity: 0.15,
      densityScale: 1.0,
    },
    elevationSampler: { sampleLocalY: () => 12 },
    splatRgba: splat,
    controlRgba: ctrl,
    stats: {
      buildMs: 0,
      demTilesFetched: 0,
      demTilesCached: 0,
      mvtTilesFetched: 0,
      mvtTilesCached: 0,
      usedFallbackDem: false,
      usedFallbackMvt: false,
    },
  });

  assert.ok(payload.foliage.broadleaf.length + payload.foliage.conifer.length > 0);
  assert.equal(payload.foliage.broadleaf.length % FOLIAGE_INSTANCE_STRIDE, 0);
  assert.equal(payload.foliage.conifer.length % FOLIAGE_INSTANCE_STRIDE, 0);

  const transferables = collectChunkPayloadTransferables(payload);
  assert.ok(transferables.includes(payload.foliage.broadleaf.buffer));
  assert.ok(transferables.includes(payload.foliage.conifer.buffer));
  assert.ok(transferables.includes(payload.foliage.shrub.buffer));
  assert.ok(transferables.includes(payload.foliage.rock.buffer));
  assert.ok(payload.vertexHeightsF32);
  assert.equal(payload.vertexHeightsF32.length, (32 + 1) * (32 + 1));
  assert.ok(transferables.includes(payload.vertexHeightsF32.buffer));
});

test('evaluateExactTerrainTriangleHeight matches buildTerrainChunkPayload mesh triangles to < 1e-4m at 1200m+ mountain elevation', () => {
  const segments = 24;
  const sizeM = 512;
  const splat = makeUniformSplat(255, 0, 0, 0);
  const ctrl = makeUniformControl(0, 0);

  // Steep mountain embankment + concave roadside ditch at ~1200m elevation
  const payload = buildTerrainChunkPayload({
    request: {
      requestId: 2,
      chunkKey: 'l0:1:-1',
      lod: 0,
      minX: 512,
      minZ: -512,
      sizeM,
      segments,
      originLat: 45.09,
      originLon: 6.07,
      baseElevationM: 1200,
      roadSegments: [],
      biomeAridity: 0.48,
      densityScale: 1.0,
    },
    elevationSampler: {
      sampleLocalY: (wx, wz) => {
        const dx = wx - 700;
        const slope = dx * 0.55; // ~29 deg mountain grade
        const ditch = -2.4 * Math.exp(-((dx + 8) * (dx + 8)) / 48);
        return 1200 + slope + ditch + Math.sin(wz * 0.04) * 3.5;
      },
    },
    splatRgba: splat,
    controlRgba: ctrl,
    stats: {
      buildMs: 0,
      demTilesFetched: 0,
      demTilesCached: 0,
      mvtTilesFetched: 0,
      mvtTilesCached: 0,
      usedFallbackDem: false,
      usedFallbackMvt: false,
    },
  });

  const vHeights = payload.vertexHeightsF32;
  assert.ok(vHeights);
  assert.equal(vHeights.length, (segments + 1) * (segments + 1));

  // Verify every quad interior sample (both triangle halves) matches exact triangle plane interpolation
  const sampleFracs = [0.15, 0.35, 0.5, 0.72, 0.88];
  const vertDim = segments + 1;
  for (let iz = 0; iz < segments; iz += 3) {
    for (let ix = 0; ix < segments; ix += 3) {
      const i00 = iz * vertDim + ix;
      const y00 = payload.positions[i00 * 3 + 1];
      const y10 = payload.positions[(i00 + 1) * 3 + 1];
      const y01 = payload.positions[(i00 + vertDim) * 3 + 1];
      const y11 = payload.positions[(i00 + vertDim + 1) * 3 + 1];

      for (const tx of sampleFracs) {
        for (const tz of sampleFracs) {
          const u = (ix + tx) / segments;
          const v = (iz + tz) / segments;
          const evalRes = evaluateExactTerrainTriangleHeight(vHeights, segments, sizeM, u, v);
          const expectedY =
            tx + tz <= 1
              ? y00 + (y10 - y00) * tx + (y01 - y00) * tz
              : y11 + (y01 - y11) * (1 - tx) + (y10 - y11) * (1 - tz);
          assert.ok(
            Math.abs(evalRes.y - expectedY) < 1e-4,
            `Triangle height mismatch at quad (${ix},${iz}) t=(${tx},${tz}): got ${evalRes.y}, expected ${expectedY}`
          );
        }
      }
    }
  }
});

test('RoadsideGrassRing vertex shader uses exact texelFetch triangles and slope-aware sink without uphill shoulder lift', () => {
  const ring = new RoadsideGrassRing(BIOME_PALETTES.alps_alpine, 'low');
  const mesh = ring.root.children[0] as THREE.InstancedMesh;
  const mat = mesh.material as THREE.MeshStandardMaterial;
  const fakeShader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader:
      '#include <common>\nvoid main() {\n#include <beginnormal_vertex>\n#include <begin_vertex>\n#include <project_vertex>\n}',
    fragmentShader:
      '#include <common>\nvoid main() {\n#include <color_fragment>\n#include <opaque_fragment>\n}',
  };
  mat.onBeforeCompile(fakeShader as never, {} as never);

  assert.match(fakeShader.vertexShader, /texelFetch\(uHeightMaps\[0\]/);
  assert.match(fakeShader.vertexShader, /evalGrassTerrainTri/);
  assert.match(fakeShader.vertexShader, /slopeDropM/);
  assert.doesNotMatch(fakeShader.vertexShader, /grassShoulderLiftY/);

  const cam = new THREE.Vector3(100, 10, -200);
  const wrap = ring.getWrapCenterXZ(cam, 0, -1);
  assert.ok(wrap.z < cam.z, 'Expected forward-biased grass wrap center ahead of camera');
  assert.equal(wrap.x, cam.x);

  ring.dispose();
});

