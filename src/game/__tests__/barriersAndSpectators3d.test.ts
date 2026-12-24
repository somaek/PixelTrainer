/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { CourseRoute, GpxTrackPoint } from '../types.ts';
import { CourseSpline3D, createRoadFrame3D } from '../render3d/courseSpline3d.ts';
import { Terrain3D } from '../render3d/terrainMeshBuilder.ts';
import { createFallbackOsmSceneryDataset } from '../render3d/osmLandcover3d.ts';
import {
  SceneryInstancer3D,
  SPECTATOR_WARDROBE_COLORS,
  createOpenBarrierGeometry,
  createRaceBarrierGeometry,
  createSpectatorGeometry,
  resolveCourseBarrierPalette,
} from '../render3d/sceneryInstancer3d.ts';

function makeStraightRaceWithSprint(totalKm = 4.0, sprintKm = 1.8): CourseRoute {
  const lat0 = 50.45; // Paris-Roubaix northern France corridor
  const lon0 = 3.35;
  const metersPerDegLat = 111194.92664455873;
  const stepM = 25;
  const totalM = totalKm * 1000;
  const trackPoints: GpxTrackPoint[] = [];

  for (let d = 0; d <= totalM; d += stepM) {
    trackPoints.push({
      lat: lat0 + d / metersPerDegLat,
      lon: lon0,
      ele: 42,
      cumulativeDistanceMeters: d,
    });
  }

  return {
    id: 'paris-roubaix-chute-test',
    name: 'Classic - Compiègne-Roubaix',
    raceSeriesName: 'Paris-Roubaix',
    startLocation: 'Compiègne',
    finishLocation: 'Roubaix',
    description: 'Northern France cobbled classic',
    theme: 'northern-classics',
    totalDistanceKm: totalKm,
    totalAscentMeters: 20,
    maxGradient: 0.01,
    startCoord: { lat: lat0, lon: lon0 },
    finishCoord: { lat: lat0 + totalM / metersPerDegLat, lon: lon0 },
    gpxTrackPoints: trackPoints,
    banners: [
      {
        id: 'sprint-1',
        type: 'sprint',
        distanceKm: sprintKm,
        name: 'Orchies Sprint',
      },
    ],
    sectors: [
      {
        id: 'sec-1',
        name: 'Cobbles Approach',
        description: 'Cobbled classic sector',
        startKm: 0,
        endKm: totalKm,
        avgGradient: 0.005,
        maxGradient: 0.01,
        roadType: 'cobbles',
      },
    ],
  };
}

test('resolveCourseBarrierPalette returns subtle, muted country palettes', () => {
  const frPal = resolveCourseBarrierPalette(
    { id: 'tdf-1', name: 'Stage 1 - Tour de France', description: 'French stage', startLocation: 'Lille', finishLocation: 'Lille' },
    50.6,
    3.06,
    'french-countryside'
  );
  const bePal = resolveCourseBarrierPalette(
    { id: 'rvv', name: 'Ronde van Vlaanderen', description: 'Flanders monument', startLocation: 'Antwerp', finishLocation: 'Oudenaarde' },
    50.85,
    3.6,
    'northern-classics'
  );
  const itPal = resolveCourseBarrierPalette(
    { id: 'strade', name: 'Strade Bianche', description: 'Tuscan white roads', startLocation: 'Siena', finishLocation: 'Siena' },
    43.32,
    11.33,
    'tuscany'
  );

  assert.notDeepEqual(frPal, bePal);
  assert.notDeepEqual(frPal, itPal);

  const tmp = new THREE.Color();
  const hsl = { h: 0, s: 0, l: 0 };
  for (const hex of [...frPal, ...bePal, ...itPal]) {
    tmp.setHex(hex).getHSL(hsl, THREE.SRGBColorSpace);
    assert.ok(
      hsl.s <= 0.45,
      `Country barrier palette color 0x${hex.toString(16)} should be subtle/desaturated (sat=${hsl.s.toFixed(2)})`
    );
  }
});

test('barrier geometries distinguish open galvanized Sprint/KOM fences from A-frame country banners', () => {
  const openG = createOpenBarrierGeometry();
  const bannerG = createRaceBarrierGeometry();

  const openPos = openG.getAttribute('position') as THREE.BufferAttribute;
  const openCol = openG.getAttribute('color') as THREE.BufferAttribute;
  const openTint = openG.getAttribute('aTintMask') as THREE.BufferAttribute | undefined;
  if (openTint) {
    for (let i = 0; i < openTint.count; i++) {
      assert.equal(openTint.getX(i), 0, 'Open galvanized barrier must not have any banner-tinted vertices');
    }
  }
  assert.ok(openPos.count > 200, 'Open barrier must include frame, A-frame feet, and vertical pickets');

  // Verify A-frame ground pin extends slightly below y=0 and top rail reaches ~1.06m
  let openMinY = Infinity;
  let openMaxY = -Infinity;
  let openMaxAbsX = 0;
  for (let i = 0; i < openPos.count; i++) {
    openMinY = Math.min(openMinY, openPos.getY(i));
    openMaxY = Math.max(openMaxY, openPos.getY(i));
    openMaxAbsX = Math.max(openMaxAbsX, Math.abs(openPos.getX(i)));
  }
  assert.ok(openMinY < -0.05 && openMaxY >= 1.05, 'Open barrier must span ground anchor to ~1.08m rail');
  assert.ok(openMaxAbsX >= 0.2, 'Open barrier must include stable A-frame base feet spread along X');

  // Verify all vertex colors on open barrier are neutral steel/rubber (low saturation)
  const c = new THREE.Color();
  const hsl = { h: 0, s: 0, l: 0 };
  for (let i = 0; i < openCol.count; i++) {
    c.setRGB(openCol.getX(i), openCol.getY(i), openCol.getZ(i)).getHSL(hsl, THREE.SRGBColorSpace);
    assert.ok(hsl.s <= 0.18, `Open barrier metal must stay neutral steel (sat=${hsl.s.toFixed(2)})`);
  }

  // Verify country banner barrier isolates tinting exclusively to recessed scrim (`aTintMask === 1`)
  const bannerTint = bannerG.getAttribute('aTintMask') as THREE.BufferAttribute;
  assert.ok(bannerTint, 'Country banner barrier must expose aTintMask');
  let tintedVerts = 0;
  let untintedVerts = 0;
  for (let i = 0; i < bannerTint.count; i++) {
    if (bannerTint.getX(i) > 0.5) tintedVerts++;
    else untintedVerts++;
  }
  assert.ok(tintedVerts > 0 && untintedVerts > 0, 'Banner must separate tinted panel from galvanized steel frame');

  openG.dispose();
  bannerG.dispose();
});

test('multi-pose spectator geometries orient forward (+Z), isolate jacket tinting, and avoid yellow disc hats', () => {
  const poses = ['stand', 'lean', 'cheerPhone'] as const;
  const col = new THREE.Color();
  const yellowRef = new THREE.Color(0xfef08a);

  for (const pose of poses) {
    const geom = createSpectatorGeometry(pose);
    const pos = geom.getAttribute('position') as THREE.BufferAttribute;
    const tint = geom.getAttribute('aTintMask') as THREE.BufferAttribute;
    const anim = geom.getAttribute('aAnimMask') as THREE.BufferAttribute;
    const colAttr = geom.getAttribute('color') as THREE.BufferAttribute;

    assert.ok(tint, `${pose} spectator must have aTintMask`);
    assert.ok(anim, `${pose} spectator must have aAnimMask`);

    let maxZ = -Infinity;
    let minZ = Infinity;
    let hasTint0 = false;
    let hasTint1 = false;
    let headYellowHits = 0;

    for (let i = 0; i < pos.count; i++) {
      const z = pos.getZ(i);
      const y = pos.getY(i);
      if (z > maxZ) maxZ = z;
      if (z < minZ) minZ = z;
      if (tint.getX(i) < 0.1) hasTint0 = true;
      if (tint.getX(i) > 0.9) hasTint1 = true;

      if (y > 1.38 && Math.abs(pos.getX(i)) < 0.145) {
        assert.equal(tint.getX(i), 0, `${pose} spectator head/hat above y=1.38 must stay untinted`);
        col.setRGB(colAttr.getX(i), colAttr.getY(i), colAttr.getZ(i));
        if (Math.abs(col.r - yellowRef.r) < 0.05 && Math.abs(col.g - yellowRef.g) < 0.05) {
          headYellowHits++;
        }
      }
    }

    assert.ok(hasTint0 && hasTint1, `${pose} must have both jacket and non-jacket parts`);
    assert.equal(headYellowHits, 0, `${pose} must not wear the old bright yellow disc hat`);
    if (pose === 'lean') {
      assert.ok(maxZ >= 0.30, `leaning spectator hands/head must project forward toward +Z barrier (maxZ=${maxZ})`);
    }
    if (pose === 'cheerPhone') {
      assert.ok(maxZ >= 0.28, `phone-filming spectator must hold phone toward +Z road (maxZ=${maxZ})`);
    }

    geom.dispose();
  }

  // Everyday wardrobe should mostly be muted realistic colors
  const hsl = { h: 0, s: 0, l: 0 };
  let mutedCount = 0;
  for (const hex of SPECTATOR_WARDROBE_COLORS) {
    col.setHex(hex).getHSL(hsl, THREE.SRGBColorSpace);
    if (hsl.s <= 0.45) mutedCount++;
  }
  assert.ok(
    mutedCount / SPECTATOR_WARDROBE_COLORS.length >= 0.85,
    'Majority of spectator wardrobe must stay realistic/muted'
  );
});

test('SceneryInstancer3D uses open barriers at Sprint/KOM chutes, country barriers at Start/Finish, and tight clustered crowds', async () => {
  const course = makeStraightRaceWithSprint(4.0, 1.8);
  const spline = new CourseSpline3D(course);
  const terrain = new Terrain3D();
  await terrain.buildForCourse(spline, course, 'northern-classics', undefined, {
    satelliteOverlayEnabled: false,
  });
  const osmData = createFallbackOsmSceneryDataset(spline, terrain, course);

  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline, terrain, osmData, course, 'northern-classics', 1);

  const f = createRoadFrame3D();
  const camPos = new THREE.Vector3();

  // Stream segment 0 (covers Start chute [0..140m] and Sprint chute [1735..1835m]) and segment 1 (Finish [2800..4000m])
  spline.sampleRoadFrame(40, 0, f);
  camPos.set(f.position.x, f.position.y, f.position.z);
  scenery.update(camPos, 0, 0.016, 40);

  spline.sampleRoadFrame(2900, 0, f);
  camPos.set(f.position.x, f.position.y, f.position.z);
  scenery.update(camPos, 1, 0.016, 2900);

  const seg0 = scenery.root.children.find((g) => g.name === 'scenery-seg-0') as THREE.Group | undefined;
  assert.ok(seg0, 'segment 0 must be live');

  const meshes: THREE.InstancedMesh[] = [];
  scenery.root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) meshes.push(obj);
  });

  const openBarrierMeshes = meshes.filter((m) => m.name.endsWith('prop:barrierOpen'));
  const bannerBarrierMeshes = meshes.filter((m) => m.name.endsWith('prop:barrier'));
  const spectatorMeshes = meshes.filter((m) => m.userData?.slotKey?.startsWith('prop:spectator'));

  assert.ok(openBarrierMeshes.length >= 1, 'Sprint chute must emit open galvanized barriers (prop:barrierOpen)');
  assert.ok(bannerBarrierMeshes.length >= 1, 'Start/Finish chutes must emit covered country barriers (prop:barrier)');

  // Confirm open barriers ONLY appear around Sprint chute [1735..1835m]
  const mat = new THREE.Matrix4();
  const roadHit = { distToCenterM: 0, roadY: 0, distAlongCourseM: 0 };
  for (const m of openBarrierMeshes) {
    for (let i = 0; i < m.count; i++) {
      m.getMatrixAt(i, mat);
      const hit = spline.queryNearestRoad(mat.elements[12], mat.elements[14], roadHit);
      assert.ok(hit, 'open barrier must lie near road');
      assert.ok(
        hit.distAlongCourseM >= 1730 && hit.distAlongCourseM <= 1840,
        `open barrier appeared outside Sprint/KOM chute at d=${hit.distAlongCourseM.toFixed(1)}m`
      );
    }
  }

  // Confirm banner barriers ONLY appear in Start [0..140m] and Finish [2800..4060m]
  for (const m of bannerBarrierMeshes) {
    for (let i = 0; i < m.count; i++) {
      m.getMatrixAt(i, mat);
      const hit = spline.queryNearestRoad(mat.elements[12], mat.elements[14], roadHit);
      assert.ok(hit);
      const inStart = hit.distAlongCourseM <= 145;
      const inFinish = hit.distAlongCourseM >= 2795;
      assert.ok(
        inStart || inFinish,
        `covered barrier appeared outside Start/Finish chutes at d=${hit.distAlongCourseM.toFixed(1)}m`
      );
    }
  }

  // Verify multiple spectator poses exist AND spectators hug close behind barriers (<5.25m for front-row majority)
  const poseSlots = new Set(spectatorMeshes.map((m) => m.userData.slotKey));
  assert.ok(poseSlots.has('prop:spectatorLean'), 'chutes must include leaning spectators');
  assert.ok(poseSlots.has('prop:spectatorPhone'), 'chutes must include phone/cheering spectators');
  assert.ok(poseSlots.has('prop:spectator'), 'chutes must include standing spectators');

  let closeFrontCount = 0;
  let totalSpec = 0;
  const specDists: number[] = [];
  for (const m of spectatorMeshes) {
    for (let i = 0; i < m.count; i++) {
      m.getMatrixAt(i, mat);
      const hit = spline.queryNearestRoad(mat.elements[12], mat.elements[14], roadHit);
      if (!hit) continue;
      totalSpec++;
      specDists.push(hit.distAlongCourseM);
      if (hit.distToCenterM >= 4.60 && hit.distToCenterM <= 5.20) {
        closeFrontCount++;
      }
      assert.ok(hit.distToCenterM >= 4.50, `spectator stepped onto tarmac (${hit.distToCenterM.toFixed(2)}m)`);
    }
  }

  assert.ok(totalSpec > 100, 'course chutes must populate a healthy crowd');
  assert.ok(
    closeFrontCount / totalSpec >= 0.55,
    `majority of spectators should hug right behind barriers (close ratio=${(closeFrontCount / totalSpec).toFixed(2)})`
  );

  // Check clustered shoulder-to-shoulder spacing along Start chute (tight < 1.1m neighbor pairs exist)
  specDists.sort((a, b) => a - b);
  let tightPairs = 0;
  for (let i = 1; i < specDists.length; i++) {
    const gap = specDists[i] - specDists[i - 1];
    if (gap > 0.05 && gap < 1.05) tightPairs++;
  }
  assert.ok(tightPairs >= 20, `expected shoulder-to-shoulder clustered fan pockets (tightPairs=${tightPairs})`);

  scenery.dispose();
  terrain.dispose();
});
