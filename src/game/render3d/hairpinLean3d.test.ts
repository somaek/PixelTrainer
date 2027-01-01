/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';
import {
  CORNER_COAST_CRANK_TAU_SEC,
  CORNER_COAST_ENTER_LEAN_RAD,
  CORNER_COAST_EXIT_LEAN_RAD,
  CORNER_COAST_HEAD_YAW_MIN_RAD,
  CORNER_COAST_LEAN_JITTER_MAX_RAD,
  CORNER_COAST_LEFT_TURN_CRANK_RAD,
  CORNER_COAST_RIGHT_TURN_CRANK_RAD,
  CORNER_COAST_TAU_JITTER_MAX_SEC,
  DEFAULT_RIDER_LEAN_TUNING,
  EXIT_LEAN_TAU_OUT_MIN_SEC,
  MAX_CORNER_LEAN_RAD,
  MAX_LAT_ACCEL_LEAN_RAD,
  MAX_VISUAL_YAW_RAD,
  PelotonRenderer3D,
  TIRE_CONTACT_SHADOW_NORMAL_OFFSET_M,
  computeExitAlignedTargetLeanRad,
  computeExitAlignedTauOutSec,
  computeLateralAccelRollRad,
  computePhysicsTargetLeanRad,
  computeRiderCoastJitter,
  computeTargetLeanWithFloorRad,
  computeVelocityAlignedYawRad,
  getCornerCoastTargetCrankRad,
  stepAsymmetricLeanRad,
  stepCornerCoastCrankRad,
  stepCornerCoastHysteresis,
  stepRiderPathCurvatureRadPerM,
  wrapShortestAngleDelta,
} from './pelotonRenderer3d.ts';
import {
  CORNER_EXIT_SEP_LAT_M,
  CORNER_EXIT_SEP_LONG_M,
  HARD_ANTI_OVERLAP_MAX_STEP_M,
  MAX_LAT_ACCEL_MPS2,
  PackPositioning3D,
  ROAD_USABLE_HALF_WIDTH_M,
  computeSpeedScaledMaxLatSpeedMps,
} from './packPositioning3d.ts';
import type { CourseRoute, RiderState } from '../types.ts';

const RAD_TO_DEG = 180 / Math.PI;

function makeHairpinCourse(radiusM: number, turnSign: 1 | -1 = 1, grade = 0.05): CourseRoute {
  const originLat = 45.08;
  const originLon = 6.06;
  const metersPerDegLat = 111194.92664455873;
  const cosLat = Math.cos((originLat * Math.PI) / 180);

  const pts: Array<{ lat: number; lon: number; ele: number; cumulativeDistanceMeters: number }> = [];
  const pushXZ = (x: number, z: number, cumDist: number) => {
    const lat = originLat - z / metersPerDegLat;
    const lon = originLon + x / (metersPerDegLat * cosLat);
    pts.push({ lat, lon, ele: 1400 + cumDist * grade, cumulativeDistanceMeters: cumDist });
  };

  const straightLen = 150;
  const stepM = 2.0;
  for (let s = 0; s <= straightLen; s += stepM) {
    pushXZ(0, -s, s);
  }
  const arcLen = Math.PI * radiusM;
  const arcSteps = Math.max(24, Math.round(arcLen / 1.5));
  for (let i = 1; i <= arcSteps; i++) {
    const theta = (i / arcSteps) * Math.PI;
    const x = turnSign * radiusM * (1 - Math.cos(theta));
    const z = -straightLen - radiusM * Math.sin(theta);
    pushXZ(x, z, straightLen + (i / arcSteps) * arcLen);
  }
  const exitX = turnSign * 2 * radiusM;
  for (let s = stepM; s <= straightLen; s += stepM) {
    pushXZ(exitX, -straightLen + s, straightLen + arcLen + s);
  }

  const totalDistM = straightLen + arcLen + straightLen;
  return {
    id: `lean-hairpin-r${radiusM}-${turnSign > 0 ? 'right' : 'left'}-g${grade}`,
    name: `Lean Hairpin R=${radiusM}m`,
    description: 'Synthetic 180° hairpin lean test route',
    totalDistanceKm: totalDistM / 1000,
    totalAscentMeters: Math.max(0, totalDistM * grade),
    maxGradient: Math.abs(grade),
    sectors: [
      {
        id: 's1',
        name: 'Hairpin',
        startKm: 0,
        endKm: totalDistM / 1000,
        description: '',
        avgGradient: grade,
        maxGradient: Math.abs(grade),
        terrainStyle: 'steady',
      },
    ],
    banners: [],
    gpxTrackPoints: pts,
  };
}

function makeTestRider(overrides: Partial<RiderState> = {}): RiderState {
  return {
    id: 'test-rider',
    name: 'Test Rider',
    team: 'Test Team',
    teamColor: '#38bdf8',
    isPlayer: true,
    isTeammate: false,
    phenotype: 'climber',
    distance: 80,
    speed: 4.0,
    power: 280,
    cadence: 82,
    criticalPower: 380,
    wPrime: 18000,
    maxWPrime: 18000,
    weightKg: 64,
    cda: 0.28,
    lane: 0,
    targetLane: 0,
    lane3dM: 0,
    draftFactor: 0,
    draftSavingsPct: 0,
    energy: 100,
    maxEnergy: 100,
    heartRate: 155,
    currentGradient: 0.05,
    pedalAngle: 0,
    hasFinished: false,
    finishTime: null,
    isBonked: false,
    posture: 'hoods',
    targetRole: 'auto',
    ...overrides,
  } as RiderState;
}

test('computeTargetLeanWithFloorRad applies 9-11° low-speed floor on tight hairpins, 0° on straights, fades below 1 m/s, and preserves sign', () => {
  // Tight switchbacks (R = 12..20m) at low climbing speed (3.2 m/s, where pure physics is only ~3.5-5.0°)
  const r20Deg = computeTargetLeanWithFloorRad(3.2, 1 / 20) * RAD_TO_DEG;
  const r14Deg = computeTargetLeanWithFloorRad(3.2, 1 / 14) * RAD_TO_DEG;
  const r12LeftDeg = computeTargetLeanWithFloorRad(3.2, -1 / 12) * RAD_TO_DEG;

  assert.ok(r20Deg >= 8.8 && r20Deg <= 10.5, `R=20m low-speed floor should be ~9-10° (got ${r20Deg.toFixed(2)}°)`);
  assert.ok(r14Deg >= 10.5 && r14Deg <= 11.05, `R=14m low-speed floor should hit ~11° (got ${r14Deg.toFixed(2)}°)`);
  assert.ok(r12LeftDeg <= -10.5 && r12LeftDeg >= -11.05, `R=12m left hairpin must match -11° sign (got ${r12LeftDeg.toFixed(2)}°)`);

  // Straight and gentle valley curves (R >= 200m) stay ~0° at low speed
  assert.equal(computeTargetLeanWithFloorRad(3.5, 0), 0);
  const gentleDeg = computeTargetLeanWithFloorRad(3.0, 1 / 250) * RAD_TO_DEG;
  assert.ok(gentleDeg < 0.5, `gentle R=250m curve at low speed must stay ~0° (got ${gentleDeg.toFixed(2)}°)`);

  // Smooth fade to 0 below 1.0 m/s
  assert.equal(computeTargetLeanWithFloorRad(0, 1 / 14), 0);
  const halfSpeedLean = computeTargetLeanWithFloorRad(0.5, 1 / 14);
  const fullFloorLean = computeTargetLeanWithFloorRad(1.2, 1 / 14);
  assert.ok(
    halfSpeedLean > 0 && Math.abs(halfSpeedLean - fullFloorLean * 0.5) < 1e-5,
    `speed=0.5 m/s smoothstep fade should halve lean floor`
  );

  // High speed physics dominates floor and clamps cleanly to MAX_CORNER_LEAN_RAD
  const fastModerate = computeTargetLeanWithFloorRad(14.0, 1 / 48);
  assert.ok(Math.abs(fastModerate - computePhysicsTargetLeanRad(14.0, 1 / 48)) < 1e-6);
  const extremeClamp = computeTargetLeanWithFloorRad(24.0, 1 / 12);
  assert.ok(Math.abs(extremeClamp - MAX_CORNER_LEAN_RAD) < 1e-6);
});

test('stepAsymmetricLeanRad recovers upright and flips S-curves 2x faster (tauOut=0.14s) than leaning in (tauIn=0.28s)', () => {
  const dt = 0.05;
  // Lean in from 0 -> +0.40 rad
  const leanInNext = stepAsymmetricLeanRad(0, 0.4, dt, 0.28, 0.14);
  const expectedIn = 0.4 * (1 - Math.exp(-dt / 0.28));
  assert.ok(Math.abs(leanInNext - expectedIn) < 1e-9);

  // Recover upright from +0.40 -> 0 rad
  const recoverNext = stepAsymmetricLeanRad(0.4, 0, dt, 0.28, 0.14);
  const expectedOut = 0.4 * Math.exp(-dt / 0.14);
  assert.ok(Math.abs(recoverNext - expectedOut) < 1e-9);
  assert.ok(Math.abs(recoverNext - 0.4) > Math.abs(leanInNext - 0) * 1.7, 'recovery must be substantially faster than lean-in');

  // Sign-flip in S-curve (+0.20 -> -0.30 rad) uses fast tauOut
  const flipNext = stepAsymmetricLeanRad(0.2, -0.3, dt, 0.28, 0.14);
  const expectedFlip = 0.2 + (-0.3 - 0.2) * (1 - Math.exp(-dt / 0.14));
  assert.ok(Math.abs(flipNext - expectedFlip) < 1e-9);
});

test('PelotonRenderer3D leans visibly inside low-speed hairpin and unwinds cleanly before exit straight (no delayed post-exit lean)', () => {
  const radiusM = 14;
  const course = makeHairpinCourse(radiusM, 1);
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });
  const renderer = new PelotonRenderer3D(4);

  assert.deepEqual(renderer.getLeanTuning(), DEFAULT_RIDER_LEAN_TUNING);

  const rider = makeTestRider({ id: 'hairpin-climber', distance: 120, speed: 3.8 });
  const dt = 1 / 60;
  const arcStart = 150;
  const arcMid = arcStart + (Math.PI * radiusM) * 0.5;
  const arcEnd = arcStart + Math.PI * radiusM;

  let apexLeanDeg = 0;
  let postExit10mLeanDeg = 0;
  let peakLeanDistM = 0;
  let peakLeanDeg = 0;
  let apexSteerDeg = 0;

  for (let f = 0; f < 1600 && rider.distance < arcEnd + 35; f++) {
    rider.distance += rider.speed * dt;
    rider.pedalAngle = (rider.pedalAngle + (82 / 60) * Math.PI * 2 * dt) % (Math.PI * 2);
    renderer.update([rider], spline, rider.id, dt, false, null, spline.totalDistanceM, [], null, course);

    const st = renderer.getRiderVisualState(rider.id)!;
    const leanDeg = st.currentLean * RAD_TO_DEG;
    if (leanDeg > peakLeanDeg) {
      peakLeanDeg = leanDeg;
      peakLeanDistM = rider.distance;
    }
    if (Math.abs(rider.distance - arcMid) < 0.2) {
      apexLeanDeg = leanDeg;
      apexSteerDeg = st.smoothSteerAngleRad * RAD_TO_DEG;
    }
    if (Math.abs(rider.distance - (arcEnd + 10)) < 0.2) {
      postExit10mLeanDeg = leanDeg;
    }
  }

  // 1. Inside low-speed hairpin apex, bike leans ~9-11° (never stiff/upright)
  assert.ok(
    apexLeanDeg >= 8.5 && apexLeanDeg <= 12.0,
    `low-speed R=14m hairpin apex must lean ~9-11° (got ${apexLeanDeg.toFixed(2)}°)`
  );
  // 2. Peak lean occurs inside the hairpin, NOT after exiting onto the straight
  assert.ok(
    peakLeanDistM >= arcStart && peakLeanDistM <= arcEnd,
    `peak lean must occur inside hairpin [${arcStart}..${arcEnd.toFixed(1)}m], got ${peakLeanDistM.toFixed(1)}m`
  );
  // 3. By 10m past exit onto straight, lean has rapidly recovered nearly upright
  assert.ok(
    Math.abs(postExit10mLeanDeg) < 1.5,
    `bike must recover upright on exit straight without delayed lean (got ${postExit10mLeanDeg.toFixed(2)}°)`
  );
  // 4. Existing front-wheel forkSteerPivot steers cleanly into the right hairpin within ±24°
  assert.ok(
    apexSteerDeg > 2.5 && apexSteerDeg <= 24.0,
    `front wheel forkSteerPivot must steer into hairpin within ±24° (got ${apexSteerDeg.toFixed(2)}°)`
  );

  // Tuning setter/reset verification
  renderer.setLeanTuning({ leanLookaheadSec: 0.45, leanTauIn: 0.35, leanTauOut: 0.12 });
  assert.equal(renderer.getLeanTuning().leanLookaheadSec, 0.45);
  assert.equal(renderer.getLeanTuning().leanTauIn, 0.35);
  assert.equal(renderer.getLeanTuning().leanTauOut, 0.12);
  renderer.resetLeanTuning();
  assert.deepEqual(renderer.getLeanTuning(), DEFAULT_RIDER_LEAN_TUNING);

  renderer.dispose();
});

test('Exit-aligned lean eliminates counter-leaning drift on straight exits while preserving active-turn hairpin floor', () => {
  // Straight exit segment (|κ_now| < 0.006, |κ_look| < 0.006) while unwinding left (laneVel = -0.9 m/s)
  // opposite residual right-turn curvature must zero out opposing target lean.
  const straightExitTarget = computeExitAlignedTargetLeanRad(10.0, 0.012, 0.002, 0.0, -0.9);
  assert.equal(straightExitTarget, 0, 'must never target lean opposite lateral unwind on straight exit');

  // Inside an active tight hairpin (|κ_now| = 0.065 rad/m), low-speed hairpin floor (~11°) is preserved.
  const activeTurnTargetDeg =
    computeExitAlignedTargetLeanRad(3.5, 0.065, 0.065, 0.060, -0.5) * RAD_TO_DEG;
  assert.ok(
    activeTurnTargetDeg >= 10.5 && activeTurnTargetDeg <= 11.1,
    `active tight hairpin must preserve ~11° low-speed lean floor (got ${activeTurnTargetDeg.toFixed(2)}°)`
  );

  // Recovery tauOut smoothly tightens from 0.14s down to EXIT_LEAN_TAU_OUT_MIN_SEC (0.060s)
  // when exiting onto a straight while unwinding opposite residual lean.
  const tightTau = computeExitAlignedTauOutSec(0.14, 0.30, 0.002, 0.0, -0.95);
  assert.ok(
    Math.abs(tightTau - EXIT_LEAN_TAU_OUT_MIN_SEC) < 1e-6,
    `straight exit unwind opposite lean should tighten tauOut to ${EXIT_LEAN_TAU_OUT_MIN_SEC}s (got ${tightTau.toFixed(4)}s)`
  );
  // Active turn or aligned sweep keeps base tauOut (0.14s)
  assert.equal(computeExitAlignedTauOutSec(0.14, 0.30, 0.06, 0.05, -0.95), 0.14);
  assert.equal(computeExitAlignedTauOutSec(0.14, 0.30, 0.002, 0.0, 0.95), 0.14);
});

test('Outside-foot-down corner coasting: 14°/10° hysteresis, corner braking trigger, shortest-path BDC settle, zero-snap exit & head yaw', () => {
  // 1. Pure hysteresis & trigger gates
  assert.equal(stepCornerCoastHysteresis(false, 1.8, 0.35, false, 0.05), false, 'speed <= 2.0 m/s never coasts');
  assert.equal(stepCornerCoastHysteresis(false, 8.0, 13.0 / RAD_TO_DEG, false, 0.01), false, '13° does not enter');
  assert.equal(stepCornerCoastHysteresis(false, 8.0, 15.0 / RAD_TO_DEG, false, 0.01), true, '>14° enters coasting');
  assert.equal(stepCornerCoastHysteresis(true, 8.0, 12.0 / RAD_TO_DEG, false, 0.01), true, '12° stays coasting inside hysteresis band');
  assert.equal(stepCornerCoastHysteresis(true, 8.0, 9.5 / RAD_TO_DEG, false, 0.01), false, '<10° without hard corner braking exits');
  assert.equal(stepCornerCoastHysteresis(false, 8.0, 5.0 / RAD_TO_DEG, true, 0.025), true, 'hard corner braking (|κ|>0.015) enters coasting');
  assert.equal(stepCornerCoastHysteresis(true, 8.0, 5.0 / RAD_TO_DEG, true, 0.025), true, 'hard corner braking holds coasting');

  // 2. Target crank phase & shortest-path exponential damping (tau = 0.12s)
  assert.equal(getCornerCoastTargetCrankRad(1), CORNER_COAST_RIGHT_TURN_CRANK_RAD);
  assert.equal(getCornerCoastTargetCrankRad(-1), CORNER_COAST_LEFT_TURN_CRANK_RAD);

  // Starting at 5.8 rad (~-0.483 rad from 0): right turn shortest path rotates FORWARD across 2π toward 0
  let crankRight = 5.8;
  for (let i = 0; i < 40; i++) {
    crankRight = stepCornerCoastCrankRad(crankRight, 1, 1 / 60, CORNER_COAST_CRANK_TAU_SEC);
  }
  assert.ok(
    Math.abs(wrapShortestAngleDelta(crankRight - 0)) < 0.02,
    `right turn coasting must settle crank at 0 rad (left foot 6 o'clock BDC), got ${crankRight.toFixed(3)}`
  );

  // Starting at 2.4 rad: left turn shortest path rotates toward π rad (right foot 6 o'clock BDC)
  let crankLeft = 2.4;
  for (let i = 0; i < 40; i++) {
    crankLeft = stepCornerCoastCrankRad(crankLeft, -1, 1 / 60, CORNER_COAST_CRANK_TAU_SEC);
  }
  assert.ok(
    Math.abs(wrapShortestAngleDelta(crankLeft - Math.PI)) < 0.02,
    `left turn coasting must settle crank at π rad (right foot 6 o'clock BDC), got ${crankLeft.toFixed(3)}`
  );

  // 3. End-to-end PelotonRenderer3D verification for BOTH player and AI rider on right & left hairpins
  for (const turnSign of [1, -1] as const) {
    const course = makeHairpinCourse(16, turnSign, 0);
    const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });
    const renderer = new PelotonRenderer3D(4);
    const dt = 1 / 60;
    const simStep = (90 / 60) * Math.PI * 2 * dt;

    const player = makeTestRider({
      id: `coast-player-${turnSign}`,
      isPlayer: true,
      distance: 115,
      speed: 8.4, // ~23-24° lean in R=16m hairpin (>14° coast enter, clear BDC park)
      currentGradient: 0,
      pedalAngle: 1.7,
      cadence: 90,
    });
    const aiRider = makeTestRider({
      id: `coast-ai-${turnSign}`,
      isPlayer: false,
      distance: 112,
      speed: 8.4,
      currentGradient: 0,
      pedalAngle: 4.5,
      cadence: 90,
    });

    const arcEnd = 150 + Math.PI * 16;
    const expectedCrank = turnSign > 0 ? 0 : Math.PI;
    let playerMinErr = Infinity;
    let aiMinErr = Infinity;
    let sawPlayerCoasting = false;
    let sawAiCoasting = false;
    let sawHeadLookIntoTurn = false;
    let maxExitCrankJump = 0;
    let prevPlayerCrank = player.pedalAngle;
    let wasCoastingPrev = false;

    for (let f = 0; f < 900 && player.distance < arcEnd + 45; f++) {
      player.distance += player.speed * dt;
      aiRider.distance += aiRider.speed * dt;
      player.pedalAngle = (player.pedalAngle + simStep) % (Math.PI * 2);
      aiRider.pedalAngle = (aiRider.pedalAngle + simStep) % (Math.PI * 2);
      renderer.update([player, aiRider], spline, player.id, dt, false, null, spline.totalDistanceM, [], null, course);

      const pSt = renderer.getRiderVisualState(player.id)!;
      const aSt = renderer.getRiderVisualState(aiRider.id)!;
      if (pSt.cornerCoastActive) {
        sawPlayerCoasting = true;
        const err = Math.abs(wrapShortestAngleDelta(pSt.visualCrankAngle - expectedCrank));
        if (err < playerMinErr) playerMinErr = err;
        // Right turn (+1) looks right (-Y yaw); left turn (-1) looks left (+Y yaw)
        if (-turnSign * pSt.smoothHeadYawRad >= CORNER_COAST_HEAD_YAW_MIN_RAD * 0.7) {
          sawHeadLookIntoTurn = true;
        }
      }
      if (aSt.cornerCoastActive) {
        sawAiCoasting = true;
        const err = Math.abs(wrapShortestAngleDelta(aSt.visualCrankAngle - expectedCrank));
        if (err < aiMinErr) aiMinErr = err;
      }
      if (wasCoastingPrev && !pSt.cornerCoastActive) {
        const jump = Math.abs(wrapShortestAngleDelta(pSt.visualCrankAngle - prevPlayerCrank));
        if (jump > maxExitCrankJump) maxExitCrankJump = jump;
      }
      wasCoastingPrev = pSt.cornerCoastActive;
      prevPlayerCrank = pSt.visualCrankAngle;
    }

    assert.equal(sawPlayerCoasting, true, `turnSign=${turnSign}: player must enter corner coasting`);
    assert.equal(sawAiCoasting, true, `turnSign=${turnSign}: AI rider must enter corner coasting`);
    assert.ok(
      playerMinErr < 0.08 && aiMinErr < 0.08,
      `turnSign=${turnSign}: player & AI cranks must settle to outside-foot-down BDC (pErr=${playerMinErr.toFixed(3)}, aErr=${aiMinErr.toFixed(3)})`
    );
    assert.equal(sawHeadLookIntoTurn, true, `turnSign=${turnSign}: rider head must yaw into corner exit while coasting`);
    assert.ok(
      maxExitCrankJump < simStep * 2.5,
      `turnSign=${turnSign}: exiting coasting must resume cadence with zero visual snap (jump=${maxExitCrankJump.toFixed(3)} rad)`
    );

    const endState = renderer.getRiderVisualState(player.id)!;
    assert.equal(endState.cornerCoastActive, false, `turnSign=${turnSign}: must exit coasting on exit straight`);
    renderer.dispose();
  }
});

test('180° hairpin apex timing peaks at geometric apex (not post-exit) and post-solver exit separation prevents line-crossing wheel clipping', () => {
  const radiusM = 14;
  const course = makeHairpinCourse(radiusM, 1, 0);
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });

  const arcStart = 150;
  const arcLen = Math.PI * radiusM;
  const arcMid = arcStart + arcLen * 0.5;
  const arcEnd = arcStart + arcLen;

  // 1. Solo rider hairpin apex phase timing
  const packSolo = new PackPositioning3D();
  const dt = 1 / 30;
  const solo = makeTestRider({
    id: 'hairpin-apex-solo',
    distance: 95,
    speed: 10.5,
    currentGradient: 0,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: 0,
  });

  let minEntryLane = 0;
  let maxInsideLane = -99;
  let maxInsideDistM = 0;
  let exitLaneAtArcEnd = 0;
  let maxAbsLane = 0;

  for (let f = 0; f < 420 && solo.distance < arcEnd + 40; f++) {
    solo.distance += solo.speed * dt;
    packSolo.update([solo], spline, dt, spline.totalDistanceM);
    const l = solo.lane3dM ?? 0;
    if (Math.abs(l) > maxAbsLane) maxAbsLane = Math.abs(l);
    if (solo.distance < arcStart + 4 && l < minEntryLane) minEntryLane = l;
    if (solo.distance >= arcStart && solo.distance <= arcEnd + 25 && l > maxInsideLane) {
      maxInsideLane = l;
      maxInsideDistM = solo.distance;
    }
    if (Math.abs(solo.distance - arcEnd) < 0.4) {
      exitLaneAtArcEnd = l;
    }
  }

  assert.ok(minEntryLane < -0.5, `rider should swing wide on hairpin entry (minEntryLane=${minEntryLane.toFixed(2)}m)`);
  assert.ok(
    maxInsideDistM >= arcStart + arcLen * 0.25 && maxInsideDistM <= arcEnd - 2.0,
    `peak inside apex must occur inside hairpin near geometric peak (arcMid=${arcMid.toFixed(1)}m, arcEnd=${arcEnd.toFixed(1)}m, got peak at ${maxInsideDistM.toFixed(1)}m)`
  );
  assert.ok(
    exitLaneAtArcEnd < maxInsideLane - 0.15,
    `rider should already be unwinding outward by hairpin exit (exitLane=${exitLaneAtArcEnd.toFixed(2)}m vs peak=${maxInsideLane.toFixed(2)}m)`
  );
  assert.ok(
    maxAbsLane <= ROAD_USABLE_HALF_WIDTH_M + 0.02,
    `rider must respect drivable road width margin (maxAbsLane=${maxAbsLane.toFixed(2)}m)`
  );

  // 2. Post-solver corner-exit wheel separation: faster exiting rider crossing ahead rider's line
  const packExit = new PackPositioning3D();
  const lead = makeTestRider({
    id: 'exit-lead',
    isPlayer: false,
    distance: arcMid + 4,
    speed: 9.2,
    currentGradient: 0,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: 2.2,
  });
  const overtaker = makeTestRider({
    id: 'exit-overtaker',
    isPlayer: true,
    distance: arcMid + 2.6, // 1.4m behind (< 2.20m longitudinal overlap window)
    speed: 10.6,            // overtaking through the hairpin exit unwind
    currentGradient: 0,
    targetRole: 'attack',
    pacelinePhase: 'pulling',
    lane3dM: 1.7,
  });

  let minOverlapSepM = Infinity;
  let sawOverlapCheck = false;
  for (let f = 0; f < 160; f++) {
    lead.distance += lead.speed * dt;
    overtaker.distance += overtaker.speed * dt;
    packExit.update([lead, overtaker], spline, dt, spline.totalDistanceM);

    const dLong = Math.abs((overtaker.dist3dM ?? overtaker.distance) - (lead.dist3dM ?? lead.distance));
    const dLat = Math.abs((overtaker.lane3dM ?? 0) - (lead.lane3dM ?? 0));
    assert.ok(
      Math.abs(lead.lane3dM ?? 0) <= ROAD_USABLE_HALF_WIDTH_M + 0.02 &&
        Math.abs(overtaker.lane3dM ?? 0) <= ROAD_USABLE_HALF_WIDTH_M + 0.02,
      'post-solver exit separation must clamp both riders inside drivable road width'
    );
    if (f >= 10 && dLong < CORNER_EXIT_SEP_LONG_M) {
      sawOverlapCheck = true;
      if (dLat < minOverlapSepM) minOverlapSepM = dLat;
    }
  }

  assert.equal(sawOverlapCheck, true, 'test scenario must exercise longitudinal overlap (<2.2m) during hairpin exit');
  assert.ok(
    minOverlapSepM >= CORNER_EXIT_SEP_LAT_M - 0.08,
    `overtaking/unwinding rider must arc around lead rider rear wheel with ~0.85m clearance (minOverlapSep=${minOverlapSepM.toFixed(2)}m)`
  );
});

test('Fix 1: 2nd-order lateral kinematics enforce MAX_LAT_ACCEL (2.2 m/s²), speed-scaled lateral speed cap, and clamped anti-overlap step', () => {
  // Verify speed-scaled lateral velocity cap: clamp(v * tan(7°), 0.6, 1.8)
  assert.equal(computeSpeedScaledMaxLatSpeedMps(2.0), 0.6);
  const midCap = computeSpeedScaledMaxLatSpeedMps(10.0);
  const expectedMid = 10.0 * Math.tan((7.0 * Math.PI) / 180);
  assert.ok(Math.abs(midCap - expectedMid) < 1e-6, `10 m/s cap should equal v*tan(7°) (${expectedMid.toFixed(3)})`);
  assert.equal(computeSpeedScaledMaxLatSpeedMps(22.0), 1.8);

  // Drive a rider through a sudden 2.2m lateral target step on a straight road at 10 m/s
  const course = makeHairpinCourse(20, 1, 0);
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });
  const pack = new PackPositioning3D();
  const dt = 1 / 30;
  const rider = makeTestRider({
    id: 'lat-kin-rider',
    isPlayer: true,
    distance: 20,
    speed: 10.0,
    currentGradient: 0,
    lane3dM: -1.8,
  });

  // Prime state at -1.8m
  pack.update([rider], spline, dt, spline.totalDistanceM);

  // Command sudden step to +1.8m via player steer target (simulated by forcing two overlapping riders on straight)
  const blocker = makeTestRider({
    id: 'lat-kin-blocker',
    isPlayer: false,
    distance: 22.0,
    speed: 10.0,
    currentGradient: 0,
    lane3dM: -1.8,
  });
  pack.update([blocker, rider], spline, dt, spline.totalDistanceM);

  let prevLane = rider.lane3dM ?? 0;
  let prevVel = pack.getPlacement(rider.id)?.laneVelMps ?? 0;
  let maxObservedSpeed = 0;
  let maxObservedStep = 0;
  let maxReportedAccel = 0;

  for (let f = 0; f < 90; f++) {
    rider.distance += rider.speed * dt;
    blocker.distance += blocker.speed * dt;
    // Alternate blocker right on rider's wheel to stress separation + kinematics
    pack.update([blocker, rider], spline, dt, spline.totalDistanceM);
    const pl = pack.getPlacement(rider.id)!;
    const step = Math.abs(pl.laneM - prevLane);
    const speedLimit = computeSpeedScaledMaxLatSpeedMps(rider.speed);
    const maxAllowedStep = speedLimit * dt + HARD_ANTI_OVERLAP_MAX_STEP_M + 0.005;
    assert.ok(
      step <= maxAllowedStep,
      `frame ${f}: single-step lateral move ${step.toFixed(4)}m exceeded kinematic + safety floor cap ${maxAllowedStep.toFixed(4)}m`
    );
    if (Math.abs(pl.laneVelMps) > maxObservedSpeed) maxObservedSpeed = Math.abs(pl.laneVelMps);
    if (Math.abs(pl.latAccelMps2) > maxReportedAccel) maxReportedAccel = Math.abs(pl.latAccelMps2);
    if (step > maxObservedStep) maxObservedStep = step;
    prevLane = pl.laneM;
    prevVel = pl.laneVelMps;
  }

  assert.ok(
    maxObservedSpeed <= computeSpeedScaledMaxLatSpeedMps(10.0) + 0.02,
    `peak lateral velocity (${maxObservedSpeed.toFixed(3)} m/s) must respect speed-scaled 7° path angle cap`
  );
  assert.ok(
    maxReportedAccel <= MAX_LAT_ACCEL_MPS2 + 0.05,
    `reported lateral acceleration (${maxReportedAccel.toFixed(3)} m/s²) must respect MAX_LAT_ACCEL=${MAX_LAT_ACCEL_MPS2}`
  );
  assert.ok(Number.isFinite(prevVel), 'final velocity must remain finite');
});

test('Fix 2: Predictive parallel apex slot biases closing trailing rider outside before hairpin apex without wheel overlap', () => {
  const radiusM = 14;
  const course = makeHairpinCourse(radiusM, 1, 0);
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });
  const pack = new PackPositioning3D();
  const dt = 1 / 30;
  const arcStart = 150;
  const arcMid = arcStart + (Math.PI * radiusM) * 0.5;

  const insideHolder = makeTestRider({
    id: 'apex-holder',
    isPlayer: false,
    distance: 132,
    speed: 8.2,
    currentGradient: 0,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: 1.5,
  });
  const closingChaser = makeTestRider({
    id: 'apex-chaser',
    isPlayer: true,
    distance: 127.0, // 5.0m behind on approach (inside 4.5-5.5m closing corridor)
    speed: 9.8,      // closing +1.6 m/s toward apex holder
    currentGradient: 0,
    targetRole: 'attack',
    pacelinePhase: 'pulling',
    lane3dM: 1.4,
  });

  let sawOutsideSlotBeforeApex = false;
  let minOverlapSep = Infinity;

  for (let f = 0; f < 160 && closingChaser.distance < arcMid + 20; f++) {
    insideHolder.distance += insideHolder.speed * dt;
    closingChaser.distance += closingChaser.speed * dt;
    pack.update([insideHolder, closingChaser], spline, dt, spline.totalDistanceM);

    const holderLane = insideHolder.lane3dM ?? 0;
    const chaserLane = closingChaser.lane3dM ?? 0;
    // Right turn (+κ): inside is +lane, outside is -lane (smaller laneM than holder)
    if (closingChaser.distance < arcMid + 2 && holderLane - chaserLane >= 0.65) {
      sawOutsideSlotBeforeApex = true;
    }
    const dLong = Math.abs(
      (closingChaser.dist3dM ?? closingChaser.distance) -
        (insideHolder.dist3dM ?? insideHolder.distance)
    );
    if (f >= 6 && dLong < 2.0) {
      const dLat = Math.abs(chaserLane - holderLane);
      if (dLat < minOverlapSep) minOverlapSep = dLat;
    }
  }

  assert.equal(
    sawOutsideSlotBeforeApex,
    true,
    'closing trailing rider must shift toward outside parallel apex slot before reaching hairpin apex'
  );
  assert.ok(
    minOverlapSep >= 0.72,
    `closing chaser must avoid rear-wheel overlap through apex (minOverlapSep=${minOverlapSep.toFixed(2)}m)`
  );
});

test('Fix 3: Velocity-aligned heading yaw sign, lateral-accel roll coupling (±6°), and deterministic per-rider coasting jitter', () => {
  // 1. Velocity-aligned yaw formula & ±10° clamp
  const yawRight = computeVelocityAlignedYawRad(1.2, 10.0);
  const yawLeft = computeVelocityAlignedYawRad(-1.2, 10.0);
  assert.ok(yawRight > 0 && Math.abs(yawRight - Math.atan2(1.2, 10.0)) < 1e-6);
  assert.ok(Math.abs(yawLeft + yawRight) < 1e-6);
  assert.equal(computeVelocityAlignedYawRad(5.0, 2.0), MAX_VISUAL_YAW_RAD);
  assert.equal(computeVelocityAlignedYawRad(-5.0, 2.0), -MAX_VISUAL_YAW_RAD);

  // 2. Lateral-acceleration roll coupling & ±6° clamp
  const rollRight = computeLateralAccelRollRad(0.8);
  assert.ok(rollRight > 0 && Math.abs(rollRight - Math.atan2(0.8, 9.81)) < 1e-6);
  assert.equal(computeLateralAccelRollRad(5.0), MAX_LAT_ACCEL_LEAN_RAD);
  assert.equal(computeLateralAccelRollRad(-5.0), -MAX_LAT_ACCEL_LEAN_RAD);

  // 3. Deterministic per-rider coasting jitter: ±1.5° enter/exit (preserving 4° gap) and ±0.04s tau
  const jA1 = computeRiderCoastJitter('rider-alpha');
  const jA2 = computeRiderCoastJitter('rider-alpha');
  assert.deepEqual(jA1, jA2, 'coasting jitter must be deterministic per rider ID');

  const enterSet = new Set<number>();
  const tauSet = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const j = computeRiderCoastJitter(`peloton-rider-${i}`);
    assert.ok(
      Math.abs(j.enterLeanRad - CORNER_COAST_ENTER_LEAN_RAD) <= CORNER_COAST_LEAN_JITTER_MAX_RAD + 1e-9,
      'enter threshold jitter must stay within ±1.5°'
    );
    assert.ok(
      Math.abs(j.exitLeanRad - CORNER_COAST_EXIT_LEAN_RAD) <= CORNER_COAST_LEAN_JITTER_MAX_RAD + 1e-9,
      'exit threshold jitter must stay within ±1.5°'
    );
    assert.ok(
      Math.abs(j.enterLeanRad - j.exitLeanRad - (CORNER_COAST_ENTER_LEAN_RAD - CORNER_COAST_EXIT_LEAN_RAD)) < 1e-6,
      '4° hysteresis band must be preserved per rider'
    );
    assert.ok(
      Math.abs(j.crankTauSec - CORNER_COAST_CRANK_TAU_SEC) <= CORNER_COAST_TAU_JITTER_MAX_SEC + 1e-9,
      'crank tau jitter must stay within ±0.04 s'
    );
    enterSet.add(Math.round(j.enterLeanRad * 10000));
    tauSet.add(Math.round(j.crankTauSec * 10000));
  }
  assert.ok(enterSet.size >= 8, 'distinct riders must have staggered coasting thresholds');
  assert.ok(tauSet.size >= 8, 'distinct riders must have staggered crank-park tau values');

  // 4. End-to-end heading yaw sign check in PelotonRenderer3D: drifting right (+latVel) points nose road-right
  const course = makeHairpinCourse(20, 1, 0);
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });
  const renderer = new PelotonRenderer3D(4);
  const dt = 1 / 60;
  const rLead = makeTestRider({ id: 'yaw-lead', isPlayer: false, distance: 42, speed: 9.5, currentGradient: 0, lane3dM: 0, targetRole: 'pull', pacelinePhase: 'pulling' });
  const rDrift = makeTestRider({ id: 'yaw-drift', isPlayer: true, distance: 40.5, speed: 12.0, currentGradient: 0, lane3dM: 0.35, targetRole: 'attack', pacelinePhase: 'pulling', playerLaneSide: 'right', playerLaneSideTimer: 60 });
  // Step so rDrift moves smoothly to the right (+laneM) to clear rLead
  let sawRightDriftYaw = false;
  const mat = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  const bikeFwd = new THREE.Vector3();
  const roadRight = new THREE.Vector3();
  const rf = createRoadFrame3D();

  for (let f = 0; f < 60; f++) {
    rLead.distance += rLead.speed * dt;
    rDrift.distance += rDrift.speed * dt;
    renderer.update([rLead, rDrift], spline, rDrift.id, dt, false, null, spline.totalDistanceM, [], null, course);
    const pl = renderer.getRiderPlacement(rDrift.id)!;
    const st = renderer.getRiderVisualState(rDrift.id)!;
    if (pl.laneVelMps > 0.25) {
      const bikes = renderer.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
      bikes.getMatrixAt(1, mat);
      mat.decompose(pos, quat, scl);
      bikeFwd.set(0, 0, 1).applyQuaternion(quat).normalize();
      spline.sampleRoadFrame(st.smoothDistM, st.smoothLaneM, rf);
      roadRight.set(rf.right.x, rf.right.y, rf.right.z).normalize();
      assert.ok(st.visualYawRad > 0, `positive right latVelMps must yield positive visualYawRad`);
      assert.ok(
        bikeFwd.dot(roadRight) > 0.01,
        `bike forward nose must angle toward road-right when drifting right (dot=${bikeFwd.dot(roadRight).toFixed(4)})`
      );
      sawRightDriftYaw = true;
      break;
    }
  }
  assert.equal(sawRightDriftYaw, true, 'must observe positive-right lateral drift yawing bike nose right');
  renderer.dispose();
});

test('Fix 4: Instanced tire contact shadow stays strictly road-normal aligned (+0.02m) independent of deep bike roll and hides unused slots', () => {
  const course = makeHairpinCourse(14, 1, 0);
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });
  const renderer = new PelotonRenderer3D(8);

  const tireShadows = renderer.root.getObjectByName('peloton-tire-contact-shadows') as THREE.InstancedMesh;
  assert.ok(tireShadows && tireShadows.isInstancedMesh, 'peloton-tire-contact-shadows must be a single InstancedMesh');
  assert.equal(tireShadows.castShadow, false, 'tire contact shadow must not cast shadows');
  assert.equal(tireShadows.receiveShadow, false, 'tire contact shadow must not receive shadows');
  const shadowMat = tireShadows.material as THREE.MeshBasicMaterial;
  assert.equal(shadowMat.transparent, true);
  assert.equal(shadowMat.depthWrite, false);
  assert.equal(shadowMat.polygonOffset, true);

  // Drive 2 riders deep into R=14m hairpin at 9.2 m/s (>25° bike lean)
  const dt = 1 / 60;
  const r1 = makeTestRider({ id: 'shadow-r1', isPlayer: true, distance: 130, speed: 9.2, currentGradient: 0 });
  const r2 = makeTestRider({ id: 'shadow-r2', isPlayer: false, distance: 126, speed: 9.2, currentGradient: 0 });

  let checkedDeepLean = false;
  const mat = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  const quadNormal = new THREE.Vector3();
  const roadNormal = new THREE.Vector3();
  const rfShadow = createRoadFrame3D();

  for (let f = 0; f < 320; f++) {
    r1.distance += r1.speed * dt;
    r2.distance += r2.speed * dt;
    renderer.update([r1, r2], spline, r1.id, dt, false, null, spline.totalDistanceM, [], null, course);

    const st = renderer.getRiderVisualState(r1.id)!;
    if (Math.abs(st.currentLean) * RAD_TO_DEG >= 22.0) {
      assert.equal(tireShadows.count, 2);
      tireShadows.getMatrixAt(0, mat);
      mat.decompose(pos, quat, scl);
      // PlaneGeometry local normal is +Z; after layFlat + road alignment it must match road surface normal
      quadNormal.set(0, 0, 1).applyQuaternion(quat).normalize();
      spline.sampleRoadFrame(st.smoothDistM, st.smoothLaneM, rfShadow);
      roadNormal.set(rfShadow.up.x, rfShadow.up.y, rfShadow.up.z).normalize();
      const normalAlign = quadNormal.dot(roadNormal);
      assert.ok(
        normalAlign > 0.999,
        `tire contact shadow normal must stay flush with road normal despite ${(st.currentLean * RAD_TO_DEG).toFixed(1)}° bike lean (dot=${normalAlign.toFixed(5)})`
      );
      // Vertical offset along road normal above road surface should be ~+0.02m (accounting for road crown)
      const deltaY = pos.y - rfShadow.position.y;
      assert.ok(
        deltaY >= TIRE_CONTACT_SHADOW_NORMAL_OFFSET_M - 0.01 && deltaY <= TIRE_CONTACT_SHADOW_NORMAL_OFFSET_M + 0.08,
        `tire contact shadow should hover ~+0.02m above crowned road surface (deltaY=${deltaY.toFixed(4)}m)`
      );
      checkedDeepLean = true;
      break;
    }
  }
  assert.equal(checkedDeepLean, true, 'rider must reach >22° lean inside hairpin to verify roll independence');

  // Drop from 2 riders to 1 rider and verify unused instance slot 1 is hidden (count=1 and zero-scaled)
  renderer.update([r1], spline, r1.id, dt, false, null, spline.totalDistanceM, [], null, course);
  assert.equal(tireShadows.count, 1, 'unused tire contact shadow slots must be excluded via count');
  tireShadows.getMatrixAt(1, mat);
  const diagSum =
    Math.abs(mat.elements[0]) + Math.abs(mat.elements[5]) + Math.abs(mat.elements[10]);
  assert.ok(diagSum < 1e-9, `previously active trailing slot must be zero-scaled when hidden (diagSum=${diagSum})`);

  renderer.dispose();
  assert.equal(tireShadows.count, 0, 'dispose must reset tire contact shadow count to 0');
});

test('Dense 72-rider bunch in a rising bend enforces step-capped separation without uncapped ping-pong jitter', () => {
  const course = makeHairpinCourse(28, 1, 0.03);
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });
  const pack = new PackPositioning3D();
  const dt = 1 / 30;
  const arcEntry = 180;
  const riders: RiderState[] = [];
  for (let i = 0; i < 72; i++) {
    const row = Math.floor(i / 6);
    const col = i % 6;
    riders.push(
      makeTestRider({
        id: `bunch-${i}`,
        distance: arcEntry + 40 - row * 1.15,
        speed: 14.5 - (row === 0 ? 0.8 : 0),
        power: 240,
        targetPower: 240,
        targetRole: row === 0 ? 'pull' : 'draft',
        pacelinePhase: row === 0 ? 'pulling' : 'following',
        currentGradient: 0.025,
        lane3dM: -1.7 + col * 0.55 + (row % 2) * 0.12,
      })
    );
  }

  pack.update(riders, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0, course);
  const prevLanes = riders.map((r) => pack.getPlacement(r.id)!.laneM);
  const prevDirs = riders.map(() => 0);
  let maxSingleFrameStep = 0;
  let hardReversals = 0;

  for (let f = 0; f < 90; f++) {
    const vScale = Math.max(0.75, 1.0 - f * 0.003);
    for (let i = 0; i < riders.length; i++) {
      riders[i].speed = (14.5 - (i < 6 ? 0.6 : 0)) * vScale;
      riders[i].distance += riders[i].speed * dt;
    }
    pack.update(riders, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0, course);
    for (let i = 0; i < riders.length; i++) {
      const pl = pack.getPlacement(riders[i].id)!;
      const step = pl.laneM - prevLanes[i];
      const absStep = Math.abs(step);
      if (absStep > maxSingleFrameStep) maxSingleFrameStep = absStep;
      const speedCap = computeSpeedScaledMaxLatSpeedMps(riders[i].speed);
      const maxAllowed = speedCap * dt + HARD_ANTI_OVERLAP_MAX_STEP_M + 0.008;
      assert.ok(
        absStep <= maxAllowed,
        `frame ${f} rider ${i}: lateral step ${absStep.toFixed(4)}m exceeded step-capped bound ${maxAllowed.toFixed(4)}m`
      );
      if (absStep > 0.02) {
        const dir = step > 0 ? 1 : -1;
        if (prevDirs[i] !== 0 && prevDirs[i] !== dir) hardReversals++;
        prevDirs[i] = dir;
      }
      prevLanes[i] = pl.laneM;
    }
  }

  assert.ok(
    maxSingleFrameStep < 0.12,
    `dense 72-rider bend compression must never teleport riders (maxStep=${maxSingleFrameStep.toFixed(4)}m)`
  );
  assert.ok(
    hardReversals < 40,
    `dense 72-rider bunch should have minimal >2cm direction reversals (got ${hardReversals})`
  );
});

test('Fast 8-rider descending group carves a smooth shared outside-to-apex ribbon through a sweeping bend', () => {
  // Sweeping left bend (turnSign = -1, radius = 85m, mild -5% descent)
  const course = makeHairpinCourse(85, -1, -0.05);
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });
  const pack = new PackPositioning3D();
  const dt = 1 / 30;
  const speed = 15.5; // ~56 km/h fast descent
  const riders: RiderState[] = [];
  for (let i = 0; i < 8; i++) {
    riders.push(
      makeTestRider({
        id: `break-${i}`,
        distance: 95 - i * 2.5,
        speed,
        power: 260,
        targetPower: 260,
        targetRole: i === 0 ? 'pull' : 'draft',
        pacelinePhase: i === 0 ? 'pulling' : 'following',
        currentGradient: -0.05,
        lane3dM: (i % 2 === 0 ? -0.45 : 0.45) + (i - 3.5) * 0.08,
      })
    );
  }

  let sawOutsideSetup = false;
  let sawInsideApex = false;
  let maxSpreadAtApex = 0;
  let maxSingleStep = 0;
  const prevLanes = new Float64Array(8);
  let initialized = false;

  for (let f = 0; f < 340; f++) {
    for (let i = 0; i < riders.length; i++) {
      riders[i].distance += speed * dt;
    }
    pack.update(riders, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0, course);

    let minL = Infinity;
    let maxL = -Infinity;
    for (let i = 0; i < riders.length; i++) {
      const pl = pack.getPlacement(riders[i].id)!;
      if (pl.laneM < minL) minL = pl.laneM;
      if (pl.laneM > maxL) maxL = pl.laneM;
      if (initialized) {
        const step = Math.abs(pl.laneM - prevLanes[i]);
        if (step > maxSingleStep) maxSingleStep = step;
      }
      prevLanes[i] = pl.laneM;
    }
    initialized = true;

    const leadState = pack.getRiderSpatialState(riders[0].id)!;
    const leadLane = leadState.laneM;
    const leadCurv = spline.sampleRoadCurvature(riders[0].distance);
    if (riders[0].distance < 160 && leadState.apexLineM > 0.25 && leadLane > 0.15) {
      sawOutsideSetup = true;
    }
    if (Math.abs(leadCurv) > 0.008 && leadLane < -0.50) {
      sawInsideApex = true;
      const spread = maxL - minL;
      if (spread > maxSpreadAtApex) maxSpreadAtApex = spread;
    }
  }

  assert.equal(sawOutsideSetup, true, 'lead rider should swing outside (+laneM/+apexLineM) early before sweeping left bend');
  assert.equal(sawInsideApex, true, 'lead rider should carve cleanly to the inside left apex (-laneM)');
  assert.ok(
    maxSpreadAtApex < 2.1,
    `fast 8-rider group should maintain cohesive shared ribbon at apex (spread=${maxSpreadAtApex.toFixed(2)}m)`
  );
  assert.ok(
    maxSingleStep < 0.09,
    `cornering trajectory must stay smooth with no snappy jumps (maxStep=${maxSingleStep.toFixed(4)}m)`
  );
});

test('Checkpoint 2B-2: path-curvature lean turns bike right and steers fork early on out-in-out arc with straight-road noise deadband', () => {
  // Pure helper deadband & sign verification (+laneM = right, +curvature = right turn)
  const noiseState = {
    pathCurvInit: false,
    prevPathDistM: 0,
    prevPathLaneM: 0,
    prevPathSlopeDyDs: 0,
    hasPrevPathSlope: false,
    smoothPathCurvRadPerM: 0,
  };
  let maxNoiseCurv = 0;
  for (let i = 0; i < 60; i++) {
    const laneJitter = Math.sin(i * 0.45) * 0.008; // <1cm micro-jostle
    const k = stepRiderPathCurvatureRadPerM(noiseState, 50 + i * 0.2, laneJitter, 12, 0, 0, 1 / 60);
    if (Math.abs(k) > maxNoiseCurv) maxNoiseCurv = Math.abs(k);
  }
  assert.ok(
    maxNoiseCurv < 0.001,
    `straight-road <1cm jostle must remain suppressed by deadband (maxNoiseCurv=${maxNoiseCurv.toFixed(5)})`
  );

  // End-to-end PelotonRenderer3D comparison on a straight approach (kappaRoad = 0)
  const course = makeHairpinCourse(80, 1, 0);
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });
  const renderer = new PelotonRenderer3D();
  const dt = 1 / 60;
  const speed = 12.0;

  const rCarve = makeTestRider({
    id: 'carve-rider',
    distance: 60,
    speed,
    power: 300,
    targetPower: 300,
    currentGradient: 0,
    lane3dM: -1.8,
  });
  const rStraight = makeTestRider({
    id: 'straight-rider',
    distance: 60,
    speed,
    power: 300,
    targetPower: 300,
    currentGradient: 0,
    lane3dM: 0.0,
  });

  // Override visual placement smoothly along an out-in-out curve turning RIGHT (d2y/ds2 > 0)
  // while keeping both riders strictly on the straight approach (d < 150m, |kappaRoad| < 0.001)
  let maxLeanDiff = 0;
  let maxSteerDiff = 0;
  let peakCarveLean = 0;
  for (let i = 0; i < 150; i++) {
    const t = i * dt;
    rCarve.distance = 60 + speed * t;
    rStraight.distance = 60 + speed * t;
    const sFromStart = rCarve.distance - 60;
    const arcLane = -1.8 + 0.0036 * sFromStart * sFromStart; // constant d2y/ds2 = +0.0072 rad/m
    rCarve.lane3dM = Math.min(1.8, arcLane);
    rStraight.lane3dM = 0.0;

    renderer.update([rCarve, rStraight], spline, rCarve.id, dt, false, null, spline.totalDistanceM, [], null, course);
    const stCarve = renderer.getRiderVisualState(rCarve.id)!;
    const stStr = renderer.getRiderVisualState(rStraight.id)!;
    const kRoad = Math.abs(spline.sampleRoadCurvature(rCarve.distance));
    if (kRoad < 0.001 && sFromStart > 8 && sFromStart < 26) {
      if (stCarve.currentLean > peakCarveLean) peakCarveLean = stCarve.currentLean;
      const lDiff = stCarve.currentLean - stStr.currentLean;
      const sDiff = stCarve.smoothSteerAngleRad - stStr.smoothSteerAngleRad;
      if (lDiff > maxLeanDiff) maxLeanDiff = lDiff;
      if (sDiff > maxSteerDiff) maxSteerDiff = sDiff;
    }
  }
  renderer.dispose();

  assert.ok(
    peakCarveLean > 0.03,
    `carving rider turning right on straight approach must lean right (peakLean=${peakCarveLean.toFixed(4)} rad)`
  );
  assert.ok(
    maxLeanDiff > 0.025,
    `carving rider must lean more right than straight rider (maxLeanDiff=${maxLeanDiff.toFixed(4)} rad)`
  );
  assert.ok(
    maxSteerDiff > 0.003,
    `carving rider fork must steer right ahead of road centerline bend (maxSteerDiff=${maxSteerDiff.toFixed(4)} rad)`
  );
});

test('Checkpoint 2B-2: 0-RPM pack air-brake coasting obeys 0.22s/0.26s hysteresis and resumes pedaling without crank snap', () => {
  const course = makeHairpinCourse(200, 1, 0);
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });
  const renderer = new PelotonRenderer3D();
  const dt = 1 / 60;
  const speed = 12.0;
  const cadRadPerSec = (90 / 60) * Math.PI * 2;

  const rider = makeTestRider({
    id: 'airbrake-coast',
    distance: 40,
    speed,
    power: 220,
    targetPower: 220,
    cadence: 90,
    pedalAngle: 0,
    currentGradient: 0,
    lane3dM: 0,
    packAirBrakeIntensity: 0,
  });

  const stepFrames = (frames: number, airIntensity: number) => {
    let maxStep = 0;
    let lastStep = 0;
    let prevAngle = renderer.getRiderVisualState(rider.id)?.visualCrankAngle ?? 0;
    for (let f = 0; f < frames; f++) {
      rider.distance += speed * dt;
      rider.pedalAngle = ((rider.pedalAngle ?? 0) + cadRadPerSec * dt) % (Math.PI * 2);
      rider.packAirBrakeIntensity = airIntensity;
      renderer.update([rider], spline, rider.id, dt, false, null, spline.totalDistanceM, [], null, course);
      const st = renderer.getRiderVisualState(rider.id)!;
      if (f > 0 || prevAngle !== 0) {
        lastStep = Math.abs(wrapShortestAngleDelta(st.visualCrankAngle - prevAngle));
        if (lastStep > maxStep) maxStep = lastStep;
      }
      prevAngle = st.visualCrankAngle;
    }
    return { st: renderer.getRiderVisualState(rider.id)!, maxStep, lastStep };
  };

  // Warm up normal pedaling
  stepFrames(15, 0);
  assert.equal(renderer.getRiderVisualState(rider.id)!.packCoastActive, false);

  // Short 0.12s pulse must NOT pause pedaling (entry debounce = 0.22s)
  const shortPulse = stepFrames(7, 0.65);
  assert.equal(shortPulse.st.packCoastActive, false, 'short 0.12s air-brake pulse must not pause pedaling');

  // Clear briefly, then sustain 0.40s+ to engage 0-RPM coasting and park cranks
  stepFrames(15, 0);
  const engaged = stepFrames(36, 0.65);
  assert.equal(engaged.st.packCoastActive, true, 'sustained air-braking must engage 0-RPM coasting');
  assert.ok(engaged.st.packCoastBlend > 0.35, `packCoastBlend should rise smoothly (${engaged.st.packCoastBlend.toFixed(2)})`);

  // Once settled at level coasting pedals, crank movement must be ~0 rad/tick while pedalAngle spins
  const parked = stepFrames(15, 0.65);
  assert.ok(
    parked.lastStep < 0.005,
    `parked air-brake coast crank should hold 0 RPM (lastStep=${parked.lastStep.toFixed(5)} rad/tick)`
  );

  // Brief 0.10s dip to 0 must NOT flicker back to pedaling (exit hold = 0.26s)
  const briefDip = stepFrames(6, 0);
  assert.equal(briefDip.st.packCoastActive, true, 'brief 0.10s dip must hold coasting via exit hysteresis');

  // Clearing for >0.35s exits coasting and resumes cadence with no angular snap
  const resumed = stepFrames(28, 0);
  assert.equal(resumed.st.packCoastActive, false, 'clearing air-brake for >0.35s must resume pedaling');
  assert.ok(
    resumed.maxStep < 0.25,
    `resuming pedaling from 0-RPM coast must not snap crank (maxStep=${resumed.maxStep.toFixed(3)} rad)`
  );

  renderer.dispose();
});

test('Zero visual phase lag on 90° R=25m bend at 45 km/h (V2 + PelotonRenderer3D) and true ~18.9° road-crossing yaw at 40 km/h', () => {
  // Part A: Solo 45 km/h rider riding PackPositioningV2 + PelotonRenderer3D through a 90° R=25m bend
  const originLat = 45.08;
  const originLon = 6.06;
  const metersPerDegLat = 111194.92664455873;
  const cosLat = Math.cos((originLat * Math.PI) / 180);
  const pts: Array<{ lat: number; lon: number; ele: number; cumulativeDistanceMeters: number }> = [];
  const pushXZ = (x: number, z: number, cumDist: number) => {
    pts.push({
      lat: originLat - z / metersPerDegLat,
      lon: originLon + x / (metersPerDegLat * cosLat),
      ele: 200,
      cumulativeDistanceMeters: cumDist,
    });
  };
  const straightLen = 150;
  const radiusM = 25;
  const arcLen = 0.5 * Math.PI * radiusM;
  for (let s = 0; s <= straightLen; s += 2.0) pushXZ(0, -s, s);
  const arcSteps = 40;
  for (let i = 1; i <= arcSteps; i++) {
    const th = (i / arcSteps) * (Math.PI * 0.5);
    pushXZ(radiusM * (1 - Math.cos(th)), -straightLen - radiusM * Math.sin(th), straightLen + (i / arcSteps) * arcLen);
  }
  for (let s = 2.0; s <= straightLen; s += 2.0) {
    pushXZ(radiusM + s, -straightLen - radiusM, straightLen + arcLen + s);
  }
  const totalDistM = straightLen + arcLen + straightLen;
  const bendCourse: CourseRoute = {
    id: 'bend-r25-90-zero-lag',
    name: '90° R=25m Bend Zero-Lag Test',
    description: 'Synthetic 90° R=25m bend for ribbon-relative visual tracking',
    totalDistanceKm: totalDistM / 1000,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [{ id: 's1', name: 'Bend', startKm: 0, endKm: totalDistM / 1000, description: '', avgGradient: 0, maxGradient: 0, terrainStyle: 'steady' }],
    banners: [],
    gpxTrackPoints: pts,
  };

  const spline = new CourseSpline3D(bendCourse, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });
  const renderer = new PelotonRenderer3D(4);
  renderer.setPackSolver('v2');
  const speed45 = 45 / 3.6; // 12.5 m/s
  const dt = 1 / 60;
  const solo = makeTestRider({
    id: 'solo-v2-bend',
    isPlayer: true,
    distance: 40,
    speed: speed45,
    currentGradient: 0,
    lane3dM: 0,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
  });

  let maxSmoothLaneErrM = 0;
  let peakBendYawRad = 0;
  const cornerStartM = straightLen - 50;
  const cornerEndM = straightLen + arcLen + 55;
  for (let f = 0; f < 1300; f++) {
    solo.distance += speed45 * dt;
    if (solo.distance > cornerEndM + 10) break;
    renderer.update([solo], spline, solo.id, dt, false, null, spline.totalDistanceM, [], null, bendCourse);
    const st = renderer.getRiderVisualState(solo.id)!;
    const pl = renderer.getRiderPlacement(solo.id)!;
    if (st.smoothDistM >= cornerStartM && st.smoothDistM <= cornerEndM) {
      const dFast = spline.sampleBlendedRacingOffset(st.smoothDistM, 1.0);
      const err = Math.abs(st.smoothLaneM - dFast);
      if (err > maxSmoothLaneErrM) maxSmoothLaneErrM = err;
      if (Math.abs(st.visualYawRad) > peakBendYawRad) peakBendYawRad = Math.abs(st.visualYawRad);
      assert.ok(typeof pl.idealLineOffsetM === 'number' && Number.isFinite(pl.idealLineOffsetM), 'V2 placement must expose idealLineOffsetM');
    }
  }
  renderer.dispose();

  assert.ok(
    maxSmoothLaneErrM < 0.08,
    `Solo 45 km/h V2+PelotonRenderer3D max |smoothLaneM - dFast| must stay < 0.08m through entry/apex/exit (got ${maxSmoothLaneErrM.toFixed(4)}m)`
  );
  assert.ok(
    peakBendYawRad > 10.5 * (Math.PI / 180),
    `Solo 45 km/h through R=25m bend should reach tangent crossing yaw > 10.5° without clipping at 10° (got ${(peakBendYawRad * RAD_TO_DEG).toFixed(2)}°)`
  );

  // Part B: 3.8 m/s road-crossing ribbon slope at 40 km/h (11.111 m/s) reaches true ~18.9° visualYawRad (no 10° clip)
  const straightCourse = makeHairpinCourse(200, 1, 0);
  const straightSpline = new CourseSpline3D(straightCourse, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });
  const yawRenderer = new PelotonRenderer3D(2);
  const speed40 = 40 / 3.6;
  const crossRider = makeTestRider({
    id: 'cross-yaw-rider',
    isPlayer: true,
    distance: 40,
    speed: speed40,
    currentGradient: 0,
    lane3dM: 0,
  });
  let mockOffsetM = 0;
  const mockSlopeMps = 3.8;
  const mockPlacement = {
    laneM: 0,
    visualDistM: 40,
    laneVelMps: mockSlopeMps,
    latAccelMps2: 0,
    steerYawRad: 0,
    idealLineOffsetM: 0,
    idealLineSlopeMps: mockSlopeMps,
    idealPathCurvRadPerM: 0,
  };
  const mockPack = {
    update: () => {},
    reset: () => {},
    getPlacement: () => mockPlacement,
    getPlacementByIndex: () => mockPlacement,
    getRiderSpatialState: () => undefined,
    getDebugStats: () => ({} as never),
    setTuningOverride: () => {},
    getTuningOverride: () => ({}),
  };

  for (let f = 0; f < 30; f++) {
    crossRider.distance += speed40 * dt;
    mockOffsetM = Math.min(2.5, mockOffsetM + mockSlopeMps * dt);
    mockPlacement.visualDistM = crossRider.distance;
    mockPlacement.laneM = mockOffsetM;
    mockPlacement.idealLineOffsetM = mockOffsetM;
    yawRenderer.update(
      [crossRider],
      straightSpline,
      crossRider.id,
      dt,
      false,
      null,
      straightSpline.totalDistanceM,
      [],
      null,
      straightCourse,
      null,
      null,
      0,
      mockPack
    );
  }
  const crossSt = yawRenderer.getRiderVisualState(crossRider.id)!;
  yawRenderer.dispose();

  const expectedYawRad = Math.atan2(mockSlopeMps, speed40);
  const gotYawDeg = crossSt.visualYawRad * RAD_TO_DEG;
  const expYawDeg = expectedYawRad * RAD_TO_DEG;
  assert.ok(
    Math.abs(crossSt.visualYawRad - expectedYawRad) < 0.02,
    `3.8 m/s crossing at 40 km/h must reach ~${expYawDeg.toFixed(2)}° visualYawRad instead of clipping at 10° (got ${gotYawDeg.toFixed(2)}°)`
  );
  console.log(
    `[ZeroLagYawTest] R=25m @45km/h max|smoothLaneM-dFast|=${maxSmoothLaneErrM.toFixed(4)}m | bendPeakYaw=${(peakBendYawRad * RAD_TO_DEG).toFixed(2)}° | 3.8m/s@40km/h yaw=${gotYawDeg.toFixed(2)}° (expected ${expYawDeg.toFixed(2)}°)`
  );
});

test('Chunk 3: Inside-line rider (lane3dM = -2.85m) stays tangent with zero 180° spin on R=8.5m and extreme R=3.0m left bends', () => {
  const dt = 1 / 60;
  const speed = 7.5; // headingHalfSpanM = 0.5 + 0.75 = 1.25m (> BIKE_HALF_WHEELBASE_M + 0.05)
  const insideLaneM = -2.85;

  const verifyInsideBend = (label: string, radiusM: number, useExactArc: boolean) => {
    const course = makeHairpinCourse(Math.max(radiusM, 8.5), -1, 0);
    const spline = new CourseSpline3D(course, { stepMeters: 1.5, leadInMeters: 0, leadOutMeters: 0 });
    const arcStart = 150;
    const arcLen = Math.PI * radiusM;
    const arcEnd = arcStart + arcLen;

    if (useExactArc) {
      // Exact synthetic R=3.0m left hairpin where lane3dM = -2.85m folds close to turn center
      spline.sampleRoadFrame = (distM, laneOffsetM, out) => {
        const d = Math.max(0, Math.min(spline.totalDistanceM, distM));
        let cx: number;
        let cz: number;
        let tx: number;
        let tz: number;
        let rx: number;
        let rz: number;
        let curv = 0;

        if (d < arcStart) {
          cx = 0;
          cz = -d;
          tx = 0;
          tz = -1;
          rx = 1;
          rz = 0;
        } else if (d <= arcEnd) {
          const theta = (d - arcStart) / radiusM;
          cx = -radiusM * (1 - Math.cos(theta));
          cz = -arcStart - radiusM * Math.sin(theta);
          tx = -Math.sin(theta);
          tz = -Math.cos(theta);
          rx = Math.cos(theta);
          rz = -Math.sin(theta);
          curv = -1 / radiusM;
        } else {
          const sOut = d - arcEnd;
          cx = -2 * radiusM;
          cz = -arcStart + sOut;
          tx = 0;
          tz = 1;
          rx = -1;
          rz = 0;
        }

        out.position.x = cx + rx * laneOffsetM;
        out.position.y = 1400;
        out.position.z = cz + rz * laneOffsetM;
        out.tangent.x = tx;
        out.tangent.y = 0;
        out.tangent.z = tz;
        out.right.x = rx;
        out.right.y = 0;
        out.right.z = rz;
        out.up.x = 0;
        out.up.y = 1;
        out.up.z = 0;
        out.grade = 0;
        out.curvature = curv;
        out.overlapType = 'none';
        out.isCanonicalPass = true;
        out.twoWayBlend = 0;
        return out;
      };
    }

    const renderer = new PelotonRenderer3D(4);
    const rider = makeTestRider({
      id: `inside-spin-${label}`,
      isPlayer: true,
      distance: arcStart - 12,
      speed,
      currentGradient: 0,
      lane3dM: insideLaneM,
    });

    const mockPlacement = {
      laneM: insideLaneM,
      visualDistM: rider.distance,
      laneVelMps: 0,
      latAccelMps2: 0,
      steerYawRad: 0,
      idealLineOffsetM: insideLaneM,
      idealLineSlopeMps: 0,
      idealPathCurvRadPerM: 0,
    };
    const mockPack = {
      update: () => {},
      reset: () => {},
      getPlacement: () => mockPlacement,
      getPlacementByIndex: () => mockPlacement,
      getRiderSpatialState: () => undefined,
      getDebugStats: () => ({} as never),
      setTuningOverride: () => {},
      getTuningOverride: () => ({}),
    };

    const bikes = renderer.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
    const mat = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    const bikeFwd = new THREE.Vector3();
    const centerFrame = createRoadFrame3D();

    let minHorizDot = Infinity;
    let tickCount = 0;

    while (rider.distance <= arcEnd + 12) {
      rider.distance += speed * dt;
      mockPlacement.visualDistM = rider.distance;
      renderer.update(
        [rider],
        spline,
        rider.id,
        dt,
        false,
        null,
        spline.totalDistanceM,
        [],
        null,
        course,
        null,
        null,
        0,
        mockPack
      );

      const st = renderer.getRiderVisualState(rider.id)!;
      bikes.getMatrixAt(0, mat);
      mat.decompose(pos, quat, scl);
      bikeFwd.set(0, 0, 1).applyQuaternion(quat);
      const bHorizLen = Math.hypot(bikeFwd.x, bikeFwd.z);
      assert.ok(bHorizLen > 1e-4, `${label}: bike forward horizontal length must be non-zero`);

      spline.sampleRoadFrame(st.smoothDistM, 0, centerFrame);
      const tHorizLen = Math.hypot(centerFrame.tangent.x, centerFrame.tangent.z);
      const horizDot =
        (bikeFwd.x * centerFrame.tangent.x + bikeFwd.z * centerFrame.tangent.z) /
        (bHorizLen * tHorizLen);

      if (horizDot < minHorizDot) minHorizDot = horizDot;
      assert.ok(
        horizDot > 0.85,
        `${label} tick ${tickCount} (d=${rider.distance.toFixed(2)}m): bike forward horizontal dot with centerline tangent must stay > 0.85 (got ${horizDot.toFixed(4)})`
      );
      tickCount++;
    }

    assert.ok(tickCount > 100, `${label}: expected > 100 ticks through bend, got ${tickCount}`);
    renderer.dispose();
    return minHorizDot;
  };

  const minDotR85 = verifyInsideBend('R=8.5m', 8.5, false);
  const minDotR30 = verifyInsideBend('R=3.0m', 3.0, true);
  console.log(
    `[InsideLineHeadingTest] lane=${insideLaneM}m | R=8.5m minDot=${minDotR85.toFixed(4)} | R=3.0m minDot=${minDotR30.toFixed(4)}`
  );
});
