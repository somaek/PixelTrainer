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
import { buildCourseRoadMeshes, sampleRoadVergeApronY } from './roadMeshBuilder.ts';
import { PackPositioning3D } from './packPositioning3d.ts';
import { syncSharedRoadElevations } from '../routeDemElevation.ts';
import { createFallbackOsmSceneryDataset } from './osmLandcover3d.ts';
import { RoadsideClutter3D } from './roadsideClutter3d.ts';
import { SceneryInstancer3D } from './sceneryInstancer3d.ts';
import {
  BIOME_SATELLITE_TREE_PALETTES,
  buildBroadleafTreeGeometry,
  buildConiferTreeGeometry,
  buildCypressTreeGeometry,
  buildUmbrellaPineTreeGeometry,
  composeNaturalTreeMatrix,
  sampleTreeFoliageColor,
} from './treeGeometry3d.ts';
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
            vy <= hit.roadY - 1.6 + 0.01 && vy >= hit.roadY - 1.6 - 0.01,
            `expected <=24m vertex moulded to roadY-1.6 (${hit.roadY - 1.6}), got ${vy}`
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
        child.name.startsWith('clutter-trees-')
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

test('Self-overlapping routes: out-and-back 180° turnaround bulb, canonical snapping, safety cones, and split-lane rider separation', () => {
  const lat0 = 45.0;
  const lon0 = 6.0;
  const metersPerDegLat = 111194.92664455873;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);

  // Build a 2.0km out-and-back course: 0..1000m outbound north, sharp 180° reversal at 1000m,
  // 1000..2000m return south with +3.2m GPS drift and +4.0m elevation drift on the return leg.
  const trackPoints: GpxTrackPoint[] = [];
  const stepM = 20;
  for (let d = 0; d <= 1000; d += stepM) {
    trackPoints.push({
      lat: lat0 + d / metersPerDegLat,
      lon: lon0,
      ele: 200 + d * 0.04,
      cumulativeDistanceMeters: d,
    });
  }
  for (let d = 1000 + stepM; d <= 2000; d += stepM) {
    const northM = 2000 - d;
    const eastDriftM = 3.2; // GPS drift well within 11m overlap snap threshold
    trackPoints.push({
      lat: lat0 + northM / metersPerDegLat,
      lon: lon0 + eastDriftM / (metersPerDegLat * cosLat),
      ele: 200 + northM * 0.04 + 4.0,
      cumulativeDistanceMeters: d,
    });
  }

  // 1. Verify pre-LOESS syncSharedRoadElevations unifies return-leg elevation to outbound elevation
  const dists = Float64Array.from(trackPoints.map((p) => p.cumulativeDistanceMeters));
  const lats = Float64Array.from(trackPoints.map((p) => p.lat));
  const lons = Float64Array.from(trackPoints.map((p) => p.lon));
  const rawEles = Float64Array.from(trackPoints.map((p) => p.ele));
  const syncedEles = syncSharedRoadElevations(dists, lats, lons, rawEles, stepM);
  // At d=400m (idx 20) vs d=1600m (idx 80, same physical location 400m north of start)
  assert.ok(
    Math.abs(syncedEles[80] - syncedEles[20]) < 0.05,
    `expected return elevation at 1600m (${syncedEles[80]}) unified to outbound 400m (${syncedEles[20]})`
  );

  const course: CourseRoute = {
    id: 'test-out-and-back-2km',
    name: 'Out and Back Test',
    description: '',
    totalDistanceKm: 2.0,
    totalAscentMeters: 40,
    maxGradient: 0.04,
    sectors: [
      {
        id: 's1',
        name: 'Out and Back',
        startKm: 0,
        endKm: 2.0,
        description: '',
        avgGradient: 0.04,
        maxGradient: 0.04,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: trackPoints,
  };

  const spline = new CourseSpline3D(course);

  // 2. Verify 180° turnaround bulb synthesis at ~1000m without downstream distM drift
  assert.equal(spline.turnaroundBulbs.length, 1, 'expected 1 turnaround bulb at 1000m reversal');
  assert.ok(Math.abs(spline.turnaroundBulbs[0].distM - 1000) < 15);
  assert.ok(Math.abs(spline.turnaroundBulbs[0].radiusM - 7.0) < 0.5);
  assert.equal(spline.totalDistanceM, 2000, 'expected exact downstream totalDistanceM preserved');

  // Verify smooth curvature across the turnaround (no pinch cusp)
  const fTurn = createRoadFrame3D();
  for (let d = 975; d <= 1025; d += 2.5) {
    spline.sampleRoadFrame(d, 0, fTurn);
    assert.ok(
      Math.abs(fTurn.curvature) < 0.35,
      `expected smooth bulb curvature at d=${d}m, got ${fTurn.curvature}`
    );
  }

  // 3. Verify 'opposite-dir' classification, canonical snapping, and exact inverted frame on return leg
  const fOut = createRoadFrame3D();
  const fRet = createRoadFrame3D();
  spline.sampleRoadFrame(500, 0, fOut);
  spline.sampleRoadFrame(1500, 0, fRet);

  assert.equal(fOut.overlapType, 'opposite-dir');
  assert.equal(fOut.isCanonicalPass, true);
  assert.ok(fOut.twoWayBlend > 0.95, `expected twoWayBlend ~ 1.0 at 500m, got ${fOut.twoWayBlend}`);

  assert.equal(fRet.overlapType, 'opposite-dir');
  assert.equal(fRet.isCanonicalPass, false);
  assert.ok(fRet.twoWayBlend > 0.95, `expected twoWayBlend ~ 1.0 at 1500m, got ${fRet.twoWayBlend}`);

  // Return pass centerline & altitude must snap onto Pass 1's canonical centerline
  const centerGapM = Math.hypot(
    fRet.position.x - fOut.position.x,
    fRet.position.z - fOut.position.z
  );
  assert.ok(centerGapM < 0.25, `expected return centerline snapped to outbound (<0.25m), got ${centerGapM}`);
  assert.ok(
    Math.abs(fRet.position.y - fOut.position.y) < 0.15,
    `expected return altitude snapped to outbound, got ${fRet.position.y} vs ${fOut.position.y}`
  );

  // Tangent and right vectors on return pass must be strictly -canonicalTangent and -canonicalRight
  const dotTangent =
    fOut.tangent.x * fRet.tangent.x +
    fOut.tangent.y * fRet.tangent.y +
    fOut.tangent.z * fRet.tangent.z;
  const dotRight = fOut.right.x * fRet.right.x + fOut.right.z * fRet.right.z;
  assert.ok(dotTangent < -0.98, `expected opposite tangents (dot < -0.98), got ${dotTangent}`);
  assert.ok(dotRight < -0.98, `expected opposite right vectors (dot < -0.98), got ${dotRight}`);

  // 4. Verify PackPositioning3D keeps outbound (500m) and return (1500m) riders in separate right-hand lanes (>= 0.96m apart)
  const pack = new PackPositioning3D();
  const mockRiders = [
    { id: 'out-1', name: 'Out 1', distance: 500, speed: 11, currentPower: 260, laneOffset: 0 },
    { id: 'out-2', name: 'Out 2', distance: 498, speed: 11, currentPower: 250, laneOffset: 0 },
    { id: 'ret-1', name: 'Ret 1', distance: 1500, speed: 11, currentPower: 260, laneOffset: 0 },
    { id: 'ret-2', name: 'Ret 2', distance: 1498, speed: 11, currentPower: 250, laneOffset: 0 },
  ] as unknown as Parameters<PackPositioning3D['update']>[0];

  pack.update(mockRiders, spline, 0.05, 2000);

  const out1 = pack.getPlacement('out-1')!;
  const ret1 = pack.getPlacement('ret-1')!;
  assert.ok(out1 !== undefined && ret1 !== undefined);
  assert.ok(out1.laneM >= 0.48, `expected outbound rider in right lane >= +0.48m, got ${out1.laneM}`);
  assert.ok(ret1.laneM >= 0.48, `expected return rider in right lane >= +0.48m, got ${ret1.laneM}`);

  // World-space separation between outbound rider at 500m and oncoming return rider at 1500m
  const fOutRider = createRoadFrame3D();
  const fRetRider = createRoadFrame3D();
  spline.sampleRoadFrame(out1.visualDistM, out1.laneM, fOutRider);
  spline.sampleRoadFrame(ret1.visualDistM, ret1.laneM, fRetRider);
  const worldSepM = Math.hypot(
    fOutRider.position.x - fRetRider.position.x,
    fOutRider.position.z - fRetRider.position.z
  );
  assert.ok(
    worldSepM >= 0.96,
    `expected oncoming riders separated by >= 0.96m across centerline, got ${worldSepM.toFixed(2)}m`
  );

  // 5. Verify buildCourseRoadMeshes deduplicates shared asphalt and builds turnaround pad mesh
  const roadBuilt = buildCourseRoadMeshes(spline, course, 'alpine');
  const padGroup = roadBuilt.root.children.find((c) => c.name === 'road-turnaround-pads');
  assert.ok(padGroup !== undefined, 'expected turnaround pad mesh group for out-and-back bulb');
  roadBuilt.dispose();
});

test('Self-overlapping routes: repeated same-dir section deduplicates tarmac and figure-8 crossing lifts secondary ribbon', () => {
  const lat0 = 45.0;
  const lon0 = 6.0;
  const metersPerDegLat = 111194.92664455873;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);

  // A. Repeated section (lollipop / partial circuit repeating 0..500m at 1500..2000m in the same direction)
  const loopPts: GpxTrackPoint[] = [];
  let cumD = 0;
  let lastEastM = 0;
  let lastNorthM = 0;
  const pushPt = (eastM: number, northM: number, ele: number) => {
    if (loopPts.length > 0) {
      cumD += Math.hypot(eastM - lastEastM, northM - lastNorthM);
    }
    lastEastM = eastM;
    lastNorthM = northM;
    loopPts.push({
      lat: lat0 + northM / metersPerDegLat,
      lon: lon0 + eastM / (metersPerDegLat * cosLat),
      ele,
      cumulativeDistanceMeters: cumD,
    });
  };

  // Pass 1 stem: (0,0) -> (0, 500)
  for (let y = 0; y <= 500; y += 25) pushPt(0, y, 100);
  // Loop around east: (0,500) -> (300,500) -> (300,0) -> (0,0)
  for (let x = 25; x <= 300; x += 25) pushPt(x, 500, 100);
  for (let y = 475; y >= 0; y -= 25) pushPt(300, y, 100);
  for (let x = 275; x >= 0; x -= 25) pushPt(x, 0, 100);
  // Pass 2 repeated stem in same direction: (2.0, 25) -> (2.0, 500)
  for (let y = 25; y <= 500; y += 25) pushPt(2.0, y, 103);

  const repeatedCourse: CourseRoute = {
    id: 'test-repeated-same-dir',
    name: 'Repeated Stem Circuit',
    description: '',
    totalDistanceKm: cumD / 1000,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 's1',
        name: 'Circuit',
        startKm: 0,
        endKm: cumD / 1000,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: loopPts,
  };

  const repSpline = new CourseSpline3D(repeatedCourse);
  const fPass1 = createRoadFrame3D();
  const fPass2 = createRoadFrame3D();
  repSpline.sampleRoadFrame(250, 0, fPass1);
  repSpline.sampleRoadFrame(cumD - 250, 0, fPass2);

  assert.equal(fPass1.overlapType, 'same-dir');
  assert.equal(fPass1.isCanonicalPass, true);
  assert.equal(fPass2.overlapType, 'same-dir');
  assert.equal(fPass2.isCanonicalPass, false);
  // Since Pass 1 runs straight north along x = 0, Pass 2 (which had x = +2.0m GPS drift)
  // must be snapped directly onto Pass 1's x = 0 centerline:
  assert.ok(
    Math.abs(fPass2.position.x - fPass1.position.x) < 0.15,
    `expected Pass 2 same-dir stem x (${fPass2.position.x}) snapped onto Pass 1 centerline (${fPass1.position.x})`
  );

  // B. Figure-8 orthogonal crossing at (0, 0): Leg 1 South->North (-400..+400), Leg 2 West->East (-400..+400)
  const fig8Pts: GpxTrackPoint[] = [];
  let figD = 0;
  const pushFig = (eastM: number, northM: number) => {
    if (fig8Pts.length > 0) {
      const prev = fig8Pts[fig8Pts.length - 1];
      const dN = (lat0 + northM / metersPerDegLat - prev.lat) * metersPerDegLat;
      const dE = (lon0 + eastM / (metersPerDegLat * cosLat) - prev.lon) * metersPerDegLat * cosLat;
      figD += Math.hypot(dE, dN);
    }
    fig8Pts.push({
      lat: lat0 + northM / metersPerDegLat,
      lon: lon0 + eastM / (metersPerDegLat * cosLat),
      ele: 150,
      cumulativeDistanceMeters: figD,
    });
  };

  for (let y = -300; y <= 300; y += 20) pushFig(0, y);
  for (let x = 20; x <= 300; x += 20) pushFig(x, 300);
  for (let y = 280; y >= 0; y -= 20) pushFig(300, y);
  for (let x = 280; x >= -300; x -= 20) pushFig(x, 0);

  const fig8Course: CourseRoute = {
    id: 'test-figure-8',
    name: 'Figure 8 Crossing',
    description: '',
    totalDistanceKm: figD / 1000,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 's1',
        name: 'Figure 8',
        startKm: 0,
        endKm: figD / 1000,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: fig8Pts,
  };

  const fig8Spline = new CourseSpline3D(fig8Course);
  // Crossing occurs near d=300m (Leg 1 at (0,0)) and d=1500m (Leg 2 at (0,0))
  const fCross1 = createRoadFrame3D();
  const fCross2 = createRoadFrame3D();
  fig8Spline.sampleRoadFrame(300, 0, fCross1);
  fig8Spline.sampleRoadFrame(1500, 0, fCross2);

  assert.equal(fCross1.overlapType, 'crossing');
  assert.equal(fCross2.overlapType, 'crossing');
  assert.equal(fCross1.isCanonicalPass, true);
  assert.equal(fCross2.isCanonicalPass, true);
  assert.equal(fig8Spline.getCrossingSecondaryLiftAtDistance(300), 0);
  assert.ok(
    fig8Spline.getCrossingSecondaryLiftAtDistance(1500) >= 0.02,
    `expected +0.025m lift on secondary crossing leg at 1500m, got ${fig8Spline.getCrossingSecondaryLiftAtDistance(1500)}`
  );
  assert.equal(fig8Spline.isNearCrossingAtDistance(300, 12.0), true);
  assert.equal(fig8Spline.isNearCrossingAtDistance(1500, 12.0), true);
});

test('treeGeometry3d builds paired flat-shaded trunk & foliage geometries with -1.4m root skirts, volumetric canopy AO, and natural lean', () => {
  const archetypes = [
    { name: 'broadleaf', pair: buildBroadleafTreeGeometry(101) },
    { name: 'cypress', pair: buildCypressTreeGeometry(202) },
    { name: 'umbrellaPine', pair: buildUmbrellaPineTreeGeometry(303) },
    { name: 'conifer', pair: buildConiferTreeGeometry(404, false) },
  ];

  for (const { name, pair } of archetypes) {
    const { trunkGeo, foliageGeo } = pair;
    assert.equal(trunkGeo.index, null, `${name} trunkGeo must be non-indexed for crisp flat shading`);
    assert.equal(foliageGeo.index, null, `${name} foliageGeo must be non-indexed for crisp flat shading`);

    trunkGeo.computeBoundingBox();
    foliageGeo.computeBoundingBox();
    const trunkBox = trunkGeo.boundingBox!;
    const foliageBox = foliageGeo.boundingBox!;

    // Verify flared root skirt extends to -1.4m below y=0 so hillside trees never float
    assert.ok(
      Math.abs(trunkBox.min.y - -1.4) < 0.02,
      `expected ${name} trunk root skirt at y=-1.4m, got ${trunkBox.min.y}`
    );
    assert.ok(trunkBox.max.y > 2.2, `expected ${name} trunk height > 2.2m, got ${trunkBox.max.y}`);
    assert.ok(foliageBox.max.y > 5.0, `expected ${name} canopy height > 5.0m, got ${foliageBox.max.y}`);

    // Verify baked volumetric canopy AO vertex colors span dark inner/bottom shadow (~0.52-0.65)
    // up to warm sunlit crown tips (~1.05-1.14)
    const colAttr = foliageGeo.getAttribute('color');
    assert.ok(colAttr !== undefined, `${name} foliageGeo must have baked AO vertex colors`);
    let minLum = Infinity;
    let maxLum = -Infinity;
    for (let i = 0; i < colAttr.count; i++) {
      const lum = (colAttr.getX(i) + colAttr.getY(i) + colAttr.getZ(i)) / 3;
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
    }
    assert.ok(
      minLum >= 0.48 && minLum <= 0.68,
      `expected ${name} bottom/inner AO shadow in [0.48..0.68], got ${minLum.toFixed(3)}`
    );
    assert.ok(
      maxLum >= 1.01 && maxLum <= 1.18,
      `expected ${name} sunlit crown tip highlight in [1.01..1.18], got ${maxLum.toFixed(3)}`
    );

    trunkGeo.dispose();
    foliageGeo.dispose();
  }

  // Verify satellite-harmonized biome color palettes & natural trunk lean matrix composition
  assert.ok(BIOME_SATELLITE_TREE_PALETTES.tuscany.includes(0x6f7b4c));
  assert.ok(BIOME_SATELLITE_TREE_PALETTES.alpine.includes(0x344c41));
  assert.ok(BIOME_SATELLITE_TREE_PALETTES['french-countryside'].includes(0x4d683b));

  const outColor = new THREE.Color();
  sampleTreeFoliageColor('tuscany', 42, 7, outColor);
  assert.ok(outColor.r > 0.1 && outColor.g > 0.1 && outColor.b > 0.05);

  const outMat = new THREE.Matrix4();
  composeNaturalTreeMatrix(10, 20, 30, 42, 7, outMat, 1.0);
  const e = outMat.elements;
  assert.equal(e[12], 10);
  assert.equal(e[13], 20);
  assert.equal(e[14], 30);
  const scaleXZ = Math.hypot(e[0], e[1], e[2]);
  const scaleY = Math.hypot(e[4], e[5], e[6]);
  assert.ok(scaleXZ >= 0.77 && scaleXZ <= 1.36, `expected scaleXZ in [0.78..1.35], got ${scaleXZ}`);
  assert.ok(scaleY >= 0.71 && scaleY <= 1.43, `expected scaleY in [0.72..1.42], got ${scaleY}`);
});


