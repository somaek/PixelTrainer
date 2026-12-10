/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';
import {
  CAMERA_MODES_3D,
  CameraRig3D,
  computeBoostedHorizonFactor,
  type CameraRig3DUpdateParams,
} from './cameraRig3d.ts';
import type { Terrain3D } from './terrainMeshBuilder.ts';
import type { CourseRoute } from '../types.ts';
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

function makeConstantGradeCourse(grade: number): CourseRoute {
  return {
    id: `const-grade-${grade}`,
    name: `Const Grade ${grade}`,
    description: 'Synthetic constant grade test route',
    totalDistanceKm: 2,
    totalAscentMeters: Math.max(0, 2000 * grade),
    maxGradient: Math.abs(grade),
    sectors: [
      {
        id: 's1',
        name: 'Constant Slope',
        startKm: 0,
        endKm: 2,
        description: '',
        avgGradient: grade,
        maxGradient: grade,
        terrainStyle: 'steady',
      },
    ],
    banners: [],
  };
}

function measureCameraFraming(camera: THREE.PerspectiveCamera, riderWorldPos: THREE.Vector3, roadGrade: number) {
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  const camPitchRad = Math.asin(Math.max(-1, Math.min(1, dir.y)));
  const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
  const roadSlopeRad = Math.atan(roadGrade);

  // Projected screen NDC Y (-1 = bottom edge, 0 = center, +1 = top edge)
  const worldHorizonNdcY = -Math.tan(camPitchRad) / tanHalfFov;
  const roadVpNdcY = Math.tan(roadSlopeRad - camPitchRad) / tanHalfFov;

  const riderNdc = riderWorldPos.clone().project(camera);
  return { camPitchRad, worldHorizonNdcY, roadVpNdcY, riderNdcY: riderNdc.y };
}

test('computeBoostedHorizonFactor boosts 6-10% climbs, is symmetric, and saturates at ±20%', () => {
  assert.equal(computeBoostedHorizonFactor(0), 0);
  assert.equal(computeBoostedHorizonFactor(0.2), 1);
  assert.equal(computeBoostedHorizonFactor(-0.2), -1);
  assert.equal(computeBoostedHorizonFactor(0.35), 1);
  assert.equal(computeBoostedHorizonFactor(-0.35), -1);

  const f6 = computeBoostedHorizonFactor(0.06);
  const f10 = computeBoostedHorizonFactor(0.10);
  // Boosted above strictly linear (0.30 at 6%, 0.50 at 10%)
  assert.ok(f6 > 0.38 && f6 < 0.50, `6% climb should be noticeably boosted (got ${f6.toFixed(3)})`);
  assert.ok(f10 > 0.58 && f10 < 0.68, `10% climb should feel steep (got ${f10.toFixed(3)})`);
  assert.ok(Math.abs(f10 + computeBoostedHorizonFactor(-0.10)) < 1e-6, 'curve must be symmetric');
});

test('Chase and First-Person horizon moves monotonically across -20%..+20% while keeping rider and road framed', () => {
  const grades = [-0.20, -0.10, 0, 0.10, 0.20];

  for (const mode of ['chase', 'first-person'] as const) {
    const worldHorizons: number[] = [];
    const roadVps: number[] = [];

    for (const g of grades) {
      const spline = new CourseSpline3D(makeConstantGradeCourse(g));
      const rig = new CameraRig3D();
      const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 16000);
      rig.setMode(mode);

      const distM = 800;
      rig.update(camera, makeParams(spline, distM));

      const frame = createRoadFrame3D();
      spline.sampleRoadFrame(distM, 0, frame);
      const riderTorso = new THREE.Vector3(frame.position.x, frame.position.y + 0.12 + 1.15, frame.position.z);

      const m = measureCameraFraming(camera, riderTorso, g);
      worldHorizons.push(m.worldHorizonNdcY);
      roadVps.push(m.roadVpNdcY);

      if (g === 0) {
        assert.ok(
          Math.abs(m.worldHorizonNdcY) < 0.02 && Math.abs(m.roadVpNdcY) < 0.02,
          `${mode} at 0% grade must place horizon at screen middle (got ${m.worldHorizonNdcY.toFixed(3)})`
        );
      }

      if (g === 0.20) {
        assert.ok(
          m.roadVpNdcY > 0.70 && m.roadVpNdcY < 0.94,
          `${mode} at +20% climb must raise road horizon near top while staying in frame (got ${m.roadVpNdcY.toFixed(3)})`
        );
      }

      if (g === -0.20) {
        assert.ok(
          m.roadVpNdcY < -0.45 && m.roadVpNdcY > -0.78,
          `${mode} at -20% descent must lower road horizon near bottom while keeping road visible (got ${m.roadVpNdcY.toFixed(3)})`
        );
        if (mode === 'chase') {
          assert.ok(
            m.riderNdcY >= -0.68 && m.riderNdcY <= 0.4,
            `chase at -20% descent must keep active rider framed above bottom HUD (got riderNdcY=${m.riderNdcY.toFixed(3)})`
          );
        }
      }
    }

    // Strictly monotonic rise from -20% -> -10% -> 0% -> +10% -> +20%
    for (let i = 1; i < grades.length; i++) {
      assert.ok(
        worldHorizons[i] > worldHorizons[i - 1] + 0.03,
        `${mode} world horizon must rise monotonically (${grades[i - 1]}->${grades[i]}: ${worldHorizons[i - 1].toFixed(3)} -> ${worldHorizons[i].toFixed(3)})`
      );
      assert.ok(
        roadVps[i] > roadVps[i - 1] + 0.15,
        `${mode} road vanishing point must rise monotonically (${grades[i - 1]}->${grades[i]}: ${roadVps[i - 1].toFixed(3)} -> ${roadVps[i].toFixed(3)})`
      );
    }
  }
});

test('Gradient horizon glides smoothly over ~1 second when cresting from climb to descent', () => {
  // Crest at 1000m: +12% climb from 0..1km, then -12% descent from 1..2km
  const crestCourse: CourseRoute = {
    id: 'crest-test',
    name: 'Crest Test',
    description: 'Synthetic crest transition route',
    totalDistanceKm: 2,
    totalAscentMeters: 120,
    maxGradient: 0.12,
    sectors: [
      {
        id: 'climb',
        name: 'Climb',
        startKm: 0,
        endKm: 1,
        description: '',
        avgGradient: 0.12,
        maxGradient: 0.12,
        terrainStyle: 'steady',
      },
      {
        id: 'descent',
        name: 'Descent',
        startKm: 1,
        endKm: 2,
        description: '',
        avgGradient: -0.12,
        maxGradient: -0.12,
        terrainStyle: 'steady',
      },
    ],
    banners: [],
  };

  const spline = new CourseSpline3D(crestCourse);
  const rig = new CameraRig3D();
  const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 16000);
  rig.setMode('first-person');

  // Establish steady climbing pitch at 920m
  rig.update(camera, makeParams(spline, 920));
  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  const climbPitch = Math.asin(dir.y);
  assert.ok(climbPitch < -0.10, 'climbing pitch should tilt downward so horizon rises');

  // Ride steadily over the crest from 920m -> 1010m
  for (let f = 0; f < 60; f++) {
    rig.update(camera, makeParams(spline, 920 + f * 1.5));
  }
  camera.getWorldDirection(dir);
  const atCrestPitch = Math.asin(dir.y);

  // Immediately after crest (1 frame at 1020m), pitch should glide smoothly rather than snapping
  rig.update(camera, makeParams(spline, 1020));
  camera.getWorldDirection(dir);
  const oneFramePitch = Math.asin(dir.y);
  assert.ok(
    Math.abs(oneFramePitch - atCrestPitch) < 0.03,
    `horizon should glide smoothly rather than snapping over a crest (delta=${Math.abs(oneFramePitch - atCrestPitch).toFixed(4)})`
  );

  // After ~1.0s (60 frames at 1/60s) on the -12% descent, pitch should settle positively (horizon lowered)
  let distM = 1020;
  for (let f = 0; f < 60; f++) {
    distM += 0.25;
    rig.update(camera, makeParams(spline, distM));
  }
  camera.getWorldDirection(dir);
  const settledDescentPitch = Math.asin(dir.y);
  assert.ok(
    settledDescentPitch > 0.08,
    `after ~1s on -12% descent, horizon should have glided down smoothly (pitch=${settledDescentPitch.toFixed(3)})`
  );
});

test('Chase camera centers horizontally on the selected rider across lane changes with smooth cinematic glide', () => {
  const spline = new CourseSpline3D(makeConstantGradeCourse(0));
  const rig = new CameraRig3D();
  const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 16000);
  rig.setMode('chase');

  const frame = createRoadFrame3D();
  const distM = 700;

  // Initialize on left passing lane (-2.2m) -> initial snap places rider dead-center horizontally
  rig.update(camera, { ...makeParams(spline, distM), riderLaneM: -2.2 });
  spline.sampleRoadFrame(distM, -2.2, frame);
  const leftRiderPos = new THREE.Vector3(frame.position.x, frame.position.y + 0.12 + 1.15, frame.position.z);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  const leftNdc = leftRiderPos.clone().project(camera);
  assert.ok(
    Math.abs(leftNdc.x) < 0.04,
    `Chase camera must horizontally center rider on left lane (ndc.x=${leftNdc.x.toFixed(4)})`
  );
  const leftHorizon = measureCameraFraming(camera, leftRiderPos, 0);
  assert.ok(
    Math.abs(leftHorizon.worldHorizonNdcY) < 0.02,
    `0% grade horizon stays centered while tracking off-center rider (y=${leftHorizon.worldHorizonNdcY.toFixed(3)})`
  );

  // Shift rider across road to right edge (+2.4m): first frame should glide smoothly (not snap instantaneously)
  const camBeforeShift = camera.position.clone();
  rig.update(camera, { ...makeParams(spline, distM + 0.2), riderLaneM: 2.4 });
  const oneFrameLateralStep = camera.position.distanceTo(camBeforeShift);
  assert.ok(
    oneFrameLateralStep < 0.65,
    `Chase lateral glide should be smooth rather than instant snap (1-frame step=${oneFrameLateralStep.toFixed(3)}m)`
  );

  // After ~1.8s of smooth gliding, camera locks cleanly behind the rider on the +2.4m lane
  let d = distM + 0.2;
  for (let f = 0; f < 110; f++) {
    d += 0.2;
    rig.update(camera, { ...makeParams(spline, d), riderLaneM: 2.4 });
  }
  spline.sampleRoadFrame(d, 2.4, frame);
  const rightRiderPos = new THREE.Vector3(frame.position.x, frame.position.y + 0.12 + 1.15, frame.position.z);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  const rightNdc = rightRiderPos.clone().project(camera);
  assert.ok(
    Math.abs(rightNdc.x) < 0.04,
    `Chase camera must settle centered on rider at +2.4m lane (ndc.x=${rightNdc.x.toFixed(4)})`
  );
});

