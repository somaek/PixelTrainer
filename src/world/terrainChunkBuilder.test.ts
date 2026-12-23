/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTerrainChunkPayload,
  classifyOpenMapTilesSplat,
  computeCorridorDatumOffsetAtXZ,
  computeSmoothedCorridorDatumProfile,
  decodeFloat16,
  decodeTerrariumRgb,
  encodeFloat16,
  normalizeSplatPixel,
  packSplatAndWaterMasks,
  rasterizeRoadDistanceMask,
  resolveBuildingHeightMeters,
} from './terrainChunkBuilder.ts';
import {
  CHUNK_SKIRT_DEPTH_METERS,
  collectChunkPayloadTransferables,
  CONTROL_TEXTURE_SIZE,
  HEIGHTMAP_F16_SIZE,
  SPLAT_TEXTURE_SIZE,
  type ChunkBuildStats,
  type ChunkRequest,
  type RoadSegment2D,
} from './terrainTypes.ts';
import { CourseSpline3D } from '../game/render3d/courseSpline3d.ts';
import { extractRoadSegmentsFromSpline } from './roadSegmentExtractor.ts';
import type { CourseRoute } from '../game/types.ts';

function makeEmptyStats(): ChunkBuildStats {
  return {
    buildMs: 0,
    demTilesFetched: 0,
    demTilesCached: 0,
    mvtTilesFetched: 0,
    mvtTilesCached: 0,
    usedFallbackDem: false,
    usedFallbackMvt: false,
  };
}

test('Terrarium RGB decoding and IEEE-754 float16 round-trip accuracy', () => {
  // Terrarium zero meters: R=128, G=0, B=0 -> 128*256 - 32768 = 0
  assert.equal(decodeTerrariumRgb(128, 0, 0), 0);
  // 100.5 meters -> 32868.5 -> R=128, G=100, B=128
  assert.equal(decodeTerrariumRgb(128, 100, 128), 100.5);
  // Negative elevation (-10m) -> 32758 -> R=127, G=246, B=0
  assert.equal(decodeTerrariumRgb(127, 246, 0), -10);

  for (const v of [0, -0.06, 1.25, -25.5, 412.75, 1850, -320.25]) {
    const h = encodeFloat16(v);
    const decoded = decodeFloat16(h);
    const tol = Math.max(0.01, Math.abs(v) * 0.002);
    assert.ok(
      Math.abs(decoded - v) <= tol,
      `float16 round-trip for ${v} gave ${decoded} (tol ${tol})`
    );
  }
});

test('splat RGBA normalization guarantees R+G+B+A === 255 and OpenMapTiles classification', () => {
  assert.equal(classifyOpenMapTilesSplat('landcover', 'wood'), 'forest');
  assert.equal(classifyOpenMapTilesSplat('landcover', 'grass'), 'grass');
  assert.equal(classifyOpenMapTilesSplat('landcover', 'farmland'), 'farmland');
  assert.equal(classifyOpenMapTilesSplat('landuse', 'residential'), 'urban');
  assert.equal(classifyOpenMapTilesSplat('landuse', 'commercial'), 'urban');
  assert.equal(classifyOpenMapTilesSplat('landuse', 'industrial'), 'urban');
  assert.equal(classifyOpenMapTilesSplat('landuse', 'vineyard'), 'farmland');

  const out = new Uint8Array(4);
  const cases: Array<[number, number, number, number]> = [
    [255, 0, 0, 0],
    [100, 100, 100, 0],
    [120, 80, 50, 90],
    [0, 0, 0, 255],
    [0, 0, 0, 0],
    [33, 67, 155, 42],
  ];
  for (const [r, g, b, a] of cases) {
    normalizeSplatPixel(r, g, b, a, out, 0);
    assert.equal(
      out[0] + out[1] + out[2] + out[3],
      255,
      `weights [${r},${g},${b},${a}] normalized to [${out.join(',')}] != 255`
    );
  }

  // Building height fallback is deterministically in [6, 9] and respects render_height
  assert.equal(resolveBuildingHeightMeters({ render_height: 18.5 }, 10, 20), 18.5);
  const fallbackH = resolveBuildingHeightMeters({}, 42.3, 19.7);
  assert.ok(fallbackH >= 6 && fallbackH <= 9, `expected 6..9m fallback, got ${fallbackH}`);
  assert.equal(resolveBuildingHeightMeters({}, 42.3, 19.7), fallbackH);
});

test('road carving applies one-way cell-aware ceiling clamp (-0.35m), 28m uphill blend, roadbed floor (-0.18m), and skips bridges/walls', () => {
  const splatRgba = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);
  packSplatAndWaterMasks(null, null, splatRgba, controlRgba, CONTROL_TEXTURE_SIZE);

  // Two segments: x=64 normal road; x=192 bridge
  const roadSegments: RoadSegment2D[] = [
    { x0: 64, z0: 0, y0: 10, x1: 64, z1: 256, y1: 10, halfWidth: 3.75, isBridgeOrTunnel: false },
    { x0: 192, z0: 0, y0: 10, x1: 192, z1: 256, y1: 10, halfWidth: 3.75, isBridgeOrTunnel: true },
  ];

  rasterizeRoadDistanceMask(controlRgba, 0, 0, 256, roadSegments, CONTROL_TEXTURE_SIZE);

  // Control mask R should be 255 at x=64 (px=64), 0 at x=64+20m, and 0 at bridge x=192
  const pxOnRoad = (128 * CONTROL_TEXTURE_SIZE + 64) * 4;
  const pxShoulder = (128 * CONTROL_TEXTURE_SIZE + 74) * 4; // 10m from center (6.25m outside road edge)
  const pxFar = (128 * CONTROL_TEXTURE_SIZE + 84) * 4; // 20m from center (> 3.75 + 12)
  const pxBridge = (128 * CONTROL_TEXTURE_SIZE + 192) * 4;

  assert.equal(controlRgba[pxOnRoad], 255);
  assert.ok(controlRgba[pxShoulder] > 0 && controlRgba[pxShoulder] < 255);
  assert.equal(controlRgba[pxFar], 0);
  assert.equal(controlRgba[pxBridge], 0);

  const req: ChunkRequest = {
    requestId: 1,
    chunkKey: 'carve-test',
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM: 256,
    segments: 64, // cellM = 4m -> shelfR = 3.75 + 4*1.15 = 8.35m, outerR = 36.35m
    originLat: 45,
    originLon: 6,
    baseElevationM: 0,
    roadSegments,
  };

  const payload = buildTerrainChunkPayload({
    request: req,
    elevationSampler: { sampleLocalY: () => 20 },
    splatRgba,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    stats: makeEmptyStats(),
  });

  const gridW = 65;
  const midRow = 32;
  const yAtRoadCenter = payload.positions[(midRow * gridW + 16) * 3 + 1]; // x=64 (dist=0 <= halfW+0.8)
  const yAtRoadEdge = payload.positions[(midRow * gridW + 17) * 3 + 1]; // x=68 (dist=4m <= halfW+0.8)
  const yAtShelf = payload.positions[(midRow * gridW + 18) * 3 + 1]; // x=72 (dist=8m <= shelfR 8.35m)
  const yMidBlend = payload.positions[(midRow * gridW + 22) * 3 + 1]; // x=88 (dist=24m blending to 36.35m)
  const yFar = payload.positions[(midRow * gridW + 26) * 3 + 1]; // x=104 (dist=40m > outerR 36.35m)
  const yUnderBridge = payload.positions[(midRow * gridW + 48) * 3 + 1]; // x=192

  // Strict final ceiling clamp (flat absGrade=0 -> clearance = 0.10m -> 9.90m)
  assert.ok(Math.abs(yAtRoadCenter - 9.90) < 1e-4, `expected 9.90m ceiling clamp at center, got ${yAtRoadCenter}`);
  assert.ok(Math.abs(yAtRoadEdge - 9.90) < 1e-4, `expected 9.90m ceiling clamp at +4m edge, got ${yAtRoadEdge}`);
  assert.ok(Math.abs(yAtShelf - 9.90) < 1e-4, `expected 9.90m ceiling shelf at +8m, got ${yAtShelf}`);
  assert.ok(yMidBlend > 9.90 && yMidBlend < 20, `expected smooth 24m quintic uphill blend at 24m, got ${yMidBlend}`);
  assert.ok(Math.abs(yFar - 20) < 1e-4, `expected raw DEM 20m far from road, got ${yFar}`);
  assert.ok(Math.abs(yUnderBridge - 20) < 1e-4, `bridge must not carve terrain, got ${yUnderBridge}`);

  // Verify 8m drop below road builds natural angle-of-repose embankment (fillWidth = 8*2.1+10 = 26.8m)
  // filling cleanly under roadbed to 9.90m and tapering back to raw DEM 2m beyond halfWidth + 1.4 + 26.8 = 31.95m
  const valleyPayload = buildTerrainChunkPayload({
    request: req,
    elevationSampler: { sampleLocalY: () => 2 }, // 8m below roadY=10
    splatRgba,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    stats: makeEmptyStats(),
  });
  const yValleyRoadCenter = valleyPayload.positions[(midRow * gridW + 16) * 3 + 1]; // x=64 (d=0 <= 5.15)
  const yValleyTaper = valleyPayload.positions[(midRow * gridW + 20) * 3 + 1]; // x=80 (d=16 in 5.15..31.95)
  const yValleyOutside = valleyPayload.positions[(midRow * gridW + 25) * 3 + 1]; // x=100 (d=36 > 31.95)
  assert.ok(
    Math.abs(yValleyRoadCenter - 9.90) < 1e-4,
    `roadbed embankment fill must raise center to 9.90m, got ${yValleyRoadCenter}`
  );
  assert.ok(
    yValleyTaper > 2.2 && yValleyTaper < 9.8,
    `angle-of-repose embankment taper at +16m should sit smoothly between 2m and 9.90m, got ${yValleyTaper}`
  );
  assert.ok(
    Math.abs(yValleyOutside - 2) < 1e-4,
    `outside embankment fillWidth (d=36m > 31.95m) must return to raw DEM 2m, got ${yValleyOutside}`
  );

  // Verify retaining-wall side skips 24m uphill blend outside shelf (heading South +Z, right=-X, left=+X)
  const wallSeg: RoadSegment2D = {
    x0: 64,
    z0: 0,
    y0: 10,
    x1: 64,
    z1: 256,
    y1: 10,
    halfWidth: 3.75,
    isBridgeOrTunnel: false,
    hasLeftRetainingWall: true,
    hasRightRetainingWall: false,
  };
  const wallPayload = buildTerrainChunkPayload({
    request: { ...req, roadSegments: [wallSeg] },
    elevationSampler: { sampleLocalY: () => 20 },
    splatRgba,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    stats: makeEmptyStats(),
  });
  // For segment going +Z (dx=0, dz=256), left=(+1, 0) (+X), right=(-1, 0) (-X)
  const yWallOuter = wallPayload.positions[(midRow * gridW + 19) * 3 + 1]; // x=76 (left wall side, dist=12m > shelfR)
  const yNonWallOuter = wallPayload.positions[(midRow * gridW + 13) * 3 + 1]; // x=52 (right no-wall side, dist=12m)
  const yWallRoadEdge = wallPayload.positions[(midRow * gridW + 17) * 3 + 1]; // x=68 (left retaining wall side, clamped <= 9.90m)
  const yWallRoadCenter = wallPayload.positions[(midRow * gridW + 16) * 3 + 1]; // x=64 (centerline, clamped <= 9.90m)
  assert.ok(Math.abs(yWallOuter - 20) < 1e-4, `retaining-wall outer slope must preserve DEM 20m, got ${yWallOuter}`);
  assert.ok(yNonWallOuter > 9.90 && yNonWallOuter < 20, `non-wall side should blend smoothly, got ${yNonWallOuter}`);
  assert.ok(Math.abs(yWallRoadEdge - 9.90) < 1e-4, `expected retaining-wall edge clamped to 9.90m, got ${yWallRoadEdge}`);
  assert.ok(Math.abs(yWallRoadCenter - 9.90) < 1e-4, `expected centerline clamped to 9.90m, got ${yWallRoadCenter}`);

  // Verify 4 downward -25m perimeter skirts and valid transferables
  const mainVerts = 65 * 65;
  const expectedTotalVerts = mainVerts + 4 * 65;
  assert.equal(payload.positions.length, expectedTotalVerts * 3);
  assert.equal(payload.heightMapF16.length, HEIGHTMAP_F16_SIZE * HEIGHTMAP_F16_SIZE);

  // First skirt vertex matches north border vertex 0 shifted down by 25m
  assert.equal(payload.positions[mainVerts * 3], payload.positions[0]);
  assert.ok(
    Math.abs(payload.positions[mainVerts * 3 + 1] - (payload.positions[1] - CHUNK_SKIRT_DEPTH_METERS)) <
      1e-4
  );
  assert.equal(payload.positions[mainVerts * 3 + 2], payload.positions[2]);

  const transferables = collectChunkPayloadTransferables(payload);
  assert.ok(transferables.length >= 7);
});

test('water depression lowers vertices inside controlRgba.G > 12 smoothly by 1.2m below waterLevelY', () => {
  const splatRgba = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);
  packSplatAndWaterMasks(null, null, splatRgba, controlRgba, CONTROL_TEXTURE_SIZE);

  // Paint water (G=255) on right half of chunk (px >= 128)
  for (let pz = 0; pz < CONTROL_TEXTURE_SIZE; pz++) {
    for (let px = 128; px < CONTROL_TEXTURE_SIZE; px++) {
      controlRgba[(pz * CONTROL_TEXTURE_SIZE + px) * 4 + 1] = 255;
    }
  }

  const req: ChunkRequest = {
    requestId: 2,
    chunkKey: 'water-test',
    lod: 0,
    minX: 0,
    minZ: 0,
    sizeM: 256,
    segments: 32,
    originLat: 45,
    originLon: 6,
    baseElevationM: 0,
    roadSegments: [],
  };

  const payload = buildTerrainChunkPayload({
    request: req,
    elevationSampler: { sampleLocalY: () => 50 },
    splatRgba,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    stats: makeEmptyStats(),
  });

  assert.equal(payload.waterLevelY, 50);
  const gridW = 33;
  const yDry = payload.positions[(16 * gridW + 4) * 3 + 1];
  const yWet = payload.positions[(16 * gridW + 24) * 3 + 1];
  assert.ok(Math.abs(yDry - 50) < 1e-4);
  assert.ok(Math.abs(yWet - 48.8) < 1e-4, `expected 48.8m depressed waterbed, got ${yWet}`);
});

test('analytic central-difference normals match across shared border between adjacent chunks', () => {
  const splatA = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const ctrlA = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);
  packSplatAndWaterMasks(null, null, splatA, ctrlA, CONTROL_TEXTURE_SIZE);

  const splatB = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const ctrlB = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);
  packSplatAndWaterMasks(null, null, splatB, ctrlB, CONTROL_TEXTURE_SIZE);

  const smoothHill = {
    sampleLocalY: (x: number, z: number) => 12 * Math.sin(x * 0.015) + 8 * Math.cos(z * 0.012),
  };

  const chunkA = buildTerrainChunkPayload({
    request: {
      requestId: 3,
      chunkKey: 'adj-a',
      lod: 0,
      minX: 0,
      minZ: 0,
      sizeM: 256,
      segments: 32,
      originLat: 45,
      originLon: 6,
      baseElevationM: 0,
      roadSegments: [],
    },
    elevationSampler: smoothHill,
    splatRgba: splatA,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba: ctrlA,
    stats: makeEmptyStats(),
  });

  const chunkB = buildTerrainChunkPayload({
    request: {
      requestId: 4,
      chunkKey: 'adj-b',
      lod: 0,
      minX: 256,
      minZ: 0,
      sizeM: 256,
      segments: 32,
      originLat: 45,
      originLon: 6,
      baseElevationM: 0,
      roadSegments: [],
    },
    elevationSampler: smoothHill,
    splatRgba: splatB,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba: ctrlB,
    stats: makeEmptyStats(),
  });

  // East border of chunkA (ix=32) must match West border of chunkB (ix=0) in both Y and normal!
  const gridW = 33;
  for (let iz = 0; iz <= 32; iz++) {
    const idxA = (iz * gridW + 32) * 3;
    const idxB = (iz * gridW + 0) * 3;
    assert.ok(Math.abs(chunkA.positions[idxA + 1] - chunkB.positions[idxB + 1]) < 1e-5);
    assert.ok(Math.abs(chunkA.normals[idxA] - chunkB.normals[idxB]) < 1e-5);
    assert.ok(Math.abs(chunkA.normals[idxA + 1] - chunkB.normals[idxB + 1]) < 1e-5);
    assert.ok(Math.abs(chunkA.normals[idxA + 2] - chunkB.normals[idxB + 2]) < 1e-5);
  }
});

test('extractRoadSegmentsFromSpline preserves smoothed elevations, sector widths, and bridge/tunnel flags', () => {
  const course: CourseRoute = {
    id: 'v2-road-extract-test',
    name: 'Bridge & Cobble Test',
    description: 'Test route with bridge, tunnel, and cobbles',
    totalDistanceKm: 1.0,
    totalAscentMeters: 20,
    maxGradient: 4,
    sectors: [
      {
        id: 's1',
        name: 'Tarmac',
        description: 'Tarmac',
        startKm: 0,
        endKm: 0.5,
        avgGradient: 2,
        maxGradient: 3,
        roadType: 'tarmac',
      },
      {
        id: 's2',
        name: 'Cobbles',
        description: 'Cobbles',
        startKm: 0.5,
        endKm: 1.0,
        avgGradient: 2,
        maxGradient: 4,
        roadType: 'cobbles',
      },
    ],
    structureSpans: [
      { type: 'bridge', startM: 200, endM: 280, source: 'osm' },
      { type: 'tunnel', startM: 600, endM: 680, source: 'osm' },
    ],
  };

  const spline = new CourseSpline3D(course);
  const segs = extractRoadSegmentsFromSpline(spline, course, { stepM: 5 });

  assert.ok(segs.length > 150, `expected dense segments, got ${segs.length}`);
  const bridgeOrTunnelSegs = segs.filter((s) => s.isBridgeOrTunnel);
  const normalSegs = segs.filter((s) => !s.isBridgeOrTunnel);
  const cobbleSegs = segs.filter((s) => Math.abs(s.halfWidth - 2.2) < 0.05);

  assert.ok(bridgeOrTunnelSegs.length >= 25, `expected bridge+tunnel segments, got ${bridgeOrTunnelSegs.length}`);
  assert.ok(normalSegs.length > 100);
  assert.ok(cobbleSegs.length >= 50, `expected narrow cobble halfWidth segments, got ${cobbleSegs.length}`);
});

test('concave 0% -> +7% climb transition guarantees zero vertices or triangle midpoints above roadY - 0.04m on LOD 0 (48x48 @ 512m) and LOD 1 (24x24 @ 1024m)', () => {
  const halfWidth = 3.75;
  // Road runs gently curving along Z from 0..1024m with a concave sag transition from 0% to +7%
  const roadYAtZ = (z: number): number => {
    if (z <= 250) return 50;
    const t = Math.min(1, (z - 250) / 160);
    const ramp = z <= 410 ? 0.5 * 0.07 * t * t * 160 : 0.5 * 0.07 * 160 + (z - 410) * 0.07;
    return 50 + ramp;
  };
  const roadXAtZ = (z: number): number => 256 + Math.sin(z * 0.008) * 18;

  const roadSegments: RoadSegment2D[] = [];
  for (let z = 0; z < 1024; z += 16) {
    roadSegments.push({
      x0: roadXAtZ(z),
      z0: z,
      y0: roadYAtZ(z),
      x1: roadXAtZ(z + 16),
      z1: z + 16,
      y1: roadYAtZ(z + 16),
      halfWidth,
      isBridgeOrTunnel: false,
    });
  }

  const splatRgba = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);
  packSplatAndWaterMasks(null, null, splatRgba, controlRgba, CONTROL_TEXTURE_SIZE);

  const cases: Array<{ label: string; lod: 0 | 1; sizeM: number; segments: number }> = [
    { label: 'LOD 0 (48x48 @ 512m)', lod: 0, sizeM: 512, segments: 48 },
    { label: 'LOD 1 (24x24 @ 1024m)', lod: 1, sizeM: 1024, segments: 24 },
  ];

  for (const tc of cases) {
    const req: ChunkRequest = {
      requestId: tc.lod + 100,
      chunkKey: `climb-sag-${tc.lod}`,
      lod: tc.lod,
      minX: 0,
      minZ: 0,
      sizeM: tc.sizeM,
      segments: tc.segments,
      originLat: 68.7,
      originLon: 16.5,
      baseElevationM: 0,
      roadSegments,
    };

    // Steep side-sloping mountain wall trying to poke across the roadbed on the uphill climb
    const payload = buildTerrainChunkPayload({
      request: req,
      elevationSampler: {
        sampleLocalY: (wx, wz) => roadYAtZ(wz) + 2.2 + (wx - roadXAtZ(wz)) * 0.25,
      },
      splatRgba,
      controlSize: CONTROL_TEXTURE_SIZE,
      controlRgba,
      stats: makeEmptyStats(),
    });

    const mainVerts = (tc.segments + 1) * (tc.segments + 1);
    let maxVertExcess = -Infinity;
    let maxMidExcess = -Infinity;

    // 1. Every terrain vertex inside halfWidth stays <= roadY - 0.04m
    for (let i = 0; i < mainVerts; i++) {
      const vx = payload.positions[i * 3];
      const vy = payload.positions[i * 3 + 1];
      const vz = payload.positions[i * 3 + 2];
      if (vz < 0 || vz > tc.sizeM) continue;
      if (Math.abs(vx - roadXAtZ(vz)) <= halfWidth) {
        const excess = vy - (roadYAtZ(vz) - 0.04);
        if (excess > maxVertExcess) maxVertExcess = excess;
      }
    }

    // 2. Every terrain triangle midpoint inside halfWidth stays <= roadY - 0.04m
    const mainTriCount = tc.segments * tc.segments * 2;
    for (let t = 0; t < mainTriCount; t++) {
      const i0 = payload.indices[t * 3];
      const i1 = payload.indices[t * 3 + 1];
      const i2 = payload.indices[t * 3 + 2];
      const mx = (payload.positions[i0 * 3] + payload.positions[i1 * 3] + payload.positions[i2 * 3]) / 3;
      const my =
        (payload.positions[i0 * 3 + 1] + payload.positions[i1 * 3 + 1] + payload.positions[i2 * 3 + 1]) / 3;
      const mz =
        (payload.positions[i0 * 3 + 2] + payload.positions[i1 * 3 + 2] + payload.positions[i2 * 3 + 2]) / 3;
      if (mz < 0 || mz > tc.sizeM) continue;
      if (Math.abs(mx - roadXAtZ(mz)) <= halfWidth) {
        const excess = my - (roadYAtZ(mz) - 0.04);
        if (excess > maxMidExcess) maxMidExcess = excess;
      }
    }

    assert.ok(
      maxVertExcess <= 0,
      `${tc.label}: found terrain vertex poking above roadY-0.04m (excess=${maxVertExcess.toFixed(3)}m)`
    );
    assert.ok(
      maxMidExcess <= 0,
      `${tc.label}: found terrain triangle midpoint poking above roadY-0.04m (excess=${maxMidExcess.toFixed(3)}m)`
    );
  }
});

test('constant -6.6% descent seats terrain tightly at roadY - 0.10m with zero grade trench penalty', () => {
  const halfWidth = 3.75;
  const roadYAtZ = (z: number): number => 100 - z * 0.066;
  const roadSegments: RoadSegment2D[] = [];
  for (let z = 0; z < 256; z += 16) {
    roadSegments.push({
      x0: 128,
      z0: z,
      y0: roadYAtZ(z),
      x1: 128,
      z1: z + 16,
      y1: roadYAtZ(z + 16),
      halfWidth,
      isBridgeOrTunnel: false,
    });
  }

  const splatRgba = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);
  packSplatAndWaterMasks(null, null, splatRgba, controlRgba, CONTROL_TEXTURE_SIZE);

  const payload = buildTerrainChunkPayload({
    request: {
      requestId: 202,
      chunkKey: 'jaen-descent-seat',
      lod: 0,
      minX: 0,
      minZ: 0,
      sizeM: 256,
      segments: 64,
      originLat: 37.78,
      originLon: -3.78,
      baseElevationM: 0,
      roadSegments,
    },
    elevationSampler: {
      sampleLocalY: (_wx, wz) => roadYAtZ(wz) - 1.5, // rolling fill below road
    },
    splatRgba,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    stats: makeEmptyStats(),
  });

  const gridW = 65;
  const midRow = 32; // z=128
  const yCenter = payload.positions[(midRow * gridW + 32) * 3 + 1]; // x=128
  const expectedY = roadYAtZ(128) - 0.10;
  assert.ok(
    Math.abs(yCenter - expectedY) < 1e-4,
    `expected constant -6.6% descent seated tightly at roadY-0.10m (${expectedY.toFixed(3)}), got ${yCenter.toFixed(3)}`
  );
});

test('corridor datum smoothing clamps >35m outliers, smooths 1,200m drift, and matches seamlessly across LOD borders', () => {
  // 54 samples across a 14.7km climb with slow barometer drift (-4m -> +12m) + a 65m bridge/tunnel outlier spike
  const samples = Array.from({ length: 54 }, (_, i) => {
    const distM = (14700 * i) / 53;
    const baseDrift = -4 + (16 * i) / 53;
    const isOutlier = i === 22;
    return {
      distM,
      rawResidualM: isOutlier ? baseDrift + 65 : baseDrift,
    };
  });

  const profile = computeSmoothedCorridorDatumProfile(samples);
  assert.ok(profile.rawMaxAbsM > 65);
  assert.ok(
    profile.smoothedMaxAbsM < 18,
    `1,200m Gaussian window + 35m outlier clamp must suppress 65m bridge spike (got ${profile.smoothedMaxAbsM.toFixed(2)}m)`
  );
  // Check outlier point specifically was pulled back down near local corridor median (~+2.5m)
  assert.ok(profile.points[22].clampedResidualM <= profile.globalMedianOffset + 35.0 + 1e-6);
  assert.ok(profile.points[22].smoothedOffsetM < 15.0);

  // Verify continuous XZ interpolation matches 1:1 on shared LOD chunk boundary (x = 512)
  const segs: RoadSegment2D[] = [
    {
      x0: 500,
      z0: 0,
      y0: 100,
      x1: 500,
      z1: 512,
      y1: 120,
      halfWidth: 3.75,
      isBridgeOrTunnel: false,
      localDatumOffset: 11.4,
    },
  ];
  const offAtBorderNear = computeCorridorDatumOffsetAtXZ(512, 256, segs, 2.0); // dist=12m <= 150m -> exact 11.4m
  const offAtBorderMid = computeCorridorDatumOffsetAtXZ(750, 256, segs, 2.0); // dist=250m in 150..700m
  const offAtBorderFar = computeCorridorDatumOffsetAtXZ(1250, 256, segs, 2.0); // dist=750m >= 700m -> 2.0m
  assert.ok(Math.abs(offAtBorderNear - 11.4) < 1e-5);
  assert.ok(offAtBorderMid > 2.0 && offAtBorderMid < 11.4);
  assert.ok(Math.abs(offAtBorderFar - 2.0) < 1e-5);
});

test('steep 12m road-above-DEM fill on 35-deg mountainside raises smooth embankment without burying lower switchback 35m away', () => {
  const halfWidth = 3.75;
  const tan35 = Math.tan((35 * Math.PI) / 180);
  // Lower switchback at x = 160 (roadY = 60m); Upper switchback 35m away at x = 195 (roadY = 72m, 12m above local 60m gully)
  const lowerX = 160;
  const upperX = 195;
  const lowerY = 60;
  const upperY = 72;

  const roadSegments: RoadSegment2D[] = [];
  for (let z = 0; z < 512; z += 16) {
    roadSegments.push({
      x0: lowerX,
      z0: z,
      y0: lowerY,
      x1: lowerX,
      z1: z + 16,
      y1: lowerY,
      halfWidth,
      isBridgeOrTunnel: false,
    });
    roadSegments.push({
      x0: upperX,
      z0: z,
      y0: upperY,
      x1: upperX,
      z1: z + 16,
      y1: upperY,
      halfWidth,
      isBridgeOrTunnel: false,
    });
  }

  // 35-degree mountainside dropping below lowerX and rising above upperX, with flat 60m bench across 160..195 (gap = 12m under upperX)
  const demAtXZ = (wx: number) => {
    if (wx > upperX) return 60 + (wx - upperX) * tan35;
    if (wx < lowerX) return 60 - (lowerX - wx) * tan35;
    return 60;
  };

  const splatRgba = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const controlRgba = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 4);
  packSplatAndWaterMasks(null, null, splatRgba, controlRgba, CONTROL_TEXTURE_SIZE);

  const sampleAtX = (payload: ReturnType<typeof buildTerrainChunkPayload>, segments: number, sizeM: number, minX: number, wx: number) => {
    const dim = segments + 1;
    const gx = Math.round(((wx - minX) / sizeM) * segments);
    const gz = Math.round(segments * 0.5);
    return payload.positions[(gz * dim + gx) * 3 + 1];
  };

  // LOD 0: 512m @ 64 segments (cellM = 8m)
  const lod0Payload = buildTerrainChunkPayload({
    request: {
      requestId: 301,
      chunkKey: 'alpe-switchback-lod0',
      lod: 0,
      minX: 0,
      minZ: 0,
      sizeM: 512,
      segments: 64,
      originLat: 45.09,
      originLon: 6.06,
      baseElevationM: 0,
      roadSegments,
    },
    elevationSampler: { sampleLocalY: (wx) => demAtXZ(wx) },
    splatRgba,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    stats: makeEmptyStats(),
  });

  // Upper switchback roadbed (x = 192, dist = 3m <= 3.75 + 1.4 = 5.15m) sits cleanly at upperY - 0.10 = 71.90m (never floating!)
  const yUpperRoad = sampleAtX(lod0Payload, 64, 512, 0, 192);
  // Slope mid-embankment between switchbacks (x = 184, 11m outside upperX, still closer to upperX=195 than lowerX=160)
  const yUpperSlope = sampleAtX(lod0Payload, 64, 512, 0, 184);
  // Lower switchback centerline (x = 160) MUST stay <= lowerY - 0.10 = 59.90m (never buried by upper fill!)
  const yLowerRoad = sampleAtX(lod0Payload, 64, 512, 0, 160);

  assert.ok(
    Math.abs(yUpperRoad - (upperY - 0.10)) < 0.05,
    `upper 12m-above-DEM roadbed must be raised cleanly to ${(upperY - 0.10).toFixed(2)}m, got ${yUpperRoad.toFixed(2)}m`
  );
  assert.ok(
    yUpperSlope > 62.0 && yUpperSlope < 71.5,
    `upper embankment slope should taper smoothly below upper road without step cliffs, got ${yUpperSlope.toFixed(2)}m`
  );
  assert.ok(
    yLowerRoad <= lowerY - 0.10 + 1e-4,
    `lower switchback 35m away must never be buried above ${(lowerY - 0.10).toFixed(2)}m, got ${yLowerRoad.toFixed(2)}m`
  );

  // LOD 1: 1024m @ 32 segments (cellM = 32m) -> verify lower switchback also never buried & no road pokethrough
  const lod1Payload = buildTerrainChunkPayload({
    request: {
      requestId: 302,
      chunkKey: 'alpe-switchback-lod1',
      lod: 1,
      minX: 0,
      minZ: 0,
      sizeM: 1024,
      segments: 32,
      originLat: 45.09,
      originLon: 6.06,
      baseElevationM: 0,
      roadSegments,
    },
    elevationSampler: { sampleLocalY: (wx) => demAtXZ(wx) },
    splatRgba,
    controlSize: CONTROL_TEXTURE_SIZE,
    controlRgba,
    stats: makeEmptyStats(),
  });
  const yLowerLod1 = sampleAtX(lod1Payload, 32, 1024, 0, 160);
  const yUpperLod1 = sampleAtX(lod1Payload, 32, 1024, 0, 192);
  assert.ok(
    yLowerLod1 <= lowerY - 0.10 + 1e-4,
    `LOD 1 lower switchback must stay <= ${(lowerY - 0.10).toFixed(2)}m, got ${yLowerLod1.toFixed(2)}m`
  );
  assert.ok(
    yUpperLod1 <= upperY - 0.10 + 1e-4,
    `LOD 1 upper switchback must never poke through roadbed, got ${yUpperLod1.toFixed(2)}m`
  );
});
