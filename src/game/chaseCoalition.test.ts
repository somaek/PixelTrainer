import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHASE_PHASE1_EXCEEDED_MAX_CP,
  CHASE_PHASE1_EXCEEDED_MIN_CP,
  CHASE_PHASE2_MAX_CP,
  CHASE_PHASE2_MIN_CP,
  CHASE_PHASE2_W_PRIME_ROTATE_RATIO,
  CHASE_PHASE3_MAX_CP,
  CHASE_PHASE3_MIN_CP,
  computeDynamicChaseTargetSpeed,
  computeFrontChaserTargetWatts,
  createChaseCoalitionState,
  evaluateChaseCoalitionAiDirective,
  evaluateChaseCoalitionPhase,
  getPanicPeelWPrimeRatio,
  selectEligibleChaseCoalitionTeams,
  updateChaseCoalitions,
} from './chaseCoalition.ts';
import {
  applyPacelineCollisionAutoBrake,
  partitionPelotonGroups,
  updateAllRidersDraft,
  updateGroupPacelines,
  updateTacticalLanes,
} from './drafting.ts';
import { updateAiRiderDecisions } from './ai.ts';
import { stepPhysics } from './physics.ts';
import { updateWPrimeBalance } from './physiology.ts';
import { createSprintTrainCoordinatorState, updateSprintTrains } from './sprintTrain.ts';
import { CLASSIC_ROUTE, setActiveRoute } from './track.ts';
import { PackPositioning3D } from './render3d/packPositioning3d.ts';
import { CourseSpline3D } from './render3d/courseSpline3d.ts';
import { CourseRoute, PelotonGroup, RiderState } from './types.ts';

const FLAT_50KM_ROUTE: CourseRoute = {
  id: 'chase-coalition-flat-50k',
  name: 'Chase Coalition Flat 50k',
  description: 'Flat 50km verification route for chase coalitions',
  totalDistanceKm: 50,
  totalAscentMeters: 80,
  maxGradient: 0.008,
  theme: 'classic',
  sectors: [
    {
      id: 'flat-all',
      name: 'Flat Highway',
      description: 'Flat tarmac road',
      startKm: 0,
      endKm: 50,
      avgGradient: 0,
      maxGradient: 0.008,
      roadType: 'tarmac',
    },
  ],
};

function makeRider(overrides: Partial<RiderState> = {}): RiderState {
  return {
    id: overrides.id ?? 'r-1',
    name: overrides.name ?? 'Rider',
    bib: overrides.bib ?? 1,
    isPlayer: overrides.isPlayer ?? false,
    isUserTeam: overrides.isUserTeam ?? false,
    archetype: overrides.archetype ?? 'rouleur',
    phenotype: overrides.phenotype ?? 'Rouleur',
    team: overrides.team ?? 'Team Alpha',
    teamRole: overrides.teamRole ?? 'domestique',
    raceMode: overrides.raceMode ?? 'team',
    jerseyColor: '#FFD700',
    accentColor: '#121824',
    helmetColor: '#FFFFFF',
    skinTone: '#F1C27D',
    weightKg: overrides.weightKg ?? 72,
    bikeWeightKg: 8.0,
    criticalPower: overrides.criticalPower ?? 390,
    wPrimeMax: overrides.wPrimeMax ?? 22000,
    wPrimeBal: overrides.wPrimeBal ?? 22000,
    cdaBase: overrides.cdaBase ?? 0.275,
    maxSprintPower: overrides.maxSprintPower ?? 1250,
    rating: overrides.rating ?? 80,
    distance: overrides.distance ?? 30000,
    speed: overrides.speed ?? 12.5,
    power: overrides.power ?? 320,
    cadence: 92,
    glycogenPercent: 90,
    heartRate: 162,
    posture: 'drops',
    controlMode: 'tactical',
    targetRole: 'draft',
    targetPower: overrides.targetPower ?? 320,
    draftBenefit: overrides.draftBenefit ?? 0.35,
    currentGradient: 0,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 0,
    gelsRemaining: 2,
    gelCooldown: 0,
    harmony: 80,
    pedalAngle: 0,
    laneOffset: overrides.laneOffset ?? 0,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    ...overrides,
  };
}

function buildMultiTeamPelotonScenario(params: {
  pelotonNoseM: number;
  gapMeters: number;
  breakawayTeams?: string[];
  breakawayCount?: number;
  breakawaySpeed?: number;
  pelotonSpeed?: number;
  pelotonTeams?: Array<{
    name: string;
    leaderRating: number;
    isSprinter?: boolean;
    domCount?: number;
    domCp?: number;
  }>;
}): { riders: RiderState[]; groups: PelotonGroup[] } {
  const {
    pelotonNoseM,
    gapMeters,
    breakawayTeams = ['Break Squad'],
    breakawayCount = 1,
    breakawaySpeed = 13.0,
    pelotonSpeed = 12.2,
    pelotonTeams = [
      { name: 'Sprint A', leaderRating: 92, isSprinter: true, domCount: 4, domCp: 410 },
      { name: 'Sprint B', leaderRating: 90, isSprinter: true, domCount: 4, domCp: 405 },
      { name: 'GC C', leaderRating: 88, isSprinter: false, domCount: 4, domCp: 400 },
      { name: 'Sprint D', leaderRating: 86, isSprinter: true, domCount: 3, domCp: 395 },
      { name: 'Break Squad', leaderRating: 89, isSprinter: true, domCount: 3, domCp: 400 },
    ],
  } = params;

  const riders: RiderState[] = [];
  let bib = 1;

  // Breakaway riders
  for (let i = 0; i < breakawayCount; i++) {
    const team = breakawayTeams[i % breakawayTeams.length];
    riders.push(
      makeRider({
        id: `brk-${i + 1}`,
        name: `Breakaway ${i + 1}`,
        bib: bib++,
        team,
        teamRole: 'domestique',
        stageJob: 'breakaway',
        criticalPower: 385,
        wPrimeMax: 21000,
        wPrimeBal: 19500,
        rating: 79,
        distance: pelotonNoseM + gapMeters - i * 2.1,
        speed: breakawaySpeed,
        power: 375,
        targetPower: 375,
        targetRole: 'pull',
        laneOffset: 0,
      })
    );
  }

  // Peloton teams
  let slotOffset = 0;
  for (const t of pelotonTeams) {
    // Protected Leader / Sprinter tucked in peloton draft
    riders.push(
      makeRider({
        id: `${t.name}-ldr`,
        name: `${t.name} Leader`,
        bib: bib++,
        team: t.name,
        teamRole: 'leader',
        isProtectedSprinter: Boolean(t.isSprinter),
        archetype: t.isSprinter ? 'sprinter' : 'all-rounder',
        phenotype: t.isSprinter ? 'Sprinter' : 'GC Contender',
        stageJob: t.isSprinter ? 'win-stage' : 'protect-gc',
        maxSprintPower: t.isSprinter ? 1620 : 1200,
        criticalPower: 405,
        rating: t.leaderRating,
        gcRank: t.isSprinter ? 25 : 2,
        distance: pelotonNoseM - 6.2 - (slotOffset % 5) * 0.85,
        speed: pelotonSpeed,
        laneOffset: ((slotOffset % 3) - 1) * 0.35,
      })
    );
    slotOffset++;

    const domCount = t.domCount ?? 3;
    for (let d = 0; d < domCount; d++) {
      riders.push(
        makeRider({
          id: `${t.name}-dom-${d + 1}`,
          name: `${t.name} Dom ${d + 1}`,
          bib: bib++,
          team: t.name,
          teamRole: 'domestique',
          archetype: 'rouleur',
          phenotype: 'Rouleur',
          stageJob: d === 0 ? 'lead-out' : 'protect-leader',
          leadOutOrder: d === domCount - 1 ? 1 : d === domCount - 2 ? 2 : undefined,
          criticalPower: t.domCp ?? 400,
          wPrimeMax: 23000,
          wPrimeBal: 23000,
          rating: 78,
          distance: pelotonNoseM - d * 2.1 - (slotOffset % 3) * 0.6,
          speed: pelotonSpeed,
          laneOffset: ((d % 3) - 1) * 0.28,
        })
      );
      slotOffset++;
    }
  }

  const breakIds = riders.filter((r) => r.id.startsWith('brk-')).map((r) => r.id);
  const pelotonIds = riders.filter((r) => !r.id.startsWith('brk-')).map((r) => r.id);

  const groups: PelotonGroup[] = [
    {
      id: 'group-break',
      name: 'Breakaway',
      riderIds: breakIds,
      leaderId: breakIds[0] ?? '',
      leadDistance: pelotonNoseM + gapMeters,
      avgSpeed: breakawaySpeed,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      gapToLeaderSeconds: 0,
    },
    {
      id: 'group-peloton',
      name: 'Peloton',
      riderIds: pelotonIds,
      leaderId: pelotonIds[0] ?? '',
      leadDistance: pelotonNoseM,
      avgSpeed: pelotonSpeed,
      gapToNextAheadMeters: gapMeters,
      gapToNextAheadSeconds: gapMeters / Math.max(pelotonSpeed, breakawaySpeed, 1),
      gapToLeaderSeconds: gapMeters / Math.max(pelotonSpeed, breakawaySpeed, 1),
    },
  ];

  return { riders, groups };
}

test('Req 1: Multi-team ChaseCoalition selects 2-4 eligible teams, protects leaders, and withdraws team on bridge', () => {
  setActiveRoute(FLAT_50KM_ROUTE);
  const { riders, groups } = buildMultiTeamPelotonScenario({
    pelotonNoseM: 32000, // 18km to go -> Phase 2 Structured Reel-In
    gapMeters: 750,
    breakawayTeams: ['Break Squad'],
  });

  updateChaseCoalitions(groups, riders, 0.25, { totalDistanceKm: 50 });

  const cc = groups[1].chaseCoalition!;
  assert.equal(cc.active, true);
  assert.equal(cc.phase, 'STRUCTURED_REEL_IN');

  // Selects 2-4 interested teams and excludes 'Break Squad' which has a rider in the breakaway
  assert.ok(
    cc.eligibleTeams.length >= 2 && cc.eligibleTeams.length <= 4,
    `Expected 2-4 eligible teams, got ${cc.eligibleTeams.length}`
  );
  assert.equal(cc.eligibleTeams.includes('Break Squad'), false);

  // Total assigned chasers in Phase 2 should be 3-6 domestiques across eligible teams
  const assignedIds = [...cc.pacelineRiderIds, ...cc.filteringRiderIds, ...cc.peelingRiderIds];
  assert.ok(
    assignedIds.length >= 3 && assignedIds.length <= 6,
    `Expected 3-6 assigned chasers in Phase 2, got ${assignedIds.length}`
  );

  // Protected Sprinters and GC Leaders stay tucked in draft (never assigned to chase)
  for (const r of riders) {
    if (r.teamRole === 'leader' || r.isProtectedSprinter) {
      assert.equal(assignedIds.includes(r.id), false, `Protected leader ${r.id} should not chase`);
    }
  }

  // Bridge withdrawal: a rider from 'Sprint A' bridges clear ahead of peloton nose
  const sprintADomBridge = riders.find((r) => r.id === 'Sprint A-dom-3')!;
  assert.ok(cc.eligibleTeams.includes('Sprint A'));
  sprintADomBridge.distance = groups[1].leadDistance + 25;
  sprintADomBridge.targetRole = 'bridge';

  updateChaseCoalitions(groups, riders, 0.25, { totalDistanceKm: 50 });

  assert.equal(
    cc.eligibleTeams.includes('Sprint A'),
    false,
    'Team with rider bridging into breakaway must immediately withdraw from coalition'
  );
  for (const r of riders.filter((x) => x.team === 'Sprint A')) {
    assert.equal(
      r.chaseStatus ?? 'IDLE',
      'IDLE',
      `Withdrawn team rider ${r.id} must be cleared to IDLE`
    );
    assert.equal(cc.pacelineRiderIds.includes(r.id), false);
    assert.equal(cc.filteringRiderIds.includes(r.id), false);
  }
});

test('Req 2: Dynamic Closing-Speed Pacing computes exact 3km catch target and scales wattage without fixed caps', () => {
  setActiveRoute(FLAT_50KM_ROUTE);

  // 20km to go -> catchDistance = 17000m
  const p20 = computeDynamicChaseTargetSpeed({
    distanceToFinishM: 20000,
    gapMeters: 1000,
    breakawaySpeedMps: 12.5,
    pelotonSpeedMps: 12.5,
  });
  assert.equal(p20.catchDistanceM, 17000);
  assert.equal(p20.timeToCatchSec, 17000 / 12.5);
  const expectedClosing20 = 1000 / (17000 / 12.5);
  assert.ok(Math.abs(p20.requiredClosingSpeedMps - expectedClosing20) < 1e-9);
  assert.ok(Math.abs(p20.targetChaseSpeedMps - (12.5 + expectedClosing20)) < 1e-9);

  // Inside 3.2km to go -> catchDistance floored to 500m
  const p3 = computeDynamicChaseTargetSpeed({
    distanceToFinishM: 3200,
    gapMeters: 200,
    breakawaySpeedMps: 13.0,
    pelotonSpeedMps: 13.0,
  });
  assert.equal(p3.catchDistanceM, 500);
  const expectedClosing3 = 200 / (500 / 13.0);
  assert.ok(Math.abs(p3.targetChaseSpeedMps - (13.0 + expectedClosing3)) < 1e-9);

  // Wattage conversion scales with targetChaseSpeed and clamps to phase CP ceiling (no fixed wattage cap)
  const strongDom = makeRider({
    id: 'big-engine',
    criticalPower: 460,
    wPrimeMax: 25000,
    wPrimeBal: 24000,
    speed: 13.2,
    draftBenefit: 0,
  });
  const coalition = createChaseCoalitionState();
  coalition.active = true;
  coalition.phase = 'STRUCTURED_REEL_IN';
  coalition.pacing = computeDynamicChaseTargetSpeed({
    distanceToFinishM: 12000,
    gapMeters: 950,
    breakawaySpeedMps: 13.5,
    pelotonSpeedMps: 13.2,
  });
  const pelotonGroup: PelotonGroup = {
    id: 'p1',
    name: 'Peloton',
    riderIds: [strongDom.id],
    leaderId: strongDom.id,
    leadDistance: 38000,
    avgSpeed: 13.2,
    gapToNextAheadMeters: 950,
    gapToNextAheadSeconds: 950 / 13.5,
  };

  const pullPhase2 = computeFrontChaserTargetWatts({
    rider: strongDom,
    coalition,
    pelotonGroup,
    groupRiders: [strongDom],
  });
  // Above threshold (105-112% of 460W = 483-515W), proving no old ~410W fixed cap exists
  assert.ok(
    pullPhase2.targetWatts >= Math.round(460 * CHASE_PHASE2_MIN_CP) &&
      pullPhase2.targetWatts <= Math.round(460 * CHASE_PHASE2_MAX_CP),
    `Expected Phase 2 wattage in [483..515]W for 460W CP rider, got ${pullPhase2.targetWatts}W`
  );

  // In Panic phase, ceiling uncaps to 115-125% CP
  coalition.phase = 'PANIC';
  const pullPhase3 = computeFrontChaserTargetWatts({
    rider: strongDom,
    coalition,
    pelotonGroup,
    groupRiders: [strongDom],
  });
  assert.ok(
    pullPhase3.targetWatts >= Math.round(460 * CHASE_PHASE3_MIN_CP) &&
      pullPhase3.targetWatts <= Math.round(460 * CHASE_PHASE3_MAX_CP),
    `Expected Phase 3 wattage in [529..575]W for 460W CP rider, got ${pullPhase3.targetWatts}W`
  );
});

test('Req 3a: Phase 1 Leash (>25km) assigns 1-2 domestiques, matches under leash, and pulls 95-100% CP over leash', () => {
  setActiveRoute(FLAT_50KM_ROUTE);

  // Under 2-minute flat leash (60s gap at 35km to go)
  const underLeash = buildMultiTeamPelotonScenario({
    pelotonNoseM: 15000, // 35km to go
    gapMeters: 750, // ~60s
    breakawaySpeed: 12.2,
    pelotonSpeed: 12.2,
  });
  updateChaseCoalitions(underLeash.groups, underLeash.riders, 0.25, { totalDistanceKm: 50 });
  const cc1 = underLeash.groups[1].chaseCoalition!;
  assert.equal(cc1.phase, 'LEASH');
  const totalAssigned = cc1.pacelineRiderIds.length + cc1.filteringRiderIds.length;
  assert.ok(
    totalAssigned >= 1 && totalAssigned <= 2,
    `Phase 1 Leash must assign only 1-2 domestiques total, got ${totalAssigned}`
  );
  const front1 = underLeash.riders.find((r) => r.id === cc1.pacelineRiderIds[0])!;
  const pullUnder = computeFrontChaserTargetWatts({
    rider: front1,
    coalition: cc1,
    pelotonGroup: underLeash.groups[1],
    groupRiders: underLeash.riders.filter((r) => underLeash.groups[1].riderIds.includes(r.id)),
  });
  assert.ok(
    pullUnder.targetWatts <= Math.round(front1.criticalPower * 0.96),
    `Under leash limit should not burn above threshold, got ${pullUnder.targetWatts}W vs CP ${front1.criticalPower}W`
  );

  // Exceeding 2-minute flat leash (170s gap at 35km to go -> 4.85 s/km < 6 s/km so still LEASH)
  const overLeash = buildMultiTeamPelotonScenario({
    pelotonNoseM: 15000,
    gapMeters: 2100, // ~168s > 120s flat leash
    breakawaySpeed: 12.8,
    pelotonSpeed: 12.2,
  });
  updateChaseCoalitions(overLeash.groups, overLeash.riders, 0.25, { totalDistanceKm: 50 });
  const cc2 = overLeash.groups[1].chaseCoalition!;
  assert.equal(cc2.phase, 'LEASH');
  const front2 = overLeash.riders.find((r) => r.id === cc2.pacelineRiderIds[0])!;
  front2.draftBenefit = 0;
  const pullOver = computeFrontChaserTargetWatts({
    rider: front2,
    coalition: cc2,
    pelotonGroup: overLeash.groups[1],
    groupRiders: overLeash.riders.filter((r) => overLeash.groups[1].riderIds.includes(r.id)),
  });
  assert.ok(
    pullOver.targetWatts >= Math.round(front2.criticalPower * CHASE_PHASE1_EXCEEDED_MIN_CP) &&
      pullOver.targetWatts <= Math.round(front2.criticalPower * CHASE_PHASE1_EXCEEDED_MAX_CP),
    `Over leash limit should pull at 95-100% CP, got ${pullOver.targetWatts}W for CP ${front2.criticalPower}W`
  );
});

test('Req 3b: Phase 2 Structured Reel-In rotates off at 40% W\', peels laterally, and slots into rear in draft', () => {
  setActiveRoute(FLAT_50KM_ROUTE);
  const { riders, groups } = buildMultiTeamPelotonScenario({
    pelotonNoseM: 32000, // 18km to go
    gapMeters: 800,
    breakawaySpeed: 13.8,
    pelotonSpeed: 13.8,
  });

  // Put all non-Break-Squad domestiques interleaved near the nose so the multi-team paceline forms immediately
  const nonBreakTeams = ['Sprint A', 'Sprint B', 'GC C', 'Sprint D'];
  let offset = 0;
  for (let dIdx = 1; dIdx <= 4; dIdx++) {
    for (const tName of nonBreakTeams) {
      const dom = riders.find((r) => r.id === `${tName}-dom-${dIdx}`);
      if (dom) {
        dom.distance = 32000 - offset * 2.05;
        dom.laneOffset = 0;
        offset++;
      }
    }
  }
  for (const r of riders) {
    if (!r.id.startsWith('brk-') && r.team === 'Break Squad') {
      r.distance = 31970;
      r.laneOffset = 0.45;
    }
  }

  updateChaseCoalitions(groups, riders, 0.25, { totalDistanceKm: 50 });
  const cc = groups[1].chaseCoalition!;
  assert.equal(cc.phase, 'STRUCTURED_REEL_IN');
  assert.ok(cc.pacelineRiderIds.length >= 3, `Expected >= 3 paceline riders, got ${cc.pacelineRiderIds.length}`);

  const initialFrontId = cc.pacelineRiderIds[0];
  const initialFront = riders.find((r) => r.id === initialFrontId)!;

  // Drop front chaser's W' to 40% to trigger Phase 2 rotation peel-off
  initialFront.wPrimeBal = initialFront.wPrimeMax * CHASE_PHASE2_W_PRIME_ROTATE_RATIO;
  updateChaseCoalitions(groups, riders, 0.25, { totalDistanceKm: 50 });

  assert.equal(initialFront.chaseStatus, 'PEELING_OFF');
  assert.ok(cc.peelingRiderIds.includes(initialFrontId));
  assert.notEqual(cc.pacelineRiderIds[0], initialFrontId, 'Fresh teammate/coalition rider should take slot 0');
  assert.ok(Math.abs(initialFront.pacelineLaneTarget ?? 0) >= 0.75, 'Peeling rider must swing laterally away');

  // Verify peeling rider drops power briefly
  const peelDir = evaluateChaseCoalitionAiDirective(initialFront, groups[1], groups, riders);
  assert.ok(peelDir);
  assert.ok(
    peelDir.targetPower <= Math.round(initialFront.criticalPower * 0.56),
    `Peeling rider should drop power briefly, got ${peelDir.targetPower}W`
  );

  // Move peeling rider behind the tail of the chase paceline -> should slot into rear as PACELINE_DRAFTING
  const tailId = cc.pacelineRiderIds[cc.pacelineRiderIds.length - 1];
  const tailRider = riders.find((r) => r.id === tailId)!;
  initialFront.distance = tailRider.distance - 2.2;
  initialFront.draftBenefit = 0.52;
  updateChaseCoalitions(groups, riders, 0.25, { totalDistanceKm: 50 });

  assert.equal(initialFront.chaseStatus, 'PACELINE_DRAFTING');
  assert.equal(
    cc.pacelineRiderIds[cc.pacelineRiderIds.length - 1],
    initialFrontId,
    'Peeling rider should slot into the rear of the chase paceline'
  );

  // Verify drafting rider sits comfortably below threshold (~60-70% CP) to recover W'
  const draftDir = evaluateChaseCoalitionAiDirective(initialFront, groups[1], groups, riders);
  assert.ok(draftDir);
  const draftCpRatio = draftDir.targetPower / initialFront.criticalPower;
  assert.ok(
    draftCpRatio >= 0.45 && draftCpRatio <= 0.80,
    `Expected drafting paceline rider around 60-70% CP, got ${(draftCpRatio * 100).toFixed(1)}% CP`
  );
});

test('Req 3c: Phase 3 Panic triggers on >6 s/km or <8km, commits all domestiques, and drops spent chasers permanently', () => {
  setActiveRoute(FLAT_50KM_ROUTE);

  // Catch rate > 6 s/km outside 8km triggers PANIC automatically
  assert.equal(
    evaluateChaseCoalitionPhase({
      hasBreakaway: true,
      distanceToFinishM: 15000,
      gapSeconds: 105, // 7.0 s/km > 6
    }),
    'PANIC'
  );
  // Inside 8km triggers PANIC even with small gap
  assert.equal(
    evaluateChaseCoalitionPhase({
      hasBreakaway: true,
      distanceToFinishM: 7500,
      gapSeconds: 20,
    }),
    'PANIC'
  );

  const { riders, groups } = buildMultiTeamPelotonScenario({
    pelotonNoseM: 43000, // 7km to go (< 8km)
    gapMeters: 420,
    breakawaySpeed: 13.5,
    pelotonSpeed: 13.0,
  });

  // Put all non-breakaway domestiques near front
  let offset = 0;
  for (const r of riders) {
    if (!r.id.startsWith('brk-') && r.teamRole === 'domestique' && r.team !== 'Break Squad') {
      r.distance = 43000 - offset * 2.0;
      r.laneOffset = 0;
      offset++;
    }
  }

  updateChaseCoalitions(groups, riders, 0.25, { totalDistanceKm: 50 });
  const cc = groups[1].chaseCoalition!;
  assert.equal(cc.phase, 'PANIC');

  // All remaining non-protected domestiques from the 4 eligible teams (4+4+4+3 = 15) should commit
  const committedCount = cc.pacelineRiderIds.length + cc.filteringRiderIds.length;
  assert.ok(
    committedCount >= 12,
    `Panic should commit all remaining domestiques from eligible teams, got ${committedCount}`
  );

  // Burn front chaser W' down to their 10-15% panic peel floor -> peels off and becomes SPENT
  const frontId = cc.pacelineRiderIds[0];
  const frontRider = riders.find((r) => r.id === frontId)!;
  const panicFloor = getPanicPeelWPrimeRatio(frontRider);
  assert.ok(panicFloor >= 0.10 && panicFloor <= 0.15);

  frontRider.wPrimeBal = frontRider.wPrimeMax * (panicFloor - 0.005);
  updateChaseCoalitions(groups, riders, 0.25, { totalDistanceKm: 50 });
  assert.equal(frontRider.chaseStatus, 'PEELING_OFF');
  assert.equal(frontRider.chasePanicSpent, true);

  // Advance peel timer past completion
  frontRider.distance -= 40;
  updateChaseCoalitions(groups, riders, 0.25, { totalDistanceKm: 50 });

  assert.equal(frontRider.chaseStatus, 'SPENT');
  assert.equal(cc.pacelineRiderIds.includes(frontId), false);
  assert.equal(cc.filteringRiderIds.includes(frontId), false);

  // Subsequent ticks must NOT re-add the spent rider to the chase paceline
  updateChaseCoalitions(groups, riders, 0.25, { totalDistanceKm: 50 });
  assert.equal(cc.pacelineRiderIds.includes(frontId), false);
  assert.equal(cc.filteringRiderIds.includes(frontId), false);
});

test('Req 4: Outside filtering steers blocked domestiques to open edge and gives chase paceline 2D & 3D lateral priority', () => {
  setActiveRoute(FLAT_50KM_ROUTE);
  const { riders, groups } = buildMultiTeamPelotonScenario({
    pelotonNoseM: 32000,
    gapMeters: 700,
    pelotonTeams: [
      { name: 'Sprint A', leaderRating: 92, isSprinter: true, domCount: 2, domCp: 410 },
      { name: 'Sprint B', leaderRating: 90, isSprinter: true, domCount: 2, domCp: 405 },
      { name: 'Break Squad', leaderRating: 85, isSprinter: false, domCount: 4, domCp: 380 },
    ],
  });

  // Put passive Break Squad riders at the nose forming a wall, and Sprint A-dom-1 deep behind them
  const deepChaser = riders.find((r) => r.id === 'Sprint A-dom-1')!;
  deepChaser.distance = 31986;
  deepChaser.laneOffset = 0.05;

  const blockers = riders.filter((r) => r.team === 'Break Squad' && !r.id.startsWith('brk-'));
  blockers.forEach((b, idx) => {
    b.distance = 31987.4 + idx * 0.4; // < 2m directly ahead of deepChaser
    b.laneOffset = -0.1 + idx * 0.08;
  });

  updateChaseCoalitions(groups, riders, 0.25, { totalDistanceKm: 50 });
  assert.equal(deepChaser.chaseStatus, 'FILTERING');
  assert.ok(
    Math.abs(deepChaser.pacelineLaneTarget ?? 0) >= 0.85,
    `Blocked filtering chaser must steer toward open road edge, got laneTarget=${deepChaser.pacelineLaneTarget}`
  );
  assert.notEqual(deepChaser.chaseFilterSide, 0);

  // Move deepChaser level with the nose -> should slot back into the active ChaseCoalition paceline
  deepChaser.distance = groups[1].leadDistance + 0.2;
  deepChaser.laneOffset = 0.05;
  updateChaseCoalitions(groups, riders, 0.25, { totalDistanceKm: 50 });
  const statusAfterMerge: string | undefined = deepChaser.chaseStatus;
  assert.ok(
    statusAfterMerge === 'PACELINE_PULLING' || statusAfterMerge === 'PACELINE_DRAFTING',
    `Chaser reaching nose should slot into paceline, got ${statusAfterMerge}`
  );

  // 2D Lateral Collision Priority: overlapping passive rider is pushed laterally away from active chase paceline rider
  const chaser = deepChaser;
  const passiveIntruder = blockers[0];
  chaser.chaseStatus = 'PACELINE_PULLING';
  chaser.laneOffset = 0.0;
  chaser.distance = 32000;
  chaser.speed = 13.4;
  passiveIntruder.chaseStatus = 'IDLE';
  passiveIntruder.laneOffset = 0.04;
  passiveIntruder.distance = 32000.2;
  passiveIntruder.speed = 12.6;

  const prevChaserLane = chaser.laneOffset;
  const prevPassiveLane = passiveIntruder.laneOffset;
  applyPacelineCollisionAutoBrake(riders, 0.2);

  assert.equal(chaser.laneOffset, prevChaserLane, 'Active chase paceline rider should hold their lane');
  assert.ok(
    Math.abs(passiveIntruder.laneOffset - chaser.laneOffset) > Math.abs(prevPassiveLane - prevChaserLane),
    'Passive rider overlapping chase paceline must be deflected laterally'
  );

  // 3D Lateral Collision Priority: PackPositioning3D pushes passive intruder out of chase paceline rider's way
  const spline = new CourseSpline3D(FLAT_50KM_ROUTE);
  const pack3d = new PackPositioning3D();
  const c3d = makeRider({
    id: 'chase-3d',
    team: 'Sprint A',
    distance: 32000,
    speed: 13.5,
    laneOffset: 0.0,
    chaseStatus: 'PACELINE_PULLING',
    chaseSlotIndex: 0,
    chaseLaneNormX: 0.0,
  });
  const p3d = makeRider({
    id: 'passive-3d',
    team: 'Break Squad',
    distance: 32000.1,
    speed: 12.8,
    laneOffset: 0.04,
    chaseStatus: 'IDLE',
  });

  for (let i = 0; i < 16; i++) {
    pack3d.update([c3d, p3d], spline, 0.05, 50000, false);
  }
  const cPos = pack3d.getRiderSpatialState('chase-3d')!;
  const pPos = pack3d.getRiderSpatialState('passive-3d')!;
  assert.ok(
    Math.abs(pPos.laneM) > Math.abs(cPos.laneM) + 0.15,
    `3D collision solver should displace passive rider (${pPos.laneM.toFixed(2)}m) much more than chase paceline rider (${cPos.laneM.toFixed(2)}m)`
  );
});

test('Req 5: Clean Handoff releases riders when breakaway is caught (0m) or when Sprint Train triggers inside 5km', () => {
  setActiveRoute(FLAT_50KM_ROUTE);

  // Case A: Team triggers Sprint Train inside final 2.5km -> train members immediately released from ChaseCoalition
  const { riders, groups } = buildMultiTeamPelotonScenario({
    pelotonNoseM: 47500, // 2.5km to go (inside 3-rider sprint train trigger)
    gapMeters: 180,
    breakawaySpeed: 13.5,
    pelotonSpeed: 13.5,
  });
  const sprintTrainState = createSprintTrainCoordinatorState(false);

  // Step ChaseCoalition first before Sprint Train activates
  updateChaseCoalitions(groups, riders, 0.25, {
    totalDistanceKm: 50,
    sprintTrainState,
  });
  const cc = groups[1].chaseCoalition!;
  assert.equal(cc.active, true);
  assert.ok(cc.eligibleTeams.includes('Sprint A'));

  // Now trigger Sprint Trains at 2.5km -> Sprint A launches 3-rider train (capped from 5 squad members)
  updateSprintTrains(sprintTrainState, riders, groups, FLAT_50KM_ROUTE, 0.25);
  const trainA = sprintTrainState.activeTrains['Sprint A'];
  assert.ok(trainA, 'Sprint A should trigger its 3-rider sprint train at 2.5km');
  assert.equal(trainA.riderIds.length, 3, 'AI sprint train respects 3-rider max cap');

  // Re-step ChaseCoalition -> Sprint A train riders must be cleanly released from ChaseCoalition
  updateChaseCoalitions(groups, riders, 0.25, {
    totalDistanceKm: 50,
    sprintTrainState,
  });

  assert.equal(cc.eligibleTeams.includes('Sprint A'), false);
  for (const r of riders.filter((x) => x.team === 'Sprint A')) {
    assert.equal(r.chaseStatus ?? 'IDLE', 'IDLE', `Sprint train rider ${r.id} must be released from ChaseCoalition`);
    assert.equal(cc.pacelineRiderIds.includes(r.id), false);
    assert.equal(cc.filteringRiderIds.includes(r.id), false);
    if (trainA.riderIds.includes(r.id)) {
      assert.ok(
        r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE',
        `Sprint A train member ${r.id} should be active in Sprint Train`
      );
    }
  }

  // Case B: Breakaway gap drops to 0m (merged into single lead group) -> ChaseCoalition deactivates cleanly
  const caughtScenario = buildMultiTeamPelotonScenario({
    pelotonNoseM: 46500,
    gapMeters: 120,
  });
  updateChaseCoalitions(caughtScenario.groups, caughtScenario.riders, 0.25, { totalDistanceKm: 50 });
  assert.equal(caughtScenario.groups[1].chaseCoalition?.active, true);

  // Merge breakaway into peloton (0m gap, single group)
  const mergedGroup: PelotonGroup = {
    id: 'group-all',
    name: 'Peloton',
    riderIds: caughtScenario.riders.map((r) => r.id),
    leaderId: caughtScenario.riders[0]?.id ?? '',
    leadDistance: 46620,
    avgSpeed: 13.6,
    gapToNextAheadMeters: 0,
    gapToNextAheadSeconds: 0,
    chaseCoalition: caughtScenario.groups[1].chaseCoalition,
  };
  updateChaseCoalitions([mergedGroup], caughtScenario.riders, 0.25, { totalDistanceKm: 50 });
  assert.equal(mergedGroup.chaseCoalition?.active, false);
  assert.equal(mergedGroup.chaseCoalition?.phase, 'INACTIVE');
  for (const r of caughtScenario.riders) {
    assert.equal(r.chaseStatus ?? 'IDLE', 'IDLE');
  }
});

function runHeadlessChaseSimulation(params: {
  breakawayCount: number;
  breakawayCp: number;
  initialPelotonNoseM: number;
  initialGapMeters: number;
  maxSimSeconds: number;
}): {
  caught: boolean;
  catchDistanceToFinishM: number | null;
  minGapMeters: number;
  finalDistanceToFinishM: number;
  sawStructuredReelIn: boolean;
  sawRotationPeelOff: boolean;
  protectedLeadersWPrimeMin: number;
} {
  setActiveRoute(FLAT_50KM_ROUTE);
  const { riders } = buildMultiTeamPelotonScenario({
    pelotonNoseM: params.initialPelotonNoseM,
    gapMeters: params.initialGapMeters,
    breakawayCount: params.breakawayCount,
    breakawayTeams: ['Break Squad', 'Break Squad 2', 'Break Squad 3'],
    breakawaySpeed: 12.6,
    pelotonSpeed: 12.4,
    pelotonTeams: [
      { name: 'Sprint A', leaderRating: 92, isSprinter: true, domCount: 4, domCp: 410 },
      { name: 'Sprint B', leaderRating: 90, isSprinter: true, domCount: 4, domCp: 405 },
      { name: 'GC C', leaderRating: 88, isSprinter: false, domCount: 4, domCp: 400 },
      { name: 'Sprint D', leaderRating: 86, isSprinter: true, domCount: 4, domCp: 398 },
    ],
  });

  // Tune breakaway engines realistically (strong baroudeurs)
  for (const r of riders) {
    if (r.id.startsWith('brk-')) {
      r.criticalPower = params.breakawayCp;
      r.wPrimeMax = 21000;
      r.wPrimeBal = 19000;
    }
  }

  let groups = partitionPelotonGroups(riders);
  const dt = 0.5;
  let caught = false;
  let catchDistanceToFinishM: number | null = null;
  let minGapMeters = params.initialGapMeters;
  let sawStructuredReelIn = false;
  let sawRotationPeelOff = false;
  let protectedLeadersWPrimeMin = 1.0;

  for (let step = 0; step < Math.ceil(params.maxSimSeconds / dt); step++) {
    const simTime = step * dt;
    groups = partitionPelotonGroups(riders, groups);

    // Check catch condition (single group or peloton nose catches breakaway)
    const breakRiders = riders.filter((r) => r.id.startsWith('brk-'));
    const pelotonRiders = riders.filter((r) => !r.id.startsWith('brk-'));
    const maxBreakDist = Math.max(...breakRiders.map((r) => r.distance));
    const maxPelotonDist = Math.max(...pelotonRiders.map((r) => r.distance));
    const gapM = Math.max(0, maxBreakDist - maxPelotonDist);
    if (gapM < minGapMeters) minGapMeters = gapM;

    if (gapM <= 3.0 || groups.length === 1) {
      caught = true;
      catchDistanceToFinishM = Math.max(0, 50000 - maxPelotonDist);
      break;
    }
    if (maxBreakDist >= 50000 || maxPelotonDist >= 50000) {
      break;
    }

    updateAllRidersDraft(riders);
    updateGroupPacelines(groups, riders, dt, 'sit-in', undefined, false, false);

    const pelotonGrp = groups.find((g) => g.riderIds.length >= 10);
    if (pelotonGrp?.chaseCoalition?.phase === 'STRUCTURED_REEL_IN') {
      sawStructuredReelIn = true;
    }
    if (pelotonGrp?.chaseCoalition && pelotonGrp.chaseCoalition.peelingRiderIds.length > 0) {
      sawRotationPeelOff = true;
    }

    updateTacticalLanes(riders, groups);

    for (const r of riders) {
      const dec = updateAiRiderDecisions(r, riders, groups, dt, 'sit-in', undefined, undefined, 1.0, false);
      r.targetRole = dec.role;
      r.targetPower = dec.targetPower;
      r.posture = dec.posture;
      // Smooth power response
      r.power = r.power * 0.4 + r.targetPower * 0.6;
      const res = stepPhysics({
        speedMps: r.speed,
        powerWatts: r.power,
        totalMassKg: r.weightKg + r.bikeWeightKg,
        gradient: 0,
        cdaBase: r.cdaBase,
        draftReduction: r.draftBenefit,
        posture: r.posture,
        dtSeconds: dt,
      });
      r.speed = res.nextSpeedMps;
      r.distance += res.distanceTraveledMeters;
      const wRes = updateWPrimeBalance({
        currentWPrime: r.wPrimeBal,
        wPrimeMax: r.wPrimeMax,
        criticalPower: r.criticalPower,
        powerWatts: r.power,
        dtSeconds: dt,
        glycogenPercent: r.glycogenPercent,
      });
      r.wPrimeBal = wRes.newWPrime;
      if (r.wPrimeBal <= 0) {
        r.isBonked = true;
      } else if (r.isBonked && r.wPrimeBal > r.wPrimeMax * 0.12) {
        r.isBonked = false;
      }

      if (r.teamRole === 'leader' || r.isProtectedSprinter) {
        protectedLeadersWPrimeMin = Math.min(
          protectedLeadersWPrimeMin,
          r.wPrimeBal / r.wPrimeMax
        );
      }
    }

    applyPacelineCollisionAutoBrake(riders, dt);
  }

  const finalNose = Math.max(...riders.filter((r) => !r.id.startsWith('brk-')).map((r) => r.distance));
  return {
    caught,
    catchDistanceToFinishM,
    minGapMeters,
    finalDistanceToFinishM: Math.max(0, 50000 - finalNose),
    sawStructuredReelIn,
    sawRotationPeelOff,
    protectedLeadersWPrimeMin,
  };
}

test('E2E Physics: Multi-team ChaseCoalition reels in and catches a strong solo breakaway before the finish', () => {
  const result = runHeadlessChaseSimulation({
    breakawayCount: 1,
    breakawayCp: 410,
    initialPelotonNoseM: 28000, // 22km to go
    initialGapMeters: 850, // ~68s lead
    maxSimSeconds: 1800,
  });

  assert.equal(
    result.caught,
    true,
    `Expected solo breakaway to be caught, minGap=${result.minGapMeters.toFixed(1)}m at ${result.finalDistanceToFinishM.toFixed(0)}m to go`
  );
  assert.equal(result.sawStructuredReelIn, true, 'Should engage Phase 2 Structured Reel-In');
  assert.equal(result.sawRotationPeelOff, true, 'Should rotate chasers off via peel-off during reel-in');
  assert.ok(
    (result.catchDistanceToFinishM ?? 0) >= 1200,
    `Expected catch with realistic margin before finish (~3km target), caught at ${result.catchDistanceToFinishM?.toFixed(0)}m to go`
  );
  assert.ok(
    result.protectedLeadersWPrimeMin >= 0.55,
    `Protected sprinters/leaders should stay fresh in peloton draft, min W'=${(result.protectedLeadersWPrimeMin * 100).toFixed(1)}%`
  );
});

test('E2E Physics: Multi-team ChaseCoalition catches a cooperating 3-rider small breakaway before the finish', () => {
  const result = runHeadlessChaseSimulation({
    breakawayCount: 3,
    breakawayCp: 390,
    initialPelotonNoseM: 30000, // 20km to go
    initialGapMeters: 700, // ~56s lead
    maxSimSeconds: 1800,
  });

  assert.equal(
    result.caught,
    true,
    `Expected 3-rider small breakaway to be caught, minGap=${result.minGapMeters.toFixed(1)}m at ${result.finalDistanceToFinishM.toFixed(0)}m to go`
  );
  assert.equal(result.sawStructuredReelIn, true);
  assert.equal(result.sawRotationPeelOff, true);
  assert.ok(
    (result.catchDistanceToFinishM ?? 0) >= 800,
    `Expected catch before final sprint, caught at ${result.catchDistanceToFinishM?.toFixed(0)}m to go`
  );
});

test.after(() => {
  setActiveRoute(CLASSIC_ROUTE);
});
