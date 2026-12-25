/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { CourseSpline3D } from './courseSpline3d.ts';
import {
  CORNER_COAST_CRANK_TAU_SEC,
  CORNER_COAST_ENTER_LEAN_RAD,
  CORNER_COAST_EXIT_LEAN_RAD,
  CORNER_COAST_HEAD_YAW_MIN_RAD,
  CORNER_COAST_LEFT_TURN_CRANK_RAD,
  CORNER_COAST_RIGHT_TURN_CRANK_RAD,
  DEFAULT_RIDER_LEAN_TUNING,
  EXIT_LEAN_TAU_OUT_MIN_SEC,
  MAX_CORNER_LEAN_RAD,
  PelotonRenderer3D,
  computeExitAlignedTargetLeanRad,
  computeExitAlignedTauOutSec,
  computePhysicsTargetLeanRad,
  computeTargetLeanWithFloorRad,
  getCornerCoastTargetCrankRad,
  stepAsymmetricLeanRad,
  stepCornerCoastCrankRad,
  stepCornerCoastHysteresis,
  wrapShortestAngleDelta,
} from './pelotonRenderer3d.ts';
import {
  CORNER_EXIT_SEP_LAT_M,
  CORNER_EXIT_SEP_LONG_M,
  PackPositioning3D,
  ROAD_USABLE_HALF_WIDTH_M,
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
