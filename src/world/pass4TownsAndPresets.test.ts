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
  FACADE_BELFRY_WALL_COL,
  FACADE_BELFRY_WALL_ROW,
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
  computeBelfrySpireHeight,
  computeComplexHippedRoofHeight,
  isBelfryLandmarkFootprint,
  buildChunkTownMesh,
} from './TownBuilder.ts';
import {
  LOD0_COVERAGE_GRID_SIZE,
  TOWN_LOD1_MATERIAL_CACHE_KEY,
  TOWN_MATERIAL_CACHE_KEY,
  createTownSharedUniforms,
  applyPaletteToTownUniforms,
  createTownAtlasMaterial,
  fillLod0CoverageMaskBytes,
  isCentroidCoveredByLod0Mask,
} from './TownMaterial.ts';
import { BIOME_PALETTES } from './BiomeAtlas.ts';
import {
  CONTROL_TEXTURE_SIZE,
  SPLAT_TEXTURE_SIZE,
  collectChunkPayloadTransferables,
  type BuildingFootprint,
  type ChunkRequest,
} from './terrainTypes.ts';
import {
  applyUrbanGardenLotMosaic,
  buildTerrainChunkPayload,
  URBAN_GARDEN_GRASS_BYTE,
  URBAN_GARDEN_URBAN_BYTE,
} from './terrainChunkBuilder.ts';
import {
  scatterChunkFoliage,
  SHRUB_BUILDING_CLEARANCE_M,
  TREE_BUILDING_CLEARANCE_M,
} from './foliageScatterBuilder.ts';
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

test('buildChunkTownMesh deduplicates coplanar overlapping footprints and emits world centroid attributes', () => {
  const segments = 16;
  const sizeM = 256;
  const padDim = segments + 3;
  const padHeights = new Float32Array(padDim * padDim);
  padHeights.fill(50);
  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);

  const primary = makeRectBuilding(80, 90, 14, 10, 9);
  primary.baseY = 50;
  // Near-identical duplicate footprint from adjacent MVT tile / building:part
  const duplicate = makeRectBuilding(80.4, 90.3, 13.8, 9.8, 9.2);
  duplicate.baseY = 50;
  // Overlapping footprint with high intersection ratio
  const overlapping = makeRectBuilding(82.0, 91.0, 12, 9, 8.8);
  overlapping.baseY = 50.3;
  // Distinct neighbor building that MUST survive
  const neighbor = makeRectBuilding(140, 90, 12, 10, 8);
  neighbor.baseY = 50;

  const town = buildChunkTownMesh({
    minX: 512,
    minZ: -256,
    sizeM,
    segments,
    padHeights,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    buildings: [primary, duplicate, overlapping, neighbor],
    preferredRoofCols: [0, 1, 2, 3],
  });

  assert.ok(town);
  assert.equal(town.buildingCount, 2, 'Expected overlapping/duplicate coplanar footprints to collapse cleanly');
  const vertCount = town.positions.length / 3;
  assert.ok(town.centroids);
  assert.equal(town.centroids.length, vertCount * 2);
  for (let i = 0; i < vertCount; i++) {
    const cx = town.centroids[i * 2];
    const cz = town.centroids[i * 2 + 1];
    assert.ok(cx > 512 && cx < 512 + sizeM, `expected world cx inside chunk, got ${cx}`);
    assert.ok(cz > -256 && cz < 0, `expected world cz inside chunk, got ${cz}`);
  }
});

test('LOD 0 coverage mask and TownMaterial({ excludeLod0Coverage: true }) hide covered LOD 1 buildings cleanly', () => {
  const mask = new Uint8Array(LOD0_COVERAGE_GRID_SIZE * LOD0_COVERAGE_GRID_SIZE * 4);
  const { baseCx, baseCz } = fillLod0CoverageMaskBytes(
    mask,
    LOD0_COVERAGE_GRID_SIZE,
    512,
    120,
    -40,
    (cx, cz) => cx === 0 && cz === -1
  );

  // Centroid inside loaded LOD 0 chunk (0, -1) => hidden in LOD 1
  assert.equal(isCentroidCoveredByLod0Mask(240, -120, mask, baseCx, baseCz, 512, LOD0_COVERAGE_GRID_SIZE), true);
  // Centroid inside unloaded LOD 0 chunk (1, 0) => kept visible in LOD 1
  assert.equal(isCentroidCoveredByLod0Mask(700, 120, mask, baseCx, baseCz, 512, LOD0_COVERAGE_GRID_SIZE), false);

  const uniforms = createTownSharedUniforms(BIOME_PALETTES.alps_alpine);
  const dummyTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const lod1Mat = createTownAtlasMaterial(dummyTex, uniforms, { excludeLod0Coverage: true });
  assert.equal(lod1Mat.customProgramCacheKey(), TOWN_LOD1_MATERIAL_CACHE_KEY);

  const fakeShader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
    fragmentShader: '#include <common>\nvoid main() {\n#include <map_fragment>\n#include <opaque_fragment>\n}',
  };
  lod1Mat.onBeforeCompile(fakeShader as never, {} as never);
  assert.equal((fakeShader.uniforms.uExcludeLod0 as { value: number }).value, 1.0);
  assert.match(fakeShader.vertexShader, /attribute vec2 aBuildingCentroid;/);
  assert.match(fakeShader.vertexShader, /uLod0CoverageMask/);
  assert.match(fakeShader.fragmentShader, /if \(vHideBuilding > 0\.5\) discard;/);

  lod1Mat.dispose();
  dummyTex.dispose();
});

test('FacadeAtlas flanders_wet mixes stucco/stone/brick with slate-dominant roofs and dedicated stone belfry cell', () => {
  assert.equal(FACADE_BELFRY_WALL_COL, 3);
  assert.equal(FACADE_BELFRY_WALL_ROW, 2);

  const flanders = getRegionalFacadeSpec('flanders_wet');
  const slateCols = flanders.preferredRoofCols.filter((c) => c === 0).length;
  assert.ok(slateCols >= 3, `expected slate-dominant preferredRoofCols, got ${flanders.preferredRoofCols}`);
  assert.ok(flanders.belfryStoneColor.startsWith('#'));
  // Wall palette includes bright cream stucco (#e7...) and granite stone (#9f...) rather than 4 dark bricks
  const firstWall = new THREE.Color(flanders.wallColors[0]);
  assert.ok(firstWall.r > 0.7 && firstWall.g > 0.65 && firstWall.b > 0.55, 'expected pale stucco first wall');
});

test('TownBuilder detects narrow tall village bell towers and caps them with stone belfry walls and steep slate spire', () => {
  const segments = 16;
  const padHeights = makeFlatPadHeights(segments, 50);
  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);

  assert.equal(isBelfryLandmarkFootprint(7, 7, 49, 22), true);
  assert.equal(isBelfryLandmarkFootprint(14, 10, 140, 9), false);

  const tower = makeRectBuilding(50, 50, 7, 7, 22, 50);
  const house = makeRectBuilding(78, 50, 12, 9, 8, 50);

  const towerMesh = buildChunkTownMesh({
    minX: 0,
    minZ: 0,
    sizeM: 100,
    segments,
    padHeights,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    buildings: [tower],
    preferredRoofCols: [1, 1, 1, 1],
  });
  assert.ok(towerMesh);
  assert.equal(towerMesh.buildingCount, 1);

  const belfryCellU = FACADE_BELFRY_WALL_COL * 0.25;
  const belfryCellV = FACADE_BELFRY_WALL_ROW * 0.25;
  let maxY = -Infinity;
  let hasBelfryWallCell = false;
  let hasSlateSpireCell = false;
  const vCount = towerMesh.positions.length / 3;
  for (let i = 0; i < vCount; i++) {
    const y = towerMesh.positions[i * 3 + 1];
    const cu = towerMesh.atlasCells[i * 2];
    const cv = towerMesh.atlasCells[i * 2 + 1];
    if (y > maxY) maxY = y;
    if (cu === belfryCellU && cv === belfryCellV) hasBelfryWallCell = true;
    if (cu === 0 && cv === 0.75) hasSlateSpireCell = true;
  }
  const expectedSpireH = computeBelfrySpireHeight(7);
  assert.ok(hasBelfryWallCell, 'expected tower walls to use dedicated dressed-stone belfry cell');
  assert.ok(hasSlateSpireCell, 'expected tower spire to use slate roof column 0');
  assert.ok(
    maxY >= 50 + 22 + expectedSpireH - 0.25,
    `expected steep spire peak >= ${(50 + 22 + expectedSpireH).toFixed(2)}, got ${maxY.toFixed(2)}`
  );

  // Regular houses must never accidentally sample the belfry cell (col=3, row=2)
  const regularHouses: BuildingFootprint[] = [house];
  for (let i = 0; i < 16; i++) {
    regularHouses.push(makeRectBuilding(12 + (i % 4) * 20, 14 + Math.floor(i / 4) * 20, 10, 8, 8, 50));
  }
  const houseMesh = buildChunkTownMesh({
    minX: 0,
    minZ: 0,
    sizeM: 100,
    segments,
    padHeights,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    buildings: regularHouses,
  });
  assert.ok(houseMesh);
  const hvCount = houseMesh.positions.length / 3;
  for (let i = 0; i < hvCount; i++) {
    const isBelfryCell: boolean =
      houseMesh.atlasCells[i * 2] === belfryCellU &&
      houseMesh.atlasCells[i * 2 + 1] === belfryCellV;
    assert.equal(isBelfryCell, false, 'regular residential house must not use belfry wall cell');
  }
});

test('TownBuilder gives complex >6-vertex residential houses pitched hipped roofs while preserving large commercial parapets', () => {
  const segments = 16;
  const padHeights = makeFlatPadHeights(segments, 40);
  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);

  // 8-vertex L-shaped village house (~156 m² <= 650 m², height 8 m <= 14 m)
  const lHouse: BuildingFootprint = {
    rings: new Float32Array([
      40, 40,
      56, 40,
      56, 48,
      48, 48,
      48, 56,
      40, 56,
      38, 50,
      38, 44,
    ]),
    ringLengths: new Uint16Array([8]),
    baseY: 40,
    height: 8,
  };

  const mesh = buildChunkTownMesh({
    minX: 0,
    minZ: 0,
    sizeM: 100,
    segments,
    padHeights,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    buildings: [lHouse],
  });
  assert.ok(mesh);
  assert.equal(mesh.buildingCount, 1);

  let maxY = -Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    if (mesh.positions[i + 1] > maxY) maxY = mesh.positions[i + 1];
  }
  const expectedMinRise = computeComplexHippedRoofHeight(156);
  assert.ok(
    maxY >= 40 + 8 + expectedMinRise - 0.5,
    `expected pitched hipped roof on complex residential house (maxY >= ${(48 + expectedMinRise - 0.5).toFixed(2)}), got ${maxY.toFixed(2)}`
  );
});

test('applyUrbanGardenLotMosaic creates green yards between lots while keeping roads/building aprons paved, and town foliage clears footprints', () => {
  const sizeM = 128;
  const segments = 32;
  const padHeights = makeFlatPadHeights(segments, 20);
  const splatRgba = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  for (let i = 0; i < SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE; i++) {
    splatRgba[i * 4 + 3] = 255; // uniform dense urban before mosaic pass
  }
  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);
  // Road stripe along x = 64 (u = 0.5)
  for (let pz = 0; pz < CONTROL_TEXTURE_SIZE; pz++) {
    for (let px = 0; px < CONTROL_TEXTURE_SIZE; px++) {
      const wx = (px / (CONTROL_TEXTURE_SIZE - 1)) * sizeM;
      if (Math.abs(wx - 64) <= 4.5) {
        controlRgba[(pz * CONTROL_TEXTURE_SIZE + px) * 4] = 240;
      }
    }
  }

  // Two houses in corners leaving large central/far garden yards open
  const buildings: BuildingFootprint[] = [
    makeRectBuilding(24, 24, 12, 10, 8, 20),
    makeRectBuilding(104, 104, 12, 10, 8, 20),
  ];

  applyUrbanGardenLotMosaic(splatRgba, controlRgba, CONTROL_TEXTURE_SIZE, sizeM, buildings);

  const sampleSplat = (wx: number, wz: number) => {
    const sx = Math.round((wx / sizeM) * (SPLAT_TEXTURE_SIZE - 1));
    const sz = Math.round((wz / sizeM) * (SPLAT_TEXTURE_SIZE - 1));
    const o = (sz * SPLAT_TEXTURE_SIZE + sx) * 4;
    return { r: splatRgba[o], g: splatRgba[o + 1], b: splatRgba[o + 2], a: splatRgba[o + 3] };
  };

  // Road apron & building apron remain paved (high urban alpha)
  const onRoad = sampleSplat(64, 64);
  const byHouse = sampleSplat(24, 24);
  assert.ok(onRoad.a >= 200, `road edge should remain paved urban, got a=${onRoad.a}`);
  assert.ok(byHouse.a >= 200, `building apron should remain paved urban, got a=${byHouse.a}`);

  // Open residential yard away from road & houses shifts into garden grass while preserving sum === 255
  const inYard = sampleSplat(104, 24);
  assert.equal(inYard.r + inYard.g + inYard.b + inYard.a, 255);
  assert.ok(
    inYard.r >= URBAN_GARDEN_GRASS_BYTE - 12 && inYard.a <= URBAN_GARDEN_URBAN_BYTE + 12,
    `open residential yard should become garden grass, got r=${inYard.r}, a=${inYard.a}`
  );

  // Scatter foliage into the town chunk and verify broadleaf yard trees/hedges spawn with ZERO building clipping
  const foliage = scatterChunkFoliage({
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM,
    segments,
    padHeights,
    baseElevationM: 120,
    splatRgba,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    biomeAridity: 0.15,
    densityScale: 1.0,
    buildings,
  });

  const broadleafCount = foliage.broadleaf.length / 6;
  const shrubCount = foliage.shrub.length / 6;
  assert.ok(broadleafCount > 0, 'expected broadleaf garden trees in residential town yards');
  assert.ok(shrubCount > 0, 'expected ornamental hedges/shrubs in residential town yards');

  const checkClearance = (arr: Float32Array, minClearM: number, label: string) => {
    for (let i = 0; i < arr.length; i += 6) {
      const x = arr[i];
      const z = arr[i + 2];
      for (const b of buildings) {
        // Buildings are centered at (24,24) and (104,104) with half-extents (6, 5)
        const cx = b.rings[0] + 6;
        const cz = b.rings[1] + 5;
        const dx = Math.max(0, Math.abs(x - cx) - 6);
        const dz = Math.max(0, Math.abs(z - cz) - 5);
        const dist = Math.hypot(dx, dz);
        assert.ok(
          dist >= minClearM - 0.05,
          `${label} at (${x.toFixed(1)}, ${z.toFixed(1)}) violated building clearance ${minClearM}m (dist=${dist.toFixed(2)}m)`
        );
      }
    }
  };
  checkClearance(foliage.broadleaf, TREE_BUILDING_CLEARANCE_M, 'broadleaf');
  checkClearance(foliage.conifer, TREE_BUILDING_CLEARANCE_M, 'conifer');
  checkClearance(foliage.shrub, SHRUB_BUILDING_CLEARANCE_M, 'shrub');
});


