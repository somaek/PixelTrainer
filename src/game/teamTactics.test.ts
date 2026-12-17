/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TEAM_TACTICS_CONFIG,
} from './teamTacticsConfig.ts';
import {
  classifyStageThreatProfile,
  createTeamTacticsContextState,
  evaluateControlThreat,
  getProtectorNoseSlotIndex,
  getStageRelevantRating,
  isProtectorSeatedOnLeaderNose,
  migrateSnapshotTeamOrder,
  sampleClimbLookaheadGradient,
  selectUserTeamWorkers,
  stepTeamTacticsContext,
} from './teamTactics.ts';
import { updateAiRiderDecisions } from './ai.ts';
import {
  isRiderActiveDutyDomestique,
  partitionPelotonGroups,
  updateGroupPacelines,
} from './drafting.ts';
import {
  updateChaseCoalitions,
} from './chaseCoalition.ts';
import { buildMidStageSnapshot } from './stageRace.ts';
import { buildRouteFromSectors, setActiveRoute } from './track.ts';
import { CourseSpline3D } from './render3d/courseSpline3d.ts';
import { PackPositioning3D } from './render3d/packPositioning3d.ts';
import { PelotonGroup, RiderState } from './types.ts';

function makeRider(overrides: Partial<RiderState> & { id: string }): RiderState {
  const cp = overrides.criticalPower ?? 360;
  const wPrimeMax = overrides.wPrimeMax ?? 22000;
  const team = overrides.team ?? 'User Team';
  return {
    bib: 1,
    name: overrides.id,
    team,
    jerseyColor: '#2563eb',
    accentColor: '#ffffff',
    helmetColor: '#111827',
    skinTone: '#f1c27d',
    archetype: 'all-rounder',
    phenotype: 'All-Rounder',
    raceMode: 'team',
    isPlayer: false,
    isUserTeam: team === 'User Team',
    teamRole: 'domestique',
    teamTarget: 'gc',
    rating: 82,
    weightKg: 68,
    bikeWeightKg: 7.5,
    criticalPower: cp,
    wPrimeMax,
    wPrimeBal: wPrimeMax,
    maxSprintPower: 1200,
    cdaBase: 0.28,
    distance: 10000,
    speed: 11.0,
    power: cp * 0.85,
    cadence: 90,
    heartRate: 155,
    laneOffset: 0,
    draftBenefit: 0.35,
    currentGradient: 0,
    posture: 'hoods',
    controlMode: 'tactical',
    targetPower: cp * 0.85,
    targetRole: 'draft',
    pacelinePhase: 'following',
    hasFinished: false,
    finishTime: undefined,
    glycogenPercent: 90,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 0,
    gelsRemaining: 2,
    gelCooldown: 0,
    harmony: 80,
    pedalAngle: 0,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    ...overrides,
  };
}

function makeGroup(params: {
  id: string;
  riderIds: string[];
  leadDistance: number;
  avgSpeed: number;
  gapToLeaderSeconds?: number;
}): PelotonGroup {
  const gapSec = params.gapToLeaderSeconds ?? 0;
  return {
    id: params.id,
    name: params.id,
    riderIds: params.riderIds,
    leaderId: params.riderIds[0] ?? 'none',
    avgSpeed: params.avgSpeed,
    leadDistance: params.leadDistance,
    gapToNextAheadMeters: gapSec * params.avgSpeed,
    gapToNextAheadSeconds: gapSec,
    gapToLeaderSeconds: gapSec,
  };
}

function makeFlatWithBriefRampRoute() {
  const base = buildRouteFromSectors('brief-ramp', 'Brief Rolling Ramp', [
    { id: 'f1', name: 'Flat Lead-in', lengthKm: 10, avgGradient: 0.0, terrainStyle: 'steady' },
    { id: 'f2', name: 'Flat Run-in', lengthKm: 15, avgGradient: 0.0, terrainStyle: 'steady' },
  ]);
  // Add a real 150m 6.5% bridge kicker at 10,000m..10,150m surrounded by completely flat roads
  const points: Array<{
    distanceKm: number;
    rawElevationM: number;
    smoothedElevationM: number;
    gradient: number;
  }> = [];
  let elev = 100;
  for (let dM = 0; dM <= 25000; dM += 50) {
    const grad = dM >= 10000 && dM < 10150 ? 0.065 : 0.0;
    points.push({
      distanceKm: dM / 1000,
      rawElevationM: elev,
      smoothedElevationM: elev,
      gradient: grad,
    });
    elev += grad * 50;
  }
  base.gpxProfile = {
    smoothingWindowMeters: 50,
    sampleStepMeters: 50,
    points,
  };
  return base;
}

function makeMountainClimbRoute() {
  return buildRouteFromSectors('mtn-climb', 'Alpine Climb', [
    { id: 's1', name: 'Valley', lengthKm: 10, avgGradient: 0.01, terrainStyle: 'steady' },
    { id: 's2', name: 'Major Climb', lengthKm: 10, avgGradient: 0.072, terrainStyle: 'steady', category: 'hc' },
    { id: 's3', name: 'Mid Shelf', lengthKm: 3, avgGradient: 0.036, terrainStyle: 'steady' },
    { id: 's4', name: 'Descent / Flat Finale', lengthKm: 10, avgGradient: 0.005, terrainStyle: 'steady' },
  ]);
}

// ============================================================================
// 1. 350m Climb Lookahead & Schmitt Trigger Hysteresis
// ============================================================================
test('350m climb lookahead ignores brief rolling ramps and Schmitt trigger enforces enter/exit hysteresis', () => {
  const rampRoute = makeFlatWithBriefRampRoute();
  setActiveRoute(rampRoute);

  // Standing right on the 150m 6.5% bridge kicker: +150m and +350m are flat (~0%),
  // so 0.35*0.065 + 0.35*0 + 0.30*0 = ~2.27% < 4.5% enter threshold.
  const blendedOnRamp = sampleClimbLookaheadGradient(10040, rampRoute, 0.065);
  assert.ok(
    blendedOnRamp < TEAM_TACTICS_CONFIG.climbContext.enterGradient,
    `Expected brief ramp lookahead (${(blendedOnRamp * 100).toFixed(2)}%) to stay below 4.5%`
  );

  const player = makeRider({
    id: 'p1',
    isPlayer: true,
    teamRole: 'leader',
    distance: 10040,
    speed: 11.0,
    currentGradient: 0.065,
  });
  const group = makeGroup({
    id: 'g0',
    riderIds: ['p1'],
    leadDistance: 10040,
    avgSpeed: 11.0,
    gapToLeaderSeconds: 0,
  });
  const ctx = createTeamTacticsContextState();

  // Even holding on the brief bridge for 5 seconds must NOT trip mountain mode
  for (let i = 0; i < 10; i++) {
    stepTeamTacticsContext({
      state: ctx,
      player,
      allRiders: [player],
      groups: [group],
      route: rampRoute,
      dtSeconds: 0.5,
    });
  }
  assert.equal(ctx.trainContextMode, 'sprint');

  // Now move onto sustained >= 4.5% Alpine climb (at 12,000m inside 10km 7.2% climb)
  const mtnRoute = makeMountainClimbRoute();
  setActiveRoute(mtnRoute);
  player.distance = 12000;
  group.leadDistance = 12000;

  // After 2.0s (< 2.5s debounce), still in 'sprint'
  for (let i = 0; i < 4; i++) {
    stepTeamTacticsContext({
      state: ctx,
      player,
      allRiders: [player],
      groups: [group],
      route: mtnRoute,
      dtSeconds: 0.5,
    });
  }
  assert.equal(ctx.trainContextMode, 'sprint');

  // After 1.0s more (total 3.0s >= 2.5s), enters 'mountain'
  for (let i = 0; i < 2; i++) {
    stepTeamTacticsContext({
      state: ctx,
      player,
      allRiders: [player],
      groups: [group],
      route: mtnRoute,
      dtSeconds: 0.5,
    });
  }
  assert.equal(ctx.trainContextMode, 'mountain');

  // Enter the 3.6% mid shelf (inside 3.0%..4.5% deadband): must HOLD 'mountain' indefinitely
  player.distance = 20600;
  group.leadDistance = 20600;
  for (let i = 0; i < 20; i++) {
    stepTeamTacticsContext({
      state: ctx,
      player,
      allRiders: [player],
      groups: [group],
      route: mtnRoute,
      dtSeconds: 0.5,
    });
  }
  assert.equal(ctx.trainContextMode, 'mountain');

  // Enter flat finale (0.5% <= 3.0%): after 3.0s (< 4.0s) still 'mountain', after 4.5s exits to 'sprint'
  player.distance = 25000;
  group.leadDistance = 25000;
  for (let i = 0; i < 6; i++) {
    stepTeamTacticsContext({
      state: ctx,
      player,
      allRiders: [player],
      groups: [group],
      route: mtnRoute,
      dtSeconds: 0.5,
    });
  }
  assert.equal(ctx.trainContextMode, 'mountain');

  for (let i = 0; i < 3; i++) {
    stepTeamTacticsContext({
      state: ctx,
      player,
      allRiders: [player],
      groups: [group],
      route: mtnRoute,
      dtSeconds: 0.5,
    });
  }
  assert.equal(ctx.trainContextMode, 'sprint');
});

// ============================================================================
// 2. [3] Chase Schmitt Trigger (Breakaway <-> Panic Close) & Catch Completion
// ============================================================================
test('[3] Chase Schmitt trigger switches between Breakaway and Panic Close cleanly and settles calmly on catch', () => {
  const flatRoute = makeFlatWithBriefRampRoute();
  setActiveRoute(flatRoute);

  const player = makeRider({
    id: 'p1',
    isPlayer: true,
    team: 'User Team',
    teamRole: 'leader',
    distance: 5000,
    speed: 10.0,
  });
  const dom = makeRider({
    id: 'd1',
    bib: 2,
    team: 'User Team',
    teamRole: 'domestique',
    distance: 5001,
    speed: 10.0,
    criticalPower: 380,
  });
  const rival = makeRider({
    id: 'r1',
    bib: 21,
    team: 'Rival Team',
    isUserTeam: false,
    teamRole: 'leader',
    distance: 5500, // 500m / 10 m/s = 50s gap (<= 55s panic enter)
    speed: 10.0,
  });

  const makeGroups = (rivalDist: number, rivalInSameGroup = false): PelotonGroup[] => {
    rival.distance = rivalDist;
    if (rivalInSameGroup) {
      return [
        makeGroup({
          id: 'g0',
          riderIds: ['r1', 'd1', 'p1'],
          leadDistance: Math.max(rivalDist, 5001),
          avgSpeed: 10.0,
          gapToLeaderSeconds: 0,
        }),
      ];
    }
    return [
      makeGroup({
        id: 'g0',
        riderIds: ['r1'],
        leadDistance: rivalDist,
        avgSpeed: 10.0,
        gapToLeaderSeconds: 0,
      }),
      makeGroup({
        id: 'g1',
        riderIds: ['d1', 'p1'],
        leadDistance: 5001,
        avgSpeed: 10.0,
        gapToLeaderSeconds: (rivalDist - 5001) / 10.0,
      }),
    ];
  };

  const ctx = createTeamTacticsContextState();
  const riders = [rival, dom, player];

  // Gap = 50s (< 55s): after 2.0s (< 3.0s debounce), stays 'breakaway'
  for (let i = 0; i < 4; i++) {
    stepTeamTacticsContext({
      state: ctx,
      player,
      allRiders: riders,
      groups: makeGroups(5501),
      route: flatRoute,
      dtSeconds: 0.5,
    });
  }
  assert.equal(ctx.chaseSubMode, 'breakaway');
  assert.equal(ctx.hasActiveChaseTarget, true);

  // After 1.5s more (total 3.5s >= 3.0s), enters 'panic'
  for (let i = 0; i < 3; i++) {
    stepTeamTacticsContext({
      state: ctx,
      player,
      allRiders: riders,
      groups: makeGroups(5501),
      route: flatRoute,
      dtSeconds: 0.5,
    });
  }
  assert.equal(ctx.chaseSubMode, 'panic');

  // Verify Panic Close wattage in updateAiRiderDecisions is in [1.08, 1.25] * CP
  const panicDec = updateAiRiderDecisions(
    dom,
    riders,
    makeGroups(5501),
    0.5,
    'chase',
    [],
    undefined,
    1.0,
    true,
    undefined,
    ctx
  );
  assert.equal(panicDec.role, 'pull');
  assert.ok(
    panicDec.targetPower >= dom.criticalPower * 1.07 &&
      panicDec.targetPower <= dom.criticalPower * 1.26,
    `Expected Panic Close watts in 108-125% CP, got ${(panicDec.targetPower / dom.criticalPower).toFixed(2)}x CP`
  );

  // Move gap into deadband (62s, between 55s and 70s): must HOLD 'panic'
  for (let i = 0; i < 12; i++) {
    stepTeamTacticsContext({
      state: ctx,
      player,
      allRiders: riders,
      groups: makeGroups(5621),
      route: flatRoute,
      dtSeconds: 0.5,
    });
  }
  assert.equal(ctx.chaseSubMode, 'panic');

  // Expand gap to 75s (>= 70s) for 3.5s -> exits back to 'breakaway'
  for (let i = 0; i < 7; i++) {
    stepTeamTacticsContext({
      state: ctx,
      player,
      allRiders: riders,
      groups: makeGroups(5751),
      route: flatRoute,
      dtSeconds: 0.5,
    });
  }
  assert.equal(ctx.chaseSubMode, 'breakaway');

  // Immediate rival attack off front of our own group (<= 15s) -> instant 'panic'
  rival.targetRole = 'attack';
  stepTeamTacticsContext({
    state: ctx,
    player,
    allRiders: riders,
    groups: makeGroups(5040, true),
    route: flatRoute,
    dtSeconds: 0.25,
  });
  assert.equal(ctx.chaseSubMode, 'panic');

  // Catch completion: rival caught & drafting inside our group -> no rival ahead
  rival.targetRole = 'draft';
  rival.distance = 5000;
  const caughtGroups = makeGroups(5000, true);
  stepTeamTacticsContext({
    state: ctx,
    player,
    allRiders: riders,
    groups: caughtGroups,
    route: flatRoute,
    dtSeconds: 0.5,
  });
  assert.equal(ctx.hasActiveChaseTarget, false);
  assert.equal(ctx.activeThreatGapSec, 0);
  assert.equal(ctx.chaseSubMode, 'breakaway');

  // Workers settle calmly into low-cost front tempo (80-86% CP), NOT Panic watts
  const caughtDec = updateAiRiderDecisions(
    dom,
    riders,
    caughtGroups,
    0.5,
    'chase',
    [],
    undefined,
    1.0,
    true,
    undefined,
    ctx
  );
  assert.equal(caughtDec.role, 'pull');
  assert.ok(
    caughtDec.targetPower >= dom.criticalPower * 0.79 &&
      caughtDec.targetPower <= dom.criticalPower * 0.87,
    `Expected calm settled tempo 80-86% CP on catch, got ${(caughtDec.targetPower / dom.criticalPower).toFixed(2)}x CP`
  );
});

// ============================================================================
// 3. [2] Control Threat Scoring (Adjustment 1: Exclude User Team + Stage Rating)
// ============================================================================
test('[2] Control excludes user-team attackers and uses stage-relevant ratings for Gatekeeper triggers', () => {
  const mtnRoute = makeMountainClimbRoute();
  setActiveRoute(mtnRoute);
  assert.equal(classifyStageThreatProfile(mtnRoute), 'mountain');

  const player = makeRider({
    id: 'p1',
    isPlayer: true,
    team: 'User Team',
    teamRole: 'leader',
    gcRank: 3,
    distance: 12000,
    speed: 8.0,
  });
  const ctrlDom = makeRider({
    id: 'd1',
    bib: 2,
    team: 'User Team',
    teamRole: 'domestique',
    distance: 12002,
    speed: 8.0,
    criticalPower: 370,
  });
  const ownAttacker = makeRider({
    id: 'd-atk',
    bib: 3,
    team: 'User Team',
    isUserTeam: true,
    teamRole: 'domestique',
    gcRank: 2,
    criticalPower: 420,
    weightKg: 62,
    distance: 12160, // 20s ahead of player group
    speed: 8.5,
    playerOrderedBreakaway: true,
  });

  // Case A: Only our own teammate ([4] Attack) is up the road -> NEVER triggers Gatekeeping
  const ownGroups: PelotonGroup[] = [
    makeGroup({
      id: 'g0',
      riderIds: ['d-atk'],
      leadDistance: 12160,
      avgSpeed: 8.5,
      gapToLeaderSeconds: 0,
    }),
    makeGroup({
      id: 'g1',
      riderIds: ['d1', 'p1'],
      leadDistance: 12002,
      avgSpeed: 8.0,
      gapToLeaderSeconds: 20,
    }),
  ];

  const ownThreat = evaluateControlThreat({
    player,
    playerGroup: ownGroups[1],
    playerGroupIdx: 1,
    groups: ownGroups,
    allRiders: [ownAttacker, ctrlDom, player],
    stageKind: 'mountain',
    distToFinishKm: 21,
    userTeamName: 'User Team',
  });
  assert.equal(ownThreat.hasRivalAhead, false);
  assert.equal(ownThreat.peakThreatScore, 0);

  // Case B: Pure flat sprinter in an early mountain break -> low mountain rating, NO Gatekeeper surge
  const pureSprinter = makeRider({
    id: 'rival-sprinter',
    bib: 31,
    team: 'Sprint Squad',
    isUserTeam: false,
    teamRole: 'domestique',
    archetype: 'sprinter',
    phenotype: 'Pure Sprinter',
    weightKg: 78,
    criticalPower: 360, // 4.61 W/kg
    maxSprintPower: 1680,
    cdaBase: 0.27,
    gcRank: 65,
    gcTimeGapSeconds: 1800,
    distance: 12160,
    speed: 8.0,
  });

  const sprinterMtnRating = getStageRelevantRating(pureSprinter, 'mountain');
  const sprinterFlatRating = getStageRelevantRating(pureSprinter, 'flat');
  assert.ok(
    sprinterMtnRating < 62 && sprinterFlatRating > 85,
    `Expected sprinter to rate low on mountain (${sprinterMtnRating.toFixed(1)}) and high on flat (${sprinterFlatRating.toFixed(1)})`
  );

  const sprinterGroups: PelotonGroup[] = [
    makeGroup({
      id: 'g0',
      riderIds: ['rival-sprinter'],
      leadDistance: 12160,
      avgSpeed: 8.0,
      gapToLeaderSeconds: 0,
    }),
    makeGroup({
      id: 'g1',
      riderIds: ['d1', 'p1'],
      leadDistance: 12002,
      avgSpeed: 8.0,
      gapToLeaderSeconds: 20,
    }),
  ];

  const sprinterThreat = evaluateControlThreat({
    player,
    playerGroup: sprinterGroups[1],
    playerGroupIdx: 1,
    groups: sprinterGroups,
    allRiders: [pureSprinter, ctrlDom, player],
    stageKind: 'mountain',
    distToFinishKm: 21,
    userTeamName: 'User Team',
  });
  assert.equal(sprinterThreat.hasRivalAhead, true);
  assert.ok(
    sprinterThreat.peakThreatScore < TEAM_TACTICS_CONFIG.control.gatekeeperThreatThreshold,
    `Pure sprinter on mountain stage should NOT trigger Gatekeeper (score=${sprinterThreat.peakThreatScore.toFixed(2)})`
  );

  // Case C: Elite GC climber attacking on mountain stage -> triggers GATEKEEPING & ramps worker to 102-115% CP
  const gcClimber = makeRider({
    id: 'rival-gc',
    bib: 41,
    team: 'GC Rivals',
    isUserTeam: false,
    teamRole: 'leader',
    teamTarget: 'gc',
    archetype: 'climber',
    phenotype: 'GC Climber',
    weightKg: 60,
    criticalPower: 385, // 6.42 W/kg
    wPrimeMax: 21000,
    maxSprintPower: 1020,
    gcRank: 2,
    gcTimeGapSeconds: 25,
    distance: 12160,
    speed: 8.2,
  });

  const climberMtnRating = getStageRelevantRating(gcClimber, 'mountain');
  const climberFlatRating = getStageRelevantRating(gcClimber, 'flat');
  assert.ok(
    climberMtnRating > 90 && climberFlatRating < 65,
    `Expected climber to rate high on mountain (${climberMtnRating.toFixed(1)}) and low on flat (${climberFlatRating.toFixed(1)})`
  );

  const gcGroups: PelotonGroup[] = [
    makeGroup({
      id: 'g0',
      riderIds: ['rival-gc'],
      leadDistance: 12160,
      avgSpeed: 8.2,
      gapToLeaderSeconds: 0,
    }),
    makeGroup({
      id: 'g1',
      riderIds: ['d1', 'p1'],
      leadDistance: 12002,
      avgSpeed: 8.0,
      gapToLeaderSeconds: 20,
    }),
  ];

  const ctx = createTeamTacticsContextState();
  stepTeamTacticsContext({
    state: ctx,
    player,
    allRiders: [gcClimber, ctrlDom, player],
    groups: gcGroups,
    route: mtnRoute,
    dtSeconds: 0.5,
  });
  assert.equal(ctx.gatekeeperActive, true);
  assert.equal(ctx.controlSubStatus, 'gatekeeping');

  const gkDec = updateAiRiderDecisions(
    ctrlDom,
    [gcClimber, ctrlDom, player],
    gcGroups,
    0.5,
    'control',
    [],
    undefined,
    1.0,
    true,
    undefined,
    ctx
  );
  assert.equal(gkDec.role, 'pull');
  assert.ok(
    gkDec.targetPower >= ctrlDom.criticalPower * 1.01 &&
      gkDec.targetPower <= ctrlDom.criticalPower * 1.16,
    `Expected Gatekeeper surge in 102-115% CP, got ${(gkDec.targetPower / ctrlDom.criticalPower).toFixed(2)}x CP`
  );

  // Even if threat immediately clears, min-hold timer (12s) holds Gatekeeper active until elapsed
  const clearedGroups: PelotonGroup[] = [
    makeGroup({
      id: 'g0',
      riderIds: ['d1', 'p1', 'rival-gc'],
      leadDistance: 12002,
      avgSpeed: 8.0,
      gapToLeaderSeconds: 0,
    }),
  ];
  gcClimber.distance = 12000;
  gcClimber.targetRole = 'draft';
  stepTeamTacticsContext({
    state: ctx,
    player,
    allRiders: [ctrlDom, player, gcClimber],
    groups: clearedGroups,
    route: mtnRoute,
    dtSeconds: 1.0,
  });
  assert.equal(ctx.gatekeeperActive, true);

  for (let i = 0; i < 12; i++) {
    stepTeamTacticsContext({
      state: ctx,
      player,
      allRiders: [ctrlDom, player, gcClimber],
      groups: clearedGroups,
      route: mtnRoute,
      dtSeconds: 1.0,
    });
  }
  assert.equal(ctx.gatekeeperActive, false);
});

// ============================================================================
// 4. Passive Pre-Race Protect Leader Baseline & Nose-Hold Collision Stability
// ============================================================================
test('Protect Leader holds player nose cleanly under [1] Sit In, avoids activeDuty gutter escape, and resists lateral shoves', () => {
  const flatRoute = makeFlatWithBriefRampRoute();
  setActiveRoute(flatRoute);

  const player = makeRider({
    id: 'p1',
    bib: 1,
    isPlayer: true,
    team: 'User Team',
    teamRole: 'leader',
    distance: 4000,
    speed: 11.5,
    laneOffset: 0,
  });
  const prot1 = makeRider({
    id: 'prot1',
    bib: 2,
    team: 'User Team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    rating: 85,
    distance: 4002.35, // seated right at primary nose offset (+2.35m)
    speed: 11.5,
    criticalPower: 375,
    laneOffset: 0,
  });
  const prot2 = makeRider({
    id: 'prot2',
    bib: 3,
    team: 'User Team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    rating: 80,
    distance: 4004.5, // secondary protector (+4.50m)
    speed: 11.5,
    criticalPower: 365,
    laneOffset: 0,
  });
  const rival = makeRider({
    id: 'r1',
    bib: 21,
    team: 'Rival Team',
    isUserTeam: false,
    teamRole: 'domestique',
    distance: 4002.35,
    speed: 11.5,
    laneOffset: 0.45,
  });

  const riders = [prot2, prot1, rival, player];
  const groups = partitionPelotonGroups(riders, []);

  assert.equal(getProtectorNoseSlotIndex(prot1, player, riders), 0);
  assert.equal(getProtectorNoseSlotIndex(prot2, player, riders), 1);
  assert.equal(isProtectorSeatedOnLeaderNose(prot1, player, 0), true);
  assert.equal(isProtectorSeatedOnLeaderNose(prot2, player, 1), true);

  // Under [1] Sit In, primary protector modulates smoothly on nose and stamps isHoldingLeaderNose = true
  const ctx = createTeamTacticsContextState();
  const decProt1 = updateAiRiderDecisions(
    prot1,
    riders,
    groups,
    0.2,
    'sit-in',
    [],
    undefined,
    1.0,
    true,
    undefined,
    ctx
  );
  assert.equal(prot1.isHoldingLeaderNose, true);
  assert.equal(decProt1.role, 'draft');
  assert.ok(
    decProt1.targetPower <= prot1.criticalPower * (TEAM_TACTICS_CONFIG.protect.noseMaxPowerRatio + 0.01),
    `Expected smooth nose modulation <= 1.02x CP, got ${(decProt1.targetPower / prot1.criticalPower).toFixed(2)}x CP`
  );

  // Adjustment 2: Seated nose-holder must NOT trigger activeDutyFilterActive (prevents gutter escape)
  assert.equal(isRiderActiveDutyDomestique(prot1, 'sit-in', riders), false);

  // When shuffled behind the player (-2.5m), isHoldingLeaderNose clears and activeDutyFilterActive activates to filter back up
  prot1.distance = 3997.5;
  updateAiRiderDecisions(
    prot1,
    riders,
    groups,
    0.2,
    'sit-in',
    [],
    undefined,
    1.0,
    true,
    undefined,
    ctx
  );
  assert.equal(prot1.isHoldingLeaderNose, false);
  assert.equal(isRiderActiveDutyDomestique(prot1, 'sit-in', riders), true);

  // Adjustment 2 Collision Stability: Compare lateral displacement of a nose-holding protector
  // vs an ordinary drafting rider when squeezed by an overlapping rival at the same longitudinal distance.
  const simProt = new PackPositioning3D();
  const simDraft = new PackPositioning3D();

  const pA = makeRider({ id: 'pA', isPlayer: true, teamRole: 'leader', distance: 5000, laneOffset: 0, speed: 11.5 });
  const noseProt = makeRider({
    id: 'nProt',
    bib: 2,
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    isHoldingLeaderNose: true,
    targetRole: 'pull',
    distance: 5002.35,
    laneOffset: 0,
    speed: 11.5,
  });
  const rivalA = makeRider({
    id: 'rivA',
    bib: 22,
    team: 'Rival',
    isUserTeam: false,
    distance: 5002.35,
    laneOffset: 0.30,
    speed: 11.5,
  });

  const pB = makeRider({ id: 'pB', isPlayer: true, teamRole: 'leader', distance: 5000, laneOffset: 0, speed: 11.5 });
  const normalDom = makeRider({
    id: 'normDom',
    bib: 4,
    teamRole: 'domestique',
    isHoldingLeaderNose: false,
    targetRole: 'draft',
    distance: 5002.35,
    laneOffset: 0,
    speed: 11.5,
  });
  const rivalB = makeRider({
    id: 'rivB',
    bib: 23,
    team: 'Rival',
    isUserTeam: false,
    distance: 5002.35,
    laneOffset: 0.30,
    speed: 11.5,
  });

  const spline = new CourseSpline3D(flatRoute);
  noseProt.lane3dM = 0.0;
  rivalA.lane3dM = 0.25;
  pA.lane3dM = 0.0;
  normalDom.lane3dM = 0.0;
  rivalB.lane3dM = 0.25;
  pB.lane3dM = 0.0;

  const totalDistM = flatRoute.totalDistanceKm * 1000;
  for (let i = 0; i < 20; i++) {
    simProt.update([noseProt, rivalA, pA], spline, 1 / 30, totalDistM, false);
    simDraft.update([normalDom, rivalB, pB], spline, 1 / 30, totalDistM, false);
  }

  assert.ok(
    Math.abs(noseProt.lane3dM ?? 0) < Math.abs(normalDom.lane3dM ?? 0),
    `Expected nose-holding protector (|x|=${Math.abs(noseProt.lane3dM ?? 0).toFixed(3)}m) to resist rival shove more firmly than a passive drafter (|x|=${Math.abs(normalDom.lane3dM ?? 0).toFixed(3)}m)`
  );
});

// ============================================================================
// 5. Strict Worker Recruitment Hierarchy & ChaseCoalition Protector Reservation
// ============================================================================
test('selectUserTeamWorkers and ChaseCoalition recruit unassigned domestiques first and reserve primary protector', () => {
  const player = makeRider({ id: 'p1', bib: 1, isPlayer: true, teamRole: 'leader' });
  const prot1 = makeRider({ id: 'prot1', bib: 2, stageJob: 'protect-leader', criticalPower: 390, rating: 86 });
  const prot2 = makeRider({ id: 'prot2', bib: 3, stageJob: 'protect-leader', criticalPower: 375, rating: 81 });
  const dom1 = makeRider({ id: 'dom1', bib: 4, stageJob: undefined, criticalPower: 360, rating: 78 });
  const dom2 = makeRider({ id: 'dom2', bib: 5, stageJob: 'breakaway', criticalPower: 355, rating: 77 });

  const out: RiderState[] = [];

  // Tier 1: With 2 unassigned domestiques, requesting 2 workers picks ONLY dom1/dom2 (zero protectors)
  selectUserTeamWorkers({
    groupRiders: [player, prot1, prot2, dom1, dom2],
    teamName: 'User Team',
    mode: 'control',
    maxWorkers: 2,
    minWPrimeRatio: 0.22,
    out,
  });
  assert.equal(out.length, 2);
  assert.ok(out.every((r) => r.stageJob !== 'protect-leader'));

  // Tier 1 for [4] Attack picks the breakaway specialist first, never touching protectors
  selectUserTeamWorkers({
    groupRiders: [player, prot1, prot2, dom1, dom2],
    teamName: 'User Team',
    mode: 'attack',
    maxWorkers: 1,
    minWPrimeRatio: 0.45,
    out,
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'dom2');

  // Tier 2: Zero unassigned domestiques, 2 protectors -> recruits secondary protector (prot2), keeps primary (prot1) on nose
  selectUserTeamWorkers({
    groupRiders: [player, prot1, prot2],
    teamName: 'User Team',
    mode: 'control',
    maxWorkers: 2,
    minWPrimeRatio: 0.22,
    out,
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'prot2');

  // Tier 3: Only 1 protector left in group -> last-resort recruitment pulls prot1
  selectUserTeamWorkers({
    groupRiders: [player, prot1],
    teamName: 'User Team',
    mode: 'panic-chase',
    maxWorkers: 1,
    minWPrimeRatio: 0.20,
    out,
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'prot1');

  // ChaseCoalition Breakaway Mode: forceIncludeUserTeam opts user team in AND reserves primary protector
  const flatRoute = makeFlatWithBriefRampRoute();
  setActiveRoute(flatRoute);
  const breakRival = makeRider({
    id: 'brk1',
    bib: 31,
    team: 'Break Squad',
    isUserTeam: false,
    teamRole: 'domestique',
    distance: 11200, // 1200m ahead (~110s)
    speed: 11.0,
  });
  const pelotonSquad = [
    makeRider({ id: 'p1', bib: 1, isPlayer: true, teamRole: 'leader', distance: 10000, speed: 11.0 }),
    makeRider({ id: 'prot1', bib: 2, stageJob: 'protect-leader', criticalPower: 400, distance: 10002, speed: 11.0 }),
    makeRider({ id: 'dom1', bib: 4, stageJob: undefined, criticalPower: 360, distance: 10001, speed: 11.0 }),
    makeRider({ id: 'r2', bib: 41, team: 'Other', isUserTeam: false, distance: 9999, speed: 11.0 }),
    makeRider({ id: 'r3', bib: 42, team: 'Other', isUserTeam: false, distance: 9998, speed: 11.0 }),
    makeRider({ id: 'r4', bib: 43, team: 'Other', isUserTeam: false, distance: 9997, speed: 11.0 }),
    makeRider({ id: 'r5', bib: 44, team: 'Other', isUserTeam: false, distance: 9996, speed: 11.0 }),
    makeRider({ id: 'r6', bib: 45, team: 'Other', isUserTeam: false, distance: 9995, speed: 11.0 }),
    makeRider({ id: 'r7', bib: 46, team: 'Other', isUserTeam: false, distance: 9994, speed: 11.0 }),
    makeRider({ id: 'r8', bib: 47, team: 'Other', isUserTeam: false, distance: 9993, speed: 11.0 }),
  ];
  const allCoalitionRiders = [breakRival, ...pelotonSquad];
  const coalitionGroups = partitionPelotonGroups(allCoalitionRiders, []);

  updateChaseCoalitions(
    coalitionGroups,
    allCoalitionRiders,
    1.0,
    {
      forceIncludeUserTeam: true,
      catchTargetDistanceM: TEAM_TACTICS_CONFIG.chase.coalitionCatchTargetM,
      totalDistanceKm: flatRoute.totalDistanceKm,
    }
  );

  const pelotonGroup = coalitionGroups[1];
  const coalitionState = pelotonGroup.chaseCoalition!;
  assert.ok(coalitionState, 'Expected chaseCoalition state on peloton group');
  assert.equal(coalitionState.active, true, 'Expected Breakaway Mode to spin up ChaseCoalition with user team opted in');
  assert.ok(coalitionState.eligibleTeams.includes('User Team'));
  const committedIds = [...coalitionState.pacelineRiderIds, ...coalitionState.filteringRiderIds];
  assert.ok(committedIds.includes('dom1'), 'Expected unassigned domestique dom1 in coalition chase squad');
  assert.ok(
    !committedIds.includes('prot1'),
    'Expected primary protect-leader prot1 to be reserved out of coalition chase squad when dom1 is available'
  );

  // Also verify updateGroupPacelines respects Breakaway Coalition under [3] Chase without overwriting nose protector
  const ctxBreak = createTeamTacticsContextState();
  ctxBreak.chaseSubMode = 'breakaway';
  ctxBreak.hasActiveChaseTarget = true;
  ctxBreak.activeThreatGapSec = 109;
  updateGroupPacelines(
    coalitionGroups,
    allCoalitionRiders,
    0.5,
    'chase',
    30,
    false,
    true,
    0,
    null,
    null,
    ctxBreak
  );
  const protAfter = allCoalitionRiders.find((r) => r.id === 'prot1')!;
  assert.notEqual(protAfter.chaseStatus, 'PACELINE_PULLING');
});

// ============================================================================
// 6. Legacy Mid-Stage Snapshot Migration (Adjustment 4)
// ============================================================================
test('Legacy mid-stage snapshots migrate work -> control and v1 chase -> sit-in while preserving v2 chase and Group Ride', () => {
  // Legacy race snapshots (schema v1 / undefined)
  assert.equal(migrateSnapshotTeamOrder('work', undefined, false), 'control');
  assert.equal(migrateSnapshotTeamOrder('work', 1, false), 'control');
  assert.equal(migrateSnapshotTeamOrder('chase', undefined, false), 'sit-in');
  assert.equal(migrateSnapshotTeamOrder('chase', 1, false), 'sit-in');
  assert.equal(migrateSnapshotTeamOrder('sit-in', 1, false), 'sit-in');
  assert.equal(migrateSnapshotTeamOrder('break', 1, false), 'break');

  // New schema v2 race snapshots preserve 'chase' and 'control'
  assert.equal(migrateSnapshotTeamOrder('chase', 2, false), 'chase');
  assert.equal(migrateSnapshotTeamOrder('control', 2, false), 'control');

  // Group Ride snapshots remain completely untouched
  assert.equal(migrateSnapshotTeamOrder('work', 1, true), 'work');
  assert.equal(migrateSnapshotTeamOrder('chase', 1, true), 'chase');
  assert.equal(migrateSnapshotTeamOrder('warmup', 1, true), 'warmup');

  // Newly built snapshots stamp schema version 2
  const snap = buildMidStageSnapshot({
    stageNumber: 1,
    elapsedSeconds: 120,
    winnerFinishTime: null,
    lastKomAnnounced: false,
    lastFinishAnnounced: false,
    allFinishedAnnounced: false,
    activeSectorId: 's1',
    tacticalStatusText: 'Control',
    feedStationsMeters: [],
    announcedFeedStations: new Set(),
    playerTeamOrder: 'chase',
    finishers: [],
    bannerCrossings: [],
    commentary: [],
    riders: [makeRider({ id: 'p1', isPlayer: true, teamRole: 'leader' })],
  });
  assert.equal(snap.teamOrderSchemaVersion, TEAM_TACTICS_CONFIG.snapshotTeamOrderSchemaVersion);
  assert.equal(snap.playerTeamOrder, 'chase');
});
