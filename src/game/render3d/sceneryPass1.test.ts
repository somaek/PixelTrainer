/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPairedTreeGeometry,
  computeBroadleafVertexNormal,
} from './treeGeometry3d.ts';
import {
  MASK_FOREST,
  MASK_PARK,
  MASK_WATER,
  OSM_MASK_CELL_M,
  TREE_BUILDING_CLEARANCE_M,
  createBuildingSpatialIndex,
  createMaskBackedDataset,
  isPointInsideBuildingFootprintObb,
  packMaskCell,
  resolveOsmBuildingHeight,
  type OsmBuildingFootprint3D,
} from './osmLandcover3d.ts';
import {
  ENHANCED_SCENERY_V1_STORAGE_KEY,
  loadEnhancedSceneryV1Preference,
  saveEnhancedSceneryV1Preference,
} from './graphicsPresets.ts';
import type { CourseRoute } from '../types.ts';

function computeCrownCenter(posArr: ArrayLike<number>): { cx: number; cy: number; cz: number } {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (let i = 0; i < posArr.length; i += 3) {
    const x = posArr[i];
    const y = posArr[i + 1];
    const z = posArr[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return {
    cx: (minX + maxX) * 0.5,
    cy: minY + (maxY - minY) * 0.42,
    cz: (minZ + maxZ) * 0.5,
  };
}

test('computeBroadleafVertexNormal matches 75/25 blend + 0.25 upward bias and respects toggle', () => {
  const flat = computeBroadleafVertexNormal(2, 5, 0, 0, 5, 0, 0, 0, 1, {
    blendCrownNormals: false,
  });
  assert.deepEqual(flat, [0, 0, 1]);

  const blended = computeBroadleafVertexNormal(2, 5, 0, 0, 5, 0, 0, 0, 1, {
    blendCrownNormals: true,
    crownNormalBlendWeight: 0.75,
    crownUpwardBias: 0.25,
  });
  const oLen = Math.hypot(2, 0.25, 0);
  const ex = (2 / oLen) * 0.75;
  const ey = (0.25 / oLen) * 0.75;
  const ez = 0.25;
  const eLen = Math.hypot(ex, ey, ez);
  assert.ok(Math.abs(blended[0] - ex / eLen) < 1e-6);
  assert.ok(Math.abs(blended[1] - ey / eLen) < 1e-6);
  assert.ok(Math.abs(blended[2] - ez / eLen) < 1e-6);
});

test('broadleaf crown-center normal blending produces unit outward/upward normals vs flat card normals when off', () => {
  const archetypes = ['deciduous', 'broadleaf', 'eucalyptus', 'aspen'] as const;
  for (const arch of archetypes) {
    const on = buildPairedTreeGeometry(arch, { blendCrownNormals: true }).foliageGeo;
    const off = buildPairedTreeGeometry(arch, { blendCrownNormals: false }).foliageGeo;
    const posOn = on.getAttribute('position').array;
    const nOn = on.getAttribute('normal').array;
    const nOff = off.getAttribute('normal').array;
    assert.equal(nOn.length, nOff.length);
    assert.ok(nOn.length > 0);

    const { cx, cy, cz } = computeCrownCenter(posOn);
    let meanDotOn = 0;
    let meanDotOff = 0;
    let meanYOn = 0;
    let meanYOff = 0;
    let cardVaryCount = 0;
    let flatCardCount = 0;

    for (let i = 0; i < posOn.length; i += 3) {
      const lenOn = Math.hypot(nOn[i], nOn[i + 1], nOn[i + 2]);
      const lenOff = Math.hypot(nOff[i], nOff[i + 1], nOff[i + 2]);
      assert.ok(Number.isFinite(lenOn) && Math.abs(lenOn - 1) < 1e-4, `${arch} on unit normal`);
      assert.ok(Number.isFinite(lenOff) && Math.abs(lenOff - 1) < 1e-4, `${arch} off unit normal`);

      const ox = posOn[i] - cx;
      const oy = posOn[i + 1] - cy + 0.25;
      const oz = posOn[i + 2] - cz;
      const oLen = Math.hypot(ox, oy, oz) || 1;
      meanDotOn += (nOn[i] * ox + nOn[i + 1] * oy + nOn[i + 2] * oz) / oLen;
      meanDotOff += (nOff[i] * ox + nOff[i + 1] * oy + nOff[i + 2] * oz) / oLen;
      meanYOn += nOn[i + 1];
      meanYOff += nOff[i + 1];
    }

    const vertCount = posOn.length / 3;
    meanDotOn /= vertCount;
    meanDotOff /= vertCount;
    meanYOn /= vertCount;
    meanYOff /= vertCount;

    assert.ok(
      meanDotOn > meanDotOff + 0.2,
      `${arch} blended normals should align much more strongly outward/upward (on=${meanDotOn.toFixed(3)}, off=${meanDotOff.toFixed(3)})`
    );
    assert.ok(
      meanYOn > meanYOff,
      `${arch} blended normals should have higher upward Y bias (on=${meanYOn.toFixed(3)}, off=${meanYOff.toFixed(3)})`
    );

    // Every leaf quad has 6 non-indexed verts (2 triangles sharing one flat card normal when off)
    for (let q = 0; q < vertCount; q += 6) {
      const b = q * 3;
      let offAllSame = true;
      let onAnyDiff = false;
      for (let v = 1; v < 6; v++) {
        const k = (q + v) * 3;
        if (
          Math.abs(nOff[k] - nOff[b]) > 1e-5 ||
          Math.abs(nOff[k + 1] - nOff[b + 1]) > 1e-5 ||
          Math.abs(nOff[k + 2] - nOff[b + 2]) > 1e-5
        ) {
          offAllSame = false;
        }
        if (
          Math.abs(nOn[k] - nOn[b]) > 1e-3 ||
          Math.abs(nOn[k + 1] - nOn[b + 1]) > 1e-3 ||
          Math.abs(nOn[k + 2] - nOn[b + 2]) > 1e-3
        ) {
          onAnyDiff = true;
        }
      }
      if (offAllSame) flatCardCount++;
      if (onAnyDiff) cardVaryCount++;
    }
    const quadCount = vertCount / 6;
    assert.equal(flatCardCount, quadCount, `${arch} unblended cards must keep flat planar normals`);
    assert.ok(cardVaryCount > 0, `${arch} blended cards should smoothly vary normals across vertices`);

    on.dispose();
    off.dispose();
  }
});

test('resolveOsmBuildingHeight respects explicit -> levels -> class -> area/landuse -> default precedence', () => {
  // 1. Explicit render_height / height + clamps
  const rRenderH = resolveOsmBuildingHeight({
    properties: { render_height: 18.5, 'building:levels': 2, class: 'house' },
    widthM: 8,
    depthM: 8,
    isUrbanOrTown: false,
    x: 10,
    z: 20,
  });
  assert.equal(rRenderH.heightSource, 'height');
  assert.equal(rRenderH.hasExplicitHeight, true);
  assert.equal(rRenderH.heightM, 18.5);

  const rStrH = resolveOsmBuildingHeight({
    properties: { height: '24 m' },
    widthM: 10,
    depthM: 10,
    isUrbanOrTown: false,
    x: 10,
    z: 20,
  });
  assert.equal(rStrH.heightSource, 'height');
  assert.equal(rStrH.heightM, 24);

  const rLowClamp = resolveOsmBuildingHeight({
    properties: { render_height: 2.0 },
    widthM: 10,
    depthM: 10,
    isUrbanOrTown: false,
    x: 0,
    z: 0,
  });
  assert.equal(rLowClamp.heightM, 4.5);

  const rHighClamp = resolveOsmBuildingHeight({
    properties: { render_height: 220 },
    widthM: 20,
    depthM: 20,
    isUrbanOrTown: true,
    x: 0,
    z: 0,
  });
  assert.equal(rHighClamp.heightM, 140);

  // 2. building:levels * 3.0m
  const rLevels = resolveOsmBuildingHeight({
    properties: { 'building:levels': 4, class: 'house' },
    widthM: 10,
    depthM: 10,
    isUrbanOrTown: false,
    x: 5,
    z: 5,
  });
  assert.equal(rLevels.heightSource, 'levels');
  assert.equal(rLevels.hasExplicitHeight, true);
  assert.equal(rLevels.heightM, 12.0);
  assert.equal(rLevels.legacyHeightM, 4 * 3.3);

  // 3. Subtype / class defaults
  const classCases: Array<[string, number]> = [
    ['house', 6.0],
    ['apartments', 15.0],
    ['commercial', 19.0],
    ['office', 19.0],
    ['industrial', 9.0],
    ['barn', 5.0],
    ['shed', 5.0],
  ];
  for (const [cls, expected] of classCases) {
    const res = resolveOsmBuildingHeight({
      properties: { class: cls },
      widthM: 15,
      depthM: 15,
      isUrbanOrTown: true,
      x: 12,
      z: 34,
    });
    assert.equal(res.heightSource, 'class', cls);
    assert.equal(res.hasExplicitHeight, false, cls);
    assert.equal(res.heightM, expected, cls);
  }

  // 4. Footprint area + town/rural mask (generic building='yes' falls through to area_landuse)
  const rSmall = resolveOsmBuildingHeight({
    properties: { building: 'yes' },
    widthM: 8,
    depthM: 8,
    isUrbanOrTown: false,
    x: 15,
    z: 25,
  });
  assert.equal(rSmall.heightSource, 'area_landuse');
  assert.ok(rSmall.heightM >= 5.0 && rSmall.heightM <= 6.0);

  const rMed = resolveOsmBuildingHeight({
    properties: {},
    widthM: 14,
    depthM: 10,
    isUrbanOrTown: false,
    x: 33,
    z: 44,
  });
  assert.equal(rMed.heightSource, 'area_landuse');
  assert.ok(rMed.heightM >= 7.0 && rMed.heightM <= 9.5);

  const rLargeUrban = resolveOsmBuildingHeight({
    properties: {},
    widthM: 25,
    depthM: 16,
    isUrbanOrTown: true,
    x: 100,
    z: 200,
  });
  assert.equal(rLargeUrban.heightSource, 'area_landuse');
  assert.ok(rLargeUrban.heightM >= 12.0 && rLargeUrban.heightM <= 18.0);

  const rLargeRural = resolveOsmBuildingHeight({
    properties: {},
    widthM: 25,
    depthM: 16,
    isUrbanOrTown: false,
    x: 100,
    z: 200,
  });
  assert.equal(rLargeRural.heightSource, 'area_landuse');
  assert.ok(rLargeRural.heightM >= 7.5 && rLargeRural.heightM <= 9.5);
  assert.ok(rLargeRural.heightM < rLargeUrban.heightM);

  // Deterministic variation across distinct coordinates
  const heights = new Set<number>();
  for (let k = 0; k < 6; k++) {
    heights.add(
      resolveOsmBuildingHeight({
        properties: {},
        widthM: 12,
        depthM: 12,
        isUrbanOrTown: true,
        x: 50 + k * 17,
        z: 80 + k * 23,
      }).heightM
    );
  }
  assert.ok(heights.size > 1, 'identical footprints should receive subtle deterministic jitter');

  // 5. Final default fallback
  const rDefault = resolveOsmBuildingHeight({
    properties: {},
    widthM: 0,
    depthM: 0,
    isUrbanOrTown: false,
    x: 0,
    z: 0,
  });
  assert.equal(rDefault.heightSource, 'default');
  assert.equal(rDefault.heightM, 6.0);
});

test('OBB building exclusion rejects rotated long-wall leaks and preserves valid outside yard points', () => {
  // Elongated 30m x 8m rowhouse rotated 35 deg around Y
  const yawRad = (35 * Math.PI) / 180;
  const b: OsmBuildingFootprint3D = {
    x: 100,
    z: 100,
    widthM: 30,
    depthM: 8,
    heightM: 9,
    yawRad,
    distToRoadM: 20,
  };
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);
  // Inverse of u = rx*cosY - rz*sinY, v = rx*sinY + rz*cosY
  const toWorld = (u: number, v: number) => ({
    x: b.x + u * cosY + v * sinY,
    z: b.z - u * sinY + v * cosY,
  });

  // Point at u=12m along the long axis (inside 15m half-width!).
  // Legacy circle check (0.90 * (avgR + 2) = 0.90 * (9.5 + 2) = 10.35m) MISSED this point.
  const insideLongWall = toWorld(12, 0);
  const insideBuffer = toWorld(16.5, 0); // within 2.0m buffer past 15.0m wall
  const outsideNarrowSide = toWorld(0, 7.0); // 1.0m past the 2.0m buffer (4.0 + 2.0 = 6.0m)

  assert.equal(
    isPointInsideBuildingFootprintObb(
      insideLongWall.x,
      insideLongWall.z,
      b.x,
      b.z,
      b.widthM,
      b.depthM,
      b.yawRad,
      TREE_BUILDING_CLEARANCE_M
    ),
    true
  );
  assert.equal(
    isPointInsideBuildingFootprintObb(
      insideBuffer.x,
      insideBuffer.z,
      b.x,
      b.z,
      b.widthM,
      b.depthM,
      b.yawRad,
      TREE_BUILDING_CLEARANCE_M
    ),
    true
  );
  assert.equal(
    isPointInsideBuildingFootprintObb(
      outsideNarrowSide.x,
      outsideNarrowSide.z,
      b.x,
      b.z,
      b.widthM,
      b.depthM,
      b.yawRad,
      TREE_BUILDING_CLEARANCE_M
    ),
    false
  );

  const index = createBuildingSpatialIndex([b]);
  assert.equal(index.isPointBlocked(insideLongWall.x, insideLongWall.z), true);
  assert.equal(index.isPointBlocked(insideBuffer.x, insideBuffer.z), true);
  assert.equal(index.isPointBlocked(outsideNarrowSide.x, outsideNarrowSide.z), false);
});

test('OSM MASK_WATER suppresses isForestAt and isParkAt and enforces shoreline buffer', () => {
  const cellMasks = new Map<number, number>();
  cellMasks.set(packMaskCell(2, 3), MASK_WATER | MASK_FOREST | MASK_PARK);
  const dummyCourse = {
    id: 'test-water-priority',
    name: 'Test Water Priority',
    totalDistanceKm: 1,
    theme: 'countryside',
    sectors: [],
  } as unknown as CourseRoute;
  const ds = createMaskBackedDataset(
    'openfreemap',
    1,
    14,
    OSM_MASK_CELL_M,
    cellMasks,
    [],
    dummyCourse,
    null,
    null,
    false
  );
  const wx = 2.5 * OSM_MASK_CELL_M;
  const wz = 3.5 * OSM_MASK_CELL_M;
  assert.equal(ds.isWaterAt(wx, wz), true);
  assert.equal(ds.isWaterNear(wx, wz, 0), true);
  assert.equal(ds.isForestAt(wx, wz), false);
  assert.equal(ds.isParkAt(wx, wz), false);
});

test('enhancedSceneryV1 preference defaults true and persists cleanly', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };
  assert.equal(loadEnhancedSceneryV1Preference(mockStorage), true);
  assert.equal(loadEnhancedSceneryV1Preference(null), true);

  saveEnhancedSceneryV1Preference(false, mockStorage);
  assert.equal(store.get(ENHANCED_SCENERY_V1_STORAGE_KEY), '0');
  assert.equal(loadEnhancedSceneryV1Preference(mockStorage), false);

  saveEnhancedSceneryV1Preference(true, mockStorage);
  assert.equal(store.get(ENHANCED_SCENERY_V1_STORAGE_KEY), '1');
  assert.equal(loadEnhancedSceneryV1Preference(mockStorage), true);
});
