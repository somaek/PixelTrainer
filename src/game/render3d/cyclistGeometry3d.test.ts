/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  BIKE_CRANK_LEN_M,
  BIKE_WHEEL_RADIUS_M,
  buildLoftedProfileGeometry,
  createAeroCranksetGeometry,
  createAeroRoadBikeAccentGeometry,
  createAeroRoadBikeFrameGeometry,
  createConsolidatedBikeGeometry,
  createConsolidatedHeadHelmetGeometry,
  createConsolidatedLowerLegAndSockGeometry,
  createConsolidatedTorsoGeometry,
  createDeepSectionWheelGeometry,
  createSculptedAeroHelmetGeometry,
  createSculptedChestBandGeometry,
  createSculptedForearmGeometry,
  createSculptedHeadAndNeckGeometry,
  createSculptedJerseyBackPatchGeometry,
  createSculptedLowerLegGeometry,
  createSculptedPelvisGeometry,
  createSculptedProSockGeometry,
  createSculptedSockAndShoeGeometry,
  createSculptedSunglassesAndStrapGeometry,
  createSculptedSunglassesFrameGeometry,
  createSculptedSunglassesLensAndStrapGeometry,
  createSculptedThighGeometry,
  createSculptedTorsoGeometry,
  createSculptedUpperArmGeometry,
} from './cyclistGeometry3d.ts';
import {
  JERSEY_ATLAS_CAPACITY,
  JERSEY_ATLAS_UV_SCALE_U,
  JERSEY_ATLAS_UV_SCALE_V,
  JerseyBackAtlas3D,
  computeAtlasTileUVOffset,
} from './jerseyBackAtlas3d.ts';
import { PelotonRenderer3D } from './pelotonRenderer3d.ts';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';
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
    ['sunglassesFrame', createSculptedSunglassesFrameGeometry],
    ['sunglassesLensAndStrap', createSculptedSunglassesLensAndStrapGeometry],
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
  assert.equal(instancedCount, 13, 'expected 13 consolidated InstancedMeshes (<= 14 draw calls for full peloton)');

  // Verify consolidated geometries expose aPartMask and valid flat geometry
  for (const [label, build] of [
    ['consolidatedBike', createConsolidatedBikeGeometry],
    ['consolidatedTorso', createConsolidatedTorsoGeometry],
    ['consolidatedHeadHelmet', createConsolidatedHeadHelmetGeometry],
    ['consolidatedLowerLegAndSock', createConsolidatedLowerLegAndSockGeometry],
  ] as const) {
    const geom = build();
    assertValidFlatGeometry(geom, label);
    const mask = geom.getAttribute('aPartMask');
    assert.ok(mask && mask.count === geom.getAttribute('position').count, `${label} must carry aPartMask`);
    geom.dispose();
  }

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

  // Confirm hidden first-person rider has zeroed matrix on consolidated bikeFrameMesh, cranksetMesh, jerseyBackMesh, and calfMesh
  const bikeFrames = renderer.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
  const cranksets = renderer.root.getObjectByName('peloton-cranksets') as THREE.InstancedMesh;
  const jerseyBacks = renderer.root.getObjectByName('peloton-jersey-backs') as THREE.InstancedMesh;
  const calves = renderer.root.getObjectByName('peloton-calves') as THREE.InstancedMesh;
  const torso = renderer.root.getObjectByName('peloton-torso') as THREE.InstancedMesh;
  const heads = renderer.root.getObjectByName('peloton-head') as THREE.InstancedMesh;
  assert.ok(bikeFrames && bikeFrames.count === 100);
  assert.ok(cranksets && cranksets.count === 100);
  assert.ok(jerseyBacks && jerseyBacks.count === 100);
  assert.ok(calves && calves.count === 200);
  assert.ok(bikeFrames.geometry.getAttribute('aAltColor'), 'consolidated bike must have instanced aAltColor');
  assert.ok(torso.geometry.getAttribute('aAltColor'), 'consolidated torso must have instanced aAltColor');
  assert.ok(heads.geometry.getAttribute('aAltColor'), 'consolidated head/helmet must have instanced aAltColor');
  assert.ok(calves.geometry.getAttribute('aAltColor'), 'consolidated calf/sock must have instanced aAltColor');

  const m0 = new THREE.Matrix4();
  bikeFrames.getMatrixAt(0, m0);
  assert.equal(m0.elements[0], 0, 'hidden first-person rider bikeFrameMesh matrix must be zeroed');
  cranksets.getMatrixAt(0, m0);
  assert.equal(m0.elements[0], 0, 'hidden first-person rider cranksetMesh matrix must be zeroed');
  jerseyBacks.getMatrixAt(0, m0);
  assert.equal(m0.elements[0], 0, 'hidden first-person rider jerseyBackMesh matrix must be zeroed');
  calves.getMatrixAt(0, m0);
  assert.equal(m0.elements[0], 0, 'hidden first-person rider calfMesh matrix must be zeroed');

  const sockGeom = createSculptedProSockGeometry();
  assertValidFlatGeometry(sockGeom, 'proSock');
  sockGeom.dispose();

  const m1 = new THREE.Matrix4();
  bikeFrames.getMatrixAt(1, m1);
  assert.ok(Number.isFinite(m1.elements[12]) && m1.determinant() > 0.01, 'visible rider bikeFrameMesh must be active');
  cranksets.getMatrixAt(1, m1);
  assert.ok(Number.isFinite(m1.elements[12]) && m1.determinant() > 0.01, 'visible rider cranksetMesh must be active');
  jerseyBacks.getMatrixAt(1, m1);
  assert.ok(Number.isFinite(m1.elements[12]) && m1.determinant() > 0.01, 'visible rider jerseyBackMesh must be active');

  // Verify static color buffers do NOT re-upload on unchanged steady frames
  const torsoColVerBefore = torso.instanceColor!.version;
  const torsoAltVerBefore = (torso.geometry.getAttribute('aAltColor') as THREE.InstancedBufferAttribute).version;
  const calfColVerBefore = calves.instanceColor!.version;
  renderer.update(riders, spline, 'r-0', 1 / 60, false, 'r-0', spline.totalDistanceM, [], null, course);
  assert.equal(torso.instanceColor!.version, torsoColVerBefore, 'torso instanceColor must not re-upload on unchanged frame');
  assert.equal(
    (torso.geometry.getAttribute('aAltColor') as THREE.InstancedBufferAttribute).version,
    torsoAltVerBefore,
    'torso aAltColor must not re-upload on unchanged frame'
  );
  assert.equal(calves.instanceColor!.version, calfColVerBefore, 'calf instanceColor must not re-upload on unchanged frame');

  // Verify camera-distance / behind-camera LOD culling zeroes distant/behind riders in chase view
  const farRiders: RiderState[] = [
    { ...riders[1], id: 'near', distance: 650 },
    { ...riders[2], id: 'behind', distance: 600 },
    { ...riders[3], id: 'far', distance: 920 },
  ];
  const camFrame = createRoadFrame3D();
  spline.sampleRoadFrame(645, 0, camFrame);
  renderer.update(farRiders, spline, 'near', 1 / 60, false, null, spline.totalDistanceM, [], null, course, {
    posX: camFrame.position.x,
    posY: camFrame.position.y + 2.4,
    posZ: camFrame.position.z,
    fwdX: camFrame.tangent.x,
    fwdY: camFrame.tangent.y,
    fwdZ: camFrame.tangent.z,
    mode: 'chase',
    active: true,
  });
  const mNear = new THREE.Matrix4();
  const mBehind = new THREE.Matrix4();
  const mFar = new THREE.Matrix4();
  bikeFrames.getMatrixAt(0, mNear);
  bikeFrames.getMatrixAt(1, mBehind);
  bikeFrames.getMatrixAt(2, mFar);
  assert.ok(mNear.determinant() > 0.01, 'near ahead rider must remain visible');
  assert.equal(mBehind.elements[0], 0, 'rider >12m behind chase camera must be culled');
  assert.equal(mFar.elements[0], 0, 'rider >180m ahead of chase camera must be culled');

  // Re-run 100-rider frame so head-anchor assertion below inspects the full bunch
  renderer.update(riders, spline, 'r-0', 1 / 60, false, 'r-0', spline.totalDistanceM, [], null, course);

  // Verify head anchor hugs tightly right above the crouched helmet (~1.40m..1.78m, NOT sky-floating 2.05m)
  const anchors = renderer.getHeadAnchors();
  assert.equal(anchors.count, 100);
  const a1 = anchors.anchors[1];
  assert.ok(
    a1.y >= 1.25 && a1.y <= 1.82,
    `tight helmet-crown head anchor should sit near 1.45-1.72m above flat road (got y=${a1.y.toFixed(3)})`
  );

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

test('createAeroCranksetGeometry spans 180-deg opposed crank length and cleat spindle width cleanly', () => {
  const crank = createAeroCranksetGeometry(BIKE_CRANK_LEN_M);
  assertValidFlatGeometry(crank, 'crankset');
  crank.computeBoundingBox();
  const bb = crank.boundingBox!;
  assert.ok(bb.max.y >= BIKE_CRANK_LEN_M && bb.min.y <= -BIKE_CRANK_LEN_M, 'crank arms must reach ±crankLenM along Y');
  assert.ok(bb.max.x >= 0.115 && bb.min.x <= -0.115, 'crank spindle stubs must reach ±0.115m cleat X');
  crank.dispose();
});

test('createSculptedJerseyBackPatchGeometry faces outward (-Z), reads left-to-right, and sits proud of chest band', () => {
  const patch = createSculptedJerseyBackPatchGeometry();
  const band = createSculptedChestBandGeometry();
  assert.equal(patch.index, null, 'jersey back patch must be non-indexed');
  const pos = patch.getAttribute('position');
  const norm = patch.getAttribute('normal');
  const uv = patch.getAttribute('uv');
  assert.ok(pos && norm && uv && pos.count >= 60);

  let outwardCount = 0;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const nx = norm.getX(i);
    const nz = norm.getZ(i);
    const u = uv.getX(i);
    const v = uv.getY(i);

    assert.ok(u >= -1e-5 && u <= 1 + 1e-5 && v >= -1e-5 && v <= 1 + 1e-5, 'UVs must be in [0, 1]');
    // Outward normal on back patch must point generally toward -Z (away from torso centerline)
    if (nz < -0.25 && nx * x + nz * z > 0) {
      outwardCount++;
    }
    // Left-to-right text check from rear view (-Z): u < 0.25 is rider-left (+X), u > 0.75 is rider-right (-X)
    if (u < 0.05) {
      assert.ok(x > 0.08, `u=0 edge must be on rider-left (+X, screen-left from rear), got x=${x}`);
    }
    if (u > 0.95) {
      assert.ok(x < -0.08, `u=1 edge must be on rider-right (-X, screen-right from rear), got x=${x}`);
    }
  }
  assert.equal(outwardCount, pos.count, 'every jersey-back patch vertex must have outward posterior normal');

  patch.computeBoundingBox();
  band.computeBoundingBox();
  assert.ok(
    patch.boundingBox!.min.z < band.boundingBox!.min.z - 0.002,
    'jersey-back patch must sit cleanly proud behind the chest band with zero Z-fighting'
  );

  patch.dispose();
  band.dispose();
});

test('JerseyBackAtlas3D tile offsets stay strictly within [0,1] without overlap and work headlessly', () => {
  const seen = new Set<string>();
  for (let slot = 0; slot < JERSEY_ATLAS_CAPACITY; slot++) {
    const t = computeAtlasTileUVOffset(slot);
    assert.ok(t.u >= 0 && t.u + JERSEY_ATLAS_UV_SCALE_U <= 1 + 1e-6);
    assert.ok(t.v >= 0 && t.v + JERSEY_ATLAS_UV_SCALE_V <= 1 + 1e-6);
    const key = `${t.u.toFixed(6)},${t.v.toFixed(6)}`;
    assert.equal(seen.has(key), false, `duplicate atlas tile offset at slot ${slot}`);
    seen.add(key);
  }

  const atlas = new JerseyBackAtlas3D();
  const sampleRiders = [
    { id: 'r1', name: 'Tadej Pogacar', bib: 11, team: 'UAE Team Emirates - XRG' },
    { id: 'r2', name: 'Jonas Vingegaard', bib: 21, team: 'Team Visma | Lease a Bike' },
  ] as RiderState[];
  atlas.syncRoster(sampleRiders);
  assert.notEqual(atlas.getTileOffset('r1').slotIndex, atlas.getTileOffset('r2').slotIndex);
  atlas.dispose();
});

test('PelotonRenderer3D scales bike frames, limbs, girths, and first-person eyeHeightM by heightCm/weightKg while keeping 700c wheels fixed', () => {
  const flatCourse: CourseRoute = {
    id: 'test-flat-zero',
    name: 'Test Flat Zero',
    country: 'FR',
    totalDistance: 2000,
    elevationGain: 0,
    points: [
      { dist: 0, ele: 0 },
      { dist: 1000, ele: 0 },
      { dist: 2000, ele: 0 },
    ],
    sectors: [],
    banners: [],
  } as unknown as CourseRoute;

  const renderer = new PelotonRenderer3D(16);
  const spline = new CourseSpline3D(flatCourse);

  const twoRiders: RiderState[] = [
    {
      id: 'climber-162',
      name: 'Wiry Climber',
      teamId: 't1',
      teamName: 'Team 1',
      teamColor: '#eab308',
      isPlayer: true,
      heightCm: 162,
      weightKg: 51,
      phenotype: 'Climber',
      distance: 500,
      speed: 10,
      power: 220,
      criticalPower: 360,
      cadence: 90,
      pedalAngle: 0,
      laneOffset: 0,
      currentGradient: 0,
      posture: 'seated',
    } as unknown as RiderState,
    {
      id: 'rouleur-195',
      name: 'Tall Rouleur',
      teamId: 't2',
      teamName: 'Team 2',
      teamColor: '#2563eb',
      isPlayer: false,
      heightCm: 195,
      weightKg: 85,
      phenotype: 'Sprinter',
      distance: 510,
      speed: 10,
      power: 250,
      criticalPower: 410,
      cadence: 90,
      pedalAngle: 0,
      laneOffset: 0,
      currentGradient: 0,
      posture: 'seated',
    } as unknown as RiderState,
  ];

  // Focus on 162 cm climber first
  renderer.update(twoRiders, spline, 'climber-162', 1 / 60, false, null, spline.totalDistanceM, [], null, flatCourse);
  const eyeClimber = renderer.getCameraRiderTelemetry().eyeHeightM;

  // Focus on 195 cm rouleur next
  renderer.update(twoRiders, spline, 'rouleur-195', 1 / 60, false, null, spline.totalDistanceM, [], null, flatCourse);
  const eyeRouleur = renderer.getCameraRiderTelemetry().eyeHeightM;

  assert.ok(
    eyeRouleur > eyeClimber + 0.14,
    `195 cm rouleur first-person eyeHeightM (${eyeRouleur.toFixed(3)}m) must sit >14 cm higher than 162 cm climber (${eyeClimber.toFixed(3)}m)`
  );

  // Verify head anchors reflect proportional height difference
  const headAnchors = renderer.getHeadAnchors().anchors;
  assert.ok(
    headAnchors[1].y > headAnchors[0].y + 0.16,
    `195 cm rouleur helmet crown (${headAnchors[1].y.toFixed(3)}m) must sit >16 cm above 162 cm climber (${headAnchors[0].y.toFixed(3)}m)`
  );

  // Verify 700c wheel diameter is 100% invariant (scale === 1,1,1) while wheelbase scales with frameReachScale
  const wheels = renderer.root.getObjectByName('peloton-wheel-rims') as THREE.InstancedMesh;
  const bikeFrames = renderer.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
  const torso = renderer.root.getObjectByName('peloton-torso') as THREE.InstancedMesh;
  const thighs = renderer.root.getObjectByName('peloton-thighs') as THREE.InstancedMesh;

  const mat = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();

  const wheelPos: THREE.Vector3[] = [];
  for (let slot = 0; slot < 4; slot++) {
    wheels.getMatrixAt(slot, mat);
    mat.decompose(pos, quat, scale);
    assert.ok(
      Math.abs(scale.x - 1) < 1e-5 && Math.abs(scale.y - 1) < 1e-5 && Math.abs(scale.z - 1) < 1e-5,
      `700c wheel slot ${slot} must have unscaled (1,1,1) radius (got ${scale.x},${scale.y},${scale.z})`
    );
    wheelPos.push(pos.clone());
  }

  // Wheel hub centers sit at exact identical HUB_Y above the crowned tarmac for both 162 cm and 195 cm riders
  assert.ok(
    Math.abs(wheelPos[0].y - wheelPos[2].y) < 1e-3 && Math.abs(wheelPos[1].y - wheelPos[3].y) < 1e-3,
    `700c wheel hub Y must remain constant across rider heights (${wheelPos[0].y.toFixed(4)} vs ${wheelPos[2].y.toFixed(4)})`
  );

  const climberWheelbase = wheelPos[0].distanceTo(wheelPos[1]);
  const rouleurWheelbase = wheelPos[2].distanceTo(wheelPos[3]);
  assert.ok(
    rouleurWheelbase > climberWheelbase + 0.08,
    `60cm rouleur frame wheelbase (${rouleurWheelbase.toFixed(3)}m) must exceed 50cm climber frame (${climberWheelbase.toFixed(3)}m)`
  );

  // Bike frame keeps X tube thickness at 1.0 while scaling Y by frameHeightScale and Z by frameReachScale
  const scaleFrameClimber = new THREE.Vector3();
  const scaleFrameRouleur = new THREE.Vector3();
  bikeFrames.getMatrixAt(0, mat);
  mat.decompose(pos, quat, scaleFrameClimber);
  bikeFrames.getMatrixAt(1, mat);
  mat.decompose(pos, quat, scaleFrameRouleur);
  assert.ok(Math.abs(scaleFrameClimber.x - 1.0) < 1e-5 && Math.abs(scaleFrameRouleur.x - 1.0) < 1e-5);
  assert.ok(scaleFrameRouleur.y > scaleFrameClimber.y + 0.12);
  assert.ok(scaleFrameRouleur.z > scaleFrameClimber.z + 0.08);

  // Torso and thigh cross-sections reflect girthScale / thighGirthScale
  const scaleTorsoClimber = new THREE.Vector3();
  const scaleTorsoRouleur = new THREE.Vector3();
  torso.getMatrixAt(0, mat);
  mat.decompose(pos, quat, scaleTorsoClimber);
  torso.getMatrixAt(1, mat);
  mat.decompose(pos, quat, scaleTorsoRouleur);
  assert.ok(
    scaleTorsoRouleur.x > scaleTorsoClimber.x + 0.08,
    `85 kg rouleur torso girth (${scaleTorsoRouleur.x.toFixed(3)}) must be broader than 51 kg climber (${scaleTorsoClimber.x.toFixed(3)})`
  );
  assert.ok(
    scaleTorsoRouleur.y > scaleTorsoClimber.y + 0.07,
    `195 cm rouleur torso length (${scaleTorsoRouleur.y.toFixed(3)}m) must exceed 162 cm climber (${scaleTorsoClimber.y.toFixed(3)}m)`
  );

  const scaleThighClimber = new THREE.Vector3();
  const scaleThighRouleur = new THREE.Vector3();
  thighs.getMatrixAt(0, mat);
  mat.decompose(pos, quat, scaleThighClimber);
  thighs.getMatrixAt(2, mat);
  mat.decompose(pos, quat, scaleThighRouleur);
  assert.ok(scaleThighRouleur.x > scaleThighClimber.x + 0.08);
  assert.ok(scaleThighRouleur.y > scaleThighClimber.y + 0.06);

  renderer.dispose();
});

test('Tadej-style half-rim shield sunglasses have keyhole nose cutout, tight temples/straps, and helmet-tinted frame mask', () => {
  const frame = createSculptedSunglassesFrameGeometry();
  const lensAndStraps = createSculptedSunglassesLensAndStrapGeometry();
  const consolidated = createConsolidatedHeadHelmetGeometry();

  frame.computeBoundingBox();
  lensAndStraps.computeBoundingBox();
  assert.ok(frame.boundingBox && lensAndStraps.boundingBox);

  // Tight temple & strap bounds so nothing pokes out past the cheeks/helmet
  assert.ok(
    frame.boundingBox.max.x <= 0.088 && frame.boundingBox.min.x >= -0.088,
    `sunglasses frame width must hug temples tightly (got x=[${frame.boundingBox.min.x.toFixed(4)}, ${frame.boundingBox.max.x.toFixed(4)}])`
  );
  assert.ok(
    lensAndStraps.boundingBox.max.x <= 0.088 && lensAndStraps.boundingBox.min.x >= -0.088,
    `shield lens and helmet straps must hug cheeks tightly (got x=[${lensAndStraps.boundingBox.min.x.toFixed(4)}, ${lensAndStraps.boundingBox.max.x.toFixed(4)}])`
  );

  // Keyhole nose-bridge cutout: front lens vertices (z > 0.085) near centerline (|x| < 0.005) must sit above y = 0.012
  // while side shield cheeks (0.025 < |x| < 0.065) drop down below y = -0.015
  const lensPos = lensAndStraps.getAttribute('position');
  let centerLensVerts = 0;
  let cheekLensLowVerts = 0;
  for (let i = 0; i < lensPos.count; i++) {
    const x = lensPos.getX(i);
    const y = lensPos.getY(i);
    const z = lensPos.getZ(i);
    if (z > 0.085) {
      if (Math.abs(x) < 0.005) {
        centerLensVerts++;
        assert.ok(
          y >= 0.012,
          `center keyhole bridge cutout must keep lens bottom above nose (got y=${y.toFixed(4)} at x=${x.toFixed(4)})`
        );
      }
      if (Math.abs(x) > 0.025 && Math.abs(x) < 0.065 && y < -0.015) {
        cheekLensLowVerts++;
      }
    }
  }
  assert.ok(centerLensVerts >= 6, 'expected front shield lens vertices across center brow above keyhole');
  assert.ok(cheekLensLowVerts >= 12, 'expected deep wrap-around shield cheeks extending below nose bridge');

  // Verify consolidated head/helmet routes sunglasses brow/keyhole frame to aPartMask = 1 (helmet tint)
  // and dark shield lens to aPartMask = 2 (untinted raw vertex color)
  const cPos = consolidated.getAttribute('position');
  const cMask = consolidated.getAttribute('aPartMask');
  let frontMask1Verts = 0;
  let frontMask2Verts = 0;
  for (let i = 0; i < cPos.count; i++) {
    const y = cPos.getY(i);
    const z = cPos.getZ(i);
    if (z > 0.095 && y >= -0.025 && y <= 0.055) {
      const m = cMask.getX(i);
      if (Math.abs(m - 1) < 0.01) frontMask1Verts++;
      if (Math.abs(m - 2) < 0.01) frontMask2Verts++;
    }
  }
  assert.ok(frontMask1Verts >= 30, `sunglasses half-rim frame must use aPartMask=1 for helmet color tinting (got ${frontMask1Verts})`);
  assert.ok(frontMask2Verts >= 30, `dark smoke shield lens must use aPartMask=2 untinted raw color (got ${frontMask2Verts})`);

  frame.dispose();
  lensAndStraps.dispose();
  consolidated.dispose();
});

test('PelotonRenderer3D anchors upper-arm shoulder sockets strictly inside the torso deltoid ring across poses', () => {
  const flatCourse: CourseRoute = {
    id: 'test-shoulder-flat',
    name: 'Test Shoulder Flat',
    country: 'FR',
    totalDistance: 2000,
    elevationGain: 0,
    points: [
      { dist: 0, ele: 0 },
      { dist: 1000, ele: 0 },
      { dist: 2000, ele: 0 },
    ],
    sectors: [],
    banners: [],
  } as unknown as CourseRoute;

  const renderer = new PelotonRenderer3D(8);
  const spline = new CourseSpline3D(flatCourse);

  const poses: Array<{ label: string; power: number; posture: 'seated' | 'standing'; gradient: number }> = [
    { label: 'steady', power: 240, posture: 'seated', gradient: 0 },
    { label: 'hardPull', power: 440, posture: 'seated', gradient: 0 },
    { label: 'sprint', power: 920, posture: 'standing', gradient: 0 },
    { label: 'standingClimb', power: 420, posture: 'standing', gradient: 0.08 },
  ];

  const torsoMesh = renderer.root.getObjectByName('peloton-torso') as THREE.InstancedMesh;
  const upperArmMesh = renderer.root.getObjectByName('peloton-upper-arms') as THREE.InstancedMesh;
  const torsoMat = new THREE.Matrix4();
  const invTorsoMat = new THREE.Matrix4();
  const armMat = new THREE.Matrix4();
  const armOriginWorld = new THREE.Vector3();
  const armOriginTorsoLocal = new THREE.Vector3();

  for (const cfg of poses) {
    const rider: RiderState = {
      id: `rider-${cfg.label}`,
      name: `Rider ${cfg.label}`,
      teamId: 't1',
      teamName: 'Team 1',
      teamColor: '#2563eb',
      isPlayer: true,
      heightCm: 178,
      weightKg: 67,
      distance: 500,
      speed: 12,
      power: cfg.power,
      criticalPower: 380,
      cadence: 92,
      pedalAngle: 0.4,
      laneOffset: 0,
      currentGradient: cfg.gradient,
      posture: cfg.posture,
    } as unknown as RiderState;

    // Step enough frames for pose blending to settle
    for (let step = 0; step < 30; step++) {
      renderer.update([rider], spline, rider.id, 1 / 30, false, null, spline.totalDistanceM, [], null, flatCourse);
    }

    torsoMesh.getMatrixAt(0, torsoMat);
    invTorsoMat.copy(torsoMat).invert();

    for (let s = 0; s < 2; s++) {
      upperArmMesh.getMatrixAt(s, armMat);
      armOriginWorld.setFromMatrixPosition(armMat);
      armOriginTorsoLocal.copy(armOriginWorld).applyMatrix4(invTorsoMat);

      // In torso-local coords: deltoid ring sits around ly=0.85, |lx|=0.158 (inside rx=0.184), lz≈-0.022 (never jutting anterior > +0.015)
      assert.ok(
        armOriginTorsoLocal.y >= 0.78 && armOriginTorsoLocal.y <= 0.91,
        `${cfg.label} arm ${s} shoulder ly must sit inside torso deltoid ring (got ${armOriginTorsoLocal.y.toFixed(3)})`
      );
      assert.ok(
        Math.abs(armOriginTorsoLocal.x) >= 0.135 && Math.abs(armOriginTorsoLocal.x) <= 0.175,
        `${cfg.label} arm ${s} shoulder |lx| must nest cleanly inside torso lateral edge (got ${armOriginTorsoLocal.x.toFixed(3)})`
      );
      assert.ok(
        armOriginTorsoLocal.z >= -0.065 && armOriginTorsoLocal.z <= 0.015,
        `${cfg.label} arm ${s} shoulder lz must not protrude anterior to chest/collar (got ${armOriginTorsoLocal.z.toFixed(3)})`
      );
    }
  }

  renderer.dispose();
});

test('PelotonRenderer3D keeps player seated at 85 rpm on steep climbs (no standing/seated flicker) and stands only below 75 rpm', () => {
  const steepClimbCourse: CourseRoute = {
    id: 'steep-climb-85rpm',
    name: 'Steep Climb Test',
    totalDistance: 2000,
    elevationGain: 180,
    points: [
      { dist: 0, ele: 0 },
      { dist: 1000, ele: 90 },
      { dist: 2000, ele: 180 },
    ],
    sectors: [],
    banners: [],
  } as unknown as CourseRoute;

  const renderer = new PelotonRenderer3D(4);
  const spline = new CourseSpline3D(steepClimbCourse);

  const rider: RiderState = {
    id: 'player-climber',
    name: 'Player Climber',
    teamId: 't1',
    teamName: 'Team 1',
    teamColor: '#2563eb',
    isPlayer: true,
    heightCm: 178,
    weightKg: 67,
    distance: 500,
    speed: 4.5,
    power: 320,
    criticalPower: 350,
    cadence: 85,
    pedalAngle: 0.4,
    laneOffset: 0,
    currentGradient: 0.09,
    posture: 'standing',
  } as unknown as RiderState;

  const stateMap = (renderer as unknown as { riderStateMap: Map<string, { activePoseState: string; standingClimbActive: boolean }> }).riderStateMap;

  // 1. Holding ~85 rpm on a 9% climb (even with rider.posture === 'standing') must stay seated for 10 full seconds
  let standingFramesAt85 = 0;
  for (let step = 0; step < 300; step++) {
    rider.cadence = 85 + Math.sin(step * 0.2) * 1.5;
    rider.distance = 500 + step * 0.15;
    renderer.update([rider], spline, rider.id, 1 / 30, false, null, spline.totalDistanceM, [], null, steepClimbCourse);
    const st = stateMap.get(rider.id);
    if (st?.standingClimbActive || st?.activePoseState === 'standingClimb') {
      standingFramesAt85++;
    }
  }
  assert.equal(standingFramesAt85, 0, 'Player holding ~85 rpm on a 9% climb must stay seated without flickering into standingClimb');

  // 2. Dropping cadence to 68 rpm on the 9% climb should smoothly stand out of the saddle
  rider.cadence = 68;
  for (let step = 0; step < 90; step++) {
    rider.distance += 0.12;
    renderer.update([rider], spline, rider.id, 1 / 30, false, null, spline.totalDistanceM, [], null, steepClimbCourse);
  }
  assert.equal(stateMap.get(rider.id)?.activePoseState, 'standingClimb', 'Low-cadence (<75 rpm) steep climbing should enter standingClimb');

  // 3. Raising cadence into hysteresis band (77 rpm) keeps standingClimb stable
  rider.cadence = 77;
  for (let step = 0; step < 60; step++) {
    rider.distance += 0.12;
    renderer.update([rider], spline, rider.id, 1 / 30, false, null, spline.totalDistanceM, [], null, steepClimbCourse);
  }
  assert.equal(stateMap.get(rider.id)?.activePoseState, 'standingClimb', 'Cadence in 75-79 rpm hysteresis band should remain standing without chatter');

  // 4. Spinning back up to 85 rpm sits cleanly back down and stays seated
  rider.cadence = 85;
  for (let step = 0; step < 90; step++) {
    rider.distance += 0.15;
    renderer.update([rider], spline, rider.id, 1 / 30, false, null, spline.totalDistanceM, [], null, steepClimbCourse);
  }
  assert.notEqual(stateMap.get(rider.id)?.activePoseState, 'standingClimb', 'Spinning back up to 85 rpm should return cleanly to seated');
  assert.equal(stateMap.get(rider.id)?.standingClimbActive, false);

  renderer.dispose();
});



