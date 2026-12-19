/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { CourseRoute, PelotonGroup, RiderState } from './types.ts';
import { setActiveRoute, CLASSIC_ROUTE, buildRouteFromSectors, getGradientAtDistance } from './track.ts';
import { buildDefaultStageRaceTeamSelection, createCustomTeamPeloton } from './roster.ts';
import { applyStageJobsToPeloton } from './stageTactics.ts';
import {
  evaluateBreakawayThreatForGroup,
  evaluatePelotonChaseState,
  updatePelotonGroupChaseStates,
  CHASE_STATE_EVAL_INTERVAL_SEC,
  getActiveStageTerrainKind,
  getControllingTeamsForGroup,
  getDesignatedControllingPacerIdsForGroup,
  getPelotonFormationLaneOffset,
  findPreferredTeammateWheelAhead,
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
    lane3dM: 0,
    pacelineLaneTargetM: 0,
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

test('Multi-team chase coalition elects 1-2 active domestiques per team with seamless replacement below 10% W-prime', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);
    const riders = buildScenarioPelotonAndBreak(760, 16000); // ~63s gap, 24km to go -> URGENT chase on flat stage
    const groups = partitionPelotonGroups(riders);
    assert.equal(groups.length, 2);

    const teams = getControllingTeamsForGroup(groups[1], riders, groups);
    const pacers = getDesignatedControllingPacerIdsForGroup(groups[1], riders, groups);

    assert.ok(teams.length >= 2 && teams.length <= 5, `Expected 2-5 chasing coalition teams, got ${teams.length}`);
    assert.ok(
      pacers.size >= teams.length && pacers.size <= teams.length * 2,
      `Expected 1-2 active domestiques per coalition team (${teams.length}..${teams.length * 2}), got ${pacers.size}`
    );

    // Verify each controlling team has 1-2 designated non-leader domestiques
    const pelotonRiders = riders.filter((r) => groups[1].riderIds.includes(r.id));
    for (const teamName of teams) {
      const teamTractors = pelotonRiders.filter((r) => r.team === teamName && pacers.has(r.id));
      assert.ok(
        teamTractors.length >= 1 && teamTractors.length <= 2,
        `Expected 1-2 tractors for ${teamName}, got ${teamTractors.length}`
      );
      assert.ok(
        teamTractors.every((r) => r.teamRole === 'domestique'),
        `Protected leaders should never be elected as front chase tractors for ${teamName}`
      );
    }

    // Verify tractor stays locked via hysteresis down to 14% W', and seamlessly swaps to a fresh teammate below 10% W'
    const firstTractor = pelotonRiders.find((r) => pacers.has(r.id))!;
    firstTractor.targetRole = 'pull';
    firstTractor.pacelinePhase = 'pulling';
    firstTractor.wPrimeBal = firstTractor.wPrimeMax * 0.14;
    const pacersAt14 = getDesignatedControllingPacerIdsForGroup(groups[1], riders, groups);
    assert.ok(pacersAt14.has(firstTractor.id), 'Active tractor should stay locked while at 14% W-prime');

    firstTractor.wPrimeBal = firstTractor.wPrimeMax * 0.09;
    firstTractor.pacelinePhase = 'rotating-off';
    const pacersAt09 = getDesignatedControllingPacerIdsForGroup(groups[1], riders, groups);
    assert.ok(!pacersAt09.has(firstTractor.id), 'Spent tractor below 10% W-prime should rotate out');
    const replacement = pelotonRiders.find(
      (r) => r.team === firstTractor.team && r.id !== firstTractor.id && pacersAt09.has(r.id)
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

  // 30-rider peloton -> 3 abreast [-0.98, 0.0, +0.98]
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
  assert.ok((counts3.get(-0.98) ?? 0) >= 6, 'Upper rail should hold substantial peloton riders');
  assert.ok((counts3.get(0.0) ?? 0) >= 6, 'Center rail should hold substantial peloton riders');
  assert.ok((counts3.get(0.98) ?? 0) >= 6, 'Lower rail should hold substantial peloton riders');

  // 8-rider group -> 2 abreast [-0.62, +0.62]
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
  assert.ok((counts2.get(-0.62) ?? 0) >= 2, '2-abreast upper rail populated');
  assert.ok((counts2.get(0.62) ?? 0) >= 2, '2-abreast lower rail populated');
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
        const upperCount = pelRiders.filter((r) => (r.lane3dM ?? 0) <= -0.52).length;
        const centerCount = pelRiders.filter((r) => Math.abs(r.lane3dM ?? 0) < 0.52).length;
        const lowerCount = pelRiders.filter((r) => (r.lane3dM ?? 0) >= 0.52).length;
        const activeRails = (upperCount >= 3 ? 1 : 0) + (centerCount >= 3 ? 1 : 0) + (lowerCount >= 3 ? 1 : 0);
        pelotonDistinctLanesSum += activeRails;

        // Count severe same-rail overlaps (< 1.5m center-to-center in same rail |laneDiff| < 0.40m)
        let overlapCount = 0;
        const sortedPel = [...pelRiders].sort((a, b) => b.distance - a.distance);
        for (let i = 1; i < sortedPel.length; i++) {
          const r = sortedPel[i];
          for (let j = i - 1; j >= 0; j--) {
            const ahead = sortedPel[j];
            const gap = ahead.distance - r.distance;
            if (gap > 1.5) break;
            if (Math.abs((ahead.lane3dM ?? 0) - (r.lane3dM ?? 0)) < 0.40 && gap < BIKE_LENGTH * 0.85) {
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
        const targetLane = r.pacelineLaneTargetM ?? 0;
        const maxGlide = 3.2 * dt;
        r.lane3dM = (r.lane3dM ?? 0) + Math.max(-maxGlide, Math.min(maxGlide, targetLane - (r.lane3dM ?? 0)));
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

test('Closed-loop chase controller scales tractor target speed and power dynamically with breakaway speed and gap under 3km catch target', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);
    const riders = buildScenarioPelotonAndBreak(450, 16000); // 24km to go -> Phase 2 Structured Reel-In
    const groups = partitionPelotonGroups(riders);
    const breakGroup = groups[0];
    const peloton = groups[1];
    const tractor = riders.find((r) => peloton.riderIds.includes(r.id) && r.teamRole === 'domestique' && !r.isUserTeam)!;
    tractor.criticalPower = 440;
    tractor.distance = peloton.leadDistance;
    tractor.speed = 12.2;
    tractor.draftBenefit = 0;

    // Slow breakaway vs fast breakaway -> targetSpeed and targetWatts scale strictly upward
    breakGroup.avgSpeed = 11.4;
    peloton.avgSpeed = 12.0;
    const threatSlow = evaluateBreakawayThreatForGroup(breakGroup, peloton, riders, 40);
    const slowBreakRes = calculateClosedLoopChasePullWatts({
      rider: tractor,
      myGroup: peloton,
      leadBreakGroup: breakGroup,
      pullThreat: threatSlow,
      groupPaceMps: 12.0,
    });

    breakGroup.avgSpeed = 12.8;
    const fastBreakRes = calculateClosedLoopChasePullWatts({
      rider: tractor,
      myGroup: peloton,
      leadBreakGroup: breakGroup,
      pullThreat: threatSlow,
      groupPaceMps: 12.0,
    });
    assert.ok(
      fastBreakRes.targetSpeedMps > slowBreakRes.targetSpeedMps + 1.0,
      `Faster breakaway should demand higher targetChaseSpeed (slow=${slowBreakRes.targetSpeedMps.toFixed(2)}, fast=${fastBreakRes.targetSpeedMps.toFixed(2)})`
    );
    assert.ok(
      fastBreakRes.targetWatts > slowBreakRes.targetWatts + 20,
      `Faster breakaway should demand noticeably more tractor watts (slow=${slowBreakRes.targetWatts}W, fast=${fastBreakRes.targetWatts}W)`
    );

    // Larger gap at the same distance to finish demands higher closing speed and wattage
    const wideRiders = buildScenarioPelotonAndBreak(1100, 16000);
    const wideGroups = partitionPelotonGroups(wideRiders);
    wideGroups[0].avgSpeed = 11.4;
    wideGroups[1].avgSpeed = 12.0;
    const wideTractor = wideRiders.find((r) => wideGroups[1].riderIds.includes(r.id) && r.teamRole === 'domestique' && !r.isUserTeam)!;
    wideTractor.criticalPower = 440;
    wideTractor.distance = wideGroups[1].leadDistance;
    wideTractor.speed = 12.2;
    wideTractor.draftBenefit = 0;
    const threatWide = evaluateBreakawayThreatForGroup(wideGroups[0], wideGroups[1], wideRiders, 40);
    const wideRes = calculateClosedLoopChasePullWatts({
      rider: wideTractor,
      myGroup: wideGroups[1],
      leadBreakGroup: wideGroups[0],
      pullThreat: threatWide,
      groupPaceMps: 12.0,
    });
    assert.ok(
      wideRes.targetSpeedMps > slowBreakRes.targetSpeedMps + 0.25 &&
        wideRes.targetWatts > slowBreakRes.targetWatts + 15,
      `Larger gap should demand higher closing speed & tractor watts (450m=${slowBreakRes.targetWatts}W, 1100m=${wideRes.targetWatts}W)`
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
    buriedTractor.lane3dM = 0.0;
    buriedTractor.speed = 12.0;

    // Make sure all peloton riders are spread 3-abreast ahead of the buried tractor
    let idx = 0;
    for (const r of pelotonRiders) {
      if (r.id === buriedTractor.id) continue;
      r.lane3dM = PELOTON_THREE_ABREAST_LANES[idx % 3];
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

      if (Math.abs(buriedTractor.pacelineLaneTargetM ?? 0) >= 1.45 || Math.abs(buriedTractor.lane3dM ?? 0) >= 1.35) {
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
        const targetLane = r.pacelineLaneTargetM ?? 0;
        r.lane3dM = (r.lane3dM ?? 0) + (targetLane - (r.lane3dM ?? 0)) * Math.min(1, 3.5 * dt);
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

test('Active Phase 2 Structured Reel-In chase tractors execute 30-90s pulls and peel off at 40% W-prime', () => {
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
      t.distance = peloton.leadDistance - i * 2.1;
      t.lane3dM = 0;
    });

    updateGroupPacelines(groups, riders, 0.25, 'sit-in');
    assert.ok(peloton.pacelineState, 'Peloton chase tractors should have active pacelineState');
    assert.ok(
      peloton.pacelineState.pullDuration >= 30.0 && peloton.pacelineState.pullDuration <= 90.0,
      `Expected 30-90s Phase 2 tractor pull duration, got ${peloton.pacelineState.pullDuration}s`
    );

    const activeId = peloton.pacelineState.activePullerId;
    const activeTractor = pelotonRiders.find((t) => t.id === activeId)!;
    // At 55% W' and 15s elapsed -> should keep digging
    activeTractor.wPrimeBal = activeTractor.wPrimeMax * 0.55;
    activeTractor.chasePullElapsedSec = 15.0;
    updateGroupPacelines(groups, riders, 0.25, 'sit-in');
    assert.equal(
      peloton.pacelineState.activePullerId,
      activeId,
      'Tractor should keep digging at 55% W-prime rather than pulling off prematurely'
    );

    // At <= 40% W' -> must immediately peel off laterally to slot into rear draft
    activeTractor.wPrimeBal = activeTractor.wPrimeMax * 0.39;
    updateGroupPacelines(groups, riders, 0.25, 'sit-in');
    assert.notEqual(
      peloton.pacelineState.activePullerId,
      activeId,
      'Phase 2 tractor hitting 40% W-prime should immediately peel off to next ready chaser'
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
          const targetLane = r.pacelineLaneTargetM ?? 0;
          r.lane3dM = (r.lane3dM ?? 0) + (targetLane - (r.lane3dM ?? 0)) * Math.min(1, 3.5 * dt);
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

test('3-tier Chase Urgency & Catch-Rate Trigger scales with gap, remaining distance to 3-5km catch window, 5s trend, and 15s hysteresis', () => {
  // Small gap far out (e.g. 10s @ 30 km, or 15s @ 22 km) stays CONTROLLED ("normal")
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 30, gapSeconds: 10, hasActiveBreakaway: true }).state, 'CONTROLLED');
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 22, gapSeconds: 20, hasActiveBreakaway: true }).state, 'CONTROLLED');
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 15, gapSeconds: 10, hasActiveBreakaway: true }).state, 'CONTROLLED');
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 45, gapSeconds: 180, hasActiveBreakaway: true }).state, 'CONTROLLED');
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 35, gapSeconds: 175, hasActiveBreakaway: true }).state, 'CONTROLLED');

  // Escalates to URGENT when catch rate to ~4 km target exceeds threshold or opening rapidly
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 30, gapSeconds: 40, hasActiveBreakaway: true, gapDelta5s: 0 }).state, 'CONTROLLED');
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 30, gapSeconds: 40, hasActiveBreakaway: true, gapDelta5s: 1.0 }).state, 'URGENT');
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 22, gapSeconds: 60, hasActiveBreakaway: true }).state, 'URGENT');
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 15, gapSeconds: 25, hasActiveBreakaway: true }).state, 'URGENT');
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 40, gapSeconds: 205, hasActiveBreakaway: true }).state, 'URGENT');

  // Escalates to FULL_GAS when gap demands very hard closing (e.g. 60s @ 15 km left, 45s @ 12 km left)
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 15, gapSeconds: 60, hasActiveBreakaway: true }).state, 'FULL_GAS');
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 12, gapSeconds: 45, hasActiveBreakaway: true }).state, 'FULL_GAS');
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 12, gapSeconds: 50, hasActiveBreakaway: true }).state, 'FULL_GAS');
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 40, gapSeconds: 265, hasActiveBreakaway: true }).state, 'FULL_GAS');
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 10, gapSeconds: 25, hasActiveBreakaway: true }).state, 'FULL_GAS');

  // No active breakaway -> stays CONTROLLED even inside 15 km
  assert.equal(evaluatePelotonChaseState({ kmRemaining: 10, gapSeconds: 0, hasActiveBreakaway: false }).state, 'CONTROLLED');

  // Opening 5s trend blocks premature step-down; once closing/neutral & 15s elapsed, steps down cleanly
  const heldOpening = evaluatePelotonChaseState({
    kmRemaining: 22,
    gapSeconds: 20,
    hasActiveBreakaway: true,
    gapDelta5s: 0.6,
    prevState: 'URGENT',
    elapsedSeconds: 120,
    lastEvalTimeSec: 100,
  });
  assert.equal(heldOpening.state, 'URGENT', 'Actively opening gap (+0.6s/5s) must prevent step-down');

  // Periodic 15s evaluation cadence + immediate upward escalation via updatePelotonGroupChaseStates
  const LONG_ROUTE: CourseRoute = {
    ...FLAT_TEST_ROUTE,
    id: 'test-long-flat',
    totalDistanceKm: 80,
    sectors: [{ ...FLAT_TEST_ROUTE.sectors[0], endKm: 80 }],
  };
  try {
    setActiveRoute(LONG_ROUTE);
    // Peloton at 35 km (45 km remaining), breakaway 120s ahead -> CONTROLLED
    const riders = buildScenarioPelotonAndBreak(1440, 35000);
    const groups = partitionPelotonGroups(riders);
    const peloton = groups[1];
    peloton.gapToLeaderSeconds = 120;

    updatePelotonGroupChaseStates(groups, riders, 100, 80);
    assert.equal(peloton.chaseState, 'CONTROLLED');
    assert.equal(peloton.lastChaseEvalTimeSec, 100);

    // Gap explodes past 45 * 6.5 = 292.5s only 4s later -> immediate upward escalation to FULL_GAS!
    peloton.gapToLeaderSeconds = 310;
    updatePelotonGroupChaseStates(groups, riders, 104, 80);
    assert.equal(peloton.chaseState, 'FULL_GAS');
    assert.equal(peloton.lastChaseEvalTimeSec, 104);

    // Gap drops back to 100s only 5s later (< 15s cadence) -> holds FULL_GAS until 15s window elapses
    peloton.gapToLeaderSeconds = 100;
    updatePelotonGroupChaseStates(groups, riders, 109, 80);
    assert.equal(peloton.chaseState, 'FULL_GAS');

    // Once >= CHASE_STATE_EVAL_INTERVAL_SEC (15s) passes -> de-escalates to CONTROLLED
    updatePelotonGroupChaseStates(groups, riders, 104 + CHASE_STATE_EVAL_INTERVAL_SEC, 80);
    assert.equal(peloton.chaseState, 'CONTROLLED');
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('Multi-team Chase Coalition excludes breakaway teams, auto-joins player AI domestiques unless overridden, and stays inactive in Solo Race mode', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);
    const riders = buildScenarioPelotonAndBreak(800, 16000); // 24 km remaining -> URGENT

    // Put UAE Team Emirates' domestique into the leading breakaway -> UAE MUST sit on and NOT pull
    const uaeDom = riders.find((r) => r.team === 'UAE Team Emirates' && r.teamRole === 'domestique')!;
    uaeDom.distance = riders[0].distance - 2.0;

    const playerRider = riders.find((r) => r.isPlayer)!;
    const playerAiDom = riders.find(
      (r) => r.isUserTeam && !r.isPlayer && r.teamRole === 'domestique' && r.stageJob === 'go-for-win'
    )!;

    const groups = partitionPelotonGroups(riders);
    const peloton = groups[1];
    peloton.chaseState = 'URGENT';

    // Default (no explicit Team Order): player AI domestique auto-joins coalition; UAE sits on!
    const coalitionAuto = getControllingTeamsForGroup(peloton, riders, groups, {
      allowUserTeamAutoCoalition: true,
    });
    assert.ok(!coalitionAuto.includes('UAE Team Emirates'), 'Team with a rider in the leading breakaway must sit on');
    assert.ok(coalitionAuto.includes(playerRider.team!), 'User team should auto-join URGENT coalition when no explicit Team Order is active');
    assert.ok(coalitionAuto.length >= 3, `Expected >= 3 coalition teams, got ${coalitionAuto.length}`);

    const pacersAuto = getDesignatedControllingPacerIdsForGroup(peloton, riders, groups, {
      allowUserTeamAutoCoalition: true,
    });
    assert.ok(pacersAuto.has(playerAiDom.id), 'User AI domestique should be elected into chase train when auto-coalition is enabled');
    assert.ok(!pacersAuto.has(playerRider.id), 'Protected leader must never be elected as front chase tractor');

    // Explicit Team Order active -> player AI domestiques do NOT auto-join coalition
    const coalitionExplicit = getControllingTeamsForGroup(peloton, riders, groups, {
      allowUserTeamAutoCoalition: false,
    });
    assert.ok(!coalitionExplicit.includes(playerRider.team!), 'User team must NOT auto-join coalition once explicit Team Order overrides it');

    // Solo Race mode (no teamRole leader/domestique hierarchy): coalition returns empty
    const soloRiders: RiderState[] = riders.map((r) => ({
      ...r,
      raceMode: 'rivals',
      teamRole: undefined,
      isUserTeam: r.isPlayer,
    }));
    const soloGroups = partitionPelotonGroups(soloRiders);
    const soloTeams = getControllingTeamsForGroup(soloGroups[1], soloRiders, soloGroups, {
      allowUserTeamAutoCoalition: true,
    });
    assert.equal(soloTeams.length, 0, 'Coalition chase must only apply in Team/Stage/Season modes, not Solo Race');
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('Phase 3 PANIC / FULL_GAS sacrificial domestiques pull at 115-125% CP down to 10-15% W-prime, immediately peel off on depletion/speed-sag, and leaders shelter until 0 doms & <=8km', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);
    // Place peloton at km 33 (7 km remaining -> Phase 3 PANIC) chasing a 45s breakaway
    const riders = buildScenarioPelotonAndBreak(560, 33000);
    const groups = partitionPelotonGroups(riders);
    const breakGroup = groups[0];
    const peloton = groups[1];
    peloton.chaseState = 'FULL_GAS';
    peloton.gapToLeaderSeconds = 45;
    breakGroup.avgSpeed = 12.8;

    const pacers = getDesignatedControllingPacerIdsForGroup(peloton, riders, groups);
    const pelotonRiders = riders.filter((r) => peloton.riderIds.includes(r.id));
    const tractors = pelotonRiders.filter((r) => pacers.has(r.id));
    assert.ok(tractors.length >= 2, 'Need >= 2 tractors in PANIC');

    tractors.forEach((t, i) => {
      t.targetRole = 'pull';
      t.distance = peloton.leadDistance - i * 2.1;
      t.lane3dM = 0;
      t.speed = 12.8;
    });
    peloton.avgSpeed = 12.8;
    updateGroupPacelines(groups, riders, 0.25, 'sit-in', undefined, false, false);
    const activeId = peloton.pacelineState!.activePullerId!;
    const activeTractor = pelotonRiders.find((t) => t.id === activeId)!;

    // Verify Phase 3 PANIC CP band (115%-125% CP) even when W' is down at 18% (above 10-15% peel floor)
    activeTractor.wPrimeBal = activeTractor.wPrimeMax * 0.18;
    activeTractor.isRecoveringWPrime = true; // should be overridden in PANIC!
    const threatFullGas = evaluateBreakawayThreatForGroup(breakGroup, peloton, riders, 40);
    assert.equal(threatFullGas.chaseState, 'FULL_GAS');

    const fullGasPull = calculateClosedLoopChasePullWatts({
      rider: activeTractor,
      myGroup: peloton,
      leadBreakGroup: breakGroup,
      pullThreat: threatFullGas,
      groupPaceMps: 12.8,
    });
    const cpRatio = fullGasPull.targetWatts / activeTractor.criticalPower;
    assert.ok(
      cpRatio >= 1.145 && cpRatio <= 1.255,
      `Phase 3 PANIC pull must target 115-125% CP, got ${(cpRatio * 100).toFixed(1)}%`
    );

    const decFullGas = updateAiRiderDecisions(activeTractor, riders, groups, 0.25, 'sit-in', undefined, undefined, 1.0, false);
    assert.equal(decFullGas.role, 'pull', 'Sacrificial PANIC domestique at 18% W-prime must keep pulling');

    // Anti-bottlenecking: speed sag below group avg speed while pulling forces immediate peel-off even with W' > 15%
    activeTractor.wPrimeBal = activeTractor.wPrimeMax * 0.45;
    activeTractor.speed = peloton.avgSpeed - 1.5; // sagging well below peloton speed!
    activeTractor.chasePullElapsedSec = 12.0;
    peloton.pacelineState!.phaseTimer = 12.0;
    updateGroupPacelines(groups, riders, 0.25, 'sit-in', undefined, false, false);
    assert.notEqual(
      peloton.pacelineState!.activePullerId,
      activeId,
      'Speed-sagging front puller must immediately peel off to avoid bottlenecking the peloton'
    );
    assert.equal(activeTractor.pacelinePhase, 'rotating-off');

    // Protected leader shelter gate:
    // 1) At 12 km to go with active domestiques still in the peloton -> leader stays sheltered in draft
    const vismaLeader = pelotonRiders.find((r) => r.team === 'Visma Lease a Bike' && r.teamRole === 'leader')!;
    vismaLeader.distance = peloton.leadDistance - 6.0;
    vismaLeader.speed = 12.8;
    vismaLeader.wPrimeBal = vismaLeader.wPrimeMax;
    const decLeaderSheltered = updateAiRiderDecisions(vismaLeader, riders, groups, 0.25, 'sit-in', undefined, undefined, 1.0, false);
    assert.equal(
      decLeaderSheltered.role,
      'draft',
      `Protected leader with active domestiques at 12 km to go must stay sheltered in draft, got ${decLeaderSheltered.role}`
    );

    // 2) At 6 km to go with ALL Visma domestiques dropped/removed -> leader is allowed to chase directly
    for (const r of riders) {
      if (r.team === 'Visma Lease a Bike' && r.teamRole === 'domestique') {
        r.distance = peloton.leadDistance - 500; // dropped into gruppetto
      } else if (r.id === vismaLeader.id) {
        r.distance = 34000; // 6 km to go
      } else if (peloton.riderIds.includes(r.id)) {
        r.distance = 34000 - (peloton.leadDistance - r.distance);
      } else if (breakGroup.riderIds.includes(r.id)) {
        r.distance = 34240; // ~19s ahead
      }
    }
    const lateGroups = partitionPelotonGroups(riders);
    const latePeloton = lateGroups[1];
    latePeloton.chaseState = 'FULL_GAS';
    latePeloton.gapToLeaderSeconds = 19;
    vismaLeader.distance = latePeloton.leadDistance;
    vismaLeader.wPrimeBal = vismaLeader.wPrimeMax;
    const decLeaderLastResort = updateAiRiderDecisions(vismaLeader, riders, lateGroups, 0.25, 'sit-in', undefined, undefined, 1.0, false);
    assert.ok(
      decLeaderLastResort.role === 'bridge' ||
        decLeaderLastResort.role === 'attack' ||
        decLeaderLastResort.role === 'pull',
      `Isolated leader inside 8 km with 0 domestiques should be permitted to chase directly, got ${decLeaderLastResort.role}`
    );
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('Flat and rolling speed verification: rotating 4-rider domestique chase train sustains 3-5+ km/h higher speed than comparable solo attacker with ~30-44% draft savings in wheels 2-4', () => {
  const simulateTerrain = (gradientAtDist: (distMeters: number) => number) => {
    const solo = makeTeamRider({
      id: 'solo-attacker',
      name: 'Solo Attacker',
      bib: 1,
      team: 'BreakTeam',
      teamRole: 'leader',
      criticalPower: 380,
      wPrimeMax: 20000,
      wPrimeBal: 20000,
      distance: 10000,
      speed: 12.2,
      power: 361,
      targetPower: 361,
      posture: 'drops',
      targetRole: 'attack',
    });

    // 4-rider domestique chase train positioned 1 km behind so solo & train don't draft each other
    const train: RiderState[] = Array.from({ length: 4 }, (_, i) =>
      makeTeamRider({
        id: `train-dom-${i + 1}`,
        name: `Train Dom ${i + 1}`,
        bib: 10 + i,
        team: `ChaseTeam-${i + 1}`,
        teamRole: 'domestique',
        criticalPower: 380,
        wPrimeMax: 22000,
        wPrimeBal: 22000,
        distance: 9000 - i * 2.15,
        speed: 12.8,
        power: i === 0 ? 418 : 275,
        targetPower: i === 0 ? 418 : 275,
        posture: 'drops',
        targetRole: i === 0 ? 'pull' : 'draft',
        pacelinePhase: i === 0 ? 'pulling' : 'following',
        lane3dM: 0,
      })
    );

    const dt = 0.25;
    const totalSimSec = 240; // 4 minutes (3 full 75s rotations)
    const steps = Math.round(totalSimSec / dt);
    const soloStartDist = solo.distance;
    const trainStartDist = train[0].distance;
    let draftSamples = 0;
    let draftSum = 0;

    let activeIdx = 0;
    let turnTimer = 0;

    for (let step = 0; step < steps; step++) {
      turnTimer += dt;
      if (turnTimer >= 75) {
        // Rotate front puller cleanly to back of the 4-rider train
        const prev = train[activeIdx];
        prev.pacelinePhase = 'following';
        prev.targetRole = 'draft';
        activeIdx = (activeIdx + 1) % train.length;
        train[activeIdx].pacelinePhase = 'pulling';
        train[activeIdx].targetRole = 'pull';
        // Re-order train slots cleanly around active front rider (simulating crisp through-and-off rotation)
        const leadDist = Math.max(...train.map((r) => r.distance));
        for (let k = 0; k < train.length; k++) {
          const idx = (activeIdx + k) % train.length;
          train[idx].distance = leadDist - k * 2.15;
          train[idx].lane3dM = 0;
        }
        turnTimer = 0;
      }

      const all = [solo, ...train];
      for (const r of all) {
        r.currentGradient = gradientAtDist(r.distance);
      }
      updateAllRidersDraft(all);

      // Solo rider holds strong sustained 95% CP (361W) breakaway effort
      solo.power = solo.criticalPower * 0.95;
      const soloStep = stepPhysics({
        speedMps: solo.speed,
        powerWatts: solo.power,
        totalMassKg: solo.weightKg + solo.bikeWeightKg,
        gradient: solo.currentGradient,
        cdaBase: solo.cdaBase,
        draftReduction: solo.draftBenefit,
        posture: 'drops',
        dtSeconds: dt,
      });
      solo.speed = soloStep.nextSpeedMps;
      solo.distance += soloStep.distanceTraveledMeters;

      // Train front puller pulls at 110% CP (418W, center of 105-112% range);
      // wheels 2-4 match front speed in the draft (saving ~30-44% aero drag)
      const leadRider = train[activeIdx];
      leadRider.power = leadRider.criticalPower * 1.10;
      const leadStep = stepPhysics({
        speedMps: leadRider.speed,
        powerWatts: leadRider.power,
        totalMassKg: leadRider.weightKg + leadRider.bikeWeightKg,
        gradient: leadRider.currentGradient,
        cdaBase: leadRider.cdaBase,
        draftReduction: leadRider.draftBenefit,
        posture: 'drops',
        dtSeconds: dt,
      });
      leadRider.speed = leadStep.nextSpeedMps;
      leadRider.distance += leadStep.distanceTraveledMeters;

      for (let k = 1; k < train.length; k++) {
        const follower = train[(activeIdx + k) % train.length];
        draftSum += follower.draftBenefit;
        draftSamples++;
        const reqW = calculateRequiredPowerForSpeed({
          currentSpeedMps: follower.speed,
          targetSpeedMps: leadRider.speed,
          totalMassKg: follower.weightKg + follower.bikeWeightKg,
          gradient: follower.currentGradient,
          cdaBase: follower.cdaBase,
          draftReduction: follower.draftBenefit,
          posture: 'drops',
          accelTimeConstantSec: 2.5,
          maxAccelMps2: 1.5,
        });
        follower.power = Math.max(120, Math.min(follower.criticalPower * 1.15, reqW));
        const fStep = stepPhysics({
          speedMps: follower.speed,
          powerWatts: follower.power,
          totalMassKg: follower.weightKg + follower.bikeWeightKg,
          gradient: follower.currentGradient,
          cdaBase: follower.cdaBase,
          draftReduction: follower.draftBenefit,
          posture: 'drops',
          dtSeconds: dt,
        });
        follower.speed = fStep.nextSpeedMps;
        follower.distance = Math.min(leadRider.distance - k * 2.05, follower.distance + fStep.distanceTraveledMeters);
      }
    }

    const soloAvgKmh = ((solo.distance - soloStartDist) / totalSimSec) * 3.6;
    const trainLeadEndDist = Math.max(...train.map((r) => r.distance));
    const trainAvgKmh = ((trainLeadEndDist - trainStartDist) / totalSimSec) * 3.6;
    const avgFollowerDraft = draftSum / Math.max(1, draftSamples);
    return {
      soloAvgKmh,
      trainAvgKmh,
      deltaKmh: trainAvgKmh - soloAvgKmh,
      avgFollowerDraft,
    };
  };

  // Flat terrain (0% gradient)
  const flat = simulateTerrain(() => 0);
  assert.ok(
    flat.avgFollowerDraft >= 0.30 && flat.avgFollowerDraft <= 0.78,
    `Expected strong 3D draft savings in wheels 2-4 on flat, got ${(flat.avgFollowerDraft * 100).toFixed(1)}%`
  );
  assert.ok(
    flat.deltaKmh >= 3.0 && flat.deltaKmh <= 6.0,
    `Expected rotating 4-rider chase train to sustain 3-5+ km/h higher speed than solo attacker on flat (solo=${flat.soloAvgKmh.toFixed(2)} km/h, train=${flat.trainAvgKmh.toFixed(2)} km/h, delta=+${flat.deltaKmh.toFixed(2)} km/h)`
  );

  // Rolling terrain (±2.5% sinusoidal rollers every 1.2 km)
  const rolling = simulateTerrain((d) => 0.025 * Math.sin((2 * Math.PI * d) / 1200));
  assert.ok(
    rolling.avgFollowerDraft >= 0.30 && rolling.avgFollowerDraft <= 0.78,
    `Expected strong 3D draft savings in wheels 2-4 on rolling terrain, got ${(rolling.avgFollowerDraft * 100).toFixed(1)}%`
  );
  assert.ok(
    rolling.deltaKmh >= 3.0 && rolling.deltaKmh <= 6.0,
    `Expected rotating 4-rider chase train to sustain 3-5+ km/h higher speed than solo attacker on rolling terrain (solo=${rolling.soloAvgKmh.toFixed(2)} km/h, train=${rolling.trainAvgKmh.toFixed(2)} km/h, delta=+${rolling.deltaKmh.toFixed(2)} km/h)`
  );
});

test('Race Radio emits clear escalation alerts for URGENT and FULL_GAS chase modes with cooldown anti-spam', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);
    const riders = buildScenarioPelotonAndBreak(800, 16000); // 24 km remaining -> URGENT
    const groups = partitionPelotonGroups(riders);
    const peloton = groups[1];
    peloton.chaseState = 'URGENT';
    peloton.gapToLeaderSeconds = 66;
    const radioState = createPelotonChaseRadioState();

    // URGENT escalation alert
    const urgentAlert = evaluatePelotonChaseRadioUpdate({
      state: radioState,
      groups,
      allRiders: riders,
      totalDistanceKm: 40,
      elapsedSeconds: 400,
      allowUserTeamAutoCoalition: true,
    });
    assert.ok(urgentAlert, 'Expected Race Radio escalation alert on URGENT chase');
    assert.match(urgentAlert.message, /Peloton ramps up the chase/i);
    assert.match(urgentAlert.message, /teams on the front/i);

    // Immediate duplicate call inside cooldown -> suppressed
    const duplicateUrgent = evaluatePelotonChaseRadioUpdate({
      state: radioState,
      groups,
      allRiders: riders,
      totalDistanceKm: 40,
      elapsedSeconds: 410,
      allowUserTeamAutoCoalition: true,
    });
    assert.equal(duplicateUrgent, null, 'Duplicate URGENT alert inside cooldown must be suppressed');

    // Escalate to FULL_GAS inside 15 km -> immediate alert naming active puller!
    const pacers = getDesignatedControllingPacerIdsForGroup(peloton, riders, groups);
    const frontPuller = riders.find((r) => pacers.has(r.id))!;
    frontPuller.targetRole = 'pull';
    peloton.pacelineState = {
      queue: [frontPuller.id],
      activePullerId: frontPuller.id,
      phase: 'pulling',
      phaseTimer: 5,
      pullDuration: 90,
      dropDuration: 0,
    };
    peloton.chaseState = 'FULL_GAS';
    for (const r of riders) {
      r.distance += 12000; // peloton now at 28 km (12 km to go)
    }
    const groupsFullGas = partitionPelotonGroups(riders, groups);
    groupsFullGas[1].chaseState = 'FULL_GAS';
    groupsFullGas[1].gapToLeaderSeconds = 48;
    groupsFullGas[1].pacelineState = peloton.pacelineState;

    const fullGasAlert = evaluatePelotonChaseRadioUpdate({
      state: radioState,
      groups: groupsFullGas,
      allRiders: riders,
      totalDistanceKm: 40,
      elapsedSeconds: 430,
      allowUserTeamAutoCoalition: true,
    });
    assert.ok(fullGasAlert, 'Expected immediate Race Radio escalation alert on FULL_GAS chase');
    assert.match(fullGasAlert.message, /goes full gas on the front to close the gap/i);
    assert.ok(fullGasAlert.message.includes(frontPuller.name), 'FULL_GAS alert should name the active front puller');
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('findPreferredTeammateWheelAhead favors close lead-out teammates without abandoning real draft', () => {
  const rider = makeTeamRider({
    id: 'blue-leader',
    bib: 1,
    team: 'Team Blue',
    distance: 10000,
    speed: 12.5,
    lane3dM: 0,
    targetRole: 'draft',
  });
  const rivalClose = makeTeamRider({
    id: 'red-rival',
    bib: 11,
    team: 'Team Red',
    distance: 10002.4,
    speed: 12.5,
    lane3dM: -0.55,
    targetRole: 'pull',
  });
  const teammateDraft = makeTeamRider({
    id: 'blue-dom-draft',
    bib: 2,
    team: 'Team Blue',
    distance: 10003.0,
    speed: 12.5,
    lane3dM: 0.55,
    targetRole: 'draft',
  });
  const teammatePulling = makeTeamRider({
    id: 'blue-dom-pull',
    bib: 3,
    team: 'Team Blue',
    distance: 10003.4,
    speed: 12.5,
    lane3dM: 0.48,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
  });

  // 1. Prefers the pulling/lead-out teammate over a drafting teammate or rival in range
  const group1 = [teammatePulling, teammateDraft, rivalClose, rider];
  const preferred1 = findPreferredTeammateWheelAhead(rider, group1, group1, 12.5);
  assert.equal(preferred1?.id, 'blue-dom-pull', 'Should prioritize pulling/lead-out teammate wheel');

  // 2. Ignores a rotating-off or stalling teammate and falls back to the active teammate
  teammatePulling.pacelinePhase = 'rotating-off';
  const preferred2 = findPreferredTeammateWheelAhead(rider, group1, group1, 12.5);
  assert.equal(preferred2?.id, 'blue-dom-draft', 'Must ignore rotating-off teammate wheel');

  // 3. Soft preference guard: if closest rival wheel is 2.0m ahead and teammate is 5.2m ahead (> 2.4m extra),
  // return null so the rider stays in real draft rather than chasing a far teammate
  rivalClose.distance = 10002.0;
  teammateDraft.distance = 10005.2;
  const group3 = [teammateDraft, rivalClose, rider];
  const preferred3 = findPreferredTeammateWheelAhead(rider, group3, group3, 12.5);
  assert.equal(preferred3, null, 'Must not leave close real draft for a teammate >2.4m further ahead');
});

test('Wind-exposed drafter riding side-by-side with a pulling teammate eases power to drop into draft', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);
    const puller = makeTeamRider({
      id: 'puller-nose',
      bib: 1,
      team: 'Team Blue',
      distance: 5001.2,
      speed: 12.4,
      power: 375,
      criticalPower: 370,
      targetRole: 'pull',
      pacelinePhase: 'pulling',
      lane3dM: -0.55,
    });
    const exposedDrafter = makeTeamRider({
      id: 'exposed-side-drafter',
      bib: 2,
      team: 'Team Blue',
      distance: 5000.0, // gap = 1.2m (< BIKE_LENGTH + 0.10 = 1.8m), side by side!
      speed: 12.4,
      power: 290,
      criticalPower: 360,
      draftBenefit: 0.0, // sitting beside in full wind
      lane3dM: 1.0,
      dist3dM: 5000.0,
      targetRole: 'draft',
      pacelinePhase: 'following',
    });
    const trailingTail = makeTeamRider({
      id: 'tail-drafter',
      bib: 3,
      team: 'Team Blue',
      distance: 4997.5,
      speed: 12.4,
      power: 240,
      criticalPower: 350,
      draftBenefit: 0.34,
      targetRole: 'draft',
      pacelinePhase: 'following',
    });

    const allRiders = [puller, exposedDrafter, trailingTail];
    const groups = partitionPelotonGroups(allRiders);
    const evalOut = calculateTacticalWattage(exposedDrafter, 'draft', allRiders, groups);
    assert.ok(
      evalOut.calculatedWatts < exposedDrafter.criticalPower * 0.65,
      `Expected side-by-side exposed drafter to ease power below 65% CP to drop into draft, got ${evalOut.calculatedWatts}W`
    );
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('No-breakaway peloton elects top 2-3 contender teams rotating 2 non-marker domestiques each, while ignorable early breakaway stays at 1 team', () => {
  try {
    const route100 = buildRouteFromSectors(
      'flat-100-election',
      'Flat 100k',
      'Flat stage',
      [{ id: 'f1', name: 'Flat', startKm: 0, endKm: 100, avgGradient: 0, maxGradient: 0.01 }]
    );
    setActiveRoute(route100);

    // 1. Unified no-breakaway peloton (myGroupIdx === 0)
    const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens', 5);
    const peloton = createCustomTeamPeloton(selection);
    applyStageJobsToPeloton(peloton, {}, route100);
    peloton.forEach((r, idx) => {
      r.distance = 12000 - idx * 0.4;
      r.speed = 12.2;
      r.wPrimeBal = r.wPrimeMax;
    });

    const unifiedGroups = partitionPelotonGroups(peloton);
    assert.equal(unifiedGroups.length, 1);

    const controllingTeams = getControllingTeamsForGroup(unifiedGroups[0], peloton, unifiedGroups);
    assert.ok(
      controllingTeams.length >= 2 && controllingTeams.length <= 3,
      `Expected 2-3 top contender teams, got ${controllingTeams.length}: ${controllingTeams.join(', ')}`
    );

    const pacers = getDesignatedControllingPacerIdsForGroup(unifiedGroups[0], peloton, unifiedGroups);
    assert.ok(pacers.size >= 4 && pacers.size <= 6, `Expected 4-6 rotating pacers across top teams, got ${pacers.size}`);

    // Verify per-team cap <= 2, no mark-gc/mark-kom riders, and every team keeps a primary protect-leader if available
    for (const team of controllingTeams) {
      const teamPacers = peloton.filter((r) => pacers.has(r.id) && r.team === team);
      assert.ok(teamPacers.length >= 1 && teamPacers.length <= 2, `Expected 1-2 pacers for ${team}, got ${teamPacers.length}`);
      assert.ok(
        teamPacers.every((r) => r.stageJob !== 'mark-gc' && r.stageJob !== 'mark-kom'),
        `Marker domestiques should never be drafted as peloton pacers (${team})`
      );
    }

    // Verify teams with mixed stageJobs prioritize non-breakaway domestiques over breakaway hunters
    const mixedSquad = peloton.filter((r) => r.team === controllingTeams[0]);
    const mixedDoms = mixedSquad.filter((r) => r.teamRole === 'domestique');
    if (mixedDoms.length >= 4) {
      mixedDoms[0].stageJob = 'protect-leader';
      mixedDoms[1].stageJob = 'protect-secondary';
      mixedDoms[2].stageJob = 'go-for-win';
      mixedDoms[3].stageJob = 'breakaway';
      const rechecked = getDesignatedControllingPacerIdsForGroup(unifiedGroups[0], peloton, partitionPelotonGroups(peloton));
      assert.ok(rechecked.has(mixedDoms[2].id), 'Expected go-for-win domestique to rotate before breakaway specialist');
      assert.ok(rechecked.has(mixedDoms[1].id), 'Expected protect-secondary domestique to rotate');
      assert.ok(!rechecked.has(mixedDoms[3].id), 'Breakaway specialist should stay free when 2 non-breakaway pacers exist');
      assert.ok(!rechecked.has(mixedDoms[0].id), 'Primary protect-leader should stay with leader when 2 non-primary pacers exist');
    }

    // 2. Ignorable early non-threatening breakaway ahead (myGroupIdx === 1, !hasBreakawayAhead): keeps calm 1-team control
    const earlyBreakRider = peloton.find((r) => !!r.team && !controllingTeams.includes(r.team) && r.teamRole === 'domestique' && !r.isUserTeam)!;
    earlyBreakRider.gcRank = 42;
    earlyBreakRider.gcTimeGapSeconds = 600;
    earlyBreakRider.distance = 12090;
    const splitGroups = partitionPelotonGroups(peloton);
    assert.equal(splitGroups.length, 2);
    const earlyBreakTeams = getControllingTeamsForGroup(splitGroups[1], peloton, splitGroups);
    assert.equal(earlyBreakTeams.length, 1, 'Low-threat early breakaway establishing should stay at 1 controlling team');
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('Progressive no-breakaway peloton paceline scales effort ~93% -> ~95% -> ~97% CP across stage and regulates against train without pack choke', () => {
  try {
    const route100 = buildRouteFromSectors(
      'flat-100-progress',
      'Flat 100k',
      'Flat stage',
      [{ id: 'f1', name: 'Flat', startKm: 0, endKm: 100, avgGradient: 0, maxGradient: 0.01 }]
    );
    setActiveRoute(route100);

    const buildUniformPackAtKm = (km: number): { riders: RiderState[]; groups: PelotonGroup[]; frontPacer: RiderState } => {
      const dist = km * 1000;
      const leader1 = makeTeamRider({
        id: 't1-leader',
        bib: 1,
        team: 'Team A',
        teamRole: 'leader',
        stageJob: 'protect-gc',
        gcRank: 1,
        criticalPower: 400,
        distance: dist - 6.0, // Leader sits mid-pack behind the 2-team train
        speed: 12.6,
        targetRole: 'draft',
      });
      const frontPacer = makeTeamRider({
        id: 't1-pacer',
        bib: 2,
        team: 'Team A',
        teamRole: 'domestique',
        stageJob: 'protect-secondary',
        criticalPower: 400,
        distance: dist,
        speed: 12.65,
        draftBenefit: 0,
        targetRole: 'pull',
        pacelinePhase: 'pulling',
      });
      const secondWheelPacer = makeTeamRider({
        id: 't2-pacer',
        bib: 12,
        team: 'Team B',
        teamRole: 'domestique',
        stageJob: 'go-for-win',
        criticalPower: 390,
        distance: dist - 2.1,
        speed: 12.65,
        targetRole: 'pull',
        pacelinePhase: 'following',
      });
      const packFollower = makeTeamRider({
        id: 'pack-body',
        bib: 22,
        team: 'Team C',
        teamRole: 'domestique',
        stageJob: 'protect-leader',
        criticalPower: 375,
        distance: dist - 4.2,
        speed: 12.6,
        targetRole: 'draft',
      });
      const extraPackRiders = Array.from({ length: 5 }, (_, idx) =>
        makeTeamRider({
          id: `pack-extra-${idx}`,
          bib: 30 + idx,
          team: idx < 3 ? 'Team C' : 'Team B',
          teamRole: idx === 0 ? 'leader' : 'domestique',
          stageJob: idx === 0 ? 'win-stage' : 'protect-leader',
          criticalPower: 375,
          distance: dist - 4.6 - idx * 0.5,
          speed: 12.6,
          targetRole: 'draft',
        })
      );
      const riders = [frontPacer, secondWheelPacer, packFollower, leader1, ...extraPackRiders];
      const groups = partitionPelotonGroups(riders);
      groups[0].pacelineState = {
        queue: [frontPacer.id, secondWheelPacer.id],
        activePullerId: frontPacer.id,
        phase: 'pulling',
        phaseTimer: 4,
        pullDuration: 30,
        dropDuration: 0,
      };
      return { riders, groups, frontPacer };
    };

    const early = buildUniformPackAtKm(15); // 15%
    const mid = buildUniformPackAtKm(50);   // 50%
    const late = buildUniformPackAtKm(80);  // 80%

    const earlyWatts = calculateTacticalWattage(early.frontPacer, 'pull', early.riders, early.groups).calculatedWatts;
    const midWatts = calculateTacticalWattage(mid.frontPacer, 'pull', mid.riders, mid.groups).calculatedWatts;
    const lateWatts = calculateTacticalWattage(late.frontPacer, 'pull', late.riders, late.groups).calculatedWatts;

    assert.ok(earlyWatts >= 360 && earlyWatts <= 378, `Expected early peloton tempo ~93% CP (~372W), got ${earlyWatts}W`);
    assert.ok(midWatts > earlyWatts, `Expected mid peloton tempo (${midWatts}W) > early (${earlyWatts}W)`);
    assert.ok(lateWatts > midWatts && lateWatts <= 394, `Expected late peloton tempo ~97% CP (${lateWatts}W) > mid (${midWatts}W)`);

    // Train regulation stays strong even when anchor leader sits mid-pack slightly slower (12.2 vs 12.65 train),
    // provided pack body cohesion gap is tight; yet eases cleanly if pack cohesion gap > 7.5m
    const leaderMid = mid.riders.find((r) => r.id === 't1-leader')!;
    leaderMid.speed = 12.2;
    const midWithMidPackLeader = calculateRegulatedPullWattage({
      rider: mid.frontPacer,
      basePullWatts: Math.round(mid.frontPacer.criticalPower * 0.95),
      myGroup: mid.groups[0],
      myGroupRiders: mid.riders,
      allRiders: mid.riders,
      minPullFloorRatio: 0.91,
      isPelotonTempoTrain: true,
    });
    assert.ok(
      midWithMidPackLeader.targetWatts >= Math.round(mid.frontPacer.criticalPower * 0.91),
      `Expected train to ignore mid-pack leader speed wobble when pack is tight, got ${midWithMidPackLeader.targetWatts}W`
    );

    // Stretch gap between train tail and nearest pack body rider > 7.5m -> eases down to keep peloton intact
    for (const r of mid.riders) {
      if (r.id !== mid.frontPacer.id && r.id !== 't2-pacer') {
        r.distance = mid.frontPacer.distance - 10.5;
        r.speed = 11.4;
      }
    }
    const stretched = calculateRegulatedPullWattage({
      rider: mid.frontPacer,
      basePullWatts: Math.round(mid.frontPacer.criticalPower * 0.95),
      myGroup: mid.groups[0],
      myGroupRiders: mid.riders,
      allRiders: mid.riders,
      minPullFloorRatio: 0.91,
      isPelotonTempoTrain: true,
    });
    assert.ok(
      stretched.targetWatts < Math.round(mid.frontPacer.criticalPower * 0.85),
      `Expected tempo puller to ease smoothly when pack cohesion gap > 7m, got ${stretched.targetWatts}W`
    );
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('Unified 30-rider peloton 60s soak stays single cohesive group with cross-team paceline drive and healthy W-prime reserves', () => {
  try {
    const route100 = buildRouteFromSectors(
      'flat-100-soak',
      'Flat 100k',
      'Flat stage',
      [{ id: 'f1', name: 'Flat', startKm: 0, endKm: 100, avgGradient: 0, maxGradient: 0.01 }]
    );
    setActiveRoute(route100);

    const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens', 5);
    const peloton = createCustomTeamPeloton(selection);
    applyStageJobsToPeloton(peloton, {}, route100);
    peloton.forEach((r, idx) => {
      r.distance = 50000 - idx * 0.4;
      r.speed = 12.2;
      r.power = 280;
      r.wPrimeBal = r.wPrimeMax;
      r.attackCooldown = 999; // isolate pure no-breakaway peloton pacing
    });
    const player = peloton.find((r) => r.isPlayer)!;
    player.controlMode = 'tactical';
    player.targetRole = 'draft';

    let groups = partitionPelotonGroups(peloton, []);
    const activeTeamsSeen = new Set<string>();
    let steadyPullPctSum = 0;
    let steadyPullCount = 0;

    for (let tick = 0; tick < 750; tick++) {
      const dt = 0.1;
      updateAllRidersDraft(peloton);
      for (const r of peloton) {
        r.attackCooldown = 999;
        r.currentGradient = getGradientAtDistance(r.distance);
      }
      groups = partitionPelotonGroups(peloton, groups);
      updateGroupPacelines(groups, peloton, dt, 'sit-in');
      updateTacticalLanes(peloton, groups);

      for (const r of peloton) {
        if (r.isPlayer) {
          r.targetPower = calculateTacticalWattage(r, 'draft', peloton, groups).calculatedWatts;
        } else {
          const dec = updateAiRiderDecisions(r, peloton, groups, dt, 'sit-in', route100.banners);
          r.targetRole = dec.role;
          r.targetPower = dec.targetPower;
          r.posture = dec.posture;
          if (dec.role === 'pull' && r.pacelinePhase === 'pulling') {
            if (r.team) activeTeamsSeen.add(r.team);
            if (tick >= 200) {
              steadyPullPctSum += dec.targetPower / r.criticalPower;
              steadyPullCount++;
            }
          }
        }
        r.power += (r.targetPower - r.power) * Math.min(1, 3 * dt);
      }
      for (const r of peloton) {
        const phys = stepPhysics({
          speedMps: r.speed,
          powerWatts: r.power,
          totalMassKg: r.weightKg + r.bikeWeightKg,
          gradient: r.currentGradient,
          cdaBase: r.cdaBase,
          draftReduction: r.draftBenefit,
          posture: r.posture,
          dtSeconds: dt,
        });
        r.speed = phys.nextSpeedMps;
        r.distance += phys.distanceTraveledMeters;
        r.lane3dM = (r.lane3dM ?? 0) + ((r.pacelineLaneTargetM ?? 0) - (r.lane3dM ?? 0)) * Math.min(1, dt * 3);
        const wRes = updateWPrimeBalance({
          currentWPrime: r.wPrimeBal,
          wPrimeMax: r.wPrimeMax,
          criticalPower: r.criticalPower,
          powerWatts: r.power,
          dtSeconds: dt,
          glycogenPercent: r.glycogenPercent,
        });
        r.wPrimeBal = wRes.newWPrime;
        r.isBonked = wRes.isDepleted;
      }
      applyPacelineCollisionAutoBrake(peloton, dt);
    }

    assert.equal(groups.length, 1, `All 30 riders should remain in 1 cohesive group, got ${groups.length}`);
    assert.ok(activeTeamsSeen.size >= 2, `Expected >= 2 contender teams to share front turns, got ${activeTeamsSeen.size}`);
    const avgPullRatio = steadyPullCount > 0 ? steadyPullPctSum / steadyPullCount : 0;
    assert.ok(
      avgPullRatio >= 0.90 && avgPullRatio <= 1.00,
      `Expected steady mid-stage peloton pull ratio around 93-97% CP, got ${(avgPullRatio * 100).toFixed(1)}%`
    );
    const pelotonKph = groups[0].avgSpeed * 3.6;
    assert.ok(pelotonKph >= 44.5, `Expected brisk flat peloton speed >= 44.5 km/h, got ${pelotonKph.toFixed(1)} km/h`);
    const minPacerW = Math.min(
      ...peloton.filter((r) => !r.isPlayer && r.teamRole === 'domestique').map((r) => r.wPrimeBal / r.wPrimeMax)
    );
    assert.ok(minPacerW >= 0.50, `Expected rotating domestiques to keep healthy W' (>= 50%), got ${(minPacerW * 100).toFixed(0)}%`);
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('Peloton chase wattage scales from Phase 1 Leash (10s@30km) to Phase 2 Reel-In (60s@15km) to Phase 3 Panic (95s@15km)', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);

    // 1) 10s gap @ 30 km left -> Phase 1 LEASH matches breakaway speed (<= 96% CP, no W' burn)
    const mildRiders = buildScenarioPelotonAndBreak(125, 10000); // 10km elapsed -> 30km remaining
    const mildGroups = partitionPelotonGroups(mildRiders);
    const mildBreak = mildGroups[0];
    const mildPeloton = mildGroups[1];
    mildPeloton.gapToLeaderSeconds = 10;
    mildBreak.gapToLeaderSeconds = 0;
    mildBreak.avgSpeed = 12.4;
    const mildTractor = mildRiders.find((r) => mildPeloton.riderIds.includes(r.id) && r.teamRole === 'domestique' && !r.isUserTeam)!;
    mildTractor.distance = mildPeloton.leadDistance;
    mildTractor.speed = 12.5;
    mildTractor.draftBenefit = 0;

    const mildThreat = evaluateBreakawayThreatForGroup(mildBreak, mildPeloton, mildRiders, 40);
    assert.equal(mildThreat.chaseState, 'CONTROLLED', '10s gap with 30km to go should stay CONTROLLED');
    const mildPull = calculateClosedLoopChasePullWatts({
      rider: mildTractor,
      myGroup: mildPeloton,
      leadBreakGroup: mildBreak,
      pullThreat: mildThreat,
      groupPaceMps: 12.5,
    });
    const mildRatio = mildPull.targetWatts / mildTractor.criticalPower;
    assert.ok(
      mildRatio >= 0.65 && mildRatio <= 0.965,
      `10s @ 30km Phase 1 LEASH should match breakaway speed without burning above threshold, got ${(mildRatio * 100).toFixed(1)}%`
    );

    // 2) 60s gap @ 15 km left -> Phase 2 Structured Reel-In pulls above threshold (105-112% CP)
    const reelRiders = buildScenarioPelotonAndBreak(760, 25000); // 25km elapsed -> 15km remaining
    const reelGroups = partitionPelotonGroups(reelRiders);
    const reelBreak = reelGroups[0];
    const reelPeloton = reelGroups[1];
    reelPeloton.gapToLeaderSeconds = 60;
    reelBreak.gapToLeaderSeconds = 0;
    reelBreak.avgSpeed = 12.7;
    const reelTractor = reelRiders.find((r) => reelPeloton.riderIds.includes(r.id) && r.teamRole === 'domestique' && !r.isUserTeam)!;
    reelTractor.distance = reelPeloton.leadDistance;
    reelTractor.speed = 12.6;
    reelTractor.draftBenefit = 0;

    const reelThreat = evaluateBreakawayThreatForGroup(reelBreak, reelPeloton, reelRiders, 40);
    const reelPull = calculateClosedLoopChasePullWatts({
      rider: reelTractor,
      myGroup: reelPeloton,
      leadBreakGroup: reelBreak,
      pullThreat: reelThreat,
      groupPaceMps: 12.6,
    });
    const reelRatio = reelPull.targetWatts / reelTractor.criticalPower;
    assert.ok(
      reelRatio >= 1.045 && reelRatio <= 1.125,
      `60s @ 15km Phase 2 Structured Reel-In should pull at 105-112% CP, got ${(reelRatio * 100).toFixed(1)}%`
    );

    // 3) 98s gap @ 15 km left (> 6 s/km catch rate) -> Phase 3 PANIC uncaps to 115-125% CP
    const panicRiders = buildScenarioPelotonAndBreak(1250, 25000); // 15km left, ~98s gap -> 6.5 s/km > 6
    const panicGroups = partitionPelotonGroups(panicRiders);
    const panicBreak = panicGroups[0];
    const panicPeloton = panicGroups[1];
    panicBreak.avgSpeed = 12.8;
    panicPeloton.gapToLeaderSeconds = 98;
    const panicTractor = panicRiders.find((r) => panicPeloton.riderIds.includes(r.id) && r.teamRole === 'domestique' && !r.isUserTeam)!;
    panicTractor.distance = panicPeloton.leadDistance;
    panicTractor.speed = 12.6;
    panicTractor.draftBenefit = 0;
    const panicThreat = evaluateBreakawayThreatForGroup(panicBreak, panicPeloton, panicRiders, 40);
    const panicChase = calculateClosedLoopChasePullWatts({
      rider: panicTractor,
      myGroup: panicPeloton,
      leadBreakGroup: panicBreak,
      pullThreat: panicThreat,
      groupPaceMps: 12.6,
    });
    const panicRatio = panicChase.targetWatts / panicTractor.criticalPower;
    assert.ok(
      panicRatio >= 1.15 && panicRatio <= 1.255 && panicChase.targetWatts > reelPull.targetWatts,
      `>6 s/km PANIC chase should uncap to 115-125% CP (${(panicRatio * 100).toFixed(1)}%, ${panicChase.targetWatts}W > ${reelPull.targetWatts}W)`
    );
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('Full Virtual Timing Mat solo breakaway soak: strong solo attacker holding 99% CP is caught before the final 3km', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);
    // Single strong solo breakaway rider (CP 400W, holding ~99% CP) 55s (~700m) clear at km 16 of 40km flat stage
    const riders = buildScenarioPelotonAndBreak(700, 16000).filter(
      (r) => !r.id.startsWith('brk-') || r.id === 'brk-1'
    );
    const soloAttacker = riders.find((r) => r.id === 'brk-1')!;
    soloAttacker.criticalPower = 400;
    soloAttacker.wPrimeMax = 24000;
    soloAttacker.wPrimeBal = 24000;
    soloAttacker.rating = 88;
    soloAttacker.speed = 12.65;

    const timing = createRaceTimingState(10);
    let raceTimeSec = 16700 / 12.65;
    seedRaceTimingFromRiders(timing, riders, raceTimeSec);

    const dt = 0.25;
    let groups: PelotonGroup[] = [];
    let minGapSec = Infinity;
    let catchDistToGoMeters: number | null = null;

    const maxSteps = Math.round((25 * 60) / dt);
    for (let step = 0; step <= maxSteps; step++) {
      const prevLeadDist = riders.reduce((m, r) => Math.max(m, r.distance), 0);
      if (step > 0) {
        for (const r of riders) {
          const targetLane = r.pacelineLaneTargetM ?? 0;
          r.lane3dM = (r.lane3dM ?? 0) + (targetLane - (r.lane3dM ?? 0)) * Math.min(1, 3.5 * dt);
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
      updatePelotonGroupChaseStates(groups, riders, raceTimeSec, FLAT_TEST_ROUTE.totalDistanceKm);
      updateAllRidersDraft(riders);
      updateGroupPacelines(groups, riders, dt, 'sit-in');
      updateTacticalLanes(riders, groups);

      const pelotonGroup = groups.find((g) => g.riderIds.length >= 10);
      const breakGroup = groups[0];
      const pelLeadDist = pelotonGroup ? pelotonGroup.leadDistance : breakGroup.leadDistance;
      const distToGo = Math.max(0, FLAT_TEST_ROUTE.totalDistanceKm * 1000 - pelLeadDist);

      const isSeparated = Boolean(breakGroup && pelotonGroup && breakGroup.id !== pelotonGroup.id);
      const gapSec = isSeparated ? Math.max(0, pelotonGroup!.gapToLeaderSeconds ?? 0) : 0;
      if (step > 4 && gapSec < minGapSec) minGapSec = gapSec;
      if (catchDistToGoMeters === null && step > 4 && gapSec <= 1.5) {
        catchDistToGoMeters = distToGo;
      }

      for (const r of riders) {
        if (r.id === soloAttacker.id) {
          // Strong solo rider holds steady 99% CP breakaway effort (zero extra solo fatigue penalty)
          r.targetRole = 'pull';
          r.targetPower = Math.round(r.criticalPower * 0.99);
          r.posture = 'drops';
        } else if (r.isPlayer) {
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
      minGapSec <= 5,
      `Organized peloton chase should reel in strong solo attacker holding 99% CP inside catch window (minGap=${minGapSec.toFixed(1)}s, catchDistToGo=${catchDistToGoMeters?.toFixed(0) ?? 'not caught'}m)`
    );
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('Flat terrain escalates early solo jumps faster and holds stronger early control than climb stages while preserving mountain balance', () => {
  try {
    // 1) Long-distance solo gap: 36s gap with 38km remaining escalates to URGENT on flat, stays CONTROLLED on mountain
    const flatLong = evaluatePelotonChaseState({
      gapSeconds: 36,
      kmRemaining: 38,
      gapDelta5s: 0.35,
      hasActiveBreakaway: true,
      elapsedSeconds: 300,
      breakawaySize: 1,
      terrainKind: 'flat',
    });
    const mtnLong = evaluatePelotonChaseState({
      gapSeconds: 36,
      kmRemaining: 38,
      gapDelta5s: 0.35,
      hasActiveBreakaway: true,
      elapsedSeconds: 300,
      breakawaySize: 1,
      terrainKind: 'mountain',
    });
    assert.equal(flatLong.state, 'URGENT', 'Flat early solo jump (36s @ 38km) should escalate to URGENT');
    assert.equal(mtnLong.state, 'CONTROLLED', 'Mountain stage should keep current climb balance (CONTROLLED at 36s @ 38km)');

    // 2) Early-breakaway exemption & flat vs mountain early-control pull pace + user-team flat solo auto-coalition
    const flatSoloRiders = buildScenarioPelotonAndBreak(280, 9500).filter(
      (r) => !r.id.startsWith('brk-') || r.id === 'brk-1'
    ); // ~22s gap at 23.75% of 40km stage
    const soloGroups = partitionPelotonGroups(flatSoloRiders);
    const soloPeloton = soloGroups[1];
    soloPeloton.gapToLeaderSeconds = 22;

    setActiveRoute(FLAT_TEST_ROUTE);
    const flatPacerIds = getDesignatedControllingPacerIdsForGroup(soloPeloton, flatSoloRiders, soloGroups, {
      allowUserTeamAutoCoalition: true,
    });
    const userDomJoinedFlatSolo = flatSoloRiders.some(
      (r) => r.isUserTeam && !r.isPlayer && r.teamRole === 'domestique' && flatPacerIds.has(r.id)
    );
    assert.ok(userDomJoinedFlatSolo, 'User-team domestiques should auto-join flat solo chase coalitions');

    // Early micro break (~120m = ~10s at km 4 of 40km): ignorable on both, but flat early control keeps steady >=90% CP vs 84% climb control
    const tinyEarlyRiders = buildScenarioPelotonAndBreak(120, 4000).filter(
      (r) => !r.id.startsWith('brk-') || r.id === 'brk-1'
    );
    const tinyTractor = tinyEarlyRiders.find(
      (r) => !r.id.startsWith('brk-') && r.teamRole === 'domestique' && !r.isUserTeam
    )!;
    tinyTractor.distance = 4000.5;
    tinyTractor.draftBenefit = 0;
    tinyTractor.pacelinePhase = 'pulling';
    const tinyGroups = partitionPelotonGroups(tinyEarlyRiders);

    setActiveRoute(FLAT_TEST_ROUTE);
    const flatEarlyControlWatts = calculateTacticalWattage(tinyTractor, 'pull', tinyEarlyRiders, tinyGroups).calculatedWatts;

    setActiveRoute(MOUNTAIN_TEST_ROUTE);
    const mtnEarlyControlWatts = calculateTacticalWattage(tinyTractor, 'pull', tinyEarlyRiders, tinyGroups).calculatedWatts;

    assert.ok(
      flatEarlyControlWatts / tinyTractor.criticalPower >= 0.90,
      `Flat early control should stay firm (>=90% CP), got ${((flatEarlyControlWatts / tinyTractor.criticalPower) * 100).toFixed(1)}%`
    );
    assert.ok(
      flatEarlyControlWatts > mtnEarlyControlWatts + 15,
      `Flat early control (${flatEarlyControlWatts}W) should exceed mountain climb early control (${mtnEarlyControlWatts}W)`
    );
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

test('Full-roster km-0 flat stage simulation: strong solo breakaway jumping early is caught well before the finish', () => {
  try {
    setActiveRoute(FLAT_TEST_ROUTE);
    const selection = buildDefaultStageRaceTeamSelection();
    const riders = createCustomTeamPeloton(selection);
    riders.forEach((r, idx) => {
      r.distance = 2500 - idx * 0.4;
      r.speed = 11.8;
      r.power = 310;
    });
    applyStageJobsToPeloton(riders, {}, FLAT_TEST_ROUTE);

    const soloAttacker =
      riders.find((r) => !r.isPlayer && !r.isUserTeam && r.stageJob === 'breakaway') ??
      riders.find((r) => !r.isPlayer && !r.isUserTeam && r.teamRole === 'domestique' && (r.gcRank ?? 99) > 20)!;
    soloAttacker.stageJob = 'breakaway';
    soloAttacker.criticalPower = 415;
    soloAttacker.wPrimeMax = 24000;
    soloAttacker.wPrimeBal = 24000;
    soloAttacker.rating = 84;
    // Give the solo jumper an established ~32s early gap right after rollout
    soloAttacker.distance += 400;
    for (const r of riders) {
      if (r.id !== soloAttacker.id && r.stageJob === 'breakaway') {
        r.stageJob = 'go-for-win';
      }
    }

    const timing = createRaceTimingState(10);
    let raceTimeSec = 2500 / 11.8;
    seedRaceTimingFromRiders(timing, riders, raceTimeSec);

    const dt = 0.25;
    let groups: PelotonGroup[] = [];
    let maxGapSec = 0;
    let catchKm: number | null = null;
    const maxSteps = Math.round((50 * 60) / dt);

    for (let step = 0; step <= maxSteps; step++) {
      const prevLead = riders.reduce((m, r) => Math.max(m, r.distance), 0);
      if (step > 0) {
        for (const r of riders) {
          const tl = r.pacelineLaneTargetM ?? 0;
          r.lane3dM = (r.lane3dM ?? 0) + (tl - (r.lane3dM ?? 0)) * Math.min(1, 3.5 * dt);
          r.power += (r.targetPower - r.power) * Math.min(1, 4.0 * dt);
          r.currentGradient = getGradientAtDistance(r.distance);
          const sr = stepPhysics({
            speedMps: r.speed,
            powerWatts: r.power,
            totalMassKg: r.weightKg + r.bikeWeightKg,
            gradient: r.currentGradient,
            cdaBase: r.cdaBase,
            draftReduction: r.draftBenefit,
            posture: r.posture,
            dtSeconds: dt,
          });
          r.speed = sr.nextSpeedMps;
          r.distance += sr.distanceTraveledMeters;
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
        const currLead = riders.reduce((m, r) => Math.max(m, r.distance), 0);
        recordLeaderTimingMats(timing, prevLead, currLead, raceTimeSec - dt, raceTimeSec);
      }

      groups = clusterGroupsWithHysteresis(timing, riders, groups, dt);
      updatePelotonGroupChaseStates(groups, riders, raceTimeSec, FLAT_TEST_ROUTE.totalDistanceKm);
      updateAllRidersDraft(riders);
      updateGroupPacelines(groups, riders, dt, undefined);
      updateTacticalLanes(riders, groups);

      const pelGrp = groups.find((g) => g.riderIds.length >= 10);
      const brkGrp = groups[0];
      const isSep = Boolean(brkGrp && pelGrp && brkGrp.id !== pelGrp.id);
      const gapSec = isSep ? Math.max(0, pelGrp!.gapToLeaderSeconds ?? 0) : 0;
      const pelKm = (pelGrp ? pelGrp.leadDistance : brkGrp.leadDistance) / 1000;

      if (gapSec > maxGapSec) maxGapSec = gapSec;
      if (maxGapSec > 10 && catchKm === null && (!isSep || gapSec <= 1.5)) {
        catchKm = pelKm;
        break;
      }

      for (const r of riders) {
        if (r.isPlayer) {
          r.targetRole = 'draft';
          r.targetPower = calculateTacticalWattage(r, 'draft', riders, groups).calculatedWatts;
          r.posture = 'hoods';
        } else {
          const dec = updateAiRiderDecisions(r, riders, groups, dt, undefined);
          r.targetRole = dec.role;
          r.targetPower = dec.targetPower;
          r.posture = dec.posture;
        }
      }

      if (pelKm >= FLAT_TEST_ROUTE.totalDistanceKm - 2.0) break;
    }

    assert.ok(maxGapSec >= 20, `Solo breakaway should establish a real gap (>=20s), got ${maxGapSec.toFixed(1)}s`);
    assert.ok(
      catchKm !== null && catchKm <= FLAT_TEST_ROUTE.totalDistanceKm - 3.0,
      `Full-roster peloton should catch early solo jumper before 3 km to go (caught at km ${catchKm?.toFixed(1) ?? 'never'})`
    );
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});

