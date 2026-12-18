/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { CourseRoute, RiderState } from '../types.ts';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';
import { resolveRiderKitColors3D } from './teamKitPalette3d.ts';
import {
  CRANK_GRACE_BACK_RAD,
  CRANK_STRAIGHT_BRAKE_DEBOUNCE_SEC,
  CrankCaptureMode,
  CrankTargetKind,
  LEVEL_CRANK_TARGET_A_RAD,
  LEVEL_CRANK_TARGET_B_RAD,
  createCrankCaptureState,
  forwardAngularArcRad,
  selectCrankTargetAndMode,
  stepCrankCapture,
  type CrankCaptureInput,
} from './crankCapture3d.ts';
import {
  PELOTON_MID_LOD_DIST_M,
  PelotonRenderer3D,
  wrapShortestAngleDelta,
  type PelotonUpdateTimings3D,
} from './pelotonRenderer3d.ts';

const DEG_TO_RAD = Math.PI / 180;
const TWO_PI = Math.PI * 2;

function makeStraightCourse(lengthKm = 3.0): CourseRoute {
  const stepM = 50;
  const totalM = lengthKm * 1000;
  const routePoints = [];
  for (let d = 0; d <= totalM; d += stepM) {
    routePoints.push({ x: d, y: 0, elevation: 100 });
  }
  return {
    id: 'crank-pack-test-course',
    name: 'Test Flat',
    country: 'FR',
    region: 'Flat',
    distanceKm: lengthKm,
    elevationGainM: 0,
    difficulty: 'flat',
    description: 'Flat test road',
    profile: [
      { distKm: 0, elevM: 100 },
      { distKm: lengthKm, elevM: 100 },
    ],
    routePoints,
    sprints: [],
    komClimbs: [],
    surfaceSectors: [],
  } as unknown as CourseRoute;
}

function makeTestRider(overrides: Partial<RiderState> & { id: string }): RiderState {
  return {
    name: overrides.name ?? overrides.id,
    team: overrides.team ?? 'Team A',
    jerseyColor: overrides.jerseyColor ?? '#2563eb',
    accentColor: overrides.accentColor ?? '#eef2f6',
    helmetColor: overrides.helmetColor ?? '#232934',
    isPlayer: overrides.isPlayer ?? false,
    distance: overrides.distance ?? 200,
    laneOffset: overrides.laneOffset ?? 0,
    speed: overrides.speed ?? 12.5,
    power: overrides.power ?? 260,
    criticalPower: overrides.criticalPower ?? 320,
    cadence: overrides.cadence ?? 90,
    pedalAngle: overrides.pedalAngle ?? 0.4,
    posture: overrides.posture ?? 'hoods',
    heightCm: overrides.heightCm ?? 178,
    weightKg: overrides.weightKg ?? 68,
    currentGradient: overrides.currentGradient ?? 0,
    draftBenefit: overrides.draftBenefit ?? 0,
    brakeIntensity: overrides.brakeIntensity ?? 0,
    hasFinished: overrides.hasFinished ?? false,
    ...overrides,
  } as unknown as RiderState;
}

test('Crank capture: cornering entry (<=10 deg grace settle back vs >10 deg forward pedal), zero overshoot & zero exit snap', () => {
  const dt = 1 / 60;

  // Sweep 24 entry angles around the clock for right-turn outside-foot-down (target = 0 rad)
  for (let idx = 0; idx < 24; idx++) {
    const startAngle = (idx / 24) * TWO_PI;
    const state = createCrankCaptureState(startAngle);
    const input: CrankCaptureInput = {
      dtSec: dt,
      simPedalAngleRad: startAngle,
      cadenceRpm: 90,
      isCornerCrankParked: false,
      cornerTurnDir: 0,
      isSuperTuck: false,
      isStraightBraking: false,
      isZeroCadenceCoast: false,
    };
    stepCrankCapture(state, input); // initialize

    // Enter tight right turn (target = 0)
    input.isCornerCrankParked = true;
    input.cornerTurnDir = 1;
    let prev = state.angleRad;
    let maxStep = 0;
    const expectedGrace =
      forwardAngularArcRad(0, startAngle) > 0.004 &&
      forwardAngularArcRad(0, startAngle) <= CRANK_GRACE_BACK_RAD;

    for (let f = 0; f < 90; f++) {
      const next = stepCrankCapture(state, input);
      const signedDelta = wrapShortestAngleDelta(next - prev);
      maxStep = Math.max(maxStep, Math.abs(signedDelta));
      if (f === 0 && Math.abs(signedDelta) > 1e-6) {
        if (expectedGrace) {
          assert.ok(signedDelta < 0, `angle ${startAngle.toFixed(2)} within 10 deg must ease backward`);
        } else {
          assert.ok(signedDelta > 0, `angle ${startAngle.toFixed(2)} outside 10 deg must pedal forward`);
        }
      }
      prev = next;
    }

    assert.equal(state.mode, CrankCaptureMode.Locked, `start=${startAngle.toFixed(2)} must lock cleanly`);
    assert.ok(
      Math.abs(wrapShortestAngleDelta(state.angleRad - 0)) < 1e-5,
      `must lock exactly at 0 rad (got ${state.angleRad})`
    );
    assert.ok(maxStep < 0.25, `no single-frame snap allowed (maxStep=${maxStep.toFixed(4)} rad)`);

    // Exit cornering -> must resume continuously from 0 rad without jumping even if simPedalAngle is far away
    const expectedPedalStep = (90 / 60) * TWO_PI * dt;
    input.isCornerCrankParked = false;
    input.cornerTurnDir = 0;
    input.simPedalAngleRad = (input.simPedalAngleRad + expectedPedalStep) % TWO_PI;
    const beforeExit = state.angleRad;
    const afterExit = stepCrankCapture(state, input);
    const exitDelta = wrapShortestAngleDelta(afterExit - beforeExit);
    assert.ok(
      Math.abs(exitDelta - expectedPedalStep) < 1e-4,
      `exit must resume smoothly from parked angle (got delta=${exitDelta.toFixed(5)} vs ${expectedPedalStep.toFixed(5)})`
    );
  }
});

test('Crank capture: S-bend chicane left<->right switch pedals forward ~180 deg with zero backward spin or snap', () => {
  const dt = 1 / 60;
  const state = createCrankCaptureState(0);
  const input: CrankCaptureInput = {
    dtSec: dt,
    simPedalAngleRad: 0,
    cadenceRpm: 92,
    isCornerCrankParked: true,
    cornerTurnDir: 1, // Right turn -> target 0
    isSuperTuck: false,
    isStraightBraking: false,
    isZeroCadenceCoast: false,
  };
  stepCrankCapture(state, input);
  stepCrankCapture(state, input);
  assert.equal(state.mode, CrankCaptureMode.Locked);
  assert.equal(state.angleRad, 0);

  // Flip abruptly to left turn (target = π) — chicane S-bend!
  input.cornerTurnDir = -1;
  let prev = state.angleRad;
  let totalForward = 0;
  let maxSingleFrameStep = 0;

  for (let f = 0; f < 60; f++) {
    const next = stepCrankCapture(state, input);
    const signedDelta = wrapShortestAngleDelta(next - prev);
    assert.ok(signedDelta >= -1e-6, `S-bend flip must never spin backward (frame ${f}, delta=${signedDelta})`);
    totalForward += Math.max(0, signedDelta);
    maxSingleFrameStep = Math.max(maxSingleFrameStep, signedDelta);
    prev = next;
  }

  assert.equal(state.mode, CrankCaptureMode.Locked);
  assert.ok(Math.abs(wrapShortestAngleDelta(state.angleRad - Math.PI)) < 1e-5);
  assert.ok(Math.abs(totalForward - Math.PI) < 0.02, `must travel ~π forward (got ${totalForward.toFixed(3)})`);
  assert.ok(maxSingleFrameStep < 0.25, `chicane must not snap in 1 frame (maxStep=${maxSingleFrameStep.toFixed(3)})`);
});

test('Crank capture: straight braking 0.20s debounce & 2-fold level cranks for braking and superTuck', () => {
  const dt = 1 / 60;
  const startAngle = 1.1; // ~63°, closer forward to π/2 (~90°) than 3π/2 (~270°)
  const state = createCrankCaptureState(startAngle);
  const input: CrankCaptureInput = {
    dtSec: dt,
    simPedalAngleRad: startAngle,
    cadenceRpm: 0,
    isCornerCrankParked: false,
    cornerTurnDir: 0,
    isSuperTuck: false,
    isStraightBraking: true,
    isZeroCadenceCoast: true, // Even if cadence=0 during straight braking, debounce must hold!
  };
  stepCrankCapture(state, input); // init

  // Micro-brake for 0.15s (< 0.20s debounce): crank stays held smoothly without capturing
  for (let f = 0; f < 9; f++) {
    stepCrankCapture(state, input);
  }
  assert.ok(state.straightBrakeTimerSec < CRANK_STRAIGHT_BRAKE_DEBOUNCE_SEC);
  assert.equal(state.mode, CrankCaptureMode.Pedaling);
  assert.ok(Math.abs(state.angleRad - startAngle) < 1e-6, 'micro-brake <0.20s must hold without flickering');

  // Sustained straight braking past 0.20s: smoothly pedals forward into π/2 (closer of 2-fold symmetric targets)
  let prev = state.angleRad;
  let maxStep = 0;
  for (let f = 0; f < 45; f++) {
    const next = stepCrankCapture(state, input);
    const d = wrapShortestAngleDelta(next - prev);
    assert.ok(d >= -1e-6, 'braking capture from 1.1 rad must move forward to π/2');
    maxStep = Math.max(maxStep, d);
    prev = next;
  }
  assert.equal(state.mode, CrankCaptureMode.Locked);
  assert.ok(Math.abs(state.angleRad - LEVEL_CRANK_TARGET_A_RAD) < 1e-5);
  assert.ok(maxStep < 0.22);

  // Verify 2-fold symmetry picks 3π/2 when starting at 2.1 rad (~120° -> forward arc to 3π/2 is 150° < 330°)
  const sym = selectCrankTargetAndMode(2.1, CrankTargetKind.Level2Fold);
  assert.equal(sym.targetAngleRad, LEVEL_CRANK_TARGET_B_RAD);
  assert.equal(sym.mode, CrankCaptureMode.CapturingForward);

  // Verify superTuck captures smoothly from 2.1 rad to 3π/2 (zero 1-frame snap to π/2) and resumes cleanly
  const tuckState = createCrankCaptureState(2.1);
  const tuckInput: CrankCaptureInput = {
    dtSec: dt,
    simPedalAngleRad: 2.1,
    cadenceRpm: 88,
    isCornerCrankParked: false,
    cornerTurnDir: 0,
    isSuperTuck: false,
    isStraightBraking: false,
    isZeroCadenceCoast: false,
  };
  stepCrankCapture(tuckState, tuckInput);
  tuckInput.isSuperTuck = true;
  tuckInput.cadenceRpm = 0;

  let prevTuck = tuckState.angleRad;
  let maxTuckStep = 0;
  for (let f = 0; f < 60; f++) {
    const next = stepCrankCapture(tuckState, tuckInput);
    maxTuckStep = Math.max(maxTuckStep, Math.abs(wrapShortestAngleDelta(next - prevTuck)));
    prevTuck = next;
  }
  assert.equal(tuckState.mode, CrankCaptureMode.Locked);
  assert.ok(Math.abs(tuckState.angleRad - LEVEL_CRANK_TARGET_B_RAD) < 1e-5);
  assert.ok(maxTuckStep < 0.22, `superTuck must not snap in 1 frame (maxStep=${maxTuckStep.toFixed(4)})`);
  assert.ok(tuckState.levelFootBlend > 0.95, 'levelFootBlend must smoothly ramp to ~1 in superTuck');

  // Exit superTuck -> resumes continuously from 3π/2
  tuckInput.isSuperTuck = false;
  tuckInput.cadenceRpm = 90;
  tuckInput.simPedalAngleRad = (tuckInput.simPedalAngleRad + (90 / 60) * TWO_PI * dt) % TWO_PI;
  const resumed = stepCrankCapture(tuckState, tuckInput);
  const resumeDelta = wrapShortestAngleDelta(resumed - LEVEL_CRANK_TARGET_B_RAD);
  assert.ok(resumeDelta > 0 && resumeDelta < 0.25, 'exiting superTuck must resume smoothly from 3π/2');
});

test('Crank capture: 4x/8x sim-speed and low-FPS safety (zero backward aliasing and zero capture overshoot)', () => {
  // 1. Pedaling at 8x sim speed & 20 FPS (dt = 0.40s -> 95 RPM advances ~3.98 rad > π!)
  const pedState = createCrankCaptureState(0.5);
  const pedInput: CrankCaptureInput = {
    dtSec: 0.4,
    simPedalAngleRad: 0.5,
    cadenceRpm: 95,
    isCornerCrankParked: false,
    cornerTurnDir: 0,
    isSuperTuck: false,
    isStraightBraking: false,
    isZeroCadenceCoast: false,
  };
  stepCrankCapture(pedState, pedInput);
  const before = pedState.angleRad;
  pedInput.simPedalAngleRad = (0.5 + (95 / 60) * TWO_PI * 0.4) % TWO_PI;
  const after = stepCrankCapture(pedState, pedInput);
  const expected = (before + (95 / 60) * TWO_PI * 0.4) % TWO_PI;
  assert.ok(
    Math.abs(wrapShortestAngleDelta(after - expected)) < 1e-5,
    '8x sim-speed pedaling must advance strictly forward without wrapShortestAngleDelta backward aliasing'
  );

  // 2. Capture with huge dt = 0.5s approaching target from 20 deg behind: must lock cleanly at exact target without overshooting
  const capState = createCrankCaptureState(TWO_PI - 20 * DEG_TO_RAD);
  const capInput: CrankCaptureInput = {
    dtSec: 0.5,
    simPedalAngleRad: TWO_PI - 20 * DEG_TO_RAD,
    cadenceRpm: 90,
    isCornerCrankParked: true,
    cornerTurnDir: 1,
    isSuperTuck: false,
    isStraightBraking: false,
    isZeroCadenceCoast: false,
  };
  stepCrankCapture(capState, capInput);
  const landed = stepCrankCapture(capState, capInput);
  assert.equal(capState.mode, CrankCaptureMode.Locked);
  assert.equal(landed, 0, 'capture must clamp cleanly at exact target with zero overshoot at large dt');
});

test('PelotonRenderer3D: 6-plane frustum culling, dense visible-instance packing, kit/color alignment & steady-state zero-upload', () => {
  const course = makeStraightCourse(2.5);
  const spline = new CourseSpline3D(course);
  const renderer = new PelotonRenderer3D(32);

  // 6 riders with distinct teams/jerseys:
  // r0 (behind camera), r1 (visible near), r2 (far left outside frustum? -> distance > 180m),
  // r3 (visible GC leader), r4 (behind camera), r5 (visible KOM leader)
  const riders: RiderState[] = [
    makeTestRider({ id: 'r0', team: 'Soudal Quick-Step', distance: 120, isPlayer: false }),
    makeTestRider({ id: 'r1', team: 'Visma | Lease a Bike', distance: 215, isPlayer: true }),
    makeTestRider({ id: 'r2', team: 'UAE Team Emirates - XRG', distance: 460, isPlayer: false }),
    makeTestRider({ id: 'r3', team: 'Netcompany INEOS', distance: 228, activeJersey: 'gc' }),
    makeTestRider({ id: 'r4', team: 'Lidl - Trek', distance: 150, isPlayer: false }),
    makeTestRider({ id: 'r5', team: 'Bahrain Victorious', distance: 242, activeJersey: 'kom' }),
  ];

  // Build real 6-plane camera frustum looking forward along +X from dist=205m
  const camFrame = createRoadFrame3D();
  spline.sampleRoadFrame(205, 0, camFrame);
  const lookFrame = createRoadFrame3D();
  spline.sampleRoadFrame(235, 0, lookFrame);
  const camera = new THREE.PerspectiveCamera(56, 16 / 9, 0.9, 5000);
  camera.position.set(camFrame.position.x, camFrame.position.y + 3.2, camFrame.position.z);
  camera.lookAt(lookFrame.position.x, lookFrame.position.y + 1.0, lookFrame.position.z);
  camera.updateMatrixWorld();
  const projScreen = new THREE.Matrix4().multiplyMatrices(
    camera.projectionMatrix,
    camera.matrixWorldInverse
  );
  const frustum = new THREE.Frustum().setFromProjectionMatrix(projScreen);
  const fwd = new THREE.Vector3();
  camera.getWorldDirection(fwd);

  const timings: PelotonUpdateTimings3D = { packMs: 0, pelotonMs: 0 };
  renderer.update(riders, spline, 'r1', 1 / 60, false, null, spline.totalDistanceM, [], null, course, {
    posX: camera.position.x,
    posY: camera.position.y,
    posZ: camera.position.z,
    fwdX: fwd.x,
    fwdY: fwd.y,
    fwdZ: fwd.z,
    mode: 'chase',
    active: true,
    frustum,
    frustumValid: true,
    camSpeedPadM: 0.5,
  }, timings);

  const bikeFrames = renderer.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
  const torso = renderer.root.getObjectByName('peloton-torso') as THREE.InstancedMesh;
  const heads = renderer.root.getObjectByName('peloton-head') as THREE.InstancedMesh;
  const calves = renderer.root.getObjectByName('peloton-calves') as THREE.InstancedMesh;
  const wheelRims = renderer.root.getObjectByName('peloton-wheel-rims') as THREE.InstancedMesh;

  // Exactly 3 visible riders (r1, r3, r5) densely packed into slots [0, 1, 2]
  assert.equal(bikeFrames.count, 3, 'dense packing must set bikeFrames.count === visibleCount (3)');
  assert.equal(torso.count, 3);
  assert.equal(heads.count, 3);
  assert.equal(calves.count, 6);
  assert.equal(wheelRims.count, 6);
  assert.equal(timings.visibleCount, 3);
  assert.equal(timings.tier0Count, 3);

  // Verify zero zero-scale matrices in packed range [0..2] and exact kit color alignment to r1, r3, r5
  const visibleExpected = [riders[1], riders[3], riders[5]];
  const expectedKit = {
    jersey: new THREE.Color(),
    accent: new THREE.Color(),
    sleeve: new THREE.Color(),
    bib: new THREE.Color(),
    helmet: new THREE.Color(),
    skin: new THREE.Color(),
    sock: new THREE.Color(),
  };
  const actualColor = new THREE.Color();
  const mat = new THREE.Matrix4();
  const bikeAlt = bikeFrames.geometry.getAttribute('aAltColor') as THREE.InstancedBufferAttribute;
  const headAlt = heads.geometry.getAttribute('aAltColor') as THREE.InstancedBufferAttribute;

  for (let slot = 0; slot < 3; slot++) {
    bikeFrames.getMatrixAt(slot, mat);
    assert.ok(mat.determinant() > 0.01, `packed slot ${slot} must have non-zero transform`);

    resolveRiderKitColors3D(visibleExpected[slot], expectedKit);
    torso.getColorAt(slot, actualColor);
    assert.ok(
      Math.abs(actualColor.r - expectedKit.jersey.r) < 1e-4 &&
        Math.abs(actualColor.g - expectedKit.jersey.g) < 1e-4 &&
        Math.abs(actualColor.b - expectedKit.jersey.b) < 1e-4,
      `packed slot ${slot} torso jersey must match ${visibleExpected[slot].id}`
    );
    assert.ok(
      Math.abs(bikeAlt.getX(slot) - expectedKit.accent.r) < 1e-4 &&
        Math.abs(headAlt.getX(slot) - expectedKit.helmet.r) < 1e-4,
      `packed slot ${slot} aAltColor attributes must stay aligned with ${visibleExpected[slot].id}`
    );
  }

  // Steady-state frame with identical visible set: static color/atlas attributes must NOT re-upload
  const torsoVerBefore = torso.instanceColor!.version;
  const bikeAltVerBefore = bikeAlt.version;
  renderer.update(riders, spline, 'r1', 1 / 60, false, null, spline.totalDistanceM, [], null, course, {
    posX: camera.position.x,
    posY: camera.position.y,
    posZ: camera.position.z,
    fwdX: fwd.x,
    fwdY: fwd.y,
    fwdZ: fwd.z,
    mode: 'chase',
    active: true,
    frustum,
    frustumValid: true,
    camSpeedPadM: 0.5,
  });
  assert.equal(torso.instanceColor!.version, torsoVerBefore, 'unchanged packed visibility must not re-upload torso colors');
  assert.equal(bikeAlt.version, bikeAltVerBefore, 'unchanged packed visibility must not re-upload bike aAltColor');

  // Verify offscreen culled rider r0 STILL ticked its scalar crank angle while culled
  const r0Before = renderer.getRiderVisualState('r0')!.visualCrankAngle;
  for (let k = 0; k < 10; k++) {
    riders[0].pedalAngle = (riders[0].pedalAngle + (90 / 60) * TWO_PI * (1 / 60)) % TWO_PI;
    renderer.update(riders, spline, 'r1', 1 / 60, false, null, spline.totalDistanceM, [], null, course, {
      posX: camera.position.x,
      posY: camera.position.y,
      posZ: camera.position.z,
      fwdX: fwd.x,
      fwdY: fwd.y,
      fwdZ: fwd.z,
      mode: 'chase',
      active: true,
      frustum,
      frustumValid: true,
      camSpeedPadM: 0.5,
    });
  }
  const r0After = renderer.getRiderVisualState('r0')!.visualCrankAngle;
  assert.ok(
    forwardAngularArcRad(r0Before, r0After) > 0.5,
    'offscreen culled rider must continue ticking scalar crank phase so re-entry never pops'
  );

  renderer.dispose();
});

test('PelotonRenderer3D: Tier-1 mid-distance LOD (>110m), Tier-2 heli silhouette (>180m) & first-person hide modes', () => {
  const course = makeStraightCourse(2.5);
  const spline = new CourseSpline3D(course);
  const renderer = new PelotonRenderer3D(16);

  const riders: RiderState[] = [
    makeTestRider({ id: 'focus', distance: 210, isPlayer: true }),
    makeTestRider({ id: 'mid', distance: 205 + PELOTON_MID_LOD_DIST_M + 25 }), // ~135m ahead -> Tier 1
    makeTestRider({ id: 'far-heli', distance: 460 }), // ~255m ahead -> Tier 2 in helicopter
  ];

  const camFrame = createRoadFrame3D();
  spline.sampleRoadFrame(205, 0, camFrame);
  const timings: PelotonUpdateTimings3D = { packMs: 0, pelotonMs: 0 };

  // Helicopter view: focus (Tier 0), mid (Tier 1 -> skips wheel spokes), far-heli (Tier 2 -> silhouette only)
  renderer.update(riders, spline, 'focus', 1 / 60, false, null, spline.totalDistanceM, [], null, course, {
    posX: camFrame.position.x,
    posY: camFrame.position.y + 38,
    posZ: camFrame.position.z,
    fwdX: camFrame.tangent.x,
    fwdY: -0.3,
    fwdZ: camFrame.tangent.z,
    mode: 'helicopter',
    active: true,
  }, timings);

  const bikeFrames = renderer.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
  const wheelRims = renderer.root.getObjectByName('peloton-wheel-rims') as THREE.InstancedMesh;
  const wheelSpokes = renderer.root.getObjectByName('peloton-wheel-spokes') as THREE.InstancedMesh;
  const cranksets = renderer.root.getObjectByName('peloton-cranksets') as THREE.InstancedMesh;
  const thighs = renderer.root.getObjectByName('peloton-thighs') as THREE.InstancedMesh;

  assert.equal(timings.tier0Count, 1);
  assert.equal(timings.tier1Count, 1);
  assert.equal(timings.tier2Count, 1);
  assert.equal(bikeFrames.count, 3, 'all 3 tiers emit bike frames');
  assert.equal(wheelRims.count, 6, 'all 3 tiers emit 700c wheel rims');
  assert.equal(cranksets.count, 2, 'Tier 0 + Tier 1 emit cranksets; Tier 2 silhouette skips limbs/crank');
  assert.equal(thighs.count, 4, 'Tier 0 + Tier 1 emit thighs; Tier 2 silhouette skips limbs');
  assert.equal(wheelSpokes.count, 2, 'ONLY Tier 0 emits alpha wheel spokes; Tier 1 (>110m) skips spokes');

  // First-person default ('full'): focus rider skipped completely (0 instances), telemetry still valid, crank still ticks
  const fpRiders = [riders[0], makeTestRider({ id: 'other', distance: 220 })];
  const crankBeforeFp = renderer.getRiderVisualState('focus')!.visualCrankAngle;
  riders[0].pedalAngle = (riders[0].pedalAngle + (90 / 60) * TWO_PI * (1 / 60)) % TWO_PI;
  renderer.update(fpRiders, spline, 'focus', 1 / 60, false, 'focus', spline.totalDistanceM, [], null, course);
  assert.equal(bikeFrames.count, 1, 'default full FP hide emits only the other rider');
  assert.equal(renderer.getCameraRiderTelemetry().found, true, 'FP camera telemetry must still publish');
  assert.ok(
    forwardAngularArcRad(crankBeforeFp, renderer.getRiderVisualState('focus')!.visualCrankAngle) > 0.05,
    'FP hidden focus rider must keep ticking scalar crank phase'
  );

  // First-person 'body-only' mode: focus rider keeps bike + wheels, skips torso/head/limbs
  renderer.setFirstPersonHideMode('body-only');
  renderer.update(fpRiders, spline, 'focus', 1 / 60, false, 'focus', spline.totalDistanceM, [], null, course);
  const torso = renderer.root.getObjectByName('peloton-torso') as THREE.InstancedMesh;
  const heads = renderer.root.getObjectByName('peloton-head') as THREE.InstancedMesh;
  assert.equal(bikeFrames.count, 2, 'body-only FP mode keeps focus rider bike frame');
  assert.equal(wheelRims.count, 4, 'body-only FP mode keeps focus rider wheels');
  assert.equal(torso.count, 1, 'body-only FP mode hides focus rider torso');
  assert.equal(heads.count, 1, 'body-only FP mode hides focus rider head');
  assert.equal(cranksets.count, 1, 'body-only FP mode hides focus rider crank/limbs');

  renderer.dispose();
});

test('PelotonRenderer3D: matrix & alignment parity across all postures and extreme height/weight riders', () => {
  const course = makeStraightCourse(2.0);
  const spline = new CourseSpline3D(course);
  const renderer = new PelotonRenderer3D(8);

  const physiqueCases = [
    { label: 'compact-climber', heightCm: 160, weightKg: 52 },
    { label: 'average-pro', heightCm: 178, weightKg: 68 },
    { label: 'tall-rouler', heightCm: 198, weightKg: 88 },
  ];

  const postureCases: Array<{ name: string; overrides: Partial<RiderState> }> = [
    { name: 'easy', overrides: { power: 90, cadence: 78, speed: 9.5, posture: 'hoods', currentGradient: 0 } },
    { name: 'steady', overrides: { power: 220, cadence: 90, speed: 12.0, posture: 'hoods', currentGradient: 0 } },
    { name: 'hardPull', overrides: { power: 330, cadence: 96, speed: 14.5, posture: 'drops', targetRole: 'pull' } },
    { name: 'standingClimb', overrides: { power: 340, cadence: 66, speed: 5.5, posture: 'standing', currentGradient: 0.085, isPlayer: true } },
    { name: 'sprint', overrides: { power: 780, cadence: 112, speed: 17.5, sprintElapsedSeconds: 2.0 } },
    { name: 'superTuck', overrides: { power: 0, cadence: 0, speed: 19.0, currentGradient: -0.08 } },
  ];

  const bikeFrames = renderer.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
  const wheelRims = renderer.root.getObjectByName('peloton-wheel-rims') as THREE.InstancedMesh;
  const cranksets = renderer.root.getObjectByName('peloton-cranksets') as THREE.InstancedMesh;
  const pelvis = renderer.root.getObjectByName('peloton-pelvis') as THREE.InstancedMesh;
  const torso = renderer.root.getObjectByName('peloton-torso') as THREE.InstancedMesh;
  const heads = renderer.root.getObjectByName('peloton-head') as THREE.InstancedMesh;

  const m = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();

  for (const phys of physiqueCases) {
    for (const pc of postureCases) {
      renderer.resetState();
      const rider = makeTestRider({
        id: `${phys.label}-${pc.name}`,
        distance: 300,
        heightCm: phys.heightCm,
        weightKg: phys.weightKg,
        ...pc.overrides,
      });

      // Settle pose state machine across 90 frames (covers superTuck 0.85s entry dwell)
      for (let f = 0; f < 90; f++) {
        renderer.update([rider], spline, rider.id, 1 / 60, false, null, spline.totalDistanceM, [], null, course);
      }

      // 700c wheel scale must remain strictly (1, 1, 1) invariant regardless of rider height/weight
      wheelRims.getMatrixAt(0, m);
      m.decompose(pos, quat, scale);
      assert.ok(
        Math.abs(scale.x - 1) < 1e-4 && Math.abs(scale.y - 1) < 1e-4 && Math.abs(scale.z - 1) < 1e-4,
        `${phys.label}/${pc.name}: 700c wheel scale must stay strictly (1,1,1)`
      );

      // 175mm crankset scale must remain strictly (1, 1, 1) invariant
      cranksets.getMatrixAt(0, m);
      m.decompose(pos, quat, scale);
      assert.ok(
        Math.abs(scale.x - 1) < 1e-4 && Math.abs(scale.y - 1) < 1e-4 && Math.abs(scale.z - 1) < 1e-4,
        `${phys.label}/${pc.name}: crankset scale must stay strictly (1,1,1)`
      );

      // Pelvis, torso, and head must stay finite and cleanly aligned above the bike frame
      const bikePos = new THREE.Vector3();
      const pelvisPos = new THREE.Vector3();
      const torsoPos = new THREE.Vector3();
      const headPos = new THREE.Vector3();
      bikeFrames.getMatrixAt(0, m);
      bikePos.setFromMatrixPosition(m);
      pelvis.getMatrixAt(0, m);
      pelvisPos.setFromMatrixPosition(m);
      torso.getMatrixAt(0, m);
      torsoPos.setFromMatrixPosition(m);
      heads.getMatrixAt(0, m);
      headPos.setFromMatrixPosition(m);

      assert.ok(pelvisPos.distanceTo(torsoPos) < 0.25, `${phys.label}/${pc.name}: pelvis and torso must stay attached`);
      assert.ok(headPos.distanceTo(torsoPos) > 0.35 && headPos.distanceTo(torsoPos) < 1.1, `${phys.label}/${pc.name}: head must stay attached to collar`);
      assert.ok(headPos.y > bikePos.y + 0.85, `${phys.label}/${pc.name}: head must sit cleanly above road/frame`);
    }
  }

  renderer.dispose();
});
