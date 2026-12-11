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

  for (const kind of ['haussmann', 'townhouse', 'commercial', 'tower'] as const) {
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
  let towerCount = 0;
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
      towerCount += obj.count;
    }
    if (obj.name.includes('tree:deciduous:foliage')) {
      deciduousTreeCount += obj.count;
    }
    if (obj.name.includes('tree:pine:foliage') || obj.name.includes('tree:snowPine:foliage')) {
      pineTreeCount += obj.count;
    }

    if (obj.name.includes('building:') && obj.name.endsWith(':wall')) {
      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, mat);
        mat.decompose(pos, quat, scale);
        if (obj.name.includes('building:tower:wall') && scale.y > maxTowerHeightM) {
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

  assert.ok(haussmannCount >= 120, `Expected >= 120 Haussmann streetwall buildings, got ${haussmannCount}`);
  assert.ok(towerCount >= 25, `Expected >= 25 distant skyline towers, got ${towerCount}`);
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

  // Verify raised concrete sidewalks appear on Paris road verge chunks
  const roadMeshes = buildCourseRoadMeshes(spline, parisCourse, 'city');
  roadMeshes.rebuildRetainingWalls(
    (x, z) => terrain.sampleTerrainHeight(x, z),
    (x, z) => terrain.sampleUncarvedTerrainHeight(x, z),
    (d) => fallbackOsm.sampleUrbanIntensityAtDistance(d)
  );
  let foundRaisedCurb = false;
  let urbanChunkCount = 0;
  roadMeshes.root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.name.startsWith('road-verge-')) {
      urbanChunkCount++;
      const posAttr = obj.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < Math.min(posAttr.count, 300); i++) {
        const vx = posAttr.getX(i);
        const vy = posAttr.getY(i);
        const vz = posAttr.getZ(i);
        const hit = spline.queryNearestRoad(vx, vz);
        if (hit && hit.distToCenterM >= 4.0 && hit.distToCenterM <= 7.5 && vy > hit.roadY + 0.08) {
          foundRaisedCurb = true;
          break;
        }
      }
    }
  });
  assert.ok(urbanChunkCount > 0, 'Road verge chunks should exist');
  assert.equal(foundRaisedCurb, true, 'Urban Paris verge chunks must form raised +0.14m concrete sidewalks');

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
    if (obj instanceof THREE.InstancedMesh && obj.name.includes('building:tower:wall')) {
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
