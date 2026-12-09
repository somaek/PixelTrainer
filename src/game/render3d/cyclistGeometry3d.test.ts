/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  BIKE_WHEEL_RADIUS_M,
  buildLoftedProfileGeometry,
  createAeroRoadBikeAccentGeometry,
  createAeroRoadBikeFrameGeometry,
  createDeepSectionWheelGeometry,
  createSculptedAeroHelmetGeometry,
  createSculptedChestBandGeometry,
  createSculptedForearmGeometry,
  createSculptedHeadAndNeckGeometry,
  createSculptedLowerLegGeometry,
  createSculptedPelvisGeometry,
  createSculptedSockAndShoeGeometry,
  createSculptedSunglassesAndStrapGeometry,
  createSculptedThighGeometry,
  createSculptedTorsoGeometry,
  createSculptedUpperArmGeometry,
} from './cyclistGeometry3d.ts';
import { PelotonRenderer3D } from './pelotonRenderer3d.ts';
import { CourseSpline3D } from './courseSpline3d.ts';
import type { CourseRoute, RiderState } from '../types.ts';

function makeTestCourse(): CourseRoute {
  return {
    id: 'test-flat',
    name: 'Test Flat',
    country: 'FR',
    totalDistance: 5000,
    elevationGain: 0,
    points: [
      { dist: 0, ele: 100 },
      { dist: 2500, ele: 110 },
      { dist: 5000, ele: 100 },
    ],
    sectors: [],
    banners: [],
  } as unknown as CourseRoute;
}

function assertValidFlatGeometry(geom: THREE.BufferGeometry, label: string): number {
  assert.equal(geom.index, null, `${label} must be non-indexed for crisp flat normals`);
  const pos = geom.getAttribute('position');
  const norm = geom.getAttribute('normal');
  const col = geom.getAttribute('color');
  assert.ok(pos && pos.count >= 12 && pos.count % 3 === 0, `${label} must have valid triangle vertices`);
  assert.ok(norm && norm.count === pos.count, `${label} must have matching normals`);
  assert.ok(col && col.count === pos.count, `${label} must have matching vertex colors`);

  for (let i = 0; i < pos.count; i++) {
    assert.ok(
      Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)) && Number.isFinite(pos.getZ(i)),
      `${label} vertex ${i} position must be finite`
    );
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    const nLen = Math.hypot(nx, ny, nz);
    assert.ok(nLen > 0.95 && nLen < 1.05, `${label} vertex ${i} normal must be unit length (got ${nLen})`);
    assert.ok(
      col.getX(i) >= 0 && col.getX(i) <= 1 && col.getY(i) >= 0 && col.getY(i) <= 1 && col.getZ(i) >= 0 && col.getZ(i) <= 1,
      `${label} vertex ${i} color must be in [0, 1]`
    );
  }
  return pos.count / 3;
}

test('all sculpted cyclist anatomy & aero road bike geometries are valid flat-shaded meshes', () => {
  const builders: Array<[string, () => THREE.BufferGeometry]> = [
    ['pelvis', createSculptedPelvisGeometry],
    ['torso', createSculptedTorsoGeometry],
    ['chestBand', createSculptedChestBandGeometry],
    ['upperArm', createSculptedUpperArmGeometry],
    ['forearm', createSculptedForearmGeometry],
    ['thigh', createSculptedThighGeometry],
    ['lowerLeg', createSculptedLowerLegGeometry],
    ['sockAndShoe', createSculptedSockAndShoeGeometry],
    ['headAndNeck', createSculptedHeadAndNeckGeometry],
    ['sunglassesAndStrap', createSculptedSunglassesAndStrapGeometry],
    ['aeroHelmet', createSculptedAeroHelmetGeometry],
    ['bikeFrame', createAeroRoadBikeFrameGeometry],
    ['bikeAccent', createAeroRoadBikeAccentGeometry],
    ['deepSectionWheel', createDeepSectionWheelGeometry],
  ];

  for (const [name, build] of builders) {
    const geom = build();
    const tris = assertValidFlatGeometry(geom, name);
    assert.ok(tris >= 20 && tris <= 900, `${name} triangle count should be lean low-poly (got ${tris})`);
    geom.dispose();
  }
});

test('waist seam prevents coplanar torso-pelvis Z-fighting and limb caps overlap joints cleanly', () => {
  const pelvis = createSculptedPelvisGeometry();
  const torso = createSculptedTorsoGeometry();
  const chestBand = createSculptedChestBandGeometry();
  pelvis.computeBoundingBox();
  torso.computeBoundingBox();
  chestBand.computeBoundingBox();

  assert.ok(pelvis.boundingBox && torso.boundingBox && chestBand.boundingBox);
  // Pelvis top cap (y = 0.070m) sits right at torso waist hem (0.138 * 0.495 ≈ 0.068m)
  assert.ok(pelvis.boundingBox.max.y <= 0.072, 'pelvis must terminate cleanly near waist');
  assert.ok(torso.boundingBox.min.y >= 0.13, 'torso must start cleanly above pelvis core');
  // Chest band wraps cleanly outside torso silhouette
  assert.ok(
    chestBand.boundingBox.max.x > torso.boundingBox.max.x - 0.002,
    'chest band must sit outside mid-torso width'
  );

  // Overlapping joint caps extend strictly below y = 0 to prevent elbow/knee/shoulder/hip gaps
  const limbs = [
    createSculptedUpperArmGeometry(),
    createSculptedForearmGeometry(),
    createSculptedThighGeometry(),
    createSculptedLowerLegGeometry(),
  ];
  for (const g of limbs) {
    g.computeBoundingBox();
    assert.ok(g.boundingBox!.min.y <= -0.08, 'sculpted limb must include overlapping proximal joint cap');
    g.dispose();
  }

  pelvis.dispose();
  torso.dispose();
  chestBand.dispose();
});

test('deep-section wheel has exact 0.350m tire radius and outward-facing crown normals', () => {
  const wheel = createDeepSectionWheelGeometry();
  const pos = wheel.getAttribute('position');
  const norm = wheel.getAttribute('normal');

  let maxRadius = 0;
  let outwardCrownChecks = 0;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const r = Math.hypot(y, z);
    if (r > maxRadius) maxRadius = r;
    if (r > 0.345) {
      // Radial dot product with vertex normal must be positive (outward)
      const dot = (y * norm.getY(i) + z * norm.getZ(i)) / r;
      assert.ok(dot > 0.25, `outer tire crown normal must face outward (got dot=${dot.toFixed(3)})`);
      outwardCrownChecks++;
    }
  }

  assert.ok(
    Math.abs(maxRadius - BIKE_WHEEL_RADIUS_M) < 0.001,
    `wheel outer tire radius must match ${BIKE_WHEEL_RADIUS_M}m (got ${maxRadius.toFixed(4)}m)`
  );
  assert.ok(outwardCrownChecks >= 16, 'expected outward crown normal checks across full wheel circumference');
  wheel.dispose();
});

test('ribbed aero helmet combines bright tintable ribs with recessed dark vent channels and outward crown normals', () => {
  const helmet = createSculptedAeroHelmetGeometry();
  const head = createSculptedHeadAndNeckGeometry();
  helmet.computeBoundingBox();
  head.computeBoundingBox();

  const col = helmet.getAttribute('color');
  const pos = helmet.getAttribute('position');
  const norm = helmet.getAttribute('normal');
  let brightVerts = 0;
  let darkVentVerts = 0;
  let topCrownUpward = 0;
  let topCrownDownward = 0;
  for (let i = 0; i < col.count; i++) {
    const lum = (col.getX(i) + col.getY(i) + col.getZ(i)) / 3;
    if (lum > 0.88) brightVerts++;
    if (lum < 0.2) darkVentVerts++;
    if (pos.getY(i) > 0.11) {
      if (norm.getY(i) > 0.25) topCrownUpward++;
      if (norm.getY(i) < -0.25) topCrownDownward++;
    }
  }
  assert.ok(brightVerts > 60, 'helmet must have bright neutral ribs for team helmet color tinting');
  assert.ok(darkVentVerts > 30, 'helmet must have dark recessed vent channels');
  assert.ok(
    topCrownUpward >= 30 && topCrownDownward === 0,
    `helmet upper crown must have outward upward normals (up=${topCrownUpward}, down=${topCrownDownward})`
  );
  assert.ok(
    helmet.boundingBox!.max.y > head.boundingBox!.max.y + 0.03,
    'helmet crown must fully clear the head cranium without scalp poke-through'
  );
  assert.ok(
    helmet.boundingBox!.max.x > head.boundingBox!.max.x + 0.01,
    'helmet sides must wrap cleanly outside the head temples'
  );
  helmet.dispose();
  head.dispose();
});

test('PelotonRenderer3D keeps 100% InstancedMesh architecture, preserves flatShading, and updates 100 riders smoothly', () => {
  const course = makeTestCourse();
  const renderer = new PelotonRenderer3D(120);
  const spline = new CourseSpline3D(course);

  // Verify 100% InstancedMesh + single player highlight ring (no SkinnedMesh / nested Groups)
  let instancedCount = 0;
  renderer.root.traverse((obj) => {
    assert.equal((obj as THREE.SkinnedMesh).isSkinnedMesh, undefined, 'must never use SkinnedMesh');
    if ((obj as THREE.InstancedMesh).isInstancedMesh) {
      instancedCount++;
      const mat = (obj as THREE.InstancedMesh).material as THREE.MeshLambertMaterial;
      if (mat.isMeshLambertMaterial) {
        assert.equal(mat.flatShading, true, `${obj.name} Lambert material must have flatShading enabled`);
      }
    }
  });
  assert.equal(instancedCount, 16, 'expected 16 InstancedMeshes (including team bikeAccentMesh)');

  // Switching to gamecube preset must keep flatShading: true on sculpted cyclist & bike materials
  renderer.setStylePreset('gamecube', 4);
  renderer.root.traverse((obj) => {
    if ((obj as THREE.InstancedMesh).isInstancedMesh) {
      const mat = (obj as THREE.InstancedMesh).material as THREE.MeshLambertMaterial;
      if (mat.isMeshLambertMaterial) {
        assert.equal(mat.flatShading, true, `${obj.name} must keep flatShading: true in gamecube preset`);
      }
    }
  });

  // Smoke-test 100-rider peloton update + first-person self-hide
  const riders: RiderState[] = Array.from({ length: 100 }, (_, idx) => ({
    id: `r-${idx}`,
    name: `Rider ${idx}`,
    teamId: `team-${idx % 12}`,
    teamName: `Team ${idx % 12}`,
    teamColor: '#eab308',
    accentColor: '#1e293b',
    helmetColor: '#f8fafc',
    skinTone: '#e5b592',
    isPlayer: idx === 0,
    isTeammate: idx < 5,
    distance: 600 + idx * 1.4,
    speed: 12.2,
    power: 320 + (idx % 5) * 45,
    criticalPower: 380,
    cadence: 92,
    pedalAngle: idx * 0.4,
    laneOffset: ((idx % 5) - 2) * 0.35,
    currentGradient: 0.01,
    posture: 'seated',
    wPrime: 20000,
    maxWPrime: 22000,
    glycogen: 95,
    heartRate: 148,
    draftBenefit: 0.25,
    hasFinished: false,
  } as unknown as RiderState));

  renderer.update(riders, spline, 'r-0', 1 / 60, false, 'r-0', spline.totalDistanceM, [], null, course);

  // Confirm hidden first-person rider has zeroed matrix on bikeAccentMesh too
  const bikeAccent = renderer.root.getObjectByName('peloton-bike-accents') as THREE.InstancedMesh;
  assert.ok(bikeAccent && bikeAccent.count === 100);
  const m0 = new THREE.Matrix4();
  bikeAccent.getMatrixAt(0, m0);
  assert.equal(m0.elements[0], 0, 'hidden first-person rider bikeAccentMesh matrix must be zeroed');

  const m1 = new THREE.Matrix4();
  bikeAccent.getMatrixAt(1, m1);
  assert.ok(Number.isFinite(m1.elements[12]) && Math.abs(m1.elements[0]) > 0.1, 'visible rider bikeAccentMesh must be active');

  // Also test buildLoftedProfileGeometry directly with custom rings
  const custom = buildLoftedProfileGeometry(
    [
      { y: 0, rx: 0.1, rz: 0.08, color: 0xffffff },
      { y: 0.5, rx: 0.14, rz: 0.11, oz: -0.02, color: 0xdddddd },
      { y: 1.0, rx: 0.09, rz: 0.08, color: 0xffffff },
    ],
    8
  );
  assertValidFlatGeometry(custom, 'buildLoftedProfileGeometry');
  custom.dispose();

  renderer.dispose();
});
