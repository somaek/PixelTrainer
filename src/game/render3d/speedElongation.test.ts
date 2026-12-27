import test from 'node:test';
import assert from 'node:assert/strict';
import type { CourseRoute, RiderState } from '../types.ts';
import {
  applyBlockedPowerGovernor,
  calculateGroupSplitThreshold,
  calculateTacticalWattage,
  computeRealistic3DDraft,
  partitionPelotonGroups,
} from '../drafting.ts';
import { updateAiRiderDecisions } from '../ai.ts';
import {
  PELOTON_POSITIONING_CONFIG,
  computePositioningUrgency,
  findDistanceToNextChokeM,
  findDistanceToNextKeyMomentM,
  getDynamicPelotonTargetColumns,
  getHighSpeedMoveUpCpRatio,
  getSpeedElongationFactor,
  isTenseInternalMoveUpAllowed,
} from '../pelotonPositioningConfig.ts';
import { setPlayerLaneSideExplicit } from '../playerLaneSide.ts';
import { CourseSpline3D } from './courseSpline3d.ts';
import { HARD_CORE_LAT_M, PackPositioning3D } from './packPositioning3d.ts';

function makeFlat40kmCourse(): CourseRoute {
  return {
    id: 'speed-elongation-flat-40km',
    name: 'Flat 40km Test Course',
    description: 'Flat straight tarmac for dynamic speed elongation and final-10km sprint fan-out tests',
    totalDistanceKm: 40,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 's1',
        name: 'Flat Valley',
        startKm: 0,
        endKm: 40,
        description: 'Flat tarmac',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    banners: [],
  };
}

function makeRider(overrides: Partial<RiderState> & { id: string }): RiderState {
  const cp = overrides.criticalPower ?? 360;
  return {
    name: overrides.name ?? overrides.id,
    team: overrides.team ?? 'Team A',
    country: 'BEL',
    isPlayer: false,
    raceMode: 'team',
    teamRole: 'domestique',
    riderType: 'all-rounder',
    distance: 5000,
    speed: 10.6,
    power: 240,
    targetPower: 240,
    criticalPower: cp,
    wPrimeMax: 22000,
    wPrimeBal: 22000,
    bib: overrides.bib ?? 10,
    glycogen: 100,
    weightKg: 70,
    bikeWeightKg: 7.2,
    cdaBase: 0.275,
    draftBenefit: 0,
    posture: 'hoods',
    targetRole: 'draft',
    pacelinePhase: 'following',
    hasFinished: false,
    isBonked: false,
    lane3dM: 0,
    ...overrides,
  } as RiderState;
}

function buildPeloton(startDistM: number, speedMps: number, count = 24, cols = 3): RiderState[] {
  const riders: RiderState[] = [];
  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / cols);
    const col = i % cols;
    const laneOffset = ((col / Math.max(1, cols - 1)) - 0.5) * 2.2;
    riders.push(
      makeRider({
        id: `p-${i}`,
        bib: i + 1,
        team: `Team ${i % 6}`,
        distance: startDistM - row * 2.35 - col * 0.12,
        speed: speedMps,
        power: i < 2 ? 380 : 250,
        targetPower: i < 2 ? 380 : 250,
        targetRole: i < 2 ? 'pull' : 'draft',
        pacelinePhase: i < 2 ? 'pulling' : 'following',
        lane3dM: laneOffset,
        groupPosition: i + 1,
      })
    );
  }
  return riders;
}

test('Speed Elongation 1: High-speed mid-race peloton (52 km/h) strings into a narrow cohesive ribbon with tighter aero wake than calm 38 km/h', () => {
  const course = makeFlat40kmCourse();
  const spline = new CourseSpline3D(course);
  const dt = 1 / 30;

  const calmSpeed = 38 / 3.6; // ~10.56 m/s
  const fastSpeed = 52 / 3.6; // ~14.44 m/s

  assert.equal(getSpeedElongationFactor(calmSpeed, 0), 0, 'Calm 38 km/h should have zero ribbon elongation');
  assert.ok(getSpeedElongationFactor(fastSpeed, 0) > 0.99, '52 km/h flat peloton should reach full elongation');

  // Group cohesion threshold expands smoothly at high flat speed so ribbons stay one pack
  const calmSplit = calculateGroupSplitThreshold(calmSpeed, 0);
  const fastSplit = calculateGroupSplitThreshold(fastSpeed, 0);
  assert.ok(
    fastSplit >= 16.0 && fastSplit > calmSplit + 2.0,
    `High-speed flat split threshold should expand >= 16.0m (calm=${calmSplit.toFixed(2)}m, fast=${fastSplit.toFixed(2)}m)`
  );

  // Measure calm vs fast mid-race peloton lateral spread (dist = 5000m / 40000m -> flatSprintBlend = 0)
  const measurePackWidth = (speedMps: number) => {
    const solver = new PackPositioning3D();
    const pack = buildPeloton(5000, speedMps, 24, 3);
    for (let f = 0; f < 120; f++) {
      for (const r of pack) r.distance += speedMps * dt;
      solver.update(pack, spline, dt, spline.totalDistanceM, false);
    }
    let minLane = Infinity;
    let maxLane = -Infinity;
    let envSpanSum = 0;
    let envCount = 0;
    for (let i = 2; i < pack.length; i++) {
      const p = solver.getPlacement(pack[i].id)!;
      const st = solver.getRiderSpatialState(pack[i].id)!;
      if (p.laneM < minLane) minLane = p.laneM;
      if (p.laneM > maxLane) maxLane = p.laneM;
      envSpanSum += st.envMaxM - st.envMinM;
      envCount++;
    }
    return {
      actualSpanM: maxLane - minLane,
      meanEnvSpanM: envSpanSum / Math.max(1, envCount),
    };
  };

  const calmMetrics = measurePackWidth(calmSpeed);
  const fastMetrics = measurePackWidth(fastSpeed);
  assert.ok(
    fastMetrics.meanEnvSpanM <= 1.15,
    `52 km/h mid-race ribbon envelope should tighten to 1-2 wide (meanEnvSpan=${fastMetrics.meanEnvSpanM.toFixed(2)}m)`
  );
  assert.ok(
    fastMetrics.meanEnvSpanM < calmMetrics.meanEnvSpanM * 0.45,
    `52 km/h ribbon envelope should be dramatically narrower than 38 km/h (fast=${fastMetrics.meanEnvSpanM.toFixed(2)}m vs calm=${calmMetrics.meanEnvSpanM.toFixed(2)}m)`
  );
  assert.ok(
    fastMetrics.actualSpanM < calmMetrics.actualSpanM - 0.55,
    `52 km/h realized peloton width should narrow substantially vs 38 km/h (fast=${fastMetrics.actualSpanM.toFixed(2)}m vs calm=${calmMetrics.actualSpanM.toFixed(2)}m)`
  );

  // Aero wake tightening: sitting 0.50m off-axis loses noticeably more draft relative to inline at 52 km/h vs 38 km/h
  const evalOffAxisRetention = (speedMps: number) => {
    const inlineLead = makeRider({ id: 'lead-i', distance: 5002.4, speed: speedMps, lane3dM: 0 });
    const inlineFollow = makeRider({ id: 'fol-i', distance: 5000.0, speed: speedMps, lane3dM: 0 });
    computeRealistic3DDraft([inlineLead, inlineFollow], { instant: true });

    const offLead = makeRider({ id: 'lead-o', distance: 5002.4, speed: speedMps, lane3dM: 0 });
    const offFollow = makeRider({ id: 'fol-o', distance: 5000.0, speed: speedMps, lane3dM: 0.50 });
    computeRealistic3DDraft([offLead, offFollow], { instant: true });

    return {
      inlineDraft: inlineFollow.draftBenefit,
      offAxisDraft: offFollow.draftBenefit,
      retention: offFollow.draftBenefit / Math.max(0.01, inlineFollow.draftBenefit),
    };
  };

  const calmWake = evalOffAxisRetention(calmSpeed);
  const fastWake = evalOffAxisRetention(fastSpeed);
  assert.ok(
    fastWake.retention < calmWake.retention - 0.08,
    `52 km/h wake cone should punish 0.50m off-axis riding significantly more than 38 km/h (fastRet=${fastWake.retention.toFixed(3)} vs calmRet=${calmWake.retention.toFixed(3)})`
  );
});

test('Speed Elongation 2: Flat sprint finale keeps open move-up lane past 5km and fans out wide inside final 2-3km while keeping wind penalty honest', () => {
  const course = makeFlat40kmCourse();
  const spline = new CourseSpline3D(course);
  const dt = 1 / 30;
  const speed54 = 54 / 3.6; // 15.0 m/s

  // Compare identical 54 km/h peloton mid-race (dist=5km), 5.5km out (still anchored),
  // and inside final 2km sprint finale (dist=38.2km -> 1.8km remaining)
  const measureEnvelope = (startDistM: number) => {
    const solver = new PackPositioning3D();
    const pack = buildPeloton(startDistM, speed54, 24, 4);
    for (let f = 0; f < 90; f++) {
      for (const r of pack) r.distance += speed54 * dt;
      solver.update(pack, spline, dt, spline.totalDistanceM, false);
    }
    let maxHalfEnv = 0;
    let sumEnvSpan = 0;
    let count = 0;
    for (let i = 2; i < pack.length; i++) {
      const st = solver.getRiderSpatialState(pack[i].id)!;
      const half = (st.envMaxM - st.envMinM) * 0.5;
      if (half > maxHalfEnv) maxHalfEnv = half;
      sumEnvSpan += st.envMaxM - st.envMinM;
      count++;
    }
    return {
      maxHalfEnv,
      meanEnvSpanM: sumEnvSpan / Math.max(1, count),
    };
  };

  const midRace54 = measureEnvelope(5000);
  const at5500m54 = measureEnvelope(34500);
  const final2km54 = measureEnvelope(38200);

  assert.ok(
    at5500m54.maxHalfEnv < 1.6,
    `At 5.5km remaining, peloton should remain anchored with an open move-up lane (got ${at5500m54.maxHalfEnv.toFixed(2)}m)`
  );
  assert.ok(
    final2km54.maxHalfEnv >= 2.0,
    `Final 2km at 54 km/h should open envelope wide (>= 2.0m half-width, got ${final2km54.maxHalfEnv.toFixed(2)}m)`
  );
  assert.ok(
    final2km54.meanEnvSpanM > midRace54.meanEnvSpanM * 2.5,
    `Final 2km sprint finale should fan out far wider than mid-race ribbon (final=${final2km54.meanEnvSpanM.toFixed(2)}m vs mid=${midRace54.meanEnvSpanM.toFixed(2)}m)`
  );

  // Off-axis rider fighting in the wind outside the sprint ribbon pays an honest aero penalty
  const wheelLead = makeRider({ id: 'sp-lead', distance: 34502.4, speed: speed54, lane3dM: 0.0 });
  const sheltered = makeRider({ id: 'sp-in', distance: 34500.0, speed: speed54, lane3dM: 0.0 });
  const windFighter = makeRider({ id: 'sp-wind', distance: 34500.0, speed: speed54, lane3dM: 1.8 });
  computeRealistic3DDraft([wheelLead, sheltered, windFighter], { instant: true });
  assert.ok(
    sheltered.draftBenefit > 0.30 && windFighter.draftBenefit < 0.03,
    `Wind fighter in final 10km should pay honest open-wind penalty (sheltered=${sheltered.draftBenefit.toFixed(3)}, wind=${windFighter.draftBenefit.toFixed(3)})`
  );
});

test('Speed Elongation 3: Voluntary wind-exposure move-up at 51 km/h bypasses ribbon envelope, suppresses ease-back, and unlocks high-speed CP headroom', () => {
  const course = makeFlat40kmCourse();
  const spline = new CourseSpline3D(course);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;
  const speed51 = 51 / 3.6; // ~14.17 m/s

  // Build and settle a 20-rider high-speed peloton ribbon on the right side
  const pack = buildPeloton(8000, speed51, 20, 2);
  for (const r of pack) {
    r.lane3dM = (r.lane3dM ?? 0) + 1.1;
  }
  for (let f = 0; f < 90; f++) {
    for (const r of pack) r.distance += speed51 * dt;
    solver.update(pack, spline, dt, spline.totalDistanceM, false);
  }

  // Insert a leader at the back who voluntarily moves up on the open left side in the wind
  const tailDist = pack[pack.length - 1].distance;
  const ribbonEnv = solver.getRiderSpatialState(pack[10].id)!;
  const mover = makeRider({
    id: 'leader-mover',
    bib: 99,
    team: 'Team Move',
    teamRole: 'leader',
    distance: tailDist - 1.5,
    speed: speed51 + 0.9,
    power: 410,
    targetPower: 410,
    targetRole: 'draft',
    pacelinePhase: 'following',
    isMovingUp: true,
    pacelineLaneTargetM: ribbonEnv.envMinM - 1.1,
    lane3dM: ribbonEnv.envMinM - 0.1,
    draftBenefit: 0,
    racePhaseTension: 0.35,
  });
  pack.push(mover);

  let sawEaseBackWhileMovingUp = false;
  for (let f = 0; f < 60; f++) {
    for (const r of pack) r.distance += (r.id === 'leader-mover' ? speed51 + 0.8 : speed51) * dt;
    solver.update(pack, spline, dt, spline.totalDistanceM, false);
    if (mover.windSlotEaseBackActive) sawEaseBackWhileMovingUp = true;
  }

  assert.equal(
    sawEaseBackWhileMovingUp,
    false,
    'Actively moving-up rider fighting in wind at 51 km/h must NOT trigger windSlotEaseBackActive'
  );
  const settledRibbonEnv = solver.getRiderSpatialState(pack[10].id)!;
  assert.ok(
    (mover.lane3dM ?? 0) < settledRibbonEnv.envMinM - 0.35,
    `Moving-up leader should step cleanly into open left wind channel outside narrow ribbon (mover=${(mover.lane3dM ?? 0).toFixed(2)}m, envMin=${settledRibbonEnv.envMinM.toFixed(2)}m)`
  );

  // Verify player manual Left steering also steps out of a 51 km/h ribbon without being trapped
  const playerSolver = new PackPositioning3D();
  const pPack = buildPeloton(8000, speed51, 18, 2);
  const player = makeRider({
    id: 'human-51',
    isPlayer: true,
    team: 'User Squad',
    distance: 7990.0,
    speed: speed51,
    power: 350,
    targetRole: 'draft',
    lane3dM: 1.0,
  });
  setPlayerLaneSideExplicit(player, 'left');
  pPack.push(player);
  for (let f = 0; f < 55; f++) {
    for (const r of pPack) r.distance += speed51 * dt;
    playerSolver.update(pPack, spline, dt, spline.totalDistanceM, false);
  }
  assert.ok(
    (player.lane3dM ?? 0) < 0.0,
    `Player pressing Left at 51 km/h should freely step into open wind on the left (lane=${(player.lane3dM ?? 0).toFixed(2)}m)`
  );

  // Verify elevated CP headroom unlocks above 1.0 * CP during high-speed move-up fight
  const elongCfg = PELOTON_POSITIONING_CONFIG.speedElongation;
  const roleCfg = PELOTON_POSITIONING_CONFIG.roleCruising;
  const calmRatio = getHighSpeedMoveUpCpRatio(
    roleCfg.leaderSoloMoveUpMaxCpRatio,
    10.5,
    0,
    elongCfg.leaderMoveUpHighSpeedMaxCpRatio
  );
  const fastRatio = getHighSpeedMoveUpCpRatio(
    roleCfg.leaderSoloMoveUpMaxCpRatio,
    speed51,
    0.35,
    elongCfg.leaderMoveUpHighSpeedMaxCpRatio
  );
  assert.ok(
    calmRatio <= 0.99 && fastRatio > 1.06,
    `High-speed move-up CP ratio should expand above 1.0 CP (calm=${calmRatio.toFixed(3)}, fast=${fastRatio.toFixed(3)})`
  );

  // Check end-to-end calculateTacticalWattage gives leader > 1.0 * CP when lagging in back of a 51 km/h pack
  const fastPack = buildPeloton(8000, speed51, 20, 2);
  const backLeader = fastPack[17];
  backLeader.teamRole = 'leader';
  backLeader.distance = fastPack[19].distance - 0.5;
  backLeader.speed = speed51;
  backLeader.draftBenefit = 0.05;
  backLeader.racePhaseTension = 0.4;
  backLeader.positioningUrgency = 0.4;
  const groups = partitionPelotonGroups(fastPack);
  const moveEval = calculateTacticalWattage(backLeader, 'draft', fastPack, groups);
  assert.ok(
    moveEval.calculatedWatts > Math.round(backLeader.criticalPower * 1.02),
    `Solo leader moving up in a 51 km/h pack should unlock > 1.02x CP headroom (got ${moveEval.calculatedWatts}W on ${backLeader.criticalPower}W CP)`
  );
});

test('Speed Elongation 4: High-speed drafting elongates natural wheel gaps (and subtle tail stretch) while sprint trains remain tight', () => {
  const calmSpeed = 38 / 3.6;
  const fastSpeed = 52 / 3.6;

  const evalDraftGap = (speedMps: number, packIndex: number, sprintTrainStatus?: RiderState['sprintTrainStatus']) => {
    const pack = buildPeloton(6000, speedMps, 20, 2);
    const rider = pack[packIndex];
    rider.speed = speedMps;
    rider.sprintTrainStatus = sprintTrainStatus;
    const groups = partitionPelotonGroups(pack);
    // Calculate draft evaluation and verify power/target-gap indirectly via a slightly tight gap (2.5m)
    const wheelAhead = pack[Math.max(0, packIndex - 2)];
    rider.distance = wheelAhead.distance - 2.55;
    const res = calculateTacticalWattage(rider, 'draft', pack, groups);
    return res.calculatedWatts;
  };

  // Directly verify the speed elongation curve driving targetGapMeters using realistic pack indices
  const elongCfg = PELOTON_POSITIONING_CONFIG.speedElongation;
  const calmElong = getSpeedElongationFactor(calmSpeed, 0);
  const fastElong = getSpeedElongationFactor(fastSpeed, 0);
  assert.equal(calmElong, 0);
  assert.ok(fastElong > 0.99);
  assert.ok(elongCfg.extraDraftGapMaxM > 0.35 && elongCfg.tailElasticGapMaxM > 0.15);

  // At 52 km/h, a rider sitting at 2.55m (tighter than the ~2.9m elongated gap) eases slightly compared to a sprint-train member holding tight!
  const midFastCruiseWatts = evalDraftGap(fastSpeed, 6, 'IDLE');
  const tailFastCruiseWatts = evalDraftGap(fastSpeed, 18, 'IDLE');
  const sprintTrainFastWatts = evalDraftGap(fastSpeed, 6, 'IN_TRAIN');

  assert.ok(
    tailFastCruiseWatts <= midFastCruiseWatts,
    `Back-half rider in elongated 52 km/h ribbon should allow subtle extra elastic gap (tail=${tailFastCruiseWatts}W <= mid=${midFastCruiseWatts}W)`
  );
  assert.ok(
    sprintTrainFastWatts >= midFastCruiseWatts,
    `Active sprint-train rider must keep a tighter gap than a cruising ribbon rider (train=${sprintTrainFastWatts}W >= mid=${midFastCruiseWatts}W)`
  );
});

test('Speed Elongation 5: Fast flat mid-race chase (52 km/h) keeps positioningUrgency = 0 and suppresses competing leader move-ups until a climb, banner, or finale approaches', () => {
  const courseWithKeyMoments: CourseRoute = {
    id: 'key-moments-course',
    name: 'Flat With Climb & Sprint Banner',
    description: '40km test route with an intermediate sprint at 15km and a climb at 25km',
    totalDistanceKm: 40,
    totalAscentMeters: 300,
    maxGradient: 0.06,
    sectors: [
      {
        id: 'flat-1',
        name: 'Calm Flat Valley',
        startKm: 0,
        endKm: 24,
        description: 'Flat tarmac',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
      {
        id: 'climb-1',
        name: 'Key Climb',
        startKm: 24,
        endKm: 27,
        description: 'Cat 3 climb',
        avgGradient: 0.055,
        maxGradient: 0.075,
        category: 'cat3',
        terrainStyle: 'steady',
      },
      {
        id: 'flat-2',
        name: 'Run-In',
        startKm: 27,
        endKm: 40,
        description: 'Flat run-in',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    banners: [
      {
        id: 'sp-1',
        type: 'sprint',
        name: 'Intermediate Sprint',
        distanceKm: 15,
      },
    ],
  };

  // Pure urgency function checks: speed is excluded completely
  const bannerDists = [15000];
  const calmDist = findDistanceToNextChokeM(
    courseWithKeyMoments,
    6000,
    bannerDists,
    PELOTON_POSITIONING_CONFIG.phaseScaling.positioningLookaheadM
  );
  assert.equal(calmDist, Infinity);
  assert.equal(
    computePositioningUrgency({
      distanceM: 6000,
      courseLengthM: 40000,
      distanceToKeyMomentM: calmDist,
      currentGradient: 0,
    }),
    0,
    'Calm mid-race stretch must have positioningUrgency = 0'
  );

  // 1 km before sprint banner -> ramps up clearly
  const preBannerDist = findDistanceToNextChokeM(
    courseWithKeyMoments,
    14000,
    bannerDists,
    PELOTON_POSITIONING_CONFIG.phaseScaling.positioningLookaheadM
  );
  const preBannerUrgency = computePositioningUrgency({
    distanceM: 14000,
    courseLengthM: 40000,
    distanceToKeyMomentM: preBannerDist,
    currentGradient: 0,
  });
  assert.ok(preBannerUrgency >= 0.45, `1km before sprint banner should awaken positioning urgency (got ${preBannerUrgency.toFixed(2)})`);

  // 800m before climb -> ramps up strongly
  const preClimbDist = findDistanceToNextChokeM(
    courseWithKeyMoments,
    23200,
    bannerDists,
    PELOTON_POSITIONING_CONFIG.phaseScaling.positioningLookaheadM
  );
  const preClimbUrgency = computePositioningUrgency({
    distanceM: 23200,
    courseLengthM: 40000,
    distanceToKeyMomentM: preClimbDist,
    currentGradient: 0,
  });
  assert.ok(preClimbUrgency >= 0.55, `800m before climb should strongly raise positioning urgency (got ${preClimbUrgency.toFixed(2)})`);

  // End-to-end 3D solver + drafting check: 52 km/h flat peloton at 6km stays completely calm with zero leader move-ups
  const spline = new CourseSpline3D(courseWithKeyMoments);
  const solver = new PackPositioning3D();
  const speed52 = 52 / 3.6;
  const dt = 1 / 30;
  const pack = buildPeloton(6000, speed52, 24, 3);
  // Put leaders throughout the back half so they would previously have surged out of the ribbon!
  const leaderIds = ['p-14', 'p-17', 'p-20', 'p-22'];
  for (const r of pack) {
    if (leaderIds.includes(r.id)) {
      r.teamRole = 'leader';
    }
  }

  for (let f = 0; f < 120; f++) {
    for (const r of pack) r.distance += speed52 * dt;
    solver.update(pack, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0, courseWithKeyMoments);
  }

  const groups = partitionPelotonGroups(pack);
  let movingUpLeaders = 0;
  for (const r of pack) {
    assert.equal(r.positioningUrgency, 0, `52 km/h calm mid-race rider ${r.id} must have positioningUrgency = 0`);
    if (leaderIds.includes(r.id)) {
      calculateTacticalWattage(r, 'draft', pack, groups);
      if (r.cruisingMoveUpActive || r.isMovingUp) movingUpLeaders++;
    }
  }
  assert.equal(movingUpLeaders, 0, 'No back-half leaders should surge out of a calm 52 km/h ribbon');

  // Verify the ribbon actually stayed narrow (no leader fighting tore it apart)
  let envSpanSum = 0;
  for (let i = 2; i < pack.length; i++) {
    const st = solver.getRiderSpatialState(pack[i].id)!;
    envSpanSum += st.envMaxM - st.envMinM;
  }
  const meanEnvSpan = envSpanSum / (pack.length - 2);
  assert.ok(meanEnvSpan <= 1.15, `Calm 52 km/h ribbon should stay 1-2 wide (meanEnvSpan=${meanEnvSpan.toFixed(2)}m)`);
});

test('Speed Elongation 6: 150-rider bunched mid-race peloton stretches longitudinally to 1-4 wide and clears sticky/ripple MOVING UP flags', () => {
  const course = makeFlat40kmCourse();
  const spline = new CourseSpline3D(course);
  const dt = 1 / 30;

  // Build a heavily bunched 150-rider peloton jammed into ~48m across 6-8 columns (like the reported screenshot)
  const makeBunched150 = (speedMps: number): RiderState[] => {
    const riders: RiderState[] = [];
    for (let i = 0; i < 150; i++) {
      const row = Math.floor(i / 7); // 22 rows * 2.25m = ~47m
      const col = i % 7;
      const lane = ((col / 6) - 0.5) * 4.4;
      riders.push(
        makeRider({
          id: `b150-${i}`,
          bib: i + 1,
          team: `Team ${i % 15}`,
          teamRole: i % 10 === 0 ? 'leader' : 'domestique',
          distance: 6000 - row * 2.25 - col * 0.08,
          speed: speedMps,
          power: i < 2 ? 400 : 250,
          targetPower: i < 2 ? 400 : 250,
          targetRole: i < 2 ? 'pull' : 'draft',
          pacelinePhase: i < 2 ? 'pulling' : 'following',
          lane3dM: lane,
          groupPosition: i + 1,
          // Seed stale sticky isMovingUp flags on cruising riders to verify AI clears them
          isMovingUp: i >= 12 && i % 17 === 0,
          positioningUrgency: 0,
        })
      );
    }
    return riders;
  };

  // Fast 50 km/h mid-race peloton
  const speed50 = 50 / 3.6;
  assert.ok(
    getDynamicPelotonTargetColumns(speed50, 0, 0) <= 2.6,
    '50 km/h mid-race target columns should narrow to ~2-2.5 wide'
  );
  const fastPack = makeBunched150(speed50);
  const fastGroups = partitionPelotonGroups(fastPack);
  for (let i = 2; i < fastPack.length; i++) {
    updateAiRiderDecisions(fastPack[i], fastPack, fastGroups, dt);
    calculateTacticalWattage(fastPack[i], 'draft', fastPack, fastGroups);
  }
  const stickyMovingUpAfterAi = fastPack.slice(2).filter((r) => r.isMovingUp).length;
  assert.equal(
    stickyMovingUpAfterAi,
    0,
    `AI decision + drafting tick must clear sticky MOVING UP flags on calm/fast mid-race riders (found ${stickyMovingUpAfterAi})`
  );

  // Inject gentle speed ripple inside the 3D solver to verify passive ripple auto-promotion stays suppressed
  const fastSolver = new PackPositioning3D();
  for (let f = 0; f < 60; f++) {
    for (let i = 0; i < fastPack.length; i++) {
      const r = fastPack[i];
      r.speed = speed50 + (i >= 20 && i <= 35 ? 1.1 : 0);
      r.distance += r.speed * dt;
    }
    fastSolver.update(fastPack, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0, course);
  }

  let fastMinDist = Infinity;
  let fastMaxDist = -Infinity;
  let rippleMovingUpCount = 0;
  let fastHardClips = 0;
  let fastEnvSpanSum = 0;
  const placements = fastPack.map((r) => fastSolver.getPlacement(r.id)!);
  for (let i = 0; i < fastPack.length; i++) {
    const p = placements[i];
    const st = fastSolver.getRiderSpatialState(fastPack[i].id)!;
    if (p.visualDistM < fastMinDist) fastMinDist = p.visualDistM;
    if (p.visualDistM > fastMaxDist) fastMaxDist = p.visualDistM;
    if (i >= 2 && st.isMovingUp) rippleMovingUpCount++;
    if (i >= 2) fastEnvSpanSum += st.envMaxM - st.envMinM;
  }
  for (let a = 0; a < placements.length; a++) {
    for (let b = a + 1; b < placements.length; b++) {
      if (
        Math.abs(placements[a].visualDistM - placements[b].visualDistM) < 1.15 &&
        Math.abs(placements[a].laneM - placements[b].laneM) < HARD_CORE_LAT_M - 0.08
      ) {
        fastHardClips++;
      }
    }
  }
  const fastLengthM = fastMaxDist - fastMinDist;
  const fastMeanEnvSpanM = fastEnvSpanSum / (fastPack.length - 2);
  assert.ok(
    fastLengthM >= 120,
    `150-rider 50 km/h peloton must stretch longitudinally >= 120m (got ${fastLengthM.toFixed(1)}m)`
  );
  assert.ok(
    fastMeanEnvSpanM <= 1.65,
    `150-rider 50 km/h peloton lateral envelope should remain narrow (~1-3 wide, meanEnvSpan=${fastMeanEnvSpanM.toFixed(2)}m)`
  );
  assert.equal(
    rippleMovingUpCount,
    0,
    `Passive mid-race speed ripples must not trigger MOVING UP badges (got ${rippleMovingUpCount})`
  );
  assert.equal(
    fastHardClips,
    0,
    `Stretched 150-rider 50 km/h peloton should have zero hard-core bike overlaps (got ${fastHardClips})`
  );

  // Calm 38 km/h 150-rider peloton stretches from ~47m into a clean 3-wide line (~110-125m)
  const speed38 = 38 / 3.6;
  assert.equal(getDynamicPelotonTargetColumns(speed38, 0, 0), 3);
  const calmPack = makeBunched150(speed38);
  const calmSolver = new PackPositioning3D();
  for (let f = 0; f < 30; f++) {
    for (const r of calmPack) r.distance += speed38 * dt;
    calmSolver.update(calmPack, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0, course);
  }
  let calmMinDist = Infinity;
  let calmMaxDist = -Infinity;
  for (const r of calmPack) {
    const p = calmSolver.getPlacement(r.id)!;
    if (p.visualDistM < calmMinDist) calmMinDist = p.visualDistM;
    if (p.visualDistM > calmMaxDist) calmMaxDist = p.visualDistM;
  }
  const calmLengthM = calmMaxDist - calmMinDist;
  assert.ok(
    calmLengthM >= 78,
    `150-rider calm 38 km/h peloton should stretch out to ~80-105m (4-wide, got ${calmLengthM.toFixed(1)}m)`
  );
});

test('Speed Elongation 7: Non-tense AI move-up blocks internal surge-and-slip and peels cleanly outside left wind lane with polite exit yielding', () => {
  assert.equal(isTenseInternalMoveUpAllowed(0.0), false);
  assert.equal(isTenseInternalMoveUpAllowed(0.55), false);

  const dt = 1 / 30;
  const speed = 11.4;

  // Part A: applyBlockedPowerGovernor blocks internal surge-and-slip for non-tense AI, while player still slips
  const buildSeamScenario = (isPlayer: boolean, positioningUrgency: number) => [
    makeRider({
      id: 'blocker-mid',
      team: 'Team B',
      distance: 5002.1,
      speed,
      power: 250,
      targetPower: 250,
      lane3dM: 0.0,
      positioningUrgency,
    }),
    makeRider({
      id: 'side-right',
      team: 'Team C',
      distance: 5002.0,
      speed,
      power: 250,
      targetPower: 250,
      lane3dM: 0.95,
      positioningUrgency,
    }),
    makeRider({
      id: 'side-left-wide',
      team: 'Team D',
      distance: 5002.0,
      speed,
      power: 250,
      targetPower: 250,
      lane3dM: -1.15, // passable seam >= 0.62m on the left
      positioningUrgency,
    }),
    makeRider({
      id: 'mover',
      isPlayer,
      team: 'Team A',
      distance: 5000.0,
      speed: speed + 0.5,
      power: 460,
      targetPower: 460,
      isMovingUp: true,
      targetRole: 'draft',
      lane3dM: 0.0,
      positioningUrgency,
      isTrainerControlled: false,
    }),
  ];

  const nonTenseAiRiders = buildSeamScenario(false, 0.0);
  const nonTenseAiMover = nonTenseAiRiders[3];
  for (let f = 0; f < 30; f++) {
    applyBlockedPowerGovernor(nonTenseAiRiders, { dtSeconds: dt });
  }
  assert.equal(
    nonTenseAiMover.surgeSlipSide ?? 0,
    0,
    'Non-tense AI mover must NOT trigger internal surge-and-slip'
  );
  assert.equal(
    nonTenseAiMover.surgeSlipTimerSec ?? 0,
    0,
    'Non-tense AI mover surgeSlipTimerSec must remain 0'
  );

  // Manual player surge-and-slip remains unlocked even when positioningUrgency = 0
  const playerRiders = buildSeamScenario(true, 0.0);
  const playerMover = playerRiders[3];
  for (let f = 0; f < 30; f++) {
    applyBlockedPowerGovernor(playerRiders, { dtSeconds: dt });
  }
  assert.ok(
    (playerMover.surgeSlipSide ?? 0) !== 0 && (playerMover.surgeSlipTimerSec ?? 0) > 0,
    'Manual player surge-and-slip must remain responsive even during calm sections'
  );

  // Part B: 3D solver peels non-tense AI mover cleanly left outside wind channel while passive cruising neighbor barely flinches
  const course = makeFlat40kmCourse();
  const spline = new CourseSpline3D(course);
  const solver = new PackPositioning3D();
  const pack = buildPeloton(6000, speed, 24, 3);
  for (const r of pack) {
    r.positioningUrgency = 0;
  }
  // Place an active-duty / moving-up AI rider inside the middle of the peloton beside a cruising neighbor
  const mover = pack[13];
  mover.teamRole = 'domestique';
  mover.isMovingUp = true;
  mover.isHoldingLeaderNose = false;
  mover.speed = speed + 0.85;
  mover.power = 390;
  mover.targetPower = 390;
  mover.lane3dM = 0.0;
  const neighborLeft = pack[12];
  neighborLeft.lane3dM = -0.68;

  for (let f = 0; f < 10; f++) {
    for (const r of pack) r.distance += speed * dt;
    solver.update(pack, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0, course);
  }
  const neighborStartLane = solver.getPlacement(neighborLeft.id)!.laneM;
  let maxNeighborShift = 0;
  for (let f = 0; f < 65; f++) {
    for (const r of pack) {
      r.distance += (r.id === mover.id ? speed + 0.85 : speed) * dt;
    }
    solver.update(pack, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0, course);
    const shift = Math.abs(solver.getPlacement(neighborLeft.id)!.laneM - neighborStartLane);
    if (shift > maxNeighborShift) maxNeighborShift = shift;
  }

  const moverPlacement = solver.getPlacement(mover.id)!;
  const neighborState = solver.getRiderSpatialState(neighborLeft.id)!;
  assert.ok(
    moverPlacement.laneM < neighborState.envMinM - 0.15,
    `Non-tense AI mover should peel cleanly outside left wind lane (mover=${moverPlacement.laneM.toFixed(2)}m, envMin=${neighborState.envMinM.toFixed(2)}m)`
  );
  assert.ok(
    maxNeighborShift < 0.35,
    `Polite outward exit yielding must leave passive cruising neighbor nearly undisturbed (maxShift=${maxNeighborShift.toFixed(2)}m)`
  );
});

test('Speed Elongation 8: Tense key moment (positioningUrgency >= 0.60) unlocks AI internal surge-and-slip seam barging', () => {
  assert.equal(isTenseInternalMoveUpAllowed(0.60), true);
  assert.equal(isTenseInternalMoveUpAllowed(0.75), true);

  const dt = 1 / 30;
  const speed = 11.4;
  const tenseRiders = [
    makeRider({
      id: 'blocker-mid',
      team: 'Team B',
      distance: 5002.1,
      speed,
      power: 250,
      targetPower: 250,
      lane3dM: 0.0,
      positioningUrgency: 0.75,
    }),
    makeRider({
      id: 'side-right',
      team: 'Team C',
      distance: 5002.0,
      speed,
      power: 250,
      targetPower: 250,
      lane3dM: 0.95,
      positioningUrgency: 0.75,
    }),
    makeRider({
      id: 'side-left-wide',
      team: 'Team D',
      distance: 5002.0,
      speed,
      power: 250,
      targetPower: 250,
      lane3dM: -1.15,
      positioningUrgency: 0.75,
    }),
    makeRider({
      id: 'tense-ai-mover',
      isPlayer: false,
      team: 'Team A',
      distance: 5000.0,
      speed: speed + 0.5,
      power: 460,
      targetPower: 460,
      isMovingUp: true,
      targetRole: 'draft',
      lane3dM: 0.0,
      positioningUrgency: 0.75,
    }),
  ];

  const mover = tenseRiders[3];
  let sawSlipActive = false;
  let sawSide = 0;
  let maxTimer = 0;
  for (let f = 0; f < 25; f++) {
    applyBlockedPowerGovernor(tenseRiders, { dtSeconds: dt });
    if ((mover.surgeSlipSide ?? 0) !== 0 && (mover.surgeSlipTimerSec ?? 0) > 0) {
      sawSlipActive = true;
      sawSide = mover.surgeSlipSide!;
      maxTimer = Math.max(maxTimer, mover.surgeSlipTimerSec!);
    }
  }
  assert.ok(
    sawSlipActive,
    `Tense key-moment AI mover (urgency=0.75) should unlock surge-and-slip (side=${sawSide}, maxTimer=${maxTimer})`
  );
});

test('Speed Elongation 9: Early 150km rolling +4.0% grade with 1 lone rider 2s ahead keeps positioningUrgency = 0, pack calm, and Group 2 cap capped', () => {
  const montereyLikeCourse: CourseRoute = {
    id: 'monterey-like-150km',
    name: 'Early Rolling Classic 150km',
    description: '150km course with an uncategorized 4% roller at km 10-14',
    totalDistanceKm: 150,
    totalAscentMeters: 1500,
    maxGradient: 0.055,
    sectors: [
      {
        id: 'early-roller',
        name: 'Early Rolling Hill',
        startKm: 10,
        endKm: 14,
        description: 'Uncategorized 4% rolling hill early in stage',
        avgGradient: 0.04,
        maxGradient: 0.055,
        terrainStyle: 'steady',
      },
      {
        id: 'cat3-early',
        name: 'Early Cat 3',
        startKm: 30,
        endKm: 33,
        description: 'Categorized climb far from finish',
        avgGradient: 0.06,
        maxGradient: 0.08,
        category: 'cat3',
        terrainStyle: 'steady',
      },
      {
        id: 'flat-mid',
        name: 'Coastal Flats',
        startKm: 33,
        endKm: 150,
        description: 'Flat coastal run-in',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    banners: [],
  };

  // Uncategorized 4% roller is NOT a positioning key moment
  assert.equal(findDistanceToNextKeyMomentM(montereyLikeCourse, 11600, [], 2000), Infinity);
  assert.equal(
    computePositioningUrgency({
      distanceM: 11600,
      courseLengthM: 150000,
      distanceToKeyMomentM: Infinity,
      currentGradient: 0.04,
    }),
    0,
    'Uncategorized +4.0% grade at km 11.6 of a 150km race must have positioningUrgency = 0'
  );
  // Early categorized climb 120km from finish caps non-surface urgency below internal surge-and-slip (0.60)
  const earlyCat3Urg = computePositioningUrgency({
    distanceM: 29500,
    courseLengthM: 150000,
    distanceToKeyMomentM: 500,
    currentGradient: 0.05,
  });
  assert.ok(
    earlyCat3Urg > 0 && earlyCat3Urg <= 0.50,
    `Early Cat 3 climb 120km out should cap urgency <= 0.50 (got ${earlyCat3Urg.toFixed(2)})`
  );
  // Cobbles / steep >= 9.5% pitch still hit high urgency
  assert.equal(
    computePositioningUrgency({
      distanceM: 11600,
      courseLengthM: 150000,
      currentRoadType: 'cobbles',
    }),
    1.0
  );

  // Build 1 lone rider 24m (~2s) ahead + 89 riders in Group 2 at 43 km/h on +4.0% grade
  const speed43 = 43 / 3.6;
  const spline = new CourseSpline3D(montereyLikeCourse);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;
  const pack: RiderState[] = [
    makeRider({
      id: 'lone-break',
      bib: 15,
      team: 'Team Break',
      distance: 11624,
      speed: speed43 + 0.2,
      power: 390,
      targetPower: 390,
      targetRole: 'attack',
      currentGradient: 0.04,
    }),
  ];
  for (let i = 0; i < 89; i++) {
    const row = Math.floor(i / 6);
    const col = i % 6;
    pack.push(
      makeRider({
        id: `m-${i}`,
        bib: i + 20,
        team: `Team ${i % 12}`,
        teamRole: i === 45 || i === 55 || i === 65 ? 'leader' : 'domestique',
        distance: 11600 - row * 2.25 - col * 0.06,
        speed: speed43,
        power: i < 2 ? 380 : 250,
        targetPower: i < 2 ? 380 : 250,
        targetRole: i < 2 ? 'pull' : 'draft',
        pacelinePhase: i < 2 ? 'pulling' : 'following',
        lane3dM: ((col / 5) - 0.5) * 3.8,
        currentGradient: 0.04,
        groupPosition: i + 1,
        // Give one passive rider a brief breakout timer to verify it doesn't trigger MOVING UP
        wheelLockBreakoutTimer: i === 30 ? 0.5 : 0,
      })
    );
  }

  for (let f = 0; f < 45; f++) {
    for (const r of pack) r.distance += r.speed * dt;
    solver.update(pack, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0, montereyLikeCourse);
  }

  // Group 2 leaders at #46/#56/#66 stay calm with urgency = 0 and no move-ups
  const groups = partitionPelotonGroups(pack);
  assert.ok(groups.length >= 2, 'Lone rider 24m ahead should form separate leading group');
  let movingUpLeaders = 0;
  let minDist = Infinity;
  let maxDist = -Infinity;
  for (let i = 1; i < pack.length; i++) {
    const r = pack[i];
    const st = solver.getRiderSpatialState(r.id)!;
    const p = solver.getPlacement(r.id)!;
    if (p.visualDistM < minDist) minDist = p.visualDistM;
    if (p.visualDistM > maxDist) maxDist = p.visualDistM;
    assert.equal(r.positioningUrgency, 0, `Group 2 rider ${r.id} on early +4% roller must stay urgency=0`);
    if (r.teamRole === 'leader') {
      calculateTacticalWattage(r, 'draft', pack, groups);
      if (r.cruisingMoveUpActive || r.isMovingUp) movingUpLeaders++;
    }
    if (i === 31) {
      assert.equal(st.isMovingUp, false, 'Brief wheelLockBreakoutTimer on calm draft rider must not flip MOVING UP');
    }
  }
  assert.equal(movingUpLeaders, 0, 'No leaders should fight to move up on an early +4% uncategorized hill');

  // Verify the 89-rider Group 2 stays stretched (~3 wide -> >= 65m) instead of bunched 6-7 wide
  const group2LenM = maxDist - minDist;
  assert.ok(
    group2LenM >= 65,
    `89-rider Group 2 at 43 km/h should stretch to ~3 wide (>= 65m, got ${group2LenM.toFixed(1)}m)`
  );
  assert.ok(
    getDynamicPelotonTargetColumns(speed43, 0.04, 0) < 3.0,
    '43 km/h target columns should be under 3.0'
  );

  // Verify lone rider 24m ahead does NOT grant Group 2 the 1.16x CP draft cap!
  const midCruiser = pack[35];
  midCruiser.speed = speed43;
  midCruiser.distance = pack[34].distance - 2.6;
  const draftRes = calculateTacticalWattage(midCruiser, 'draft', pack, groups);
  assert.ok(
    draftRes.calculatedWatts <= Math.round(midCruiser.criticalPower * 0.98),
    `Lone rider 2s ahead must NOT boost Group 2 in-pack cap above 0.98x CP (got ${draftRes.calculatedWatts}W on ${midCruiser.criticalPower}W CP)`
  );
});

test('Speed Elongation 10: Race-aware wheel follow releases moving-up riders during calm stretches and holds them during tense key moments', () => {
  const calmCourse = makeFlat40kmCourse();
  const tenseCourse: CourseRoute = {
    ...calmCourse,
    id: 'tense-finale-course',
    banners: [{ id: 'sp-tense', type: 'sprint', name: 'Final Sprint', distanceKm: 6.2 }],
  };
  const dt = 1 / 30;
  const speed = 11.4;

  const runScenario = (isPlayer: boolean, useTenseCourse: boolean) => {
    const course = useTenseCourse ? tenseCourse : calmCourse;
    const spline = new CourseSpline3D(course);
    const solver = new PackPositioning3D();
    const pack = buildPeloton(6000, speed, 24, 3);
    const startDist = 5976.5;
    const colCenterLane = 2.07;
    const aheadAnchor = makeRider({
      id: 'anchor-col',
      bib: 90,
      team: 'Anchor Team',
      distance: startDist + 4.8,
      speed,
      lane3dM: colCenterLane,
      targetRole: 'draft',
    });
    const departing = makeRider({
      id: 'depart-col',
      bib: 91,
      team: 'Rival Team',
      distance: startDist + 2.4,
      speed,
      lane3dM: colCenterLane,
      targetRole: 'draft',
      isMovingUp: false,
    });
    const follower = makeRider({
      id: 'follow-col',
      bib: 92,
      team: 'My Team',
      isPlayer,
      distance: startDist,
      speed,
      lane3dM: colCenterLane,
      targetRole: isPlayer ? 'auto' : 'draft',
    });
    pack.push(aheadAnchor, departing, follower);

    const bannerDists = useTenseCourse ? [6200] : undefined;

    // Warm up so follower locks squarely onto `departing`
    for (let f = 0; f < 15; f++) {
      for (const r of pack) r.distance += speed * dt;
      solver.update(pack, spline, dt, spline.totalDistanceM, false, bannerDists, null, null, null, 0, course);
    }
    const lockedBefore = isPlayer
      ? solver.getRiderSpatialState(follower.id)!.playerAutoWheelId
      : solver.getRiderSpatialState(follower.id)!.draftLeaderId;
    assert.equal(lockedBefore, departing.id, 'Follower should initially be locked onto departing rider');

    // Departing rider starts moving up and peels left into the open wind channel
    departing.isMovingUp = true;
    departing.power = 390;
    departing.targetPower = 390;
    departing.speed = speed + 0.35;
    for (let f = 0; f < 35; f++) {
      for (const r of pack) {
        r.distance += (r.id === departing.id ? speed + 0.12 : speed) * dt;
      }
      solver.update(pack, spline, dt, spline.totalDistanceM, false, bannerDists, null, null, null, 0, course);
    }
    const st = solver.getRiderSpatialState(follower.id)!;
    return {
      departingId: departing.id,
      departingLane: solver.getPlacement(departing.id)!.laneM,
      followerLane: solver.getPlacement(follower.id)!.laneM,
      autoWheelId: st.playerAutoWheelId,
      draftLeaderId: st.draftLeaderId,
      urgency: st.positioningUrgency,
    };
  };

  // Calm: both Auto player & AI cruiser release departing rider and stay tucked in
  const calmPlayer = runScenario(true, false);
  assert.equal(calmPlayer.urgency, 0);
  assert.notEqual(
    calmPlayer.autoWheelId,
    calmPlayer.departingId,
    'Calm Auto player must release non-teammate rider who starts moving up'
  );
  assert.ok(
    calmPlayer.followerLane >= calmPlayer.departingLane,
    `Calm Auto player should stay tucked in inward instead of drifting left after departing rider (follower=${calmPlayer.followerLane.toFixed(2)}m, departing=${calmPlayer.departingLane.toFixed(2)}m)`
  );

  const calmAi = runScenario(false, false);
  assert.notEqual(
    calmAi.draftLeaderId,
    calmAi.departingId,
    'Calm AI cruiser must release non-teammate rider who starts moving up'
  );
  assert.ok(
    calmAi.followerLane >= calmAi.departingLane,
    `Calm AI cruiser should stay tucked in inward instead of drifting left after departing rider (follower=${calmAi.followerLane.toFixed(2)}m, departing=${calmAi.departingLane.toFixed(2)}m)`
  );

  // Tense (200m before sprint banner -> urgency >= 0.60): passive cruisers & Center Auto player
  // still release departing moving-up wheels instead of getting dragged laterally off their line.
  const tensePlayer = runScenario(true, true);
  assert.ok(tensePlayer.urgency >= 0.60, `Expected tense urgency >= 0.60 (got ${tensePlayer.urgency.toFixed(2)})`);
  assert.notEqual(
    tensePlayer.autoWheelId,
    tensePlayer.departingId,
    'Tense Auto player should hold calm wheel instead of being dragged sideways by departing mover'
  );

  const tenseAi = runScenario(false, true);
  assert.notEqual(
    tenseAi.draftLeaderId,
    tenseAi.departingId,
    'Tense AI cruiser should release departing mover to hold calm straight line'
  );
});

test('Speed Elongation 11: Pre-climb 2.3km approach keeps calm anti-crush pack with open left lane and smooth dual-mode player wheel-lock/steer-out', () => {
  const approachCourse: CourseRoute = {
    id: 'approach-calm-test',
    name: 'Approach Calm Test',
    description: 'Flat approach into steep climb at 1.3km',
    totalDistanceKm: 40,
    totalAscentMeters: 125,
    maxGradient: 0.19,
    sectors: [
      {
        id: 'approach',
        name: 'Approach Valley',
        description: 'Flat wide approach',
        startKm: 0,
        endKm: 38.7,
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
        roadType: 'tarmac',
      },
      {
        id: 'mur',
        name: 'Mur',
        description: 'Steep finishing climb',
        startKm: 38.7,
        endKm: 40.0,
        avgGradient: 0.096,
        maxGradient: 0.19,
        terrainStyle: 'steady',
        roadType: 'tarmac',
      },
    ],
    banners: [],
  };
  const spline = new CourseSpline3D(approachCourse);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;
  const speed = 12.6;

  const pack: RiderState[] = [];
  for (let i = 0; i < 40; i++) {
    const row = Math.floor(i / 5);
    const col = i % 5;
    const isPlayer = i === 17;
    pack.push(
      makeRider({
        id: isPlayer ? 'player' : `r-${i}`,
        bib: i + 1,
        team: `Team ${i % 8}`,
        isPlayer,
        distance: 37700 - row * 2.35 - (col % 2) * 0.45,
        speed,
        power: i < 2 ? 360 : 240,
        targetPower: i < 2 ? 360 : 240,
        targetRole: i < 2 ? 'pull' : 'draft',
        pacelinePhase: i < 2 ? 'pulling' : 'following',
        lane3dM: 0.35 + col * 0.62,
      })
    );
  }
  const player = pack[17];

  // Warmup + 2s Center wheel-lock check
  for (let f = 0; f < 45; f++) {
    for (const r of pack) {
      r.distance += speed * dt;
      r.distanceRemainingM = 40000 - r.distance;
    }
    solver.update(pack, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0, approachCourse);
  }

  let minCenterLane = player.lane3dM ?? 0;
  let maxCenterLane = player.lane3dM ?? 0;
  let envWidthSum = 0;
  let openLeftSum = 0;
  for (let f = 0; f < 60; f++) {
    for (const r of pack) {
      r.distance += speed * dt;
      r.distanceRemainingM = 40000 - r.distance;
    }
    solver.update(pack, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0, approachCourse);
    const l = player.lane3dM ?? 0;
    if (l < minCenterLane) minCenterLane = l;
    if (l > maxCenterLane) maxCenterLane = l;
    const st = solver.getRiderSpatialState(player.id)!;
    envWidthSum += st.envMaxM - st.envMinM;
    openLeftSum += st.envMinM - st.minLaneM;
  }

  const avgEnvWidth = envWidthSum / 60;
  const avgOpenLeft = openLeftSum / 60;
  assert.ok(
    avgEnvWidth >= 2.5,
    `Pre-climb 2.3km wide-road pack must not crush into narrow box (envWidth=${avgEnvWidth.toFixed(2)}m)`
  );
  assert.ok(
    avgOpenLeft >= 1.8,
    `Pre-climb 2.3km approach must preserve open left move-up corridor (openLeft=${avgOpenLeft.toFixed(2)}m)`
  );
  assert.ok(
    maxCenterLane - minCenterLane <= 0.35,
    `Center wheel-lock should hold calmly with minimal drift (span=${(maxCenterLane - minCenterLane).toFixed(2)}m)`
  );

  // Manual Left steering with realistic move-up effort glides effortlessly leftward toward the open corridor
  const laneBeforeSteer = player.lane3dM ?? 0;
  setPlayerLaneSideExplicit(player, 'left');
  for (let f = 0; f < 120; f++) {
    for (const r of pack) {
      const s = r.isPlayer ? speed + 0.65 : speed;
      r.speed = s;
      r.distance += s * dt;
      r.distanceRemainingM = 40000 - r.distance;
    }
    solver.update(pack, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0, approachCourse);
  }
  const laneAfterSteer = player.lane3dM ?? 0;
  assert.ok(
    laneAfterSteer < laneBeforeSteer - 0.85,
    `Manual Left steering should glide effortlessly leftward (start=${laneBeforeSteer.toFixed(2)}m -> end=${laneAfterSteer.toFixed(2)}m)`
  );
});

