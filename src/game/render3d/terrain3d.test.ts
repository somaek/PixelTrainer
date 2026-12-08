/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';
import { Terrain3D } from './terrainMeshBuilder.ts';
import {
  DEM_CACHE_SCHEMA_VERSION,
  FAR_CHUNK_CORRIDOR_RADIUS_M,
  FAR_CHUNK_SIZE_M,
  NEAR_CHUNK_SIZE_M,
  NEAR_CORRIDOR_HALF_WIDTH_M,
  NEAR_GRID_DIM,
  NEAR_VERTEX_STEP_M,
  TileFetchPool,
  ULTRA_FAR_PAD_M,
  collectCorridorChunksWithWings,
  collectTier2ChunksWithWings,
  type DemTerrainDataset,
} from './demGridSampler3d.ts';
import { sampleRoadVergeApronY } from './roadMeshBuilder.ts';
import { createFallbackOsmSceneryDataset } from './osmLandcover3d.ts';
import { RoadsideClutter3D } from './roadsideClutter3d.ts';
import { SceneryInstancer3D } from './sceneryInstancer3d.ts';
import { ALPINE_ROUTE } from '../track.ts';
import type { CourseRoute, GpxTrackPoint } from '../types.ts';

test('CourseSpline3D exposes accurate localXZToLatLon round-trip and O(1) queryNearestRoad', () => {
  const lat0 = 45.09;
  const lon0 = 6.07;
  const metersPerDegLat = 111194.92664455873;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);

  const trackPoints: GpxTrackPoint[] = [];
  for (let i = 0; i <= 40; i++) {
    const d = i * 50; // 2km straight north-east
    const eastM = d * 0.6;
    const northM = d * 0.8;
    trackPoints.push({
      lat: lat0 + northM / metersPerDegLat,
      lon: lon0 + eastM / (metersPerDegLat * cosLat),
      ele: 800 + d * 0.06,
      cumulativeDistanceMeters: d,
    });
  }

  const course: CourseRoute = {
    id: 'test-geo-roundtrip',
    name: 'Geo Roundtrip Climb',
    description: '',
    totalDistanceKm: 2.0,
    totalAscentMeters: 120,
    maxGradient: 0.06,
    sectors: [
      {
        id: 's1',
        name: 'Climb',
        startKm: 0,
        endKm: 2.0,
        description: '',
        avgGradient: 0.06,
        maxGradient: 0.06,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: trackPoints,
  };

  const spline = new CourseSpline3D(course);
  assert.equal(spline.hasRealGeo, true);
  assert.ok(Math.abs(spline.meanLat - 45.097) < 0.02);

  // Round-trip origin
  const originBack = spline.localXZToLatLon(0, 0);
  assert.ok(Math.abs(originBack.lat - lat0) < 1e-6);
  assert.ok(Math.abs(originBack.lon - lon0) < 1e-6);

  // Query nearest road right on centerline and 12m off to the right
  const f = createRoadFrame3D();
  spline.sampleRoadFrame(1000, 0, f);
  const centerHit = spline.queryNearestRoad(f.position.x, f.position.z);
  assert.ok(centerHit !== null);
  assert.ok(centerHit.distToCenterM < 0.15, `expected near-zero center dist, got ${centerHit.distToCenterM}`);
  assert.ok(Math.abs(centerHit.roadY - f.position.y) < 0.2);
  assert.ok(Math.abs(centerHit.distAlongCourseM - 1000) < 5);

  const offsetHit = spline.queryNearestRoad(
    f.position.x + f.right.x * 12,
    f.position.z + f.right.z * 12
  );
  assert.ok(offsetHit !== null);
  assert.ok(Math.abs(offsetHit.distToCenterM - 12) < 0.5, `expected ~12m dist, got ${offsetHit.distToCenterM}`);

  // Far away point (> 100m from road) returns null cleanly in O(1)
  const farHit = spline.queryNearestRoad(f.position.x + 500, f.position.z + 500);
  assert.equal(farHit, null);
});

test('Terrain3D builds two-tier synthetic terrain with road-bed carving and O(1) height/cover queries', async () => {
  // Compact synthetic alpine route for fast unit verification
  const shortAlpine: CourseRoute = {
    ...ALPINE_ROUTE,
    id: 'test-short-alpine',
    totalDistanceKm: 4.0,
    sectors: [
      {
        id: 'a1',
        name: 'Alpine Valley',
        startKm: 0,
        endKm: 4.0,
        description: '',
        avgGradient: 0.08,
        maxGradient: 0.08,
        terrainStyle: 'steady',
      },
    ],
  };

  const spline = new CourseSpline3D(shortAlpine);
  assert.equal(spline.hasRealGeo, false);

  const terrain = new Terrain3D();
  const ok = await terrain.buildForCourse(spline, shortAlpine, 'alpine', 'n64');
  assert.equal(ok, true);

  // Near-corridor chunks + far vista should be mounted under terrain.root
  assert.ok(terrain.root.children.length >= 2);

  // Verify linear [0..1] UV orientation on both Tier 1 near chunks and Tier 2 far vista
  let checkedNear = 0;
  let checkedFar = 0;
  for (const child of terrain.root.children) {
    if (!(child instanceof THREE.Mesh)) continue;
    const geom = child.geometry as THREE.BufferGeometry;
    const pos = geom.getAttribute('position');
    const uv = geom.getAttribute('uv');
    assert.ok(uv !== undefined, `${child.name} must define a uv attribute`);
    assert.equal(uv.count, pos.count);

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const spanX = Math.max(1e-6, maxX - minX);
    const spanZ = Math.max(1e-6, maxZ - minZ);
    for (let i = 0; i < pos.count; i++) {
      const expectedU = (pos.getX(i) - minX) / spanX;
      // flipY=true canvas upload: v=1 at minZ (North/top), v=0 at maxZ (South/bottom)
      const expectedV = 1 - (pos.getZ(i) - minZ) / spanZ;
      assert.ok(Math.abs(uv.getX(i) - expectedU) < 1e-4, `${child.name} u mismatch at ${i}`);
      assert.ok(Math.abs(uv.getY(i) - expectedV) < 1e-4, `${child.name} v mismatch at ${i}`);
    }

    // Synthetic / unloaded meshes stay cleanly on vertex colors with map=null
    const mat = child.material as THREE.MeshLambertMaterial;
    assert.equal(mat.map, null);
    assert.equal(mat.vertexColors, true);

    if (child.name.startsWith('terrain-near-')) checkedNear++;
    if (child.name.startsWith('terrain-far-')) checkedFar++;
  }
  assert.ok(checkedNear >= 1, 'expected at least 1 Tier 1 near chunk');
  assert.ok(checkedFar >= 1, 'expected at least 1 Tier 2 far chunk');

  // Sample height right along the road centerline vs far ridge
  const f = createRoadFrame3D();
  spline.sampleRoadFrame(2000, 0, f);
  const roadGroundY = terrain.sampleTerrainHeight(f.position.x, f.position.z);
  assert.ok(Number.isFinite(roadGroundY));
  // Road carving keeps terrain near or slightly below road surface along centerline (no floating spikes above tarmac)
  assert.ok(
    roadGroundY <= f.position.y + 4.0 && roadGroundY >= f.position.y - 6.0,
    `expected carved terrain near roadY=${f.position.y}, got ${roadGroundY}`
  );

  const cover = terrain.sampleTerrainCover(f.position.x + 300, f.position.z);
  assert.ok(['forest', 'meadow', 'farmland', 'rock', 'snow', 'water', 'arid'].includes(cover));

  // Verify live satellite overlay toggle, preset toggle, visibility culling & clean disposal
  assert.equal(terrain.getSatelliteOverlayEnabled(), true);
  terrain.setSatelliteOverlayEnabled(false);
  assert.equal(terrain.getSatelliteOverlayEnabled(), false);
  terrain.setSatelliteOverlayEnabled(true);
  assert.equal(terrain.getSatelliteOverlayEnabled(), true);

  terrain.setStylePreset('gamecube', 4);
  terrain.updateVisibility(new THREE.Vector3(f.position.x, f.position.y + 4, f.position.z));
  terrain.dispose();
  assert.equal(terrain.root.children.length, 0);
});

function makeStraightCourse(id: string, lengthKm: number, stepM = 50, baseEleM = 100): CourseRoute {
  const numPts = Math.floor((lengthKm * 1000) / stepM);
  const trackPoints: GpxTrackPoint[] = [];
  const lat0 = 44.0;
  const lon0 = 6.0;
  const metersPerDegLat = 111194.92664455873;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);

  for (let i = 0; i <= numPts; i++) {
    const d = i * stepM;
    const eastM = d * 0.8;
    const northM = d * 0.6;
    trackPoints.push({
      lat: lat0 + northM / metersPerDegLat,
      lon: lon0 + eastM / (metersPerDegLat * cosLat),
      ele: baseEleM,
      cumulativeDistanceMeters: d,
    });
  }

  return {
    id,
    name: `Test Course ${id}`,
    description: '',
    totalDistanceKm: lengthKm,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 's1',
        name: 'Flat Test',
        startKm: 0,
        endKm: lengthKm,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: trackPoints,
  };
}

function makeSyntheticDemDataset(
  spline: CourseSpline3D,
  course: CourseRoute,
  heightFn: (x: number, z: number) => number
): DemTerrainDataset {
  const chunkCoords = collectCorridorChunksWithWings(spline);
  let sMinX = Infinity;
  let sMaxX = -Infinity;
  let sMinZ = Infinity;
  let sMaxZ = -Infinity;
  const nearChunks = chunkCoords.map(({ cx, cz }) => {
    const ox = cx * NEAR_CHUNK_SIZE_M;
    const oz = cz * NEAR_CHUNK_SIZE_M;
    if (ox < sMinX) sMinX = ox;
    if (ox + NEAR_CHUNK_SIZE_M > sMaxX) sMaxX = ox + NEAR_CHUNK_SIZE_M;
    if (oz < sMinZ) sMinZ = oz;
    if (oz + NEAR_CHUNK_SIZE_M > sMaxZ) sMaxZ = oz + NEAR_CHUNK_SIZE_M;
    const elevs = new Float32Array(NEAR_GRID_DIM * NEAR_GRID_DIM);
    for (let r = 0; r < NEAR_GRID_DIM; r++) {
      const vz = oz + r * NEAR_VERTEX_STEP_M;
      for (let c = 0; c < NEAR_GRID_DIM; c++) {
        const vx = ox + c * NEAR_VERTEX_STEP_M;
        elevs[r * NEAR_GRID_DIM + c] = spline.baseElevationM + heightFn(vx, vz);
      }
    }
    return { cx, cz, elevationsM: elevs, rgb: null };
  });

  const farStepM = 200;
  const minX = sMinX - 18000;
  const maxX = sMaxX + 18000;
  const minZ = sMinZ - 18000;
  const maxZ = sMaxZ + 18000;
  const cols = Math.max(4, Math.ceil((maxX - minX) / farStepM) + 1);
  const rows = Math.max(4, Math.ceil((maxZ - minZ) / farStepM) + 1);
  const farElevs = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const vz = minZ + r * farStepM;
    for (let c = 0; c < cols; c++) {
      const vx = minX + c * farStepM;
      farElevs[r * cols + c] = spline.baseElevationM + heightFn(vx, vz);
    }
  }

  const uStepM = 1200;
  const uMinX = sMinX - 42000;
  const uMaxX = sMaxX + 42000;
  const uMinZ = sMinZ - 42000;
  const uMaxZ = sMaxZ + 42000;
  const uCols = Math.max(4, Math.ceil((uMaxX - uMinX) / uStepM) + 1);
  const uRows = Math.max(4, Math.ceil((uMaxZ - uMinZ) / uStepM) + 1);
  const uElevs = new Float32Array(uCols * uRows);
  for (let r = 0; r < uRows; r++) {
    const vz = uMinZ + r * uStepM;
    for (let c = 0; c < uCols; c++) {
      const vx = uMinX + c * uStepM;
      uElevs[r * uCols + c] = spline.baseElevationM + heightFn(vx, vz);
    }
  }

  return {
    schemaVersion: DEM_CACHE_SCHEMA_VERSION,
    courseId: course.id,
    demVerticalBiasM: 0,
    hasCoastalWater: false,
    nearChunks,
    farGrid: {
      minX,
      minZ,
      stepM: farStepM,
      cols,
      rows,
      elevationsM: farElevs,
      rgb: null,
    },
    ultraFarGrid: {
      minX: uMinX,
      minZ: uMinZ,
      stepM: uStepM,
      cols: uCols,
      rows: uRows,
      elevationsM: uElevs,
      tilesLoaded: 1,
      zoom: 9,
    },
  };
}

test('CourseSpline3D.queryNearestRoad resolves exact segment distance at 50m and 54m across 64m cells with zero-alloc out reuse', () => {
  const course = makeStraightCourse('nearest-54m', 2.0, 50, 120);
  const spline = new CourseSpline3D(course);
  const f = createRoadFrame3D();
  const out = { distToCenterM: 0, roadY: 0, distAlongCourseM: 0 };

  for (const distM of [125, 380, 910, 1540]) {
    spline.sampleRoadFrame(distM, 0, f);
    for (const latM of [-54, -50, 50, 54]) {
      const qx = f.position.x + f.right.x * latM;
      const qz = f.position.z + f.right.z * latM;
      const hit = spline.queryNearestRoad(qx, qz, out);
      assert.ok(hit !== null, `expected hit at dist=${distM}, lat=${latM}`);
      assert.equal(hit, out, 'expected returned object to reuse pre-allocated out');
      assert.ok(
        Math.abs(hit.distToCenterM - Math.abs(latM)) < 0.35,
        `expected distToCenterM ~ ${Math.abs(latM)}, got ${hit.distToCenterM}`
      );
      assert.ok(
        Math.abs(hit.distAlongCourseM - distM) < 0.5,
        `expected distAlongCourseM ~ ${distM}, got ${hit.distAlongCourseM}`
      );
    }
  }
});

test('Terrain3D Tier 1 carves 24m/55m corridor, omits <=13m triangles, clamps <10m centroids, and depresses Tier 2/3', async () => {
  const course = makeStraightCourse('steep-cliff-carve', 1.2, 40, 100);
  const spline = new CourseSpline3D(course);

  // Steep side-slope cliff rising +45m immediately right of road and dropping -45m on left
  const cliffHeight = (x: number, z: number): number => {
    const f0 = createRoadFrame3D();
    spline.sampleRoadFrame(0, 0, f0);
    const fEnd = createRoadFrame3D();
    spline.sampleRoadFrame(600, 0, fEnd);
    const dirX = fEnd.position.x - f0.position.x;
    const dirZ = fEnd.position.z - f0.position.z;
    const inv = 1 / Math.hypot(dirX, dirZ);
    const signedLat = (x - f0.position.x) * (dirZ * inv) - (z - f0.position.z) * (dirX * inv);
    return Math.max(-45, Math.min(45, signedLat * 2.5));
  };

  const dem = makeSyntheticDemDataset(spline, course, cliffHeight);
  const terrain = new Terrain3D();
  const ok1 = await terrain.buildForCourse(spline, course, 'alpine', 'gamecube', undefined, {
    satelliteOverlayEnabled: false,
    demDatasetOverride: dem,
  });
  assert.equal(ok1, true);

  const roadHit = { distToCenterM: 0, roadY: 0, distAlongCourseM: 0 };
  let sawOmittedNearChunk = false;
  let checkedVertices = 0;
  let checkedNearTriangles = 0;

  for (const child of terrain.root.children) {
    if (!(child instanceof THREE.Mesh)) continue;
    const geom = child.geometry as THREE.BufferGeometry;
    const pos = geom.getAttribute('position') as THREE.BufferAttribute;
    const idx = geom.getIndex();

    if (child.name.startsWith('terrain-near-')) {
      if (idx && idx.count < (NEAR_GRID_DIM - 1) * (NEAR_GRID_DIM - 1) * 6) {
        sawOmittedNearChunk = true;
      }
      for (let i = 0; i < pos.count; i++) {
        const vx = pos.getX(i);
        const vy = pos.getY(i);
        const vz = pos.getZ(i);
        const hit = spline.queryNearestRoad(vx, vz, roadHit);
        if (!hit) continue;
        checkedVertices++;
        if (hit.distToCenterM <= 24) {
          assert.ok(
            vy <= hit.roadY - 1.6 + 0.01,
            `expected <=24m vertex below roadY-1.6 (${hit.roadY - 1.6}), got ${vy}`
          );
        } else if (hit.distToCenterM <= 55) {
          const ceiling = hit.roadY - 1.6 + (hit.distToCenterM - 24) * 0.55;
          assert.ok(
            vy <= ceiling + 0.05,
            `expected 24..55m vertex below cut-bank ceiling (${ceiling}), got ${vy}`
          );
        }
      }
      if (idx) {
        const arr = idx.array;
        for (let t = 0; t < arr.length; t += 3) {
          checkedNearTriangles++;
          const i0 = arr[t];
          const i1 = arr[t + 1];
          const i2 = arr[t + 2];
          const d0 = spline.queryNearestRoad(pos.getX(i0), pos.getZ(i0))?.distToCenterM ?? Infinity;
          const d1 = spline.queryNearestRoad(pos.getX(i1), pos.getZ(i1))?.distToCenterM ?? Infinity;
          const d2 = spline.queryNearestRoad(pos.getX(i2), pos.getZ(i2))?.distToCenterM ?? Infinity;
          assert.ok(
            !(d0 <= 13 && d1 <= 13 && d2 <= 13),
            'expected triangles with all 3 vertices <=13m from road to be omitted'
          );
          const cx = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3;
          const cy = (pos.getY(i0) + pos.getY(i1) + pos.getY(i2)) / 3;
          const cz = (pos.getZ(i0) + pos.getZ(i1) + pos.getZ(i2)) / 3;
          const cHit = spline.queryNearestRoad(cx, cz, roadHit);
          if (cHit && cHit.distToCenterM < 10) {
            assert.ok(
              cy <= cHit.roadY - 0.35 + 0.02,
              `expected <10m triangle centroid below roadY-0.35, got ${cy} vs ${cHit.roadY}`
            );
          }
        }
      }
    }
  }

  assert.ok(sawOmittedNearChunk, 'expected Tier 1 road-bed triangles <=13m to be omitted');
  assert.ok(checkedVertices > 0 && checkedNearTriangles > 0);

  // Verify Tier 2 & Tier 3 depression on flat DEM
  terrain.dispose();

  const flatCourse = makeStraightCourse('flat-depress', 1.2, 40, 100);
  const flatSpline = new CourseSpline3D(flatCourse);
  const flatDem = makeSyntheticDemDataset(flatSpline, flatCourse, () => 0);
  const flatTerrain = new Terrain3D();
  const ok2 = await flatTerrain.buildForCourse(flatSpline, flatCourse, 'alpine', 'gamecube', undefined, {
    satelliteOverlayEnabled: false,
    demDatasetOverride: flatDem,
  });
  assert.equal(ok2, true);

  const farMeshes: THREE.Mesh[] = [];
  let ultraFarMesh: THREE.Mesh | null = null;
  for (const child of flatTerrain.root.children) {
    if (!(child instanceof THREE.Mesh)) continue;
    if (child.name.startsWith('terrain-far-')) farMeshes.push(child);
    if (child.name === 'terrain-ultra-far-vista') ultraFarMesh = child;
  }
  assert.ok(farMeshes.length >= 1, 'expected at least 1 Tier 2 far chunk');
  assert.ok(ultraFarMesh !== null, 'expected Tier 3 ultra-far mesh');

  let checkedTier2Inner = 0;
  for (const fm of farMeshes) {
    const pos = fm.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const corr = flatSpline.queryCorridorDistance(vx, vz, 3);
      if (corr && corr.distToRoadM < 1150) {
        checkedTier2Inner++;
        assert.ok(
          vy <= corr.roadY - 119.5,
          `expected Tier 2 depressed by -120m inside 1200m, got ${vy}`
        );
      }
    }
  }
  assert.ok(checkedTier2Inner > 0, 'expected inner Tier 2 vertices inside 1200m');

  const tier2Chunks = collectTier2ChunksWithWings(flatSpline);
  const ufPos = ultraFarMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
  let checkedTier3Inner = 0;
  for (let i = 0; i < ufPos.count; i++) {
    const vx = ufPos.getX(i);
    const vy = ufPos.getY(i);
    const vz = ufPos.getZ(i);
    const insideTier2 = tier2Chunks.some(
      (c) =>
        vx >= c.cx * FAR_CHUNK_SIZE_M &&
        vx <= (c.cx + 1) * FAR_CHUNK_SIZE_M &&
        vz >= c.cz * FAR_CHUNK_SIZE_M &&
        vz <= (c.cz + 1) * FAR_CHUNK_SIZE_M
    );
    if (insideTier2) {
      checkedTier3Inner++;
      assert.ok(vy <= -179.0, `expected Tier 3 depressed by -180m under Tier 2, got ${vy}`);
    }
  }
  assert.ok(checkedTier3Inner > 0, 'expected Tier 3 vertices under Tier 2 footprint');

  // Verify sampleVisualGroundHeight matches road verge apron on [3.75m, 16m] and terrain beyond 16m
  const fMid = createRoadFrame3D();
  flatSpline.sampleRoadFrame(600, 0, fMid);
  for (const latM of [4.2, 6.5, 11.0]) {
    const sx = fMid.position.x + fMid.right.x * latM;
    const sz = fMid.position.z + fMid.right.z * latM;
    const vH = flatTerrain.sampleVisualGroundHeight(sx, sz);
    const expectedApron = sampleRoadVergeApronY(latM, fMid.position.y);
    assert.ok(
      Math.abs(vH - expectedApron) < 0.05,
      `expected sampleVisualGroundHeight(${latM}m) ~ verge apron ${expectedApron}, got ${vH}`
    );
  }
  const outerVergeX = fMid.position.x + fMid.right.x * 15.0;
  const outerVergeZ = fMid.position.z + fMid.right.z * 15.0;
  const expectedOuterVerge = Math.max(
    flatTerrain.sampleTerrainHeight(outerVergeX, outerVergeZ),
    sampleRoadVergeApronY(15.0, fMid.position.y)
  );
  assert.ok(
    Math.abs(flatTerrain.sampleVisualGroundHeight(outerVergeX, outerVergeZ) - expectedOuterVerge) < 0.05,
    `expected sampleVisualGroundHeight(15m) ~ max(terrain, apron) ${expectedOuterVerge}`
  );
  const outerX = fMid.position.x + fMid.right.x * 26.0;
  const outerZ = fMid.position.z + fMid.right.z * 26.0;
  assert.ok(
    Math.abs(
      flatTerrain.sampleVisualGroundHeight(outerX, outerZ) -
        flatTerrain.sampleTerrainHeight(outerX, outerZ)
    ) < 1e-4,
    'expected sampleVisualGroundHeight beyond 16m to match sampleTerrainHeight'
  );

  flatTerrain.dispose();

  // Verify expanded 85km view distance constants and high-altitude mountain DEM (+1800m above base)
  // never causes Tier 3 vertical exaggeration to poke through Tier 2 inside the Tier 2 footprint
  assert.equal(ULTRA_FAR_PAD_M, 85000);
  assert.equal(NEAR_CORRIDOR_HALF_WIDTH_M, 1250);
  assert.equal(FAR_CHUNK_CORRIDOR_RADIUS_M, 22000);

  const highDem = makeSyntheticDemDataset(flatSpline, flatCourse, () => 1800);
  const highTerrain = new Terrain3D();
  const okHigh = await highTerrain.buildForCourse(
    flatSpline,
    flatCourse,
    'alpine',
    'gamecube',
    undefined,
    {
      satelliteOverlayEnabled: false,
      demDatasetOverride: highDem,
    }
  );
  assert.equal(okHigh, true);

  let highUltraFarMesh: THREE.Mesh | null = null;
  for (const child of highTerrain.root.children) {
    if (child instanceof THREE.Mesh && child.name === 'terrain-ultra-far-vista') {
      highUltraFarMesh = child;
    }
  }
  assert.ok(highUltraFarMesh !== null);

  const highUfPos = highUltraFarMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
  let checkedHighTier3Inner = 0;
  for (let i = 0; i < highUfPos.count; i++) {
    const vx = highUfPos.getX(i);
    const vy = highUfPos.getY(i);
    const vz = highUfPos.getZ(i);
    const insideTier2 = tier2Chunks.some(
      (c) =>
        vx >= c.cx * FAR_CHUNK_SIZE_M &&
        vx <= (c.cx + 1) * FAR_CHUNK_SIZE_M &&
        vz >= c.cz * FAR_CHUNK_SIZE_M &&
        vz <= (c.cz + 1) * FAR_CHUNK_SIZE_M
    );
    if (insideTier2) {
      checkedHighTier3Inner++;
      const tier2Y = highTerrain.sampleTerrainHeight(vx, vz);
      assert.ok(
        vy <= tier2Y - 179.0,
        `expected high-altitude Tier 3 vertex (${vy}) at least 180m below Tier 2 surface (${tier2Y})`
      );
    }
  }
  assert.ok(checkedHighTier3Inner > 0, 'expected high-altitude Tier 3 vertices inside Tier 2');
  highTerrain.dispose();
});

test('TileFetchPool enforces maxCacheEntries LRU eviction', async () => {
  let fetchCount = 0;
  const pool = new TileFetchPool({
    maxConcurrent: 2,
    maxCacheEntries: 3,
    fetcher: async () => {
      fetchCount++;
      return new Uint8ClampedArray([1, 2, 3, 4]);
    },
  });

  await pool.fetchAll([
    { key: 'k1', url: 'https://example.com/t1.png' },
    { key: 'k2', url: 'https://example.com/t2.png' },
    { key: 'k3', url: 'https://example.com/t3.png' },
  ]);
  assert.equal(pool.getCacheSize(), 3);
  assert.equal(fetchCount, 3);

  // Access k1 via get() so k2 becomes LRU, then insert k4 -> k2 evicted
  assert.ok(pool.get('k1') !== null);
  await pool.fetchAll([{ key: 'k4', url: 'https://example.com/t4.png' }]);
  assert.equal(pool.getCacheSize(), 3);
  assert.equal(fetchCount, 4);
  assert.equal(pool.has('k1'), true);
  assert.equal(pool.has('k2'), false);

  // k1 stays in cache (no fetch); k2 was evicted so refetching increments fetchCount
  await pool.fetchAll([{ key: 'k1', url: 'https://example.com/t1.png' }]);
  assert.equal(fetchCount, 4);
  await pool.fetchAll([{ key: 'k2', url: 'https://example.com/t2.png' }]);
  assert.equal(fetchCount, 5);
  assert.equal(pool.getCacheSize(), 3);
});

test('RoadsideClutter3D slides cleanly, respects road/building/chute clearances, grounds upright, and disposes cleanly', async () => {
  const course = makeStraightCourse('clutter-3km', 3.0, 50, 400);
  const spline = new CourseSpline3D(course);
  const dem = makeSyntheticDemDataset(spline, course, () => 0);
  const terrain = new Terrain3D();
  const ok = await terrain.buildForCourse(spline, course, 'french-countryside', 'gamecube', undefined, {
    satelliteOverlayEnabled: false,
    demDatasetOverride: dem,
  });
  assert.equal(ok, true);

  const baseOsm = createFallbackOsmSceneryDataset(spline, terrain, course);
  const bFrame = createRoadFrame3D();
  spline.sampleRoadFrame(600, 12, bFrame);
  const osmWithBuilding = {
    ...baseOsm,
    buildings: [
      ...baseOsm.buildings,
      {
        x: bFrame.position.x,
        z: bFrame.position.z,
        widthM: 14,
        depthM: 14,
        heightM: 8,
        yawRad: 0,
        distToRoadM: 12,
      },
    ],
  };

  const clutter = new RoadsideClutter3D();
  clutter.configureForCourse(
    spline,
    terrain,
    osmWithBuilding,
    course,
    'french-countryside',
    'gamecube'
  );
  clutter.update(500);

  const stats500 = clutter.getActiveStats();
  assert.ok(stats500.totalActive > 200, `expected >200 active clutter instances, got ${stats500.totalActive}`);

  const mat = new THREE.Matrix4();
  const roadHit = { distToCenterM: 0, roadY: 0, distAlongCourseM: 0 };
  let verifiedCount = 0;

  for (const child of clutter.root.children) {
    if (!(child instanceof THREE.InstancedMesh)) continue;
    for (let i = 0; i < child.count; i++) {
      child.getMatrixAt(i, mat);
      const e = mat.elements;
      const sx = Math.hypot(e[0], e[1], e[2]);
      if (sx < 0.01) continue;
      verifiedCount++;

      const wx = e[12];
      const wy = e[13];
      const wz = e[14];
      const hit = spline.queryNearestRoad(wx, wz, roadHit);

      const minClear =
        child.name === 'clutter-trees-a' || child.name === 'clutter-trees-b'
          ? 7.5
          : child.name === 'clutter-bushes' || child.name === 'clutter-rocks'
          ? 5.2
          : 4.4;
      if (hit !== null) {
        assert.ok(
          hit.distToCenterM >= minClear - 0.1,
          `expected ${child.name} clearance >= ${minClear}m, got ${hit.distToCenterM}`
        );
      }

      const sy = Math.hypot(e[4], e[5], e[6]);
      assert.ok(
        sy > 0.01 && e[5] / sy > 0.85,
        `expected ${child.name} upright (e[5]/sy > 0.85), got ${e[5] / Math.max(1e-6, sy)}`
      );

      const expectedY = terrain.sampleVisualGroundHeight(wx, wz, hit);
      assert.ok(
        Math.abs(wy - expectedY) < 0.08,
        `expected ${child.name} grounded to ${expectedY}, got ${wy}`
      );

      // Verify building exclusion footprint
      const bdx = Math.abs(wx - bFrame.position.x);
      const bdz = Math.abs(wz - bFrame.position.z);
      assert.ok(
        bdx > 6.5 || bdz > 6.5,
        `expected clutter excluded from building box at (600,12), got dx=${bdx}, dz=${bdz}`
      );
    }
  }
  assert.ok(verifiedCount > 200);

  // Slide window forward to 1900m and verify instances track the new window
  clutter.update(1900);
  const grassMesh = clutter.root.children.find((c) => c.name === 'clutter-grass') as THREE.InstancedMesh;
  let farForwardCount = 0;
  for (let i = 0; i < grassMesh.count; i++) {
    grassMesh.getMatrixAt(i, mat);
    if (Math.hypot(mat.elements[0], mat.elements[1], mat.elements[2]) < 0.01) continue;
    const hit = spline.queryNearestRoad(mat.elements[12], mat.elements[14], roadHit);
    if (hit && hit.distAlongCourseM > 1400) farForwardCount++;
  }
  assert.ok(farForwardCount > 50, 'expected sliding clutter window to repopulate past 1400m');

  clutter.setStylePreset('n64');
  clutter.setStylePreset('gamecube');
  clutter.dispose();
  assert.equal(clutter.root.children.length, 0);
  terrain.dispose();
});

test('SceneryInstancer3D streams 120km courses around camera without late-route starvation', async () => {
  const course: CourseRoute = {
    ...makeStraightCourse('long-120km', 120, 500, 300),
    gpxTrackPoints: undefined,
  };
  const spline = new CourseSpline3D(course);
  const terrain = new Terrain3D();
  const ok = await terrain.buildForCourse(spline, course, 'alpine', 'gamecube', undefined, {
    satelliteOverlayEnabled: false,
  });
  assert.equal(ok, true);
  const osmData = createFallbackOsmSceneryDataset(spline, terrain, course);

  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline, terrain, osmData, course, 'alpine', 'gamecube', 1);

  const sumCounts = (c: { trees: number; buildings: number; roadsideProps: number; spectators: number }) =>
    c.trees + c.buildings + c.roadsideProps + c.spectators;

  const f = createRoadFrame3D();
  spline.sampleRoadFrame(0, 0, f);
  const camPos = new THREE.Vector3(f.position.x, f.position.y, f.position.z);
  scenery.update(camPos, 0, 0, 0);
  const liveStart = scenery.getLiveSegmentIndices();
  assert.ok(liveStart.length <= 10 && liveStart.includes(0));

  for (const d of [20000, 40000, 60000, 80000, 96000, 100000, 104000, 108000, 110000, 110000]) {
    spline.sampleRoadFrame(d, 0, f);
    camPos.set(f.position.x, f.position.y, f.position.z);
    scenery.update(camPos, 1, 0.016, d);
  }
  const live110 = scenery.getLiveSegmentIndices();
  assert.ok(live110.length <= 10, `expected <=10 live segments, got ${live110.length}`);
  assert.ok(live110.includes(55), 'expected segment 55 (110km) to stream in');
  assert.ok(!live110.includes(0), 'expected early segment 0 to evict');
  assert.ok(sumCounts(scenery.getTotalLiveCounts()) > 0, 'expected non-zero scenery at 110km');

  spline.sampleRoadFrame(119500, 0, f);
  camPos.set(f.position.x, f.position.y, f.position.z);
  scenery.update(camPos, 2, 0.016, 119500);
  const liveFinish = scenery.getLiveSegmentIndices();
  assert.ok(liveFinish.length <= 10);
  assert.ok(liveFinish.includes(59), 'expected finish segment 59 (119.5km) to stream in');
  assert.ok(sumCounts(scenery.getTotalLiveCounts()) > 0, 'expected finish chute / scenery at 119.5km');

  scenery.dispose();
  assert.equal(scenery.getLiveSegmentIndices().length, 0);
  assert.equal(scenery.root.children.length, 0);
  terrain.dispose();
});
