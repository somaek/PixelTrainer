/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';
import {
  BAKE_HIGH_LOAD_FRAME_THRESHOLD_MS,
  BAKE_SLICE_MAX_MS,
  BLENDED_ROAD_SATELLITE_OUTER_M,
  BLENDED_ROAD_VERTEX_INNER_M,
  Terrain3D,
  computeBakeSliceBudgetMs,
  computeBlendedSatelliteWeight,
  computeGridVertexTopoRelief,
  createSatelliteCoverSample,
  isBakeSliceExhausted,
  sampleCheckerboardQuadHeight,
} from './terrainMeshBuilder.ts';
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
import {
  MASK_FOREST,
  createFallbackOsmSceneryDataset,
  createMaskBackedDataset,
  packMaskCell,
  type OsmBuildingFootprint3D,
} from './osmLandcover3d.ts';
import { RoadsideClutter3D } from './roadsideClutter3d.ts';
import { SceneryInstancer3D } from './sceneryInstancer3d.ts';
import {
  BIOME_SATELLITE_TREE_PALETTES,
  IRRIGATED_YARD_TREE_PALETTE,
  buildAridJuniperTreeGeometry,
  buildAspenTreeGeometry,
  buildBroadleafTreeGeometry,
  buildConiferTreeGeometry,
  buildCypressTreeGeometry,
  buildDesertScrubGeo,
  buildLayeredOutcropGeo,
  buildMidgroundOutcropScrubGeo,
  buildMidgroundTreeSilhouetteGeo,
  buildUmbrellaPineTreeGeometry,
  composeNaturalTreeMatrix,
  computeGeographicTreelineM,
  computeSubalpineTreelineTaper,
  mapVariantToArchetype,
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
  const ok = await terrain.buildForCourse(spline, shortAlpine, 'alpine');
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

  terrain.setMaxAnisotropy(4);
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
  const ok1 = await terrain.buildForCourse(spline, course, 'alpine', undefined, {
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
  const ok2 = await flatTerrain.buildForCourse(flatSpline, flatCourse, 'alpine', undefined, {
    satelliteOverlayEnabled: false,
    demDatasetOverride: flatDem,
  });
  assert.equal(ok2, true);

  const nearMeshes: THREE.Mesh[] = [];
  const farMeshes: THREE.Mesh[] = [];
  let ultraFarMesh: THREE.Mesh | null = null;
  for (const child of flatTerrain.root.children) {
    if (!(child instanceof THREE.Mesh)) continue;
    if (child.name.startsWith('terrain-near-')) nearMeshes.push(child);
    if (child.name.startsWith('terrain-far-')) farMeshes.push(child);
    if (child.name === 'terrain-ultra-far-vista') ultraFarMesh = child;
  }
  assert.ok(nearMeshes.length >= 1, 'expected at least 1 Tier 1 near chunk');
  assert.ok(farMeshes.length >= 1, 'expected at least 1 Tier 2 far chunk');
  assert.ok(ultraFarMesh !== null, 'expected Tier 3 ultra-far mesh');

  // Verify strictly monotonic polygonOffset layers (Tier 1 < Tier 2 < Tier 3) to prevent surface Z-fighting
  const tier1Mat = nearMeshes[0].material as THREE.MeshLambertMaterial;
  const tier2Mat = farMeshes[0].material as THREE.MeshLambertMaterial;
  const tier3Mat = ultraFarMesh.material as THREE.MeshLambertMaterial;
  assert.equal(tier1Mat.polygonOffset, true);
  assert.equal(tier2Mat.polygonOffset, true);
  assert.equal(tier3Mat.polygonOffset, true);
  assert.ok(
    tier1Mat.polygonOffsetFactor < tier2Mat.polygonOffsetFactor &&
      tier2Mat.polygonOffsetFactor < tier3Mat.polygonOffsetFactor,
    `expected strictly increasing polygonOffsetFactor Tier1 (${tier1Mat.polygonOffsetFactor}) < Tier2 (${tier2Mat.polygonOffsetFactor}) < Tier3 (${tier3Mat.polygonOffsetFactor})`
  );

  // Build Tier 1 chunk bounds list from mesh positions to verify Tier 2 never overlaps Tier 1 coplanarly
  const nearBoxes = nearMeshes.map((nm) => {
    nm.geometry.computeBoundingBox();
    return nm.geometry.boundingBox!;
  });

  let checkedTier2Inner = 0;
  let checkedTier2UnderNearOuter = 0;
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
      } else if (corr && corr.distToRoadM >= 1200) {
        const insideNear = nearBoxes.some(
          (b) => vx >= b.min.x && vx <= b.max.x && vz >= b.min.z && vz <= b.max.z
        );
        if (insideNear) {
          checkedTier2UnderNearOuter++;
          assert.ok(
            vy <= -27.5,
            `expected Tier 2 strictly depressed under Tier 1 outer footprint at dist=${corr.distToRoadM.toFixed(0)}m, got y=${vy}`
          );
        }
      }
    }
  }
  assert.ok(checkedTier2Inner > 0, 'expected inner Tier 2 vertices inside 1200m');
  assert.ok(checkedTier2UnderNearOuter > 0, 'expected Tier 2 vertices under Tier 1 outer chunk footprint');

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
  const ok = await terrain.buildForCourse(spline, course, 'french-countryside', undefined, {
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
    'french-countryside'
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
  const ok = await terrain.buildForCourse(spline, course, 'alpine', undefined, {
    satelliteOverlayEnabled: false,
  });
  assert.equal(ok, true);
  const osmData = createFallbackOsmSceneryDataset(spline, terrain, course);

  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline, terrain, osmData, course, 'alpine', 1);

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
    { id: 'out-1', name: 'Out 1', distance: 500, speed: 11, currentPower: 260, lane3dM: 0 },
    { id: 'out-2', name: 'Out 2', distance: 498, speed: 11, currentPower: 250, lane3dM: 0 },
    { id: 'ret-1', name: 'Ret 1', distance: 1500, speed: 11, currentPower: 260, lane3dM: 0 },
    { id: 'ret-2', name: 'Ret 2', distance: 1498, speed: 11, currentPower: 250, lane3dM: 0 },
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

test('Realistic 3D intersections: Y-fork and 4-way crossing build upward-facing aprons, European markings, fog parity, clutter exclusion, and pass-aware props', () => {
  const lat0 = 44.5;
  const lon0 = 8.8;
  const metersPerDegLat = 111194.92664455873;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);

  const makeCourseFromXZ = (id: string, coords: Array<[number, number, number]>): CourseRoute => {
    const pts: GpxTrackPoint[] = [];
    let cumD = 0;
    for (let i = 0; i < coords.length; i++) {
      const [e, n, ele] = coords[i];
      if (i > 0) {
        const [pe, pn] = coords[i - 1];
        cumD += Math.hypot(e - pe, n - pn);
      }
      pts.push({
        lat: lat0 + n / metersPerDegLat,
        lon: lon0 + e / (metersPerDegLat * cosLat),
        ele,
        cumulativeDistanceMeters: cumD,
      });
    }
    return {
      id,
      name: id,
      description: '',
      totalDistanceKm: cumD / 1000,
      totalAscentMeters: 0,
      maxGradient: 0,
      sectors: [
        {
          id: 's1',
          name: 'Stage',
          startKm: 0,
          endKm: cumD / 1000,
          description: '',
          avgGradient: 0,
          maxGradient: 0,
          terrainStyle: 'steady',
        },
      ],
      gpxTrackPoints: pts,
    };
  };

  // A. Y-fork split & merge route:
  // Pass 1 enters shared stem (0, 0) -> (0, 400), splits right toward (250, 700), loops back to (0, 0)
  // Pass 2 re-enters shared stem (0, 0) -> (0, 400), splits LEFT toward (-220, 720)
  const forkCoords: Array<[number, number, number]> = [];
  for (let n = 0; n <= 400; n += 20) forkCoords.push([0, n, 120]);
  for (let i = 1; i <= 16; i++) {
    const t = i / 16;
    forkCoords.push([t * 240, 400 + t * 300, 120 + t * 8]);
  }
  for (let n = 680; n >= 0; n -= 25) forkCoords.push([240, n, 124]);
  for (let e = 220; e >= 0; e -= 20) forkCoords.push([e, 0, 120]);
  for (let n = 20; n <= 400; n += 20) forkCoords.push([0.8, n, 120]);
  for (let i = 1; i <= 16; i++) {
    const t = i / 16;
    forkCoords.push([-t * 210, 400 + t * 320, 120 + t * 6]);
  }

  const forkCourse = makeCourseFromXZ('test-y-fork-junction', forkCoords);
  const forkSpline = new CourseSpline3D(forkCourse);
  const forkJunctions = forkSpline.roadJunctions.filter((j) => j.kind === 'fork');
  assert.ok(forkJunctions.length >= 1, `expected >=1 fork junction, got ${forkJunctions.length}`);

  const fork = forkJunctions[0];
  assert.equal(fork.legs.length, 3, 'fork junction must have exactly 3 outgoing legs');
  assert.equal(
    fork.legs.filter((l) => l.isTrunk).length,
    1,
    'fork junction must have exactly 1 shared trunk leg'
  );
  assert.equal(
    forkSpline.isNearCrossingOrTurnaroundBulb(fork.x, fork.z, 12.0),
    true,
    'clutter exclusion must protect detected fork apron footprint'
  );

  const forkBuilt = buildCourseRoadMeshes(forkSpline, forkCourse, 'mediterranean');
  assert.equal(forkBuilt.junctionCount, forkSpline.roadJunctions.length);
  const interGroup = forkBuilt.root.getObjectByName('road-intersections');
  assert.ok(interGroup !== undefined, 'expected road-intersections group on fork route');

  // Verify apron, markings, verge collar, upward-facing normals, and fog: true on every intersection material
  let apronCount = 0;
  let markingCount = 0;
  let collarCount = 0;
  interGroup!.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      if (obj.name.startsWith('road-junction-apron-')) {
        apronCount++;
        const normAttr = obj.geometry.getAttribute('normal') as THREE.BufferAttribute;
        for (let i = 0; i < normAttr.count; i++) {
          assert.ok(normAttr.getY(i) > 0.7, `apron normal[${i}] must face upward (y=${normAttr.getY(i)})`);
        }
      }
      if (obj.name.startsWith('road-junction-markings-')) {
        markingCount++;
        const normAttr = obj.geometry.getAttribute('normal') as THREE.BufferAttribute;
        for (let i = 0; i < normAttr.count; i++) {
          assert.ok(normAttr.getY(i) > 0.7, `marking normal[${i}] must face upward (y=${normAttr.getY(i)})`);
        }
      }
      if (obj.name.startsWith('road-junction-verge-collar-')) {
        collarCount++;
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        assert.equal((m as THREE.MeshLambertMaterial).fog, true, `material on ${obj.name} must have fog: true`);
      }
    }
  });
  assert.equal(apronCount, forkBuilt.junctionCount);
  assert.equal(markingCount, forkBuilt.junctionCount);
  assert.equal(collarCount, forkBuilt.junctionCount);

  // Verify pass-aware visibility toggle switches race arrows & light barriers between Pass 1 and Pass 2
  const pass1Props = interGroup!.getObjectByName(`road-junction-${fork.id}-pass1-props`)!;
  const pass2Props = interGroup!.getObjectByName(`road-junction-${fork.id}-pass2-props`)!;
  assert.ok(pass1Props && pass2Props, 'expected pre-built Pass 1 and Pass 2 race furniture groups');
  assert.ok(pass1Props.children.length >= 2 && pass2Props.children.length >= 2, 'each pass must include barriers and direction sign');

  const nearCam = new THREE.Vector3(fork.x, fork.y + 5, fork.z);
  forkBuilt.updateVisibility(nearCam, 3500, Math.max(0, fork.pass1DistM - 60));
  assert.equal(pass1Props.visible, true, 'Pass 1 props visible on Pass 1');
  assert.equal(pass2Props.visible, false, 'Pass 2 props hidden on Pass 1');

  forkBuilt.updateVisibility(nearCam, 3500, fork.pass2DistM - 60);
  assert.equal(pass1Props.visible, false, 'Pass 1 props hidden on Pass 2');
  assert.equal(pass2Props.visible, true, 'Pass 2 props visible on Pass 2');

  // Verify far camera culls the junction cleanly
  const farCam = new THREE.Vector3(fork.x + 8000, fork.y + 5, fork.z);
  forkBuilt.updateVisibility(farCam, 3200, fork.pass1DistM);
  assert.equal(pass1Props.visible, false);
  assert.equal(pass2Props.visible, false);
  forkBuilt.dispose();

  // B. 4-Way Crossing Intersection (Figure-8 orthogonal crossing at (0, 0))
  const crossCoords: Array<[number, number, number]> = [];
  for (let n = -300; n <= 300; n += 20) crossCoords.push([0, n, 150]);
  for (let e = 20; e <= 300; e += 20) crossCoords.push([e, 300, 150]);
  for (let n = 280; n >= 0; n -= 20) crossCoords.push([300, n, 150]);
  for (let e = 280; e >= -300; e -= 20) crossCoords.push([e, 0, 150]);

  const crossCourse = makeCourseFromXZ('test-4way-crossing', crossCoords);
  const crossSpline = new CourseSpline3D(crossCourse);
  const crossings = crossSpline.roadJunctions.filter((j) => j.kind === 'crossing');
  assert.equal(crossings.length, 1, 'expected exactly 1 4-way crossing junction');
  assert.equal(crossings[0].legs.length, 4, '4-way crossing must have exactly 4 legs');

  const crossBuilt = buildCourseRoadMeshes(crossSpline, crossCourse, 'alpine');
  assert.equal(crossBuilt.junctionCount, 1);
  const crossInterGroup = crossBuilt.root.getObjectByName('road-intersections')!;
  const cPass1 = crossInterGroup.getObjectByName(`road-junction-${crossings[0].id}-pass1-props`)!;
  const cPass2 = crossInterGroup.getObjectByName(`road-junction-${crossings[0].id}-pass2-props`)!;
  const cCam = new THREE.Vector3(crossings[0].x, crossings[0].y + 5, crossings[0].z);
  crossBuilt.updateVisibility(cCam, 3500, crossings[0].pass1DistM - 40);
  assert.equal(cPass1.visible, true);
  assert.equal(cPass2.visible, false);
  crossBuilt.updateVisibility(cCam, 3500, crossings[0].pass2DistM - 40);
  assert.equal(cPass1.visible, false);
  assert.equal(cPass2.visible, true);
  crossBuilt.dispose();

  // C. Verify zero lateral rider jump when traversing the fork intersection on Pass 2
  const fPrev = createRoadFrame3D();
  const fCurr = createRoadFrame3D();
  const checkStartM = Math.max(0, fork.pass2DistM - 45);
  const checkEndM = Math.min(forkSpline.totalDistanceM, fork.pass2DistM + 45);
  forkSpline.sampleRoadFrame(checkStartM, 0, fPrev);
  let maxStepDistM = 0;
  let maxStepHeadingRad = 0;
  for (let d = checkStartM + 1; d <= checkEndM; d += 1) {
    forkSpline.sampleRoadFrame(d, 0, fCurr);
    const stepDist = Math.hypot(
      fCurr.position.x - fPrev.position.x,
      fCurr.position.z - fPrev.position.z
    );
    const dotT = Math.max(
      -1,
      Math.min(1, fCurr.tangent.x * fPrev.tangent.x + fCurr.tangent.z * fPrev.tangent.z)
    );
    const stepAng = Math.acos(dotT);
    if (stepDist > maxStepDistM) maxStepDistM = stepDist;
    if (stepAng > maxStepHeadingRad) maxStepHeadingRad = stepAng;
    fPrev.position.x = fCurr.position.x;
    fPrev.position.y = fCurr.position.y;
    fPrev.position.z = fCurr.position.z;
    fPrev.tangent.x = fCurr.tangent.x;
    fPrev.tangent.y = fCurr.tangent.y;
    fPrev.tangent.z = fCurr.tangent.z;
  }
  assert.ok(
    maxStepDistM < 1.25,
    `expected smooth 1m centerline steps across fork intersection (<1.25m), got ${maxStepDistM.toFixed(3)}m`
  );
  assert.ok(
    maxStepHeadingRad < 0.20,
    `expected smooth heading transitions across fork intersection (<0.20 rad/m), got ${maxStepHeadingRad.toFixed(3)} rad`
  );
});

test('Geographic treeline, subalpine taper, aspen & 18-tri midground silhouette geometries, Tier 1 micro-detail textures, and CO-119 2650m density', async () => {
  // 1. Verify geographic & latitude-aware treeline helper
  assert.equal(
    computeGeographicTreelineM(40.0, -105.5),
    3450,
    'Colorado Rockies (40N, -105.5W) must have 3450m subalpine treeline'
  );
  assert.equal(
    computeGeographicTreelineM(45.1, 6.1),
    2250,
    'European Alps (45.1N, 6.1E) must have 2250m treeline'
  );
  assert.equal(
    computeGeographicTreelineM(61.0, 8.5),
    1050,
    'Nordic / Norway (61N, 8.5E) must have 1050m treeline'
  );
  assert.equal(
    computeGeographicTreelineM(-13.5, -71.9),
    3950,
    'Andes / Equatorial highlands (-13.5S, -71.9W) must have 3950m treeline'
  );

  // 2. Verify gradual subalpine treeline taper across [treelineM - 350m, treelineM + 100m]
  const below = computeSubalpineTreelineTaper(3000, 3450);
  assert.equal(below.densityScale, 1);
  assert.equal(below.heightScale, 1);

  const midSubalpine = computeSubalpineTreelineTaper(3325, 3450);
  assert.ok(midSubalpine.densityScale > 0.25 && midSubalpine.densityScale < 0.9);
  assert.ok(midSubalpine.heightScale > 0.45 && midSubalpine.heightScale < 0.92);

  const krummholzTop = computeSubalpineTreelineTaper(3530, 3450);
  assert.ok(krummholzTop.densityScale > 0 && krummholzTop.densityScale < 0.25);
  assert.ok(krummholzTop.heightScale >= 0.34 && krummholzTop.heightScale < 0.5);

  const alpineTundra = computeSubalpineTreelineTaper(3600, 3450);
  assert.equal(alpineTundra.densityScale, 0);

  // 3. Verify quaking aspen geometry and 18-triangle midground silhouette geometry
  const aspen = buildAspenTreeGeometry(505);
  aspen.trunkGeo.computeBoundingBox();
  assert.ok(Math.abs(aspen.trunkGeo.boundingBox!.min.y - -1.4) < 0.02);
  aspen.trunkGeo.dispose();
  aspen.foliageGeo.dispose();

  const midGeo = buildMidgroundTreeSilhouetteGeo(707);
  const midTriCount = midGeo.getAttribute('position').count / 3;
  assert.ok(
    midTriCount <= 24 && midTriCount >= 16,
    `expected midground silhouette tree to have 16..24 triangles, got ${midTriCount}`
  );
  midGeo.computeBoundingBox();
  assert.ok(
    Math.abs(midGeo.boundingBox!.min.y - -1.2) < 0.02,
    `expected midground tree root skirt at -1.2m, got ${midGeo.boundingBox!.min.y}`
  );
  midGeo.dispose();

  // 4. Build a high-altitude Colorado route (~2,650m on CO-119 Peak to Peak Highway)
  const lat0 = 39.96;
  const lon0 = -105.51;
  const metersPerDegLat = 111194.92664455873;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);
  const coPts: GpxTrackPoint[] = [];
  for (let i = 0; i <= 40; i++) {
    const d = i * 25;
    const eastM = d * 0.7 + Math.sin(d * 0.01) * 18;
    const northM = d * 0.7;
    coPts.push({
      lat: lat0 + northM / metersPerDegLat,
      lon: lon0 + eastM / (metersPerDegLat * cosLat),
      ele: 2620 + d * 0.04,
      cumulativeDistanceMeters: d,
    });
  }
  const coCourse: CourseRoute = {
    id: 'co-119-ned-rollinsville',
    name: 'CO-119 Peak to Peak Highway',
    description: '',
    totalDistanceKm: 1.0,
    totalAscentMeters: 40,
    maxGradient: 5,
    theme: 'front-range',
    sectors: [
      {
        id: 's1',
        name: 'CO-119',
        startKm: 0,
        endKm: 1.0,
        description: '',
        avgGradient: 0.04,
        maxGradient: 0.05,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: coPts,
    gpxProfile: {
      smoothingWindowMeters: 50,
      sampleStepMeters: 25,
      points: coPts.map((pt, i) => ({
        distanceKm: i * 0.025,
        rawElevationM: pt.ele ?? 2620,
        smoothedElevationM: pt.ele ?? 2620,
        gradient: 0.04,
      })),
    },
  };

  const coSpline = new CourseSpline3D(coCourse);
  const coTerrain = new Terrain3D();
  await coTerrain.buildForCourse(coSpline, coCourse, coCourse.theme);

  // Verify pre-baked 256x256 Tier 1 procedural micro-detail textures
  const detailTex = coTerrain.getTier1DetailTextures();
  assert.ok(detailTex.groundDetailTex !== null, 'expected groundDetailTex pre-baked at startup');
  assert.ok(detailTex.rockBankDetailTex !== null, 'expected rockBankDetailTex pre-baked at startup');
  assert.equal(detailTex.groundDetailTex!.image.width, 256);
  assert.equal(detailTex.rockBankDetailTex!.image.width, 256);
  assert.equal(detailTex.groundDetailTex!.wrapS, THREE.RepeatWrapping);
  assert.equal(detailTex.rockBankDetailTex!.wrapS, THREE.RepeatWrapping);

  // Verify gravel shoulder on road verge apron (±3.75m..±5.10m)
  const coRoad = buildCourseRoadMeshes(coSpline, coCourse, coCourse.theme);
  let foundVerge = false;
  coRoad.root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.name.startsWith('road-verge-chunk-')) {
      foundVerge = true;
      const colAttr = obj.geometry.getAttribute('color') as THREE.BufferAttribute;
      assert.ok(colAttr && colAttr.count >= 16, 'verge chunk must have 8-vertex cross-section colors');
    }
  });
  assert.equal(foundVerge, true, 'expected road-verge-chunk mesh with gravel shoulder cross-section');

  // Verify RoadsideClutter3D populates dense near-road trees (~450-550) and midground forest carpet (~1,200-1,600) at 2,650m in Colorado
  const coOsm = createFallbackOsmSceneryDataset(coSpline, coTerrain, coCourse);
  const coClutter = new RoadsideClutter3D();
  coClutter.configureForCourse(coSpline, coTerrain, coOsm, coCourse, coCourse.theme);
  coClutter.update(500);

  const nearTreeA = coClutter.root.getObjectByName('clutter-trees-a') as THREE.InstancedMesh;
  const nearTreeB = coClutter.root.getObjectByName('clutter-trees-b') as THREE.InstancedMesh;
  const midTrees = coClutter.root.getObjectByName('clutter-midground-trees') as THREE.InstancedMesh;
  assert.ok(nearTreeA && nearTreeB && midTrees, 'expected near trees and midground tree carpet meshes');

  const clutterStats = coClutter.getActiveStats();
  assert.ok(
    clutterStats.trees >= 180,
    `expected dense near-corridor hero trees (>=180 within -28m..+165m) at 2,650m in Colorado Rockies, got ${clutterStats.trees}`
  );
  assert.ok(
    midTrees.count >= 800,
    `expected dense single-draw-call midground forest carpet (>=800) at 2,650m in Colorado Rockies, got ${midTrees.count}`
  );

  // Verify SceneryInstancer3D also spawns background montane conifers & aspens at 2,650m
  const coScenery = new SceneryInstancer3D();
  const sceneryStats = coScenery.buildForCourse(
    coSpline,
    coTerrain,
    coOsm,
    coCourse,
    coCourse.theme
  );
  assert.ok(
    sceneryStats.trees > 50,
    `expected SceneryInstancer3D background trees (>50) at 2,650m in Colorado, got ${sceneryStats.trees}`
  );

  coScenery.dispose();
  coClutter.dispose();
  coRoad.dispose();
  coTerrain.dispose();
});

test('3-mode terrain coloring (Full Satellite default -> Blended 500m-1000m -> Vertex), low-poly arid outcrops & desert scrub, and constant-budget arid roadside clutter', async () => {
  // 1. Verify Blended 500m-1000m road-distance satellite weight math & 3-mode cycling
  assert.equal(BLENDED_ROAD_VERTEX_INNER_M, 500);
  assert.equal(BLENDED_ROAD_SATELLITE_OUTER_M, 1000);
  assert.equal(computeBlendedSatelliteWeight(0, 'blended'), 0);
  assert.equal(computeBlendedSatelliteWeight(500, 'blended'), 0);
  assert.equal(computeBlendedSatelliteWeight(750, 'blended'), 0.5);
  assert.equal(computeBlendedSatelliteWeight(1000, 'blended'), 1);
  assert.equal(computeBlendedSatelliteWeight(1500, 'blended'), 1);
  assert.equal(computeBlendedSatelliteWeight(100, 'satellite'), 1);
  assert.equal(computeBlendedSatelliteWeight(2500, 'vertex'), 0);

  const terrain = new Terrain3D();
  assert.equal(terrain.getTerrainColorMode(), 'satellite', 'default terrain color mode must be satellite');
  assert.equal(terrain.cycleTerrainColorMode(), 'blended');
  assert.equal(terrain.cycleTerrainColorMode(), 'vertex');
  assert.equal(terrain.cycleTerrainColorMode(), 'satellite');

  // 2. Verify low-poly layered rock outcrop, desert scrub, and 18-tri midground outcrop geometries
  const outcropGeo = buildLayeredOutcropGeo(809);
  outcropGeo.computeBoundingBox();
  assert.equal(outcropGeo.index, null, 'outcropGeo must be non-indexed for crisp flat shading');
  assert.ok(
    outcropGeo.boundingBox!.min.y <= -0.25,
    `expected outcrop root skirt <= -0.25m, got ${outcropGeo.boundingBox!.min.y}`
  );
  outcropGeo.dispose();

  const scrubGeo = buildDesertScrubGeo(true, 853);
  scrubGeo.computeBoundingBox();
  assert.equal(scrubGeo.index, null);
  assert.ok(
    scrubGeo.boundingBox!.min.y <= 0.05 && scrubGeo.boundingBox!.max.y >= 0.65,
    `expected scrubGeo vertical span [-0.3..1.1m], got [${scrubGeo.boundingBox!.min.y}..${scrubGeo.boundingBox!.max.y}]`
  );
  scrubGeo.dispose();

  const midOutcropGeo = buildMidgroundOutcropScrubGeo(911);
  midOutcropGeo.computeBoundingBox();
  const midOutcropTris = midOutcropGeo.getAttribute('position').count / 3;
  assert.equal(midOutcropTris, 18, `expected 18-triangle midground outcrop silhouette, got ${midOutcropTris}`);
  assert.ok(
    midOutcropGeo.boundingBox!.max.y <= 0.5,
    `expected flattened midground hummock peak <= 0.5m, got ${midOutcropGeo.boundingBox!.max.y}`
  );
  midOutcropGeo.dispose();

  // 3. Build an arid Mojave desert route (~600m elevation, 36.1N, -115.2W) and verify:
  //    - aRoadDist attribute is present on Tier 1 and Tier 2 terrain meshes
  //    - sampleSatelliteGroundCover returns zero-allocation cover sample
  //    - RoadsideClutter3D swaps trees for layered rock outcrops, desert scrub, and midground outcrops
  const lat0 = 36.15;
  const lon0 = -115.2;
  const metersPerDegLat = 111194.92664455873;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);
  const desertPts: GpxTrackPoint[] = [];
  for (let i = 0; i <= 40; i++) {
    const d = i * 25;
    desertPts.push({
      lat: lat0 + (d * 0.8) / metersPerDegLat,
      lon: lon0 + (d * 0.6) / (metersPerDegLat * cosLat),
      ele: 580 + d * 0.02,
      cumulativeDistanceMeters: d,
    });
  }
  const desertCourse: CourseRoute = {
    id: 'mojave-arid-test',
    name: 'Mojave Desert Stage',
    description: '',
    totalDistanceKm: 1.0,
    totalAscentMeters: 20,
    maxGradient: 3,
    theme: 'desert',
    sectors: [
      {
        id: 's1',
        name: 'Mojave',
        startKm: 0,
        endKm: 1.0,
        description: '',
        avgGradient: 0.02,
        maxGradient: 0.03,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: desertPts,
  };

  const desertSpline = new CourseSpline3D(desertCourse);
  await terrain.buildForCourse(desertSpline, desertCourse, 'desert');

  let checkedTier1Shader = false;
  let checkedTier2Shader = false;
  terrain.root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const isTier1 = obj.name.startsWith('terrain-near-');
    const isTier2 = obj.name.startsWith('terrain-far-');
    if (!isTier1 && !isTier2) return;
    if ((isTier1 && checkedTier1Shader) || (isTier2 && checkedTier2Shader)) return;
    const mat = obj.material as THREE.MeshLambertMaterial;
    if (mat.onBeforeCompile) {
      const mockShader: THREE.WebGLProgramParametersWithUniforms = {
        uniforms: {},
        vertexShader: THREE.ShaderChunk.meshlambert_vert,
        fragmentShader: THREE.ShaderChunk.meshlambert_frag,
      } as unknown as THREE.WebGLProgramParametersWithUniforms;
      mat.onBeforeCompile(mockShader, null as unknown as THREE.WebGLRenderer);
      assert.ok(mockShader.uniforms.uDetailCamPos !== undefined, `${obj.name} must bind uDetailCamPos`);
      assert.equal(
        mockShader.uniforms.uTerrainColorMode?.value,
        1,
        `${obj.name} must bind default Full Satellite uTerrainColorMode === 1`
      );
      assert.ok(mockShader.vertexShader.includes('varying vec3 vTerrainWorldPos;'));
      assert.ok(mockShader.fragmentShader.includes('float camDist = distance(vTerrainWorldPos, uDetailCamPos);'));
      assert.ok(mockShader.fragmentShader.includes('smoothstep(500.0, 1000.0, camDist)'));
      assert.equal(
        mockShader.fragmentShader.split('float camDist =').length - 1,
        1,
        `${obj.name} must declare camDist exactly once`
      );
      assert.ok(mockShader.fragmentShader.includes('terrainVertColor = vColor.rgb;'));
      assert.ok(!mockShader.fragmentShader.includes('terrainVertColor = vColor;'));
      assert.ok(mockShader.fragmentShader.includes('#include <fog_fragment>'));
      if (isTier1) {
        assert.ok(mockShader.fragmentShader.includes('satMicroSurface'), 'Tier 1 must preserve hue-neutral satellite micro-grain');
        assert.ok(mockShader.fragmentShader.includes('furrowStrength'), 'Tier 1 must modulate farmland furrow strength by satBlendWeight');
        assert.ok(mockShader.fragmentShader.includes('vFarmland'), 'Tier 1 must preserve vFarmland varying');
        checkedTier1Shader = true;
      }
      if (isTier2) checkedTier2Shader = true;
    }
  });
  assert.equal(checkedTier1Shader, true, 'Tier 1 terrain material must compile camera-distance blended shader');
  assert.equal(checkedTier2Shader, true, 'Tier 2 terrain material must compile camera-distance blended shader');

  const satOut = createSatelliteCoverSample();
  const hasSample = terrain.sampleSatelliteGroundCover(0, 0, satOut);
  assert.equal(typeof hasSample, 'boolean');

  const desertOsm = createFallbackOsmSceneryDataset(desertSpline, terrain, desertCourse);
  const desertClutter = new RoadsideClutter3D();
  desertClutter.configureForCourse(
    desertSpline,
    terrain,
    desertOsm,
    desertCourse,
    'desert'
  );
  desertClutter.update(500);

  const stats = desertClutter.getActiveStats();
  assert.ok(
    stats.outcrops + stats.rocks >= 120,
    `expected abundant rocks and layered outcrops (>=120) in arid desert corridor, got outcrops=${stats.outcrops}, rocks=${stats.rocks}`
  );
  assert.ok(
    stats.desertScrub >= 100,
    `expected abundant desert scrub (>=100) in arid desert corridor, got ${stats.desertScrub}`
  );
  assert.ok(
    stats.midgroundOutcrops >= 200,
    `expected dense midground outcrop/scrub silhouettes (>=200) in arid desert corridor, got ${stats.midgroundOutcrops}`
  );
  assert.ok(
    stats.outcrops + stats.rocks + stats.desertScrub > stats.trees * 3,
    `expected arid rock/outcrop/desert-scrub clutter to outnumber trees by >3x, got rocks+scrub=${stats.outcrops + stats.rocks + stats.desertScrub} vs trees=${stats.trees}`
  );
  const desertPosts = desertClutter.root.getObjectByName('clutter-posts') as THREE.InstancedMesh | undefined;
  const desertFences = desertClutter.root.getObjectByName('clutter-fences') as THREE.InstancedMesh | undefined;
  const countActive = (mesh: THREE.InstancedMesh | undefined): number => {
    if (!mesh || !mesh.visible) return 0;
    const mat = new THREE.Matrix4();
    let active = 0;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, mat);
      const e = mat.elements;
      if (e[0] * e[0] + e[1] * e[1] + e[2] * e[2] > 1e-6) active++;
    }
    return active;
  };
  const visibleDesertPosts = countActive(desertPosts);
  const visibleDesertFences = countActive(desertFences);
  assert.equal(visibleDesertPosts, 0, `expected open desert highway to suppress delineator/milepost markers, got ${visibleDesertPosts}`);
  assert.equal(visibleDesertFences, 0, `expected open desert highway to suppress pastoral farm fences, got ${visibleDesertFences}`);

  desertClutter.dispose();
  terrain.dispose();
});

test('Arid juniper archetype, Dry-Forest Scrub Override in Sedona woodland polygons, and irrigated building-edge yard shade trees', async () => {
  // 1. Verify compact gnarled juniper geometry, variant mapping, and irrigated foliage tinting
  assert.equal(mapVariantToArchetype('aridTree'), 'juniper');
  assert.equal(mapVariantToArchetype('juniper'), 'juniper');
  assert.equal(mapVariantToArchetype('umbrella'), 'umbrellaPine');

  const juniper = buildAridJuniperTreeGeometry(606);
  juniper.trunkGeo.computeBoundingBox();
  juniper.foliageGeo.computeBoundingBox();
  assert.ok(
    juniper.trunkGeo.boundingBox!.min.y <= -1.2,
    `expected juniper trunk root skirt <= -1.2m, got ${juniper.trunkGeo.boundingBox!.min.y}`
  );
  assert.ok(
    juniper.foliageGeo.boundingBox!.max.y >= 2.6 && juniper.foliageGeo.boundingBox!.max.y <= 3.9,
    `expected compact juniper crown height in [2.6m..3.9m], got ${juniper.foliageGeo.boundingBox!.max.y}`
  );
  assert.ok(
    juniper.foliageGeo.getAttribute('color') !== undefined,
    'juniper foliage must include baked AO vertex colors'
  );
  juniper.trunkGeo.dispose();
  juniper.foliageGeo.dispose();

  const wildCol = new THREE.Color();
  const yardCol = new THREE.Color();
  let sumWildGreenExcess = 0;
  let sumYardGreenExcess = 0;
  for (let i = 0; i < IRRIGATED_YARD_TREE_PALETTE.length * 2; i++) {
    sampleTreeFoliageColor('arid', 777, i + 1, wildCol, false, false, false);
    sampleTreeFoliageColor('arid', 777, i + 1, yardCol, false, false, true);
    sumWildGreenExcess += wildCol.g - wildCol.r;
    sumYardGreenExcess += yardCol.g - yardCol.r;
  }
  assert.ok(
    sumYardGreenExcess > sumWildGreenExcess + 0.08,
    `expected irrigated yard palette to yield healthier green excess over wild arid scrub (yard=${sumYardGreenExcess.toFixed(3)}, wild=${sumWildGreenExcess.toFixed(3)})`
  );

  // 2. Synthetic Sedona AZ-179 semi-arid corridor (34.85N, -111.76W, 1300m)
  const lat0 = 34.85;
  const lon0 = -111.76;
  const metersPerDegLat = 111194.92664455873;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);
  const sedonaPts: GpxTrackPoint[] = [];
  for (let i = 0; i <= 80; i++) {
    const d = i * 25;
    sedonaPts.push({
      lat: lat0 + (d * 0.85) / metersPerDegLat,
      lon: lon0 + (d * 0.5268) / (metersPerDegLat * cosLat),
      ele: 1300 + d * 0.01,
      cumulativeDistanceMeters: d,
    });
  }
  const sedonaCourse: CourseRoute = {
    id: 'sedona-az179-scrub-test',
    name: 'Sedona AZ-179 Red Rock Corridor',
    description: '',
    totalDistanceKm: 2.0,
    totalAscentMeters: 20,
    maxGradient: 2,
    theme: 'desert',
    sectors: [
      {
        id: 's1',
        name: 'AZ-179',
        startKm: 0,
        endKm: 2.0,
        description: '',
        avgGradient: 0.01,
        maxGradient: 0.02,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: sedonaPts,
  };

  const sedonaSpline = new CourseSpline3D(sedonaCourse);
  const sedonaTerrain = new Terrain3D();
  await sedonaTerrain.buildForCourse(sedonaSpline, sedonaCourse, 'desert', () => false, {
    terrainColorMode: 'vertex',
    satelliteOverlayEnabled: false,
  });

  // Paint corridor with OSM MASK_FOREST (simulating Coconino National Forest woodland tag in semi-arid zone)
  const cellSizeM = 20;
  const forestMasks = new Map<number, number>();
  const frame = createRoadFrame3D();
  for (let d = -40; d <= 2040; d += 40) {
    sedonaSpline.sampleRoadFrame(d, 0, frame);
    const gx0 = Math.floor(frame.position.x / cellSizeM);
    const gz0 = Math.floor(frame.position.z / cellSizeM);
    for (let dz = -18; dz <= 18; dz++) {
      for (let dx = -18; dx <= 18; dx++) {
        forestMasks.set(packMaskCell(gx0 + dx, gz0 + dz), MASK_FOREST);
      }
    }
  }

  const countActiveRingInstances = (mesh: THREE.InstancedMesh): number => {
    const arr = mesh.instanceMatrix.array as Float32Array;
    let active = 0;
    for (let i = 0; i < mesh.count; i++) {
      const o = i * 16;
      if (Math.hypot(arr[o], arr[o + 1], arr[o + 2]) > 1e-4) {
        active++;
      }
    }
    return active;
  };

  // 2A. Open dry-forest scrubland (NO buildings): suppresses umbrella trees & keeps scrub >> junipers
  const dryForestOsm = createMaskBackedDataset(
    'openfreemap',
    1,
    14,
    cellSizeM,
    forestMasks,
    [],
    sedonaCourse,
    sedonaSpline,
    sedonaTerrain
  );
  const dryClutter = new RoadsideClutter3D();
  dryClutter.configureForCourse(sedonaSpline, sedonaTerrain, dryForestOsm, sedonaCourse, 'arid');
  dryClutter.update(700);
  const dryStats = dryClutter.getActiveStats();
  const dryTreesB = dryClutter.root.getObjectByName('clutter-trees-b') as THREE.InstancedMesh;
  const dryTreesBCount = countActiveRingInstances(dryTreesB);
  assert.equal(dryTreesBCount, 0, 'open arid forest without parks/homes must not spawn irrigated shade trees');
  assert.ok(
    dryStats.bushes > dryStats.trees * 4,
    `expected Sedona dry-forest scrub override to keep bushes+scrub (>4x) above wild junipers (bushes=${dryStats.bushes}, trees=${dryStats.trees})`
  );

  const dryScenery = new SceneryInstancer3D();
  const drySceneryStats = dryScenery.buildForCourse(sedonaSpline, sedonaTerrain, dryForestOsm, sedonaCourse, 'arid');
  let dryUmbrellaCount = 0;
  let dryShadeCount = 0;
  dryScenery.root.traverse((obj) => {
    if (!(obj instanceof THREE.InstancedMesh)) return;
    if (obj.name.endsWith(':umbrella:foliage')) dryUmbrellaCount += obj.count;
    if (obj.name.endsWith(':deciduous:foliage') || obj.name.endsWith(':pine:foliage')) {
      dryShadeCount += obj.count;
    }
  });
  assert.equal(dryUmbrellaCount, 0, 'arid scenery must never spawn tall umbrella trees');
  assert.ok(
    dryShadeCount <= drySceneryStats.buildings * 3,
    `irrigated shade trees in arid zone (${dryShadeCount}) must strictly stay bounded by rural cottages (${drySceneryStats.buildings * 3}) and never spawn in wild forest`
  );
  assert.ok(
    drySceneryStats.trees <= 90,
    `expected sparse localized wild junipers (<=90) inside Sedona dry-forest polygon, got ${drySceneryStats.trees}`
  );
  dryScenery.dispose();

  // 2B. Mapped desert homes along the same corridor: irrigated shade trees cluster tightly around homes
  const desertHomes: OsmBuildingFootprint3D[] = [];
  for (let i = 0; i < 12; i++) {
    const bd = 240 + i * 120;
    const bSide = i % 2 === 0 ? -1 : 1;
    sedonaSpline.sampleRoadFrame(bd, bSide * 26.0, frame);
    desertHomes.push({
      x: frame.position.x,
      z: frame.position.z,
      widthM: 11,
      depthM: 9,
      heightM: 5.5,
      yawRad: Math.atan2(frame.right.x, frame.right.z),
      distToRoadM: 26.0,
      hasExplicitHeight: true,
    });
  }
  const homesOsm = createMaskBackedDataset(
    'openfreemap',
    1,
    14,
    cellSizeM,
    forestMasks,
    desertHomes,
    sedonaCourse,
    sedonaSpline,
    sedonaTerrain
  );

  const homesClutter = new RoadsideClutter3D();
  homesClutter.configureForCourse(sedonaSpline, sedonaTerrain, homesOsm, sedonaCourse, 'arid');
  homesClutter.update(700);
  const homesStats = homesClutter.getActiveStats();
  const homesTreesB = homesClutter.root.getObjectByName('clutter-trees-b') as THREE.InstancedMesh;
  const homesTreesBCount = countActiveRingInstances(homesTreesB);
  assert.ok(
    homesTreesBCount >= 2,
    `expected irrigated building-edge shade trees (clutter-trees-b >= 2 within -28m..+165m near window) around Sedona homes, got ${homesTreesBCount}`
  );
  assert.ok(
    homesStats.trees > dryStats.trees,
    `expected residential homes to raise total trees above wild desert (homes=${homesStats.trees} vs wild=${dryStats.trees})`
  );

  const homesScenery = new SceneryInstancer3D();
  homesScenery.buildForCourse(sedonaSpline, sedonaTerrain, homesOsm, sedonaCourse, 'arid');
  let homesUmbrellaCount = 0;
  let homesShadeCount = 0;
  homesScenery.root.traverse((obj) => {
    if (!(obj instanceof THREE.InstancedMesh)) return;
    if (obj.name.endsWith(':umbrella:foliage')) homesUmbrellaCount += obj.count;
    if (obj.name.endsWith(':deciduous:foliage') || obj.name.endsWith(':pine:foliage')) {
      homesShadeCount += obj.count;
    }
  });
  assert.equal(homesUmbrellaCount, 0, 'irrigated arid yards must not fall back to umbrella trees');
  assert.ok(
    homesShadeCount >= 10 && homesShadeCount > dryShadeCount,
    `expected SceneryInstancer3D to cluster >=10 watered shade trees around 12 desert homes (> rural fallback ${dryShadeCount}), got ${homesShadeCount}`
  );

  homesScenery.dispose();
  homesClutter.dispose();
  dryClutter.dispose();
  sedonaTerrain.dispose();
});

test('Terrain3D Tier 1 keeps carved safety-floor triangles under tight corners while preventing road bleed-through', async () => {
  // Build a route with a tight 16m-radius 90° left corner where hairpinLimits clips the inside verge short of 13m
  const pts: Array<{ eastM: number; northM: number; eleM: number }> = [];
  for (let n = 0; n <= 400; n += 20) {
    pts.push({ eastM: 0, northM: n, eleM: 200 + n * 0.02 });
  }
  const rTurn = 16;
  const turnSteps = 20;
  for (let i = 1; i <= turnSteps; i++) {
    const theta = (i / turnSteps) * (Math.PI * 0.5);
    pts.push({
      eastM: -rTurn * (1 - Math.cos(theta)),
      northM: 400 + rTurn * Math.sin(theta),
      eleM: 208 + (i / turnSteps) * 1.5,
    });
  }
  for (let e = 20; e <= 400; e += 20) {
    pts.push({ eastM: -rTurn - e, northM: 400 + rTurn, eleM: 209.5 + e * 0.02 });
  }

  const originLat = 45.8;
  const originLon = 6.2;
  const metersPerDegLat = 111320;
  const metersPerDegLon = 111320 * Math.cos((originLat * Math.PI) / 180);
  let distM = 0;
  const gpxTrackPoints: GpxTrackPoint[] = pts.map((p, i) => {
    if (i > 0) {
      distM += Math.hypot(p.eastM - pts[i - 1].eastM, p.northM - pts[i - 1].northM);
    }
    return {
      lat: originLat + p.northM / metersPerDegLat,
      lon: originLon + p.eastM / metersPerDegLon,
      ele: p.eleM,
      cumulativeDistanceMeters: distM,
    };
  });

  const course: CourseRoute = {
    id: 'tight-corner-floor',
    name: 'Tight Corner Floor Test',
    description: '',
    totalDistanceKm: distM / 1000,
    totalAscentMeters: 20,
    maxGradient: 0.05,
    theme: 'city',
    sectors: [
      {
        id: 'corner-1',
        name: 'Corner',
        startKm: 0,
        endKm: distM / 1000,
        description: '',
        avgGradient: 0.02,
        maxGradient: 0.05,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints,
  };

  const spline = new CourseSpline3D(course);
  const dem = makeSyntheticDemDataset(spline, course, () => 0);
  const terrain = new Terrain3D();
  const ok = await terrain.buildForCourse(spline, course, 'city', undefined, {
    satelliteOverlayEnabled: false,
    demDatasetOverride: dem,
  });
  assert.equal(ok, true);

  const cornerCenter = createRoadFrame3D();
  spline.sampleRoadFrame(412, 0, cornerCenter);
  let keptCornerInteriorTris = 0;
  const hitScratch = { distToCenterM: 0, roadY: 0, distAlongCourseM: 0 };

  for (const child of terrain.root.children) {
    if (!(child instanceof THREE.Mesh) || !child.name.startsWith('terrain-near-')) continue;
    const pos = child.geometry.getAttribute('position') as THREE.BufferAttribute;
    const idx = child.geometry.getIndex();
    if (!idx) continue;
    const arr = idx.array;
    for (let t = 0; t < arr.length; t += 3) {
      const i0 = arr[t];
      const i1 = arr[t + 1];
      const i2 = arr[t + 2];
      const cx = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3;
      const cy = (pos.getY(i0) + pos.getY(i1) + pos.getY(i2)) / 3;
      const cz = (pos.getZ(i0) + pos.getZ(i1) + pos.getZ(i2)) / 3;

      const d0 = spline.queryNearestRoad(pos.getX(i0), pos.getZ(i0))?.distToCenterM ?? Infinity;
      const d1 = spline.queryNearestRoad(pos.getX(i1), pos.getZ(i1))?.distToCenterM ?? Infinity;
      const d2 = spline.queryNearestRoad(pos.getX(i2), pos.getZ(i2))?.distToCenterM ?? Infinity;
      const distToCornerApex = Math.hypot(cx - cornerCenter.position.x, cz - cornerCenter.position.z);

      if (d0 <= 13 && d1 <= 13 && d2 <= 13 && distToCornerApex < 45) {
        keptCornerInteriorTris++;
      }

      const cHit = spline.queryNearestRoad(cx, cz, hitScratch);
      if (cHit && cHit.distToCenterM < 10) {
        assert.ok(
          cy <= cHit.roadY - 0.35 + 0.02,
          `kept corner safety-floor triangle must stay below roadY-0.35 (got ${cy} vs ${cHit.roadY})`
        );
      }
    }
  }

  assert.ok(
    keptCornerInteriorTris >= 1,
    `expected Tier 1 terrain to preserve <=13m safety-floor triangles under tight corner (got ${keptCornerInteriorTris})`
  );

  terrain.dispose();
});

test('computeBakeSliceBudgetMs strictly caps active bake slices <= 4ms and skips tight deadlines', () => {
  assert.equal(BAKE_SLICE_MAX_MS, 4.0);
  assert.equal(BAKE_HIGH_LOAD_FRAME_THRESHOLD_MS, 16.0);

  // Chrome trace case: 12ms idle deadline must cap strictly at 4ms (never 12ms or 91ms)
  assert.equal(computeBakeSliceBudgetMs(12, false), 4.0);
  // 5ms remaining reserves 2ms headroom -> 3ms slice
  assert.equal(computeBakeSliceBudgetMs(5, false), 3.0);
  // 3.5ms remaining -> 1.5ms slice
  assert.equal(computeBakeSliceBudgetMs(3.5, false), 1.5);
  // <3ms remaining without timeout -> 0ms (skip frame rather than overrun)
  assert.equal(computeBakeSliceBudgetMs(2.5, false), 0);
  assert.equal(computeBakeSliceBudgetMs(0, false), 0);
  // Timeout fallback remains strictly <= 4ms
  const timeoutBudget = computeBakeSliceBudgetMs(0, true);
  assert.ok(timeoutBudget > 0 && timeoutBudget <= BAKE_SLICE_MAX_MS);
  assert.equal(computeBakeSliceBudgetMs(null, false), BAKE_SLICE_MAX_MS);

  const slice = { startMs: 100, deadlineMs: 104, budgetMs: 4 };
  assert.equal(isBakeSliceExhausted(slice, 103.5), false);
  assert.equal(isBakeSliceExhausted(slice, 104.0), true);
  assert.equal(isBakeSliceExhausted(slice, 104.1), true);
});

test('Terrain3D.waitForBakeBudget skips >16ms high-load frames, cancels pending idle handles, and yields mid-bake', async () => {
  const prevWindow = (globalThis as unknown as { window?: unknown }).window;
  let nextHandleId = 1;
  const pendingIdle = new Map<number, (deadline: { didTimeout: boolean; timeRemaining(): number }) => void>();
  const pendingRaf = new Map<number, () => void>();
  const cancelledIdleHandles: number[] = [];
  const cancelledRafHandles: number[] = [];

  (globalThis as unknown as { window: unknown }).window = {
    requestIdleCallback: (cb: (deadline: { didTimeout: boolean; timeRemaining(): number }) => void) => {
      const id = nextHandleId++;
      pendingIdle.set(id, cb);
      return id;
    },
    cancelIdleCallback: (id: number) => {
      cancelledIdleHandles.push(id);
      pendingIdle.delete(id);
    },
    requestAnimationFrame: (cb: () => void) => {
      const id = nextHandleId++;
      pendingRaf.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      cancelledRafHandles.push(id);
      pendingRaf.delete(id);
    },
    setTimeout,
    clearTimeout,
  };

  try {
    const course = makeStraightCourse('bake-budget-test', 1.2, 50, 200);
    const spline = new CourseSpline3D(course);
    const dem = makeSyntheticDemDataset(spline, course, () => 0);
    const terrain = new Terrain3D();
    await terrain.buildForCourse(spline, course, 'alpine', undefined, {
      satelliteOverlayEnabled: true,
      demDatasetOverride: dem,
    });

    const internal = terrain as unknown as {
      bakeSessionToken: number;
      waitForBakeBudget: (sessionToken: number, requireStride?: boolean) => Promise<{
        startMs: number;
        deadlineMs: number;
        budgetMs: number;
      } | null>;
      compositeTilesOntoChunkCanvasAsync: (
        sessionToken: number,
        initialSlice: { startMs: number; deadlineMs: number; budgetMs: number },
        ctx: unknown,
        texSize: number,
        originX: number,
        originZ: number,
        chunkSizeM: number,
        zoomLayersLowToHigh: number[],
        spline: CourseSpline3D,
        stylization: {
          midR: number;
          midG: number;
          midB: number;
          vergeGrassR: number;
          vergeGrassG: number;
          vergeGrassB: number;
          vergeGravelR: number;
          vergeGravelG: number;
          vergeGravelB: number;
        }
      ) => Promise<{ drawnTiles: number; slice: { startMs: number; deadlineMs: number; budgetMs: number } } | null>;
      applyGhostRoadMaskToNearCanvasAsync: (
        sessionToken: number,
        initialSlice: { startMs: number; deadlineMs: number; budgetMs: number },
        ctx: unknown,
        texSize: number,
        chunk: { originX: number; originZ: number },
        spline: CourseSpline3D,
        stylization: {
          vergeGrassR: number;
          vergeGrassG: number;
          vergeGrassB: number;
          vergeGravelR: number;
          vergeGravelG: number;
          vergeGravelB: number;
        },
        seed: number
      ) => Promise<{ startMs: number; deadlineMs: number; budgetMs: number } | null>;
      satTilePool: { get: (key: string) => unknown };
      nearChunksList: Array<{ originX: number; originZ: number; hasRoadNearby: boolean }>;
    };

    // 1. High-load (>16ms) previous frame skips baking until a <=16ms frame completes
    const cam = new THREE.Vector3(0, 10, 0);
    terrain.updateVisibility(cam);
    terrain.recordFrameDurationMs(22.4);

    let resolvedSlice: { startMs: number; deadlineMs: number; budgetMs: number } | null | undefined;
    const waitPromise = internal.waitForBakeBudget(internal.bakeSessionToken, false).then((s) => {
      resolvedSlice = s;
      return s;
    });

    assert.equal(pendingIdle.size, 1, 'expected exactly one pending requestIdleCallback');
    const [firstIdleId, firstIdleCb] = [...pendingIdle.entries()][0];
    pendingIdle.delete(firstIdleId);
    firstIdleCb({ didTimeout: false, timeRemaining: () => 12 });
    await Promise.resolve();
    await Promise.resolve();

    // Must have skipped the slow frame and deferred to requestAnimationFrame
    assert.equal(resolvedSlice, undefined, 'expected high-load >16ms frame to skip baking');
    assert.equal(pendingRaf.size, 1, 'expected high-load skip to defer to next animation frame');

    // Next frame renders fast (9.5ms) -> allow baking with <= 4ms budget
    terrain.updateVisibility(cam);
    terrain.recordFrameDurationMs(9.5);
    const [rafId, rafCb] = [...pendingRaf.entries()][0];
    pendingRaf.delete(rafId);
    rafCb();
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(pendingIdle.size, 1, 'expected new idle request after next frame');
    const [secondIdleId, secondIdleCb] = [...pendingIdle.entries()][0];
    pendingIdle.delete(secondIdleId);
    secondIdleCb({ didTimeout: false, timeRemaining: () => 12 });

    const slice = await waitPromise;
    assert.ok(slice !== null, 'expected bake slice after fast frame');
    assert.ok(
      slice.budgetMs > 0 && slice.budgetMs <= BAKE_SLICE_MAX_MS,
      `expected slice budget <= 4ms, got ${slice.budgetMs}`
    );

    // 2. Cancelling via setTerrainColorMode('vertex') invokes cancelIdleCallback and resolves null
    const cancelPromise = internal.waitForBakeBudget(internal.bakeSessionToken, false);
    assert.equal(pendingIdle.size, 1);
    const pendingHandleBeforeCancel = [...pendingIdle.keys()][0];
    terrain.setTerrainColorMode('vertex');
    const cancelledRes = await cancelPromise;
    assert.equal(cancelledRes, null, 'expected cancelled waitForBakeBudget to return null');
    assert.ok(
      cancelledIdleHandles.includes(pendingHandleBeforeCancel),
      'expected cancelIdleCallback to be invoked on active handle'
    );
    assert.equal(pendingIdle.size, 0, 'expected zero dangling idle callbacks after cancel');

    // Re-enable satellite mode for subdivided compositing & ghost-road masking checks
    terrain.setTerrainColorMode('satellite');

    // 3. Subdivided compositeTilesOntoChunkCanvasAsync yields between <=2 filtered tiles per slice
    const fakeTileImg = { width: 256, height: 256 };
    internal.satTilePool = { get: () => fakeTileImg, clear: () => {} } as unknown as typeof internal.satTilePool;
    let drawImageCount = 0;
    const mockCtx = {
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      filter: 'none',
      fillStyle: '',
      imageSmoothingEnabled: true,
      fillRect: () => {},
      drawImage: () => {
        drawImageCount++;
      },
      createPattern: () => null,
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      putImageData: () => {},
    };

    let idleYields = 0;
    const drainIdleCallbacks = async <T>(p: Promise<T>): Promise<T> => {
      let done = false;
      p.finally(() => {
        done = true;
      });
      while (!done) {
        await Promise.resolve();
        await Promise.resolve();
        if (pendingIdle.size > 0) {
          for (const [id, cb] of [...pendingIdle.entries()]) {
            pendingIdle.delete(id);
            idleYields++;
            cb({ didTimeout: false, timeRemaining: () => 12 });
          }
        }
        if (pendingRaf.size > 0) {
          for (const [id, cb] of [...pendingRaf.entries()]) {
            pendingRaf.delete(id);
            cb();
          }
        }
      }
      return p;
    };

    const stylization = {
      midR: 0.4,
      midG: 0.5,
      midB: 0.3,
      vergeGrassR: 0.35,
      vergeGrassG: 0.45,
      vergeGrassB: 0.25,
      vergeGravelR: 0.55,
      vergeGravelG: 0.52,
      vergeGravelB: 0.48,
    };

    // Pass 4 zoom layers over a 6km region so multiple tiles must be composited across slices
    const startMs = performance.now();
    const compRes = await drainIdleCallbacks(
      internal.compositeTilesOntoChunkCanvasAsync(
        internal.bakeSessionToken,
        { startMs, deadlineMs: startMs + 4, budgetMs: 4 },
        mockCtx,
        512,
        0,
        0,
        6000,
        [11, 12, 13],
        spline,
        stylization
      )
    );
    assert.ok(compRes !== null && compRes.drawnTiles >= 6, `expected >= 6 tiles drawn, got ${compRes?.drawnTiles}`);
    assert.equal(drawImageCount, compRes.drawnTiles);
    assert.ok(
      idleYields >= Math.floor((compRes.drawnTiles - 1) / 2),
      `expected compositeTilesOntoChunkCanvasAsync to yield every <=2 filtered tiles (tiles=${compRes.drawnTiles}, yields=${idleYields})`
    );

    // 4. applyGhostRoadMaskToNearCanvasAsync uses pure 2D path stroking (ZERO getImageData/putImageData) and yields on expired slice
    const roadChunk = internal.nearChunksList.find((c) => c.hasRoadNearby);
    assert.ok(roadChunk !== undefined, 'expected a road-adjacent near chunk');
    let getImageDataCalls = 0;
    let putImageDataCalls = 0;
    let strokeCalls = 0;
    let lineToCalls = 0;
    const maskCtx = {
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      lineWidth: 1,
      strokeStyle: '',
      fillStyle: '',
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {
        lineToCalls++;
      },
      arc: () => {},
      stroke: () => {
        strokeCalls++;
      },
      fill: () => {},
      getImageData: () => {
        getImageDataCalls++;
        throw new Error('getImageData must not be called in applyGhostRoadMaskToNearCanvasAsync');
      },
      putImageData: () => {
        putImageDataCalls++;
        throw new Error('putImageData must not be called in applyGhostRoadMaskToNearCanvasAsync');
      },
    };
    idleYields = 0;
    const expiredSlice = { startMs: 0, deadlineMs: 0, budgetMs: 4 };
    const maskRes = await drainIdleCallbacks(
      internal.applyGhostRoadMaskToNearCanvasAsync(
        internal.bakeSessionToken,
        expiredSlice,
        maskCtx,
        512,
        roadChunk,
        spline,
        stylization,
        42
      )
    );
    assert.ok(maskRes !== null);
    assert.equal(getImageDataCalls, 0, 'expected zero getImageData calls in ghost-road mask');
    assert.equal(putImageDataCalls, 0, 'expected zero putImageData calls in ghost-road mask');
    assert.ok(strokeCalls > 0 && lineToCalls > 0, 'expected road-adjacent segments to be vector-stroked');
    assert.ok(idleYields >= 1, 'expected ghost-road mask to yield when slice is expired');

    // 5. Timed-out zero-idle callback during active rendering must yield instead of forcing a bake slice
    terrain.updateVisibility(cam);
    terrain.recordFrameDurationMs(8.0);
    let timeoutResolvedSlice: { startMs: number; deadlineMs: number; budgetMs: number } | null | undefined;
    const timeoutWaitPromise = internal
      .waitForBakeBudget(internal.bakeSessionToken, false)
      .then((s) => {
        timeoutResolvedSlice = s;
        return s;
      });
    assert.equal(pendingIdle.size, 1);
    const [tIdleId, tIdleCb] = [...pendingIdle.entries()][0];
    pendingIdle.delete(tIdleId);
    tIdleCb({ didTimeout: true, timeRemaining: () => 0 });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(timeoutResolvedSlice, undefined, 'expected timed-out zero-idle callback to yield');
    assert.equal(pendingRaf.size, 1, 'expected timed-out zero-idle callback to defer to next frame');

    const [tRafId, tRafCb] = [...pendingRaf.entries()][0];
    pendingRaf.delete(tRafId);
    tRafCb();
    await Promise.resolve();
    await Promise.resolve();
    const [tIdle2Id, tIdle2Cb] = [...pendingIdle.entries()][0];
    pendingIdle.delete(tIdle2Id);
    tIdle2Cb({ didTimeout: false, timeRemaining: () => 10 });
    const afterYieldSlice = await timeoutWaitPromise;
    assert.ok(afterYieldSlice !== null && afterYieldSlice.budgetMs <= BAKE_SLICE_MAX_MS);

    terrain.dispose();
    assert.equal(pendingIdle.size, 0);
    assert.equal(pendingRaf.size, 0);
    assert.ok(cancelledRafHandles.length >= 0);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window;
    } else {
      (globalThis as unknown as { window: unknown }).window = prevWindow;
    }
  }
});

test('sampleCheckerboardQuadHeight matches alternating triangle planes on concave quads and bilinear on planar quads', () => {
  // Concave quad: h00=10, h10=10, h01=10, h11=0
  // Even cell (diagonal v00 -> v11): at (0.5, 0.5) on the diagonal, height = 5.0 (bilinear would be 7.5)
  assert.equal(sampleCheckerboardQuadHeight(10, 10, 10, 0, 0.5, 0.5, 0, 0), 5.0);
  // Lower-left triangle (fz >= fx): (0.2, 0.6) -> h00 + 0*0.6 + (-10)*0.2 = 8.0
  assert.equal(sampleCheckerboardQuadHeight(10, 10, 10, 0, 0.2, 0.6, 0, 0), 8.0);
  // Upper-right triangle (fx > fz): (0.6, 0.2) -> h00 + 0*0.6 + (-10)*0.2 = 8.0
  assert.equal(sampleCheckerboardQuadHeight(10, 10, 10, 0, 0.6, 0.2, 0, 0), 8.0);

  // Odd cell (diagonal v01 -> v10): at (0.5, 0.5) on the diagonal, height = 10.0 (bilinear would be 7.5)
  assert.equal(sampleCheckerboardQuadHeight(10, 10, 10, 0, 0.5, 0.5, 0, 1), 10.0);
  // Upper-left triangle (fx + fz <= 1): (0.2, 0.3) -> 10.0
  assert.equal(sampleCheckerboardQuadHeight(10, 10, 10, 0, 0.2, 0.3, 0, 1), 10.0);
  // Lower-right triangle (fx + fz > 1): (0.8, 0.8) -> 0 + 10*0.2 + 10*0.2 = 4.0
  assert.ok(Math.abs(sampleCheckerboardQuadHeight(10, 10, 10, 0, 0.8, 0.8, 0, 1) - 4.0) < 1e-9);

  // Planar quad: h(fx, fz) = 2 + 4*fx + 6*fz -> exact match across both parities
  for (const [r, c] of [[0, 0], [0, 1]] as const) {
    for (const [fx, fz] of [[0.15, 0.25], [0.7, 0.2], [0.3, 0.8], [0.85, 0.9]] as const) {
      const expected = 2 + 4 * fx + 6 * fz;
      const got = sampleCheckerboardQuadHeight(2, 6, 8, 12, fx, fz, r, c);
      assert.ok(Math.abs(got - expected) < 1e-9, `planar mismatch at (${r},${c}) (${fx},${fz}): ${got} vs ${expected}`);
    }
  }
});

test('sampleVisualGroundHeight drops to terrainY beyond clipped verge reach on steep DEM cliff-drop side', async () => {
  const course = makeStraightCourse('test-cliff-drop-verge', 1.2, 20, 100);
  const spline = new CourseSpline3D(course, { stepMeters: 6.0, leadInMeters: 0, leadOutMeters: 0 });
  const f = createRoadFrame3D();
  spline.sampleRoadFrame(600, 0, f);

  // Asymmetric hillside: drops >12m on the +right side of the road while staying level on the -right side
  const dem = makeSyntheticDemDataset(spline, course, (x, z) => {
    const lat = (x - f.position.x) * f.right.x + (z - f.position.z) * f.right.z;
    if (lat <= 0) return 0;
    return -Math.min(28, lat * 1.15);
  });

  const terrain = new Terrain3D();
  const ok = await terrain.buildForCourse(spline, course, 'alpine', undefined, {
    satelliteOverlayEnabled: false,
    demDatasetOverride: dem,
  });
  assert.equal(ok, true);

  for (const latM of [6.0, 10.0, 14.0]) {
    const cx = f.position.x + f.right.x * latM;
    const cz = f.position.z + f.right.z * latM;
    const expectedCliffY = Math.min(
      terrain.sampleTerrainHeight(cx, cz),
      terrain.sampleUncarvedTerrainHeight(cx, cz)
    );
    const cliffVisualY = terrain.sampleVisualGroundHeight(cx, cz);
    const cliffApronY = sampleRoadVergeApronY(latM, f.position.y);
    assert.ok(
      Math.abs(cliffVisualY - expectedCliffY) < 1e-4,
      `expected cliff-drop side at ${latM}m to return min(terrainY, uncarvedY) (${expectedCliffY.toFixed(2)}), got ${cliffVisualY.toFixed(2)}`
    );
    assert.ok(
      cliffVisualY < cliffApronY - 2.5,
      `expected cliff-drop side at ${latM}m (${cliffVisualY.toFixed(2)}) to drop >2.5m below apron (${cliffApronY.toFixed(2)})`
    );

    const lx = f.position.x - f.right.x * latM;
    const lz = f.position.z - f.right.z * latM;
    const levelVisualY = terrain.sampleVisualGroundHeight(lx, lz);
    const expectedLevelY = Math.max(
      terrain.sampleTerrainHeight(lx, lz),
      sampleRoadVergeApronY(latM, f.position.y)
    );
    assert.ok(
      Math.abs(levelVisualY - expectedLevelY) < 0.05,
      `expected level side at ${latM}m to match max(terrain, apron) (${expectedLevelY.toFixed(2)}), got ${levelVisualY.toFixed(2)}`
    );
  }

  terrain.dispose();
});

test('computeGridVertexTopoRelief distinguishes flat planes, convex ridges, and concave gullies', async () => {
  const dim = 9;
  const stepM = 20;
  const out = { curvature: 0, topoAo: 1 };

  // Flat plane: curvature === 0, topoAo === 1.0
  const flatH = new Float32Array(dim * dim).fill(50);
  computeGridVertexTopoRelief(flatH, dim, 4, 4, stepM, out);
  assert.equal(out.curvature, 0);
  assert.equal(out.topoAo, 1.0);

  // Convex ridge crest: center peak above surrounding valley
  const ridgeH = new Float32Array(dim * dim);
  for (let r = 0; r < dim; r++) {
    for (let c = 0; c < dim; c++) {
      ridgeH[r * dim + c] = Math.max(0, 40 - Math.hypot(r - 4, c - 4) * 10);
    }
  }
  computeGridVertexTopoRelief(ridgeH, dim, 4, 4, stepM, out);
  assert.ok(out.curvature > 0, `expected positive ridge curvature, got ${out.curvature}`);
  assert.ok(out.topoAo >= 1.0, `expected lifted ridge topoAo >= 1.0, got ${out.topoAo}`);

  // Concave gully/ravine: center bowl surrounded by steep walls
  const gullyH = new Float32Array(dim * dim);
  for (let r = 0; r < dim; r++) {
    for (let c = 0; c < dim; c++) {
      gullyH[r * dim + c] = Math.hypot(r - 4, c - 4) * 12;
    }
  }
  computeGridVertexTopoRelief(gullyH, dim, 4, 4, stepM, out);
  assert.ok(out.curvature < 0, `expected negative gully curvature, got ${out.curvature}`);
  assert.ok(out.topoAo < 0.90, `expected darkened gully topoAo < 0.90, got ${out.topoAo}`);

  // Verify Tier 1 & Tier 2 meshes populate aTopoRelief with finite values
  const course = makeStraightCourse('test-topo-relief-attr', 0.8, 20, 100);
  const spline = new CourseSpline3D(course, { stepMeters: 6.0, leadInMeters: 0, leadOutMeters: 0 });
  const terrain = new Terrain3D();
  await terrain.buildForCourse(spline, course, 'alpine', undefined, { satelliteOverlayEnabled: false });

  let sawTier1 = false;
  let sawTier2 = false;
  terrain.root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const isT1 = obj.name.startsWith('terrain-near-');
    const isT2 = obj.name.startsWith('terrain-far-');
    if (!isT1 && !isT2) return;
    const attr = obj.geometry.getAttribute('aTopoRelief') as THREE.BufferAttribute | undefined;
    assert.ok(attr && attr.itemSize === 2, `${obj.name} must expose vec2 aTopoRelief`);
    for (let i = 0; i < Math.min(attr.count, 50); i++) {
      const curv = attr.getX(i);
      const ao = attr.getY(i);
      assert.ok(curv >= -1.0 && curv <= 1.0 && Number.isFinite(curv));
      assert.ok(ao >= 0.70 && ao <= 1.04 && Number.isFinite(ao));
    }
    if (isT1) sawTier1 = true;
    if (isT2) sawTier2 = true;
  });
  assert.equal(sawTier1, true);
  assert.equal(sawTier2, true);
  terrain.dispose();
});



