/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import type { CourseRoute, GpxTrackPoint } from '../types.ts';
import {
  CourseSpline3D,
  createRoadFrame3D,
  createSwitchbackSideSample3D,
} from '../render3d/courseSpline3d.ts';
import {
  ROAD_HALF_WIDTH_METERS,
  ROAD_SURFACE_ELEV_M,
  buildCourseRoadMeshes,
  createRetainingWallTexture,
} from '../render3d/roadMeshBuilder.ts';
import { Terrain3D } from '../render3d/terrainMeshBuilder.ts';
import { createFallbackOsmSceneryDataset } from '../render3d/osmLandcover3d.ts';
import { RoadsideClutter3D } from '../render3d/roadsideClutter3d.ts';
import { SceneryInstancer3D } from '../render3d/sceneryInstancer3d.ts';

/**
 * Builds a synthetic steep climbing alpine switchback course:
 *   - Leg 1 (lower): runs straight north (+northM = 0 -> 240m) at eastM = 0m, climbing 1000m -> 1004m
 *   - Hairpin turn: smooth 180° semicircular bend of diameter 14.0m (radius 7.0m), climbing 1004m -> 1011m
 *   - Leg 2 (upper): runs straight south (+northM = 240 -> 0m) at eastM = 14.0m, climbing 1011m -> 1020m
 *
 * In the middle of the parallel legs (northM = 120m):
 *   - Horizontal center-to-center spacing = 14.0m (edge-to-edge gap = 6.5m)
 *   - Vertical separation ≈ 13m (well above the 9m / 1.4m stacked-switchback threshold)
 *   - Going south on Leg 2 (upper), local `right` points WEST (-X) directly toward Leg 1 (lower)!
 *   - Going north on Leg 1 (lower), local `right` points EAST (+X) directly toward Leg 2 (upper)!
 */
function createSyntheticSwitchbackCourse(id = 'test-alpine-switchback'): {
  course: CourseRoute;
  lowerMidDistM: number;
  upperMidDistM: number;
} {
  const lat0 = 45.09;
  const lon0 = 6.07;
  const metersPerDegLat = 111194.92664455873;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);

  const pts: Array<{ eastM: number; northM: number; ele: number }> = [];

  // Leg 1: lower road going north at eastM = 0
  const legLen = 240;
  const legStep = 5;
  for (let n = 0; n <= legLen; n += legStep) {
    const frac = n / legLen;
    pts.push({
      eastM: 0,
      northM: n,
      ele: 1000 + frac * 4.0,
    });
  }

  // Smooth 180° hairpin arc centered at (eastM = 7.0, northM = 240), radius = 7.0m
  const arcSteps = 14;
  for (let k = 1; k < arcSteps; k++) {
    const theta = Math.PI - (k / arcSteps) * Math.PI; // PI -> 0
    const eastM = 7.0 + Math.cos(theta) * 7.0;
    const northM = legLen + Math.sin(theta) * 7.0;
    const frac = k / arcSteps;
    pts.push({
      eastM,
      northM,
      ele: 1004.0 + frac * 7.0,
    });
  }

  // Leg 2: upper road going south at eastM = 14.0m
  for (let n = legLen; n >= 0; n -= legStep) {
    const frac = (legLen - n) / legLen;
    pts.push({
      eastM: 14.0,
      northM: n,
      ele: 1011.0 + frac * 9.0,
    });
  }

  // Compute exact cumulative distances & build GpxTrackPoints
  const trackPoints: GpxTrackPoint[] = [];
  let cumDist = 0;
  let lowerMidDistM = 0;
  let upperMidDistM = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) {
      cumDist += Math.hypot(pts[i].eastM - pts[i - 1].eastM, pts[i].northM - pts[i - 1].northM);
    }
    if (pts[i].eastM === 0 && pts[i].northM === 120) {
      lowerMidDistM = cumDist;
    }
    if (pts[i].eastM === 14.0 && pts[i].northM === 120) {
      upperMidDistM = cumDist;
    }
    trackPoints.push({
      lat: lat0 + pts[i].northM / metersPerDegLat,
      lon: lon0 + pts[i].eastM / (metersPerDegLat * cosLat),
      ele: pts[i].ele,
      cumulativeDistanceMeters: cumDist,
    });
  }

  const totalKm = cumDist / 1000;
  const course: CourseRoute = {
    id,
    name: 'Synthetic Alpine Switchback',
    description: 'Steep parallel stacked hairpin test route',
    totalDistanceKm: totalKm,
    totalAscentMeters: 20,
    maxGradient: 0.14,
    theme: 'alpine',
    sectors: [
      {
        id: 'climb-1',
        name: 'Switchback Ramp',
        startKm: 0,
        endKm: totalKm,
        description: '',
        avgGradient: 0.08,
        maxGradient: 0.14,
        terrainStyle: 'steady',
        roadType: 'tarmac',
      },
    ],
    gpxTrackPoints: trackPoints,
  };

  return { course, lowerMidDistM, upperMidDistM };
}

/**
 * Builds a straight non-switchback route for verifying cliffside DEM retaining walls.
 */
function createStraightClimbCourse(): CourseRoute {
  const lat0 = 45.1;
  const lon0 = 6.1;
  const metersPerDegLat = 111194.92664455873;
  const trackPoints: GpxTrackPoint[] = [];
  for (let i = 0; i <= 40; i++) {
    const d = i * 10; // 400m straight north
    trackPoints.push({
      lat: lat0 + d / metersPerDegLat,
      lon: lon0,
      ele: 1200 + d * 0.06,
      cumulativeDistanceMeters: d,
    });
  }
  return {
    id: 'test-cliffside-cutout',
    name: 'Cliffside Cutout Road',
    description: '',
    totalDistanceKm: 0.4,
    totalAscentMeters: 24,
    maxGradient: 0.06,
    theme: 'alpine',
    sectors: [
      {
        id: 's1',
        name: 'Cliff',
        startKm: 0,
        endKm: 0.4,
        description: '',
        avgGradient: 0.06,
        maxGradient: 0.06,
        terrainStyle: 'steady',
        roadType: 'tarmac',
      },
    ],
    gpxTrackPoints: trackPoints,
  };
}

test('CourseSpline3D detects stacked switchbacks, pads walls ±10m, and queries lowest road leg', () => {
  const { course, lowerMidDistM, upperMidDistM } = createSyntheticSwitchbackCourse();
  const spline = new CourseSpline3D(course);

  const lowerFrame = createRoadFrame3D();
  const upperFrame = createRoadFrame3D();
  spline.sampleRoadFrame(lowerMidDistM, 0, lowerFrame);
  spline.sampleRoadFrame(upperMidDistM, 0, upperFrame);

  // Confirm synthetic geometry: ~14m horizontal separation, >9m vertical separation
  const horizGap = Math.hypot(
    upperFrame.position.x - lowerFrame.position.x,
    upperFrame.position.z - lowerFrame.position.z
  );
  const vertGap = upperFrame.position.y - lowerFrame.position.y;
  assert.ok(horizGap > 12.5 && horizGap < 15.5, `Expected ~14m horiz separation, got ${horizGap.toFixed(2)}m`);
  assert.ok(vertGap > 9.0, `Expected >9m vertical separation, got ${vertGap.toFixed(2)}m`);

  // On upper leg going south, inner side toward lower leg is RIGHT (+1)
  const upperInner = createSwitchbackSideSample3D();
  const upperOuter = createSwitchbackSideSample3D();
  spline.sampleSwitchbackSideAtDistance(upperMidDistM, 1, upperInner);
  spline.sampleSwitchbackSideAtDistance(upperMidDistM, -1, upperOuter);

  assert.equal(upperInner.hasRetainingWall, true, 'Upper leg inner side must activate retaining wall');
  assert.equal(upperInner.hasUpperRoad, false, 'Upper leg should not report an upper road on lower side');
  assert.ok(Number.isFinite(upperInner.lowerRoadY), 'Upper leg inner side must record lowerRoadY');
  // detectStackedSwitchbacks records the lowest nearby road leg within 28m horizontally (so downhill segments along Leg 1 can be slightly lower than lowerMid)
  assert.ok(
    upperInner.lowerRoadY <= lowerFrame.position.y + 0.5 &&
      upperInner.lowerRoadY >= lowerFrame.position.y - 3.5,
    `Expected lowerRoadY anchored near/below ${lowerFrame.position.y.toFixed(2)}, got ${upperInner.lowerRoadY.toFixed(2)}`
  );
  assert.ok(
    upperInner.clearanceM > 5.0 && upperInner.clearanceM < 8.5,
    `Expected edge-to-edge clearance ~6.5m, got ${upperInner.clearanceM.toFixed(2)}m`
  );

  // Outer side of upper leg has open hillside
  assert.equal(upperOuter.hasRetainingWall, false);
  assert.equal(upperOuter.clearanceM, Infinity);
  assert.ok(Number.isNaN(upperOuter.lowerRoadY));

  // On lower leg going north, inner side toward upper leg is RIGHT (+1)
  const lowerInner = createSwitchbackSideSample3D();
  spline.sampleSwitchbackSideAtDistance(lowerMidDistM, 1, lowerInner);
  assert.equal(lowerInner.hasUpperRoad, true, 'Lower leg inner side must detect upper stacked road');
  assert.equal(lowerInner.hasRetainingWall, false, 'Lower leg should not build a retaining wall toward upper road');
  assert.ok(
    lowerInner.clearanceM > 5.0 && lowerInner.clearanceM < 8.5,
    `Expected lower leg clearance ~6.5m, got ${lowerInner.clearanceM.toFixed(2)}m`
  );

  // Verify ±10m padding extends wall cleanly past the end of Leg 2 (upper leg south end at dist = totalDistanceM)
  const paddedSample = createSwitchbackSideSample3D();
  spline.sampleSwitchbackSideAtDistance(spline.totalDistanceM + 5.0, 1, paddedSample);
  assert.equal(
    paddedSample.hasRetainingWall,
    true,
    'Retaining wall should extend across ±10m spline pad into the hillside'
  );

  // Verify queryLowestCarveRoad returns the LOWER road even when probing closer to the upper leg
  const probeX = lowerFrame.position.x + (upperFrame.position.x - lowerFrame.position.x) * 0.72;
  const probeZ = lowerFrame.position.z + (upperFrame.position.z - lowerFrame.position.z) * 0.72;
  const nearest = spline.queryNearestRoad(probeX, probeZ);
  const lowest = spline.queryLowestCarveRoad(probeX, probeZ, 24.0);
  assert.ok(nearest && lowest, 'Both nearest and lowest queries must hit');
  assert.ok(nearest.roadY > upperFrame.position.y - 1.5, 'Nearest road at 72% point should be upper leg');
  assert.ok(
    lowest.roadY < lowerFrame.position.y + 1.5,
    `queryLowestCarveRoad must return lower leg Y (~${lowerFrame.position.y.toFixed(2)}), got ${lowest.roadY.toFixed(2)}`
  );

  // Verify drop-zone detector flags the gap between upper and lower legs
  const midGapX = 0.5 * (lowerFrame.position.x + upperFrame.position.x);
  const midGapZ = 0.5 * (lowerFrame.position.z + upperFrame.position.z);
  assert.equal(
    spline.isPointInSwitchbackDropZone(midGapX, midGapZ),
    true,
    'Midpoint between stacked switchback legs must be flagged as a drop zone'
  );
});

test('buildCourseRoadMeshes clips upper verge <= 0.5m and extrudes closed battered retaining walls with FrontSide outward normals', () => {
  const { course, lowerMidDistM, upperMidDistM } = createSyntheticSwitchbackCourse('test-wall-mesh');
  const spline = new CourseSpline3D(course);
  const built = buildCourseRoadMeshes(spline, course);

  const lowerFrame = createRoadFrame3D();
  const upperFrame = createRoadFrame3D();
  spline.sampleRoadFrame(lowerMidDistM, 0, lowerFrame);
  spline.sampleRoadFrame(upperMidDistM, 0, upperFrame);

  try {
    // 1. Verify retaining wall chunk was created with fog: true and FrontSide
    assert.ok(built.retainingWallChunkCount >= 1, 'Expected at least 1 retaining wall chunk');
    const wallGroup = built.root.getObjectByName('road-retaining-walls');
    assert.ok(wallGroup, 'Expected road-retaining-walls group in built road root');
    assert.ok(wallGroup.children.length >= 1, 'Expected at least 1 retaining wall mesh');

    const wallMesh = wallGroup.children[0] as THREE.Mesh;
    const wallMat = wallMesh.material as THREE.MeshLambertMaterial;
    assert.equal(wallMat.fog, true, 'Retaining wall material must have fog: true');
    assert.equal(wallMat.side, THREE.FrontSide, 'Retaining wall material must use THREE.FrontSide');
    assert.ok(wallMat.map, 'Retaining wall material must bind procedural masonry texture');

    // Also verify exported createRetainingWallTexture produces valid repeat texture
    const standaloneTex = createRetainingWallTexture();
    assert.equal(standaloneTex.wrapS, THREE.RepeatWrapping);
    assert.equal(standaloneTex.wrapT, THREE.RepeatWrapping);
    standaloneTex.dispose();

    const wallGeom = wallMesh.geometry;
    const posAttr = wallGeom.getAttribute('position') as THREE.BufferAttribute;
    const normAttr = wallGeom.getAttribute('normal') as THREE.BufferAttribute;
    const uvAttr = wallGeom.getAttribute('uv') as THREE.BufferAttribute;
    const idxAttr = wallGeom.getIndex();
    assert.ok(posAttr.count > 0 && idxAttr && idxAttr.count > 0, 'Retaining wall geometry must have indexed triangles');

    // Inspect wall vertices in the middle of the parallel switchback (|z - upperFrame.position.z| <= 40m)
    let minWallY = Infinity;
    let maxWallY = -Infinity;
    let minDistToLowerEdge = Infinity;
    let checkedOuterFaceVerts = 0;
    let outerFaceMatches = 0;
    let checkedInnerFaceVerts = 0;
    let innerFaceMatches = 0;
    let checkedCapVerts = 0;

    // Local outward perpendicular direction of the upper leg pointing toward the lower leg
    const dirToLowerX = upperFrame.right.x;
    const dirToLowerZ = upperFrame.right.z;

    for (let i = 0; i < posAttr.count; i++) {
      const vx = posAttr.getX(i);
      const vy = posAttr.getY(i);
      const vz = posAttr.getZ(i);
      const u = uvAttr.getX(i);
      const v = uvAttr.getY(i);
      assert.ok(Number.isFinite(u) && Number.isFinite(v), 'Wall UVs must be finite world-meter coordinates');

      if (Math.abs(vz - upperFrame.position.z) <= 40.0) {
        if (vy < minWallY) minWallY = vy;
        if (vy > maxWallY) maxWallY = vy;

        // Distance from this wall vertex to lower road's inner tarmac edge (lowerCenter + 3.75m toward upper)
        const distFromLowerCenter = Math.abs(vx - lowerFrame.position.x);
        const gapToLowerTarmacEdge = distFromLowerCenter - ROAD_HALF_WIDTH_METERS;
        if (gapToLowerTarmacEdge < minDistToLowerEdge) {
          minDistToLowerEdge = gapToLowerTarmacEdge;
        }

        const nx = normAttr.getX(i);
        const ny = normAttr.getY(i);
        const nz = normAttr.getZ(i);
        const towardLowerM =
          (vx - upperFrame.position.x) * dirToLowerX + (vz - upperFrame.position.z) * dirToLowerZ;
        const dotOut = nx * dirToLowerX + nz * dirToLowerZ;

        if (ny > 0.9) {
          checkedCapVerts++;
        } else if (towardLowerM >= ROAD_HALF_WIDTH_METERS + 0.55) {
          // Outer parapet face & battered retaining wall face (P2/P3/P4 >= 4.33m from upper centerline)
          checkedOuterFaceVerts++;
          if (dotOut > 0.7) outerFaceMatches++;
        } else if (towardLowerM <= ROAD_HALF_WIDTH_METERS + 0.25) {
          // Inner parapet face (P0/P1 at 3.95m from upper centerline) faces back toward upper road (-dirToLower)
          checkedInnerFaceVerts++;
          if (dotOut < -0.7) innerFaceMatches++;
        }
      }
    }

    // Wall bottom must anchor strictly below lowerRoadY - 3.0m (zero sky leakage)
    assert.ok(
      minWallY <= lowerFrame.position.y - 3.0,
      `Wall bottom (${minWallY.toFixed(2)}m) must extend below lowerRoadY - 3.0m (${(lowerFrame.position.y - 3.0).toFixed(2)}m)`
    );
    // Wall parapet cap must rise above upperRoadY + 0.45m
    assert.ok(
      maxWallY >= upperFrame.position.y + 0.45,
      `Wall top parapet (${maxWallY.toFixed(2)}m) must rise above upperRoadY + 0.45m (${(upperFrame.position.y + 0.45).toFixed(2)}m)`
    );
    // Wall base batter must stop >= 0.55m short of the lower road's tarmac edge
    assert.ok(
      minDistToLowerEdge >= 0.55,
      `Wall base encroached within 0.55m of lower road edge (min gap: ${minDistToLowerEdge.toFixed(2)}m)`
    );
    // Outward normals on outer wall face, inner parapet face, and top cap must all be strictly outward FrontSide
    assert.ok(checkedOuterFaceVerts > 0 && checkedInnerFaceVerts > 0 && checkedCapVerts > 0);
    assert.equal(
      outerFaceMatches,
      checkedOuterFaceVerts,
      `All outer retaining wall face normals must point outward toward lower road (${outerFaceMatches}/${checkedOuterFaceVerts})`
    );
    assert.equal(
      innerFaceMatches,
      checkedInnerFaceVerts,
      `All inner parapet face normals must point inward toward upper road (${innerFaceMatches}/${checkedInnerFaceVerts})`
    );

    // 2. Verify upper road verge apron is clipped <= 0.5m outside 3.75m tarmac (NEVER overhangs lower road)
    const vergeGroup = built.root.getObjectByName('road-verge-apron');
    assert.ok(vergeGroup && vergeGroup.children.length >= 1, 'Expected road-verge-apron chunk');
    let overhangingVerts = 0;
    for (const child of vergeGroup.children) {
      const vMesh = child as THREE.Mesh;
      const vPos = vMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < vPos.count; i++) {
        const vx = vPos.getX(i);
        const vy = vPos.getY(i);
        const vz = vPos.getZ(i);
        // Look at upper-leg verge vertices (high elevation near upperFrame.position.y) in the middle span
        if (Math.abs(vz - upperFrame.position.z) <= 40.0 && vy > upperFrame.position.y - 4.0) {
          // Lateral displacement from upper leg centerline toward lower leg (+dirToLower)
          const towardLower =
            (vx - upperFrame.position.x) * dirToLowerX + (vz - upperFrame.position.z) * dirToLowerZ;
          if (towardLower > ROAD_HALF_WIDTH_METERS + 0.5) {
            overhangingVerts++;
          }
        }
      }
    }
    assert.equal(
      overhangingVerts,
      0,
      `Upper switchback verge apron must be clipped <= 0.5m outside tarmac (found ${overhangingVerts} overhanging vertices)`
    );
  } finally {
    built.dispose();
  }
});

test('rebuildRetainingWalls activates cliffside cut-out retaining walls when terrain drops > 1.8m beneath shoulder', () => {
  const course = createStraightClimbCourse();
  const spline = new CourseSpline3D(course);
  const built = buildCourseRoadMeshes(spline, course);

  try {
    // Straight non-switchback road with no DEM sampler yet has 0 retaining wall chunks
    assert.equal(built.retainingWallChunkCount, 0);

    // Provide a terrain sampler with a steep 5m cliff drop on the right (+X) side between 120m and 240m
    built.rebuildRetainingWalls((x, z) => {
      // Road goes north along -Z (z from 0 to -400)
      if (x > 3.0 && z <= -120 && z >= -240) {
        return -10.0; // > 1.8m below roadY
      }
      return 100.0; // solid hillside everywhere else
    });

    assert.ok(
      built.retainingWallChunkCount >= 1,
      'Cliffside terrain drop > 1.8m under ±4.4m shoulder must activate retaining wall chunk'
    );
    const wallGroup = built.root.getObjectByName('road-retaining-walls');
    assert.ok(wallGroup && wallGroup.children.length >= 1);
  } finally {
    built.dispose();
  }
});

test('Terrain3D clamps stacked switchback carving strictly to the lowest nearby road leg', async () => {
  const { course, lowerMidDistM, upperMidDistM } = createSyntheticSwitchbackCourse('test-terrain-carve');
  const spline = new CourseSpline3D(course);
  const terrain = new Terrain3D();

  try {
    // Build terrain cleanly with satellite overlay disabled
    const ok = await terrain.buildForCourse(spline, course, 'alpine', undefined, {
      satelliteOverlayEnabled: false,
    });
    assert.equal(ok, true);

    const lowerFrame = createRoadFrame3D();
    const upperFrame = createRoadFrame3D();
    spline.sampleRoadFrame(lowerMidDistM, 0, lowerFrame);
    spline.sampleRoadFrame(upperMidDistM, 0, upperFrame);

    // Sample terrain across the lower road asphalt width (±3.75m) along the parallel switchback span
    let maxPokeAboveLowerRoad = -Infinity;
    for (let d = lowerMidDistM - 60; d <= lowerMidDistM + 60; d += 10) {
      spline.sampleRoadFrame(d, 0, lowerFrame);
      for (const lat of [-3.5, 0, 3.5]) {
        const px = lowerFrame.position.x + lowerFrame.right.x * lat;
        const pz = lowerFrame.position.z + lowerFrame.right.z * lat;
        const ty = terrain.sampleTerrainHeight(px, pz);
        const diff = ty - lowerFrame.position.y;
        if (diff > maxPokeAboveLowerRoad) {
          maxPokeAboveLowerRoad = diff;
        }
      }
    }

    assert.ok(
      maxPokeAboveLowerRoad <= -0.4,
      `Carved terrain under lower switchback asphalt must stay strictly below lower roadY (max diff: ${maxPokeAboveLowerRoad.toFixed(2)}m)`
    );
  } finally {
    terrain.dispose();
  }
});

test('RoadsideClutter3D and SceneryInstancer3D suppress trees, bushes, grass, and fences in the between-leg drop zone', async () => {
  const { course, lowerMidDistM, upperMidDistM } = createSyntheticSwitchbackCourse('test-clutter-suppress');
  const spline = new CourseSpline3D(course);
  const terrain = new Terrain3D();
  const clutter = new RoadsideClutter3D();
  const scenery = new SceneryInstancer3D();

  try {
    await terrain.buildForCourse(spline, course, 'alpine', undefined, {
      satelliteOverlayEnabled: false,
    });
    const osm = createFallbackOsmSceneryDataset(spline, terrain, course);

    clutter.configureForCourse(spline, terrain, osm, course, 'alpine');
    clutter.update(upperMidDistM, 0);
    clutter.update(lowerMidDistM, 0);

    scenery.buildForCourse(spline, terrain, osm, course, 'alpine', 1);
    scenery.update(new THREE.Vector3(0, 20, -120), 0, 0.016, upperMidDistM);

    const lowerFrame = createRoadFrame3D();
    const upperFrame = createRoadFrame3D();
    spline.sampleRoadFrame(lowerMidDistM, 0, lowerFrame);
    spline.sampleRoadFrame(upperMidDistM, 0, upperFrame);

    // Parallel switchback corridor bounds in world XZ:
    // Leg 1 is at x ≈ 0, Leg 2 is at x ≈ 14; between-leg drop zone is x ∈ [4.2, 9.8], z ∈ [-190, -50]
    const minDropX = Math.min(lowerFrame.position.x, upperFrame.position.x) + ROAD_HALF_WIDTH_METERS + 0.5;
    const maxDropX = Math.max(lowerFrame.position.x, upperFrame.position.x) - ROAD_HALF_WIDTH_METERS - 0.5;
    const minDropZ = Math.min(lowerFrame.position.z, upperFrame.position.z) - 55;
    const maxDropZ = Math.max(lowerFrame.position.z, upperFrame.position.z) + 55;

    const tmpMat = new THREE.Matrix4();
    const tmpPos = new THREE.Vector3();
    const tmpQuat = new THREE.Quaternion();
    const tmpScale = new THREE.Vector3();

    let clutterDropZoneViolations = 0;
    clutter.root.traverse((obj) => {
      if (!(obj instanceof THREE.InstancedMesh)) return;
      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, tmpMat);
        tmpMat.decompose(tmpPos, tmpQuat, tmpScale);
        if (tmpScale.lengthSq() < 1e-4) continue; // hidden/inactive slot
        if (
          tmpPos.x >= minDropX &&
          tmpPos.x <= maxDropX &&
          tmpPos.z >= minDropZ &&
          tmpPos.z <= maxDropZ
        ) {
          clutterDropZoneViolations++;
        }
      }
    });

    assert.equal(
      clutterDropZoneViolations,
      0,
      `RoadsideClutter3D must spawn ZERO trees/bushes/grass/rocks/fences/guardrails in the between-leg drop zone (found ${clutterDropZoneViolations})`
    );

    let sceneryDropZoneTreeOrBuildingViolations = 0;
    scenery.root.traverse((obj) => {
      if (!(obj instanceof THREE.InstancedMesh)) return;
      // Spectators seated behind upper parapet at ±4.4m are allowed; trees & buildings must NOT be in drop zone
      if (obj.name.includes('spectator')) return;
      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, tmpMat);
        tmpMat.decompose(tmpPos, tmpQuat, tmpScale);
        if (tmpScale.lengthSq() < 1e-4) continue;
        if (
          tmpPos.x >= minDropX &&
          tmpPos.x <= maxDropX &&
          tmpPos.z >= minDropZ &&
          tmpPos.z <= maxDropZ
        ) {
          sceneryDropZoneTreeOrBuildingViolations++;
        }
      }
    });

    assert.equal(
      sceneryDropZoneTreeOrBuildingViolations,
      0,
      `SceneryInstancer3D must spawn ZERO trees/buildings/props inside the between-leg drop zone (found ${sceneryDropZoneTreeOrBuildingViolations})`
    );
  } finally {
    clutter.dispose();
    scenery.dispose();
    terrain.dispose();
  }
});

test('Flat plains road triggers ZERO false cliffside retaining walls despite carved road trench', async () => {
  const lat0 = 48.85;
  const lon0 = 2.35;
  const metersPerDegLat = 111194.92664455873;
  const trackPoints: GpxTrackPoint[] = [];
  for (let i = 0; i <= 80; i++) {
    const d = i * 10; // 800m flat straight north
    trackPoints.push({
      lat: lat0 + d / metersPerDegLat,
      lon: lon0,
      ele: 100.0,
      cumulativeDistanceMeters: d,
    });
  }
  const flatCourse: CourseRoute = {
    id: 'test-flat-plains',
    name: 'Flat Plains Boulevard',
    description: '',
    totalDistanceKm: 0.8,
    totalAscentMeters: 0,
    maxGradient: 0,
    theme: 'france',
    sectors: [
      {
        id: 'flat-1',
        name: 'Plains',
        startKm: 0,
        endKm: 0.8,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
        roadType: 'tarmac',
      },
    ],
    gpxTrackPoints: trackPoints,
  };

  const spline = new CourseSpline3D(flatCourse);
  const terrain = new Terrain3D();
  const built = buildCourseRoadMeshes(spline, flatCourse);

  try {
    await terrain.buildForCourse(spline, flatCourse, 'france', undefined, {
      satelliteOverlayEnabled: false,
    });

    built.rebuildRetainingWalls(
      (x, z) => terrain.sampleTerrainHeight(x, z),
      (x, z) => terrain.sampleUncarvedTerrainHeight(x, z)
    );

    assert.equal(
      built.retainingWallChunkCount,
      0,
      `Flat plains road must produce ZERO retaining wall chunks (got ${built.retainingWallChunkCount})`
    );
  } finally {
    built.dispose();
    terrain.dispose();
  }
});

test('Real Alpe d Huez switchbacks (12.2 km to go) have continuous retaining walls and zero floating verge shelves', async () => {
  const rawJson = readFileSync(
    new URL('../../courses/stage-9-tour-de-france-alpe-d-huez.route.json', import.meta.url),
    'utf8'
  );
  const parsed = JSON.parse(rawJson) as { route: CourseRoute };
  const course = parsed.route;

  const spline = new CourseSpline3D(course);
  const terrain = new Terrain3D();
  const built = buildCourseRoadMeshes(spline, course);

  try {
    const ok = await terrain.buildForCourse(spline, course, 'alpine', undefined, {
      satelliteOverlayEnabled: false,
    });
    assert.equal(ok, true);

    built.rebuildRetainingWalls(
      (x, z) => terrain.sampleTerrainHeight(x, z),
      (x, z) => terrain.sampleUncarvedTerrainHeight(x, z)
    );

    assert.ok(
      built.retainingWallChunkCount >= 1,
      'Alpe d Huez must generate retaining wall chunks across its switchbacks'
    );

    // 1. Verify continuous switchback retaining walls around 12.2 km to go (d ≈ 2440..2740m)
    const sb = createSwitchbackSideSample3D();
    let leftWallHits = 0;
    let leftTotal = 0;
    for (let d = 2440; d <= 2560; d += 10) {
      leftTotal++;
      spline.sampleSwitchbackSideAtDistance(d, -1, sb);
      if (sb.hasRetainingWall) leftWallHits++;
    }
    assert.equal(
      leftWallHits,
      leftTotal,
      `Expected continuous left retaining wall across d=2440..2560m (${leftWallHits}/${leftTotal})`
    );

    let rightWallHits = 0;
    let rightTotal = 0;
    for (let d = 2600; d <= 2740; d += 10) {
      rightTotal++;
      spline.sampleSwitchbackSideAtDistance(d, 1, sb);
      if (sb.hasRetainingWall) rightWallHits++;
    }
    assert.equal(
      rightWallHits,
      rightTotal,
      `Expected continuous right retaining wall across d=2600..2740m (${rightWallHits}/${rightTotal})`
    );

    // 2. Audit verge apron geometry around d = 2260..2840m: outer verge edge vertices must drape to terrain (zero floating shelves!)
    const frame = createRoadFrame3D();
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let d = 2260; d <= 2840; d += 10) {
      spline.sampleRoadFrame(d, 0, frame);
      if (frame.position.x < minX) minX = frame.position.x;
      if (frame.position.x > maxX) maxX = frame.position.x;
      if (frame.position.z < minZ) minZ = frame.position.z;
      if (frame.position.z > maxZ) maxZ = frame.position.z;
    }

    const vergeGroup = built.root.getObjectByName('road-verge-apron');
    assert.ok(vergeGroup && vergeGroup.children.length >= 1);

    let checkedOuterVergeVerts = 0;
    let floatingVergeVerts = 0;
    let maxFloatGapM = -Infinity;
    for (const child of vergeGroup.children) {
      const vMesh = child as THREE.Mesh;
      const vPos = vMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const vIdx = vMesh.geometry.getIndex();
      const seenVerts = new Set<number>();
      const checkVert = (i: number): void => {
        if (seenVerts.has(i)) return;
        seenVerts.add(i);
        const vx = vPos.getX(i);
        const vy = vPos.getY(i);
        const vz = vPos.getZ(i);
        if (vx < minX - 20 || vx > maxX + 20 || vz < minZ - 20 || vz > maxZ + 20) return;
        const hit = spline.queryNearestRoad(vx, vz);
        if (!hit || hit.distAlongCourseM < 2260 || hit.distAlongCourseM > 2840) return;
        // Outer embankment edge (>10.5m) must tuck into visible carved terrain;
        // mid embankment (6..10.5m, over the <=13m omitted carve hole) must stay on/below uncarved mountainside.
        if (hit.distToCenterM > 10.5) {
          checkedOuterVergeVerts++;
          const terrY = terrain.sampleTerrainHeight(vx, vz);
          const floatGap = vy - terrY;
          if (floatGap > maxFloatGapM) maxFloatGapM = floatGap;
          if (floatGap > 0.5) {
            floatingVergeVerts++;
          }
        } else if (hit.distToCenterM > 6.0) {
          checkedOuterVergeVerts++;
          const uncarvedY = terrain.sampleUncarvedTerrainHeight(vx, vz);
          const floatGap = vy - uncarvedY;
          if (floatGap > maxFloatGapM) maxFloatGapM = floatGap;
          if (floatGap > 1.5) {
            floatingVergeVerts++;
          }
        }
      };
      if (vIdx) {
        for (let t = 0; t < vIdx.count; t++) {
          checkVert(vIdx.getX(t));
        }
      } else {
        for (let i = 0; i < vPos.count; i++) {
          checkVert(i);
        }
      }
    }

    assert.ok(checkedOuterVergeVerts > 50, `Expected >50 outer verge vertices in audit window, got ${checkedOuterVergeVerts}`);
    assert.equal(
      floatingVergeVerts,
      0,
      `Found ${floatingVergeVerts}/${checkedOuterVergeVerts} embankment vertices floating above terrain on Alpe d Huez (max gap: ${maxFloatGapM.toFixed(2)}m)`
    );

    // 3. Verify zero deep self-carve pit along the outer (right) curve of the 11.9 km hairpin (d = 2800..2940m)
    let worstOuterShoulderPitM = 0;
    let worstVisibleOuterCarveDropM = 0;
    for (let d = 2800; d <= 2940; d += 10) {
      spline.sampleRoadFrame(d, 0, frame);
      const rx5 = frame.position.x + frame.right.x * 5.0;
      const rz5 = frame.position.z + frame.right.z * 5.0;
      const carvedY5 = terrain.sampleTerrainHeight(rx5, rz5);
      const shoulderPit = frame.position.y - carvedY5;
      if (shoulderPit > worstOuterShoulderPitM) worstOuterShoulderPitM = shoulderPit;

      if (d >= 2820) {
        const rx16 = frame.position.x + frame.right.x * 16.0;
        const rz16 = frame.position.z + frame.right.z * 16.0;
        const carvedY16 = terrain.sampleTerrainHeight(rx16, rz16);
        const uncarvedY16 = terrain.sampleUncarvedTerrainHeight(rx16, rz16);
        const visibleCarveDrop = Math.min(frame.position.y, uncarvedY16) - carvedY16;
        if (visibleCarveDrop > worstVisibleOuterCarveDropM) {
          worstVisibleOuterCarveDropM = visibleCarveDrop;
        }
      }
    }
    assert.ok(
      worstOuterShoulderPitM <= 3.0,
      `Outer hairpin shoulder (d=2800..2940m) must not carve a deep pit (worst depth: ${worstOuterShoulderPitM.toFixed(2)}m)`
    );
    assert.ok(
      worstVisibleOuterCarveDropM <= 2.5,
      `Visible outer hairpin hillside (16m right, d=2820..2940m) must not carve a pit (worst drop: ${worstVisibleOuterCarveDropM.toFixed(2)}m)`
    );
  } finally {
    built.dispose();
    terrain.dispose();
  }
});

test('Real Alpe d Huez terrain mesh has zero triangles overlapping road tarmac across all 21 switchbacks', async () => {
  const rawJson = readFileSync(
    new URL('../../courses/stage-9-tour-de-france-alpe-d-huez.route.json', import.meta.url),
    'utf8'
  );
  const parsed = JSON.parse(rawJson) as { route: CourseRoute };
  const course = parsed.route;
  const spline = new CourseSpline3D(course);
  const terrain = new Terrain3D();

  try {
    const ok = await terrain.buildForCourse(spline, course, 'alpine', undefined, {
      satelliteOverlayEnabled: false,
    });
    assert.equal(ok, true);

    const nearMeshes: THREE.Mesh[] = [];
    terrain.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.name.startsWith('terrain-near-')) {
        nearMeshes.push(obj);
      }
    });
    assert.ok(nearMeshes.length > 0);

    const ray = new THREE.Raycaster();
    const down = new THREE.Vector3(0, -1, 0);
    const origin = new THREE.Vector3();
    const frame = createRoadFrame3D();
    const hitsAbove: Array<{ distM: number; toGoKm: number; latM: number; diffM: number; mesh: string }> = [];

    for (let d = 0; d <= spline.totalDistanceM; d += 4) {
      for (const lat of [-4.2, -3.0, -1.5, 0, 1.5, 3.0, 4.2]) {
        spline.sampleRoadFrame(d, lat, frame);
        const tarmacY = frame.position.y + ROAD_SURFACE_ELEV_M;
        origin.set(frame.position.x, tarmacY + 250, frame.position.z);
        ray.set(origin, down);
        const hits = ray.intersectObjects(nearMeshes, false);
        if (hits.length > 0 && hits[0].point.y > tarmacY - 0.08) {
          hitsAbove.push({
            distM: d,
            toGoKm: Number(((spline.totalDistanceM - d) / 1000).toFixed(2)),
            latM: lat,
            diffM: Number((hits[0].point.y - tarmacY).toFixed(2)),
            mesh: hits[0].object.name,
          });
        }
      }
    }

    assert.equal(
      hitsAbove.length,
      0,
      `Found ${hitsAbove.length} terrain ray hits above tarmac on Alpe d Huez: ${JSON.stringify(hitsAbove.slice(0, 8))}`
    );
  } finally {
    terrain.dispose();
  }
});


