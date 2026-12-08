/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  PACE_CAR_CENTER_AHEAD_M,
  PACE_CAR_HALF_WHEELBASE_M,
  PACE_CAR_LANE_OFFSET_TO_METERS,
  PACE_CAR_WHEEL_RADIUS_M,
  PaceCarRenderer3D,
} from './paceCar3d.ts';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';
import type { CourseRoute, NeutralPaceCarState } from '../types.ts';

function makeTestCourse(): CourseRoute {
  return {
    id: 'pace-car-test-course',
    name: 'Pace Car Test Route',
    description: '',
    totalDistanceKm: 12,
    totalAscentMeters: 180,
    maxGradient: 0.05,
    sectors: [
      {
        id: 's1',
        name: 'Rollout',
        startKm: 0,
        endKm: 12,
        description: '',
        avgGradient: 0.015,
        maxGradient: 0.05,
        terrainStyle: 'steady',
      },
    ],
  };
}

function makePaceCarState(overrides: Partial<NeutralPaceCarState> = {}): NeutralPaceCarState {
  return {
    active: true,
    distance: 250,
    speed: 9.2,
    powerWatts: 280,
    massKg: 65,
    cdaBase: 0.30,
    neutralEndMeters: 600,
    laneOffset: 0,
    exitElapsedSec: 0,
    visible: true,
    ...overrides,
  };
}

test('PaceCarRenderer3D hides vehicle and HUD anchor when null, hidden, or faded past 3s', () => {
  const spline = new CourseSpline3D(makeTestCourse());
  const renderer = new PaceCarRenderer3D();
  const vehicle = renderer.root.getObjectByName('pace-car-3d-vehicle')!;
  assert.ok(vehicle);

  renderer.update(null, spline, 0.016, 0);
  assert.equal(vehicle.visible, false);
  assert.equal(renderer.getHudAnchor().visible, false);

  renderer.update(makePaceCarState({ visible: false }), spline, 0.016, 0.5);
  assert.equal(vehicle.visible, false);
  assert.equal(renderer.getHudAnchor().visible, false);

  renderer.update(
    makePaceCarState({ active: false, visible: true, exitElapsedSec: 3.05 }),
    spline,
    0.016,
    4.0
  );
  assert.equal(vehicle.visible, false);
  assert.equal(renderer.getHudAnchor().visible, false);

  renderer.dispose();
});

test('PaceCarRenderer3D positions upright ahead of peloton bumper gap, spins 4 wheels, and updates HUD anchor', () => {
  const spline = new CourseSpline3D(makeTestCourse());
  const renderer = new PaceCarRenderer3D();
  renderer.root.position.y = 0.12;

  const car = makePaceCarState({ distance: 250, powerWatts: 295 });
  renderer.update(car, spline, 0.016, 0.1);

  const vehicle = renderer.root.getObjectByName('pace-car-3d-vehicle')!;
  assert.equal(vehicle.visible, true);

  const fCenter = createRoadFrame3D();
  const fFront = createRoadFrame3D();
  const fRear = createRoadFrame3D();
  spline.sampleRoadFrame(250 + PACE_CAR_CENTER_AHEAD_M, 0, fCenter);
  spline.sampleRoadFrame(250 + PACE_CAR_CENTER_AHEAD_M + PACE_CAR_HALF_WHEELBASE_M, 0, fFront);
  spline.sampleRoadFrame(250 + PACE_CAR_CENTER_AHEAD_M - PACE_CAR_HALF_WHEELBASE_M, 0, fRear);
  const expectedMid = new THREE.Vector3(
    0.5 * (fFront.position.x + fRear.position.x),
    0.5 * (fFront.position.y + fRear.position.y),
    0.5 * (fFront.position.z + fRear.position.z)
  );
  assert.ok(
    vehicle.position.distanceTo(expectedMid) < 1e-4,
    'expected car positioned at exact two-axle midpoint ahead of paceCar.distance'
  );
  assert.ok(
    vehicle.position.distanceTo(
      new THREE.Vector3(fCenter.position.x, fCenter.position.y, fCenter.position.z)
    ) < 0.05,
    'expected two-axle midpoint tightly aligned with center spline frame'
  );

  // Rear bumper at local z = -2.05m must leave clean daylight ahead of riders at paceCar.distance - 3.0m
  const fRider = createRoadFrame3D();
  spline.sampleRoadFrame(250 - 3.0, 0, fRider);
  const carToRiderDist = vehicle.position.distanceTo(
    new THREE.Vector3(fRider.position.x, fRider.position.y, fRider.position.z)
  );
  assert.ok(carToRiderDist > 3.2, `expected >3.2m center-to-bumper separation, got ${carToRiderDist}`);

  // Wheelbase-aligned forward heading & upright vehicle up vector
  const localFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(vehicle.quaternion);
  const axleDir = new THREE.Vector3(
    fFront.position.x - fRear.position.x,
    fFront.position.y - fRear.position.y,
    fFront.position.z - fRear.position.z
  ).normalize();
  assert.ok(localFwd.dot(axleDir) > 0.999, 'expected vehicle forward aligned with front-rear axle chord');
  const localUp = new THREE.Vector3(0, 1, 0).applyQuaternion(vehicle.quaternion);
  assert.ok(localUp.y > 0.9, `expected upright car normal, got y=${localUp.y}`);

  // Red active flag & opaque body material
  const flagMesh = renderer.root.getObjectByName('pace-car-flag') as THREE.Mesh;
  const flagMat = flagMesh.material as THREE.MeshLambertMaterial;
  assert.equal(flagMat.color.getHex(), 0xef4444);

  const bodyMesh = renderer.root.getObjectByName('pace-car-body') as THREE.Mesh;
  const bodyMat = bodyMesh.material as THREE.MeshLambertMaterial;
  assert.equal(bodyMat.transparent, false);
  assert.equal(bodyMat.depthWrite, true);
  assert.equal(bodyMat.opacity, 1);

  // HUD anchor positioned above roof
  const anchor = renderer.getHudAnchor();
  assert.equal(anchor.visible, true);
  assert.equal(anchor.active, true);
  assert.equal(anchor.powerWatts, 295);
  assert.equal(anchor.fadeAlpha, 1);
  assert.ok(anchor.y > fCenter.position.y + 2.1, 'expected HUD anchor cleanly above car roof');

  // Advancing distance spins all 4 wheels forward proportionally
  const wheelNames = [
    'pace-car-wheel-fl',
    'pace-car-wheel-fr',
    'pace-car-wheel-rl',
    'pace-car-wheel-rr',
  ];
  const prevRot = wheelNames.map((n) => renderer.root.getObjectByName(n)!.rotation.x);
  car.distance += 5.0;
  renderer.update(car, spline, 0.016, 0.2);
  const expectedDelta = 5.0 / PACE_CAR_WHEEL_RADIUS_M;
  for (let i = 0; i < wheelNames.length; i++) {
    const nextRot = renderer.root.getObjectByName(wheelNames[i])!.rotation.x;
    assert.ok(
      Math.abs(nextRot - prevRot[i] - expectedDelta) < 1e-4,
      `expected ${wheelNames[i]} spin delta ${expectedDelta}, got ${nextRot - prevRot[i]}`
    );
  }

  renderer.dispose();
});

test('PaceCarRenderer3D alternates roof beacons every 0.24s', () => {
  const spline = new CourseSpline3D(makeTestCourse());
  const renderer = new PaceCarRenderer3D();
  const car = makePaceCarState({ distance: 100 });

  const leftMat = (renderer.root.getObjectByName('pace-car-beacon-left') as THREE.Mesh)
    .material as THREE.MeshBasicMaterial;
  const rightMat = (renderer.root.getObjectByName('pace-car-beacon-right') as THREE.Mesh)
    .material as THREE.MeshBasicMaterial;

  renderer.update(car, spline, 0.016, 0.05);
  const l0 = leftMat.color.getHex();
  const r0 = rightMat.color.getHex();
  assert.notEqual(l0, r0, 'expected left and right roof beacons to alternate phase');

  renderer.update(car, spline, 0.016, 0.30);
  assert.equal(leftMat.color.getHex(), r0);
  assert.equal(rightMat.color.getHex(), l0);

  renderer.dispose();
});

test('PaceCarRenderer3D handles KM 0 left-shoulder pull-off, white flag, steering yaw, and exit fade', () => {
  const spline = new CourseSpline3D(makeTestCourse());
  const renderer = new PaceCarRenderer3D();
  const vehicle = renderer.root.getObjectByName('pace-car-3d-vehicle')!;
  const flagMat = (renderer.root.getObjectByName('pace-car-flag') as THREE.Mesh)
    .material as THREE.MeshLambertMaterial;
  const bodyMat = (renderer.root.getObjectByName('pace-car-body') as THREE.Mesh)
    .material as THREE.MeshLambertMaterial;
  const steerFL = renderer.root.getObjectByName('pace-car-steer-fl')!;

  const car = makePaceCarState({ distance: 599, speed: 10, active: true, laneOffset: 0 });
  renderer.update(car, spline, 0.016, 1.0);

  // Trigger KM 0 exit: active=false, pulling left (-0.72) across several steps
  car.active = false;
  for (let s = 0; s < 15; s++) {
    car.distance += 0.3;
    car.laneOffset += (-0.72 - car.laneOffset) * 0.25;
    car.exitElapsedSec += 0.05;
    renderer.update(car, spline, 0.05, 1.0 + s * 0.05);
  }

  assert.equal(flagMat.color.getHex(), 0xf8fafc, 'expected white flag after KM 0 drop');
  assert.ok(steerFL.rotation.y > 0.005, 'expected front wheels turning slightly left during pull-off');

  // Settle all the way onto the left shoulder before fade begins (t = 1.5s < 1.9s)
  car.laneOffset = -0.72;
  for (let s = 0; s < 30; s++) {
    car.distance += 0.4;
    car.exitElapsedSec = 1.5;
    renderer.update(car, spline, 0.05, 3.0 + s * 0.05);
  }

  const fShoulder = createRoadFrame3D();
  spline.sampleRoadFrame(car.distance + PACE_CAR_CENTER_AHEAD_M, -0.72 * PACE_CAR_LANE_OFFSET_TO_METERS, fShoulder);
  assert.ok(
    vehicle.position.distanceTo(
      new THREE.Vector3(fShoulder.position.x, fShoulder.position.y, fShoulder.position.z)
    ) < 0.15,
    'expected pace car pulled onto left shoulder at -0.72 * 3.5m'
  );
  assert.equal(bodyMat.transparent, false, 'expected car stays opaque prior to 1.9s fade start');

  // Enter fade-out window at 2.45s -> fadeAlpha = 0.5
  car.exitElapsedSec = 2.45;
  renderer.update(car, spline, 0.016, 5.0);
  assert.equal(bodyMat.transparent, true);
  assert.equal(bodyMat.depthWrite, false);
  assert.ok(Math.abs(bodyMat.opacity - 0.5) < 0.03, `expected ~0.5 fade opacity, got ${bodyMat.opacity}`);
  assert.ok(Math.abs(renderer.getHudAnchor().fadeAlpha - 0.5) < 0.03);

  // Past 3.0s hides cleanly
  car.exitElapsedSec = 3.02;
  renderer.update(car, spline, 0.016, 5.6);
  assert.equal(vehicle.visible, false);
  assert.equal(renderer.getHudAnchor().visible, false);

  renderer.dispose();
});

test('PaceCarRenderer3D toggles N64/GameCube shading, resets cleanly, and disposes', () => {
  const spline = new CourseSpline3D(makeTestCourse());
  const renderer = new PaceCarRenderer3D();
  const parent = new THREE.Group();
  parent.add(renderer.root);

  const bodyMat = (renderer.root.getObjectByName('pace-car-body') as THREE.Mesh)
    .material as THREE.MeshLambertMaterial;
  const flagMat = (renderer.root.getObjectByName('pace-car-flag') as THREE.Mesh)
    .material as THREE.MeshLambertMaterial;
  const vehicle = renderer.root.getObjectByName('pace-car-3d-vehicle')!;

  renderer.setStylePreset('n64');
  assert.equal(bodyMat.flatShading, true);
  assert.equal(flagMat.flatShading, true);

  renderer.setStylePreset('gamecube');
  assert.equal(bodyMat.flatShading, false);
  assert.equal(flagMat.flatShading, false);

  renderer.update(makePaceCarState(), spline, 0.016, 0.5);
  assert.equal(vehicle.visible, true);

  renderer.reset();
  assert.equal(vehicle.visible, false);
  assert.equal(renderer.getHudAnchor().visible, false);

  renderer.dispose();
  assert.equal(parent.children.length, 0);
});
