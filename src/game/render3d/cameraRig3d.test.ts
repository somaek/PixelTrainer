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
  CAMERA_ZOOM_MAX,
  CAMERA_ZOOM_MIN,
  CameraRig3D,
  computeBoostedHorizonFactor,
  computeSpeedFactor01,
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
    speedKmh: 0,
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
        if (mode === 'chase') {
          assert.ok(
            m.worldHorizonNdcY > 0.20 && m.worldHorizonNdcY < 0.36,
            `chase at 0% grade must place elevated horizon around 60-68% up screen (got ${m.worldHorizonNdcY.toFixed(3)})`
          );
          assert.ok(
            m.riderNdcY > -0.55 && m.riderNdcY < -0.15,
            `chase at 0% grade must frame rider torso cleanly below road ahead (got ${m.riderNdcY.toFixed(3)})`
          );
        } else {
          assert.ok(
            Math.abs(m.worldHorizonNdcY) < 0.02 && Math.abs(m.roadVpNdcY) < 0.02,
            `${mode} at 0% grade must place horizon at screen middle (got ${m.worldHorizonNdcY.toFixed(3)})`
          );
        }
      }

      if (g === 0.20) {
        assert.ok(
          m.roadVpNdcY > 0.70 && m.roadVpNdcY < 0.94,
          `${mode} at +20% climb must raise road horizon near top while staying in frame (got ${m.roadVpNdcY.toFixed(3)})`
        );
      }

      if (g === -0.20) {
        if (mode === 'chase') {
          assert.ok(
            m.roadVpNdcY < -0.15 && m.roadVpNdcY > -0.55,
            `chase at -20% descent must lower road horizon while keeping road & rider visible (got ${m.roadVpNdcY.toFixed(3)})`
          );
          assert.ok(
            m.riderNdcY >= -0.68 && m.riderNdcY <= 0.1,
            `chase at -20% descent must keep active rider framed above bottom HUD (got riderNdcY=${m.riderNdcY.toFixed(3)})`
          );
        } else {
          assert.ok(
            m.roadVpNdcY < -0.45 && m.roadVpNdcY > -0.78,
            `${mode} at -20% descent must lower road horizon near bottom while keeping road visible (got ${m.roadVpNdcY.toFixed(3)})`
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
    leftHorizon.worldHorizonNdcY > 0.20 && leftHorizon.worldHorizonNdcY < 0.36,
    `0% grade racing-game chase horizon stays elevated while tracking off-center rider (y=${leftHorizon.worldHorizonNdcY.toFixed(3)})`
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

test('Default chase camera sits at calibrated 100% framing (~5.29m behind rider) on flat terrain', () => {
  const spline = new CourseSpline3D(makeConstantGradeCourse(0));
  const rig = new CameraRig3D();
  const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 16000);
  rig.setMode('chase');

  const distM = 700;
  rig.update(camera, makeParams(spline, distM));
  const frame = createRoadFrame3D();
  spline.sampleRoadFrame(distM, 0, frame);

  const horizDist = Math.hypot(
    camera.position.x - frame.position.x,
    camera.position.z - frame.position.z
  );
  assert.ok(
    horizDist >= 5.0 && horizDist <= 5.6,
    `Default chase camera horizontal distance should be ~5.29m (got ${horizDist.toFixed(2)}m)`
  );
});

test('computeSpeedFactor01 applies smoothstep between 30 km/h and 75 km/h', () => {
  assert.equal(computeSpeedFactor01(0), 0);
  assert.equal(computeSpeedFactor01(30), 0);
  assert.equal(computeSpeedFactor01(75), 1);
  assert.equal(computeSpeedFactor01(95), 1);

  const mid = computeSpeedFactor01(52.5);
  assert.ok(Math.abs(mid - 0.5) < 1e-6, `midpoint 52.5 km/h should equal 0.5 (got ${mid})`);
  const lowQuarter = computeSpeedFactor01(41.25);
  assert.ok(lowQuarter > 0.14 && lowQuarter < 0.17, `quarter ramp smoothstep ~0.15625 (got ${lowQuarter})`);
});

test('Chase and First-Person dynamic FOV and Chase height drop scale smoothly with speed without micro-vibration', () => {
  const spline = new CourseSpline3D(makeConstantGradeCourse(0));
  const frame = createRoadFrame3D();

  // Chase mode: base FOV 56 -> 72, elevated height 2.64m -> 2.37m
  const chaseRig = new CameraRig3D();
  const chaseCam = new THREE.PerspectiveCamera(56, 16 / 9, 0.5, 16000);
  chaseRig.setMode('chase');

  let distM = 400;
  chaseRig.update(chaseCam, { ...makeParams(spline, distM), speedKmh: 25 });
  spline.sampleRoadFrame(distM, 0, frame);
  const slowHeight = chaseCam.position.y - (frame.position.y + 0.12);
  assert.equal(chaseCam.fov, 56);
  assert.ok(Math.abs(slowHeight - 2.64) < 0.02, `slow chase height should be 2.64m (got ${slowHeight.toFixed(3)})`);

  // Steady flat speed -> position Y should have zero micro-vibration across frames
  chaseRig.update(chaseCam, { ...makeParams(spline, distM), speedKmh: 25 });
  assert.ok(
    Math.abs(chaseCam.position.y - (frame.position.y + 0.12 + 2.64)) < 0.01,
    'road micro-vibration must remain disabled'
  );

  // Accelerate to 80 km/h over 2.5 seconds -> FOV approaches 72, height drops to 2.37m
  for (let f = 0; f < 150; f++) {
    distM += 0.25;
    chaseRig.update(chaseCam, { ...makeParams(spline, distM), speedKmh: 80 });
  }
  spline.sampleRoadFrame(distM, 0, frame);
  const fastHeight = chaseCam.position.y - (frame.position.y + 0.12);
  assert.ok(Math.abs(chaseCam.fov - 72) < 0.05, `high-speed chase FOV should converge to 72 (got ${chaseCam.fov.toFixed(2)})`);
  assert.ok(Math.abs(fastHeight - 2.37) < 0.02, `high-speed chase height should drop to 2.37m (got ${fastHeight.toFixed(3)})`);

  // First-Person mode: base FOV 68 -> 86
  const fpRig = new CameraRig3D();
  const fpCam = new THREE.PerspectiveCamera(68, 16 / 9, 0.45, 16000);
  fpRig.setMode('first-person');

  distM = 400;
  fpRig.update(fpCam, { ...makeParams(spline, distM), speedKmh: 20 });
  assert.equal(fpCam.fov, 68);

  for (let f = 0; f < 150; f++) {
    distM += 0.25;
    fpRig.update(fpCam, { ...makeParams(spline, distM), speedKmh: 75 });
  }
  assert.ok(Math.abs(fpCam.fov - 86) < 0.05, `high-speed FP FOV should converge to 86 (got ${fpCam.fov.toFixed(2)})`);
});

test('Corner-lean camera roll clamps to ±7° (FP) and ±3.5° (Chase), composes cleanly after gradient lookAt', () => {
  const spline = new CourseSpline3D(makeConstantGradeCourse(0.10));
  const localUp = new THREE.Vector3();
  const worldFwd = new THREE.Vector3();

  // First-Person on +10% climb with heavy right turn (riderLeanRad = +0.70 rad)
  const fpRig = new CameraRig3D();
  const fpCam = new THREE.PerspectiveCamera(68, 16 / 9, 0.45, 16000);
  fpRig.setMode('first-person');

  let distM = 500;
  fpRig.update(fpCam, { ...makeParams(spline, distM), speedKmh: 45, riderLeanRad: 0.70 });
  for (let f = 0; f < 120; f++) {
    distM += 0.2;
    fpRig.update(fpCam, { ...makeParams(spline, distM), speedKmh: 45, riderLeanRad: 0.70 });
  }
  fpCam.updateMatrixWorld(true);
  fpCam.getWorldDirection(worldFwd);
  // Gradient pitch down on +10% climb must remain preserved
  assert.ok(Math.asin(worldFwd.y) < -0.10, 'gradient climb pitch preserved under corner roll');
  // Camera local +Y tilts toward camera local +X (leaning right into right turn) with angle clamped to 0.12 rad
  localUp.set(0, 1, 0).applyQuaternion(fpCam.quaternion);
  const fpCamRight = new THREE.Vector3(1, 0, 0).applyQuaternion(fpCam.quaternion);
  const fpBankAngle = Math.asin(
    localUp.dot(new THREE.Vector3().crossVectors(fpCamRight, new THREE.Vector3(0, 1, 0)).lengthSq() > 0 ? fpCamRight : fpCamRight)
  );
  // Project worldUp into camera plane to measure exact roll around camera forward axis
  const camRightWorld = new THREE.Vector3(1, 0, 0).applyQuaternion(fpCam.quaternion);
  const rollSin = camRightWorld.y; // negative when right edge dips down (clockwise lean right)
  assert.ok(rollSin < -0.10 && Math.abs(Math.asin(-rollSin) - 0.12) < 0.01, `FP roll should clamp to ~0.12 rad leaning right (sin=${rollSin.toFixed(4)})`);
  assert.ok(Number.isFinite(fpBankAngle));

  // Chase on +10% climb with heavy left turn (riderLeanRad = -0.70 rad)
  const chaseRig = new CameraRig3D();
  const chaseCam = new THREE.PerspectiveCamera(52, 16 / 9, 0.9, 16000);
  chaseRig.setMode('chase');

  distM = 500;
  chaseRig.update(chaseCam, { ...makeParams(spline, distM), speedKmh: 45, riderLeanRad: -0.70 });
  for (let f = 0; f < 120; f++) {
    distM += 0.2;
    chaseRig.update(chaseCam, { ...makeParams(spline, distM), speedKmh: 45, riderLeanRad: -0.70 });
  }
  chaseCam.updateMatrixWorld(true);
  chaseCam.getWorldDirection(worldFwd);
  assert.ok(Math.asin(worldFwd.y) < -0.05, 'chase gradient climb pitch preserved under corner roll');
  const chaseRightWorld = new THREE.Vector3(1, 0, 0).applyQuaternion(chaseCam.quaternion);
  // Left turn raises right edge of camera (camRightWorld.y > 0), clamped to 0.06 rad (~3.5 deg)
  assert.ok(
    chaseRightWorld.y > 0.05 && Math.abs(Math.asin(chaseRightWorld.y) - 0.06) < 0.008,
    `Chase roll should clamp to ~0.06 rad leaning left (sin=${chaseRightWorld.y.toFixed(4)})`
  );
});

test('Mode switches and look-back cleanly reset FOV and roll, and projection updates skip steady frames', () => {
  const spline = new CourseSpline3D(makeConstantGradeCourse(0));
  const rig = new CameraRig3D();
  const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.9, 16000);

  let projCalls = 0;
  const origUpdateProj = camera.updateProjectionMatrix.bind(camera);
  camera.updateProjectionMatrix = () => {
    projCalls++;
    origUpdateProj();
  };

  // Warm up Chase at 75 km/h with heavy corner lean
  let distM = 500;
  rig.setMode('chase');
  rig.update(camera, { ...makeParams(spline, distM), speedKmh: 75, riderLeanRad: 0.6 });
  for (let f = 0; f < 150; f++) {
    distM += 0.25;
    rig.update(camera, { ...makeParams(spline, distM), speedKmh: 75, riderLeanRad: 0.6 });
  }
  assert.ok(camera.fov > 71.5);

  // Steady state at 75 km/h should NOT keep calling updateProjectionMatrix
  const callsBeforeSteady = projCalls;
  for (let f = 0; f < 20; f++) {
    distM += 0.25;
    rig.update(camera, { ...makeParams(spline, distM), speedKmh: 75, riderLeanRad: 0.6 });
  }
  assert.equal(projCalls, callsBeforeSteady, 'steady-speed frames must not call updateProjectionMatrix');

  // Switch to First-Person at 75 km/h: resets FOV immediately to base 68 and zeroes roll on cut frame
  rig.setMode('first-person');
  rig.update(camera, { ...makeParams(spline, distM), speedKmh: 75, riderLeanRad: 0.6 });
  assert.equal(camera.fov, 68);
  assert.ok(projCalls > callsBeforeSteady, 'mode switch must update projection matrix');
  const rightOnSwitch = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  assert.ok(Math.abs(rightOnSwitch.y) < 1e-4, 'roll must reset to 0 on mode switch');

  // Ramp FP FOV up, then toggle look-back -> resets cleanly to Rear Moto FOV 52 and zero roll
  for (let f = 0; f < 120; f++) {
    distM += 0.25;
    rig.update(camera, { ...makeParams(spline, distM), speedKmh: 75, riderLeanRad: 0.6 });
  }
  assert.ok(camera.fov > 85);

  rig.setLookBack(true);
  rig.update(camera, { ...makeParams(spline, distM), speedKmh: 75, riderLeanRad: 0.6 });
  assert.equal(camera.fov, 52);
  const rightOnLookBack = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  assert.ok(Math.abs(rightOnLookBack.y) < 1e-4, 'rear-view look-back must have zero corner roll');

  // Side and Helicopter views keep exact untouched base FOV and zero roll even at 80 km/h + lean
  rig.setLookBack(false);
  rig.setMode('side-view');
  rig.update(camera, { ...makeParams(spline, distM), speedKmh: 80, riderLeanRad: 0.6 });
  assert.equal(camera.fov, 38);
  assert.ok(Math.abs(new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).y) < 1e-4);

  rig.setMode('helicopter');
  rig.update(camera, { ...makeParams(spline, distM), speedKmh: 80, riderLeanRad: 0.6 });
  assert.equal(camera.fov, 48);
  assert.ok(Math.abs(new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).y) < 1e-4);
});

function makeHairpinCourse(radiusM: number, turnSign: 1 | -1 = 1): CourseRoute {
  // Build a straight entry (150m), a 180° circular hairpin of radius `radiusM`, and a straight exit (150m)
  const originLat = 45.08;
  const originLon = 6.06;
  const metersPerDegLat = 111194.92664455873;
  const cosLat = Math.cos((originLat * Math.PI) / 180);

  const pts: Array<{ lat: number; lon: number; ele: number; cumulativeDistanceMeters: number }> = [];
  const pushXZ = (x: number, z: number, cumDist: number) => {
    const lat = originLat - z / metersPerDegLat;
    const lon = originLon + x / (metersPerDegLat * cosLat);
    pts.push({ lat, lon, ele: 1200 + cumDist * 0.04, cumulativeDistanceMeters: cumDist });
  };

  let dist = 0;
  // Entry straight heading -Z (North)
  const straightLen = 150;
  const stepM = 2.0;
  for (let s = 0; s <= straightLen; s += stepM) {
    pushXZ(0, -s, dist);
    dist += stepM;
  }
  dist = straightLen;

  // 180° hairpin arc of radius radiusM:
  // Right turn (turnSign = +1): center at (+radiusM, -straightLen), sweeps from angle π -> 0 in (x, -z)
  // Left turn (turnSign = -1): center at (-radiusM, -straightLen)
  const arcLen = Math.PI * radiusM;
  const arcSteps = Math.max(24, Math.round(arcLen / 1.5));
  for (let i = 1; i <= arcSteps; i++) {
    const theta = (i / arcSteps) * Math.PI;
    const x = turnSign * radiusM * (1 - Math.cos(theta));
    const z = -straightLen - radiusM * Math.sin(theta);
    dist = straightLen + (i / arcSteps) * arcLen;
    pushXZ(x, z, dist);
  }

  // Exit straight heading +Z (South)
  const exitX = turnSign * 2 * radiusM;
  for (let s = stepM; s <= straightLen; s += stepM) {
    pushXZ(exitX, -straightLen + s, straightLen + arcLen + s);
  }

  const totalDistM = straightLen + arcLen + straightLen;
  return {
    id: `hairpin-r${radiusM}-${turnSign > 0 ? 'right' : 'left'}`,
    name: `Hairpin R=${radiusM}m`,
    description: 'Synthetic 180° mountain switchback test route',
    totalDistanceKm: totalDistM / 1000,
    totalAscentMeters: totalDistM * 0.04,
    maxGradient: 0.04,
    sectors: [
      {
        id: 's1',
        name: 'Switchback',
        startKm: 0,
        endKm: totalDistM / 1000,
        description: '',
        avgGradient: 0.04,
        maxGradient: 0.04,
        terrainStyle: 'steady',
      },
    ],
    banners: [],
    gpxTrackPoints: pts,
  };
}

test('Chase camera eliminates 180° hairpin yaw lag, peeks into corner exit, and applies outside-orbit rear-3/4 offset', () => {
  for (const turnSign of [1, -1] as const) {
    const radiusM = 14;
    const course = makeHairpinCourse(radiusM, turnSign);
    const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });
    const rig = new CameraRig3D();
    const camera = new THREE.PerspectiveCamera(56, 16 / 9, 0.9, 16000);
    rig.setMode('chase');

    const dt = 1 / 60;
    const speedMps = 10.0; // 36 km/h through tight R=14m hairpin
    const speedKmh = speedMps * 3.6;
    let distM = 80;

    // Warm up on entry straight
    rig.update(camera, { ...makeParams(spline, distM), speedKmh });

    const frame = createRoadFrame3D();
    const camDir = new THREE.Vector3();
    const riderProj = new THREE.Vector3();
    let maxYawLagDeg = 0;
    let maxOutsideLatM = 0;
    let maxExitAbsNdcX = 0;
    let sawExitPeek = false;

    const arcStart = 150;
    const arcMid = 150 + (Math.PI * radiusM) * 0.5;
    const arcEnd = 150 + Math.PI * radiusM;

    while (distM < arcEnd + 45) {
      distM += speedMps * dt;
      rig.update(camera, { ...makeParams(spline, distM), speedKmh, dt });

      if (distM >= arcStart + 4 && distM <= arcEnd + 15) {
        spline.sampleRoadFrame(distM, 0, frame);
        camera.updateMatrixWorld(true);
        camera.getWorldDirection(camDir);

        if (distM >= arcMid) {
          riderProj.set(frame.position.x, frame.position.y + 1.1, frame.position.z).project(camera);
          if (Math.abs(riderProj.x) > maxExitAbsNdcX) {
            maxExitAbsNdcX = Math.abs(riderProj.x);
          }
        }
      }

      if (distM >= arcStart + 4 && distM <= arcEnd - 2) {
        // Horizontal camera look direction vs rider road tangent
        const cLen = Math.hypot(camDir.x, camDir.z) || 1;
        const tLen = Math.hypot(frame.tangent.x, frame.tangent.z) || 1;
        const cx = camDir.x / cLen;
        const cz = camDir.z / cLen;
        const tx = frame.tangent.x / tLen;
        const tz = frame.tangent.z / tLen;
        const dot = Math.max(-1, Math.min(1, cx * tx + cz * tz));
        const cross = tx * cz - tz * cx; // + = camera looks further right than tangent
        const signedAheadDeg = (Math.atan2(cross, dot) * 180) / Math.PI;

        // Lag behind the turn direction would be negative signedAheadDeg * turnSign
        const lagDeg = -signedAheadDeg * turnSign;
        if (lagDeg > maxYawLagDeg) maxYawLagDeg = lagDeg;
        if (signedAheadDeg * turnSign > 6.0) sawExitPeek = true;

        // Lateral offset of camera relative to rider along road right vector:
        // Right turn (+1) -> outside is -right; Left turn (-1) -> outside is +right.
        const relX = camera.position.x - frame.position.x;
        const relZ = camera.position.z - frame.position.z;
        const camLatOnRight = relX * frame.right.x + relZ * frame.right.z;
        const outsideOffset = -turnSign * camLatOnRight;
        if (outsideOffset > maxOutsideLatM) maxOutsideLatM = outsideOffset;
      }
    }

    assert.ok(
      maxYawLagDeg < 15,
      `turnSign=${turnSign}: chase camera must not lag behind hairpin heading (maxLag=${maxYawLagDeg.toFixed(1)}°)`
    );
    assert.ok(
      sawExitPeek,
      `turnSign=${turnSign}: chase lookahead must visibly peek into hairpin apex/exit`
    );
    assert.ok(
      maxOutsideLatM >= 0.25 && maxOutsideLatM <= 2.0,
      `turnSign=${turnSign}: chase camera must frame rear-3/4 outside view in hairpin without over-orbit (outsideLat=${maxOutsideLatM.toFixed(2)}m)`
    );
    assert.ok(
      maxExitAbsNdcX < 0.42,
      `turnSign=${turnSign}: rider must stay well-centered through hairpin second half and exit without far-edge over-lead (maxExitAbsNdcX=${maxExitAbsNdcX.toFixed(3)})`
    );
  }
});

test('CameraRig3D exposes chase tuning defaults, updates, and reset', () => {
  const rig = new CameraRig3D();
  assert.equal(rig.getChaseTuning().camLookaheadScale, 0.8);
  assert.equal(rig.getChaseTuning().camCurvatureYawBoost, 3.0);
  assert.equal(rig.getChaseTuning().camAzimuthBiasBase, 0.15);
  assert.equal(rig.getChaseTuning().camAzimuthBiasMax, 0.36);
  assert.equal(rig.getChaseTuning().camOutsideOrbitMaxM, 0.40);

  rig.setChaseTuning({
    camLookaheadScale: 1.1,
    camCurvatureYawBoost: 4.5,
    camAzimuthBiasBase: 0.20,
    camAzimuthBiasMax: 0.45,
    camOutsideOrbitMaxM: 0.55,
  });
  assert.equal(rig.getChaseTuning().camLookaheadScale, 1.1);
  assert.equal(rig.getChaseTuning().camCurvatureYawBoost, 4.5);
  assert.equal(rig.getChaseTuning().camAzimuthBiasBase, 0.20);
  assert.equal(rig.getChaseTuning().camAzimuthBiasMax, 0.45);
  assert.equal(rig.getChaseTuning().camOutsideOrbitMaxM, 0.55);

  rig.resetChaseTuning();
  assert.equal(rig.getChaseTuning().camLookaheadScale, 0.8);
  assert.equal(rig.getChaseTuning().camCurvatureYawBoost, 3.0);
  assert.equal(rig.getChaseTuning().camAzimuthBiasBase, 0.15);
  assert.equal(rig.getChaseTuning().camAzimuthBiasMax, 0.36);
  assert.equal(rig.getChaseTuning().camOutsideOrbitMaxM, 0.40);
});

test('Widened zoom range (40%-250%) produces distinct monotonic chase and side-view framing', () => {
  const flatRoute = makeConstantGradeCourse(0);
  const spline = new CourseSpline3D(flatRoute);
  const frame = createRoadFrame3D();
  spline.sampleRoadFrame(1000, 0, frame);
  const roadLevelTerrain = {
    sampleTerrainHeight: () => frame.position.y,
  } as unknown as Terrain3D;

  assert.equal(CAMERA_ZOOM_MIN, 0.4);
  assert.equal(CAMERA_ZOOM_MAX, 2.5);

  const zoomSteps = [0.4, 0.6, 0.8, 1.0, 1.2, 1.6, 2.0, 2.5];
  const chaseResults: { zoom: number; dist: number; height: number; near: number }[] = [];

  for (const zoom of zoomSteps) {
    const rig = new CameraRig3D();
    const camera = new THREE.PerspectiveCamera(56, 16 / 9, 0.9, 16000);
    rig.update(camera, {
      ...makeParams(spline, 1000, roadLevelTerrain),
      zoom,
    });
    const dist = Math.hypot(
      camera.position.x - frame.position.x,
      camera.position.z - frame.position.z
    );
    const height = camera.position.y - frame.position.y;
    chaseResults.push({ zoom, dist, height, near: camera.near });
  }

  for (let i = 1; i < chaseResults.length; i++) {
    const prev = chaseResults[i - 1];
    const curr = chaseResults[i];
    assert.ok(
      curr.dist < prev.dist - 0.35,
      `Chase distance must decrease from zoom ${prev.zoom} (${prev.dist.toFixed(2)}m) to ${curr.zoom} (${curr.dist.toFixed(2)}m)`
    );
    assert.ok(
      curr.height < prev.height - 0.15,
      `Chase height must decrease from zoom ${prev.zoom} (${prev.height.toFixed(2)}m) to ${curr.zoom} (${curr.height.toFixed(2)}m)`
    );
  }

  const defaultResult = chaseResults.find((r) => r.zoom === 1.0)!;
  const maxZoomResult = chaseResults.find((r) => r.zoom === 2.5)!;
  assert.ok(Math.abs(defaultResult.near - 0.9) < 1e-4, '100% zoom preserves 0.9m near clip');
  assert.ok(
    maxZoomResult.near <= 0.5 && maxZoomResult.near >= 0.45 - 1e-4,
    `250% zoom pulls near clip in to prevent rear-wheel clipping (got ${maxZoomResult.near.toFixed(3)})`
  );
  assert.ok(
    maxZoomResult.height >= 0.65 && maxZoomResult.height < 1.4,
    `250% zoom lowers cleanly below the old 2.0m terrain floor (got ${maxZoomResult.height.toFixed(2)}m)`
  );

  // Side-view lateral offset should also scale distinctly across 40%..250%
  const sideDists: number[] = [];
  for (const zoom of [0.4, 0.6, 1.0, 1.6, 2.5]) {
    const rig = new CameraRig3D();
    rig.setMode('side-view');
    const camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.9, 16000);
    rig.update(camera, {
      ...makeParams(spline, 1000, null),
      zoom,
    });
    const sideFrame = createRoadFrame3D();
    spline.sampleRoadFrame(1002.5, 0, sideFrame);
    sideDists.push(
      Math.hypot(camera.position.x - sideFrame.position.x, camera.position.z - sideFrame.position.z)
    );
  }
  for (let i = 1; i < sideDists.length; i++) {
    assert.ok(
      sideDists[i] < sideDists[i - 1] - 1.5,
      `Side-view lateral distance must decrease monotonically (${sideDists.map((d) => d.toFixed(2)).join(' > ')})`
    );
  }
});


