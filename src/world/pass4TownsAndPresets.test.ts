/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import {
  FACADE_ATLAS_SIZE,
  FACADE_ATLAS_GRID,
  FACADE_CELL_SIZE,
  REGIONAL_FACADE_SPECS,
  getRegionalFacadeSpec,
  atlasCellToCanvasOrigin,
} from './FacadeAtlas.ts';
import {
  TOWN_BASEMENT_SINK_METERS,
  TOWN_WALL_TILE_WIDTH_M,
  TOWN_WALL_TILE_HEIGHT_M,
  computeOrientedBuildingBox,
  computePitchedRidgeHeight,
  buildChunkTownMesh,
} from './TownBuilder.ts';
import {
  TOWN_MATERIAL_CACHE_KEY,
  createTownSharedUniforms,
  applyPaletteToTownUniforms,
  createTownAtlasMaterial,
} from './TownMaterial.ts';
import { BIOME_PALETTES } from './BiomeAtlas.ts';
import {
  CONTROL_TEXTURE_SIZE,
  SPLAT_TEXTURE_SIZE,
  collectChunkPayloadTransferables,
  type BuildingFootprint,
  type ChunkRequest,
} from './terrainTypes.ts';
import { buildTerrainChunkPayload } from './terrainChunkBuilder.ts';
import {
  WORLD_ENGINE_V2_PRESETS,
  getWorldEngineV2PresetConfig,
  computeV2PresetPixelRatio,
} from '../game/render3d/graphicsPresets.ts';

function makeFlatPadHeights(segments: number, heightY = 100): Float32Array {
  const padDim = segments + 3;
  const arr = new Float32Array(padDim * padDim);
  arr.fill(heightY);
  return arr;
}

function makeSlopedPadHeights(
  segments: number,
  minX: number,
  sizeM: number,
  slopePerM: number,
  baseY = 100
): Float32Array {
  const padDim = segments + 3;
  const arr = new Float32Array(padDim * padDim);
  const step = sizeM / segments;
  for (let gz = 0; gz < padDim; gz++) {
    for (let gx = 0; gx < padDim; gx++) {
      const wx = minX + (gx - 1) * step;
      arr[gz * padDim + gx] = baseY + wx * slopePerM;
    }
  }
  return arr;
}

function makeRectBuilding(
  cx: number,
  cz: number,
  widthX: number,
  depthZ: number,
  height = 8,
  baseY = 0
): BuildingFootprint {
  const hx = widthX * 0.5;
  const hz = depthZ * 0.5;
  return {
    rings: new Float32Array([
      cx - hx, cz - hz,
      cx + hx, cz - hz,
      cx + hx, cz + hz,
      cx - hx, cz + hz,
    ]),
    ringLengths: new Uint16Array([4]),
    baseY,
    height,
  };
}

test('FacadeAtlas defines 1024x1024 4x4 regional specs and flips UV row to Canvas2D Y', () => {
  assert.equal(FACADE_ATLAS_SIZE, 1024);
  assert.equal(FACADE_ATLAS_GRID, 4);
  assert.equal(FACADE_CELL_SIZE, 256);

  const biomes = ['flanders_wet', 'tuscany_warm', 'alps_alpine', 'arid_high_plains'] as const;
  for (const biome of biomes) {
    const spec = getRegionalFacadeSpec(biome);
    assert.equal(spec.biomeId, biome);
    assert.equal(spec.wallColors.length, 4);
    assert.equal(spec.roofPalette.length, 4);
    assert.equal(spec.preferredRoofCols.length, 4);
    assert.ok(REGIONAL_FACADE_SPECS[biome]);
  }

  // WebGL flipY=true: row 0 sits at bottom of canvas (py=768), row 3 sits at top (py=0)
  assert.deepEqual(atlasCellToCanvasOrigin(0, 0), { px: 0, py: 768 });
  assert.deepEqual(atlasCellToCanvasOrigin(2, 1), { px: 512, py: 512 });
  assert.deepEqual(atlasCellToCanvasOrigin(3, 3), { px: 768, py: 0 });
});

test('TownBuilder rejects footprints in water (> 0.05) or roadbed (> 0.72)', () => {
  const segments = 16;
  const padHeights = makeFlatPadHeights(segments, 50);
  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);

  // Paint water on the left half (u < 0.45) and roadbed on the right half (u > 0.55)
  for (let z = 0; z < CONTROL_TEXTURE_SIZE; z++) {
    for (let x = 0; x < CONTROL_TEXTURE_SIZE; x++) {
      const idx = (z * CONTROL_TEXTURE_SIZE + x) * 4;
      const u = x / (CONTROL_TEXTURE_SIZE - 1);
      if (u < 0.45) {
        controlRgba[idx + 1] = 200; // waterMask ~ 0.78 > 0.05
      } else if (u > 0.55) {
        controlRgba[idx] = 220; // roadMask ~ 0.86 > 0.72
      }
    }
  }

  const inWater = makeRectBuilding(20, 50, 10, 8, 8);
  const onRoad = makeRectBuilding(80, 50, 10, 8, 8);
  const dryClear = makeRectBuilding(50, 50, 10, 8, 8);

  const rejectedOnly = buildChunkTownMesh({
    minX: 0,
    minZ: 0,
    sizeM: 100,
    segments,
    padHeights,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    buildings: [inWater, onRoad],
  });
  assert.equal(rejectedOnly, null);

  const mixed = buildChunkTownMesh({
    minX: 0,
    minZ: 0,
    sizeM: 100,
    segments,
    padHeights,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    buildings: [inWater, onRoad, dryClear],
  });
  assert.ok(mixed);
  assert.equal(mixed.buildingCount, 1);
});

test('TownBuilder builds OBB pitched-gable roofs, sinks hillside basements 1.5m, bakes AO and world-meter UVs', () => {
  const segments = 16;
  const minX = 0;
  const sizeM = 100;
  // 20% grade along +X: y = 100 + 0.2 * x
  const padHeights = makeSlopedPadHeights(segments, minX, sizeM, 0.2, 100);
  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);

  // 16m x 10m house centered at (50, 50): x spans [42..58] -> terrain Y spans [108.4..111.6]
  const house = makeRectBuilding(50, 50, 16, 10, 9, 0);

  const obb = computeOrientedBuildingBox([
    { x: 42, z: 45 },
    { x: 58, z: 45 },
    { x: 58, z: 55 },
    { x: 42, z: 55 },
  ]);
  assert.ok(Math.abs(obb.ridgeLen - 16) < 1e-4);
  assert.ok(Math.abs(obb.spanLen - 10) < 1e-4);
  const expectedRidgeH = computePitchedRidgeHeight(16, 10);
  assert.ok(Math.abs(expectedRidgeH - 3.2) < 1e-4);
  assert.equal(computePitchedRidgeHeight(3, 3), 1.4);
  assert.equal(computePitchedRidgeHeight(20, 20), 3.6);

  const mesh = buildChunkTownMesh({
    minX,
    minZ: 0,
    sizeM,
    segments,
    padHeights,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    buildings: [house],
    preferredRoofCols: [1, 1, 1, 1],
  });
  assert.ok(mesh);
  assert.equal(mesh.buildingCount, 1);

  const vertCount = mesh.positions.length / 3;
  assert.equal(mesh.normals.length, vertCount * 3);
  assert.equal(mesh.uvs.length, vertCount * 2);
  assert.equal(mesh.colors.length, vertCount * 3);
  assert.equal(mesh.atlasCells.length, vertCount * 2);
  assert.ok(mesh.indices.length > 0 && mesh.indices.length % 3 === 0);

  let minY = Infinity;
  let maxY = -Infinity;
  let maxWallU = 0;
  let maxWallV = 0;
  let hasRoofUpwardNormal = false;
  let hasBaseAo = false;
  let hasMidAo = false;
  let hasEaveAo = false;
  let hasRoofCellRow3 = false;

  for (let i = 0; i < vertCount; i++) {
    const y = mesh.positions[i * 3 + 1];
    const ny = mesh.normals[i * 3 + 1];
    const u = mesh.uvs[i * 2];
    const v = mesh.uvs[i * 2 + 1];
    const cr = mesh.colors[i * 3];
    const cellU: number = mesh.atlasCells[i * 2];
    const cellV: number = mesh.atlasCells[i * 2 + 1];

    if (y < minY) minY = y;
    if (y > maxY) maxY = y;

    // Atlas cell origins must be exact multiples of 0.25 in [0, 0.75]
    assert.ok([0, 0.25, 0.5, 0.75].includes(cellU), `unexpected cellU=${cellU}`);
    assert.ok([0, 0.25, 0.5, 0.75].includes(cellV), `unexpected cellV=${cellV}`);

    if (cellV === 0.75) {
      hasRoofCellRow3 = true;
      assert.equal(cellU, 0.25); // preferredRoofCols = [1,1,1,1] -> col 1 = 0.25
      if (ny > 0.5) hasRoofUpwardNormal = true;
      // Roof tint stays in [0.87, 1.03]
      assert.ok(cr >= 0.86 && cr <= 1.04, `roof tint out of range: ${cr}`);
    } else {
      if (u > maxWallU) maxWallU = u;
      if (v > maxWallV) maxWallV = v;
      if (cr < 0.62) hasBaseAo = true;
      if (cr > 0.90) hasMidAo = true;
      if (cr >= 0.70 && cr <= 0.86) hasEaveAo = true;
    }
  }

  // Lowest corner terrain Y is ~108.4 -> sunken basement must reach ~108.4 - 1.5 = 106.9
  assert.ok(minY <= 108.4 - TOWN_BASEMENT_SINK_METERS + 0.15, `expected basement sink, got minY=${minY}`);
  // Ridge peak must sit above eaveY (~110 + 9 = 119) by ridgeHeight (~3.2) -> ~122.2
  assert.ok(maxY >= 119 + expectedRidgeH - 0.5, `expected pitched ridge, got maxY=${maxY}`);
  // World-meter UVs: 16m wall / 3.2m = 5.0 tiles
  assert.ok(maxWallU >= 16 / TOWN_WALL_TILE_WIDTH_M - 0.1, `expected tiled wall U, got ${maxWallU}`);
  assert.ok(maxWallV >= 9 / TOWN_WALL_TILE_HEIGHT_M - 0.1, `expected tiled wall V, got ${maxWallV}`);
  assert.ok(hasRoofCellRow3);
  assert.ok(hasRoofUpwardNormal);
  assert.ok(hasBaseAo && hasMidAo && hasEaveAo);
});

test('TownBuilder handles complex >6-vertex concave polygons with inset +0.4m parapet roof', () => {
  const segments = 16;
  const padHeights = makeFlatPadHeights(segments, 40);
  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);

  // 8-vertex U-shaped courtyard building
  const uCourtyard: BuildingFootprint = {
    rings: new Float32Array([
      30, 30,
      70, 30,
      70, 65,
      58, 65,
      58, 44,
      42, 44,
      42, 65,
      30, 65,
    ]),
    ringLengths: new Uint16Array([8]),
    baseY: 40,
    height: 11,
  };

  const mesh = buildChunkTownMesh({
    minX: 0,
    minZ: 0,
    sizeM: 100,
    segments,
    padHeights,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    buildings: [uCourtyard],
  });
  assert.ok(mesh);
  assert.equal(mesh.buildingCount, 1);

  const vertCount = mesh.positions.length / 3;
  let maxY = -Infinity;
  let roofVerts = 0;
  for (let i = 0; i < vertCount; i++) {
    const x = mesh.positions[i * 3];
    const y = mesh.positions[i * 3 + 1];
    const z = mesh.positions[i * 3 + 2];
    assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z));
    if (y > maxY) maxY = y;
    if (mesh.atlasCells[i * 2 + 1] === 0.75) roofVerts++;
  }
  for (let i = 0; i < mesh.indices.length; i++) {
    assert.ok(mesh.indices[i] < vertCount);
  }
  // Eave is 40 + 11 = 51, inset parapet rises +0.4m -> 51.4m
  assert.ok(maxY >= 51.35 && maxY <= 51.5, `expected +0.4m parapet rise (~51.4), got ${maxY}`);
  assert.ok(roofVerts > 0);
});

test('buildTerrainChunkPayload merges buildings into 1 transferable townMesh and honors includeBuildings=false', () => {
  const baseReq: ChunkRequest = {
    requestId: 1,
    chunkKey: '0:0:0',
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM: 256,
    segments: 16,
    originLat: 45.0,
    originLon: 6.0,
    baseElevationM: 0,
    roadSegments: [],
    biomeAridity: 0.2,
    densityScale: 0.5,
    includeBuildings: true,
    preferredRoofCols: [0, 1, 2, 3],
    offlineOnly: true,
  };

  const buildings = [
    makeRectBuilding(60, 60, 12, 8, 8),
    makeRectBuilding(120, 100, 14, 10, 10),
  ];

  const splatRgba = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  for (let i = 0; i < splatRgba.length; i += 4) splatRgba[i] = 255;
  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);
  const stats = {
    buildMs: 0,
    demTilesFetched: 0,
    demTilesCached: 0,
    mvtTilesFetched: 0,
    mvtTilesCached: 0,
    usedFallbackDem: false,
    usedFallbackMvt: false,
  };

  const withTown = buildTerrainChunkPayload({
    request: baseReq,
    elevationSampler: { sampleLocalY: () => 200 },
    splatRgba,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    stats,
    buildings,
  });
  assert.ok(withTown.townMesh);
  assert.equal(withTown.townMesh.buildingCount, 2);

  const transferables = collectChunkPayloadTransferables(withTown);
  assert.ok(transferables.includes(withTown.townMesh.positions.buffer));
  assert.ok(transferables.includes(withTown.townMesh.atlasCells.buffer));
  assert.ok(transferables.includes(withTown.townMesh.indices.buffer));

  const withoutTown = buildTerrainChunkPayload({
    request: { ...baseReq, includeBuildings: false },
    elevationSampler: { sampleLocalY: () => 200 },
    splatRgba,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    stats,
    buildings,
  });
  assert.equal(withoutTown.townMesh, null);
});

test('TownMaterial patches MeshStandardMaterial with non-stretching textureGrad, curvature, and aerial haze', () => {
  const palette = BIOME_PALETTES.tuscany_warm;
  const uniforms = createTownSharedUniforms(palette);
  const dummyTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const mat = createTownAtlasMaterial(dummyTex, uniforms);

  assert.equal(mat.vertexColors, true);
  assert.equal(mat.roughness, 0.85);
  assert.equal(mat.customProgramCacheKey(), TOWN_MATERIAL_CACHE_KEY);

  applyPaletteToTownUniforms(uniforms, BIOME_PALETTES.flanders_wet);
  assert.ok(Math.abs(uniforms.uHazeAndBiome.value.w - BIOME_PALETTES.flanders_wet.aridity) < 1e-6);

  const fakeShader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
    fragmentShader: '#include <common>\nvoid main() {\n#include <map_fragment>\n#include <opaque_fragment>\n}',
  };
  mat.onBeforeCompile(fakeShader as never, {} as never);

  assert.match(fakeShader.vertexShader, /attribute vec2 aAtlasCell;/);
  assert.match(fakeShader.vertexShader, /14880000\.0/);
  assert.match(fakeShader.fragmentShader, /textureGrad\(map,/);
  assert.match(fakeShader.fragmentShader, /0\.244/);
  assert.match(fakeShader.fragmentShader, /0\.003/);
  assert.match(fakeShader.fragmentShader, /uHazeColor/);
  assert.ok(fakeShader.uniforms.uHazeColor === uniforms.uHazeColor);

  mat.dispose();
  dummyTex.dispose();
});

test('WorldEngineV2 presets match Low, Medium, High, and Ultra budgets', () => {
  const low = getWorldEngineV2PresetConfig('low');
  assert.equal(low.maxPixelRatio, 1.0);
  assert.equal(low.shadowMapSize, 1024);
  assert.equal(low.vistaKm, 3);
  assert.equal(low.ring2Enabled, false);
  assert.equal(low.grassTuftCount, 4000);
  assert.equal(low.foliageDensityScale, 0.55);
  assert.equal(low.buildingsMaxLod, 0);

  const med = getWorldEngineV2PresetConfig('medium');
  assert.equal(med.maxPixelRatio, 1.5);
  assert.equal(med.shadowMapSize, 1024);
  assert.equal(med.vistaKm, 9);
  assert.equal(med.ring2Enabled, true);
  assert.equal(med.grassTuftCount, 9000);
  assert.equal(med.foliageDensityScale, 0.8);
  assert.equal(med.buildingsMaxLod, 1);

  const high = getWorldEngineV2PresetConfig('high');
  assert.equal(high.maxPixelRatio, 1.5);
  assert.equal(high.shadowMapSize, 2048);
  assert.equal(high.vistaKm, 15);
  assert.equal(high.ring2Enabled, true);
  assert.equal(high.grassTuftCount, 16000);
  assert.equal(high.foliageDensityScale, 1.0);
  assert.equal(high.buildingsMaxLod, 1);

  assert.deepEqual(WORLD_ENGINE_V2_PRESETS.ultra, { ...high, tier: 'ultra' });

  assert.equal(computeV2PresetPixelRatio('low', 2.0), 1.0);
  assert.equal(computeV2PresetPixelRatio('medium', 2.0), 1.5);
  assert.equal(computeV2PresetPixelRatio('high', 2.0), 1.5);
  assert.equal(computeV2PresetPixelRatio('high', 1.25), 1.25);
});
