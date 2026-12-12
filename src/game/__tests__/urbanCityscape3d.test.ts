/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import type { CourseRoute } from '../types.ts';
import { CourseSpline3D, createRoadFrame3D } from '../render3d/courseSpline3d.ts';
import { buildCourseRoadMeshes } from '../render3d/roadMeshBuilder.ts';
import { Terrain3D } from '../render3d/terrainMeshBuilder.ts';
import {
  MASK_PARK,
  MASK_TOWN,
  createFallbackOsmSceneryDataset,
  createMaskBackedDataset,
  packMaskCell,
} from '../render3d/osmLandcover3d.ts';
import { SceneryInstancer3D } from '../render3d/sceneryInstancer3d.ts';
import { RoadsideClutter3D } from '../render3d/roadsideClutter3d.ts';
import {
  buildUrbanArchetypeGeometries,
  inferRegionalCityStyle,
} from '../render3d/urbanGeometry3d.ts';

function loadCourseJson(relPath: string): CourseRoute {
  const raw = readFileSync(relPath, 'utf8');
  const parsed = JSON.parse(raw) as { route?: CourseRoute } & CourseRoute;
  return (parsed.route ?? parsed) as CourseRoute;
}

test('urbanGeometry3d regional style inference & composite archetype geometry integrity', () => {
  assert.equal(inferRegionalCityStyle(48.87, 2.31, 'city'), 'european-classic');
  assert.equal(inferRegionalCityStyle(39.96, -75.17, 'city'), 'north-american-metro');
  assert.equal(inferRegionalCityStyle(35.68, 139.76, 'city'), 'east-asian-metro');
  assert.equal(inferRegionalCityStyle(43.32, 11.33, 'tuscany'), 'mediterranean-town');

  for (const kind of ['haussmann', 'townhouse', 'commercial', 'tower', 'towerBroad'] as const) {
    const { wall, roof } = buildUrbanArchetypeGeometries(kind);
    const wPos = wall.getAttribute('position') as THREE.BufferAttribute;
    const rPos = roof.getAttribute('position') as THREE.BufferAttribute;
    assert.ok(wPos.count > 24, `${kind} wall should have composite geometry`);
    assert.ok(rPos.count > 12, `${kind} roof should have composite geometry`);
    assert.ok(wall.getAttribute('uv'), `${kind} wall must have UVs`);
    assert.ok(wall.getAttribute('normal'), `${kind} wall must have normals`);

    let minWallY = Infinity;
    let maxRoofY = -Infinity;
    for (let i = 0; i < wPos.count; i++) {
      const y = wPos.getY(i);
      assert.ok(Number.isFinite(y));
      if (y < minWallY) minWallY = y;
    }
    for (let i = 0; i < rPos.count; i++) {
      const y = rPos.getY(i);
      assert.ok(Number.isFinite(y));
      if (y > maxRoofY) maxRoofY = y;
    }
    assert.ok(minWallY < 0, `${kind} wall must have buried foundation skirt below y=0`);
    assert.ok(maxRoofY >= 0.95, `${kind} roof must crown above y=0.95`);
    if (kind === 'tower' || kind === 'towerBroad') {
      assert.ok(
        maxRoofY <= 1.07,
        `${kind} must have a clean flat-top silhouette without ornate spire spikes (maxRoofY=${maxRoofY.toFixed(3)})`
      );
    }
    wall.dispose();
    roof.dispose();
  }
});

test('Paris Champs-Elysees generates dense Haussmann streetwalls, tall skyline towers, boulevard trees, zero pines, and strict multi-leg clearance', async () => {
  const parisCourse = loadCourseJson('src/courses/stage-10-tour-de-france-paris.route.json');
  const spline = new CourseSpline3D(parisCourse);
  const terrain = new Terrain3D();
  const ok = await terrain.buildForCourse(spline, parisCourse, 'city', 'gamecube', () => false, {
    satelliteOverlayEnabled: false,
    terrainColorMode: 'vertex',
  });
  assert.equal(ok, true);

  const fallbackOsm = createFallbackOsmSceneryDataset(spline, terrain, parisCourse);
  assert.ok(
    fallbackOsm.sampleUrbanIntensityAtDistance(500) >= 0.8,
    'Paris city fallback must report high urbanIntensity even without urbanZones'
  );
  assert.ok(
    fallbackOsm.sampleMetroIntensityAtDistance(500) >= 0.8,
    'Paris city fallback must report high metroIntensity on city stages'
  );
  assert.ok(
    fallbackOsm.sampleUrbanMaxHeightAtDistance(500) >= 60,
    'Paris city fallback must expose tall skyline tower height potential'
  );

  const scenery = new SceneryInstancer3D();
  const stats = scenery.buildForCourse(
    spline,
    terrain,
    fallbackOsm,
    parisCourse,
    'city',
    'gamecube',
    1
  );

  assert.ok(
    stats.buildings >= 600,
    `Expected dense Paris cityscape (>= 600 buildings in initial segments), got ${stats.buildings}`
  );
  assert.ok(
    stats.trees >= 150,
    `Expected lush Parisian boulevard + park trees (>= 150), got ${stats.trees}`
  );

  let haussmannCount = 0;
  let towerGlassCount = 0;
  let towerBroadCount = 0;
  let maxTowerHeightM = 0;
  let deciduousTreeCount = 0;
  let pineTreeCount = 0;
  let minBuildingEdgeMarginM = Infinity;
  let minTreeClearM = Infinity;

  const mat = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();

  scenery.root.traverse((obj) => {
    if (!(obj instanceof THREE.InstancedMesh)) return;
    if (obj.name.includes('building:haussmann:wall')) {
      haussmannCount += obj.count;
    }
    if (obj.name.includes('building:tower:wall')) {
      towerGlassCount += obj.count;
    }
    if (obj.name.includes('building:towerBroad:wall')) {
      towerBroadCount += obj.count;
    }
    if (obj.name.includes('tree:deciduous:foliage')) {
      deciduousTreeCount += obj.count;
    }
    if (obj.name.includes('tree:pine:foliage') || obj.name.includes('tree:snowPine:foliage')) {
      pineTreeCount += obj.count;
    }

    if (obj.name.includes('building:') && obj.name.endsWith(':wall')) {
      const isTowerMesh =
        obj.name.includes('building:tower:wall') || obj.name.includes('building:towerBroad:wall');
      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, mat);
        mat.decompose(pos, quat, scale);
        if (isTowerMesh && scale.y > maxTowerHeightM) {
          maxTowerHeightM = scale.y;
        }
        const hit = spline.queryNearestRoad(pos.x, pos.z);
        if (hit) {
          const cornerRadius = Math.hypot(scale.x, scale.z) * 0.5;
          const edgeMargin = hit.distToCenterM - cornerRadius;
          if (edgeMargin < minBuildingEdgeMarginM) minBuildingEdgeMarginM = edgeMargin;
        }
      }
    }

    if (obj.name.includes('tree:') && obj.name.endsWith(':foliage')) {
      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, mat);
        mat.decompose(pos, quat, scale);
        const hit = spline.queryNearestRoad(pos.x, pos.z);
        if (hit && hit.distToCenterM < minTreeClearM) {
          minTreeClearM = hit.distToCenterM;
        }
      }
    }
  });

  const totalTowers = towerGlassCount + towerBroadCount;
  assert.ok(haussmannCount >= 120, `Expected >= 120 Haussmann streetwall buildings, got ${haussmannCount}`);
  assert.ok(totalTowers >= 25, `Expected >= 25 distant skyline towers, got ${totalTowers}`);
  assert.ok(
    towerGlassCount >= 6 && towerBroadCount >= 6,
    `Expected varied flat-top skyline towers across both tower (${towerGlassCount}) and towerBroad (${towerBroadCount})`
  );
  assert.ok(maxTowerHeightM >= 55, `Expected tall skyline towers >= 55m, got ${maxTowerHeightM.toFixed(1)}m`);
  assert.ok(deciduousTreeCount >= 150, `Expected >= 150 deciduous trees, got ${deciduousTreeCount}`);
  assert.equal(pineTreeCount, 0, 'City avenues must NOT spawn alpine pine trees');
  assert.ok(
    minBuildingEdgeMarginM >= 5.2,
    `No building corner may encroach onto any leg of the Champs-Elysees circuit (min edge margin ${minBuildingEdgeMarginM.toFixed(2)}m)`
  );
  assert.ok(
    minTreeClearM >= 7.0,
    `No boulevard or park tree may encroach onto any road leg (min clearance ${minTreeClearM.toFixed(2)}m)`
  );

  // Verify roadside clutter suppresses alpine boulders/outcrops on concrete city avenues
  const clutter = new RoadsideClutter3D();
  clutter.configureForCourse(spline, terrain, fallbackOsm, parisCourse, 'city', 'gamecube');
  clutter.update(400, 0);
  const clutterStats = clutter.getActiveStats();
  assert.equal(clutterStats.rocks, 0, 'Dense city avenues should not scatter rural boulders');
  assert.equal(clutterStats.outcrops, 0, 'Dense city avenues should not spawn rocky outcrops');
  assert.equal(clutterStats.midgroundOutcrops, 0, 'Dense city midground should not spawn rock outcrops');

  // Verify wide raised concrete sidewalks appear on Paris road verge chunks
  const roadMeshes = buildCourseRoadMeshes(spline, parisCourse, 'city');
  roadMeshes.rebuildRetainingWalls(
    (x, z) => terrain.sampleTerrainHeight(x, z),
    (x, z) => terrain.sampleUncarvedTerrainHeight(x, z),
    (d) => fallbackOsm.sampleUrbanIntensityAtDistance(d),
    (d) => fallbackOsm.sampleMetroIntensityAtDistance(d)
  );
  let maxRaisedCurbDistM = 0;
  let urbanChunkCount = 0;
  roadMeshes.root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.name.startsWith('road-verge-')) {
      urbanChunkCount++;
      const posAttr = obj.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < Math.min(posAttr.count, 500); i++) {
        const vx = posAttr.getX(i);
        const vy = posAttr.getY(i);
        const vz = posAttr.getZ(i);
        const hit = spline.queryNearestRoad(vx, vz);
        if (hit && hit.distToCenterM >= 4.0 && hit.distToCenterM <= 9.0 && vy > hit.roadY + 0.08) {
          if (hit.distToCenterM > maxRaisedCurbDistM) maxRaisedCurbDistM = hit.distToCenterM;
        }
      }
    }
  });
  assert.ok(urbanChunkCount > 0, 'Road verge chunks should exist');
  assert.ok(
    maxRaisedCurbDistM >= 7.4,
    `Paris boulevards must keep wide raised concrete sidewalks (>= 7.4m from centerline, got ${maxRaisedCurbDistM.toFixed(2)}m)`
  );

  clutter.dispose();
  scenery.dispose();
  roadMeshes.dispose();
  terrain.dispose();
});

test('Terrain3D.applyUrbanGroundCover paints concrete city blocks neutral grey while keeping mapped OSM parks vibrant green', async () => {
  const parisCourse = loadCourseJson('src/courses/stage-10-tour-de-france-paris.route.json');
  const spline = new CourseSpline3D(parisCourse);
  const terrain = new Terrain3D();
  const ok = await terrain.buildForCourse(spline, parisCourse, 'city', 'gamecube', () => false, {
    satelliteOverlayEnabled: false,
    terrainColorMode: 'vertex',
  });
  assert.equal(ok, true);

  const frame = createRoadFrame3D();
  spline.sampleRoadFrame(400, 0, frame);
  const roadX = frame.position.x;
  const roadZ = frame.position.z;

  // Build synthetic mask-backed OSM dataset:
  //  - Right side (+30m from road): dense town/city concrete block (MASK_TOWN)
  //  - Left side (-30m from road): mapped city park (MASK_PARK)
  const cellSizeM = 16;
  const cellMasks = new Map<number, number>();

  const parkX = roadX - frame.right.x * 30;
  const parkZ = roadZ - frame.right.z * 30;
  const blockX = roadX + frame.right.x * 30;
  const blockZ = roadZ + frame.right.z * 30;

  const gxCenter = Math.floor(roadX / cellSizeM);
  const gzCenter = Math.floor(roadZ / cellSizeM);
  for (let dz = -28; dz <= 28; dz++) {
    for (let dx = -28; dx <= 28; dx++) {
      const gx = gxCenter + dx;
      const gz = gzCenter + dz;
      const wx = (gx + 0.5) * cellSizeM;
      const wz = (gz + 0.5) * cellSizeM;
      const dPark = Math.hypot(wx - parkX, wz - parkZ);
      cellMasks.set(packMaskCell(gx, gz), dPark <= 36 ? MASK_PARK : MASK_TOWN);
    }
  }

  const osmDataset = createMaskBackedDataset(
    'openfreemap',
    1,
    14,
    cellSizeM,
    cellMasks,
    [],
    parisCourse,
    spline
  );
  assert.equal(osmDataset.isParkAt(parkX, parkZ), true);
  assert.equal(osmDataset.isTownAt(blockX, blockZ), true);
  assert.equal(osmDataset.sampleUrbanIntensityAtXZ(parkX, parkZ), 0);

  terrain.applyUrbanGroundCover(osmDataset);

  // Inspect actual near-terrain mesh vertex colors nearest to parkX/Z vs blockX/Z
  let bestParkDist = Infinity;
  let parkRGB: [number, number, number] = [0, 0, 0];
  let bestBlockDist = Infinity;
  let blockRGB: [number, number, number] = [0, 0, 0];

  terrain.root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.name.startsWith('terrain-near-')) return;
    const posAttr = obj.geometry.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = obj.geometry.getAttribute('color') as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      const vx = posAttr.getX(i);
      const vz = posAttr.getZ(i);
      const dp = Math.hypot(vx - parkX, vz - parkZ);
      if (dp < bestParkDist) {
        bestParkDist = dp;
        parkRGB = [colAttr.getX(i), colAttr.getY(i), colAttr.getZ(i)];
      }
      const db = Math.hypot(vx - blockX, vz - blockZ);
      if (db < bestBlockDist) {
        bestBlockDist = db;
        blockRGB = [colAttr.getX(i), colAttr.getY(i), colAttr.getZ(i)];
      }
    }
  });

  assert.ok(bestParkDist < 20 && bestBlockDist < 20, 'Terrain chunks should cover sampled urban/park points');
  // Park should be distinctly greener than concrete block
  const parkGreenExcess = parkRGB[1] - Math.max(parkRGB[0], parkRGB[2]);
  const blockGreenExcess = blockRGB[1] - Math.max(blockRGB[0], blockRGB[2]);
  assert.ok(
    parkGreenExcess > blockGreenExcess + 0.06,
    `Mapped park must be distinctly greener than paved concrete block (park excess ${parkGreenExcess.toFixed(3)} vs block ${blockGreenExcess.toFixed(3)})`
  );
  assert.ok(
    Math.abs(blockRGB[0] - blockRGB[1]) < 0.08,
    `Paved concrete block should be neutral grey/stone (RGB=${blockRGB.map((n) => n.toFixed(3)).join(',')})`
  );

  terrain.dispose();
});

test('Rural alpine route (Alpe d Huez) stays uncluttered with rural cottages instead of urban skyline towers', async () => {
  const alpeCourse = loadCourseJson('src/courses/stage-9-tour-de-france-alpe-d-huez.route.json');
  const spline = new CourseSpline3D(alpeCourse);
  const terrain = new Terrain3D();
  const ok = await terrain.buildForCourse(spline, alpeCourse, 'alpine', 'gamecube', () => false, {
    satelliteOverlayEnabled: false,
    terrainColorMode: 'vertex',
  });
  assert.equal(ok, true);

  const fallbackOsm = createFallbackOsmSceneryDataset(spline, terrain, alpeCourse);
  const scenery = new SceneryInstancer3D();
  const stats = scenery.buildForCourse(
    spline,
    terrain,
    fallbackOsm,
    alpeCourse,
    'alpine',
    'gamecube',
    1
  );

  let towerCount = 0;
  scenery.root.traverse((obj) => {
    if (
      obj instanceof THREE.InstancedMesh &&
      (obj.name.includes('building:tower:wall') || obj.name.includes('building:towerBroad:wall'))
    ) {
      towerCount += obj.count;
    }
  });

  assert.equal(towerCount, 0, 'Rural mountain climb must NEVER spawn city skyline towers');
  assert.ok(
    stats.buildings < 120,
    `Rural mountain climb should keep sparse alpine villages, got ${stats.buildings}`
  );

  scenery.dispose();
  terrain.dispose();
});

test('Dense small European town (Oudenaarde-style) gets narrow sidewalks, close-set 2-3 story townhouses, ZERO skyscrapers/Haussmann blocks, and trees only in parks/backyards', async () => {
  const townCourse = loadCourseJson('src/courses/classic-fleche-wallone.route.json');
  const spline = new CourseSpline3D(townCourse);
  const terrain = new Terrain3D();
  const ok = await terrain.buildForCourse(spline, townCourse, 'ardennes', 'gamecube', () => false, {
    satelliteOverlayEnabled: false,
    terrainColorMode: 'vertex',
  });
  assert.equal(ok, true);

  const cellSizeM = 16;
  const cellMasks = new Map<number, number>();
  const osmBuildings: Array<{
    x: number;
    z: number;
    widthM: number;
    depthM: number;
    heightM: number;
    yawRad: number;
    distToRoadM: number;
    hasExplicitHeight?: boolean;
  }> = [];

  const frame = createRoadFrame3D();
  // Create a dense 1.4km Oudenaarde-style low-rise town center along [100m..1500m] plus a mapped town park at 720m
  spline.sampleRoadFrame(720, 32, frame);
  const parkCenterX = frame.position.x;
  const parkCenterZ = frame.position.z;

  for (let d = 100; d <= 1500; d += 20) {
    spline.sampleRoadFrame(d, 0, frame);
    const gxCenter = Math.floor(frame.position.x / cellSizeM);
    const gzCenter = Math.floor(frame.position.z / cellSizeM);
    for (let dz = -5; dz <= 5; dz++) {
      for (let dx = -5; dx <= 5; dx++) {
        const gx = gxCenter + dx;
        const gz = gzCenter + dz;
        const wx = (gx + 0.5) * cellSizeM;
        const wz = (gz + 0.5) * cellSizeM;
        const isPark = Math.hypot(wx - parkCenterX, wz - parkCenterZ) <= 46;
        cellMasks.set(packMaskCell(gx, gz), isPark ? MASK_PARK : MASK_TOWN);
      }
    }
    for (const side of [-1, 1] as const) {
      for (const latAbs of [12.0, 28.0]) {
        spline.sampleRoadFrame(d, side * latAbs, frame);
        if (Math.hypot(frame.position.x - parkCenterX, frame.position.z - parkCenterZ) <= 46) continue;
        osmBuildings.push({
          x: frame.position.x,
          z: frame.position.z,
          widthM: 9.2,
          depthM: 8.2,
          heightM: 8.4,
          yawRad: Math.atan2(-side * frame.right.x, -side * frame.right.z),
          distToRoadM: latAbs,
          hasExplicitHeight: false,
        });
      }
    }
  }

  const townOsm = createMaskBackedDataset(
    'openfreemap',
    1,
    14,
    cellSizeM,
    cellMasks,
    osmBuildings,
    townCourse,
    spline
  );

  assert.ok(
    townOsm.sampleUrbanIntensityAtDistance(500) >= 0.7,
    `Dense small town should have high urbanIntensity, got ${townOsm.sampleUrbanIntensityAtDistance(500).toFixed(2)}`
  );
  assert.ok(
    townOsm.sampleMetroIntensityAtDistance(500) < 0.15,
    `Small town without tall OSM buildings must stay low metroIntensity, got ${townOsm.sampleMetroIntensityAtDistance(500).toFixed(2)}`
  );
  assert.ok(
    townOsm.sampleUrbanMaxHeightAtDistance(500) <= 16,
    `Small town urbanMaxHeightM must stay low-rise, got ${townOsm.sampleUrbanMaxHeightAtDistance(500).toFixed(1)}m`
  );

  const scenery = new SceneryInstancer3D();
  const stats = scenery.buildForCourse(
    spline,
    terrain,
    townOsm,
    townCourse,
    'ardennes',
    'gamecube',
    1
  );

  assert.ok(stats.buildings >= 140, `Expected dense small-town street fabric (>= 140), got ${stats.buildings}`);

  let haussmannCount = 0;
  let towerCount = 0;
  let townhouseOrGableCount = 0;
  let maxTownBuildingH = 0;
  let minTownCenterDistM = Infinity;
  let minTownFrontWallDistM = Infinity;
  let streetTreeCount = 0;
  let parkTreeCount = 0;

  const mat = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');

  scenery.root.traverse((obj) => {
    if (!(obj instanceof THREE.InstancedMesh)) return;
    if (obj.name.includes('building:haussmann:wall')) haussmannCount += obj.count;
    if (obj.name.includes('building:tower:wall') || obj.name.includes('building:towerBroad:wall')) {
      towerCount += obj.count;
    }
    if (obj.name.includes('building:townhouse:wall') || obj.name.includes('building:gable:wall')) {
      townhouseOrGableCount += obj.count;
    }

    if (obj.name.includes('building:') && obj.name.endsWith(':wall')) {
      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, mat);
        mat.decompose(pos, quat, scale);
        const hit = spline.queryNearestRoad(pos.x, pos.z);
        if (hit && hit.distAlongCourseM >= 200 && hit.distAlongCourseM <= 1400) {
          if (scale.y > maxTownBuildingH) maxTownBuildingH = scale.y;
          if (hit.distToCenterM < minTownCenterDistM) minTownCenterDistM = hit.distToCenterM;
          spline.sampleRoadFrame(hit.distAlongCourseM, 0, frame);
          let nx = pos.x - frame.position.x;
          let nz = pos.z - frame.position.z;
          const nLen = Math.hypot(nx, nz);
          if (nLen > 1e-4) {
            nx /= nLen;
            nz /= nLen;
          }
          euler.setFromQuaternion(quat, 'YXZ');
          const cosY = Math.cos(euler.y);
          const sinY = Math.sin(euler.y);
          const projHalf =
            Math.abs(cosY * nx - sinY * nz) * (scale.x * 0.5) +
            Math.abs(sinY * nx + cosY * nz) * (scale.z * 0.5);
          const frontWallDist = hit.distToCenterM - projHalf;
          if (frontWallDist < minTownFrontWallDistM) minTownFrontWallDistM = frontWallDist;
        }
      }
    }

    if (obj.name.includes('tree:') && obj.name.endsWith(':foliage')) {
      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, mat);
        mat.decompose(pos, quat, scale);
        const hit = spline.queryNearestRoad(pos.x, pos.z);
        if (hit && hit.distAlongCourseM >= 200 && hit.distAlongCourseM <= 1400) {
          if (townOsm.isParkAt(pos.x, pos.z)) {
            parkTreeCount++;
          } else if (hit.distToCenterM < 14.0) {
            streetTreeCount++;
          }
        }
      }
    }
  });

  assert.equal(towerCount, 0, 'Small towns like Oudenaarde must NEVER spawn skyscrapers');
  assert.equal(haussmannCount, 0, 'Small towns like Oudenaarde must NEVER spawn 6-story Haussmann blocks');
  assert.ok(townhouseOrGableCount >= 120, `Small town must be lined with townhouses/gables, got ${townhouseOrGableCount}`);
  assert.ok(maxTownBuildingH <= 14.5, `Small-town buildings should stay 2-4 stories (<= 14.5m), got ${maxTownBuildingH.toFixed(1)}m`);
  assert.ok(
    minTownCenterDistM <= 12.2,
    `Small-town rowhouses must hug the narrow sidewalk closely (min center dist ${minTownCenterDistM.toFixed(2)}m)`
  );
  assert.ok(
    minTownFrontWallDistM >= 5.5,
    `Close-set small-town rowhouse facades must stay safely behind the narrow sidewalk curb (>= 5.5m, got ${minTownFrontWallDistM.toFixed(2)}m)`
  );
  assert.equal(
    streetTreeCount,
    0,
    `Narrow small-town sidewalks must have ZERO street trees outside parks (got ${streetTreeCount})`
  );
  assert.ok(
    parkTreeCount >= 3,
    `Small-town parks must still spawn lush trees (got ${parkTreeCount})`
  );

  // Verify small-town raised concrete sidewalks are narrower than Paris boulevards (~2.25m walk -> outer edge ~6.0m vs ~8.1m)
  const roadMeshes = buildCourseRoadMeshes(spline, townCourse, 'ardennes');
  roadMeshes.rebuildRetainingWalls(
    (x, z) => terrain.sampleTerrainHeight(x, z),
    (x, z) => terrain.sampleUncarvedTerrainHeight(x, z),
    (d) => townOsm.sampleUrbanIntensityAtDistance(d),
    (d) => townOsm.sampleMetroIntensityAtDistance(d)
  );
  let maxTownRaisedCurbDistM = 0;
  let foundTownRaisedCurb = false;
  roadMeshes.root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.name.startsWith('road-verge-')) {
      const posAttr = obj.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < posAttr.count; i++) {
        const vx = posAttr.getX(i);
        const vy = posAttr.getY(i);
        const vz = posAttr.getZ(i);
        const hit = spline.queryNearestRoad(vx, vz);
        if (
          hit &&
          hit.distAlongCourseM >= 300 &&
          hit.distAlongCourseM <= 1200 &&
          hit.distToCenterM >= 4.0 &&
          hit.distToCenterM <= 9.0 &&
          vy > hit.roadY + 0.08
        ) {
          foundTownRaisedCurb = true;
          if (hit.distToCenterM > maxTownRaisedCurbDistM) {
            maxTownRaisedCurbDistM = hit.distToCenterM;
          }
        }
      }
    }
  });
  assert.equal(foundTownRaisedCurb, true, 'Small town streets must still have raised concrete sidewalks');
  assert.ok(
    maxTownRaisedCurbDistM <= 6.8,
    `Small-town sidewalks must be distinctly narrower than Paris boulevards (<= 6.8m from centerline, got ${maxTownRaisedCurbDistM.toFixed(2)}m)`
  );

  scenery.dispose();
  roadMeshes.dispose();
  terrain.dispose();
});

test('Non-city route with explicit tall OSM buildings promotes that district to major-city mid-rises and flat-top towers', async () => {
  const course = loadCourseJson('src/courses/classic-fleche-wallone.route.json');
  const spline = new CourseSpline3D(course);
  const terrain = new Terrain3D();
  const ok = await terrain.buildForCourse(spline, course, 'ardennes', 'gamecube', () => false, {
    satelliteOverlayEnabled: false,
    terrainColorMode: 'vertex',
  });
  assert.equal(ok, true);

  const cellSizeM = 16;
  const cellMasks = new Map<number, number>();
  const tallBuildings: Array<{
    x: number;
    z: number;
    widthM: number;
    depthM: number;
    heightM: number;
    yawRad: number;
    distToRoadM: number;
    hasExplicitHeight?: boolean;
  }> = [];
  const frame = createRoadFrame3D();

  for (let d = 250; d <= 950; d += 30) {
    spline.sampleRoadFrame(d, 0, frame);
    const gxCenter = Math.floor(frame.position.x / cellSizeM);
    const gzCenter = Math.floor(frame.position.z / cellSizeM);
    for (let dz = -5; dz <= 5; dz++) {
      for (let dx = -5; dx <= 5; dx++) {
        cellMasks.set(packMaskCell(gxCenter + dx, gzCenter + dz), MASK_TOWN);
      }
    }
    for (const side of [-1, 1] as const) {
      spline.sampleRoadFrame(d, side * 32, frame);
      tallBuildings.push({
        x: frame.position.x,
        z: frame.position.z,
        widthM: 18,
        depthM: 16,
        heightM: d % 60 === 0 ? 46 : 24,
        yawRad: 0,
        distToRoadM: 32,
        hasExplicitHeight: true,
      });
    }
  }

  const osmWithTallCore = createMaskBackedDataset(
    'openfreemap',
    1,
    14,
    cellSizeM,
    cellMasks,
    tallBuildings,
    course,
    spline
  );

  assert.ok(
    osmWithTallCore.sampleMetroIntensityAtDistance(600) >= 0.55,
    `Explicit tall OSM cluster must promote metroIntensity >= 0.55, got ${osmWithTallCore.sampleMetroIntensityAtDistance(600).toFixed(2)}`
  );

  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline, terrain, osmWithTallCore, course, 'ardennes', 'gamecube', 1);

  let promotedTowers = 0;
  let promotedHaussmann = 0;
  scenery.root.traverse((obj) => {
    if (!(obj instanceof THREE.InstancedMesh)) return;
    if (obj.name.includes('building:tower:wall') || obj.name.includes('building:towerBroad:wall')) {
      promotedTowers += obj.count;
    }
    if (obj.name.includes('building:haussmann:wall')) {
      promotedHaussmann += obj.count;
    }
  });
  assert.ok(promotedTowers >= 6, `Tall OSM core should spawn flat-top skyline towers, got ${promotedTowers}`);
  assert.ok(promotedHaussmann >= 10, `Tall OSM core should spawn city mid-rise streetwall, got ${promotedHaussmann}`);

  scenery.dispose();
  terrain.dispose();
});
