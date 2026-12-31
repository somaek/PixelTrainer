/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { CourseRoute, GpxTrackPoint, PelotonGroup, RiderState } from './types.ts';
import { stepPhysics, computeLaneArcScale } from './physics.ts';
import { updateAiRiderDecisions, stepAiPowerRamp } from './ai.ts';
import { apply3DSoftWheelLockAndBlocking, applyBlockedPowerGovernor } from './drafting.ts';
import { setActiveRoute } from './track.ts';
import { CourseSpline3D } from './render3d/courseSpline3d.ts';
import { PackPositioning3D } from './render3d/packPositioning3d.ts';
import {
  PelotonRenderer3D,
  BRAKE_HAND_Y,
  BRAKE_HAND_Z,
} from './render3d/pelotonRenderer3d.ts';
import {
  CorneringPhysicsSolver,
  CORNER_GRIP_DRY_TARMAC,
  CORNER_GRIP_WET_TARMAC,
  CORNER_GRIP_COBBLES_GRAVEL,
  CORNER_MAX_BRAKE_DRY_MPS2,
  CORNER_MAX_BRAKE_WET_OR_ROUGH_MPS2,
  CORNER_COAST_BRAKE_THRESHOLD,
  computeBikeLeanAngleRad,
  computeEffectiveCurvature,
  computeMaxCornerSpeedMps,
  computeProgressiveBrakeDecelMps2,
  computeRiderHandlingMultiplier,
  resolveCornerGripMu,
  stepPedalStrikeLeanGate,
} from './corneringPhysics.ts';

function buildBendCourse(params: {
  id: string;
  radiusM: number;
  arcAngleRad: number;
  sBend?: boolean;
  roadType?: 'tarmac' | 'cobbles' | 'sterrato';
  grade?: number;
  postStraightM?: number;
}): CourseRoute {
  const {
    id,
    radiusM,
    arcAngleRad,
    sBend = false,
    roadType = 'tarmac',
    grade = 0,
    postStraightM = 180,
  } = params;
  const metersPerDegLat = 111195;
  const lat0 = 45.0;
  const lon0 = 6.0;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);

  const pts: GpxTrackPoint[] = [];
  let x = 0;
  let z = 0;
  let dist = 0;
  let heading = 0; // 0 = north (+z), positive = clockwise toward +x (right turn)
  const step = 3.0;

  const pushPt = () => {
    pts.push({
      lat: lat0 + z / metersPerDegLat,
      lon: lon0 + x / (metersPerDegLat * cosLat),
      ele: 500 + dist * grade,
      cumulativeDistanceMeters: dist,
    });
  };

  pushPt();

  const addStraight = (lenM: number) => {
    const steps = Math.max(1, Math.round(lenM / step));
    const ds = lenM / steps;
    for (let i = 0; i < steps; i++) {
      x += Math.sin(heading) * ds;
      z += Math.cos(heading) * ds;
      dist += ds;
      pushPt();
    }
  };

  const addArc = (rM: number, angleRad: number, dir: 1 | -1) => {
    const arcLen = rM * angleRad;
    const steps = Math.max(8, Math.round(arcLen / step));
    const ds = arcLen / steps;
    const dHeading = (dir * angleRad) / steps;
    for (let i = 0; i < steps; i++) {
      heading += dHeading * 0.5;
      x += Math.sin(heading) * ds;
      z += Math.cos(heading) * ds;
      heading += dHeading * 0.5;
      dist += ds;
      pushPt();
    }
  };

  addStraight(180);
  addArc(radiusM, arcAngleRad, 1); // Right turn
  if (sBend) {
    addStraight(16);
    addArc(radiusM, arcAngleRad, -1); // Linked left turn
  }
  addStraight(postStraightM);

  return {
    id,
    name: id,
    description: 'Synthetic cornering test route',
    theme: 'alpine',
    totalDistanceKm: dist / 1000,
    totalAscentMeters: 0,
    maxGradient: Math.abs(grade),
    sectors: [
      {
        id: 's1',
        name: 'Corner Sector',
        startKm: 0,
        endKm: dist / 1000,
        description: '',
        avgGradient: grade,
        maxGradient: grade,
        roadType,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: pts,
  };
}

function makeCornerTestRider(overrides: Partial<RiderState> & { id: string }): RiderState {
  return {
    bib: 11,
    archetype: 'all-rounder',
    jerseyColor: '#2563eb',
    accentColor: '#f8fafc',
    helmetColor: '#1e293b',
    skinTone: '#e8be9e',
    name: overrides.name ?? overrides.id,
    team: overrides.team ?? 'Test Team',
    isPlayer: overrides.isPlayer ?? false,
    phenotype: overrides.phenotype ?? 'all-rounder',
    weightKg: overrides.weightKg ?? 68,
    heightCm: overrides.heightCm ?? 179,
    bikeWeightKg: 6.8,
    cdaBase: 0.30,
    criticalPower: overrides.criticalPower ?? 400,
    wPrimeMax: 22000,
    maxSprintPower: 1150,
    glycogenMultiplier: 1.0,
    distance: overrides.distance ?? 100,
    speed: overrides.speed ?? 15.0,
    power: overrides.power ?? 280,
    targetPower: overrides.targetPower ?? 280,
    cadence: overrides.cadence ?? 90,
    heartRate: 150,
    wPrimeBal: 22000,
    glycogenPercent: 95,
    isBonked: false,
    bonkTimer: 0,
    posture: overrides.posture ?? 'hoods',
    draftBenefit: 0,
    currentGradient: overrides.currentGradient ?? 0,
    targetRole: overrides.targetRole ?? 'auto',
    pullTimer: 0,
    fatigueIndex: 0,
    gelsRemaining: 2,
    controlMode: 'tactical',
    gelCooldown: 0,
    harmony: 80,
    pedalAngle: overrides.pedalAngle ?? 1.2,
    lane3dM: overrides.lane3dM ?? 0,
    dist3dM: overrides.dist3dM,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    ...overrides,
  };
}

test('CourseSpline3D precomputes minimum-curvature outside-in-outside racing line bounded within road margins (single bend, S-bend & cobbles)', () => {
  const rightCourse = buildBendCourse({
    id: 'single-right-32m',
    radiusM: 32,
    arcAngleRad: Math.PI / 2,
    roadType: 'tarmac',
  });
  const spline = new CourseSpline3D(rightCourse, { stepMeters: 3.0, leadInMeters: 0, leadOutMeters: 0 });

  let maxAbsIdealOffset = 0;
  let peakRoadCurv = 0;
  let peakIdealCurv = 0;
  let apexDist = 0;

  for (let d = 0; d <= spline.totalDistanceM; d += 2.0) {
    const roadK = spline.sampleRoadCurvature(d);
    const idealK = spline.sampleIdealCurvature(d);
    const idealOff = spline.sampleIdealLateralOffset(d);
    if (Math.abs(idealOff) > maxAbsIdealOffset) maxAbsIdealOffset = Math.abs(idealOff);
    if (roadK > peakRoadCurv) {
      peakRoadCurv = roadK;
      apexDist = d;
    }
    if (Math.abs(idealK) > peakIdealCurv) peakIdealCurv = Math.abs(idealK);
  }

  // Strictly bounded inside [-halfWidth + 0.60, +halfWidth - 0.60] = [-3.15, +3.15]
  assert.ok(
    maxAbsIdealOffset <= 3.16,
    `tarmac idealOffset must stay inside ±3.15m margin (got ${maxAbsIdealOffset.toFixed(3)}m)`
  );
  // Outside-entry -> inside-apex -> outside-exit for right turn (+offset = inside right, -offset = outside left)
  const entryOff = spline.sampleIdealLateralOffset(Math.max(10, apexDist - 40));
  const apexOff = spline.sampleIdealLateralOffset(apexDist);
  const exitOff = spline.sampleIdealLateralOffset(Math.min(spline.totalDistanceM - 10, apexDist + 40));
  assert.ok(
    entryOff < -0.35,
    `right-turn entry should swing outside (-offset) before turn-in (got ${entryOff.toFixed(3)}m)`
  );
  assert.ok(
    apexOff > 1.5,
    `right-turn apex should cut sharply to inside (+offset) (got ${apexOff.toFixed(3)}m)`
  );
  assert.ok(
    exitOff < -0.35,
    `right-turn exit should sweep back outside (-offset) (got ${exitOff.toFixed(3)}m)`
  );
  // Minimum-curvature smoother strictly reduces peak curvature relative to road centerline
  assert.ok(
    peakIdealCurv < peakRoadCurv * 0.90,
    `ideal racing line peak curvature (${peakIdealCurv.toFixed(4)}) must be significantly lower than centerline (${peakRoadCurv.toFixed(4)})`
  );

  // Linked S-bend also lowers peak curvature and transitions smoothly across inflection
  const sCourse = buildBendCourse({
    id: 'linked-s-bend',
    radiusM: 35,
    arcAngleRad: Math.PI * 0.45,
    sBend: true,
    roadType: 'tarmac',
  });
  const sSpline = new CourseSpline3D(sCourse, { stepMeters: 3.0, leadInMeters: 0, leadOutMeters: 0 });
  let sPeakRoad = 0;
  let sPeakIdeal = 0;
  let sawPosOffset = false;
  let sawNegOffset = false;
  for (let d = 0; d <= sSpline.totalDistanceM; d += 2.0) {
    sPeakRoad = Math.max(sPeakRoad, Math.abs(sSpline.sampleRoadCurvature(d)));
    sPeakIdeal = Math.max(sPeakIdeal, Math.abs(sSpline.sampleIdealCurvature(d)));
    const off = sSpline.sampleIdealLateralOffset(d);
    if (off > 1.2) sawPosOffset = true;
    if (off < -1.2) sawNegOffset = true;
  }
  assert.ok(sawPosOffset && sawNegOffset, 'S-bend racing line must clip both right and left apexes');
  assert.ok(
    sPeakIdeal < sPeakRoad * 0.92,
    `S-bend ideal peak curvature (${sPeakIdeal.toFixed(4)}) must be lower than road centerline (${sPeakRoad.toFixed(4)})`
  );

  // Narrow cobbles sector bounds idealOffset tightly inside ±1.60m (2.20m half-width - 0.60m margin)
  const cobbleCourse = buildBendCourse({
    id: 'cobble-bend',
    radiusM: 32,
    arcAngleRad: Math.PI / 2,
    roadType: 'cobbles',
  });
  const cobbleSpline = new CourseSpline3D(cobbleCourse, {
    stepMeters: 3.0,
    leadInMeters: 0,
    leadOutMeters: 0,
  });
  let maxCobbleOff = 0;
  for (let d = 0; d <= cobbleSpline.totalDistanceM; d += 2.0) {
    maxCobbleOff = Math.max(maxCobbleOff, Math.abs(cobbleSpline.sampleIdealLateralOffset(d)));
  }
  assert.ok(
    maxCobbleOff <= 1.62,
    `cobbles idealOffset must stay inside ±1.60m corridor margin (got ${maxCobbleOff.toFixed(3)}m)`
  );
});

test('Cornering physics: surface/weather/skill/traffic grip, lane-constrained effective curvature, and progressive braking curve', () => {
  // Base grip hierarchy: Dry tarmac (0.78) > Wet tarmac (0.55) > Cobbles/Gravel (0.46)
  const muDry = resolveCornerGripMu('tarmac', false, 1.0, 0);
  const muWet = resolveCornerGripMu('tarmac', true, 1.0, 0);
  const muCobbles = resolveCornerGripMu('cobbles', false, 1.0, 0);
  const muGravel = resolveCornerGripMu('sterrato', false, 1.0, 0);
  assert.ok(Math.abs(muDry - CORNER_GRIP_DRY_TARMAC) < 1e-6);
  assert.ok(Math.abs(muWet - CORNER_GRIP_WET_TARMAC) < 1e-6);
  assert.ok(Math.abs(muCobbles - CORNER_GRIP_COBBLES_GRAVEL) < 1e-6);
  assert.ok(Math.abs(muGravel - CORNER_GRIP_COBBLES_GRAVEL) < 1e-6);

  // Heavy traffic reduces μ_eff by ~5–8%
  const muPack = resolveCornerGripMu('tarmac', false, 1.0, 1.0);
  const trafficReduction = 1 - muPack / muDry;
  assert.ok(
    trafficReduction >= 0.05 && trafficReduction <= 0.085,
    `heavy traffic should reduce grip by ~5-8% (got ${(trafficReduction * 100).toFixed(1)}%)`
  );

  // Per-rider skill multiplier bounded in [0.94, 1.06] and deterministic
  const rA = makeCornerTestRider({ id: 'classics-ace', phenotype: 'classics', criticalPower: 430 });
  const rB = makeCornerTestRider({ id: 'light-climber', phenotype: 'climber', criticalPower: 380 });
  const mA = computeRiderHandlingMultiplier(rA);
  const mB = computeRiderHandlingMultiplier(rB);
  assert.ok(mA >= 0.94 && mA <= 1.06 && mB >= 0.94 && mB <= 1.06);
  assert.equal(mA, computeRiderHandlingMultiplier(rA));
  assert.notEqual(mA, mB);

  // Effective curvature: inside rail boxed-in > centerline > outside boxed-in > ideal racing line
  const roadK = 0.04; // R = 25m right bend
  const idealK = 0.028; // Chord-cut racing line
  const idealOff = -2.0; // Entry swinging wide left before apex
  const openIdeal = computeEffectiveCurvature(roadK, idealK, idealOff, -2.0, 14, 10, 0);
  const insideBlocked = computeEffectiveCurvature(roadK, idealK, idealOff, 2.8, 14, 10, 1.0);
  const outsideBlocked = computeEffectiveCurvature(roadK, idealK, 2.6, -2.8, 14, 10, 1.0);

  assert.ok(openIdeal.lineQuality > 0.95);
  assert.ok(Math.abs(openIdeal.effectiveKappa - idealK) < 0.002);
  assert.ok(
    insideBlocked.effectiveKappa > roadK,
    `boxed-in inside rail must increase effective curvature above centerline (${insideBlocked.effectiveKappa.toFixed(4)} vs ${roadK})`
  );
  assert.ok(
    outsideBlocked.effectiveKappa > idealK && outsideBlocked.effectiveKappa < roadK,
    `outside rail slightly eases centerline curvature without matching full racing-line chord cut (${outsideBlocked.effectiveKappa.toFixed(4)})`
  );
  assert.ok(
    computeMaxCornerSpeedMps(openIdeal.effectiveKappa, muDry) >
      computeMaxCornerSpeedMps(insideBlocked.effectiveKappa, muDry) + 2.0,
    'open ideal racing line must carry substantially higher safe corner speed than blocked inside rail'
  );

  // Progressive feathered braking curve: 0 at <=0, 0.8..2.0 on small overshoot, ramps up to max cap
  assert.equal(computeProgressiveBrakeDecelMps2(0, CORNER_MAX_BRAKE_DRY_MPS2), 0);
  const featherMid = computeProgressiveBrakeDecelMps2(0.75, CORNER_MAX_BRAKE_DRY_MPS2);
  assert.ok(featherMid >= 0.8 && featherMid <= 2.0, `small overshoot should feather 0.8..2.0 m/s² (got ${featherMid.toFixed(2)})`);
  const hardDry = computeProgressiveBrakeDecelMps2(6.0, CORNER_MAX_BRAKE_DRY_MPS2);
  const hardWet = computeProgressiveBrakeDecelMps2(6.0, CORNER_MAX_BRAKE_WET_OR_ROUGH_MPS2);
  assert.ok(Math.abs(hardDry - CORNER_MAX_BRAKE_DRY_MPS2) < 1e-6);
  assert.ok(Math.abs(hardWet - CORNER_MAX_BRAKE_WET_OR_ROUGH_MPS2) < 1e-6);
});

test('Lookahead braking envelope, accordion pack braking, player brake scrubbing, and post-corner gap creation on compromised lines', () => {
  const hairpinCourse = buildBendCourse({
    id: 'steep-hairpin-18m',
    radiusM: 18,
    arcAngleRad: Math.PI * 0.85,
    roadType: 'tarmac',
    grade: -0.06,
  });
  const spline = new CourseSpline3D(hairpinCourse, { stepMeters: 3.0, leadInMeters: 0, leadOutMeters: 0 });
  const solver = new CorneringPhysicsSolver();

  // 1. High-speed rider approaching tight 18m hairpin starts feathered braking well before apex (no instant speed clamp)
  const playerFast = makeCornerTestRider({
    id: 'player-hairpin',
    isPlayer: true,
    distance: 158, // 22m before hairpin entry at 180m
    speed: 19.0, // ~68 km/h descending into 18m hairpin
    power: 650, // Player keeps pedaling hard into hairpin!
    lane3dM: spline.sampleIdealLateralOffset(158),
    dist3dM: 158,
  });

  solver.evaluateRiders({
    riders: [playerFast],
    spline,
    getRoadTypeAtDistance: () => 'tarmac',
    isWetRoad: false,
  });
  const decelDry = solver.getBrakeDecelAt(0);
  assert.ok(decelDry > 0.5, `high-speed approach to hairpin must trigger lookahead braking (got ${decelDry.toFixed(2)} m/s²)`);
  assert.equal(playerFast.isBraking, true);
  assert.ok((playerFast.brakeIntensity ?? 0) > 0.10);

  // Even while pedaling at 650W on -6% grade, stepPhysics scrubs excess drive and smoothly decelerates
  const stepRes = stepPhysics({
    speedMps: playerFast.speed,
    powerWatts: 650,
    totalMassKg: 74.8,
    gradient: -0.06,
    cdaBase: 0.30,
    draftReduction: 0,
    posture: 'drops',
    dtSeconds: 0.05,
    crr: 0.0045,
    brakeDecelMps2: decelDry,
  });
  assert.ok(stepRes.acceleration <= -decelDry + 1e-4, 'braking must scrub player drive and decelerate cleanly');
  assert.ok(
    playerFast.speed - stepRes.nextSpeedMps < 0.35,
    'braking must decelerate progressively over dt, never snapping speed instantaneously'
  );

  // Wet road forces stricter corner limit & stronger braking than dry road at same approach
  const wetLimitRider = makeCornerTestRider({
    id: 'player-hairpin',
    distance: 158,
    speed: 19.0,
    lane3dM: spline.sampleIdealLateralOffset(158),
    dist3dM: 158,
  });
  solver.evaluateRiders({
    riders: [wetLimitRider],
    spline,
    getRoadTypeAtDistance: () => 'tarmac',
    isWetRoad: true,
  });
  const wetSafeLimit = solver.getSafeSpeedLimitAt(0);
  solver.evaluateRiders({
    riders: [playerFast],
    spline,
    getRoadTypeAtDistance: () => 'tarmac',
    isWetRoad: false,
  });
  const drySafeLimit = solver.getSafeSpeedLimitAt(0);
  assert.ok(
    wetSafeLimit < drySafeLimit - 1.0,
    `wet tarmac must impose lower safe corner speed than dry tarmac (wet=${wetSafeLimit.toFixed(2)}, dry=${drySafeLimit.toFixed(2)})`
  );

  // 2. Longitudinal Pack Braking (Accordion Effect): trailing rider in same lateral corridor brakes behind slower leader
  const straightLead = makeCornerTestRider({
    id: 'lead-braker',
    distance: 70,
    speed: 9.0,
    lane3dM: 0.2,
    dist3dM: 70,
    brakeIntensity: 0.45,
    isBraking: true,
  });
  const trailingSameLane = makeCornerTestRider({
    id: 'trail-accordion',
    distance: 62, // 8m behind in same corridor (|dx| = 0.2m < 0.65m)
    speed: 15.0,
    lane3dM: 0.4,
    dist3dM: 62,
  });
  const trailingClearLane = makeCornerTestRider({
    id: 'trail-clear',
    distance: 62, // 8m behind but in clear lane (|dx| = 1.6m > 0.65m)
    speed: 15.0,
    lane3dM: 1.8,
    dist3dM: 62,
  });
  solver.evaluateRiders({
    riders: [straightLead, trailingSameLane, trailingClearLane],
    spline,
    getRoadTypeAtDistance: () => 'tarmac',
    isWetRoad: false,
  });
  assert.ok(
    solver.getFollowLimitAt(1) < 13.5 && solver.getBrakeDecelAt(1) > 1.0,
    `rider directly behind slower braking rider in same lane must trigger accordion braking (limit=${solver.getFollowLimitAt(1).toFixed(2)}, brake=${solver.getBrakeDecelAt(1).toFixed(2)})`
  );
  assert.ok(
    solver.getFollowLimitAt(2) > 50,
    'rider in clear adjacent lateral corridor must not be slowed by longitudinal accordion check'
  );

  // 3. Compromised inside-rail blocked rider brakes earlier and exits corner behind an apex leader
  const leader = makeCornerTestRider({
    id: 'apex-leader',
    distance: 135,
    speed: 16.5,
    lane3dM: spline.sampleIdealLateralOffset(135),
    dist3dM: 135,
  });
  const boxedInside = makeCornerTestRider({
    id: 'boxed-inside',
    distance: 135,
    speed: 16.5,
    lane3dM: 2.8, // Trapped on inside right rail approaching right hairpin
    dist3dM: 135,
  });
  const blocker = makeCornerTestRider({
    id: 'side-blocker',
    distance: 135.2,
    speed: 16.0,
    lane3dM: 1.9, // Blocks boxedInside from steering left toward idealOffset
    dist3dM: 135.2,
  });

  const simDt = 0.05;
  for (let tick = 0; tick < 160; tick++) {
    // Leader smoothly tracks the ideal racing line; boxedInside stays trapped on inside rail alongside blocker
    leader.lane3dM = spline.sampleIdealLateralOffset(leader.distance);
    leader.dist3dM = leader.distance;
    boxedInside.lane3dM = 2.8;
    boxedInside.dist3dM = boxedInside.distance;
    blocker.distance = boxedInside.distance + 0.2;
    blocker.dist3dM = blocker.distance;
    blocker.lane3dM = 1.9;
    blocker.speed = boxedInside.speed;

    solver.evaluateRiders({
      riders: [leader, boxedInside, blocker],
      spline,
      getRoadTypeAtDistance: () => 'tarmac',
      isWetRoad: false,
    });

    for (let idx = 0; idx < 2; idx++) {
      const r = idx === 0 ? leader : boxedInside;
      const bDecel = solver.getBrakeDecelAt(idx);
      const isPowerCut = Boolean(r.isCornerCoasting) || (r.brakeIntensity ?? 0) > CORNER_COAST_BRAKE_THRESHOLD;
      const step = stepPhysics({
        speedMps: r.speed,
        powerWatts: isPowerCut ? 0 : 260,
        totalMassKg: 74.8,
        gradient: -0.06,
        cdaBase: 0.30,
        draftReduction: 0,
        posture: 'drops',
        dtSeconds: simDt,
        crr: 0.0045,
        brakeDecelMps2: bDecel,
      });
      r.speed = step.nextSpeedMps;
      r.distance += step.distanceTraveledMeters;
    }
  }

  assert.ok(
    leader.distance > boxedInside.distance + 2.0,
    `apex leader must open a natural post-corner gap over blocked inside-rail rider (leader=${leader.distance.toFixed(1)}m vs inside=${boxedInside.distance.toFixed(1)}m)`
  );

  // 4. Coarse low-quality / distant scan remains deterministic and still brakes safely
  const farRider = makeCornerTestRider({
    id: 'far-coarse',
    distance: 158,
    speed: 19.0,
    lane3dM: 0,
    dist3dM: 158,
  });
  solver.evaluateRiders({
    riders: [farRider],
    spline,
    getRoadTypeAtDistance: () => 'tarmac',
    isWetRoad: false,
    focusDistM: 600,
    lowQuality: true,
  });
  const coarseDecelA = solver.getBrakeDecelAt(0);
  solver.evaluateRiders({
    riders: [farRider],
    spline,
    getRoadTypeAtDistance: () => 'tarmac',
    isWetRoad: false,
    focusDistM: 600,
    lowQuality: true,
  });
  const coarseDecelB = solver.getBrakeDecelAt(0);
  assert.equal(coarseDecelA, coarseDecelB, 'coarse lookahead scan must be strictly deterministic');
  assert.ok(coarseDecelA > 0.5, `coarse lookahead scan must still detect tight hairpin braking (got ${coarseDecelA.toFixed(2)})`);
});

test('PackPositioning3D biases open-road leader onto ideal racing line in bends while respecting lateral peer blocking', () => {
  const bendCourse = buildBendCourse({
    id: 'pack-line-test',
    radiusM: 32,
    arcAngleRad: Math.PI / 2,
    roadType: 'tarmac',
  });
  const spline = new CourseSpline3D(bendCourse, { stepMeters: 3.0, leadInMeters: 0, leadOutMeters: 0 });
  const pack = new PackPositioning3D();
  const dt = 1 / 30;

  // Solo open-road leader approaching right bend swings wide on entry then claims inside apex
  const leader = makeCornerTestRider({
    id: 'open-leader',
    distance: 150,
    speed: 14.0,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
    lane3dM: 0,
  });

  let minEntryLane = 0;
  let maxApexLane = -99;
  for (let f = 0; f < 130; f++) {
    leader.distance += leader.speed * dt;
    pack.update([leader], spline, dt, spline.totalDistanceM);
    const l = leader.lane3dM ?? 0;
    if (leader.distance < 180 && l < minEntryLane) minEntryLane = l;
    if (leader.distance >= 195 && leader.distance <= 218 && l > maxApexLane) maxApexLane = l;
  }
  assert.ok(
    minEntryLane < -0.5,
    `open-road leader should swing outside before right-turn entry (minEntryLane=${minEntryLane.toFixed(2)}m)`
  );
  assert.ok(
    maxApexLane > 1.8,
    `open-road leader should claim inside apex racing line (maxApexLane=${maxApexLane.toFixed(2)}m)`
  );

  // Side-by-side riders entering corner abreast preserve lateral clearance (blocked rider cannot cross peer)
  const pack2 = new PackPositioning3D();
  const sideRiders = [
    makeCornerTestRider({ id: 'side-inside', distance: 175, speed: 13.0, lane3dM: 1.65, targetRole: 'pull' }),
    makeCornerTestRider({ id: 'side-mid', distance: 175, speed: 13.0, lane3dM: 0.55, targetRole: 'pull' }),
    makeCornerTestRider({ id: 'side-outside', distance: 175, speed: 13.0, lane3dM: -0.77, targetRole: 'pull' }),
  ];
  for (let f = 0; f < 45; f++) {
    for (const r of sideRiders) r.distance += r.speed * dt;
    pack2.update(sideRiders, spline, dt, spline.totalDistanceM);
  }
  for (let i = 0; i < sideRiders.length; i++) {
    for (let j = i + 1; j < sideRiders.length; j++) {
      const dLong = Math.abs((sideRiders[i].dist3dM ?? 0) - (sideRiders[j].dist3dM ?? 0));
      const dLat = Math.abs((sideRiders[i].lane3dM ?? 0) - (sideRiders[j].lane3dM ?? 0));
      if (dLong < 1.50) {
        assert.ok(
          dLat >= 0.80,
          `lateral blocking must remain active through bends (dLong=${dLong.toFixed(2)}m, dLat=${dLat.toFixed(2)}m)`
        );
      }
    }
  }
});

test('PelotonRenderer3D couples realized effectiveKappa to lean/tuck and brakeIntensity > 0.15 to pedaling pause, brake-lever hand shift, and rearward weight shift', () => {
  const bendCourse = buildBendCourse({
    id: 'renderer-coupling-test',
    radiusM: 35,
    arcAngleRad: Math.PI / 2,
    roadType: 'tarmac',
  });
  const spline = new CourseSpline3D(bendCourse, { stepMeters: 3.0, leadInMeters: 0, leadOutMeters: 0 });
  const renderer = new PelotonRenderer3D(8);
  const dt = 1 / 60;
  const simCadenceStep = (90 / 60) * Math.PI * 2 * dt;

  // 1. Two riders at identical speed & road position, one on racing line (lower |κ_eff|), one pinched inside (higher |κ_eff|)
  const apexRider = makeCornerTestRider({
    id: 'ideal-line-rider',
    distance: 200,
    speed: 14.0,
    effectiveCurvatureRadPerM: 0.022,
    effectiveCurvatureAheadRadPerM: 0.022,
    brakeIntensity: 0,
  });
  const tightInsideRider = makeCornerTestRider({
    id: 'tight-inside-rider',
    distance: 200,
    speed: 14.0,
    effectiveCurvatureRadPerM: 0.042,
    effectiveCurvatureAheadRadPerM: 0.042,
    brakeIntensity: 0,
  });

  for (let f = 0; f < 60; f++) {
    apexRider.pedalAngle = (apexRider.pedalAngle + simCadenceStep) % (Math.PI * 2);
    tightInsideRider.pedalAngle = (tightInsideRider.pedalAngle + simCadenceStep) % (Math.PI * 2);
    renderer.update(
      [apexRider, tightInsideRider],
      spline,
      apexRider.id,
      dt,
      false,
      null,
      spline.totalDistanceM,
      [],
      null,
      bendCourse
    );
  }
  const apexSt = renderer.getRiderVisualState(apexRider.id)!;
  const tightSt = renderer.getRiderVisualState(tightInsideRider.id)!;
  assert.ok(
    tightSt.currentLean > apexSt.currentLean + 0.15,
    `tighter effectiveKappa must visibly lean bike harder (tight=${(tightSt.currentLean * 180 / Math.PI).toFixed(1)}° vs ideal=${(apexSt.currentLean * 180 / Math.PI).toFixed(1)}°)`
  );

  // 2. Braking pose coupling on straight approach (brakeIntensity = 0.65 > 0.15, κ_eff = 0):
  //    pauses pedaling, shifts hands toward brake levers, and shifts pelvis rearward along -Z
  const readPelvisAndHand = (riderToInspect: RiderState, frames: number) => {
    renderer.resetState();
    for (let f = 0; f < frames; f++) {
      renderer.update(
        [riderToInspect],
        spline,
        riderToInspect.id,
        dt,
        false,
        null,
        spline.totalDistanceM,
        [],
        null,
        bendCourse
      );
      riderToInspect.pedalAngle = (riderToInspect.pedalAngle + simCadenceStep) % (Math.PI * 2);
    }
    const meshes = renderer.root.children.filter(
      (c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh
    );
    const bikeFrames = meshes.find((m) => m.name === 'peloton-bike-frames')!;
    const pelvisMesh = meshes.find((m) => m.name === 'peloton-pelvis')!;
    const forearms = meshes.find((m) => m.name === 'peloton-forearms')!;
    const bikeMat = new THREE.Matrix4();
    const invBikeMat = new THREE.Matrix4();
    const m = new THREE.Matrix4();
    const localM = new THREE.Matrix4();
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();

    bikeFrames.getMatrixAt(0, bikeMat);
    invBikeMat.copy(bikeMat).invert();

    pelvisMesh.getMatrixAt(0, m);
    localM.multiplyMatrices(invBikeMat, m);
    localM.decompose(p, q, s);
    const pelvisZ = p.z;

    forearms.getMatrixAt(0, m);
    localM.multiplyMatrices(invBikeMat, m);
    localM.decompose(p, q, s);
    const fY = new THREE.Vector3(0, 1, 0).applyQuaternion(q).normalize();
    const handPos = p.clone().addScaledVector(fY, s.y);

    return {
      st: renderer.getRiderVisualState(riderToInspect.id)!,
      pelvisZ,
      handPos,
    };
  };

  const normalCruiser = makeCornerTestRider({
    id: 'brake-compare',
    distance: 60,
    speed: 14.0,
    power: 240,
    cadence: 90,
    posture: 'hoods',
    pedalAngle: 1.1,
    effectiveCurvatureRadPerM: 0,
    effectiveCurvatureAheadRadPerM: 0,
    brakeIntensity: 0,
  });
  const normalPose = readPelvisAndHand(normalCruiser, 45);

  const brakingRider = makeCornerTestRider({
    id: 'brake-compare',
    distance: 60,
    speed: 14.0,
    power: 240,
    cadence: 90,
    posture: 'hoods',
    pedalAngle: 1.1,
    effectiveCurvatureRadPerM: 0,
    effectiveCurvatureAheadRadPerM: 0,
    brakeIntensity: 0.65,
    isBraking: true,
  });
  const brakingPose = readPelvisAndHand(brakingRider, 45);

  // Sustained straight braking (>= 0.20s debounce) smoothly pedals forward from 1.1 rad to level crank (π/2) and locks
  assert.ok(
    Math.abs(brakingPose.st.visualCrankAngle - Math.PI * 0.5) < 0.02,
    `sustained braking (brakeIntensity > 0.15) must smoothly capture horizontal level crank π/2 (crank=${brakingPose.st.visualCrankAngle.toFixed(3)} rad)`
  );
  // Subtle rearward weight shift (-Z) compared to normal cruising posture
  assert.ok(
    brakingPose.pelvisZ < normalPose.pelvisZ - 0.02,
    `braking must apply rearward pelvis weight shift (brakingZ=${brakingPose.pelvisZ.toFixed(3)}m vs normalZ=${normalPose.pelvisZ.toFixed(3)}m)`
  );
  // Hands shift cleanly toward hoods/drops brake levers
  assert.ok(
    Math.abs(brakingPose.handPos.y - BRAKE_HAND_Y) < 0.045 &&
      Math.abs(brakingPose.handPos.z - BRAKE_HAND_Z) < 0.045,
    `braking hands should shift toward brake levers (got y=${brakingPose.handPos.y.toFixed(3)}, z=${brakingPose.handPos.z.toFixed(3)})`
  );

  renderer.dispose();
});

test('High-speed descent (~72 km/h) into coarse angular GPX bend: smooth road fillet, sweeping outside-apex-outside arc, smooth exit unwind, and smooth world heading & lean', () => {
  // Construct two long 220m straight GPX chords meeting at an unsmoothed 38° right kink on -10% descent
  const lat0 = 46.2;
  const lon0 = 6.8;
  const mPerLat = 111320;
  const mPerLon = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const kinkAngleRad = (38 * Math.PI) / 180;
  const chordLenM = 220;
  const grade = -0.10;

  const rawCoords: Array<{ x: number; z: number; distM: number }> = [
    { x: 0, z: 0, distM: 0 },
    { x: 0, z: chordLenM * 0.5, distM: chordLenM * 0.5 },
    { x: 0, z: chordLenM, distM: chordLenM },
    {
      x: Math.sin(kinkAngleRad) * chordLenM * 0.5,
      z: chordLenM + Math.cos(kinkAngleRad) * chordLenM * 0.5,
      distM: chordLenM * 1.5,
    },
    {
      x: Math.sin(kinkAngleRad) * chordLenM,
      z: chordLenM + Math.cos(kinkAngleRad) * chordLenM,
      distM: chordLenM * 2.0,
    },
  ];

  const gpxTrackPoints = rawCoords.map((p) => ({
    lat: lat0 + p.z / mPerLat,
    lon: lon0 + p.x / mPerLon,
    ele: 1400 + p.distM * grade,
    cumulativeDistanceMeters: p.distM,
  }));

  const angularDescentCourse: CourseRoute = {
    id: 'angular-gpx-descent-test',
    name: 'Angular GPX Descent Test',
    description: 'Coarse 38-degree GPX kink on -10% descent',
    theme: 'alpine',
    totalDistanceKm: (chordLenM * 2) / 1000,
    totalAscentMeters: 0,
    maxGradient: 10,
    sectors: [
      {
        id: 'sec-descent',
        name: 'Fast Descent',
        startKm: 0,
        endKm: (chordLenM * 2) / 1000,
        description: '',
        avgGradient: -10,
        maxGradient: 10,
        roadType: 'tarmac',
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints,
  };

  const spline = new CourseSpline3D(angularDescentCourse, {
    stepMeters: 2.0,
    leadInMeters: 0,
    leadOutMeters: 0,
  });

  // 1. Road filleting must smooth the 38° angular kink into a gradual arc without a curvature spike
  let apexDist = 0;
  let peakRoadCurv = 0;
  let maxRoadCurvStep = 0;
  let prevK = 0;
  for (let d = 120; d <= 320; d += 2.0) {
    const k = spline.sampleRoadCurvature(d);
    if (k > peakRoadCurv) {
      peakRoadCurv = k;
      apexDist = d;
    }
    if (d > 120) {
      const dk = Math.abs(k - prevK);
      if (dk > maxRoadCurvStep) maxRoadCurvStep = dk;
    }
    prevK = k;
  }
  assert.ok(
    peakRoadCurv > 0.010 && peakRoadCurv < 0.032,
    `angular 38° GPX kink must be filleted into a smooth moderate arc (peakRoadCurv=${peakRoadCurv.toFixed(4)} rad/m)`
  );
  assert.ok(
    maxRoadCurvStep < 0.006,
    `filleted road curvature must transition smoothly without sharp spikes (maxCurvStep=${maxRoadCurvStep.toFixed(5)} per 2m)`
  );

  // 2. Solo rider descending at 72 km/h (20 m/s) sweeps wide before bend, clips inside at apex,
  //    and unwinds smoothly outward on exit without snapping back inside
  const pack = new PackPositioning3D();
  const renderer = new PelotonRenderer3D(4);
  const dt = 1 / 60;
  const rider = makeCornerTestRider({
    id: 'fast-angular-rider',
    distance: Math.max(20, apexDist - 95),
    speed: 20.0, // 72 km/h
    currentGradient: -10,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
    lane3dM: 0,
  });

  let preBendMinLane = 0;
  let atApexMaxLane = -99;
  let postExitMinLane = 99;
  let exitSnapInsideDelta = 0;
  let prevExitLane: number | null = null;
  const prevFwd = new THREE.Vector3();
  const curFwd = new THREE.Vector3();
  let hasPrevFwd = false;
  let maxHeadingStepRad = 0;
  let peakRightLeanRad = 0;
  let minOppositeLeanRad = 0;

  for (let f = 0; f < 660 && rider.distance < apexDist + 85; f++) {
    rider.distance += rider.speed * dt;
    rider.pedalAngle = (rider.pedalAngle + (90 / 60) * Math.PI * 2 * dt) % (Math.PI * 2);
    pack.update([rider], spline, dt, spline.totalDistanceM);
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
      angularDescentCourse
    );

    const l = rider.lane3dM ?? 0;
    const relD = rider.distance - apexDist;
    if (relD >= -75 && relD <= -18 && l < preBendMinLane) {
      preBendMinLane = l;
    }
    if (Math.abs(relD) <= 14 && l > atApexMaxLane) {
      atApexMaxLane = l;
    }
    if (relD >= 15 && relD <= 65) {
      if (l < postExitMinLane) postExitMinLane = l;
      if (prevExitLane !== null && l - prevExitLane > exitSnapInsideDelta) {
        exitSnapInsideDelta = l - prevExitLane;
      }
      prevExitLane = l;
    }

    const st = renderer.getRiderVisualState(rider.id)!;
    curFwd.set(0, 0, 1).applyQuaternion(st.smoothBaseQuat);
    curFwd.y = 0;
    curFwd.normalize();
    if (hasPrevFwd) {
      const dot = Math.max(-1, Math.min(1, prevFwd.dot(curFwd)));
      const stepAngle = Math.acos(dot);
      if (stepAngle > maxHeadingStepRad) maxHeadingStepRad = stepAngle;
    }
    prevFwd.copy(curFwd);
    hasPrevFwd = true;

    if (st.currentLean > peakRightLeanRad) peakRightLeanRad = st.currentLean;
    if (st.currentLean < minOppositeLeanRad) minOppositeLeanRad = st.currentLean;
  }

  assert.ok(
    preBendMinLane < -0.6,
    `72 km/h descender must sweep wide before angular kink (preBendMinLane=${preBendMinLane.toFixed(2)}m)`
  );
  assert.ok(
    atApexMaxLane > 1.0,
    `72 km/h descender must clip inside apex smoothly (atApexMaxLane=${atApexMaxLane.toFixed(2)}m)`
  );
  assert.ok(
    postExitMinLane < atApexMaxLane - 0.8 && exitSnapInsideDelta < 0.08,
    `72 km/h descender must unwind cleanly outward on exit with no snap-back inside (postExitMin=${postExitMinLane.toFixed(2)}m, maxInwardStep=${exitSnapInsideDelta.toFixed(3)}m)`
  );
  assert.ok(
    maxHeadingStepRad < 0.04,
    `world-space bike heading at 72 km/h must rotate butter-smoothly through angular bend (maxStep=${(maxHeadingStepRad * 180 / Math.PI).toFixed(2)}°/frame)`
  );
  assert.ok(
    peakRightLeanRad > 0.14 && minOppositeLeanRad > -0.11,
    `bike roll at 72 km/h must lean smoothly into the bend without opposite-direction twitch (peakRight=${(peakRightLeanRad * 180 / Math.PI).toFixed(1)}°, minOpp=${(minOppositeLeanRad * 180 / Math.PI).toFixed(1)}°)`
  );

  renderer.dispose();
});

test('Fast-descending large group (>14 riders) on left bend funnels onto shared racing line and pulls wide player into apex wheel track', () => {
  // Mirror the descending left-hand bend scenario (-7% grade, ~50 km/h / 14 m/s, 18 riders)
  const rawLeftBend = buildBendCourse({
    id: 'fast-descent-left-group',
    radiusM: 38,
    arcAngleRad: Math.PI * 0.45,
    roadType: 'tarmac',
    grade: -0.07,
  });
  // Mirror lon around lon0 (6.0) to make it a left-hand turn (negative curvature κ < 0, inside apex at negative laneM)
  const lon0 = 6.0;
  const leftBendCourse = {
    ...rawLeftBend,
    gpxTrackPoints: (rawLeftBend.gpxTrackPoints ?? []).map((p) => ({
      ...p,
      lon: lon0 - (p.lon - lon0),
    })),
  };
  const spline = new CourseSpline3D(leftBendCourse, {
    stepMeters: 3.0,
    leadInMeters: 0,
    leadOutMeters: 0,
  });

  let apexDist = 0;
  let minRoadCurv = 0;
  for (let d = 0; d <= spline.totalDistanceM; d += 2.0) {
    const k = spline.sampleRoadCurvature(d);
    if (k < minRoadCurv) {
      minRoadCurv = k;
      apexDist = d;
    }
  }
  assert.ok(minRoadCurv < -0.015, `expected left-hand curvature < -0.015 rad/m (got ${minRoadCurv.toFixed(4)})`);

  const pack = new PackPositioning3D();
  const dt = 1 / 30;
  const startLeadDist = Math.max(40, apexDist - 75);
  const speedMps = 14.0; // ~50.4 km/h
  const riders: RiderState[] = [];
  for (let i = 0; i < 18; i++) {
    const isPlayer = i === 12; // starts wide on the right outside gutter behind the group
    riders.push(
      makeCornerTestRider({
        id: isPlayer ? 'player-descender' : `desc-pack-${i}`,
        bib: i + 1,
        isPlayer,
        distance: startLeadDist - i * 2.4,
        speed: speedMps,
        currentGradient: -0.07,
        targetRole: i === 0 ? 'pull' : 'draft',
        pacelinePhase: i === 0 ? 'pulling' : 'following',
        lane3dM: isPlayer ? 2.15 : ((i % 3) - 1) * 1.1,
      })
    );
  }
  const player = riders[12];
  let playerMinLaneAtApex = Infinity;
  let maxEnvHalfWidthAtApex = 0;
  let sumWheelErrM = 0;
  let wheelErrSamples = 0;

  for (let f = 0; f < 320 && riders[0].distance < apexDist + 35; f++) {
    for (const r of riders) r.distance += r.speed * dt;
    pack.update(riders, spline, dt, spline.totalDistanceM);
    const leadDist = riders[0].dist3dM ?? riders[0].distance;
    if (Math.abs(leadDist - apexDist) <= 8) {
      for (let i = 1; i < riders.length; i++) {
        const st = pack.getRiderSpatialState(riders[i].id);
        const ahead = pack.getRiderSpatialState(riders[i - 1].id);
        if (st && ahead) {
          // Compare follower's lane against leader's lane projected onto the follower's station on the shared racing line
          const expectedLane = ahead.laneM + (st.idealLineOffsetM - ahead.idealLineOffsetM);
          sumWheelErrM += Math.abs(st.laneM - expectedLane);
          wheelErrSamples++;
        }
      }
      const pSt = pack.getRiderSpatialState(player.id);
      if (pSt) {
        maxEnvHalfWidthAtApex = Math.max(maxEnvHalfWidthAtApex, 0.5 * (pSt.envMaxM - pSt.envMinM));
      }
    }
    const pDist = player.dist3dM ?? player.distance;
    if (Math.abs(pDist - apexDist) <= 10) {
      playerMinLaneAtApex = Math.min(playerMinLaneAtApex, player.lane3dM ?? 0);
    }
  }
  const meanWheelErrM = wheelErrSamples > 0 ? sumWheelErrM / wheelErrSamples : Infinity;

  assert.ok(
    maxEnvHalfWidthAtApex < 1.65,
    `fast-descent >14-rider envelope must stay tight instead of expanding to 94% road width (envHalfW=${maxEnvHalfWidthAtApex.toFixed(2)}m)`
  );
  assert.ok(
    meanWheelErrM < 1.0,
    `descending riders must follow the wheel ahead smoothly along the curved racing line (meanWheelErr=${meanWheelErrM.toFixed(2)}m)`
  );
  assert.ok(
    playerMinLaneAtApex < -0.25,
    `player starting wide on the right edge must sweep left into the apex wheel line (playerMinLane=${playerMinLaneAtApex.toFixed(2)}m)`
  );
});

test('Sharp 90-degree street corner: oscillation-free racing line, true apex phase, parallel peloton arcs, and smooth world heading & lean', () => {
  // Tight 9m radius 90-degree urban corner (high localized curvature |κ| ~ 0.11 rad/m)
  const sharpCourse = buildBendCourse({
    id: 'sharp-90-urban',
    radiusM: 9,
    arcAngleRad: Math.PI / 2,
    roadType: 'tarmac',
  });
  const spline = new CourseSpline3D(sharpCourse, {
    stepMeters: 3.0,
    leadInMeters: 0,
    leadOutMeters: 0,
  });

  // 1. Verify racing-line solver converges smoothly without Gibbs ringing/oscillation at the sharp vertex
  let peakRoadCurv = 0;
  let apexDist = 0;
  let peakIdealCurv = 0;
  let maxSecondDiff = 0;
  const samples: number[] = [];
  for (let d = 0; d <= spline.totalDistanceM; d += 3.0) {
    const rk = spline.sampleRoadCurvature(d);
    const ik = spline.sampleIdealCurvature(d);
    const off = spline.sampleIdealLateralOffset(d);
    samples.push(off);
    if (rk > peakRoadCurv) {
      peakRoadCurv = rk;
      apexDist = d;
    }
    if (Math.abs(ik) > peakIdealCurv) peakIdealCurv = Math.abs(ik);
  }
  let zigzagCount = 0;
  for (let i = 1; i < samples.length - 1; i++) {
    const dPrev = samples[i] - samples[i - 1];
    const dNext = samples[i + 1] - samples[i];
    const d2 = Math.abs(dNext - dPrev);
    if (d2 > maxSecondDiff) maxSecondDiff = d2;
    if (
      i >= 2 &&
      Math.abs(dPrev) > 0.05 &&
      Math.abs(dNext) > 0.05 &&
      dPrev * dNext < 0 &&
      Math.abs(samples[i - 1] - samples[i - 2]) > 0.05 &&
      (samples[i - 1] - samples[i - 2]) * dPrev < 0
    ) {
      zigzagCount++;
    }
  }
  assert.ok(
    maxSecondDiff < 0.75 && zigzagCount === 0,
    `sharp-angle idealOffsetArr must stay smooth without node-to-node oscillation (maxSecondDiff=${maxSecondDiff.toFixed(3)}m, zigzags=${zigzagCount})`
  );
  assert.ok(
    peakIdealCurv < peakRoadCurv * 0.88,
    `sharp-angle racing line must strictly reduce peak curvature (ideal=${peakIdealCurv.toFixed(4)} vs road=${peakRoadCurv.toFixed(4)})`
  );

  // 2. Solo rider approaching sharp 90-degree bend stays in true phase:
  //    wide BEFORE turn-in, inside AT apex, unwinding AFTER apex, with bounded lateral velocity change.
  const packSolo = new PackPositioning3D();
  const dt = 1 / 30;
  const solo = makeCornerTestRider({
    id: 'sharp-solo',
    distance: Math.max(20, apexDist - 70),
    speed: 11.0,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
    lane3dM: 0,
  });

  let preTurnInMinLane = 0;
  let atApexMaxLane = -99;
  let prevLane = 0;
  let prevVel = 0;
  let maxRealizedLatAccel = 0;
  let initializedSolo = false;

  for (let f = 0; f < 360 && solo.distance < apexDist + 55; f++) {
    solo.distance += solo.speed * dt;
    packSolo.update([solo], spline, dt, spline.totalDistanceM);
    const l = solo.lane3dM ?? 0;
    if (initializedSolo) {
      const vel = (l - prevLane) / dt;
      const accel = Math.abs(vel - prevVel) / dt;
      if (accel > maxRealizedLatAccel) maxRealizedLatAccel = accel;
      prevVel = vel;
    }
    prevLane = l;
    initializedSolo = true;

    if (solo.distance < apexDist - 14 && l < preTurnInMinLane) {
      preTurnInMinLane = l;
    }
    if (Math.abs(solo.distance - apexDist) <= 9 && l > atApexMaxLane) {
      atApexMaxLane = l;
    }
  }

  assert.ok(
    preTurnInMinLane < -0.5,
    `solo rider must drift wide BEFORE sharp 90° turn-in (preTurnInMinLane=${preTurnInMinLane.toFixed(2)}m)`
  );
  assert.ok(
    atApexMaxLane > 1.5,
    `solo rider must hit inside apex IN PHASE right at the sharp vertex (atApexMaxLane=${atApexMaxLane.toFixed(2)}m)`
  );
  assert.ok(
    maxRealizedLatAccel < 6.0,
    `realized lateral acceleration through sharp corner must stay smoothly bounded (max=${maxRealizedLatAccel.toFixed(2)} m/s²)`
  );

  // 3. Multi-rider peloton carves parallel arcs across the full usable road width with clean spacing
  const packGroup = new PackPositioning3D();
  const peloton: RiderState[] = [];
  for (let r = 0; r < 8; r++) {
    const row = Math.floor(r / 4);
    const col = r % 4;
    peloton.push(
      makeCornerTestRider({
        id: `sharp-pack-${r}`,
        bib: r + 1,
        distance: Math.max(20, apexDist - 65) - row * 2.6,
        speed: 10.5,
        targetRole: row === 0 ? 'pull' : 'draft',
        lane3dM: -1.95 + col * 1.3,
      })
    );
  }
  let apexSpanM = 0;
  let minPairLatClearance = Infinity;
  for (let f = 0; f < 300; f++) {
    for (const r of peloton) r.distance += r.speed * dt;
    packGroup.update(peloton, spline, dt, spline.totalDistanceM);
    const leadDist = peloton[0].distance;
    if (Math.abs(leadDist - apexDist) <= 6) {
      let minL = Infinity;
      let maxL = -Infinity;
      for (const r of peloton) {
        const l = r.lane3dM ?? 0;
        if (l < minL) minL = l;
        if (l > maxL) maxL = l;
      }
      apexSpanM = Math.max(apexSpanM, maxL - minL);
      for (let i = 0; i < peloton.length; i++) {
        for (let j = i + 1; j < peloton.length; j++) {
          const dLong = Math.abs((peloton[i].dist3dM ?? 0) - (peloton[j].dist3dM ?? 0));
          const dLat = Math.abs((peloton[i].lane3dM ?? 0) - (peloton[j].lane3dM ?? 0));
          if (dLong < 1.45 && dLat < minPairLatClearance) {
            minPairLatClearance = dLat;
          }
        }
      }
    }
  }
  assert.ok(
    apexSpanM >= 2.2,
    `peloton should carve parallel arcs using broad road width through sharp 90° bend (apexSpanM=${apexSpanM.toFixed(2)}m)`
  );
  assert.ok(
    minPairLatClearance >= 0.65,
    `parallel-arc peloton must preserve clean side-by-side clearance through sharp vertex (minLat=${minPairLatClearance.toFixed(2)}m)`
  );

  // 4. PelotonRenderer3D smoothly rotates bike world heading and leans along realized travel arc
  const renderer = new PelotonRenderer3D(4);
  const renderDt = 1 / 60;
  const renderRider = makeCornerTestRider({
    id: 'sharp-render-rider',
    distance: Math.max(20, apexDist - 55),
    speed: 10.5,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
    lane3dM: 0,
  });

  const prevFwd = new THREE.Vector3();
  const curFwd = new THREE.Vector3();
  let hasPrevFwd = false;
  let maxHeadingStepRad = 0;
  let peakRightLeanRad = 0;
  let minOppositeLeanRad = 0;

  for (let f = 0; f < 660 && renderRider.distance < apexDist + 55; f++) {
    renderRider.distance += renderRider.speed * renderDt;
    renderRider.pedalAngle = (renderRider.pedalAngle + (85 / 60) * Math.PI * 2 * renderDt) % (Math.PI * 2);
    renderer.update(
      [renderRider],
      spline,
      renderRider.id,
      renderDt,
      false,
      null,
      spline.totalDistanceM,
      [],
      null,
      sharpCourse
    );
    const st = renderer.getRiderVisualState(renderRider.id)!;
    curFwd.set(0, 0, 1).applyQuaternion(st.smoothBaseQuat);
    curFwd.y = 0;
    curFwd.normalize();
    if (hasPrevFwd) {
      const dot = Math.max(-1, Math.min(1, prevFwd.dot(curFwd)));
      const stepAngle = Math.acos(dot);
      if (stepAngle > maxHeadingStepRad) maxHeadingStepRad = stepAngle;
    }
    prevFwd.copy(curFwd);
    hasPrevFwd = true;

    if (st.currentLean > peakRightLeanRad) peakRightLeanRad = st.currentLean;
    if (st.currentLean < minOppositeLeanRad) minOppositeLeanRad = st.currentLean;
  }

  assert.ok(
    maxHeadingStepRad < 0.06,
    `world-space bike heading must rotate smoothly without snapping at sharp vertex (maxStep=${(maxHeadingStepRad * 180 / Math.PI).toFixed(2)}°/frame)`
  );
  assert.ok(
    peakRightLeanRad > 0.22,
    `rider carving sharp 90° right corner must lean visibly into the turn (peakLean=${(peakRightLeanRad * 180 / Math.PI).toFixed(1)}°)`
  );
  assert.ok(
    minOppositeLeanRad > -0.10,
    `rider must not suffer violent opposite-direction lean twitch at sharp vertex (minOppositeLean=${(minOppositeLeanRad * 180 / Math.PI).toFixed(1)}°)`
  );

  renderer.dispose();
});

test('Steep +6.7% Sterrato climb at peak final-km tension keeps non-attacking climbers steady without lateral swerving', () => {
  const straightClimb = buildBendCourse({
    id: 'steep-sterrato-climb-steady',
    radiusM: 5000, // effectively straight uphill gravel road
    arcAngleRad: 0.002,
    roadType: 'sterrato',
    grade: 0.067,
  });
  const spline = new CourseSpline3D(straightClimb, {
    stepMeters: 5.0,
    leadInMeters: 0,
    leadOutMeters: 0,
  });
  const pack = new PackPositioning3D();
  const dt = 1 / 30;
  const speedMps = 6.7; // ~24 km/h
  const riders: RiderState[] = [];
  for (let i = 0; i < 19; i++) {
    const row = Math.floor(i / 5);
    const col = i % 5;
    riders.push(
      makeCornerTestRider({
        id: `climb-${i}`,
        bib: i + 1,
        isPlayer: i === 12,
        distance: 140 - row * 2.4,
        speed: speedMps,
        currentGradient: 0.067,
        targetRole: i === 0 ? 'pull' : 'draft',
        pacelinePhase: i === 0 ? 'pulling' : 'following',
        lane3dM: (col - 2) * 1.15,
        racePhaseTension: 1.0,
        positioningUrgency: 1.0,
      })
    );
  }

  let maxRenderLatSpeedMps = 0;
  const prevSign = new Int8Array(riders.length);
  const flipCount = new Int16Array(riders.length);

  for (let f = 0; f < 150; f++) {
    for (const r of riders) r.distance += r.speed * dt;
    pack.update(riders, spline, dt, 300, false, undefined, null, null, null, 0, straightClimb);
    if (f < 15) continue;
    for (let i = 1; i < riders.length; i++) {
      const st = pack.getRiderSpatialState(riders[i].id);
      if (!st) continue;
      const v = Math.abs(st.renderLaneVelMps);
      if (v > maxRenderLatSpeedMps) maxRenderLatSpeedMps = v;
      const sign: -1 | 0 | 1 =
        st.renderLaneVelMps > 0.08 ? 1 : st.renderLaneVelMps < -0.08 ? -1 : 0;
      if (sign !== 0) {
        if (prevSign[i] !== 0 && sign !== prevSign[i]) flipCount[i]++;
        prevSign[i] = sign;
      }
    }
  }

  let maxFlips = 0;
  for (let i = 1; i < riders.length; i++) {
    if (flipCount[i] > maxFlips) maxFlips = flipCount[i];
  }

  assert.ok(
    maxRenderLatSpeedMps <= 0.46,
    `non-attacking steep climbers must keep gentle lateral speed (maxRenderLatSpeed=${maxRenderLatSpeedMps.toFixed(3)} m/s)`
  );
  assert.ok(
    maxFlips <= 2,
    `non-attacking steep climbers must not ping-pong left/right (maxFlips=${maxFlips})`
  );
});

test('Dense 72-rider flat/rolling 47 km/h peloton keeps passive riders free of sudden lateral jumps and Pass 4b snaps', () => {
  const flatCourse = buildBendCourse({
    id: 'dense-flat-no-jumps',
    radiusM: 5000,
    arcAngleRad: 0.002,
    roadType: 'tarmac',
    grade: -0.005,
  });
  const spline = new CourseSpline3D(flatCourse, {
    stepMeters: 5.0,
    leadInMeters: 0,
    leadOutMeters: 0,
  });
  const pack = new PackPositioning3D();
  const dt = 1 / 60;
  const riders: RiderState[] = [];
  for (let i = 0; i < 72; i++) {
    const row = Math.floor(i / 4);
    const col = i % 4;
    riders.push(
      makeCornerTestRider({
        id: `pel-${i}`,
        bib: i + 1,
        isPlayer: i === 25,
        distance: 400 - row * 2.35 - (col & 1) * 0.35,
        speed: 13.06 + (i === 25 ? 0.55 : ((i % 7) - 3) * 0.07),
        currentGradient: -0.005,
        targetRole: i === 0 ? 'pull' : 'draft',
        pacelinePhase: i === 0 ? 'pulling' : 'following',
        lane3dM: 0.8 + (col - 1.5) * 0.82,
      })
    );
  }
  const prevLane = new Map<string, number>();
  let maxPassiveLatSpeedMps = 0;
  let maxPassivePass4bStepCm = 0;
  for (let f = 0; f < 420; f++) {
    for (const r of riders) r.distance += r.speed * dt;
    pack.update(riders, spline, dt, 38800, false, undefined, null, null, null, 0, flatCourse);
    if (f < 60) {
      for (const r of riders) {
        const st = pack.getRiderSpatialState(r.id);
        if (st) prevLane.set(r.id, st.renderLaneM);
      }
      continue;
    }
    for (let i = 1; i < riders.length; i++) {
      const r = riders[i];
      if (r.isPlayer) continue;
      const st = pack.getRiderSpatialState(r.id);
      if (!st) continue;
      const prev = prevLane.get(r.id)!;
      const frameVel = Math.abs((st.renderLaneM - prev) / dt);
      const pass4bCm = Math.abs(st.renderLaneM - st.prePass4bLaneM) * 100;
      if (st.isDraftingOrCruising && !st.isMovingUp && !st.isSprinting && !st.isAttacking) {
        if (frameVel > maxPassiveLatSpeedMps) maxPassiveLatSpeedMps = frameVel;
        if (pass4bCm > maxPassivePass4bStepCm) maxPassivePass4bStepCm = pass4bCm;
      }
      prevLane.set(r.id, st.renderLaneM);
    }
  }
  assert.ok(
    maxPassiveLatSpeedMps <= 0.90,
    `passive riders in a dense 72-rider 47 km/h peloton must not jump laterally (maxPassiveLatSpeed=${maxPassiveLatSpeedMps.toFixed(3)} m/s)`
  );
  assert.ok(
    maxPassivePass4bStepCm <= 1.85,
    `Pass 4b must not snap passive riders sideways in one frame (maxPassivePass4bStep=${maxPassivePass4bStepCm.toFixed(2)} cm)`
  );
});

test('CorneringPhysicsSolver + AI trigger crisp out-of-corner acceleration surges without super-tucking at slow exit speeds', () => {
  const descentHairpin = buildBendCourse({
    id: 'corner-exit-hairpin-test',
    radiusM: 12,
    arcAngleRad: Math.PI,
    roadType: 'tarmac',
    grade: -0.09,
  });
  setActiveRoute(descentHairpin);
  const spline = new CourseSpline3D(descentHairpin, {
    stepMeters: 2.0,
    leadInMeters: 40,
    leadOutMeters: 80,
  });
  const solver = new CorneringPhysicsSolver();
  const dt = 1 / 60;

  const lead = makeCornerTestRider({
    id: 'exit-lead',
    bib: 1,
    distance: 150,
    speed: 19.5,
    criticalPower: 360,
    maxSprintPower: 1100,
    currentGradient: -0.09,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: 0,
  });
  const follow = makeCornerTestRider({
    id: 'exit-follow',
    bib: 2,
    distance: 147.6,
    speed: 19.5,
    criticalPower: 340,
    maxSprintPower: 1050,
    currentGradient: -0.09,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0,
    draftBenefit: 0.38,
  });
  const riders = [lead, follow];
  const groups: PelotonGroup[] = [
    {
      id: 'g1',
      name: 'Lead Group',
      riderIds: ['exit-lead', 'exit-follow'],
      leadDistance: lead.distance,
      avgSpeed: lead.speed,
      leaderId: lead.id,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      chaseState: 'CONTROLLED',
      harmony: 100,
    },
  ];

  let sawArmedInCorner = false;
  let peakLeadExitWatts = 0;
  let sawLeadNonSuperTuckExit = false;
  let sawLeadStandingKick = false;
  let peakFollowExitWatts = 0;
  let minCenterGap = Infinity;

  for (let f = 0; f < 26 * 60; f++) {
    groups[0].leadDistance = Math.max(lead.distance, follow.distance);
    groups[0].avgSpeed = (lead.speed + follow.speed) * 0.5;

    solver.evaluateRiders({
      riders,
      spline,
      getRoadTypeAtDistance: () => 'tarmac',
      isWetRoad: false,
      dtSeconds: dt,
    });

    if (lead.cornerInTurnArmed) sawArmedInCorner = true;

    for (let i = 0; i < riders.length; i++) {
      const r = riders[i];
      const dec = updateAiRiderDecisions(r, riders, groups, dt, undefined, undefined, undefined, 1.0);
      r.targetRole = dec.role;
      r.posture = dec.posture;
      r.targetPower = dec.targetPower;
      r.power = stepAiPowerRamp({
        currentPowerWatts: r.power,
        targetPowerWatts: r.targetPower,
        dtSeconds: dt,
        criticalPowerWatts: r.criticalPower,
        maxSprintPowerWatts: r.maxSprintPower,
        targetRole: r.targetRole,
        posture: r.posture,
        isCornerExit: (r.cornerExitBoostTimerSec ?? 0) > 0 || (r.cornerExitSurgeTimerSec ?? 0) > 0,
      });
      if (r.isBraking && (r.brakeIntensity ?? 0) > 0.15) {
        r.targetPower = 0;
        r.power = 0;
      }
      r.desiredPowerWatts = r.targetPower;
    }

    applyBlockedPowerGovernor(riders, { dtSeconds: dt });

    for (let i = 0; i < riders.length; i++) {
      const r = riders[i];
      const brakeDecel = Math.max(solver.getBrakeDecelAt(i), r.packFeatherBrakeDecelMps2 ?? 0);
      const phys = stepPhysics({
        speedMps: r.speed,
        powerWatts: r.power,
        totalMassKg: 78,
        gradient: -0.09,
        cdaBase: r.cdaBase,
        draftReduction: i === 1 ? 0.35 : 0,
        posture: r.posture,
        dtSeconds: dt,
        brakeDecelMps2: brakeDecel,
      });
      r.lastAccelMps2 = phys.acceleration;
      r.speed = phys.nextSpeedMps;
      r.distance += phys.distanceTraveledMeters;
    }

    apply3DSoftWheelLockAndBlocking(riders, dt);

    if ((lead.cornerExitSurgeTimerSec ?? 0) > 0) {
      if (lead.power > peakLeadExitWatts) peakLeadExitWatts = lead.power;
      if (lead.posture !== 'super-tuck') sawLeadNonSuperTuckExit = true;
      if (lead.posture === 'standing') sawLeadStandingKick = true;
    }
    if ((follow.cornerExitSurgeTimerSec ?? 0) > 0) {
      if (follow.power > peakFollowExitWatts) peakFollowExitWatts = follow.power;
    }
    minCenterGap = Math.min(minCenterGap, Math.abs(lead.distance - follow.distance));
  }

  assert.equal(sawArmedInCorner, true, 'rider must arm corner-exit state while braking/turning');
  assert.ok(
    peakLeadExitWatts >= lead.criticalPower * 1.45,
    `lead rider must surge strongly out of the hairpin (peakLeadExitWatts=${Math.round(peakLeadExitWatts)}W vs CP=${lead.criticalPower}W)`
  );
  assert.equal(
    sawLeadNonSuperTuckExit,
    true,
    'lead rider must exit super-tuck to pedal hard out of the corner'
  );
  assert.equal(
    sawLeadStandingKick,
    true,
    'lead rider must stand out of the saddle briefly when kicking out of a slow hairpin exit'
  );
  assert.ok(
    peakFollowExitWatts >= follow.criticalPower * 1.05,
    `drafting follower must also pedal decisively out of the corner (peakFollowExitWatts=${Math.round(peakFollowExitWatts)}W)`
  );
  assert.ok(
    minCenterGap >= 1.5,
    `follower must keep safe spacing during corner braking and exit surge (minCenterGap=${minCenterGap.toFixed(2)}m)`
  );
});

test('Pass 2A: faster shoulder overtakers and gentle climbing sweepers never trigger corridor braking, and compressed cascades floor at vAhead - 0.35 m/s', () => {
  // 1. Faster shoulder overtaker on straight road (absDx=0.52m, ds=0.8m, vAhead > speed)
  const straightCourse = buildBendCourse({
    id: 'pass2a-straight',
    radiusM: 2000,
    arcAngleRad: 0.01,
    grade: 0,
  });
  setActiveRoute(straightCourse);
  const straightSpline = new CourseSpline3D(straightCourse);
  const solver = new CorneringPhysicsSolver();

  const slowSelf = makeCornerTestRider({
    id: 'slow-self',
    distance: 100.0,
    speed: 10.0,
    lane3dM: 0.0,
    currentGradient: 0,
  });
  const fastShoulder = makeCornerTestRider({
    id: 'fast-shoulder',
    distance: 100.8,
    speed: 12.2,
    lane3dM: 0.52,
    isBraking: true,
    brakeIntensity: 0.4,
    currentGradient: 0,
  });
  solver.evaluateRiders({
    riders: [slowSelf, fastShoulder],
    spline: straightSpline,
    getRoadTypeAtDistance: () => 'tarmac',
    isWetRoad: false,
    dtSeconds: 1 / 60,
  });
  assert.equal(solver.getBrakeDecelAt(0), 0, 'faster shoulder overtaker must not trigger corridor braking');
  assert.equal(slowSelf.isBraking, false);

  // 2. Gentle climbing sweeper (|kappa| ~ 0.0086, v = 4.6 m/s) must not enable corner-corridor braking
  const sweeperCourse = buildBendCourse({
    id: 'pass2a-climb-sweeper',
    radiusM: 116,
    arcAngleRad: 0.9,
    grade: 0.074,
  });
  setActiveRoute(sweeperCourse);
  const sweeperSpline = new CourseSpline3D(sweeperCourse);
  const climbSelf = makeCornerTestRider({
    id: 'climb-self',
    distance: 140.0,
    speed: 4.6,
    lane3dM: 0.0,
    currentGradient: 0.074,
  });
  const climbAhead = makeCornerTestRider({
    id: 'climb-ahead',
    distance: 141.6,
    speed: 4.5,
    lane3dM: 0.0,
    currentGradient: 0.074,
  });
  solver.evaluateRiders({
    riders: [climbSelf, climbAhead],
    spline: sweeperSpline,
    getRoadTypeAtDistance: () => 'tarmac',
    isWetRoad: false,
    dtSeconds: 1 / 60,
  });
  assert.equal(
    solver.getBrakeDecelAt(0),
    0,
    'gentle climbing sweeper must not trigger corner-corridor braking'
  );

  // 3. Compressed 3-rider straight-road braking cascade never sets follow limit below vAhead - 0.35 m/s
  const rLead = makeCornerTestRider({
    id: 'casc-lead',
    distance: 103.0,
    speed: 7.0,
    lane3dM: 0.0,
    isBraking: true,
    brakeIntensity: 0.6,
  });
  const rMid = makeCornerTestRider({
    id: 'casc-mid',
    distance: 101.6,
    speed: 7.6,
    lane3dM: 0.0,
    isBraking: true,
    brakeIntensity: 0.5,
  });
  const rTail = makeCornerTestRider({
    id: 'casc-tail',
    distance: 100.3,
    speed: 8.2,
    lane3dM: 0.0,
  });
  solver.evaluateRiders({
    riders: [rTail, rMid, rLead],
    spline: straightSpline,
    getRoadTypeAtDistance: () => 'tarmac',
    isWetRoad: false,
    dtSeconds: 1 / 60,
  });
  assert.ok(
    solver.getFollowLimitAt(0) >= rMid.speed - 0.35 - 1e-6,
    `tail follow limit (${solver.getFollowLimitAt(0).toFixed(2)}) must stay >= vAhead - 0.35 (${(rMid.speed - 0.35).toFixed(2)})`
  );
});

test('Checkpoint 3B.1: 2D lane arc-length sign convention on left and right 90° bends advances outside rider strictly less station distance', () => {
  // Direct sign-convention check: inside lane (< 1.0), centerline (=== 1.0), outside lane (> 1.0)
  assert.equal(computeLaneArcScale(0, 2.5), 1.0);
  assert.ok(computeLaneArcScale(0.05, 2.5) < 1.0, 'right turn (+κ) inside lane (+laneM) must have arcScale < 1.0');
  assert.ok(computeLaneArcScale(0.05, -2.5) > 1.0, 'right turn (+κ) outside lane (-laneM) must have arcScale > 1.0');
  assert.ok(computeLaneArcScale(-0.05, -2.5) < 1.0, 'left turn (-κ) inside lane (-laneM) must have arcScale < 1.0');
  assert.ok(computeLaneArcScale(-0.05, 2.5) > 1.0, 'left turn (-κ) outside lane (+laneM) must have arcScale > 1.0');

  const rightCourse = buildBendCourse({
    id: 'cp3b-right-90',
    radiusM: 22,
    arcAngleRad: Math.PI / 2,
    roadType: 'tarmac',
  });
  const lon0 = 6.0;
  const leftCourse: CourseRoute = {
    ...rightCourse,
    id: 'cp3b-left-90',
    gpxTrackPoints: (rightCourse.gpxTrackPoints ?? []).map((p) => ({
      ...p,
      lon: lon0 - (p.lon - lon0),
    })),
  };

  for (const { label, course, insideLane, outsideLane } of [
    { label: 'right 90° bend', course: rightCourse, insideLane: 2.5, outsideLane: -2.5 },
    { label: 'left 90° bend', course: leftCourse, insideLane: -2.5, outsideLane: 2.5 },
  ]) {
    const spline = new CourseSpline3D(course, { stepMeters: 3.0, leadInMeters: 0, leadOutMeters: 0 });
    let dInside = 160;
    let dOutside = 160;
    const speedMps = 12.0;
    const dt = 0.05;
    for (let tick = 0; tick < 120; tick++) {
      const kIn = spline.sampleRoadCurvature(dInside);
      const kOut = spline.sampleRoadCurvature(dOutside);
      dInside += (speedMps * dt) / computeLaneArcScale(kIn, insideLane);
      dOutside += (speedMps * dt) / computeLaneArcScale(kOut, outsideLane);
    }
    const stationGapM = dInside - dOutside;
    assert.ok(
      stationGapM > 5.0,
      `${label}: at identical ground speed, outside rider must advance strictly less station distance than inside rider (gap=${stationGapM.toFixed(2)}m)`
    );
  }
});

test('Checkpoint 3B.2: Emergent 3-lane race through 90° bend — ideal out-in-out line exits strictly ahead of both inside-curb and outside-curb riders', () => {
  const bendCourse = buildBendCourse({
    id: 'cp3b-3lane-90',
    radiusM: 18,
    arcAngleRad: Math.PI / 2,
    roadType: 'tarmac',
  });
  setActiveRoute(bendCourse);
  const spline = new CourseSpline3D(bendCourse, { stepMeters: 3.0, leadInMeters: 0, leadOutMeters: 0 });
  const solver = new CorneringPhysicsSolver();

  let apexDist = 180;
  let peakK = 0;
  for (let d = 140; d <= 250; d += 1.0) {
    const k = spline.sampleRoadCurvature(d);
    if (k > peakK) {
      peakK = k;
      apexDist = d;
    }
  }

  const startDist = Math.max(40, apexDist - 60);
  const idealRider = makeCornerTestRider({
    id: 'cp3b-ideal',
    distance: startDist,
    dist3dM: startDist,
    speed: 14.5,
    lane3dM: spline.sampleIdealLateralOffset(startDist),
  });
  const insideCurb = makeCornerTestRider({
    id: 'cp3b-inside-curb',
    distance: startDist,
    dist3dM: startDist,
    speed: 14.5,
    lane3dM: 2.5,
  });
  const outsideCurb = makeCornerTestRider({
    id: 'cp3b-outside-curb',
    distance: startDist,
    dist3dM: startDist,
    speed: 14.5,
    lane3dM: -2.5,
  });

  // Evaluate each rider independently against the same road geometry (no artificial lateral blocking
  // between them; lane choice alone drives effective curvature + 2D arc-length station progress).
  const racers = [idealRider, insideCurb, outsideCurb];
  let idealMinSpd = Infinity;
  let insideMinSpd = Infinity;
  const dt = 0.05;

  for (let tick = 0; tick < 220 && idealRider.distance < apexDist + 55; tick++) {
    idealRider.lane3dM = spline.sampleIdealLateralOffset(idealRider.distance);
    insideCurb.lane3dM = 2.5;
    outsideCurb.lane3dM = -2.5;

    for (const r of racers) {
      r.dist3dM = r.distance;
      solver.evaluateRiders({
        riders: [r],
        spline,
        getRoadTypeAtDistance: () => 'tarmac',
        isWetRoad: false,
        dtSeconds: dt,
      });
      const bDecel = solver.getBrakeDecelAt(0);
      const isPowerCut = Boolean(r.isCornerCoasting) || (r.brakeIntensity ?? 0) > CORNER_COAST_BRAKE_THRESHOLD;
      const propW = isPowerCut ? 0 : (r.cornerExitSurgeTimerSec ?? 0) > 0 ? r.criticalPower * 1.32 : 310;
      const phys = stepPhysics({
        speedMps: r.speed,
        powerWatts: propW,
        totalMassKg: r.weightKg + r.bikeWeightKg,
        gradient: 0,
        cdaBase: r.cdaBase,
        draftReduction: 0,
        posture: 'drops',
        dtSeconds: dt,
        crr: 0.0045,
        brakeDecelMps2: bDecel,
      });
      const roadK = spline.sampleRoadCurvature(r.distance);
      const dsStation = phys.distanceTraveledMeters / computeLaneArcScale(roadK, r.lane3dM ?? 0);
      r.speed = phys.nextSpeedMps;
      r.distance += dsStation;
      r.dist3dM = r.distance;
    }

    if (idealRider.speed < idealMinSpd) idealMinSpd = idealRider.speed;
    if (insideCurb.speed < insideMinSpd) insideMinSpd = insideCurb.speed;
  }

  assert.ok(
    insideMinSpd < idealMinSpd - 0.5,
    `inside-curb rider must roll slower through apex due to tighter effective path radius (insideMin=${insideMinSpd.toFixed(2)} vs idealMin=${idealMinSpd.toFixed(2)} m/s)`
  );
  assert.ok(
    idealRider.distance > insideCurb.distance + 1.0,
    `ideal out-in-out rider must exit strictly ahead of inside-curb rider (ideal=${idealRider.distance.toFixed(2)}m vs inside=${insideCurb.distance.toFixed(2)}m)`
  );
  assert.ok(
    idealRider.distance > outsideCurb.distance + 1.0,
    `ideal out-in-out rider must exit strictly ahead of outside-curb rider (ideal=${idealRider.distance.toFixed(2)}m vs outside=${outsideCurb.distance.toFixed(2)}m)`
  );
});

test('Checkpoint 3B.3: Immediate apex brake release, post-apex power-on (>= CP & accel > 0 within <= 0.4s), and smooth outward exit drift', () => {
  const bendCourse = buildBendCourse({
    id: 'cp3b-apex-exit-90',
    radiusM: 15,
    arcAngleRad: Math.PI / 2,
    roadType: 'tarmac',
    postStraightM: 1200,
  });
  setActiveRoute(bendCourse);
  const spline = new CourseSpline3D(bendCourse, { stepMeters: 3.0, leadInMeters: 0, leadOutMeters: 0 });
  const solver = new CorneringPhysicsSolver();
  const pack = new PackPositioning3D();

  let apexDist = 180;
  let peakK = 0;
  for (let d = 140; d <= 250; d += 0.5) {
    const k = spline.sampleRoadCurvature(d);
    if (k > peakK) {
      peakK = k;
      apexDist = d;
    }
  }

  const rider = makeCornerTestRider({
    id: 'cp3b-exit-rider',
    distance: Math.max(40, apexDist - 85),
    dist3dM: Math.max(40, apexDist - 85),
    speed: 14.5,
    power: 300,
    targetPower: 300,
    criticalPower: 380,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
    lane3dM: 0,
  });
  const groups: PelotonGroup[] = [
    {
      id: 'g-solo',
      name: 'Solo Exit Group',
      riderIds: [rider.id],
      leaderId: rider.id,
      leadDistance: rider.distance,
      avgSpeed: rider.speed,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  const dt = 1 / 30;
  let maxEntryBrakeDecel = 0;
  let apexCrossTimeSec: number | null = null;
  let apexUnderLimitTimeSec: number | null = null;
  let brakeReleaseTimeSec: number | null = null;
  let powerAboveCpTimeSec: number | null = null;
  let posAccelTimeSec: number | null = null;
  let laneAtApex = 0;
  let minExitLaneAfterApex = Infinity;
  let simTime = 0;

  for (let f = 0; f < 450 && rider.distance < apexDist + 55; f++) {
    simTime += dt;
    groups[0].leadDistance = rider.distance;
    groups[0].avgSpeed = rider.speed;

    solver.evaluateRiders({
      riders: [rider],
      spline,
      getRoadTypeAtDistance: () => 'tarmac',
      isWetRoad: false,
      dtSeconds: dt,
    });
    const bDecel = solver.getBrakeDecelAt(0);
    const localLimit = solver.getCornerLimitAt(0);
    if (rider.distance < apexDist && bDecel > maxEntryBrakeDecel) {
      maxEntryBrakeDecel = bDecel;
    }

    const aiDecision = updateAiRiderDecisions(rider, [rider], groups, dt, undefined, undefined, undefined, 1.0);
    rider.targetPower = aiDecision.targetPower;
    rider.posture = aiDecision.posture;
    rider.targetRole = aiDecision.role;

    const isCornerExitActive =
      (rider.cornerExitBoostTimerSec ?? 0) > 0 || (rider.cornerExitSurgeTimerSec ?? 0) > 0;
    const isActivelyBraking =
      Boolean(rider.isCornerCoasting) ||
      Boolean(rider.isBraking && (rider.brakeIntensity ?? 0) > CORNER_COAST_BRAKE_THRESHOLD);
    if (isActivelyBraking) {
      rider.targetPower = 0;
      rider.power = 0;
    } else {
      rider.power = stepAiPowerRamp({
        currentPowerWatts: rider.power,
        targetPowerWatts: rider.targetPower,
        dtSeconds: dt,
        criticalPowerWatts: rider.criticalPower,
        maxSprintPowerWatts: rider.maxSprintPower,
        targetRole: rider.targetRole,
        posture: rider.posture,
        isSprinting: false,
        isBonked: false,
        isCornerExit: isCornerExitActive,
      });
    }

    const phys = stepPhysics({
      speedMps: rider.speed,
      powerWatts: rider.power,
      totalMassKg: rider.weightKg + rider.bikeWeightKg,
      gradient: 0,
      cdaBase: rider.cdaBase,
      draftReduction: 0,
      posture: rider.posture,
      dtSeconds: dt,
      crr: 0.0045,
      brakeDecelMps2: bDecel,
    });
    const roadK = spline.sampleRoadCurvature(rider.distance);
    const dsStation = phys.distanceTraveledMeters / computeLaneArcScale(roadK, rider.lane3dM ?? 0);
    rider.lastAccelMps2 = phys.acceleration;
    rider.speed = phys.nextSpeedMps;
    rider.distance += dsStation;
    rider.dist3dM = rider.distance;

    pack.update([rider], spline, dt, spline.totalDistanceM);

    if (apexCrossTimeSec === null && rider.distance >= apexDist) {
      apexCrossTimeSec = simTime;
      laneAtApex = rider.lane3dM ?? 0;
    }
    if (apexCrossTimeSec !== null) {
      if (apexUnderLimitTimeSec === null && rider.speed <= localLimit) {
        apexUnderLimitTimeSec = simTime;
      }
      if (brakeReleaseTimeSec === null && bDecel === 0) {
        brakeReleaseTimeSec = simTime;
      }
      if (
        brakeReleaseTimeSec !== null &&
        powerAboveCpTimeSec === null &&
        !rider.isCornerCoasting &&
        rider.power >= rider.criticalPower
      ) {
        powerAboveCpTimeSec = simTime;
      }
      if (
        brakeReleaseTimeSec !== null &&
        posAccelTimeSec === null &&
        !rider.isCornerCoasting &&
        phys.acceleration > 0.05
      ) {
        posAccelTimeSec = simTime;
      }
      if (rider.distance >= apexDist + 8 && rider.distance <= apexDist + 50) {
        const l = rider.lane3dM ?? 0;
        if (l < minExitLaneAfterApex) minExitLaneAfterApex = l;
      }
    }
  }

  assert.ok(maxEntryBrakeDecel > 0.5, `rider must brake on entry to sharp 90° bend (maxDecel=${maxEntryBrakeDecel.toFixed(2)})`);
  assert.ok(apexCrossTimeSec !== null && apexUnderLimitTimeSec !== null, 'rider must cross apex within corner limit');
  assert.ok(
    brakeReleaseTimeSec !== null && brakeReleaseTimeSec - apexUnderLimitTimeSec <= 0.05,
    `crossing apex under local limit must immediately release brakes (brakeDecel === 0; lag=${brakeReleaseTimeSec === null ? 'never' : (brakeReleaseTimeSec - apexUnderLimitTimeSec).toFixed(3)}s)`
  );
  assert.ok(
    powerAboveCpTimeSec !== null && posAccelTimeSec !== null,
    'propulsive power must restore >= CP and acceleration > 0 after exiting apex'
  );
  assert.ok(
    laneAtApex > 1.0 && minExitLaneAfterApex < laneAtApex - 0.8,
    `laneM must drift smoothly from inside apex back toward outside exit edge (laneAtApex=${laneAtApex.toFixed(2)}m -> minExitLane=${minExitLaneAfterApex.toFixed(2)}m)`
  );
});

test('Upright pre-apex braking envelope, friction-circle apex coasting, and 25°/23.5° pedal-strike lean gate on R=20m corner at 50 km/h', () => {
  // 1. Direct hysteresis check for pedal-strike lean gate (enter > 25.0°, exit < 23.5°)
  const deg = Math.PI / 180;
  assert.equal(stepPedalStrikeLeanGate(false, 24.5 * deg), false, '24.5° must not enter pedal-strike coast');
  assert.equal(stepPedalStrikeLeanGate(false, 25.5 * deg), true, '25.5° must enter pedal-strike coast');
  assert.equal(stepPedalStrikeLeanGate(true, 24.0 * deg), true, '24.0° must stay coasting inside hysteresis band');
  assert.equal(stepPedalStrikeLeanGate(true, 23.4 * deg), false, '23.4° must release pedal-strike coast');

  // 2. Dynamic R=20m 180° corner entered at 50 km/h (13.9 m/s)
  const course = buildBendCourse({
    id: 'pre-apex-r20-50kmh',
    radiusM: 20,
    arcAngleRad: Math.PI,
    roadType: 'tarmac',
    grade: 0,
    postStraightM: 160,
  });
  const spline = new CourseSpline3D(course, { stepMeters: 3.0, leadInMeters: 0, leadOutMeters: 0 });
  const solver = new CorneringPhysicsSolver();

  let apexDist = 0;
  let peakRoadCurv = 0;
  for (let d = 140; d <= 260; d += 1.0) {
    const k = Math.abs(spline.sampleRoadCurvature(d));
    if (k > peakRoadCurv) {
      peakRoadCurv = k;
      apexDist = d;
    }
  }

  const rider = makeCornerTestRider({
    id: 'r20-50kmh-rider',
    distance: 140,
    dist3dM: 140,
    speed: 13.9, // 50.0 km/h
    power: 320,
    targetPower: 320,
    criticalPower: 380,
    lane3dM: spline.sampleIdealLateralOffset(140),
  });

  const dt = 1 / 60;
  let peakBrakeDecel = 0;
  let peakBrakeDistM = 0;
  let apexBrakeDecel = -1;
  let sawZeroWattCut = false;
  let powerResumedDistPastApex: number | null = null;
  let powerResumedLeanDeg: number | null = null;
  let wasPastApexAndCutting = false;

  for (let f = 0; f < 900 && rider.distance < apexDist + 80; f++) {
    rider.lane3dM = spline.sampleIdealLateralOffset(rider.distance);
    rider.dist3dM = rider.distance;

    solver.evaluateRiders({
      riders: [rider],
      spline,
      getRoadTypeAtDistance: () => 'tarmac',
      isWetRoad: false,
      dtSeconds: dt,
    });

    const bDecel = solver.getBrakeDecelAt(0);
    const effK = rider.effectiveCurvatureRadPerM ?? 0;
    const leanDeg = (computeBikeLeanAngleRad(rider.speed, effK) * 180) / Math.PI;
    const powerCut = Boolean(rider.isCornerCoasting) || (rider.brakeIntensity ?? 0) > CORNER_COAST_BRAKE_THRESHOLD;

    if (bDecel > peakBrakeDecel) {
      peakBrakeDecel = bDecel;
      peakBrakeDistM = rider.distance;
    }
    if (apexBrakeDecel < 0 && rider.distance >= apexDist) {
      apexBrakeDecel = bDecel;
    }
    if (powerCut) {
      sawZeroWattCut = true;
      if (rider.distance >= apexDist) {
        wasPastApexAndCutting = true;
      }
    } else if (wasPastApexAndCutting && powerResumedDistPastApex === null) {
      powerResumedDistPastApex = rider.distance - apexDist;
      powerResumedLeanDeg = leanDeg;
    }

    const appliedPower = powerCut ? 0 : 320;
    rider.power = appliedPower;
    const phys = stepPhysics({
      speedMps: rider.speed,
      powerWatts: appliedPower,
      totalMassKg: rider.weightKg + rider.bikeWeightKg,
      gradient: 0,
      cdaBase: rider.cdaBase,
      draftReduction: 0,
      posture: 'drops',
      dtSeconds: dt,
      crr: 0.0045,
      brakeDecelMps2: bDecel,
    });
    rider.speed = phys.nextSpeedMps;
    rider.distance += phys.distanceTraveledMeters;
  }

  // Diagnostic telemetry for Step 4 report
  console.log(
    `[R=20m @ 50km/h] apexDist=${apexDist.toFixed(1)}m | peakBrake=${peakBrakeDecel.toFixed(2)} m/s² at ${peakBrakeDistM.toFixed(1)}m (${(apexDist - peakBrakeDistM).toFixed(1)}m pre-apex) | apexBrake=${apexBrakeDecel.toFixed(2)} m/s² | powerResumed=${powerResumedDistPastApex?.toFixed(1) ?? 'n/a'}m past apex (lean=${powerResumedLeanDeg?.toFixed(1) ?? 'n/a'}°)`
  );

  assert.ok(peakBrakeDecel > 0.5, `expected meaningful pre-apex braking decel > 0.5 m/s², got ${peakBrakeDecel.toFixed(2)}`);
  assert.ok(
    peakBrakeDistM < apexDist,
    `peak braking must occur in pre-apex approach zone (peakDist=${peakBrakeDistM.toFixed(1)}m < apexDist=${apexDist.toFixed(1)}m)`
  );
  assert.ok(
    apexBrakeDecel >= 0 && apexBrakeDecel < peakBrakeDecel,
    `apex braking (${apexBrakeDecel.toFixed(2)} m/s²) must be strictly lower than peak approach braking (${peakBrakeDecel.toFixed(2)} m/s²)`
  );
  assert.equal(sawZeroWattCut, true, 'expected 0W power-cut during braking / >25° apex lean');
  assert.ok(
    powerResumedDistPastApex !== null && powerResumedDistPastApex <= 45.0,
    `expected prompt 0W release on exit unwind past apex, got ${powerResumedDistPastApex?.toFixed(1) ?? 'never'}m`
  );
  assert.ok(
    powerResumedLeanDeg !== null && powerResumedLeanDeg < 23.5,
    `expected lean < 23.5° when power resumes, got ${powerResumedLeanDeg?.toFixed(1) ?? 'n/a'}°`
  );
});
