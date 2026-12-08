/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';
import { CAMERA_MODES_3D, CameraRig3D, type CameraRig3DUpdateParams } from './cameraRig3d.ts';
import type { Terrain3D } from './terrainMeshBuilder.ts';
import { ALPINE_ROUTE } from '../track.ts';

function makeParams(spline: CourseSpline3D, distM: number, terrain: Terrain3D | null = null): CameraRig3DUpdateParams {
  return {
    spline,
    terrain,
    terrainReady: terrain !== null,
    targetDistM: distM,
    riderLaneM: 0,
    riderEyeHeightM: 1.36,
    riderLeanRad: 0,
    zoom: 1,
    dt: 1 / 60,
    roadSurfaceElevM: 0.12,
  };
}

test('CameraRig3D cycles forward/backward through all 5 broadcast modes', () => {
  const rig = new CameraRig3D();
  assert.equal(rig.getMode(), 'chase');
  const seen: string[] = [];
  for (let i = 0; i < CAMERA_MODES_3D.length; i++) seen.push(rig.cycleMode(1));
  assert.deepEqual(seen, ['first-person', 'rear-view', 'side-view', 'helicopter', 'chase']);
  assert.equal(rig.cycleMode(-1), 'helicopter');
  assert.equal(rig.getModeLabel(), 'Helicopter');
});

test('Side-view keeps forward rider travel moving left-to-right on screen', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const rig = new CameraRig3D();
  const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 16000);
  rig.setMode('side-view');

  const frame = createRoadFrame3D();
  const screenRight = new THREE.Vector3();
  for (const d of [500, 4200, 9000, 15000]) {
    rig.reset();
    rig.update(camera, makeParams(spline, d));
    camera.updateMatrixWorld(true);
    screenRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    spline.sampleRoadFrame(d, 0, frame);
    const dotT = screenRight.x * frame.tangent.x + screenRight.y * frame.tangent.y + screenRight.z * frame.tangent.z;
    assert.ok(dotT > 0.9, `screen-right aligns with +tangent at ${d}m (dot=${dotT.toFixed(3)})`);
    assert.equal(camera.fov, 38);
  }
});

test('Broadcast cut snaps immediately and terrain clearance guard holds for all modes', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 16000);
  const rig = new CameraRig3D();
  // Fake steep terrain: a 60m plateau everywhere
  const terrain = { sampleTerrainHeight: () => 60 } as unknown as Terrain3D;

  for (let f = 0; f < 30; f++) rig.update(camera, makeParams(spline, 3000 + f * 0.2, terrain));

  for (const mode of CAMERA_MODES_3D) {
    rig.setMode(mode);
    rig.update(camera, makeParams(spline, 3006, terrain));
    const snapped = camera.position.clone();
    // Second identical update should barely move (we already snapped to target)
    rig.update(camera, makeParams(spline, 3006, terrain));
    assert.ok(camera.position.distanceTo(snapped) < 1.5, `${mode} snapped on cut`);
    if (mode !== 'first-person') {
      const minClear = mode === 'helicopter' ? 14 : 2;
      assert.ok(camera.position.y >= 60 + minClear - 1e-6, `${mode} clears terrain (y=${camera.position.y.toFixed(2)})`);
    }
  }
});

test('setLookBack overrides effective view to rear-view with instant broadcast snap and preserves saved mode', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 16000);
  const rig = new CameraRig3D();
  const frame = createRoadFrame3D();

  // Start in first-person looking forward along +tangent
  rig.setMode('first-person');
  rig.update(camera, makeParams(spline, 3000));
  assert.equal(rig.getMode(), 'first-person');
  assert.equal(rig.getEffectiveMode(), 'first-person');
  assert.equal(rig.isLookBackActive(), false);

  const forwardCamPos = camera.position.clone();
  const lookDir = new THREE.Vector3();
  camera.getWorldDirection(lookDir);
  spline.sampleRoadFrame(3000, 0, frame);
  const forwardDot = lookDir.x * frame.tangent.x + lookDir.z * frame.tangent.z;
  assert.ok(forwardDot > 0.7, `first-person looks forward (dot=${forwardDot.toFixed(3)})`);

  // Activate look-back: snaps immediately to rear-view ahead of rider looking backward, keeping saved mode intact
  rig.setLookBack(true);
  assert.equal(rig.getMode(), 'first-person');
  assert.equal(rig.getEffectiveMode(), 'rear-view');
  assert.equal(rig.isLookBackActive(), true);

  rig.update(camera, makeParams(spline, 3000));
  camera.getWorldDirection(lookDir);
  const rearDot = lookDir.x * frame.tangent.x + lookDir.z * frame.tangent.z;
  assert.ok(rearDot < -0.6, `look-back looks backward at chasing riders (dot=${rearDot.toFixed(3)})`);
  assert.ok(camera.position.distanceTo(forwardCamPos) > 6.0, 'snapped cleanly ahead for rear moto framing');

  // Release look-back: snaps back to exact saved first-person framing without lerping
  rig.setLookBack(false);
  assert.equal(rig.getMode(), 'first-person');
  assert.equal(rig.getEffectiveMode(), 'first-person');
  assert.equal(rig.isLookBackActive(), false);

  rig.update(camera, makeParams(spline, 3000));
  assert.ok(camera.position.distanceTo(forwardCamPos) < 0.25, 'snapped directly back to first-person');
  camera.getWorldDirection(lookDir);
  const restoredDot = lookDir.x * frame.tangent.x + lookDir.z * frame.tangent.z;
  assert.ok(restoredDot > 0.7, `restored forward gaze (dot=${restoredDot.toFixed(3)})`);
});
