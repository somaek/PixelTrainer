/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  BIKE_CRANK_LEN_M,
  BIKE_SHOE_BALL_Z_M,
  BIKE_SHOE_SOLE_DROP_Y_M,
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
  createWheelSpokeBlurDiscGeometry,
} from './cyclistGeometry3d.ts';
import {
  JERSEY_ATLAS_CAPACITY,
  JERSEY_ATLAS_UV_SCALE_U,
  JERSEY_ATLAS_UV_SCALE_V,
  JerseyBackAtlas3D,
  computeAtlasTileUVOffset,
} from './jerseyBackAtlas3d.ts';
import {
  ARM_IK_POLE_X,
  ARM_IK_POLE_Y,
  ARM_IK_POLE_Z,
  BIKE_GROUND_CLEARANCE_Y_M,
  CORNER_DROPS_HAND_Y,
  CORNER_DROPS_HAND_Z,
  CORNER_HIP_SHIFT_MAX_M,
  CORNER_TUCK_ENTER_LEAN_RAD,
  CORNER_TUCK_EXIT_LEAN_RAD,
  LEG_IK_MAX_REACH_RATIO,
  MAX_CORNER_LEAN_RAD,
  PLAYER_RING_SURFACE_OFFSET_M,
  PelotonRenderer3D,
  SHADOW_SURFACE_OFFSET_M,
  computeArmPlaneNormal,
  computeArmSegmentQuaternion,
  computeDynamicAnklingRad,
  computeLimbSegmentQuaternion,
  computePhysicsTargetLeanRad,
  computeWheelSpokeBlurFactor,
  composeForkSteerPivotMatrix,
  composeFrontWheelWorldMatrix,
  composeRearWheelWorldMatrix,
  orientLimbSegment,
  resolveCorneringDetailScales,
  resolveRiderAnimationDetailLevel,
  solveArmTwoBoneIK,
  solveLegTwoBoneIK,
  stepCornerCrankAngle,
  wrapShortestAngleDelta,
} from './pelotonRenderer3d.ts';
import {
  CourseSpline3D,
  createRoadFrame3D,
  createTurnCurvatureSample3D,
} from './courseSpline3d.ts';
import type { CourseRoute, GpxTrackPoint, RiderState } from '../types.ts';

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
    ['wheelSpokeBlurDisc', createWheelSpokeBlurDiscGeometry],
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
  assert.equal(
    instancedCount,
    15,
    'expected 15 consolidated InstancedMeshes (14 peloton + 1 tire contact shadow draw call)'
  );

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

  // Sculpted cyclist & bike materials keep flatShading: true
  renderer.root.traverse((obj) => {
    if ((obj as THREE.InstancedMesh).isInstancedMesh) {
      const mat = (obj as THREE.InstancedMesh).material as THREE.MeshLambertMaterial;
      if (mat.isMeshLambertMaterial) {
        assert.equal(mat.flatShading, true, `${obj.name} must keep flatShading: true`);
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
    lane3dM: ((idx % 5) - 2) * 0.77,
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

  // Confirm hidden first-person rider is omitted cleanly via dense packing (99 visible riders in slots [0..98])
  const bikeFrames = renderer.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
  const cranksets = renderer.root.getObjectByName('peloton-cranksets') as THREE.InstancedMesh;
  const jerseyBacks = renderer.root.getObjectByName('peloton-jersey-backs') as THREE.InstancedMesh;
  const calves = renderer.root.getObjectByName('peloton-calves') as THREE.InstancedMesh;
  const torso = renderer.root.getObjectByName('peloton-torso') as THREE.InstancedMesh;
  const heads = renderer.root.getObjectByName('peloton-head') as THREE.InstancedMesh;
  const wheelSpokes = renderer.root.getObjectByName('peloton-wheel-spokes') as THREE.InstancedMesh;
  assert.ok(bikeFrames && bikeFrames.count === 99, `expected 99 packed bikes (got ${bikeFrames?.count})`);
  assert.ok(cranksets && cranksets.count === 99);
  assert.ok(jerseyBacks && jerseyBacks.count === 99);
  assert.ok(calves && calves.count === 198);
  assert.ok(wheelSpokes && wheelSpokes.count === 198);
  assert.ok(bikeFrames.geometry.getAttribute('aAltColor'), 'consolidated bike must have instanced aAltColor');
  assert.ok(torso.geometry.getAttribute('aAltColor'), 'consolidated torso must have instanced aAltColor');
  assert.ok(heads.geometry.getAttribute('aAltColor'), 'consolidated head/helmet must have instanced aAltColor');
  assert.ok(calves.geometry.getAttribute('aAltColor'), 'consolidated calf/sock must have instanced aAltColor');

  const sockGeom = createSculptedProSockGeometry();
  assertValidFlatGeometry(sockGeom, 'proSock');
  sockGeom.dispose();

  // Packed slot 0 now corresponds to the first visible rider (r-1) with a valid non-zero matrix
  const m0 = new THREE.Matrix4();
  bikeFrames.getMatrixAt(0, m0);
  assert.ok(Number.isFinite(m0.elements[12]) && m0.determinant() > 0.01, 'first packed visible rider bikeFrameMesh must be active');
  cranksets.getMatrixAt(0, m0);
  assert.ok(Number.isFinite(m0.elements[12]) && m0.determinant() > 0.01, 'first packed visible rider cranksetMesh must be active');
  jerseyBacks.getMatrixAt(0, m0);
  assert.ok(Number.isFinite(m0.elements[12]) && m0.determinant() > 0.01, 'first packed visible rider jerseyBackMesh must be active');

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

  // Verify camera-distance / behind-camera LOD culling omits distant/behind riders via dense packing in chase view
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
  assert.equal(bikeFrames.count, 1, 'behind and >180m riders must be culled cleanly from packed count');
  bikeFrames.getMatrixAt(0, mNear);
  assert.ok(mNear.determinant() > 0.01, 'near ahead rider must remain densely packed at slot 0');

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
      lane3dM: 0,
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
      lane3dM: 0,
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
      lane3dM: 0,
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
    lane3dM: 0,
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

function makeFlatZeroCourse(): CourseRoute {
  return {
    id: 'test-flat-zero-pro',
    name: 'Test Flat Zero Pro',
    country: 'BE',
    totalDistance: 4000,
    elevationGain: 0,
    points: [
      { dist: 0, ele: 0 },
      { dist: 2000, ele: 0 },
      { dist: 4000, ele: 0 },
    ],
    sectors: [],
    banners: [],
  } as unknown as CourseRoute;
}

function makeProTestRider(overrides: Partial<RiderState> = {}): RiderState {
  return {
    id: 'pro-rider',
    name: 'Pro Rider',
    teamId: 't1',
    teamName: 'Pro Team',
    teamColor: '#eab308',
    accentColor: '#1e293b',
    helmetColor: '#f8fafc',
    skinTone: '#e5b592',
    isPlayer: true,
    heightCm: 178,
    weightKg: 67,
    distance: 600,
    speed: 12.0,
    power: 260,
    criticalPower: 380,
    cadence: 90,
    pedalAngle: 0,
    lane3dM: 0,
    currentGradient: 0,
    posture: 'hoods',
    draftBenefit: 0,
    ...overrides,
  } as unknown as RiderState;
}

test('WorldTour bike fit produces saddle-to-bar drop, low torso pitch, tucked helmet, and ~90deg horizontal forearms', () => {
  const bikeGeom = createAeroRoadBikeFrameGeometry();
  const pos = bikeGeom.getAttribute('position');
  let saddleMaxY = -Infinity;
  let crossbarMinY = Infinity;
  let crossbarMaxY = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (y > 0.99 && z >= -0.32 && z <= -0.08 && Math.abs(x) <= 0.08) {
      if (y > saddleMaxY) saddleMaxY = y;
    }
    if (z >= 0.46 && z <= 0.505 && y >= 0.85 && y <= 0.92 && Math.abs(x) <= 0.16) {
      if (y < crossbarMinY) crossbarMinY = y;
      if (y > crossbarMaxY) crossbarMaxY = y;
    }
  }
  const saddleToBarDropM = saddleMaxY - 0.5 * (crossbarMinY + crossbarMaxY);
  assert.ok(
    saddleMaxY >= 1.045 && saddleToBarDropM >= 0.13,
    `WorldTour saddle (${saddleMaxY.toFixed(3)}m) must sit >=13cm above bar crossbar (drop=${(saddleToBarDropM * 100).toFixed(1)}cm)`
  );
  bikeGeom.dispose();

  const course = makeFlatZeroCourse();
  const spline = new CourseSpline3D(course);
  const renderer = new PelotonRenderer3D(8);

  const bikeFrames = renderer.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
  const torsoMesh = renderer.root.getObjectByName('peloton-torso') as THREE.InstancedMesh;
  const upperArmMesh = renderer.root.getObjectByName('peloton-upper-arms') as THREE.InstancedMesh;
  const forearmMesh = renderer.root.getObjectByName('peloton-forearms') as THREE.InstancedMesh;

  const bikeMat = new THREE.Matrix4();
  const invBikeMat = new THREE.Matrix4();
  const torsoMat = new THREE.Matrix4();
  const armMat = new THREE.Matrix4();
  const forearmMat = new THREE.Matrix4();
  const localMat = new THREE.Matrix4();
  const vecA = new THREE.Vector3();
  const vecB = new THREE.Vector3();
  const vecC = new THREE.Vector3();
  const scaleTmp = new THREE.Vector3();
  const quatTmp = new THREE.Quaternion();

  const measureState = (rider: RiderState) => {
    renderer.resetState();
    for (let step = 0; step < 90; step++) {
      rider.distance += 0.3;
      renderer.update([rider], spline, rider.id, 1 / 30, false, null, spline.totalDistanceM, [], null, course);
    }
    bikeFrames.getMatrixAt(0, bikeMat);
    invBikeMat.copy(bikeMat).invert();

    torsoMesh.getMatrixAt(0, torsoMat);
    localMat.multiplyMatrices(invBikeMat, torsoMat);
    localMat.decompose(vecA, quatTmp, scaleTmp);
    vecB.set(0, 1, 0).applyQuaternion(quatTmp).normalize();
    const torsoPitchDeg = (Math.atan2(vecB.y, vecB.z) * 180) / Math.PI;

    upperArmMesh.getMatrixAt(0, armMat);
    localMat.multiplyMatrices(invBikeMat, armMat);
    localMat.decompose(vecA, quatTmp, scaleTmp);
    const upperArmVec = new THREE.Vector3(0, 1, 0).applyQuaternion(quatTmp).multiplyScalar(scaleTmp.y);

    forearmMesh.getMatrixAt(0, forearmMat);
    localMat.multiplyMatrices(invBikeMat, forearmMat);
    localMat.decompose(vecC, quatTmp, scaleTmp);
    const forearmVec = new THREE.Vector3(0, 1, 0).applyQuaternion(quatTmp).multiplyScalar(scaleTmp.y);

    const upperBackToElbow = upperArmVec.clone().negate().normalize();
    const forearmNorm = forearmVec.clone().normalize();
    const elbowInteriorDeg = (Math.acos(Math.max(-1, Math.min(1, upperBackToElbow.dot(forearmNorm)))) * 180) / Math.PI;
    const forearmPitchDeg = (Math.atan2(forearmNorm.y, forearmNorm.z) * 180) / Math.PI;
    const helmetCrownY = renderer.getHeadAnchors().anchors[0].y;

    return { torsoPitchDeg, elbowInteriorDeg, forearmPitchDeg, helmetCrownY };
  };

  // 1. Default steady cruising: 18-25° torso pitch, ~85-95° elbow bend, horizontal forearms
  const steadyStats = measureState(makeProTestRider({ id: 'steady-pro', power: 260, draftBenefit: 0, targetRole: 'auto' }));
  assert.ok(
    steadyStats.torsoPitchDeg >= 18 && steadyStats.torsoPitchDeg <= 25,
    `steady torso pitch must be 18-25° from horizontal (got ${steadyStats.torsoPitchDeg.toFixed(1)}°)`
  );
  assert.ok(
    steadyStats.elbowInteriorDeg >= 84 && steadyStats.elbowInteriorDeg <= 97,
    `steady aero hoods elbow angle must be ~85-95° (got ${steadyStats.elbowInteriorDeg.toFixed(1)}°)`
  );
  assert.ok(
    Math.abs(steadyStats.forearmPitchDeg) <= 10,
    `steady aero hoods forearm must run nearly parallel to road (got ${steadyStats.forearmPitchDeg.toFixed(1)}°)`
  );

  // 2. Hard pull / drops attack: aggressive 12-18° aero torso & lower tucked helmet
  const pullStats = measureState(
    makeProTestRider({ id: 'pull-pro', power: 410, posture: 'drops', targetRole: 'pull' })
  );
  assert.ok(
    pullStats.torsoPitchDeg >= 12 && pullStats.torsoPitchDeg <= 18,
    `hardPull drops torso pitch must be 12-18° (got ${pullStats.torsoPitchDeg.toFixed(1)}°)`
  );
  assert.ok(
    pullStats.helmetCrownY < steadyStats.helmetCrownY - 0.04,
    `hardPull helmet (${pullStats.helmetCrownY.toFixed(3)}m) must tuck lower than steady (${steadyStats.helmetCrownY.toFixed(3)}m)`
  );

  // 3. Drafting / sitting in: relaxed hoods 25-30° torso pitch
  const draftStats = measureState(
    makeProTestRider({ id: 'draft-pro', power: 220, draftBenefit: 0.45, targetRole: 'draft' })
  );
  assert.ok(
    draftStats.torsoPitchDeg >= 25 && draftStats.torsoPitchDeg <= 30,
    `drafting torso pitch must be 25-30° (got ${draftStats.torsoPitchDeg.toFixed(1)}°)`
  );

  renderer.dispose();
});

test('PelotonRenderer3D enforces 25-35deg knee bend at BDC, ball-of-foot cleat lock, and crank-phase dynamic ankling', () => {
  // 1. Dynamic ankling curve assertions
  for (let deg = 150; deg <= 270; deg += 10) {
    const ankDeg = (computeDynamicAnklingRad((deg * Math.PI) / 180) * 180) / Math.PI;
    assert.ok(
      ankDeg >= 15 && ankDeg <= 25,
      `5-9 o'clock (${deg}°) must maintain 15-25° toe-down ankling (got ${ankDeg.toFixed(1)}°)`
    );
  }
  for (const deg of [330, 350, 0, 20, 45, 60]) {
    const ankDeg = (computeDynamicAnklingRad((deg * Math.PI) / 180) * 180) / Math.PI;
    assert.ok(
      ankDeg >= 0 && ankDeg <= 7.5,
      `11-2 o'clock (${deg}°) must flatten toward neutral ~0-7° (got ${ankDeg.toFixed(1)}°)`
    );
  }

  const course = makeFlatZeroCourse();
  const spline = new CourseSpline3D(course);
  const renderer = new PelotonRenderer3D(4);
  const thighs = renderer.root.getObjectByName('peloton-thighs') as THREE.InstancedMesh;
  const calves = renderer.root.getObjectByName('peloton-calves') as THREE.InstancedMesh;
  const shoes = renderer.root.getObjectByName('peloton-socks-shoes') as THREE.InstancedMesh;
  const cranksets = renderer.root.getObjectByName('peloton-cranksets') as THREE.InstancedMesh;

  const thighMat = new THREE.Matrix4();
  const calfMat = new THREE.Matrix4();
  const shoeMat = new THREE.Matrix4();
  const crankMat = new THREE.Matrix4();
  const posTmp = new THREE.Vector3();
  const quatTmp = new THREE.Quaternion();
  const scaleTmp = new THREE.Vector3();

  // 2. At 6 o'clock BDC (pedalAngle = Math.PI), right leg (slot 1) has ~25-35° knee flexion
  const rider = makeProTestRider({ id: 'ik-pro', pedalAngle: Math.PI });
  renderer.update([rider], spline, rider.id, 1 / 60, false, null, spline.totalDistanceM, [], null, course);

  thighs.getMatrixAt(1, thighMat);
  thighMat.decompose(posTmp, quatTmp, scaleTmp);
  const thighDir = new THREE.Vector3(0, 1, 0).applyQuaternion(quatTmp).normalize();

  calves.getMatrixAt(1, calfMat);
  calfMat.decompose(posTmp, quatTmp, scaleTmp);
  const calfDir = new THREE.Vector3(0, 1, 0).applyQuaternion(quatTmp).normalize();

  const kneeBendDeg = (Math.acos(Math.max(-1, Math.min(1, thighDir.dot(calfDir)))) * 180) / Math.PI;
  assert.ok(
    kneeBendDeg >= 25 && kneeBendDeg <= 35,
    `seated BDC knee bend must be 25-35° (got ${kneeBendDeg.toFixed(1)}°)`
  );

  // 3. Near 1 o'clock TDC, thigh drives upward toward horizontal
  rider.pedalAngle = 0.25;
  renderer.update([rider], spline, rider.id, 1 / 60, false, null, spline.totalDistanceM, [], null, course);
  thighs.getMatrixAt(1, thighMat);
  thighMat.decompose(posTmp, quatTmp, scaleTmp);
  const tdcThighDir = new THREE.Vector3(0, 1, 0).applyQuaternion(quatTmp).normalize();
  const tdcThighHorizDeg = (Math.asin(Math.max(-1, Math.min(1, tdcThighDir.y))) * 180) / Math.PI;
  assert.ok(
    tdcThighHorizDeg > -38,
    `TDC thigh should drive up toward horizontal (got ${tdcThighHorizDeg.toFixed(1)}°)`
  );

  // 4. Across 8 crank angles, shoe ball-of-foot cleat stays locked to the crank pedal spindle
  const cleatWorld = new THREE.Vector3();
  const spindleWorld = new THREE.Vector3();
  for (let k = 0; k < 8; k++) {
    rider.pedalAngle = (k / 8) * Math.PI * 2;
    renderer.update([rider], spline, rider.id, 1 / 60, false, null, spline.totalDistanceM, [], null, course);

    shoes.getMatrixAt(1, shoeMat);
    cranksets.getMatrixAt(0, crankMat);
    cleatWorld.set(0, -BIKE_SHOE_SOLE_DROP_Y_M, BIKE_SHOE_BALL_Z_M).applyMatrix4(shoeMat);
    spindleWorld.set(-0.115, BIKE_CRANK_LEN_M, 0).applyMatrix4(crankMat);
    const err = cleatWorld.distanceTo(spindleWorld);
    assert.ok(
      err < 0.002,
      `ball-of-foot cleat must lock to crank spindle at phase ${k * 45}° (err=${err.toFixed(5)}m)`
    );
  }

  renderer.dispose();
});

test('PelotonRenderer3D adds seated cadence roll, out-of-phase standing bike rock, and staggered micro head movements', () => {
  const course = makeFlatZeroCourse();
  const spline = new CourseSpline3D(course);
  const renderer = new PelotonRenderer3D(8);

  const bikeFrames = renderer.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
  const torsoMesh = renderer.root.getObjectByName('peloton-torso') as THREE.InstancedMesh;
  const headMesh = renderer.root.getObjectByName('peloton-head') as THREE.InstancedMesh;

  const bikeMat = new THREE.Matrix4();
  const invBikeMat = new THREE.Matrix4();
  const torsoMat = new THREE.Matrix4();
  const headMat = new THREE.Matrix4();
  const localMat = new THREE.Matrix4();
  const posTmp = new THREE.Vector3();
  const quatTmp = new THREE.Quaternion();
  const scaleTmp = new THREE.Vector3();

  // 1. Seated cadence roll (~1-2° at steady, scaling up under hard effort)
  const measureTorsoRollDeg = (powerW: number): number => {
    renderer.resetState();
    const rider = makeProTestRider({
      id: `roll-${powerW}`,
      power: powerW,
      targetRole: powerW > 360 ? 'pull' : 'auto',
      pedalAngle: Math.PI * 0.5,
    });
    for (let step = 0; step < 60; step++) {
      rider.distance += 0.25;
      renderer.update([rider], spline, rider.id, 1 / 30, false, null, spline.totalDistanceM, [], null, course);
    }
    bikeFrames.getMatrixAt(0, bikeMat);
    invBikeMat.copy(bikeMat).invert();
    torsoMesh.getMatrixAt(0, torsoMat);
    localMat.multiplyMatrices(invBikeMat, torsoMat);
    localMat.decompose(posTmp, quatTmp, scaleTmp);
    const torsoLeft = new THREE.Vector3(1, 0, 0).applyQuaternion(quatTmp).normalize();
    return Math.abs((Math.asin(Math.max(-1, Math.min(1, torsoLeft.y))) * 180) / Math.PI);
  };

  const steadyRollDeg = measureTorsoRollDeg(260);
  const hardRollDeg = measureTorsoRollDeg(420);
  assert.ok(
    steadyRollDeg >= 0.8 && steadyRollDeg <= 2.4,
    `seated steady torso roll should be ~1-2° (got ${steadyRollDeg.toFixed(2)}°)`
  );
  assert.ok(
    hardRollDeg > steadyRollDeg + 0.3,
    `high-power torso roll (${hardRollDeg.toFixed(2)}°) must exceed steady (${steadyRollDeg.toFixed(2)}°)`
  );

  // 2. Standing climb bike rock is slightly out of phase with crank peak (non-zero at pedalAngle = 0)
  renderer.resetState();
  const climber = makeProTestRider({
    id: 'stand-rock',
    cadence: 65,
    power: 410,
    currentGradient: 0.08,
    pedalAngle: 0,
  });
  for (let step = 0; step < 60; step++) {
    climber.distance += 0.12;
    renderer.update([climber], spline, climber.id, 1 / 30, false, null, spline.totalDistanceM, [], null, course);
  }
  bikeFrames.getMatrixAt(0, bikeMat);
  bikeMat.decompose(posTmp, quatTmp, scaleTmp);
  const bikeLeft = new THREE.Vector3(1, 0, 0).applyQuaternion(quatTmp).normalize();
  const bikeRollAtZeroDeg = Math.abs((Math.asin(Math.max(-1, Math.min(1, bikeLeft.y))) * 180) / Math.PI);
  assert.ok(
    bikeRollAtZeroDeg >= 0.4,
    `standing bike rock must be out of phase with crank TDC (roll at 0° = ${bikeRollAtZeroDeg.toFixed(2)}°)`
  );

  // 3. Staggered per-rider micro head movements + lane-change lateral glance
  renderer.resetState();
  const riderA = makeProTestRider({ id: 'rider-alpha', power: 400, distance: 600, isPlayer: true });
  const riderB = makeProTestRider({ id: 'rider-beta', power: 400, distance: 603, isPlayer: false });
  let maxHeadDiff = 0;
  for (let step = 0; step < 180; step++) {
    riderA.distance += 0.35;
    riderB.distance += 0.35;
    renderer.update([riderA, riderB], spline, riderA.id, 1 / 20, false, null, spline.totalDistanceM, [], null, course);
    headMesh.getMatrixAt(0, headMat);
    const zA = new THREE.Vector3(0, 0, 1).applyMatrix4(
      new THREE.Matrix4().extractRotation(headMat)
    );
    headMesh.getMatrixAt(1, headMat);
    const zB = new THREE.Vector3(0, 0, 1).applyMatrix4(
      new THREE.Matrix4().extractRotation(headMat)
    );
    const diff = zA.distanceTo(zB);
    if (diff > maxHeadDiff) maxHeadDiff = diff;
  }
  assert.ok(maxHeadDiff > 0.01, `per-rider micro head movements must be staggered (maxDiff=${maxHeadDiff.toFixed(4)})`);

  // Lane change lateral glance (triggered by a genuine Force C overtake in PackPositioning3D)
  renderer.resetState();
  const slowBlocker = makeProTestRider({
    id: 'slow-blocker',
    isPlayer: false,
    distance: 603.2,
    speed: 9.0,
    power: 180,
    pacelinePhase: 'pulling',
    lane3dM: 0,
  });
  const fastPasser = makeProTestRider({
    id: 'lane-glancer',
    isPlayer: true,
    distance: 600.0,
    speed: 14.0,
    power: 460,
    targetRole: 'attack',
    attackCommitTimer: 5,
    lane3dM: 0,
  });
  let maxAbsLaneVel = 0;
  let maxAbsHeadYaw = 0;
  const passDt = 1 / 30;
  for (let step = 0; step < 60; step++) {
    slowBlocker.distance += slowBlocker.speed * passDt;
    fastPasser.distance += fastPasser.speed * passDt;
    renderer.update(
      [slowBlocker, fastPasser],
      spline,
      fastPasser.id,
      passDt,
      false,
      null,
      spline.totalDistanceM,
      [],
      null,
      course
    );
    const st = renderer.getRiderVisualState(fastPasser.id)!;
    const absLaneVel = Math.abs(st.laneVelMps);
    if (absLaneVel > maxAbsLaneVel) maxAbsLaneVel = absLaneVel;
    if (absLaneVel > 0.15) {
      const absYaw = Math.abs(st.smoothHeadYawRad);
      if (absYaw > maxAbsHeadYaw) maxAbsHeadYaw = absYaw;
    }
  }
  assert.ok(
    maxAbsLaneVel > 0.2,
    `2-rider overtake must induce lateral lane velocity (got maxAbsLaneVel=${maxAbsLaneVel.toFixed(3)} m/s)`
  );
  assert.ok(
    maxAbsHeadYaw > 0.02,
    `lane change must induce subtle lateral head glance (got ${(maxAbsHeadYaw * 180 / Math.PI).toFixed(2)}°)`
  );

  renderer.dispose();
});

test('PelotonRenderer3D keeps tires cleanly above road & highlight ring, deepens rim to >=55mm, and crossfades high-speed spoke blur', () => {
  // 1. Deep-section rim depth (>=55mm) and strict 0.350m outer radius
  const wheelGeom = createDeepSectionWheelGeometry();
  const wPos = wheelGeom.getAttribute('position');
  let minRimRadius = Infinity;
  let maxRimRadius = 0;
  for (let i = 0; i < wPos.count; i++) {
    const r = Math.hypot(wPos.getY(i), wPos.getZ(i));
    if (r > 0.25 && r < 0.332) {
      if (r < minRimRadius) minRimRadius = r;
      if (r > maxRimRadius) maxRimRadius = r;
    }
  }
  const rimDepthMm = (maxRimRadius - minRimRadius) * 1000;
  assert.ok(rimDepthMm >= 55, `aero wheel rim depth must be >=55mm (got ${rimDepthMm.toFixed(1)}mm)`);
  wheelGeom.dispose();

  // 2. Spoke motion-blur curve
  assert.equal(computeWheelSpokeBlurFactor(20 / 3.6), 0, 'blur factor must be 0 below 22 km/h');
  const midBlur = computeWheelSpokeBlurFactor(29 / 3.6);
  assert.ok(midBlur > 0.2 && midBlur < 0.85, `blur factor at 29 km/h must crossfade smoothly (got ${midBlur.toFixed(3)})`);
  assert.equal(computeWheelSpokeBlurFactor(40 / 3.6), 1, 'blur factor must saturate at 1 above 36 km/h');

  // 3. Wheel grounding above road & player highlight ring + live aSpokeBlur updates
  const course = makeFlatZeroCourse();
  const spline = new CourseSpline3D(course);
  const renderer = new PelotonRenderer3D(4);

  const riderSlow = makeProTestRider({ id: 'ground-pro', speed: 4.5, distance: 600 });
  renderer.update([riderSlow], spline, riderSlow.id, 1 / 60, false, null, spline.totalDistanceM, [], null, course);

  const wheels = renderer.root.getObjectByName('peloton-wheel-rims') as THREE.InstancedMesh;
  const wheelSpokes = renderer.root.getObjectByName('peloton-wheel-spokes') as THREE.InstancedMesh;
  const shadows = renderer.root.getObjectByName('peloton-shadows') as THREE.InstancedMesh;
  const ring = renderer.root.getObjectByName('player-highlight-ring') as THREE.Mesh;

  const mat = new THREE.Matrix4();
  const wheelPos = new THREE.Vector3();
  const shadowPos = new THREE.Vector3();
  wheels.getMatrixAt(0, mat);
  wheelPos.setFromMatrixPosition(mat);
  shadows.getMatrixAt(0, mat);
  shadowPos.setFromMatrixPosition(mat);

  const tireBottomY = wheelPos.y - BIKE_WHEEL_RADIUS_M;
  assert.ok(
    tireBottomY >= BIKE_GROUND_CLEARANCE_Y_M - 0.002,
    `tire bottom (${tireBottomY.toFixed(4)}m) must sit cleanly above road y=0`
  );
  assert.ok(
    tireBottomY > ring.position.y + 0.004 && ring.position.y > shadowPos.y + 0.003,
    `layering must hold: tireBottom (${tireBottomY.toFixed(4)}) > ring (${ring.position.y.toFixed(4)}) > shadow (${shadowPos.y.toFixed(4)})`
  );
  assert.ok(Math.abs(shadowPos.y - SHADOW_SURFACE_OFFSET_M) < 0.002);
  assert.ok(Math.abs(ring.position.y - PLAYER_RING_SURFACE_OFFSET_M) < 0.002);

  const blurAttr = wheelSpokes.geometry.getAttribute('aSpokeBlur') as THREE.InstancedBufferAttribute;
  assert.equal(blurAttr.getX(0), 0, 'slow wheel (<22 km/h) must render crisp discrete spokes');

  riderSlow.speed = 11.5; // ~41.4 km/h
  renderer.update([riderSlow], spline, riderSlow.id, 1 / 60, false, null, spline.totalDistanceM, [], null, course);
  assert.equal(blurAttr.getX(0), 1, 'fast wheel (>36 km/h) must crossfade fully to radial motion-blur disc');

  // Verify spoke blur shader preserves #include <fog_fragment>
  const spokeMat = wheelSpokes.material as THREE.MeshBasicMaterial;
  assert.equal(spokeMat.fog, true);
  const fakeShader = {
    vertexShader: THREE.ShaderLib.basic.vertexShader,
    fragmentShader: THREE.ShaderLib.basic.fragmentShader,
    uniforms: {},
  };
  spokeMat.onBeforeCompile(
    fakeShader as unknown as THREE.WebGLProgramParametersWithUniforms,
    {} as THREE.WebGLRenderer
  );
  assert.ok(fakeShader.fragmentShader.includes('#include <fog_fragment>'));

  renderer.dispose();
});

test('PelotonRenderer3D gates secondary motion and dynamic ankling by camera distance and graphics preset', () => {
  assert.equal(resolveRiderAnimationDetailLevel(10 * 10, 'ultra', true, false), 2);
  assert.equal(resolveRiderAnimationDetailLevel(55 * 55, 'ultra', true, false), 2);
  assert.equal(resolveRiderAnimationDetailLevel(90 * 90, 'ultra', true, false), 1);
  assert.equal(resolveRiderAnimationDetailLevel(120 * 120, 'ultra', true, false), 0);
  assert.equal(resolveRiderAnimationDetailLevel(10 * 10, 'ultra', false, false), 2);
  assert.equal(resolveRiderAnimationDetailLevel(10 * 10, 'high', true, false), 2);
  assert.equal(resolveRiderAnimationDetailLevel(50 * 50, 'high', true, false), 1);
  assert.equal(resolveRiderAnimationDetailLevel(100 * 100, 'high', true, false), 0);
  assert.equal(resolveRiderAnimationDetailLevel(10 * 10, 'medium', true, false), 1);
  assert.equal(resolveRiderAnimationDetailLevel(80 * 80, 'medium', true, false), 0);
  assert.equal(resolveRiderAnimationDetailLevel(30 * 30, 'low', true, false), 0);

  const course = makeFlatZeroCourse();
  const spline = new CourseSpline3D(course);
  const renderer = new PelotonRenderer3D(4);
  const shoes = renderer.root.getObjectByName('peloton-socks-shoes') as THREE.InstancedMesh;

  const camFrame = createRoadFrame3D();
  spline.sampleRoadFrame(520, 0, camFrame);
  const camCull = {
    posX: camFrame.position.x,
    posY: camFrame.position.y + 2.2,
    posZ: camFrame.position.z,
    fwdX: camFrame.tangent.x,
    fwdY: camFrame.tangent.y,
    fwdZ: camFrame.tangent.z,
    mode: 'chase' as const,
    active: true,
  };

  // Non-focus rider 80m ahead at 6 o'clock BDC (pedalAngle = Math.PI)
  const distantRider = makeProTestRider({
    id: 'distant-low',
    isPlayer: false,
    distance: 600,
    pedalAngle: Math.PI,
  });

  const measureFootPitchDeg = (tier: 'high' | 'low', distM: number) => {
    renderer.setGraphicsPreset(tier);
    distantRider.distance = distM;
    renderer.update(
      [distantRider],
      spline,
      'other-focus',
      1 / 60,
      false,
      null,
      spline.totalDistanceM,
      [],
      null,
      course,
      camCull
    );
    const shoeMat = new THREE.Matrix4();
    shoes.getMatrixAt(1, shoeMat);
    // Project onto bike sagittal plane via bikeFrame matrix
    const bikeFrames = renderer.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
    const bikeMat = new THREE.Matrix4();
    bikeFrames.getMatrixAt(0, bikeMat);
    const localMat = new THREE.Matrix4().copy(bikeMat).invert().multiply(shoeMat);
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    localMat.decompose(p, q, s);
    const fwdLocal = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    return (Math.atan2(-fwdLocal.y, fwdLocal.z) * 180) / Math.PI;
  };

  const lowFootDeg = measureFootPitchDeg('low', 600);
  const highNearFootDeg = measureFootPitchDeg('high', 530);
  assert.ok(
    Math.abs(lowFootDeg - 12.0) < 0.5,
    `Low preset distant rider must use fixed 12° base foot angle (got ${lowFootDeg.toFixed(2)}°)`
  );
  assert.ok(
    highNearFootDeg >= 19.0 && highNearFootDeg <= 24.0,
    `High preset nearby rider at BDC must use dynamic ~21.4° ankling (got ${highNearFootDeg.toFixed(2)}°)`
  );

  renderer.dispose();
});

test('PelotonRenderer3D keeps angled cervical neck seated cleanly inside torso collar without chin bulge across poses and builds', () => {
  const headNeckGeom = createSculptedHeadAndNeckGeometry();
  const hPos = headNeckGeom.getAttribute('position');
  const hNorm = headNeckGeom.getAttribute('normal');

  // Neck side triangles occupy the initial 42 triangles (3 bands * 7 segs * 2 tris = 126 vertices),
  // followed by the 7-tri bottom root cap (vertices 126..146).
  const neckSideVertEnd = 3 * 7 * 2 * 3;
  const neckAllVertEnd = neckSideVertEnd + 7 * 3;
  let minNeckSideDot = Infinity;
  const vNormTmp = new THREE.Vector3();
  const vOffsetTmp = new THREE.Vector3();
  for (let v = 0; v < neckSideVertEnd; v += 3) {
    const cx = (hPos.getX(v) + hPos.getX(v + 1) + hPos.getX(v + 2)) / 3;
    const cy = (hPos.getY(v) + hPos.getY(v + 1) + hPos.getY(v + 2)) / 3;
    const cz = (hPos.getZ(v) + hPos.getZ(v + 1) + hPos.getZ(v + 2)) / 3;
    // Cervical centerline lies along x = 0, cz ~ cy * 1.44 + 0.047
    const centerZ = ((cy + 0.100) / 0.058) * 0.084 - 0.098;
    vOffsetTmp.set(cx, cy - cy, cz - centerZ);
    vNormTmp.fromBufferAttribute(hNorm, v);
    const radialDot = vOffsetTmp.x * vNormTmp.x + vOffsetTmp.z * vNormTmp.z;
    if (radialDot < minNeckSideDot) minNeckSideDot = radialDot;
  }
  assert.ok(minNeckSideDot > 0, `angled neck side normals must face strictly outward (minDot=${minNeckSideDot.toFixed(5)})`);

  // Sample torso silhouette envelope (matches TORSO_PROFILE_RINGS)
  const torsoRings = [
    { y: 0.132, rx: 0.136, rz: 0.100, oz: -0.008 },
    { y: 0.210, rx: 0.148, rz: 0.110, oz: -0.028 },
    { y: 0.375, rx: 0.162, rz: 0.121, oz: -0.052 },
    { y: 0.560, rx: 0.180, rz: 0.130, oz: -0.066 },
    { y: 0.735, rx: 0.188, rz: 0.124, oz: -0.048 },
    { y: 0.850, rx: 0.180, rz: 0.114, oz: -0.016 },
    { y: 0.940, rx: 0.142, rz: 0.096, oz: 0.014 },
    { y: 0.998, rx: 0.106, rz: 0.084, oz: 0.032 },
    { y: 1.045, rx: 0.080, rz: 0.076, oz: 0.044 },
  ];
  const sampleTorsoEnvelope = (ly: number) => {
    if (ly <= torsoRings[0].y) return torsoRings[0];
    if (ly >= torsoRings[torsoRings.length - 1].y) return torsoRings[torsoRings.length - 1];
    for (let i = 0; i < torsoRings.length - 1; i++) {
      const a = torsoRings[i];
      const b = torsoRings[i + 1];
      if (ly >= a.y && ly <= b.y) {
        const t = (ly - a.y) / (b.y - a.y);
        return {
          rx: a.rx + (b.rx - a.rx) * t,
          rz: a.rz + (b.rz - a.rz) * t,
          oz: a.oz + (b.oz - a.oz) * t,
        };
      }
    }
    return torsoRings[torsoRings.length - 1];
  };

  const course = makeFlatZeroCourse();
  const spline = new CourseSpline3D(course);
  const renderer = new PelotonRenderer3D(4);
  const headMesh = renderer.root.getObjectByName('peloton-head') as THREE.InstancedMesh;
  const torsoMesh = renderer.root.getObjectByName('peloton-torso') as THREE.InstancedMesh;
  const headMat = new THREE.Matrix4();
  const torsoMat = new THREE.Matrix4();
  const relMat = new THREE.Matrix4();
  const ptTorso = new THREE.Vector3();

  const poseConfigs: Array<{ expected: string; steps: number; overrides: Partial<RiderState> }> = [
    { expected: 'steady', steps: 90, overrides: { power: 260, targetRole: 'auto', currentGradient: 0 } },
    { expected: 'hardPull', steps: 90, overrides: { power: 410, posture: 'drops', targetRole: 'pull', currentGradient: 0 } },
    { expected: 'drafting', steps: 90, overrides: { power: 220, draftBenefit: 0.45, targetRole: 'draft', currentGradient: 0 } },
    { expected: 'easy', steps: 90, overrides: { power: 100, targetRole: 'recover', currentGradient: 0 } },
    { expected: 'sprint', steps: 60, overrides: { power: 720, sprintElapsedSeconds: 1.0, currentGradient: 0 } },
    { expected: 'standingClimb', steps: 90, overrides: { power: 360, cadence: 66, speed: 4.5, currentGradient: 0.09, posture: 'standing' } },
    { expected: 'superTuck', steps: 120, overrides: { power: 0, cadence: 0, speed: 17.5, currentGradient: -0.08 } },
  ];

  const builds = [
    { label: 'climber-162', heightCm: 162, weightKg: 54 },
    { label: 'rouleur-195', heightCm: 195, weightKg: 84 },
  ];

  for (const build of builds) {
    for (const cfg of poseConfigs) {
      renderer.resetState();
      const rider = makeProTestRider({
        id: `${build.label}-${cfg.expected}`,
        isPlayer: true,
        heightCm: build.heightCm,
        weightKg: build.weightKg,
        ...cfg.overrides,
      });
      for (let step = 0; step < cfg.steps; step++) {
        rider.distance += (rider.speed || 10) / 30;
        renderer.update([rider], spline, rider.id, 1 / 30, false, null, spline.totalDistanceM, [], null, course);
      }

      const activeState = renderer.getRiderVisualState(rider.id)?.activePoseState;
      assert.equal(
        activeState,
        cfg.expected,
        `${build.label} must reach ${cfg.expected} pose (got ${activeState})`
      );

      headMesh.getMatrixAt(0, headMat);
      torsoMesh.getMatrixAt(0, torsoMat);
      relMat.copy(torsoMat).invert().multiply(headMat);

      let minLy = Infinity;
      let maxPokeM = 0;
      let lowestVisibleNeckY = Infinity;
      for (let v = 0; v < neckAllVertEnd; v++) {
        const localY = hPos.getY(v);
        ptTorso.fromBufferAttribute(hPos, v).applyMatrix4(relMat);
        if (ptTorso.y < minLy) minLy = ptTorso.y;
        if (ptTorso.y <= 1.045) {
          const env = sampleTorsoEnvelope(ptTorso.y);
          const ell = Math.hypot(ptTorso.x / env.rx, (ptTorso.z - env.oz) / env.rz);
          if (ell > 1.0) {
            const poke = (ell - 1.0) * env.rz;
            if (poke > maxPokeM) maxPokeM = poke;
          }
        } else if (localY < lowestVisibleNeckY) {
          lowestVisibleNeckY = localY;
        }
      }

      assert.ok(
        minLy <= 0.99,
        `${build.label} ${cfg.expected} neck root must seat inside jersey collar (minLy=${minLy.toFixed(3)})`
      );
      assert.equal(
        maxPokeM,
        0,
        `${build.label} ${cfg.expected} neck must not poke out of torso collar/chest (maxPoke=${(maxPokeM * 1000).toFixed(2)}mm)`
      );
      if (lowestVisibleNeckY < Infinity) {
        assert.ok(
          lowestVisibleNeckY >= -0.105,
          `${build.label} ${cfg.expected} exposed neck must not dangle below chin (minVisY=${lowestVisibleNeckY.toFixed(3)})`
        );
      }
    }
  }

  renderer.dispose();
  headNeckGeom.dispose();
});

test('solveArmTwoBoneIK and shared arm-plane basis eliminate antiparallel -Y twist and lock segment lengths', () => {
  const L1 = 0.340;
  const L2 = 0.312;
  const shoulder = new THREE.Vector3(0.144, 1.23, 0.20);
  const hand = new THREE.Vector3();
  const elbow = new THREE.Vector3();
  const pole = new THREE.Vector3(ARM_IK_POLE_X, ARM_IK_POLE_Y, ARM_IK_POLE_Z);
  const planeNormal = new THREE.Vector3();
  const qUpper = new THREE.Quaternion();
  const qFore = new THREE.Quaternion();
  const uX = new THREE.Vector3();
  const uY = new THREE.Vector3();
  const uZ = new THREE.Vector3();
  const fX = new THREE.Vector3();
  const fY = new THREE.Vector3();
  const fZ = new THREE.Vector3();
  const basisMat = new THREE.Matrix4();
  const prevUX = new THREE.Vector3();
  let hasPrev = false;
  let sawForwardZ = false;
  let sawBackwardZ = false;

  // Sweep hand Z so the upper arm crosses smoothly through exact vertical -Y while staying ahead of pole
  for (let step = 0; step <= 24; step++) {
    const t = step / 24;
    const hz = 0.62 - t * 0.28;
    hand.set(0.180, 0.895, hz);
    solveArmTwoBoneIK(shoulder, hand, pole, L1, L2, elbow);

    const upperLen = elbow.distanceTo(shoulder);
    const foreLen = hand.distanceTo(elbow);
    assert.ok(Math.abs(upperLen - L1) < 1e-4, `upper arm length must lock to ${L1}m (got ${upperLen.toFixed(5)})`);
    assert.ok(Math.abs(foreLen - L2) < 1e-4, `forearm length must lock to ${L2}m (got ${foreLen.toFixed(5)})`);

    computeArmPlaneNormal(shoulder, elbow, hand, pole, planeNormal);
    computeArmSegmentQuaternion(shoulder, elbow, planeNormal, qUpper);
    computeArmSegmentQuaternion(elbow, hand, planeNormal, qFore);

    uX.set(1, 0, 0).applyQuaternion(qUpper);
    uY.set(0, 1, 0).applyQuaternion(qUpper);
    uZ.set(0, 0, 1).applyQuaternion(qUpper);
    if (uY.z > 0.05) sawForwardZ = true;
    if (uY.z < -0.03) sawBackwardZ = true;
    basisMat.makeBasis(uX, uY, uZ);
    assert.ok(basisMat.determinant() > 0.999, 'upper arm basis must be strictly right-handed');

    fX.set(1, 0, 0).applyQuaternion(qFore);
    fY.set(0, 1, 0).applyQuaternion(qFore);
    fZ.set(0, 0, 1).applyQuaternion(qFore);
    basisMat.makeBasis(fX, fY, fZ);
    assert.ok(basisMat.determinant() > 0.999, 'forearm basis must be strictly right-handed');

    assert.ok(
      uX.dot(fX) > 0.99999,
      `upper arm and forearm must share exact plane normal across sweep step ${step} (dot=${uX.dot(fX).toFixed(6)})`
    );

    if (hasPrev) {
      const stepDot = prevUX.dot(uX);
      assert.ok(stepDot > 0.995, `arm basis must remain continuous across vertical -Y singularity (step=${step}, dot=${stepDot.toFixed(5)})`);
    }
    prevUX.copy(uX);
    hasPrev = true;
  }
  assert.ok(sawForwardZ && sawBackwardZ, 'sweep must traverse upper arm across vertical -Y (+Z -> 0 -> -Z)');

  // Straight-arm collinear fallback must still align lateral normal cleanly with rider +X
  hand.set(0.16, 0.90, 0.72);
  solveArmTwoBoneIK(shoulder, hand, pole, L1, L2, elbow);
  computeArmPlaneNormal(shoulder, elbow, hand, pole, planeNormal);
  assert.ok(
    Math.abs(planeNormal.length() - 1) < 1e-4 && planeNormal.x > 0.75,
    `straight-arm fallback plane normal must stay unit and lateral +X (got ${planeNormal.toArray().map((v) => v.toFixed(3)).join(',')})`
  );
});

function makeCurvedCornerCourse(radiusM = 95): CourseRoute {
  const lat0 = 45.0;
  const lon0 = 6.0;
  const metersPerDegLat = 111194.92664455873;
  const cos45 = Math.cos((lat0 * Math.PI) / 180);
  const trackPoints: GpxTrackPoint[] = [];
  const totalSteps = 80;
  const arcRad = Math.PI * 1.6;
  for (let i = 0; i <= totalSteps; i++) {
    const theta = (i / totalSteps) * arcRad;
    const eastM = radiusM * (1 - Math.cos(theta));
    const northM = radiusM * Math.sin(theta);
    const distM = radiusM * theta;
    trackPoints.push({
      lat: lat0 + northM / metersPerDegLat,
      lon: lon0 + eastM / (metersPerDegLat * cos45),
      ele: 100,
      cumulativeDistanceMeters: distM,
    });
  }
  const totalDistKm = (radiusM * arcRad) / 1000;
  return {
    id: 'test-curved-corner',
    name: 'Test Curved Corner',
    description: 'Sweeping curve for lean test',
    totalDistanceKm: totalDistKm,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 'c1',
        name: 'Sweep',
        startKm: 0,
        endKm: totalDistKm,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: trackPoints,
  } as unknown as CourseRoute;
}

test('PelotonRenderer3D aligns arms without elbow flare or axial twist across tempo, pulling, standing, cornering, and rear 3/4 chase view', () => {
  const flatCourse = makeFlatZeroCourse();
  const flatSpline = new CourseSpline3D(flatCourse);
  const curvedCourse = makeCurvedCornerCourse(48);
  const curvedSpline = new CourseSpline3D(curvedCourse);
  const renderer = new PelotonRenderer3D(4);

  const bikeFrames = renderer.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
  const upperArms = renderer.root.getObjectByName('peloton-upper-arms') as THREE.InstancedMesh;
  const forearms = renderer.root.getObjectByName('peloton-forearms') as THREE.InstancedMesh;

  const bikeMat = new THREE.Matrix4();
  const invBikeMat = new THREE.Matrix4();
  const mUpper = new THREE.Matrix4();
  const mFore = new THREE.Matrix4();
  const mLocal = new THREE.Matrix4();
  const pUpper = new THREE.Vector3();
  const qUpper = new THREE.Quaternion();
  const sUpper = new THREE.Vector3();
  const pFore = new THREE.Vector3();
  const qFore = new THREE.Quaternion();
  const sFore = new THREE.Vector3();
  const upperX = new THREE.Vector3();
  const foreX = new THREE.Vector3();
  const upperDir = new THREE.Vector3();
  const foreDir = new THREE.Vector3();
  const elbowCalc = new THREE.Vector3();
  const handPos = new THREE.Vector3();

  const inspectArmsBikeLocal = (spline: CourseSpline3D, course: CourseRoute, rider: RiderState, steps: number) => {
    renderer.resetState();
    for (let st = 0; st < steps; st++) {
      rider.distance += (rider.speed || 10) / 30;
      renderer.update([rider], spline, rider.id, 1 / 30, false, null, spline.totalDistanceM, [], null, course);
    }
    bikeFrames.getMatrixAt(0, bikeMat);
    invBikeMat.copy(bikeMat).invert();

    const sides: Array<{
      side: number;
      seamDot: number;
      shoulder: THREE.Vector3;
      elbow: THREE.Vector3;
      hand: THREE.Vector3;
      uDir: THREE.Vector3;
      fDir: THREE.Vector3;
      uWorldX: THREE.Vector3;
      fWorldX: THREE.Vector3;
      elbowWorld: THREE.Vector3;
      handWorld: THREE.Vector3;
    }> = [];

    for (let s = 0; s < 2; s++) {
      const side = s === 0 ? 1 : -1;
      upperArms.getMatrixAt(s, mUpper);
      forearms.getMatrixAt(s, mFore);

      mLocal.multiplyMatrices(invBikeMat, mUpper);
      mLocal.decompose(pUpper, qUpper, sUpper);
      mLocal.multiplyMatrices(invBikeMat, mFore);
      mLocal.decompose(pFore, qFore, sFore);

      upperX.set(1, 0, 0).applyQuaternion(qUpper).normalize();
      foreX.set(1, 0, 0).applyQuaternion(qFore).normalize();
      const seamDot = upperX.dot(foreX);

      upperDir.set(0, 1, 0).applyQuaternion(qUpper).normalize();
      foreDir.set(0, 1, 0).applyQuaternion(qFore).normalize();
      elbowCalc.copy(pUpper).addScaledVector(upperDir, sUpper.y);
      handPos.copy(pFore).addScaledVector(foreDir, sFore.y);

      const uWPos = new THREE.Vector3();
      const uWQ = new THREE.Quaternion();
      const uWS = new THREE.Vector3();
      mUpper.decompose(uWPos, uWQ, uWS);
      const fWPos = new THREE.Vector3();
      const fWQ = new THREE.Quaternion();
      const fWS = new THREE.Vector3();
      mFore.decompose(fWPos, fWQ, fWS);
      const fWDir = new THREE.Vector3(0, 1, 0).applyQuaternion(fWQ).normalize();

      sides.push({
        side,
        seamDot,
        shoulder: pUpper.clone(),
        elbow: elbowCalc.clone(),
        hand: handPos.clone(),
        uDir: upperDir.clone(),
        fDir: foreDir.clone(),
        uWorldX: new THREE.Vector3(1, 0, 0).applyQuaternion(uWQ).normalize(),
        fWorldX: new THREE.Vector3(1, 0, 0).applyQuaternion(fWQ).normalize(),
        elbowWorld: fWPos.clone(),
        handWorld: fWPos.clone().addScaledVector(fWDir, fWS.y),
      });
    }
    return sides;
  };

  const poseConfigs: Array<{ label: string; expected: string; steps: number; overrides: Partial<RiderState> }> = [
    { label: 'steady', expected: 'steady', steps: 90, overrides: { power: 260, targetRole: 'auto', posture: 'hoods' } },
    { label: 'hardPullHoods', expected: 'hardPull', steps: 90, overrides: { power: 410, targetRole: 'pull', posture: 'hoods' } },
    { label: 'hardPullDrops', expected: 'hardPull', steps: 90, overrides: { power: 420, targetRole: 'pull', posture: 'drops' } },
    { label: 'drafting', expected: 'drafting', steps: 90, overrides: { power: 220, draftBenefit: 0.45, targetRole: 'draft' } },
    { label: 'sprint', expected: 'sprint', steps: 60, overrides: { power: 720, sprintElapsedSeconds: 1.0 } },
    { label: 'standingClimb', expected: 'standingClimb', steps: 90, overrides: { power: 360, cadence: 66, speed: 4.5, currentGradient: 0.09, posture: 'standing' } },
  ];

  for (const cfg of poseConfigs) {
    const rider = makeProTestRider({ id: `arm-${cfg.label}`, ...cfg.overrides });
    const res = inspectArmsBikeLocal(flatSpline, flatCourse, rider, cfg.steps);
    assert.equal(renderer.getRiderVisualState(rider.id)?.activePoseState, cfg.expected);

    for (const s of res) {
      assert.ok(
        s.seamDot > 0.9999,
        `${cfg.label} side=${s.side} elbow seam axial alignment must stay locked (dot=${s.seamDot.toFixed(6)})`
      );
      assert.ok(
        Math.abs(s.elbow.x) >= 0.115 &&
          Math.abs(s.elbow.x) <= Math.abs(s.hand.x) + 0.008,
        `${cfg.label} side=${s.side} elbow must tuck cleanly inside ribs/bar without flaring past grip (|Ex|=${Math.abs(s.elbow.x).toFixed(3)}, |Hx|=${Math.abs(s.hand.x).toFixed(3)})`
      );

      if (cfg.label === 'steady' || cfg.label === 'hardPullHoods') {
        assert.ok(
          Math.abs(s.shoulder.x) < Math.abs(s.hand.x) - 0.01,
          `${cfg.label} shoulders (${Math.abs(s.shoulder.x).toFixed(3)}) must stay narrower than hoods (${Math.abs(s.hand.x).toFixed(3)})`
        );
        const uFwdDeg = (Math.atan2(s.uDir.z, -s.uDir.y) * 180) / Math.PI;
        const fYawDeg = Math.abs((Math.atan2(s.fDir.x, s.fDir.z) * 180) / Math.PI);
        assert.ok(uFwdDeg > 3.0, `${cfg.label} upper arm must angle forward toward stem (got ${uFwdDeg.toFixed(1)}°)`);
        assert.ok(fYawDeg < 5.0, `${cfg.label} forearm must run straight inline to hoods without inward hook (got ${fYawDeg.toFixed(1)}°)`);
      }
    }
  }

  // Hard pull full pedal cycle: cadence torso roll must NOT cause lateral elbow chicken-wing excursion
  renderer.resetState();
  const pullCycleRider = makeProTestRider({ id: 'pull-cycle', power: 420, targetRole: 'pull', posture: 'hoods', pedalAngle: 0 });
  for (let warmup = 0; warmup < 75; warmup++) {
    pullCycleRider.distance += 0.3;
    renderer.update([pullCycleRider], flatSpline, pullCycleRider.id, 1 / 30, false, null, flatSpline.totalDistanceM, [], null, flatCourse);
  }
  let minLeftEx = Infinity;
  let maxLeftEx = -Infinity;
  for (let k = 0; k < 8; k++) {
    pullCycleRider.pedalAngle = (k / 8) * Math.PI * 2;
    pullCycleRider.distance += 0.1;
    renderer.update([pullCycleRider], flatSpline, pullCycleRider.id, 1 / 60, false, null, flatSpline.totalDistanceM, [], null, flatCourse);
    bikeFrames.getMatrixAt(0, bikeMat);
    invBikeMat.copy(bikeMat).invert();
    forearms.getMatrixAt(0, mFore);
    mLocal.multiplyMatrices(invBikeMat, mFore);
    mLocal.decompose(pFore, qFore, sFore);
    if (pFore.x < minLeftEx) minLeftEx = pFore.x;
    if (pFore.x > maxLeftEx) maxLeftEx = pFore.x;
  }
  assert.ok(
    maxLeftEx - minLeftEx < 0.015,
    `locked bike-local pole must isolate elbows from cadence torso roll (excursion=${((maxLeftEx - minLeftEx) * 1000).toFixed(1)}mm)`
  );

  // Sweeping curve cornering + Rear 3/4 Chase Camera verification
  const cornerRider = makeProTestRider({ id: 'corner-chase', distance: 35, speed: 14.0, power: 340, targetRole: 'pull', posture: 'hoods' });
  const cornerArms = inspectArmsBikeLocal(curvedSpline, curvedCourse, cornerRider, 75);
  const cornerState = renderer.getRiderVisualState(cornerRider.id)!;
  assert.ok(
    Math.abs(cornerState.currentLean) > 0.08,
    `sweeping curve must induce genuine corner lean (got ${cornerState.currentLean.toFixed(3)} rad)`
  );

  const chaseCam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
  const bikePos = new THREE.Vector3();
  const bikeQ = new THREE.Quaternion();
  const bikeS = new THREE.Vector3();
  bikeFrames.getMatrixAt(0, bikeMat);
  bikeMat.decompose(bikePos, bikeQ, bikeS);
  const bikeFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(bikeQ).normalize();
  const bikeRight = new THREE.Vector3(-1, 0, 0).applyQuaternion(bikeQ).normalize();
  chaseCam.position
    .copy(bikePos)
    .addScaledVector(bikeFwd, -4.2)
    .addScaledVector(bikeRight, 1.45)
    .addScaledVector(new THREE.Vector3(0, 1, 0), 1.65);
  chaseCam.lookAt(bikePos.x, bikePos.y + 1.0, bikePos.z);
  chaseCam.updateMatrixWorld();

  const camNormal = chaseCam.matrixWorldInverse;
  for (const arm of cornerArms) {
    const viewUpperX = arm.uWorldX.clone().transformDirection(camNormal);
    const viewForeX = arm.fWorldX.clone().transformDirection(camNormal);
    assert.ok(
      viewUpperX.dot(viewForeX) > 0.9999,
      `rear 3/4 chase view side=${arm.side} must render sleeve and forearm aligned without seam twist`
    );
    assert.ok(arm.seamDot > 0.9999, `cornering side=${arm.side} elbow seam must stay aligned`);
    assert.ok(
      Math.abs(arm.elbow.x) <= Math.abs(arm.hand.x) + 0.008,
      `cornering side=${arm.side} elbow must stay tucked inline with bar width`
    );
  }

  // Dead-behind chase camera NDC projection confirms elbows stay strictly inside handlebar silhouette
  const rearCam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
  rearCam.position
    .copy(bikePos)
    .addScaledVector(bikeFwd, -4.2)
    .addScaledVector(new THREE.Vector3(0, 1, 0), 1.65);
  rearCam.lookAt(bikePos.x, bikePos.y + 1.0, bikePos.z);
  rearCam.updateMatrixWorld();
  const leftHandProj = cornerArms[0].handWorld.clone().project(rearCam);
  const rightHandProj = cornerArms[1].handWorld.clone().project(rearCam);
  const minHandNdcX = Math.min(leftHandProj.x, rightHandProj.x);
  const maxHandNdcX = Math.max(leftHandProj.x, rightHandProj.x);
  for (const arm of cornerArms) {
    const elbowProj = arm.elbowWorld.clone().project(rearCam);
    assert.ok(
      elbowProj.x >= minHandNdcX - 0.004 && elbowProj.x <= maxHandNdcX + 0.004,
      `dead-behind chase camera elbow NDC X (${elbowProj.x.toFixed(4)}) must stay tucked within bar grip span [${minHandNdcX.toFixed(4)}, ${maxHandNdcX.toFixed(4)}]`
    );
  }

  renderer.dispose();
});

test('PelotonRenderer3D decouples front wheel steer from spin, smooths corner heading/lean/steer, drives render-dt wheel spin, and preserves oblique spoke blur AA', () => {
  // 1. Strict parent-child forkSteerPivot -> frontWheelSpin hierarchy: axle vector is 100% invariant to spinAngle
  const idBikeMat = new THREE.Matrix4().identity();
  const steerTestRad = 0.22;
  const pivotMat = new THREE.Matrix4();
  composeForkSteerPivotMatrix(0.35, 0.50, steerTestRad, pivotMat);
  const expectedAxle = new THREE.Vector3(Math.cos(steerTestRad), 0, Math.sin(steerTestRad)).normalize();
  const frontMat = new THREE.Matrix4();
  const rearMat = new THREE.Matrix4();
  const fPos = new THREE.Vector3();
  const fQuat = new THREE.Quaternion();
  const fScale = new THREE.Vector3();
  const axleTmp = new THREE.Vector3();

  for (let k = 0; k < 24; k++) {
    const spin = (k / 24) * Math.PI * 2;
    composeFrontWheelWorldMatrix(idBikeMat, 0.35, 0.50, steerTestRad, spin, frontMat);
    frontMat.decompose(fPos, fQuat, fScale);
    assert.ok(Math.abs(fPos.y - 0.35) < 1e-6 && Math.abs(fPos.z - 0.50) < 1e-6);
    axleTmp.set(1, 0, 0).applyQuaternion(fQuat).normalize();
    const dotExpected = axleTmp.dot(expectedAxle);
    assert.ok(
      dotExpected > 0.999999,
      `front wheel axle must remain invariant across wheel spin (spin=${spin.toFixed(2)}, dot=${dotExpected.toFixed(7)})`
    );

    composeRearWheelWorldMatrix(idBikeMat, 0.35, -0.50, spin, rearMat);
    rearMat.decompose(fPos, fQuat, fScale);
    axleTmp.set(1, 0, 0).applyQuaternion(fQuat).normalize();
    assert.ok(
      Math.abs(axleTmp.z) < 1e-6 && axleTmp.x > 0.999999,
      `rear wheel axle must never experience steering yaw (axle.z=${axleTmp.z.toFixed(7)})`
    );
  }

  // 2. Smooth sweeping-turn cornering on PelotonRenderer3D: verify front wheel steer, zero rear steer, & smooth per-frame heading transitions
  const curvedCourse = makeCurvedCornerCourse(48);
  const curvedSpline = new CourseSpline3D(curvedCourse, { stepMeters: 2.5, leadInMeters: 0, leadOutMeters: 0 });
  const renderer = new PelotonRenderer3D(4);
  const bikeFrames = renderer.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
  const wheelRims = renderer.root.getObjectByName('peloton-wheel-rims') as THREE.InstancedMesh;

  const cornerRider = makeProTestRider({
    id: 'smooth-corner-rider',
    distance: 20,
    speed: 12.0,
    power: 320,
    targetRole: 'pull',
    posture: 'hoods',
  });

  const bikeMat = new THREE.Matrix4();
  const invBikeMat = new THREE.Matrix4();
  const localWheel = new THREE.Matrix4();
  const wPos = new THREE.Vector3();
  const wQ = new THREE.Quaternion();
  const wS = new THREE.Vector3();
  const bPos = new THREE.Vector3();
  const bQ = new THREE.Quaternion();
  const bS = new THREE.Vector3();

  let prevYawRad: number | null = null;
  let prevLeanRad: number | null = null;
  let prevSteerRad: number | null = null;
  let maxYawStepDelta = 0;
  let maxLeanStepDelta = 0;
  let maxSteerStepDelta = 0;

  const cornerDt = 1 / 60;
  for (let frame = 0; frame < 90; frame++) {
    cornerRider.distance += cornerRider.speed * cornerDt;
    renderer.update([cornerRider], curvedSpline, cornerRider.id, cornerDt, false, null, curvedSpline.totalDistanceM, [], null, curvedCourse);
    const st = renderer.getRiderVisualState(cornerRider.id)!;

    bikeFrames.getMatrixAt(0, bikeMat);
    bikeMat.decompose(bPos, bQ, bS);
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(bQ);
    const yawRad = Math.atan2(fwd.x, fwd.z);

    if (prevYawRad !== null && prevLeanRad !== null && prevSteerRad !== null) {
      let yawDelta = yawRad - prevYawRad;
      while (yawDelta > Math.PI) yawDelta -= Math.PI * 2;
      while (yawDelta < -Math.PI) yawDelta += Math.PI * 2;
      maxYawStepDelta = Math.max(maxYawStepDelta, Math.abs(yawDelta));
      maxLeanStepDelta = Math.max(maxLeanStepDelta, Math.abs(st.currentLean - prevLeanRad));
      maxSteerStepDelta = Math.max(maxSteerStepDelta, Math.abs(st.smoothSteerAngleRad - prevSteerRad));
    }
    prevYawRad = yawRad;
    prevLeanRad = st.currentLean;
    prevSteerRad = st.smoothSteerAngleRad;
  }

  const finalCornerState = renderer.getRiderVisualState(cornerRider.id)!;
  assert.ok(
    Math.abs(finalCornerState.smoothSteerAngleRad) > 0.015,
    `sweeping bend must produce non-zero smoothed front wheel steer angle (got ${finalCornerState.smoothSteerAngleRad.toFixed(4)} rad)`
  );
  assert.ok(
    maxYawStepDelta < 0.025 && maxLeanStepDelta < 0.02 && maxSteerStepDelta < 0.015,
    `sweeping bend kinematics must transition smoothly across spline segments (yaw=${maxYawStepDelta.toFixed(5)}, lean=${maxLeanStepDelta.toFixed(5)}, steer=${maxSteerStepDelta.toFixed(5)})`
  );

  // Verify live rear vs front wheel matrices in bike-local space
  bikeFrames.getMatrixAt(0, bikeMat);
  invBikeMat.copy(bikeMat).invert();
  wheelRims.getMatrixAt(0, rearMat); // rear slot
  localWheel.multiplyMatrices(invBikeMat, rearMat);
  localWheel.decompose(wPos, wQ, wS);
  const liveRearAxle = new THREE.Vector3(1, 0, 0).applyQuaternion(wQ).normalize();
  assert.ok(Math.abs(liveRearAxle.z) < 1e-5, `live rear wheel must have zero steering yaw (z=${liveRearAxle.z})`);

  wheelRims.getMatrixAt(1, frontMat); // front slot
  localWheel.multiplyMatrices(invBikeMat, frontMat);
  localWheel.decompose(wPos, wQ, wS);
  const liveFrontAxle = new THREE.Vector3(1, 0, 0).applyQuaternion(wQ).normalize();
  const measuredSteerYaw = Math.atan2(liveFrontAxle.z, liveFrontAxle.x);
  assert.ok(
    Math.abs(measuredSteerYaw - finalCornerState.smoothSteerAngleRad) < 1e-4,
    `live front wheel steer (${measuredSteerYaw.toFixed(4)}) must match smoothed steer angle (${finalCornerState.smoothSteerAngleRad.toFixed(4)})`
  );

  // 3. Render-framerate wheel spin advances monotonically even while rider.distance is fixed between sim ticks
  renderer.resetState();
  const flatCourse = makeFlatZeroCourse();
  const flatSpline = new CourseSpline3D(flatCourse);
  const quantRider = makeProTestRider({ id: 'quantized-spin', distance: 600, speed: 10.0 });
  renderer.update([quantRider], flatSpline, quantRider.id, cornerDt, false, null, flatSpline.totalDistanceM, [], null, flatCourse);

  const expectedStepRad = (10.0 / BIKE_WHEEL_RADIUS_M) * cornerDt;
  let prevSpin = renderer.getRiderVisualState(quantRider.id)!.wheelSpinAngle;
  for (let fIdx = 0; fIdx < 10; fIdx++) {
    // Deliberately keep quantRider.distance untouched between simulation ticks
    renderer.update([quantRider], flatSpline, quantRider.id, cornerDt, false, null, flatSpline.totalDistanceM, [], null, flatCourse);
    const curSpin = renderer.getRiderVisualState(quantRider.id)!.wheelSpinAngle;
    let delta = curSpin - prevSpin;
    if (delta < 0) delta += Math.PI * 2;
    assert.ok(
      Math.abs(delta - expectedStepRad) < 1e-4,
      `wheel spin must advance smoothly at render framerate without sim-tick stalling (got ${delta.toFixed(5)}, expected ${expectedStepRad.toFixed(5)})`
    );
    prevSpin = curSpin;
  }

  // Verify dt > 0.05s hiccup clamping and dt = 0 pause freeze
  renderer.update([quantRider], flatSpline, quantRider.id, 0.25, false, null, flatSpline.totalDistanceM, [], null, flatCourse);
  const afterSpikeSpin = renderer.getRiderVisualState(quantRider.id)!.wheelSpinAngle;
  let spikeDelta = afterSpikeSpin - prevSpin;
  if (spikeDelta < 0) spikeDelta += Math.PI * 2;
  const maxAllowedSpike = (10.0 / BIKE_WHEEL_RADIUS_M) * 0.05 + 1e-4;
  assert.ok(
    spikeDelta <= maxAllowedSpike && spikeDelta > maxAllowedSpike - 0.05,
    `wheel spin dt must clamp at 0.05s on frame spikes (got ${spikeDelta.toFixed(4)}, max ${maxAllowedSpike.toFixed(4)})`
  );

  renderer.update([quantRider], flatSpline, quantRider.id, 0, false, null, flatSpline.totalDistanceM, [], null, flatCourse);
  const pausedSpin = renderer.getRiderVisualState(quantRider.id)!.wheelSpinAngle;
  assert.equal(pausedSpin, afterSpikeSpin, 'paused frame (dt=0) must freeze wheel spin');

  // 4. Verify v2 oblique spoke blur shader preserves fwidth AA, view-angle attenuation, and fog
  const wheelSpokes = renderer.root.getObjectByName('peloton-wheel-spokes') as THREE.InstancedMesh;
  const spokeMat = wheelSpokes.material as THREE.MeshBasicMaterial;
  const fakeShader = {
    vertexShader: THREE.ShaderLib.basic.vertexShader,
    fragmentShader: THREE.ShaderLib.basic.fragmentShader,
    uniforms: {},
  };
  spokeMat.onBeforeCompile(
    fakeShader as unknown as THREE.WebGLProgramParametersWithUniforms,
    {} as THREE.WebGLRenderer
  );
  assert.ok(fakeShader.vertexShader.includes('vWheelNormalView'), 'vertex shader must export view-space wheel axle normal');
  assert.ok(fakeShader.fragmentShader.includes('fwidth('), 'fragment shader must apply fwidth AA for oblique views');
  assert.ok(fakeShader.fragmentShader.includes('obliqueSpokeAtten'), 'fragment shader must attenuate grazing oblique spokes');
  assert.ok(fakeShader.fragmentShader.includes('#include <fog_fragment>'), 'fragment shader must preserve fog');

  let instancedCount = 0;
  renderer.root.traverse((obj) => {
    if ((obj as THREE.InstancedMesh).isInstancedMesh) instancedCount++;
  });
  assert.equal(
    instancedCount,
    15,
    'must preserve strict 15-InstancedMesh budget (+1 instanced tire contact shadows)'
  );

  renderer.dispose();
});

function makeStraightIntoCornerCourse(
  turnSign: 1 | -1,
  radiusM = 28,
  leadStraightM = 140,
  arcRad = Math.PI * 1.15,
  exitStraightM = 160
): CourseRoute {
  const lat0 = 45.0;
  const lon0 = 6.0;
  const metersPerDegLat = 111194.92664455873;
  const cos45 = Math.cos((lat0 * Math.PI) / 180);
  const trackPoints: GpxTrackPoint[] = [];
  const stepM = 4.0;
  let cumDist = 0;
  let eastM = 0;
  let northM = 0;

  // 1. Entry straight heading North (+northM)
  const leadSteps = Math.round(leadStraightM / stepM);
  for (let i = 0; i <= leadSteps; i++) {
    northM = i * stepM;
    cumDist = northM;
    trackPoints.push({
      lat: lat0 + northM / metersPerDegLat,
      lon: lon0 + eastM / (metersPerDegLat * cos45),
      ele: 600 - cumDist * 0.06,
      cumulativeDistanceMeters: cumDist,
    });
  }

  // 2. Constant-radius arc turning right (+eastM) when turnSign === +1, or left (-eastM) when turnSign === -1
  const arcLenM = radiusM * arcRad;
  const arcSteps = Math.max(16, Math.round(arcLenM / stepM));
  const arcStartNorth = northM;
  const arcStartEast = eastM;
  for (let i = 1; i <= arcSteps; i++) {
    const theta = (i / arcSteps) * arcRad;
    eastM = arcStartEast + turnSign * radiusM * (1 - Math.cos(theta));
    northM = arcStartNorth + radiusM * Math.sin(theta);
    cumDist += arcLenM / arcSteps;
    trackPoints.push({
      lat: lat0 + northM / metersPerDegLat,
      lon: lon0 + eastM / (metersPerDegLat * cos45),
      ele: 600 - cumDist * 0.06,
      cumulativeDistanceMeters: cumDist,
    });
  }

  // 3. Exit straight along tangent at end of arc
  const endTanEast = turnSign * Math.sin(arcRad);
  const endTanNorth = Math.cos(arcRad);
  const exitSteps = Math.round(exitStraightM / stepM);
  const exitStartEast = eastM;
  const exitStartNorth = northM;
  for (let i = 1; i <= exitSteps; i++) {
    const s = i * stepM;
    eastM = exitStartEast + endTanEast * s;
    northM = exitStartNorth + endTanNorth * s;
    cumDist += stepM;
    trackPoints.push({
      lat: lat0 + northM / metersPerDegLat,
      lon: lon0 + eastM / (metersPerDegLat * cos45),
      ele: 600 - cumDist * 0.06,
      cumulativeDistanceMeters: cumDist,
    });
  }

  return {
    id: `test-corner-${turnSign > 0 ? 'right' : 'left'}-r${radiusM}`,
    name: `Test Tight Corner ${turnSign > 0 ? 'Right' : 'Left'}`,
    description: 'Straight -> tight corner -> straight for high-speed corner tuck verification',
    totalDistanceKm: cumDist / 1000,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 'desc',
        name: 'Descent',
        startKm: 0,
        endKm: cumDist / 1000,
        description: '',
        avgGradient: -0.06,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: trackPoints,
  } as unknown as CourseRoute;
}

test('High-speed tight-cornering pure kinematics: physics lean, shortest-path crank parking, 3D knee apex flare, and detail gating', () => {
  // 1. Physics lean formula atan(v^2 * k / 9.81) clamped at ±42°
  const leanModerate = computePhysicsTargetLeanRad(14.0, 1 / 48);
  const expectedModerate = Math.atan((14 * 14) / (48 * 9.81));
  assert.ok(Math.abs(leanModerate - expectedModerate) < 1e-6);

  const leanExtremeRight = computePhysicsTargetLeanRad(22.0, 1 / 12);
  assert.ok(Math.abs(leanExtremeRight - MAX_CORNER_LEAN_RAD) < 1e-6);
  const leanExtremeLeft = computePhysicsTargetLeanRad(22.0, -1 / 12);
  assert.ok(Math.abs(leanExtremeLeft + MAX_CORNER_LEAN_RAD) < 1e-6);

  // 2. Forward-pedal capture + <=10 deg backward grace settle
  const dt = 1 / 60;
  // Approaching 0 (right turn) from 1.9π must rotate FORWARD toward 0 without overshooting
  const startNearTwoPi = 1.9 * Math.PI;
  const steppedFwd = stepCornerCrankAngle(startNearTwoPi, 0.25, 0.8, 1, dt);
  const deltaFwd = wrapShortestAngleDelta(steppedFwd - startNearTwoPi);
  assert.ok(
    deltaFwd > 0 && deltaFwd < 0.1 * Math.PI,
    `right turn from 1.9π must pedal forward smoothly toward 0 (got delta=${deltaFwd.toFixed(5)})`
  );
  // Just past 0 within <=10° grace window (6°) gently settles BACKWARD toward 0
  const startInGrace = (6 * Math.PI) / 180;
  const steppedGraceBack = stepCornerCrankAngle(startInGrace, 0.25, 0.8, 1, dt);
  const deltaGraceBack = wrapShortestAngleDelta(steppedGraceBack - startInGrace);
  assert.ok(
    deltaGraceBack < 0 && Math.abs(deltaGraceBack) < startInGrace,
    `within <=10° past 0 must gently settle backward toward 0 (got delta=${deltaGraceBack.toFixed(5)})`
  );
  // Outside the 10° grace window (0.1π = 18° past 0) must pedal FORWARD around the stroke instead of spinning backward
  const steppedPastGrace = stepCornerCrankAngle(0.1 * Math.PI, 0.25, 0.8, 1, dt);
  const deltaPastGrace = wrapShortestAngleDelta(steppedPastGrace - 0.1 * Math.PI);
  assert.ok(
    deltaPastGrace > 0,
    `outside 10° grace window (18° past 0) must pedal forward cleanly (got delta=${deltaPastGrace.toFixed(5)})`
  );
  // Left turn parks at π (right/outside 6 o'clock, left/inside 12 o'clock)
  let leftAngle = 0.2;
  for (let k = 0; k < 60; k++) {
    leftAngle = stepCornerCrankAngle(leftAngle, 0.18, 0.9, -1, dt);
  }
  assert.ok(
    Math.abs(wrapShortestAngleDelta(leftAngle - Math.PI)) < 0.01,
    `left turn must converge to π (got ${leftAngle.toFixed(4)})`
  );
  // Exit resumes directly from current angle without resetting
  const resumed = stepCornerCrankAngle(leftAngle, 0.15, 0.05, -1, dt);
  assert.ok(
    Math.abs(wrapShortestAngleDelta(resumed - (leftAngle + 0.15))) < 1e-6,
    'exiting corner tuck must resume cadence advancement directly from parked crank angle'
  );

  // 3. 3D analytical leg IK preserves exact thigh & calf lengths across 0..18cm knee flare
  const hip = new THREE.Vector3(-0.055, 1.07, -0.18);
  const ankle = new THREE.Vector3(-0.115, 0.525, -0.15); // 12 o'clock raised inside pedal
  const kneeNeutral = new THREE.Vector3();
  const kneeFlared = new THREE.Vector3();
  const L1 = 0.452;
  const L2 = 0.442;
  solveLegTwoBoneIK(hip, ankle, -1, L1, L2, 0, kneeNeutral);
  solveLegTwoBoneIK(hip, ankle, -1, L1, L2, 0.15, kneeFlared);

  assert.ok(Math.abs(kneeNeutral.distanceTo(hip) - L1) < 1e-5);
  assert.ok(Math.abs(kneeNeutral.distanceTo(ankle) - L2) < 1e-5);
  assert.ok(Math.abs(kneeFlared.distanceTo(hip) - L1) < 1e-5);
  assert.ok(Math.abs(kneeFlared.distanceTo(ankle) - L2) < 1e-5);
  const flareLatDeltaM = kneeNeutral.x - kneeFlared.x; // side=-1 flares toward -X (right apex)
  assert.ok(
    flareLatDeltaM >= 0.12 && flareLatDeltaM <= 0.18,
    `inside knee apex flare must open 12-18cm toward turn apex (got ${(flareLatDeltaM * 100).toFixed(1)}cm)`
  );

  // 4. Graphics detail level gating scales
  const dFull = resolveCorneringDetailScales(2);
  const dMed = resolveCorneringDetailScales(1);
  const dLow = resolveCorneringDetailScales(0);
  assert.equal(dFull.kneeFlareScale, 1.0);
  assert.equal(dFull.heelDropScale, 1.0);
  assert.equal(dFull.headCounterRollScale, 1.0);
  assert.ok(dMed.kneeFlareScale > 0 && dMed.kneeFlareScale < 1);
  assert.equal(dLow.kneeFlareScale, 0);
  assert.equal(dLow.heelDropScale, 0);
  assert.equal(dLow.headCounterRollScale, 0);
});

test('PelotonRenderer3D tight-cornering rig: anticipation lookahead, crank lock, body counter-angulation, knee flare, heel drop, drops hands, gaze, exit resume & LOD gating', () => {
  const rightCourse = makeStraightIntoCornerCourse(1, 26, 140, Math.PI * 1.15, 160);
  const rightSpline = new CourseSpline3D(rightCourse, { stepMeters: 2.5, leadInMeters: 0, leadOutMeters: 0 });
  const leftCourse = makeStraightIntoCornerCourse(-1, 26, 140, Math.PI * 1.15, 160);
  const leftSpline = new CourseSpline3D(leftCourse, { stepMeters: 2.5, leadInMeters: 0, leadOutMeters: 0 });

  // Verify CourseSpline3D anticipation lookahead detects upcoming sharp bend 10-15m before entry
  const curvSample = createTurnCurvatureSample3D();
  rightSpline.sampleAnticipatedTurnCurvature(132, 12.5, 6.5, curvSample);
  assert.ok(
    curvSample.ahead > curvSample.current * 1.3 && curvSample.combined > curvSample.current,
    `lookahead must anticipate upcoming bend before apex (now=${curvSample.current.toFixed(4)}, ahead=${curvSample.ahead.toFixed(4)}, combined=${curvSample.combined.toFixed(4)})`
  );

  const renderer = new PelotonRenderer3D(4);
  const bikeFrames = renderer.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
  const pelvisMesh = renderer.root.getObjectByName('peloton-pelvis') as THREE.InstancedMesh;
  const torsoMesh = renderer.root.getObjectByName('peloton-torso') as THREE.InstancedMesh;
  const headMesh = renderer.root.getObjectByName('peloton-head') as THREE.InstancedMesh;
  const upperArms = renderer.root.getObjectByName('peloton-upper-arms') as THREE.InstancedMesh;
  const forearms = renderer.root.getObjectByName('peloton-forearms') as THREE.InstancedMesh;
  const thighs = renderer.root.getObjectByName('peloton-thighs') as THREE.InstancedMesh;
  const calves = renderer.root.getObjectByName('peloton-calves') as THREE.InstancedMesh;
  const shoes = renderer.root.getObjectByName('peloton-socks-shoes') as THREE.InstancedMesh;

  const dt = 1 / 60;
  const simCadenceStep = (90 / 60) * Math.PI * 2 * dt;

  // A. Slow uphill switchback (< 6.5 m/s) on tight 26m bend must NOT trigger corner tuck
  const slowClimber = makeProTestRider({
    id: 'slow-switchback',
    distance: 155,
    speed: 4.8,
    power: 330,
    cadence: 85,
    currentGradient: 0.08,
    pedalAngle: 0.9,
  });
  for (let f = 0; f < 90; f++) {
    slowClimber.distance += slowClimber.speed * dt;
    slowClimber.pedalAngle = (slowClimber.pedalAngle + simCadenceStep) % (Math.PI * 2);
    renderer.update([slowClimber], rightSpline, slowClimber.id, dt, false, null, rightSpline.totalDistanceM, [], null, rightCourse);
  }
  const slowState = renderer.getRiderVisualState(slowClimber.id)!;
  assert.equal(slowState.cornerTuckActive, false, 'slow uphill switchback (<6.5 m/s) must never enter corner tuck');
  assert.equal(slowState.cornerTuckWeight, 0, 'slow uphill switchback must keep cornerTuckWeight === 0');

  // Helper to inspect full cornering posture in bike-local coordinates on right or left high-speed corner
  const inspectCornerApex = (
    spline: CourseSpline3D,
    course: CourseRoute,
    turnSign: 1 | -1,
    qualityTier: 'high' | 'low',
    useDistantCam: boolean
  ) => {
    renderer.resetState();
    renderer.setGraphicsPreset(qualityTier);
    const rider = makeProTestRider({
      id: `fast-${turnSign > 0 ? 'right' : 'left'}-${qualityTier}`,
      isPlayer: !useDistantCam,
      distance: 120,
      speed: 15.5, // ~55.8 km/h into R=26m bend -> atan(15.5^2 / (26*9.81)) = 43.3° -> clamped to 42°
      power: 240,
      cadence: 90,
      targetRole: 'auto',
      posture: 'hoods',
      pedalAngle: 1.4,
    });

    // Advance from straight approach (120m) into middle of tight arc (~175m)
    let triggeredBeforeEntryM: number | null = null;
    for (let f = 0; f < 220; f++) {
      rider.distance += rider.speed * dt;
      rider.pedalAngle = (rider.pedalAngle + simCadenceStep) % (Math.PI * 2);
      const camFrame = createRoadFrame3D();
      spline.sampleRoadFrame(Math.max(0, rider.distance - (useDistantCam ? 90 : 5)), 0, camFrame);
      const camCull = {
        posX: camFrame.position.x,
        posY: camFrame.position.y + 2.2,
        posZ: camFrame.position.z,
        fwdX: camFrame.tangent.x,
        fwdY: camFrame.tangent.y,
        fwdZ: camFrame.tangent.z,
        mode: 'chase' as const,
        active: true,
      };
      renderer.update(
        [rider],
        spline,
        useDistantCam ? 'other-focus' : rider.id,
        dt,
        false,
        null,
        spline.totalDistanceM,
        [],
        null,
        course,
        camCull
      );
      const st = renderer.getRiderVisualState(rider.id)!;
      if (triggeredBeforeEntryM === null && st.cornerTuckActive) {
        triggeredBeforeEntryM = rider.distance;
      }
    }

    const st = renderer.getRiderVisualState(rider.id)!;
    const bikeMat = new THREE.Matrix4();
    const invBikeMat = new THREE.Matrix4();
    const m = new THREE.Matrix4();
    const localM = new THREE.Matrix4();
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();

    bikeFrames.getMatrixAt(0, bikeMat);
    invBikeMat.copy(bikeMat).invert();

    // Pelvis lateral shift in bike-local X
    pelvisMesh.getMatrixAt(0, m);
    localM.multiplyMatrices(invBikeMat, m);
    localM.decompose(p, q, s);
    const pelvisLocalX = p.x;

    // Torso counter-roll in bike-local frame (around +Z)
    torsoMesh.getMatrixAt(0, m);
    localM.multiplyMatrices(invBikeMat, m);
    localM.decompose(p, q, s);
    const torsoLocalRight = new THREE.Vector3(1, 0, 0).applyQuaternion(q).normalize();
    const torsoLocalRollRad = Math.atan2(torsoLocalRight.y, torsoLocalRight.x);

    // Head yaw & horizon counter-roll in bike-local frame
    headMesh.getMatrixAt(0, m);
    localM.multiplyMatrices(invBikeMat, m);
    localM.decompose(p, q, s);
    const headFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q).normalize();
    const headRight = new THREE.Vector3(1, 0, 0).applyQuaternion(q).normalize();
    const headYawRad = Math.atan2(headFwd.x, headFwd.z);
    // Project head lateral axis onto bike XY plane to measure counter-roll around Z
    const headRollRad = Math.atan2(headRight.y, headRight.x);

    // Limbs (s=0 is left/+X, s=1 is right/-X)
    const outsideSlot = turnSign > 0 ? 0 : 1;
    const insideSlot = turnSign > 0 ? 1 : 0;

    // Outside shoe position & pitch (negative = heel down)
    shoes.getMatrixAt(outsideSlot, m);
    localM.multiplyMatrices(invBikeMat, m);
    localM.decompose(p, q, s);
    const outsideAnkleY = p.y;
    const outsideShoeFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q).normalize();
    const outsideFootPitchDeg = (Math.atan2(-outsideShoeFwd.y, outsideShoeFwd.z) * 180) / Math.PI;

    // Inside shoe position (should be raised at 12 o'clock)
    shoes.getMatrixAt(insideSlot, m);
    localM.multiplyMatrices(invBikeMat, m);
    localM.decompose(p, q, s);
    const insideAnkleY = p.y;

    // Inside knee position (start of calf segment = knee) & inside hip (start of thigh segment)
    thighs.getMatrixAt(insideSlot, m);
    localM.multiplyMatrices(invBikeMat, m);
    localM.decompose(p, q, s);
    const insideHipPos = p.clone();
    calves.getMatrixAt(insideSlot, m);
    localM.multiplyMatrices(invBikeMat, m);
    localM.decompose(p, q, s);
    const insideKneePos = p.clone();

    // Arm lengths, elbow angles, drop hand positions & seam alignment
    const readArm = (slot: number) => {
      upperArms.getMatrixAt(slot, m);
      localM.multiplyMatrices(invBikeMat, m);
      const uP = new THREE.Vector3();
      const uQ = new THREE.Quaternion();
      const uS = new THREE.Vector3();
      localM.decompose(uP, uQ, uS);
      const uX = new THREE.Vector3(1, 0, 0).applyQuaternion(uQ).normalize();
      const uY = new THREE.Vector3(0, 1, 0).applyQuaternion(uQ).normalize();

      forearms.getMatrixAt(slot, m);
      localM.multiplyMatrices(invBikeMat, m);
      const fP = new THREE.Vector3();
      const fQ = new THREE.Quaternion();
      const fS = new THREE.Vector3();
      localM.decompose(fP, fQ, fS);
      const fX = new THREE.Vector3(1, 0, 0).applyQuaternion(fQ).normalize();
      const fY = new THREE.Vector3(0, 1, 0).applyQuaternion(fQ).normalize();
      const handP = fP.clone().addScaledVector(fY, fS.y);
      return {
        seamDot: uX.dot(fX),
        reachDist: uP.distanceTo(handP),
        handPos: handP,
      };
    };

    const outsideArm = readArm(outsideSlot);
    const insideArm = readArm(insideSlot);

    return {
      rider,
      st,
      triggeredBeforeEntryM,
      pelvisLocalX,
      torsoLocalRollRad,
      headYawRad,
      headRollRad,
      outsideAnkleY,
      insideAnkleY,
      outsideFootPitchDeg,
      insideHipPos,
      insideKneePos,
      outsideArm,
      insideArm,
    };
  };

  // B. High-quality RIGHT turn apex verification
  const rightRes = inspectCornerApex(rightSpline, rightCourse, 1, 'high', false);
  assert.ok(
    rightRes.triggeredBeforeEntryM !== null && rightRes.triggeredBeforeEntryM < 142,
    `anticipation lookahead must trigger corner tuck before hitting 140m apex entry (triggered at ${rightRes.triggeredBeforeEntryM?.toFixed(1)}m)`
  );
  assert.ok(rightRes.st.cornerTuckWeight > 0.95, `must reach full cornerTuckWeight (got ${rightRes.st.cornerTuckWeight.toFixed(3)})`);
  assert.equal(rightRes.st.cornerTurnDir, 1);
  assert.ok(
    rightRes.st.currentLean > 0.65 && rightRes.st.currentLean <= MAX_CORNER_LEAN_RAD + 1e-4,
    `tight right descent must lean bike ~38-42° (got ${(rightRes.st.currentLean * 180 / Math.PI).toFixed(1)}°)`
  );
  // Outside (left) foot down at 6 o'clock, inside (right) foot up at 12 o'clock (~35cm separation)
  assert.ok(
    rightRes.insideAnkleY - rightRes.outsideAnkleY > 0.30,
    `right turn must park left/outside foot at 6 o'clock and right/inside foot at 12 o'clock (ΔY=${(rightRes.insideAnkleY - rightRes.outsideAnkleY).toFixed(3)}m)`
  );
  // Lateral hip shift ~4-6cm toward outside (+X on right turn)
  assert.ok(
    rightRes.pelvisLocalX >= 0.038 && rightRes.pelvisLocalX <= CORNER_HIP_SHIFT_MAX_M + 0.015,
    `right turn must shift pelvis ~4-6cm toward outside +X (got ${(rightRes.pelvisLocalX * 100).toFixed(2)}cm)`
  );
  // Torso counter-roll ~22-28% of bikeLeanAngle back toward vertical (negative roll on +lean right turn)
  const rightTorsoRatio = -rightRes.torsoLocalRollRad / rightRes.st.currentLean;
  assert.ok(
    rightTorsoRatio >= 0.21 && rightTorsoRatio <= 0.29,
    `torso counter-roll must be ~22-28% of bikeLeanAngle (got ${(rightTorsoRatio * 100).toFixed(1)}%)`
  );
  // Outside heel drop ~5-8° below toe (negative foot pitch)
  assert.ok(
    rightRes.outsideFootPitchDeg <= -4.5 && rightRes.outsideFootPitchDeg >= -8.5,
    `outside 6 o'clock shoe must drop heel ~5-8° below toe (got ${rightRes.outsideFootPitchDeg.toFixed(2)}°)`
  );
  // Inside knee apex flare toward right (-X) by ~12-18cm relative to hip
  const rightKneeFlareM = rightRes.insideHipPos.x - rightRes.insideKneePos.x;
  assert.ok(
    rightKneeFlareM >= 0.12 && rightKneeFlareM <= 0.22,
    `right turn inside knee must flare ~12-18cm toward -X apex (got ${(rightKneeFlareM * 100).toFixed(1)}cm)`
  );
  // Hands blended down to drops
  assert.ok(
    Math.abs(rightRes.outsideArm.handPos.y - CORNER_DROPS_HAND_Y) < 0.025 &&
      Math.abs(rightRes.outsideArm.handPos.z - CORNER_DROPS_HAND_Z) < 0.025,
    `hands must move smoothly to drops (got y=${rightRes.outsideArm.handPos.y.toFixed(3)}, z=${rightRes.outsideArm.handPos.z.toFixed(3)})`
  );
  // Shared arm-plane basis (zero axial twist) & inside arm straighter than outside arm
  assert.ok(rightRes.outsideArm.seamDot > 0.9999 && rightRes.insideArm.seamDot > 0.9999);
  assert.ok(
    rightRes.insideArm.reachDist > rightRes.outsideArm.reachDist + 0.015,
    `inside arm must extend straighter than outside arm (inside=${rightRes.insideArm.reachDist.toFixed(3)}m, outside=${rightRes.outsideArm.reachDist.toFixed(3)}m)`
  );
  // Head look-through 15-25° into right turn (negative yaw around +Y) & 45-60% horizon counter-roll
  const rightHeadYawDeg = (-rightRes.headYawRad * 180) / Math.PI;
  assert.ok(
    rightHeadYawDeg >= 14.5 && rightHeadYawDeg <= 26.0,
    `head must yaw 15-25° into right turn (got ${rightHeadYawDeg.toFixed(1)}°)`
  );
  const rightHeadRollRatio = -rightRes.headRollRad / rightRes.st.currentLean;
  assert.ok(
    rightHeadRollRatio >= 0.45 && rightHeadRollRatio <= 0.62,
    `head must counter-roll 45-60% of bikeLeanAngle toward horizon (got ${(rightHeadRollRatio * 100).toFixed(1)}%)`
  );

  // C. High-quality LEFT turn symmetry check (right/outside 6 o'clock, left/inside 12 o'clock & +X knee flare)
  const leftRes = inspectCornerApex(leftSpline, leftCourse, -1, 'high', false);
  assert.equal(leftRes.st.cornerTurnDir, -1);
  assert.ok(leftRes.st.currentLean < -0.65);
  assert.ok(leftRes.insideAnkleY - leftRes.outsideAnkleY > 0.30, 'left turn must park right/outside foot down and left/inside foot up');
  assert.ok(leftRes.pelvisLocalX <= -0.038, `left turn must shift pelvis toward outside -X (got ${(leftRes.pelvisLocalX * 100).toFixed(2)}cm)`);
  assert.ok(leftRes.outsideFootPitchDeg <= -4.5 && leftRes.outsideFootPitchDeg >= -8.5);
  const leftKneeFlareM = leftRes.insideKneePos.x - leftRes.insideHipPos.x; // flares toward +X left apex
  assert.ok(leftKneeFlareM >= 0.12 && leftKneeFlareM <= 0.22, `left turn inside knee must flare toward +X apex (got ${(leftKneeFlareM * 100).toFixed(1)}cm)`);
  const leftHeadYawDeg = (leftRes.headYawRad * 180) / Math.PI;
  assert.ok(leftHeadYawDeg >= 14.5 && leftHeadYawDeg <= 26.0, `head must yaw 15-25° into left turn (got ${leftHeadYawDeg.toFixed(1)}°)`);

  // D. Seamless exit onto exit straight: cornerTuckWeight decays to 0 and crank resumes smoothly without snapping
  const exitRider = rightRes.rider;
  // Re-run right apex briefly on rightSpline then continue through exit straight
  const rightAgain = inspectCornerApex(rightSpline, rightCourse, 1, 'high', false);
  const rExit = rightAgain.rider;
  let prevVisualCrank = rightAgain.st.visualCrankAngle;
  let maxCrankStepRad = 0;
  for (let f = 0; f < 420; f++) {
    rExit.distance += rExit.speed * dt;
    rExit.pedalAngle = (rExit.pedalAngle + simCadenceStep) % (Math.PI * 2);
    renderer.update([rExit], rightSpline, rExit.id, dt, false, null, rightSpline.totalDistanceM, [], null, rightCourse);
    const curCrank = renderer.getRiderVisualState(rExit.id)!.visualCrankAngle;
    const stepDelta = Math.abs(wrapShortestAngleDelta(curCrank - prevVisualCrank));
    if (stepDelta > maxCrankStepRad) maxCrankStepRad = stepDelta;
    prevVisualCrank = curCrank;
  }
  const exitedSt = renderer.getRiderVisualState(rExit.id)!;
  assert.equal(exitedSt.cornerTuckActive, false, 'rider must exit corner tuck on exit straight');
  assert.ok(exitedSt.cornerTuckWeight < 0.01, `cornerTuckWeight must decay to 0 on exit straight (got ${exitedSt.cornerTuckWeight.toFixed(4)})`);
  assert.ok(
    maxCrankStepRad < simCadenceStep * 2.2,
    `resuming cadence on corner exit must never snap/reset crank phase (maxStep=${maxCrankStepRad.toFixed(4)} rad)`
  );
  assert.ok(exitRider.id.length > 0);

  // E. Low preset distant rider: keeps core bike lean & outside-foot-down crank park, gates off fine knee flare, heel drop & head counter-roll
  const lowRes = inspectCornerApex(rightSpline, rightCourse, 1, 'low', true);
  assert.ok(lowRes.st.currentLean > 0.65, 'Low preset distant rider must still lean bike fully into corner');
  assert.ok(
    lowRes.insideAnkleY - lowRes.outsideAnkleY > 0.30,
    'Low preset distant rider must still park outside foot down at 6 o’clock'
  );
  assert.ok(
    lowRes.outsideFootPitchDeg > 8.0,
    `Low preset distant rider must gate off fine outside heel drop (got ${lowRes.outsideFootPitchDeg.toFixed(1)}°)`
  );
  const lowKneeFlareM = lowRes.insideHipPos.x - lowRes.insideKneePos.x;
  assert.ok(
    lowKneeFlareM < 0.08,
    `Low preset distant rider must gate off fine inside knee apex flare (got ${(lowKneeFlareM * 100).toFixed(1)}cm)`
  );
  assert.ok(
    Math.abs(lowRes.headRollRad) < 0.02,
    `Low preset distant rider must gate off head horizon counter-roll (got ${lowRes.headRollRad.toFixed(4)} rad)`
  );
  assert.ok(CORNER_TUCK_ENTER_LEAN_RAD > CORNER_TUCK_EXIT_LEAN_RAD, 'hysteresis enter threshold must exceed exit threshold');
  assert.ok(
    Math.abs((CORNER_TUCK_ENTER_LEAN_RAD * 180) / Math.PI - 22.0) < 0.2,
    `CORNER_TUCK_ENTER_LEAN_RAD must be ~22.0° (got ${((CORNER_TUCK_ENTER_LEAN_RAD * 180) / Math.PI).toFixed(1)}°)`
  );
  assert.ok(
    Math.abs((CORNER_TUCK_EXIT_LEAN_RAD * 180) / Math.PI - 17.5) < 0.2,
    `CORNER_TUCK_EXIT_LEAN_RAD must be ~17.5° (got ${((CORNER_TUCK_EXIT_LEAN_RAD * 180) / Math.PI).toFixed(1)}°)`
  );

  // Moderate curve (producing ~20.5° lean) must NOT trigger corner tuck so riders maintain continuous pedaling
  const modSpline = rightSpline;
  const modRider = makeProTestRider({
    id: 'mod-curve-rider',
    distance: 120,
    speed: 9.7, // 9.7 m/s into R=26m produces ~20.2° lean (< 22.0° threshold)
    power: 250,
    cadence: 90,
    pedalAngle: 1.0,
  });
  let modEverTucked = false;
  for (let f = 0; f < 180; f++) {
    modRider.distance += modRider.speed * dt;
    modRider.pedalAngle = (modRider.pedalAngle + simCadenceStep) % (Math.PI * 2);
    renderer.update([modRider], modSpline, modRider.id, dt, false, null, modSpline.totalDistanceM, [], null, rightCourse);
    if (modRider.isCornerCoasting) modEverTucked = true;
  }
  assert.equal(modEverTucked, false, 'moderate ~20° lean curve must keep pedaling and NEVER trigger corner tuck');

  // F. Frame-exact isCornerCoasting sync: true while cranks are parked (even for culled off-camera riders), false on straight exit
  renderer.resetState();
  renderer.setGraphicsPreset('high');
  const syncRiders = [
    makeProTestRider({
      id: 'visible-rider',
      isPlayer: true,
      distance: 120,
      speed: 15.5,
      power: 240,
      cadence: 90,
      targetRole: 'auto',
      posture: 'hoods',
      pedalAngle: 1.4,
    }),
    makeProTestRider({
      id: 'offscreen-rider',
      isPlayer: false,
      distance: 122,
      speed: 15.5,
      power: 240,
      cadence: 90,
      targetRole: 'auto',
      posture: 'hoods',
      pedalAngle: 1.4,
    }),
  ];
  // Set up camera culling that keeps visible-rider in view (as focus) while culling offscreen-rider far behind camera
  const cullingBehind = {
    active: true,
    mode: 'chase' as const,
    posX: 0,
    posY: 5,
    posZ: -5000,
    fwdX: 0,
    fwdY: 0,
    fwdZ: -1,
  };
  let sawVisibleCornerCoast = false;
  let sawOffscreenCornerCoast = false;
  for (let f = 0; f < 220; f++) {
    syncRiders[0].distance += syncRiders[0].speed * dt;
    syncRiders[1].distance += syncRiders[1].speed * dt;
    renderer.update(
      syncRiders,
      rightSpline,
      syncRiders[0].id,
      dt,
      false,
      null,
      rightSpline.totalDistanceM,
      [],
      null,
      rightCourse,
      cullingBehind
    );
    if (syncRiders[0].isCornerCoasting) sawVisibleCornerCoast = true;
    if (syncRiders[1].isCornerCoasting) sawOffscreenCornerCoast = true;
  }
  assert.equal(sawVisibleCornerCoast, true, 'visible rider must set isCornerCoasting=true during tight corner tuck');
  assert.equal(sawOffscreenCornerCoast, true, 'culled off-camera rider must also set isCornerCoasting=true during tight corner tuck');

  // Continue onto exit straight and verify isCornerCoasting clears as pedaling resumes
  for (let f = 0; f < 420; f++) {
    syncRiders[0].distance += syncRiders[0].speed * dt;
    syncRiders[1].distance += syncRiders[1].speed * dt;
    renderer.update(
      syncRiders,
      rightSpline,
      syncRiders[0].id,
      dt,
      false,
      null,
      rightSpline.totalDistanceM,
      [],
      null,
      rightCourse,
      cullingBehind
    );
  }
  assert.equal(syncRiders[0].isCornerCoasting, false, 'visible rider must clear isCornerCoasting once pedaling resumes on exit straight');
  assert.equal(syncRiders[1].isCornerCoasting, false, 'off-camera rider must clear isCornerCoasting once pedaling resumes on exit straight');

  // G. High-speed tight corner on a climb (>= +2.0% grade) must NEVER trigger tight-cornering tuck or 0W coasting
  renderer.resetState();
  const fastClimber = makeProTestRider({
    id: 'fast-climb-corner',
    isPlayer: true,
    distance: 120,
    speed: 10.5, // ~37.8 km/h (>6.5 m/s) into R=26m bend (~23.4° lean > 19° enter threshold!)
    power: 420,
    cadence: 92,
    currentGradient: 0.045, // +4.5% climb
    pedalAngle: 0.7,
  });
  let climberEverTucked = false;
  let climberEverCornerCoasted = false;
  let prevClimbCrank = fastClimber.pedalAngle;
  let crankAdvancedFrames = 0;
  for (let f = 0; f < 220; f++) {
    fastClimber.distance += fastClimber.speed * dt;
    fastClimber.pedalAngle = (fastClimber.pedalAngle + simCadenceStep) % (Math.PI * 2);
    renderer.update(
      [fastClimber],
      rightSpline,
      fastClimber.id,
      dt,
      false,
      null,
      rightSpline.totalDistanceM,
      [],
      null,
      rightCourse
    );
    const st = renderer.getRiderVisualState(fastClimber.id)!;
    if (st.cornerTuckActive || st.cornerTuckWeight > 0) climberEverTucked = true;
    if (fastClimber.isCornerCoasting) climberEverCornerCoasted = true;
    if (Math.abs(st.visualCrankAngle - prevClimbCrank) > 0.01) crankAdvancedFrames++;
    prevClimbCrank = st.visualCrankAngle;
  }
  assert.equal(
    climberEverTucked,
    false,
    'fast rider on a +4.5% climb must NEVER enter tight-cornering tuck animation'
  );
  assert.equal(
    climberEverCornerCoasted,
    false,
    'fast rider on a +4.5% climb must NEVER set isCornerCoasting=true'
  );
  assert.ok(
    crankAdvancedFrames > 180,
    `climber cranks must keep pedaling smoothly through uphill bends (advanced on ${crankAdvancedFrames}/220 frames)`
  );

  // H. Rider already tucked on a flat corner immediately exits tuck when hitting a climb (>= +2.8% grade)
  renderer.resetState();
  const flatToClimbRider = makeProTestRider({
    id: 'flat-to-climb-corner',
    isPlayer: true,
    distance: 130,
    speed: 14.0,
    power: 300,
    cadence: 90,
    currentGradient: 0.0,
    pedalAngle: 0.5,
  });
  for (let f = 0; f < 90; f++) {
    flatToClimbRider.distance += flatToClimbRider.speed * dt;
    flatToClimbRider.pedalAngle = (flatToClimbRider.pedalAngle + simCadenceStep) % (Math.PI * 2);
    renderer.update(
      [flatToClimbRider],
      rightSpline,
      flatToClimbRider.id,
      dt,
      false,
      null,
      rightSpline.totalDistanceM,
      [],
      null,
      rightCourse
    );
  }
  assert.equal(
    renderer.getRiderVisualState(flatToClimbRider.id)!.cornerTuckActive,
    true,
    'flat high-speed corner should enter corner tuck before climb starts'
  );
  flatToClimbRider.currentGradient = 0.04; // hit a 4% uphill kick mid-corner
  for (let f = 0; f < 40; f++) {
    flatToClimbRider.distance += flatToClimbRider.speed * dt;
    flatToClimbRider.pedalAngle = (flatToClimbRider.pedalAngle + simCadenceStep) % (Math.PI * 2);
    renderer.update(
      [flatToClimbRider],
      rightSpline,
      flatToClimbRider.id,
      dt,
      false,
      null,
      rightSpline.totalDistanceM,
      [],
      null,
      rightCourse
    );
  }
  const exitedState = renderer.getRiderVisualState(flatToClimbRider.id)!;
  assert.equal(
    exitedState.cornerTuckActive,
    false,
    'entering a +4% climb mid-corner must immediately exit tight-cornering tuck'
  );
  assert.equal(
    flatToClimbRider.isCornerCoasting,
    false,
    'entering a +4% climb mid-corner must clear isCornerCoasting so power resumes'
  );

  renderer.dispose();
});

test('orientLimbSegment eliminates vertical -Y twist and hardens leg IK against hyperextension across 360deg seated tempo, standing climbs, and sprints', () => {
  // 1. Singularity-free sweep through exact vertical -Y on both standalone THREE.Mesh and InstancedMesh
  const dummyGeom = new THREE.BoxGeometry(0.1, 1, 0.1);
  const dummyMat = new THREE.MeshBasicMaterial();
  const standMesh = new THREE.Mesh(dummyGeom, dummyMat);
  const instMesh = new THREE.InstancedMesh(dummyGeom, dummyMat, 2);
  const identityParent = new THREE.Matrix4().identity();
  const legLatAxis = new THREE.Vector3(-1, 0, 0);
  const startJoint = new THREE.Vector3(0.105, 1.07, -0.18);
  const endJoint = new THREE.Vector3();
  const qCheck = new THREE.Quaternion();
  const bX = new THREE.Vector3();
  const bY = new THREE.Vector3();
  const bZ = new THREE.Vector3();
  const prevBX = new THREE.Vector3();
  const basisMat = new THREE.Matrix4();
  const mInst = new THREE.Matrix4();
  const iPos = new THREE.Vector3();
  const iQ = new THREE.Quaternion();
  const iS = new THREE.Vector3();

  for (let step = 0; step <= 24; step++) {
    const t = step / 24;
    const zOffset = 0.14 - t * 0.28; // crosses zOffset === 0 -> exact (0, -1, 0) vertical
    endJoint.set(0.105, 0.62, -0.18 + zOffset);

    const expectedLen = startJoint.distanceTo(endJoint);
    const lenMesh = orientLimbSegment(standMesh, startJoint, endJoint, legLatAxis, 1.05);
    const lenInst = orientLimbSegment(instMesh, startJoint, endJoint, legLatAxis, 0, identityParent, 1.05);
    computeLimbSegmentQuaternion(startJoint, endJoint, legLatAxis, qCheck);

    assert.ok(Math.abs(lenMesh - expectedLen) < 1e-5 && Math.abs(lenInst - expectedLen) < 1e-5);
    assert.ok(standMesh.position.distanceTo(startJoint) < 1e-6);
    assert.ok(Math.abs(standMesh.scale.y - expectedLen) < 1e-5 && Math.abs(standMesh.scale.x - 1.05) < 1e-5);

    instMesh.getMatrixAt(0, mInst);
    mInst.decompose(iPos, iQ, iS);
    assert.ok(Math.abs(iQ.dot(qCheck)) > 0.999999, 'InstancedMesh and standalone Mesh quaternions must match');

    bX.set(1, 0, 0).applyQuaternion(standMesh.quaternion).normalize();
    bY.set(0, 1, 0).applyQuaternion(standMesh.quaternion).normalize();
    bZ.set(0, 0, 1).applyQuaternion(standMesh.quaternion).normalize();
    basisMat.makeBasis(bX, bY, bZ);
    assert.ok(basisMat.determinant() > 0.999, 'limb basis must remain strictly right-handed');
    assert.ok(bZ.z > 0.94, `quad/patella +Z must face cleanly forward through vertical -Y (bZ.z=${bZ.z.toFixed(4)})`);
    if (step > 0) {
      assert.ok(prevBX.dot(bX) > 0.999999, `limb roll must stay continuous through -Y singularity (step=${step}, dot=${prevBX.dot(bX).toFixed(7)})`);
    }
    prevBX.copy(bX);
  }
  dummyGeom.dispose();
  dummyMat.dispose();

  // 2. Leg IK hyperextension reach clamp (<= 0.985 * totalLegLen) & strict sagittal pole lock
  const hipTest = new THREE.Vector3(0.105, 1.07, -0.06);
  const L1 = 0.452;
  const L2 = 0.442;
  const totalLeg = L1 + L2;
  const kneeOut = new THREE.Vector3();
  for (const mult of [1.0, 1.05, 1.15]) {
    const ankleOver = new THREE.Vector3(0.115, hipTest.y - totalLeg * mult, -0.055);
    solveLegTwoBoneIK(hipTest, ankleOver, 1, L1, L2, 0, kneeOut);
    assert.ok(Number.isFinite(kneeOut.x) && Number.isFinite(kneeOut.y) && Number.isFinite(kneeOut.z), 'knee must stay finite');
    assert.ok(
      hipTest.distanceTo(ankleOver) > totalLeg * LEG_IK_MAX_REACH_RATIO,
      'test target must trigger hyperextension clamp'
    );
    const vThigh = kneeOut.clone().sub(hipTest).normalize();
    const vCalf = ankleOver.clone().sub(kneeOut).normalize();
    const flexDeg = (Math.acos(Math.max(-1, Math.min(1, vThigh.dot(vCalf)))) * 180) / Math.PI;
    assert.ok(flexDeg >= 15, `hyperextension clamp must preserve >=15deg knee bend (got ${flexDeg.toFixed(1)}deg)`);

    // Strictly inside sagittal plane spanned by (hip->ankle) and +Z forward pole (minimal lateral flare)
    const span = ankleOver.clone().sub(hipTest);
    const planeN = new THREE.Vector3().crossVectors(span, new THREE.Vector3(0, 0, 1)).normalize();
    const offPlaneDist = Math.abs(kneeOut.clone().sub(hipTest).dot(planeN));
    assert.ok(offPlaneDist < 1e-5, `standing leg IK pole must stay strictly sagittal (offPlane=${offPlaneDist.toFixed(6)}m)`);
  }

  // 3. Full 360-degree stroke across steady tempo, standing climb, and sprint + rear 3/4, side, front camera inspection
  const course = makeFlatZeroCourse();
  const spline = new CourseSpline3D(course);
  const renderer = new PelotonRenderer3D(4);
  const bikeFrames = renderer.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
  const thighs = renderer.root.getObjectByName('peloton-thighs') as THREE.InstancedMesh;
  const calves = renderer.root.getObjectByName('peloton-calves') as THREE.InstancedMesh;
  const upperArms = renderer.root.getObjectByName('peloton-upper-arms') as THREE.InstancedMesh;
  const forearms = renderer.root.getObjectByName('peloton-forearms') as THREE.InstancedMesh;

  const bikeMat = new THREE.Matrix4();
  const invBikeMat = new THREE.Matrix4();
  const mThigh = new THREE.Matrix4();
  const mCalf = new THREE.Matrix4();
  const mUpper = new THREE.Matrix4();
  const mFore = new THREE.Matrix4();
  const lMat = new THREE.Matrix4();
  const pT = new THREE.Vector3();
  const qT = new THREE.Quaternion();
  const sT = new THREE.Vector3();
  const pC = new THREE.Vector3();
  const qC = new THREE.Quaternion();
  const sC = new THREE.Vector3();
  const qU = new THREE.Quaternion();
  const qF = new THREE.Quaternion();
  const dt = 1 / 60;

  const modes: Array<{ label: string; expectedPose: string; overrides: Partial<RiderState> }> = [
    { label: 'seated-tempo', expectedPose: 'steady', overrides: { power: 260, cadence: 90, currentGradient: 0, posture: 'hoods' } },
    { label: 'standing-climb', expectedPose: 'standingClimb', overrides: { power: 370, cadence: 64, speed: 4.5, currentGradient: 0.09, posture: 'standing' } },
    { label: 'sprint', expectedPose: 'sprint', overrides: { power: 760, cadence: 108, speed: 15.0, sprintElapsedSeconds: 1.2 } },
  ];

  for (const mode of modes) {
    renderer.resetState();
    const rider = makeProTestRider({ id: `limb-${mode.label}`, ...mode.overrides, pedalAngle: 0 });
    for (let warm = 0; warm < 90; warm++) {
      rider.distance += rider.speed * dt;
      renderer.update([rider], spline, rider.id, dt, false, null, spline.totalDistanceM, [], null, course);
    }
    assert.equal(renderer.getRiderVisualState(rider.id)?.activePoseState, mode.expectedPose);

    const prevTX = [new THREE.Vector3(), new THREE.Vector3()];
    const prevCX = [new THREE.Vector3(), new THREE.Vector3()];
    let bdcThighXSnap: [THREE.Vector3, THREE.Vector3] | null = null;
    let bdcThighZSnap: [THREE.Vector3, THREE.Vector3] | null = null;

    // 36 steps across full 360deg rotation (step 18 is exact Math.PI 6 o'clock BDC for right leg)
    for (let step = 0; step <= 36; step++) {
      rider.pedalAngle = ((step % 36) / 36) * Math.PI * 2;
      rider.distance += rider.speed * dt;
      renderer.update([rider], spline, rider.id, dt, false, null, spline.totalDistanceM, [], null, course);

      bikeFrames.getMatrixAt(0, bikeMat);
      invBikeMat.copy(bikeMat).invert();

      for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
        thighs.getMatrixAt(sideIdx, mThigh);
        calves.getMatrixAt(sideIdx, mCalf);

        lMat.multiplyMatrices(invBikeMat, mThigh);
        lMat.decompose(pT, qT, sT);
        const tX = new THREE.Vector3(1, 0, 0).applyQuaternion(qT).normalize();
        const tY = new THREE.Vector3(0, 1, 0).applyQuaternion(qT).normalize();
        const tZ = new THREE.Vector3(0, 0, 1).applyQuaternion(qT).normalize();

        lMat.multiplyMatrices(invBikeMat, mCalf);
        lMat.decompose(pC, qC, sC);
        const cX = new THREE.Vector3(1, 0, 0).applyQuaternion(qC).normalize();
        const cY = new THREE.Vector3(0, 1, 0).applyQuaternion(qC).normalize();
        const cZ = new THREE.Vector3(0, 0, 1).applyQuaternion(qC).normalize();

        // Knee seam alignment (zero axial twist / 180deg flip between thigh & calf)
        const kneeSeamDot = tX.dot(cX);
        assert.ok(
          kneeSeamDot > 0.99,
          `${mode.label} side=${sideIdx} step=${step} knee seam must stay aligned (dot=${kneeSeamDot.toFixed(6)})`
        );

        // No hyperextension / collinear snap
        const bendDeg = (Math.acos(Math.max(-1, Math.min(1, tY.dot(cY)))) * 180) / Math.PI;
        assert.ok(bendDeg >= 15, `${mode.label} side=${sideIdx} step=${step} knee must retain >=15deg flexion (got ${bendDeg.toFixed(1)}deg)`);

        // Continuous lateral facet roll step-to-step (zero 180deg flip)
        if (step > 0) {
          assert.ok(
            prevTX[sideIdx].dot(tX) > 0.99,
            `${mode.label} side=${sideIdx} step=${step} thigh flipped axially (dot=${prevTX[sideIdx].dot(tX).toFixed(4)})`
          );
          assert.ok(
            prevCX[sideIdx].dot(cX) > 0.99,
            `${mode.label} side=${sideIdx} step=${step} calf flipped axially (dot=${prevCX[sideIdx].dot(cX).toFixed(4)})`
          );
        }
        prevTX[sideIdx].copy(tX);
        prevCX[sideIdx].copy(cX);

        // At 6 o'clock BDC (step 18 -> right leg s=1 down, step 0 -> left leg s=0 down), verify anterior quad/kneecap faces forward
        if ((step === 18 && sideIdx === 1) || (step === 0 && sideIdx === 0)) {
          assert.ok(tZ.z > 0.75, `${mode.label} BDC side=${sideIdx} thigh quad +Z must face forward (got ${tZ.z.toFixed(3)})`);
          assert.ok(cZ.z > 0.75, `${mode.label} BDC side=${sideIdx} kneecap +Z must face forward (got ${cZ.z.toFixed(3)})`);
          // Sagittal knee pole check in bike-local space: knee tracks linearly between hip & ankle X
          const endAnkle = pC.clone().addScaledVector(cY, sC.y);
          const span = endAnkle.clone().sub(pT);
          const sagN = new THREE.Vector3().crossVectors(span, new THREE.Vector3(0, 0, 1)).normalize();
          const offSag = Math.abs(pC.clone().sub(pT).dot(sagN));
          assert.ok(offSag < 0.002, `${mode.label} BDC side=${sideIdx} knee must track bike sagittal plane (offSag=${offSag.toFixed(5)}m)`);
        }

        // Arms also run through unified orientLimbSegment with aligned elbow seams
        upperArms.getMatrixAt(sideIdx, mUpper);
        forearms.getMatrixAt(sideIdx, mFore);
        lMat.multiplyMatrices(invBikeMat, mUpper).decompose(new THREE.Vector3(), qU, new THREE.Vector3());
        lMat.multiplyMatrices(invBikeMat, mFore).decompose(new THREE.Vector3(), qF, new THREE.Vector3());
        const armSeamDot = new THREE.Vector3(1, 0, 0).applyQuaternion(qU).dot(new THREE.Vector3(1, 0, 0).applyQuaternion(qF));
        assert.ok(armSeamDot > 0.9999, `${mode.label} side=${sideIdx} arm elbow seam must stay aligned`);

        if (step === 17 && sideIdx === 1) {
          bdcThighXSnap = [
            new THREE.Vector3(1, 0, 0).applyMatrix4(new THREE.Matrix4().extractRotation(mThigh)).normalize(),
            tX.clone(),
          ];
          bdcThighZSnap = [
            new THREE.Vector3(0, 0, 1).applyMatrix4(new THREE.Matrix4().extractRotation(mThigh)).normalize(),
            tZ.clone(),
          ];
        }
      }

      // At BDC (step 18), verify across rear 3/4, side, and front camera angles that view-space thigh/calf alignment holds with zero facet flip
      if (step === 18 && bdcThighXSnap && bdcThighZSnap) {
        const bikePos = new THREE.Vector3();
        const bikeQ = new THREE.Quaternion();
        const bikeS = new THREE.Vector3();
        bikeFrames.getMatrixAt(0, bikeMat);
        bikeMat.decompose(bikePos, bikeQ, bikeS);
        const bFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(bikeQ).normalize();
        const bRight = new THREE.Vector3(-1, 0, 0).applyQuaternion(bikeQ).normalize();

        thighs.getMatrixAt(1, mThigh);
        calves.getMatrixAt(1, mCalf);
        const wThighX = new THREE.Vector3(1, 0, 0).applyMatrix4(new THREE.Matrix4().extractRotation(mThigh)).normalize();
        const wCalfX = new THREE.Vector3(1, 0, 0).applyMatrix4(new THREE.Matrix4().extractRotation(mCalf)).normalize();

        const viewConfigs = [
          { name: 'rear-3/4', offset: bFwd.clone().multiplyScalar(-4.0).addScaledVector(bRight, 1.8).add(new THREE.Vector3(0, 1.5, 0)) },
          { name: 'side', offset: bRight.clone().multiplyScalar(4.2).add(new THREE.Vector3(0, 1.1, 0)) },
          { name: 'front', offset: bFwd.clone().multiplyScalar(4.2).addScaledVector(bRight, 0.9).add(new THREE.Vector3(0, 1.2, 0)) },
        ];
        for (const vc of viewConfigs) {
          const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 500);
          cam.position.copy(bikePos).add(vc.offset);
          cam.lookAt(bikePos.x, bikePos.y + 0.9, bikePos.z);
          cam.updateMatrixWorld();

          const vThighX = wThighX.clone().transformDirection(cam.matrixWorldInverse).normalize();
          const vCalfX = wCalfX.clone().transformDirection(cam.matrixWorldInverse).normalize();
          const vPrevThighX = bdcThighXSnap[0].clone().transformDirection(cam.matrixWorldInverse).normalize();
          assert.ok(
            vThighX.dot(vCalfX) > 0.995,
            `${mode.label} ${vc.name} camera at BDC must show aligned thigh/calf facets (dot=${vThighX.dot(vCalfX).toFixed(5)})`
          );
          assert.ok(
            vThighX.dot(vPrevThighX) > 0.985,
            `${mode.label} ${vc.name} camera must show smooth BDC transition without 180deg facet pop (dot=${vThighX.dot(vPrevThighX).toFixed(5)})`
          );
        }
      }
    }
  }

  renderer.dispose();
});

test('casual sit-up right-hand-on-hip swings elbow backward past the back without inverting forward', () => {
  const course = makeFlatZeroCourse();
  const spline = new CourseSpline3D(course);
  const renderer = new PelotonRenderer3D();

  // Pick a rider id whose deterministic seed qualifies for casual sit-up (seed % 100 < 35)
  let sitUpId = 'situp-0';
  for (let idx = 0; idx < 200; idx++) {
    const candidate = `situp-${idx}`;
    renderer.resetState();
    const probe = makeProTestRider({
      id: candidate,
      distance: 100,
      speed: 8.5,
      power: 75,
      criticalPower: 350,
      cadence: 72,
    });
    renderer.update([probe], spline, candidate, 0.016, false, null, course.totalDistanceKm * 1000, [], undefined, course);
    const st = renderer.getRiderVisualState(candidate)!;
    if (st.riderSeed % 100 < 35) {
      sitUpId = candidate;
      break;
    }
  }

  renderer.resetState();
  const rider = makeProTestRider({
    id: sitUpId,
    isPlayer: true,
    distance: 100,
    speed: 8.5,
    power: 75, // ~0.21 CP -> easy pose
    criticalPower: 350,
    cadence: 72,
  });

  // Advance in easy recovery cruise until casualSitUpBlend activates (> 0.95)
  let peakBlend = 0;
  let rightShoulderZ = 0;
  let rightElbowX = 0;
  let rightElbowY = 0;
  let rightElbowZ = 0;
  let rightHandY = 0;
  let rightHandZ = 0;
  let hipZ = 0;
  let minBlendStepDot = 1;
  let prevArmXAxis: THREE.Vector3 | null = null;

  const upperArms = renderer.root.getObjectByName('peloton-upper-arms') as THREE.InstancedMesh;
  const mat = new THREE.Matrix4();
  const rotMat = new THREE.Matrix4();
  const armRightAxis = new THREE.Vector3();

  for (let step = 0; step < 300; step++) {
    rider.distance += rider.speed * 0.1;
    rider.pedalAngle = (rider.pedalAngle + 0.7) % (Math.PI * 2);
    renderer.update([rider], spline, sitUpId, 0.1, false, null, course.totalDistanceKm * 1000, [], undefined, course);
    const st = renderer.getRiderVisualState(sitUpId)!;

    // Check right arm (limbSlot = 1) upper-arm X-axis orientation continuity across entire blend
    upperArms.getMatrixAt(1, mat);
    rotMat.extractRotation(mat);
    armRightAxis.set(1, 0, 0).applyMatrix4(rotMat).normalize();
    if (prevArmXAxis && st.casualSitUpBlend > 0.02) {
      minBlendStepDot = Math.min(minBlendStepDot, armRightAxis.dot(prevArmXAxis));
    }
    prevArmXAxis = (prevArmXAxis ?? new THREE.Vector3()).copy(armRightAxis);

    if (st.casualSitUpBlend > peakBlend) {
      peakBlend = st.casualSitUpBlend;
      // Right arm ikCache occupies baseOff = 19 ([9..11]=shoulder, [12..14]=elbow, [15..17]=hand)
      const ik = st.ikCache;
      const baseOff = 19;
      hipZ = -0.198;
      rightShoulderZ = ik[baseOff + 11];
      rightElbowX = ik[baseOff + 12];
      rightElbowY = ik[baseOff + 13];
      rightElbowZ = ik[baseOff + 14];
      rightHandY = ik[baseOff + 16];
      rightHandZ = ik[baseOff + 17];
    }
    if (peakBlend > 0.96) break;
  }

  assert.ok(peakBlend > 0.95, `rider should enter full casual sit-up pose (peakBlend=${peakBlend.toFixed(3)})`);
  assert.ok(
    minBlendStepDot > 0.75,
    `right arm orientation must transition smoothly without 180° flip (minDot=${minBlendStepDot.toFixed(3)})`
  );
  assert.ok(
    rightElbowZ < rightShoulderZ - 0.15 && rightElbowZ < hipZ,
    `right elbow must sweep backward past the back (elbowZ=${rightElbowZ.toFixed(3)}, hipZ=${hipZ.toFixed(3)}, shoulderZ=${rightShoulderZ.toFixed(3)})`
  );
  assert.ok(
    rightElbowY > rightHandY + 0.08,
    `right elbow must sit naturally above hip hand instead of drooping below arm line (elbowY=${rightElbowY.toFixed(3)}, handY=${rightHandY.toFixed(3)})`
  );
  assert.ok(
    rightElbowZ < rightHandZ,
    `right elbow must bend behind hip hand (elbowZ=${rightElbowZ.toFixed(3)}, handZ=${rightHandZ.toFixed(3)})`
  );
  assert.ok(
    rightElbowX < -0.16,
    `right elbow must clear outer ribcage cleanly (elbowX=${rightElbowX.toFixed(3)})`
  );

  renderer.dispose();
});

test('PelotonRenderer3D smoothly interpolates lateral yields and gutter-filtering transitions without 1-frame lateral snap', () => {
  const course = makeFlatZeroCourse();
  const spline = new CourseSpline3D(course);
  const renderer = new PelotonRenderer3D(8);

  const lead = makeProTestRider({
    id: 'lead-smooth',
    isPlayer: false,
    distance: 604.0,
    speed: 12.2,
    power: 320,
    lane3dM: 0.0,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
  });
  const player = makeProTestRider({
    id: 'player-smooth',
    isPlayer: true,
    distance: 601.8,
    speed: 12.2,
    power: 240,
    lane3dM: 0.0,
    pacelinePhase: 'following',
    targetRole: 'draft',
  });

  const dt = 1 / 60;
  // Warm up on center line so headingInit = true and smoothLaneM is settled near 0
  for (let s = 0; s < 15; s++) {
    lead.distance += lead.speed * dt;
    player.distance += player.speed * dt;
    renderer.update([lead, player], spline, player.id, dt, false, null, spline.totalDistanceM, [], undefined, course);
  }
  const initialSmoothLane = renderer.getRiderVisualState(player.id)!.smoothLaneM;

  // Trigger a Left tactical filtering command -> target lane moves leftward, visual smoothLaneM must glide smoothly (no snap)
  player.playerLaneSide = 'left';
  player.playerLaneSideTimer = 45;
  const samples: number[] = [];
  for (let s = 0; s < 60; s++) {
    lead.distance += lead.speed * dt;
    player.distance += player.speed * dt;
    renderer.update([lead, player], spline, player.id, dt, false, null, spline.totalDistanceM, [], undefined, course);
    samples.push(renderer.getRiderVisualState(player.id)!.smoothLaneM);
  }

  // First frame delta must be gentle (bounded by critically damped lateral spring, not jumping straight to target)
  const firstStepDelta = Math.abs(samples[0] - initialSmoothLane);
  assert.ok(
    firstStepDelta < 0.08,
    `first-frame lateral visual transition must glide smoothly without snapping (delta=${firstStepDelta.toFixed(4)}m)`
  );

  // Check frame-to-frame lateral step smoothness and net convergence toward left gutter
  let maxFrameStep = 0;
  for (let i = 1; i < samples.length; i++) {
    const step = Math.abs(samples[i] - samples[i - 1]);
    if (step > maxFrameStep) maxFrameStep = step;
  }
  assert.ok(
    maxFrameStep < 0.06,
    `per-frame rendered lateral steps remain C1-smooth (maxStep=${maxFrameStep.toFixed(4)}m)`
  );
  assert.ok(
    samples[samples.length - 1] < initialSmoothLane - 0.65,
    `smoothLaneM cleanly converges leftward into open gutter (${samples[samples.length - 1].toFixed(2)}m)`
  );

  renderer.dispose();
});
