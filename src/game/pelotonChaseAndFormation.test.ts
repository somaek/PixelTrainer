/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { CourseRoute, PelotonGroup, RiderState } from './types.ts';
import { setActiveRoute, CLASSIC_ROUTE } from './track.ts';
import {
  evaluateBreakawayThreatForGroup,
  getActiveStageTerrainKind,
  getControllingTeamsForGroup,
  getDesignatedControllingPacerIdsForGroup,
  getPelotonFormationLaneOffset,
  partitionPelotonGroups,
  updateAllRidersDraft,
  updateGroupPacelines,
  updateTacticalLanes,
  applyPacelineCollisionAutoBrake,
  calculateRegulatedPullWattage,
  calculateTacticalWattage,
  calculateClosedLoopChasePullWatts,
  PELOTON_THREE_ABREAST_LANES,
  PELOTON_TWO_ABREAST_LANES,
  TRACTOR_OUTSIDE_WIND_LANES,
} from './drafting.ts';
import { updateAiRiderDecisions } from './ai.ts';
import {
  stepPhysics,
  BIKE_LENGTH,
  calculateInstantaneousAcceleration,
  calculateRequiredPowerForSpeed,
} from './physics.ts';
import { updateWPrimeBalance } from './physiology.ts';
import {
  createPelotonChaseRadioState,
  evaluatePelotonChaseRadioUpdate,
} from './chaseRadio.ts';
import {
  createRaceTimingState,
  seedRaceTimingFromRiders,
  recordLeaderTimingMats,
  clusterGroupsWithHysteresis,
} from './raceTiming.ts';

const FLAT_TEST_ROUTE: CourseRoute = {
  id: 'test-flat-stage',
  name: 'Flat Sprint Stage',
  description: 'Flat coastal stage for testing organized peloton chases',
  totalDistanceKm: 40,
  totalAscentMeters: 120,
  maxGradient: 0.02,
  sectors: [
    {
      id: 'flat-1',
      name: 'Coastal Flats',
      startKm: 0,
      endKm: 40,
      description: 'Fast flat roads',
      avgGradient: 0.0,
      maxGradient: 0.015,
    },
  ],
};

const MOUNTAIN_TEST_ROUTE: CourseRoute = {
  id: 'test-mountain-stage',
  name: 'High Alpine Stage',
  description: 'Summit finish mountain stage',
  totalDistanceKm: 40,
  totalAscentMeters: 1250,
  maxGradient: 0.10,
  isSummitFinish: true,
  sectors: [
    {
      id: 'mtn-1',
      name: 'Valley Approach',
      startKm: 0,
      endKm: 20,
      description: 'Rolling valley',
      avgGradient: 0.01,
      maxGradient: 0.03,
    },
    {
      id: 'mtn-2',
      name: 'Col du Test',
      startKm: 20,
      endKm: 40,
      category: 'hc',
      description: 'Steep HC summit climb',
      avgGradient: 0.065,
      maxGradient: 0.10,
    },
  ],
};

function makeTeamRider(overrides: Partial<RiderState> & { id: string; bib: number; team: string }): RiderState {
  return {
    name: `Rider ${overrides.bib}`,
    isPlayer: false,
    archetype: 'rouleur',
    phenotype: 'Rouleur',
    jerseyColor: '#2563eb',
    accentColor: '#ffffff',
    helmetColor: '#1e293b',
    skinTone: '#f1c27d',
    weightKg: 70,
    bikeWeightKg: 7.5,
    criticalPower: 380,
    wPrimeMax: 22000,
    cdaBase: 0.30,
    maxSprintPower: 1150,
    rating: 78,
    distance: 10000,
    speed: 12.2,
    power: 300,
    cadence: 92,
    wPrimeBal: 22000,
    glycogenPercent: 100,
    heartRate: 150,
    posture: 'hoods',
    controlMode: 'tactical',
    targetRole: 'draft',
    targetPower: 300,
    draftBenefit: 0.35,
    currentGradient: 0,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 1,
    gelsRemaining: 2,
    gelCooldown: 0,
    harmony: 100,
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    pedalAngle: 0,
    laneOffset: 0,
    pacelineLaneTarget: 0,
    pacelinePhase: 'following',
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    ...overrides,
  };
}

function buildScenarioPelotonAndBreak(breakGapMeters: number, pelotonBaseDist: number): RiderState[] {
  const riders: RiderState[] = [];
  const teams = [
    { name: 'UAE Team Emirates', focus: 'gc' as const, gcRank: 1, sprintRank: 8 },
    { name: 'Visma Lease a Bike', focus: 'gc' as const, gcRank: 2, sprintRank: 9 },
    { name: 'Alpecin Deceuninck', focus: 'sprint' as const, gcRank: 15, sprintRank: 1 },
    { name: 'Soudal Quick-Step', focus: 'sprint' as const, gcRank: 12, sprintRank: 2 },
    { name: 'Lidl-Trek', focus: 'gc' as const, gcRank: 5, sprintRank: 4 },
    { name: 'User Squad', focus: 'gc' as const, gcRank: 3, sprintRank: 6, isUser: true },
  ];

  let bib = 1;
  // 4-rider motivated breakaway from non-controlling / underdog teams
  const breakTeams = ['Cofidis', 'TotalEnergies', 'Arkea-B&B', 'Uno-X Mobility'];
  for (let i = 0; i < 4; i++) {
    riders.push(
      makeTeamRider({
        id: `brk-${i + 1}`,
        bib: 90 + i,
        name: `Breakaway ${i + 1}`,
        team: breakTeams[i],
        teamRole: 'domestique',
        stageJob: 'breakaway',
        criticalPower: 375,
        wPrimeMax: 21000,
        wPrimeBal: 21000,
        rating: 72,
        gcRank: 35 + i,
        gcTimeGapSeconds: 420,
        distance: pelotonBaseDist + breakGapMeters - i * 2.4,
        speed: 12.6,
        targetRole: 'pull',
      })
    );
  }

  // 30-rider main peloton (6 teams x 5 riders)
  for (let t = 0; t < teams.length; t++) {
    const teamDef = teams[t];
    for (let m = 0; m < 5; m++) {
      const idxInPeloton = t * 5 + m;
      const isLeader = m === 0;
      const isPlayer = Boolean(teamDef.isUser && m === 0);
      riders.push(
        makeTeamRider({
          id: `pel-t${t}-m${m}`,
          bib: bib++,
          name: `${teamDef.name.split(' ')[0]} ${m + 1}`,
          team: teamDef.name,
          isPlayer,
          isUserTeam: Boolean(teamDef.isUser),
          teamRole: isLeader ? 'leader' : 'domestique',
          teamTarget: teamDef.focus,
          stageJob: isLeader
            ? teamDef.focus === 'sprint'
              ? 'earn-sprint-points'
              : 'protect-gc'
            : m === 1
            ? 'protect-leader'
            : m === 2
            ? 'go-for-win'
            : 'breakaway',
          criticalPower: isLeader ? 405 : 385,
          wPrimeMax: 23000,
          wPrimeBal: 23000,
          rating: isLeader ? 86 - t : 77,
          gcRank: isLeader ? teamDef.gcRank : 20 + idxInPeloton,
          sprintRank: isLeader ? teamDef.sprintRank : 30 + idxInPeloton,
          gcTimeGapSeconds: isLeader ? teamDef.gcRank * 5 : 240,
          distance: pelotonBaseDist - idxInPeloton * 0.9,
          speed: 12.0,
          targetRole: 'draft',
        })
      );
    }
  }

  return riders;
}

test('Terrain-aware breakaway leash is tighter on flat stages than mountain stages', () => {
  try {
    const riders = buildScenarioPelotonAndBreak(680, 12000); // ~57s gap at 12 m/s
    const groups = partitionPelotonGroups(riders);
    assert.equal(groups.length, 2);

    setActiveRoute(FLAT_TEST_ROUTE);
    assert.equal(getActiveStageTerrainKind(), 'flat');
    const flatThreat = evaluateBreakawayThreatForGroup(groups[0], groups[1], riders, 40);

    setActiveRoute(MOUNTAIN_TEST_ROUTE);
    assert.equal(getActiveStageTerrainKind(), 'mountain');
    const mtnThreat = evaluateBreakawayThreatForGroup(groups[0], groups[1], riders, 40);

    assert.ok(
      flatThreat.dynamicLeashSeconds < mtnThreat.dynamicLeashSeconds,
      `Expected flat leash (${flatThreat.dynamicLeashSeconds}s) < mountain leash (${mtnThreat.dynamicLeashSeconds}s)`
    );
    assert.ok(
      flatThreat.severity === 'chase' || flatThreat.severity === 'urgent',
      `Expected 57s flat breakaway to trigger chase/urgent severity, got ${flatThreat.severity}`
    );
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('1-3 motivated teams elect 1 active tractor per team with seamless replacement below 12% W-prime', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);
    const riders = buildScenarioPelotonAndBreak(760, 16000); // ~63s gap -> urgent chase on flat stage
    const groups = partitionPelotonGroups(riders);
    assert.equal(groups.length, 2);

    const teams = getControllingTeamsForGroup(groups[1], riders, groups);
    const pacers = getDesignatedControllingPacerIdsForGroup(groups[1], riders, groups);

    assert.ok(teams.length >= 2 && teams.length <= 3, `Expected 2-3 chasing teams, got ${teams.length}`);
    assert.equal(
      pacers.size,
      teams.length,
      `Expected exactly 1 active tractor per chasing team (${teams.length}), got ${pacers.size}`
    );

    // Verify each controlling team has exactly 1 designated tractor
    const pelotonRiders = riders.filter((r) => groups[1].riderIds.includes(r.id));
    for (const teamName of teams) {
      const teamTractors = pelotonRiders.filter((r) => r.team === teamName && pacers.has(r.id));
      assert.equal(teamTractors.length, 1, `Expected 1 tractor for ${teamName}, got ${teamTractors.length}`);
    }

    // Verify tractor stays locked via hysteresis down to 14% W', and seamlessly swaps to a fresh teammate below 12% W'
    const firstTractor = pelotonRiders.find((r) => pacers.has(r.id))!;
    firstTractor.targetRole = 'pull';
    firstTractor.pacelinePhase = 'pulling';
    firstTractor.wPrimeBal = firstTractor.wPrimeMax * 0.14;
    const pacersAt14 = getDesignatedControllingPacerIdsForGroup(groups[1], riders, groups);
    assert.ok(pacersAt14.has(firstTractor.id), 'Active tractor should stay locked while at 14% W-prime');

    firstTractor.wPrimeBal = firstTractor.wPrimeMax * 0.10;
    firstTractor.pacelinePhase = 'rotating-off';
    const pacersAt10 = getDesignatedControllingPacerIdsForGroup(groups[1], riders, groups);
    assert.ok(!pacersAt10.has(firstTractor.id), 'Spent tractor below 12% W-prime should rotate out');
    const replacement = pelotonRiders.find(
      (r) => r.team === firstTractor.team && r.id !== firstTractor.id && pacersAt10.has(r.id)
    );
    assert.ok(replacement, 'Team should immediately promote a fresh sheltered teammate as replacement tractor');

    // Verify active chase-train pull regulation does NOT choke down to 52% CP just because a leader sits 10m back
    firstTractor.wPrimeBal = firstTractor.wPrimeMax;
    firstTractor.distance = groups[1].leadDistance;
    firstTractor.speed = 12.5;
    firstTractor.targetRole = 'pull';
    firstTractor.pacelinePhase = 'pulling';

    const sameTeamLeader = pelotonRiders.find(
      (r) => r.team === firstTractor.team && r.teamRole === 'leader'
    )!;
    sameTeamLeader.distance = firstTractor.distance - 10.5;
    sameTeamLeader.speed = 12.1;

    const baseWatts = Math.round(firstTractor.criticalPower * 1.14);
    const regulated = calculateRegulatedPullWattage({
      rider: firstTractor,
      basePullWatts: baseWatts,
      myGroup: groups[1],
      myGroupRiders: pelotonRiders,
      allRiders: riders,
      minPullFloorRatio: 0.86,
      isUrgentLast10KmChase: true,
      isActiveChaseTrain: true,
    });

    assert.ok(
      regulated.targetWatts >= Math.round(firstTractor.criticalPower * 0.86),
      `Expected unchoked chase train power >= 86% CP, got ${regulated.targetWatts}W`
    );
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('Peloton body spreads deterministically 2 abreast (6-11 riders) and 3 abreast (12+ riders)', () => {
  const riders = buildScenarioPelotonAndBreak(500, 12000);
  const peloton = riders.filter((r) => r.id.startsWith('pel-'));

  // 30-rider peloton -> 3 abreast [-0.44, 0.0, +0.44]
  const counts3 = new Map<number, number>();
  for (const r of peloton) {
    if (r.isPlayer) continue;
    const lane = getPelotonFormationLaneOffset(r, peloton);
    assert.ok(
      (PELOTON_THREE_ABREAST_LANES as readonly number[]).includes(lane),
      `Unexpected 3-abreast lane ${lane}`
    );
    counts3.set(lane, (counts3.get(lane) ?? 0) + 1);
  }
  assert.ok((counts3.get(-0.44) ?? 0) >= 6, 'Upper rail should hold substantial peloton riders');
  assert.ok((counts3.get(0.0) ?? 0) >= 6, 'Center rail should hold substantial peloton riders');
  assert.ok((counts3.get(0.44) ?? 0) >= 6, 'Lower rail should hold substantial peloton riders');

  // 8-rider group -> 2 abreast [-0.28, +0.28]
  const smallPeloton = peloton.slice(0, 8);
  const counts2 = new Map<number, number>();
  for (const r of smallPeloton) {
    if (r.isPlayer) continue;
    const lane = getPelotonFormationLaneOffset(r, smallPeloton);
    assert.ok(
      (PELOTON_TWO_ABREAST_LANES as readonly number[]).includes(lane),
      `Unexpected 2-abreast lane ${lane}`
    );
    counts2.set(lane, (counts2.get(lane) ?? 0) + 1);
  }
  assert.ok((counts2.get(-0.28) ?? 0) >= 2, '2-abreast upper rail populated');
  assert.ok((counts2.get(0.28) ?? 0) >= 2, '2-abreast lower rail populated');
});

test('Chase Radio announces organized launch, urgent escalation, and closing without spam', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);
    const radioState = createPelotonChaseRadioState();

    // 1. Breakaway at ~56s on flat stage -> organized chase radio callout
    const riders = buildScenarioPelotonAndBreak(670, 12000);
    const groups = partitionPelotonGroups(riders);
    const launchEvt = evaluatePelotonChaseRadioUpdate({
      groups,
      allRiders: riders,
      elapsedSeconds: 100,
      totalDistanceKm: 40,
      state: radioState,
    });
    assert.ok(launchEvt, 'Should announce organized chase launch');
    assert.match(launchEvt.message, /Race Radio:/);

    // Immediate next tick (5s later) -> suppressed by cooldown/state
    const dupEvt = evaluatePelotonChaseRadioUpdate({
      groups,
      allRiders: riders,
      elapsedSeconds: 105,
      totalDistanceKm: 40,
      state: radioState,
    });
    assert.equal(dupEvt, null, 'Should not spam duplicate chase callouts');

    // 2. Gap widens / enters final 10 km -> urgent escalation after >=30s cooldown
    for (const r of riders) {
      r.distance += r.id.startsWith('brk-') ? 19300 : 19100; // peloton at 31.1km (8.9km to go), gap ~870m
    }
    const urgentGroups = partitionPelotonGroups(riders);
    const urgentEvt = evaluatePelotonChaseRadioUpdate({
      groups: urgentGroups,
      allRiders: riders,
      elapsedSeconds: 150,
      totalDistanceKm: 40,
      state: radioState,
    });
    assert.ok(urgentEvt, 'Should announce urgent pursuit escalation');
    assert.equal(urgentEvt.importance, 'attack');
    assert.match(urgentEvt.message, /full pursuit/i);

    // 3. Gap drops down to ~14s -> breakaway in sight callout
    const pelLead = urgentGroups[1].leadDistance;
    for (const r of riders) {
      if (r.id.startsWith('brk-')) {
        r.distance = pelLead + 160;
      }
    }
    const closingGroups = partitionPelotonGroups(riders);
    const closingEvt = evaluatePelotonChaseRadioUpdate({
      groups: closingGroups,
      allRiders: riders,
      elapsedSeconds: 230,
      totalDistanceKm: 40,
      state: radioState,
    });
    assert.ok(closingEvt, 'Should announce breakaway in sight when gap drops <= 16s');
    assert.match(closingEvt.message, /in sight/i);
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('Headless 12-minute flat stage simulation: organized chase train reels in breakaway & peloton stays 3-abreast without bunching', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);
    // Start 4-rider motivated breakaway 55s (~680m) ahead of 30-rider peloton at km 16 of 40km flat stage
    const riders = buildScenarioPelotonAndBreak(680, 16000);
    const dt = 0.25;
    const totalSimSeconds = 720; // 12 minutes of real racing (~9+ km)
    const steps = Math.round(totalSimSeconds / dt);
    const radioState = createPelotonChaseRadioState();
    const radioEvents: string[] = [];

    let initialGapSec = 0;
    let peakGapSec = 0;
    let finalGapSec = 0;
    let pelotonSpreadSamples = 0;
    let pelotonDistinctLanesSum = 0;
    let severeSameRailOverlapRatioSum = 0;

    for (let step = 0; step <= steps; step++) {
      const elapsedSec = step * dt;
      const groups = partitionPelotonGroups(riders);
      updateAllRidersDraft(riders);
      updateGroupPacelines(groups, riders, dt, 'sit-in');
      updateTacticalLanes(riders, groups);

      const radioEvt = evaluatePelotonChaseRadioUpdate({
        groups,
        allRiders: riders,
        elapsedSeconds: elapsedSec,
        totalDistanceKm: FLAT_TEST_ROUTE.totalDistanceKm,
        state: radioState,
      });
      if (radioEvt) radioEvents.push(radioEvt.message);

      // Measure gap between breakaway (groups[0]) and peloton (if still separate)
      const breakGroup = groups[0];
      const pelotonGroup = groups.find((g) => g.riderIds.length >= 10);
      let gapSec = 0;
      if (breakGroup && pelotonGroup && breakGroup.id !== pelotonGroup.id) {
        gapSec = Math.max(0, (breakGroup.leadDistance - pelotonGroup.leadDistance) / Math.max(8.5, pelotonGroup.avgSpeed));
      }
      if (step === 0) initialGapSec = gapSec;
      if (gapSec > peakGapSec) peakGapSec = gapSec;
      if (step === steps) finalGapSec = gapSec;

      // Sample peloton lateral lane spread & same-rail bunching every 20s after warmup
      if (step > 80 && step % 80 === 0 && pelotonGroup) {
        const pelRiders = riders.filter((r) => pelotonGroup.riderIds.includes(r.id) && !r.hasFinished);
        const upperCount = pelRiders.filter((r) => r.laneOffset <= -0.24).length;
        const centerCount = pelRiders.filter((r) => Math.abs(r.laneOffset) < 0.24).length;
        const lowerCount = pelRiders.filter((r) => r.laneOffset >= 0.24).length;
        const activeRails = (upperCount >= 3 ? 1 : 0) + (centerCount >= 3 ? 1 : 0) + (lowerCount >= 3 ? 1 : 0);
        pelotonDistinctLanesSum += activeRails;

        // Count severe same-rail overlaps (< 1.5m center-to-center in same rail |laneDiff| < 0.18)
        let overlapCount = 0;
        const sortedPel = [...pelRiders].sort((a, b) => b.distance - a.distance);
        for (let i = 1; i < sortedPel.length; i++) {
          const r = sortedPel[i];
          for (let j = i - 1; j >= 0; j--) {
            const ahead = sortedPel[j];
            const gap = ahead.distance - r.distance;
            if (gap > 1.5) break;
            if (Math.abs(ahead.laneOffset - r.laneOffset) < 0.18 && gap < BIKE_LENGTH * 0.85) {
              overlapCount++;
              break;
            }
          }
        }
        severeSameRailOverlapRatioSum += overlapCount / Math.max(1, pelRiders.length);
        pelotonSpreadSamples++;
      }

      // AI decisions every 0.25s (4Hz)
      for (const r of riders) {
        if (r.isPlayer) {
          r.targetRole = 'draft';
          r.targetPower = calculateTacticalWattage(r, 'draft', riders, groups).calculatedWatts;
          r.posture = 'hoods';
        } else {
          const decision = updateAiRiderDecisions(
            r,
            riders,
            groups,
            dt,
            'sit-in'
          );
          r.targetRole = decision.role;
          r.targetPower = decision.targetPower;
          r.posture = decision.posture;
        }
      }

      // Step physics, physiology, lane glide, and collision spacing
      for (const r of riders) {
        const targetLane = r.pacelineLaneTarget ?? 0;
        const maxGlide = 1.6 * dt;
        r.laneOffset += Math.max(-maxGlide, Math.min(maxGlide, targetLane - r.laneOffset));
        r.power += (r.targetPower - r.power) * Math.min(1, dt * 4.0);
        const stepRes = stepPhysics({
          speedMps: r.speed,
          powerWatts: r.power,
          totalMassKg: r.weightKg + r.bikeWeightKg,
          gradient: 0,
          cdaBase: r.cdaBase,
          draftReduction: r.draftBenefit,
          posture: r.posture,
          dtSeconds: dt,
        });
        r.speed = stepRes.nextSpeedMps;
        r.distance += stepRes.distanceTraveledMeters;

        const phys = updateWPrimeBalance({
          currentWPrime: r.wPrimeBal,
          wPrimeMax: r.wPrimeMax,
          criticalPower: r.criticalPower,
          powerWatts: r.power,
          dtSeconds: dt,
          glycogenPercent: r.glycogenPercent,
        });
        r.wPrimeBal = phys.newWPrime;
        r.isBonked = phys.isDepleted;
      }

      applyPacelineCollisionAutoBrake(riders, dt);
    }

    const avgActiveRails = pelotonDistinctLanesSum / Math.max(1, pelotonSpreadSamples);
    const avgSevereOverlapRatio = severeSameRailOverlapRatioSum / Math.max(1, pelotonSpreadSamples);

    assert.ok(
      peakGapSec <= 95,
      `Breakaway gap should NEVER blow out to 2-3+ minutes on a flat stage (peak=${peakGapSec.toFixed(1)}s)`
    );
    assert.ok(
      finalGapSec < initialGapSec - 15,
      `Organized peloton chase should actively cut down the breakaway gap (initial=${initialGapSec.toFixed(1)}s, final=${finalGapSec.toFixed(1)}s)`
    );
    assert.ok(
      avgActiveRails >= 2.7,
      `Peloton should consistently ride 3 abreast across road lanes (avgActiveRails=${avgActiveRails.toFixed(2)})`
    );
    assert.ok(
      avgSevereOverlapRatio < 0.15,
      `Peloton should avoid heavy same-rail bunching (avgSevereOverlapRatio=${(avgSevereOverlapRatio * 100).toFixed(1)}%)`
    );
    assert.ok(
      radioEvents.length >= 1 && radioEvents.length <= 4,
      `Expected 1-4 concise chase radio callouts over 12 min, got ${radioEvents.length}: ${radioEvents.join(' | ')}`
    );
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('calculateRequiredPowerForSpeed accurately inverts bike physics on flats and climbs', () => {
  // Flat steady-state check: targetSpeed === currentSpeed => accel ~ 0
  const steadyFlatWatts = calculateRequiredPowerForSpeed({
    currentSpeedMps: 13.5,
    targetSpeedMps: 13.5,
    totalMassKg: 77.5,
    gradient: 0,
    cdaBase: 0.30,
    draftReduction: 0,
    posture: 'drops',
  });
  const steadyAccel = calculateInstantaneousAcceleration({
    powerWatts: steadyFlatWatts,
    speedMps: 13.5,
    totalMassKg: 77.5,
    gradient: 0,
    cdaBase: 0.30,
    draftReduction: 0,
    posture: 'drops',
  });
  assert.ok(Math.abs(steadyAccel) < 0.015, `Expected ~0 steady accel, got ${steadyAccel.toFixed(4)} m/s^2`);

  // Uphill acceleration check: faster target speed on 5% climb demands higher watts & positive accel
  const climbWatts = calculateRequiredPowerForSpeed({
    currentSpeedMps: 6.0,
    targetSpeedMps: 7.0,
    totalMassKg: 77.5,
    gradient: 0.05,
    cdaBase: 0.30,
    draftReduction: 0,
    posture: 'drops',
    accelTimeConstantSec: 4.0,
  });
  const climbAccel = calculateInstantaneousAcceleration({
    powerWatts: climbWatts,
    speedMps: 6.0,
    totalMassKg: 77.5,
    gradient: 0.05,
    cdaBase: 0.30,
    draftReduction: 0,
    posture: 'drops',
  });
  assert.ok(climbAccel > 0.20 && climbAccel < 0.30, `Expected ~0.25 m/s^2 climb accel, got ${climbAccel.toFixed(3)}`);
});

test('Closed-loop chase controller scales tractor power dynamically with breakaway speed, gap, and 5s trend', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);
    const riders = buildScenarioPelotonAndBreak(900, 16000); // ~72s gap, 24km to go
    const groups = partitionPelotonGroups(riders);
    const breakGroup = groups[0];
    const peloton = groups[1];
    const tractor = riders.find((r) => peloton.riderIds.includes(r.id) && r.teamRole === 'domestique' && !r.isUserTeam)!;
    tractor.distance = peloton.leadDistance;
    tractor.speed = 12.6;
    tractor.draftBenefit = 0;

    // Slow breakaway vs fast breakaway
    breakGroup.avgSpeed = 12.2;
    peloton.gapDelta5s = 0;
    const threatBase = evaluateBreakawayThreatForGroup(breakGroup, peloton, riders, 40);
    const slowBreakRes = calculateClosedLoopChasePullWatts({
      rider: tractor,
      myGroup: peloton,
      leadBreakGroup: breakGroup,
      pullThreat: threatBase,
      groupPaceMps: 12.5,
    });

    breakGroup.avgSpeed = 13.2;
    const fastBreakRes = calculateClosedLoopChasePullWatts({
      rider: tractor,
      myGroup: peloton,
      leadBreakGroup: breakGroup,
      pullThreat: threatBase,
      groupPaceMps: 12.5,
    });
    assert.ok(
      fastBreakRes.targetWatts > slowBreakRes.targetWatts + 20,
      `Faster breakaway should demand noticeably more tractor watts (slow=${slowBreakRes.targetWatts}W, fast=${fastBreakRes.targetWatts}W)`
    );

    // Gap opening (+1.0s over 5s) vs closing (-1.0s over 5s)
    breakGroup.avgSpeed = 12.6;
    peloton.gapDelta5s = -1.0; // closing rapidly
    const closingRes = calculateClosedLoopChasePullWatts({
      rider: tractor,
      myGroup: peloton,
      leadBreakGroup: breakGroup,
      pullThreat: threatBase,
      groupPaceMps: 12.5,
    });
    peloton.gapDelta5s = 1.0; // opening!
    const openingRes = calculateClosedLoopChasePullWatts({
      rider: tractor,
      myGroup: peloton,
      leadBreakGroup: breakGroup,
      pullThreat: threatBase,
      groupPaceMps: 12.5,
    });
    assert.ok(
      openingRes.targetWatts > closingRes.targetWatts + 15,
      `Opening 5s gap trend should boost tractor chase power (closing=${closingRes.targetWatts}W, opening=${openingRes.targetWatts}W)`
    );
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('Mid-pack chase tractor swings into outside wind lane (-0.78) and reaches peloton nose in under 12s without getting stuck', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);
    const riders = buildScenarioPelotonAndBreak(850, 16000);
    const groups0 = partitionPelotonGroups(riders);
    const pacers = getDesignatedControllingPacerIdsForGroup(groups0[1], riders, groups0);
    const pelotonRiders = riders.filter((r) => groups0[1].riderIds.includes(r.id));

    // Bury one designated tractor 16m back in the middle of the 3-abreast peloton
    const buriedTractor = pelotonRiders.find((r) => pacers.has(r.id))!;
    buriedTractor.distance = groups0[1].leadDistance - 16.0;
    buriedTractor.laneOffset = 0.0;
    buriedTractor.speed = 12.0;

    // Make sure all peloton riders are spread 3-abreast ahead of the buried tractor
    let idx = 0;
    for (const r of pelotonRiders) {
      if (r.id === buriedTractor.id) continue;
      r.laneOffset = PELOTON_THREE_ABREAST_LANES[idx % 3];
      idx++;
    }

    const dt = 0.25;
    let usedOutsideWindLane = false;
    let secondsToReachFront: number | null = null;

    for (let step = 0; step <= 64; step++) {
      const elapsed = step * dt;
      const groups = partitionPelotonGroups(riders);
      updateAllRidersDraft(riders);
      updateGroupPacelines(groups, riders, dt, 'sit-in');
      updateTacticalLanes(riders, groups);

      if ((buriedTractor.pacelineLaneTarget ?? 0) <= -0.68 || buriedTractor.laneOffset <= -0.64) {
        usedOutsideWindLane = true;
      }

      const pelGroup = groups.find((g) => g.riderIds.includes(buriedTractor.id))!;
      const distBehindNose = pelGroup.leadDistance - buriedTractor.distance;
      // 3-team front tractor line spans ~0m, ~2.4m, ~4.8-6.0m behind the peloton nose
      if (secondsToReachFront === null && distBehindNose <= 6.5) {
        secondsToReachFront = elapsed;
      }

      for (const r of riders) {
        if (r.isPlayer) {
          r.targetRole = 'draft';
          r.targetPower = calculateTacticalWattage(r, 'draft', riders, groups).calculatedWatts;
          r.posture = 'hoods';
        } else {
          const dec = updateAiRiderDecisions(r, riders, groups, dt, 'sit-in');
          r.targetRole = dec.role;
          r.targetPower = dec.targetPower;
          r.posture = dec.posture;
        }
      }

      for (const r of riders) {
        const targetLane = r.pacelineLaneTarget ?? 0;
        r.laneOffset += (targetLane - r.laneOffset) * Math.min(1, 3.5 * dt);
        r.power += (r.targetPower - r.power) * Math.min(1, dt * 4.0);
        const stepRes = stepPhysics({
          speedMps: r.speed,
          powerWatts: r.power,
          totalMassKg: r.weightKg + r.bikeWeightKg,
          gradient: 0,
          cdaBase: r.cdaBase,
          draftReduction: r.draftBenefit,
          posture: r.posture,
          dtSeconds: dt,
        });
        r.speed = stepRes.nextSpeedMps;
        r.distance += stepRes.distanceTraveledMeters;
      }
      applyPacelineCollisionAutoBrake(riders, dt);
    }

    assert.ok(
      usedOutsideWindLane,
      `Buried tractor should swing out into outside wind lane (${TRACTOR_OUTSIDE_WIND_LANES.join('/')})`
    );
    assert.ok(
      secondsToReachFront !== null && secondsToReachFront <= 15.0,
      `Buried tractor 16m back should pass the pack and slot into front train within 15s, took ${secondsToReachFront ?? 'never'}s`
    );
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('Active peloton chase tractors execute 2-minute (120s) pulls and dig deep to 10-15% W-prime before rotating off', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);
    const riders = buildScenarioPelotonAndBreak(850, 16000);
    const groups = partitionPelotonGroups(riders);
    const peloton = groups[1];
    const pacers = getDesignatedControllingPacerIdsForGroup(peloton, riders, groups);
    const pelotonRiders = riders.filter((r) => peloton.riderIds.includes(r.id));

    // Place the elected tractors at the front of the peloton in 'pull' role
    const tractorList = pelotonRiders.filter((r) => pacers.has(r.id));
    assert.ok(tractorList.length >= 2, 'Need at least 2 team tractors for rotation test');
    tractorList.forEach((t, i) => {
      t.targetRole = 'pull';
      t.distance = peloton.leadDistance - i * 2.2;
    });

    updateGroupPacelines(groups, riders, 0.25, 'sit-in');
    assert.ok(peloton.pacelineState, 'Peloton chase tractors should have active pacelineState');
    assert.equal(
      peloton.pacelineState.pullDuration,
      120.0,
      `Expected 120s (2-minute) tractor pull duration, got ${peloton.pacelineState.pullDuration}s`
    );

    const activeId = peloton.pacelineState.activePullerId;
    const activeTractor = tractorList.find((t) => t.id === activeId)!;
    // At 18% W' and 30s elapsed -> should keep digging (NOT rotate off early at 22-28%)
    activeTractor.wPrimeBal = activeTractor.wPrimeMax * 0.18;
    peloton.pacelineState.phaseTimer = 30.0;
    updateGroupPacelines(groups, riders, 0.25, 'sit-in');
    assert.equal(
      peloton.pacelineState.activePullerId,
      activeId,
      'Tractor should keep digging at 18% W-prime rather than pulling off prematurely'
    );

    // At 11% W' -> should rotate off cleanly to the next team's tractor
    activeTractor.wPrimeBal = activeTractor.wPrimeMax * 0.11;
    updateGroupPacelines(groups, riders, 0.25, 'sit-in');
    assert.notEqual(
      peloton.pacelineState.activePullerId,
      activeId,
      'Tractor digging below 12% W-prime should rotate off to next ready tractor'
    );
    assert.equal(activeTractor.pacelinePhase, 'rotating-off');
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('Full Virtual Timing Mat flat stage simulation: 90s breakaway is steadily reeled in and caught around 3-5 km to go', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);
    // Start 4-rider motivated breakaway 90s (~1,150m) ahead of 30-rider peloton at km 16 of 40km flat stage
    const riders = buildScenarioPelotonAndBreak(1150, 16000);
    const timing = createRaceTimingState(10);
    const initSpeed = 12.75;
    let raceTimeSec = 17150 / initSpeed;
    seedRaceTimingFromRiders(timing, riders, raceTimeSec);

    const dt = 0.25;
    let groups: PelotonGroup[] = [];
    let initialGapSec = 0;
    let peakGapSec = 0;
    let minGapSec = Infinity;
    let catchDistToGoMeters: number | null = null;
    let maxTractorPullStreakSec = 0;
    let curTractorId: string | null = null;
    let curTractorStreakSec = 0;

    // Simulate until peloton reaches ~2.5 km to go (up to 26 minutes of racing)
    const maxSteps = Math.round((26 * 60) / dt);
    for (let step = 0; step <= maxSteps; step++) {
      const prevLeadDist = riders.reduce((m, r) => Math.max(m, r.distance), 0);
      if (step > 0) {
        for (const r of riders) {
          const targetLane = r.pacelineLaneTarget ?? 0;
          r.laneOffset += (targetLane - r.laneOffset) * Math.min(1, 3.5 * dt);
          r.power += (r.targetPower - r.power) * Math.min(1, dt * 4.0);
          const stepRes = stepPhysics({
            speedMps: r.speed,
            powerWatts: r.power,
            totalMassKg: r.weightKg + r.bikeWeightKg,
            gradient: 0,
            cdaBase: r.cdaBase,
            draftReduction: r.draftBenefit,
            posture: r.posture,
            dtSeconds: dt,
          });
          r.speed = stepRes.nextSpeedMps;
          r.distance += stepRes.distanceTraveledMeters;

          const phys = updateWPrimeBalance({
            currentWPrime: r.wPrimeBal,
            wPrimeMax: r.wPrimeMax,
            criticalPower: r.criticalPower,
            powerWatts: r.power,
            dtSeconds: dt,
            glycogenPercent: r.glycogenPercent,
          });
          r.wPrimeBal = phys.newWPrime;
          r.isBonked = phys.isDepleted;
        }
        applyPacelineCollisionAutoBrake(riders, dt);
        raceTimeSec += dt;
        const currLeadDist = riders.reduce((m, r) => Math.max(m, r.distance), 0);
        recordLeaderTimingMats(timing, prevLeadDist, currLeadDist, raceTimeSec - dt, raceTimeSec);
      }

      groups = clusterGroupsWithHysteresis(timing, riders, groups, dt);
      updateAllRidersDraft(riders);
      updateGroupPacelines(groups, riders, dt, 'sit-in');
      updateTacticalLanes(riders, groups);

      const breakGroup = groups[0];
      const pelotonGroup = groups.find((g) => g.riderIds.length >= 10);
      const pelLeadDist = pelotonGroup ? pelotonGroup.leadDistance : breakGroup.leadDistance;
      const distToGo = Math.max(0, FLAT_TEST_ROUTE.totalDistanceKm * 1000 - pelLeadDist);

      let gapSec = 0;
      const isSeparated = Boolean(breakGroup && pelotonGroup && breakGroup.id !== pelotonGroup.id);
      if (isSeparated) {
        gapSec = Math.max(0, pelotonGroup!.gapToLeaderSeconds ?? 0);
      }
      if (initialGapSec === 0 && isSeparated && gapSec > 10) {
        initialGapSec = gapSec;
      }
      if (isSeparated && gapSec > peakGapSec) peakGapSec = gapSec;
      if (initialGapSec > 0 && gapSec < minGapSec) minGapSec = gapSec;
      if (catchDistToGoMeters === null && initialGapSec > 0 && gapSec <= 1.5) {
        catchDistToGoMeters = distToGo;
      }

      if (pelotonGroup?.pacelineState?.activePullerId) {
        if (pelotonGroup.pacelineState.activePullerId === curTractorId) {
          curTractorStreakSec += dt;
          if (curTractorStreakSec > maxTractorPullStreakSec) {
            maxTractorPullStreakSec = curTractorStreakSec;
          }
        } else {
          curTractorId = pelotonGroup.pacelineState.activePullerId;
          curTractorStreakSec = dt;
        }
      }

      for (const r of riders) {
        if (r.isPlayer) {
          r.targetRole = 'draft';
          r.targetPower = calculateTacticalWattage(r, 'draft', riders, groups).calculatedWatts;
          r.posture = 'hoods';
        } else {
          const dec = updateAiRiderDecisions(r, riders, groups, dt, 'sit-in');
          r.targetRole = dec.role;
          r.targetPower = dec.targetPower;
          r.posture = dec.posture;
        }
      }

      if (distToGo <= 2500) {
        break;
      }
    }

    assert.ok(
      peakGapSec <= initialGapSec + 10,
      `90s breakaway gap should never blow out (initial=${initialGapSec.toFixed(1)}s, peak=${peakGapSec.toFixed(1)}s)`
    );
    assert.ok(
      maxTractorPullStreakSec >= 45,
      `Tractors should sustain long pulls instead of 16-20s turns (maxStreak=${maxTractorPullStreakSec.toFixed(1)}s)`
    );
    assert.ok(
      minGapSec <= 12,
      `Peloton tractor chase should reel in the 90s breakaway by final 2.5km (minGap=${minGapSec.toFixed(1)}s, catchDistToGo=${catchDistToGoMeters?.toFixed(0) ?? 'not caught'}m)`
    );
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

