/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ATTACK_CLEARANCE_CP_RATIO,
  ATTACK_MIN_PUNCH_CP_RATIO,
  ATTACK_PUNCH_GAP_CLEAR_M,
  ATTACK_PUNCH_MAX_SPRINT_RATIO,
  ATTACK_PUNCH_MIN_WPRIME_RATIO,
  applyAiDecisionEmoji,
  computeActiveAttackDecision,
  computeAttackLaunchWatts,
  evaluateGroupAttackPasses,
  getGroupHarmonyAttackFactor,
  getRaceProgressAttackMultiplier,
  getRemainingBannerPointsPlaces,
  getRiderActiveBadgeEmoji,
  isTopTenRatedInField,
  tickRiderEmojiCooldowns,
  updateAiRiderDecisions,
} from './ai.ts';
import {
  FOLLOW_ATTACK_PUNCH_MAX_GAP_M,
  FOLLOW_ATTACK_PUNCH_MAX_SPRINT_RATIO,
  FOLLOW_ATTACK_PUNCH_MIN_WPRIME_RATIO,
  FOLLOW_ATTACK_STANDARD_CP_CAP,
  applyPacelineCollisionAutoBrake,
  calculateTacticalWattage,
  computeFollowAttackMaxWatts,
  partitionPelotonGroups,
  updateAllRidersDraft,
  updateGroupPacelines,
  updateTacticalLanes,
} from './drafting.ts';
import { stepPhysics } from './physics.ts';
import { updateWPrimeBalance } from './physiology.ts';
import {
  buildDefaultStageRaceTeamSelection,
  createCustomTeamPeloton,
  hasPhenotype,
  selectGrandTourTop5WithSprinter,
} from './roster.ts';
import { PRO_ROSTER, ProRiderDefinition } from './rosterData.ts';
import { applyStageJobsToPeloton } from './stageTactics.ts';
import { CLASSIC_ROUTE, getGradientAtDistance, setActiveRoute } from './track.ts';
import { RiderState } from './types.ts';

function resetPelotonAtDistance(riders: RiderState[], startMeters: number, speedMps = 11.2): void {
  riders.forEach((r, idx) => {
    r.distance = startMeters - idx * 0.8;
    r.speed = speedMps;
    r.power = r.criticalPower * 0.8;
    r.targetPower = r.criticalPower * 0.8;
    r.targetRole = 'draft';
    r.wPrimeBal = r.wPrimeMax;
    r.isBonked = false;
    r.isRecoveringWPrime = false;
    r.attackCooldown = 0;
    r.chaseCooldown = 0;
    r.chaseCommitTimer = 0;
    r.attackReactionDelay = undefined;
    r.attackReactionTargetId = undefined;
    r.passedAttackCooldowns = undefined;
    r.frontAttackProcessed = false;
    r.groupPosition = undefined;
    r.prevGroupId = undefined;
    r.prevGroupPosition = undefined;
    r.hasFinished = false;
    r.gcTimeGapSeconds = 0;
  });
}

test('Pass-based attack reaction: only riders passed by position number react, and responders never cause chain reactions', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  const groupRiders = peloton.slice(0, 15);
  const baseMeters = 15000; // 30.9% into 48.5km race (past 25% so top rivals can react)

  // Space riders 1.5m apart so Pos 1..15 are cleanly ordered
  groupRiders.forEach((r, idx) => {
    r.distance = baseMeters - idx * 1.5;
    r.speed = 11.0;
    r.targetRole = 'draft';
    r.wPrimeBal = r.wPrimeMax;
    r.isBonked = false;
    r.attackCooldown = 0;
    r.chaseCooldown = 0;
    r.isPlayer = false;
    r.attackReactionDelay = undefined;
    r.attackReactionTargetId = undefined;
    r.passedAttackCooldowns = undefined;
    r.frontAttackProcessed = false;
    r.groupPosition = undefined;
    r.prevGroupId = undefined;
    r.prevGroupPosition = undefined;
  });

  // Make Pos 12 a dangerous rival attacker from an independent team, and ensure Pos 11, Pos 10, Pos 8 are eligible markers/rivals
  const attacker = groupRiders[11]; // Pos 12
  attacker.team = 'Attacker Squad';
  attacker.rating = 49;
  attacker.isRival = true;
  attacker.teamRole = 'leader';

  const pos11 = groupRiders[10];
  pos11.team = 'Mark Squad A';
  pos11.stageJob = 'mark-gc';
  pos11.rating = 47;
  pos11.isRival = true;

  const pos10 = groupRiders[9];
  pos10.team = 'Mark Squad B';
  pos10.stageJob = 'mark-gc';
  pos10.rating = 46;
  pos10.isRival = true;

  const pos9 = groupRiders[8];
  pos9.team = 'Quiet Squad';
  pos9.stageJob = 'protect-leader'; // protectors never jump

  const pos13Behind = groupRiders[12];
  pos13Behind.team = 'Behind Squad';
  pos13Behind.stageJob = 'mark-gc';
  pos13Behind.rating = 48;

  const pos1Front = groupRiders[0];
  pos1Front.team = 'Front Squad';
  pos1Front.stageJob = 'mark-gc';
  pos1Front.rating = 48;

  // Tick 1: Attacker launches at Pos 12.
  // Riders BEHIND attacker in the same group (Pos 13) spot the attack immediately,
  // whereas riders AHEAD (Pos 11, Pos 10, Pos 1) do NOT react until passed!
  attacker.targetRole = 'attack';
  let groups = partitionPelotonGroups(groupRiders, []);
  assert.equal(groups.length, 1);

  const origRandom = Math.random;
  Math.random = () => 0.1; // Deterministic jump roll when eligible
  try {
    const eventsTick1 = evaluateGroupAttackPasses(groupRiders, groups, 0.1, CLASSIC_ROUTE.totalDistanceKm);
    const reactedIdsTick1 = new Set(eventsTick1.map((e) => e.reactorId));
    assert.equal(attacker.groupPosition, 12);
    assert.equal(reactedIdsTick1.has(pos13Behind.id), true, 'Rider behind attacker in same group spots and reacts to attack');
    assert.equal(reactedIdsTick1.has(pos11.id), false, 'Unpassed rider ahead (Pos 11) must NOT react yet');
    assert.equal(reactedIdsTick1.has(pos1Front.id), false, 'Unpassed rider at front (Pos 1) must NOT react yet');
    assert.equal(pos11.attackReactionDelay, undefined);
    assert.equal(pos1Front.attackReactionDelay, undefined);

    // Tick 2: Attacker surges past Pos 11 and Pos 10 (now sits ahead of Pos 10 -> Pos 10)
    attacker.distance = pos10.distance + 0.5;
    groups = partitionPelotonGroups(groupRiders, groups);
    const eventsTick2 = evaluateGroupAttackPasses(groupRiders, groups, 0.1, CLASSIC_ROUTE.totalDistanceKm);

    const reactedIdsTick2 = new Set(eventsTick2.map((e) => e.reactorId));
    assert.ok(reactedIdsTick2.has(pos11.id) || reactedIdsTick2.has(pos10.id), 'Passed riders evaluate reaction');
    assert.equal(reactedIdsTick2.has(pos1Front.id), false, 'Unpassed riders well ahead (Pos 1-9) must NOT react');
    assert.equal(reactedIdsTick2.has(pos9.id), false, 'Unpassed Pos 9 (and protector) must NOT react');

    // Verify responder gets attackReactionTargetId pointing to primary attacker
    const jumpedResponder = [pos11, pos10, pos13Behind].find((r) => r.attackReactionTargetId === attacker.id);
    assert.ok(jumpedResponder, 'Responder tracks attackReactionTargetId to prevent secondary waves');

    // Tick 3: Suppose jumpedResponder transitions to 'attack' (e.g. reaction delay elapsed) and passes Pos 9 & Pos 8!
    // Secondary responders MUST NOT trigger chain reactions across the pack!
    if (jumpedResponder) {
      jumpedResponder.attackReactionDelay = undefined;
      jumpedResponder.targetRole = 'attack';
      attacker.distance = pos1Front.distance + 10; // Primary attacker jumped clear (now Pos 1, skipping Pos 8/7/6? Wait: let's keep primary attacker ahead of everyone)
      // Wait: if primary attacker passes Pos 8/7/6 in Tick 3, primary attacker WOULD pass them!
      // So isolate responder pass check by keeping primary attacker cleared to Pos 1 & already out on Tick 3 -> move jumpedResponder past Pos 5/4 while primary stays at Pos 1!
      const pos4 = groupRiders[3];
      pos4.team = 'Another Squad';
      pos4.stageJob = 'mark-gc';
      pos4.rating = 48;
      // First run one tick so primary attacker reaches Pos 1 and sets frontAttackProcessed without passing pos4? No, passing pos4 WOULD evaluate primary attacker.
      // Instead, verify directly that a rider with attackReactionTargetId set NEVER triggers reactions when passing riders:
      const responderTestRiders = peloton.slice(15, 22);
      responderTestRiders.forEach((r, idx) => {
        r.distance = 20000 - idx * 1.5;
        r.targetRole = 'draft';
        r.isPlayer = false;
        r.wPrimeBal = r.wPrimeMax;
        r.isBonked = false;
        r.attackCooldown = 0;
        r.chaseCooldown = 0;
        r.attackReactionDelay = undefined;
        r.attackReactionTargetId = undefined;
        r.passedAttackCooldowns = undefined;
        r.prevGroupId = undefined;
        r.prevGroupPosition = undefined;
      });
      const secondaryJumper = responderTestRiders[5]; // Pos 6
      secondaryJumper.targetRole = 'attack';
      secondaryJumper.attackReactionTargetId = attacker.id; // Marked as responder!
      const markAhead = responderTestRiders[3]; // Pos 4
      markAhead.stageJob = 'mark-gc';
      markAhead.rating = 48;
      markAhead.team = 'Mark Squad C';

      let subGroups = partitionPelotonGroups(responderTestRiders, []);
      evaluateGroupAttackPasses(responderTestRiders, subGroups, 0.1, CLASSIC_ROUTE.totalDistanceKm);
      // Secondary jumper passes Pos 5 & Pos 4
      secondaryJumper.distance = markAhead.distance + 0.6;
      subGroups = partitionPelotonGroups(responderTestRiders, subGroups);
      const chainEvents = evaluateGroupAttackPasses(responderTestRiders, subGroups, 0.1, CLASSIC_ROUTE.totalDistanceKm);
      assert.equal(chainEvents.length, 0, 'Secondary responder passing riders must NEVER trigger a chain reaction');

      // Moving-up player accelerating inside pack (isMovingUp: true, targetRole: 'pull') stays stealthy with 0 reactions
      const stealthMover = responderTestRiders[5];
      stealthMover.isPlayer = true;
      stealthMover.isMovingUp = true;
      stealthMover.targetRole = 'pull';
      stealthMover.attackReactionTargetId = undefined;
      markAhead.passedAttackCooldowns = undefined;
      subGroups = partitionPelotonGroups(responderTestRiders, subGroups);
      evaluateGroupAttackPasses(responderTestRiders, subGroups, 0.1, CLASSIC_ROUTE.totalDistanceKm);
      stealthMover.distance = markAhead.distance + 1.0;
      subGroups = partitionPelotonGroups(responderTestRiders, subGroups);
      const stealthEvents = evaluateGroupAttackPasses(responderTestRiders, subGroups, 0.1, CLASSIC_ROUTE.totalDistanceKm);
      assert.equal(stealthEvents.length, 0, 'Stealth moving-up surge inside the pack must NOT trigger rival attack reactions');
    }
  } finally {
    Math.random = origRandom;
  }
});

test('First 25% of Stage 1 / Team Race: only breakaway riders attack/follow non-top-10 moves, peloton lets breakaway establish a real gap', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const route = CLASSIC_ROUTE;
  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens', 8);
  const peloton = createCustomTeamPeloton(selection);

  // Assign realistic stage jobs on Stage 1 (gcTimeGapSeconds = 0 everywhere!)
  const userDomestiques = peloton.filter((r) => r.isUserTeam && r.teamRole === 'domestique');
  const userBreakawayDom = userDomestiques[1];
  const jobs: Record<string, 'breakaway' | 'protect-leader' | 'mark-gc' | 'gain-gc'> = {
    [peloton.find((r) => r.isUserTeam && r.teamRole === 'leader')!.id]: 'gain-gc',
    [userDomestiques[0].id]: 'protect-leader',
    [userBreakawayDom.id]: 'breakaway',
  };
  applyStageJobsToPeloton(peloton, jobs, route);

  // Also verify we have AI breakaway riders who are NOT top-10 rated in the field
  const aiBreakawayRiders = peloton.filter(
    (r) => !r.isUserTeam && r.stageJob === 'breakaway' && !isTopTenRatedInField(r, peloton)
  );
  assert.ok(aiBreakawayRiders.length >= 1, 'Expected at least 1 non-top-10 AI breakaway rider');

  // Start at 6.0 km (~12.4% of 48.5km -> well inside first 25%, past 5%/2.5km rollout), Stage 1 gcTimeGapSeconds = 0
  resetPelotonAtDistance(peloton, 6000, 11.4);

  const player = peloton.find((r) => r.isPlayer)!;
  player.controlMode = 'tactical';
  player.targetRole = 'draft';

  // Ensure userBreakawayDom is NOT top-10 so peloton lets the break go
  assert.equal(isTopTenRatedInField(userBreakawayDom, peloton), false);

  let groups = partitionPelotonGroups(peloton, []);
  let nonBreakawayAttackers = 0;
  let nonBreakawayChasers = 0;

  // Simulate 120 seconds (1200 ticks at 0.1s) with default 'sit-in' player team order
  for (let tick = 0; tick < 1200; tick++) {
    const dt = 0.1;
    updateAllRidersDraft(peloton, { instant: true });
    for (const r of peloton) {
      r.currentGradient = getGradientAtDistance(r.distance);
    }
    groups = partitionPelotonGroups(peloton, groups);
    updateGroupPacelines(groups, peloton, dt, 'sit-in');
    updateTacticalLanes(peloton, groups);
    evaluateGroupAttackPasses(peloton, groups, dt, route.totalDistanceKm);

    for (const r of peloton) {
      if (r.isPlayer) {
        const res = calculateTacticalWattage(r, 'draft', peloton, groups);
        r.targetPower = res.calculatedWatts;
        r.targetRole = 'draft';
        r.posture = 'hoods';
      } else {
        const ai = updateAiRiderDecisions(r, peloton, groups, dt, 'sit-in', route.banners);
        r.targetRole = ai.role;
        r.targetPower = ai.targetPower;
        r.posture = ai.posture;

        const progress = r.distance / (route.totalDistanceKm * 1000);
        if (progress < 0.25 && r.stageJob !== 'breakaway') {
          if (ai.role === 'attack') nonBreakawayAttackers++;
          if (ai.role === 'bridge' || ai.role === 'follow-attack') nonBreakawayChasers++;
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
      r.lane3dM += ((r.pacelineLaneTargetM ?? 0) - r.lane3dM) * Math.min(1, dt * 3);
      if (!r.isTrainerControlled) {
        const nextW = updateWPrimeBalance({
          currentWPrime: r.wPrimeBal,
          wPrimeMax: r.wPrimeMax,
          powerWatts: r.power,
          criticalPower: r.criticalPower,
          dtSeconds: dt,
        });
        r.wPrimeBal = nextW.newWPrime;
        if (nextW.isDepleted) r.isBonked = true;
      }
    }
    applyPacelineCollisionAutoBrake(peloton, 0.1);
  }

  assert.equal(nonBreakawayAttackers, 0, 'No non-breakaway rider may attack in first 25% of team/stage race');
  assert.equal(nonBreakawayChasers, 0, 'No non-breakaway rider may chase non-top-10 breakaways in first 25%');
  assert.ok(groups.length >= 2, `Breakaway must separate into Group 0 ahead of peloton, got ${groups.length} group(s)`);

  const leadGroup = groups[0];
  const pelotonGroup = groups[groups.length - 1];
  const leadRiders = leadGroup.riderIds.map((id) => peloton.find((r) => r.id === id)!);
  assert.ok(
    leadGroup.riderIds.length >= 1 && leadGroup.riderIds.length <= 6,
    `Lead breakaway group should be small (1-6 riders), got ${leadGroup.riderIds.length}`
  );
  assert.ok(
    leadRiders.every((r) => r.stageJob === 'breakaway'),
    'Only breakaway-assigned riders should be in the early breakaway group'
  );
  const gapMeters = leadGroup.leadDistance - pelotonGroup.leadDistance;
  assert.ok(
    gapMeters >= 80,
    `Breakaway must establish a genuine gap (>= 80m) over 120s without peloton chasing it down; got ${gapMeters.toFixed(1)}m`
  );
});

test('First 25% of Team/Stage Race: top-10 rated attacker passing riders triggers peloton/marker chase response', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const route = CLASSIC_ROUTE;
  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  applyStageJobsToPeloton(peloton, {}, route);

  // Place peloton at 6.0km (~12.4% into 48.5km stage)
  resetPelotonAtDistance(peloton, 6000, 11.2);

  // Pick a genuine top-10 rider in the field (not on user's team) and position them just behind a marker/contender
  const top10Attacker = peloton
    .filter((r) => !r.isUserTeam && isTopTenRatedInField(r, peloton))
    .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))[0];
  assert.ok(top10Attacker, 'Expected a top-10 AI rider in peloton');

  const markerAhead = peloton.find(
    (r) =>
      r.id !== top10Attacker.id &&
      r.team !== top10Attacker.team &&
      !r.isPlayer &&
      (r.stageJob === 'mark-gc' || r.stageJob === 'protect-gc')
  )!;
  assert.ok(markerAhead, 'Expected a GC marker/protector in peloton');

  markerAhead.isPlayer = false;
  top10Attacker.targetRole = 'attack';
  // Start attacker 2m behind markerAhead
  top10Attacker.distance = markerAhead.distance - 2.0;

  let groups = partitionPelotonGroups(peloton, []);
  const origRandom = Math.random;
  Math.random = () => 0.1;
  try {
    evaluateGroupAttackPasses(peloton, groups, 0.1, route.totalDistanceKm);

    // Top-10 attacker surges past markerAhead and other front riders
    top10Attacker.distance = markerAhead.distance + 1.5;
    groups = partitionPelotonGroups(peloton, groups);
    const events = evaluateGroupAttackPasses(peloton, groups, 0.1, route.totalDistanceKm);

    assert.ok(events.length >= 1, 'Top-10 attacker passing riders inside first 25% must trigger reaction');
    assert.equal(events[0].isDangerous, true, 'Top-10 attacker is flagged dangerous even in first 25%');
  } finally {
    Math.random = origRandom;
  }
});

test('Breakaway rider in small lead group stays extra motivated (works strongly down to ~15% W\', bypasses default sit-in)', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const route = CLASSIC_ROUTE;
  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);

  const userBreakDom = peloton.filter((r) => r.isUserTeam && r.teamRole === 'domestique')[1];
  const aiBreak = peloton.find((r) => !r.isUserTeam && r.teamRole === 'domestique')!;
  userBreakDom.stageJob = 'breakaway';
  aiBreak.stageJob = 'breakaway';

  // Put both breakaway riders 120m up the road in Group 0 (2-rider lead group), peloton behind at 12km
  resetPelotonAtDistance(peloton, 12000, 11.4);
  userBreakDom.distance = 12130;
  aiBreak.distance = 12128;
  userBreakDom.targetRole = 'pull';
  aiBreak.targetRole = 'pull';

  const groups = partitionPelotonGroups(peloton, []);
  assert.equal(groups[0].riderIds.length, 2);

  // Fresh small-group breakaway rider works strongly (>= 1.04 * CP) even with default playerTeamOrder='sit-in'
  updateGroupPacelines(groups, peloton, 0.1, 'sit-in');
  const puller = groups[0].pacelineState?.activePullerId === userBreakDom.id ? userBreakDom : aiBreak;
  const decFresh = updateAiRiderDecisions(puller, peloton, groups, 0.1, 'sit-in', route.banners);
  assert.equal(decFresh.role, 'pull');
  assert.ok(
    decFresh.targetPower >= Math.round(puller.criticalPower * 1.04),
    `Expected motivated breakaway pull >= 1.04*CP (${Math.round(puller.criticalPower * 1.04)}W), got ${decFresh.targetPower}W`
  );

  // Even at 15% W' balance, small lead-group breakaway rider keeps pulling to sustain the breakaway!
  puller.wPrimeBal = puller.wPrimeMax * 0.15;
  puller.isRecoveringWPrime = false;
  const decDeep = updateAiRiderDecisions(puller, peloton, groups, 0.1, 'sit-in', route.banners);
  assert.equal(decDeep.role, 'pull', 'Motivated breakaway rider keeps working in small lead group at 15% W\'');

  // Solo breakaway rider in Group 0 also sustains >= 1.04 * CP when fresh
  aiBreak.distance = 11990; // Drop AI partner back to pack so userBreakDom is solo in Group 0
  const soloGroups = partitionPelotonGroups(peloton, []);
  assert.equal(soloGroups[0].riderIds.length, 1);
  userBreakDom.wPrimeBal = userBreakDom.wPrimeMax * 0.70;
  userBreakDom.isRecoveringWPrime = false;
  const decSolo = updateAiRiderDecisions(userBreakDom, peloton, soloGroups, 0.1, 'sit-in', route.banners);
  assert.equal(decSolo.role, 'pull');
  assert.ok(
    decSolo.targetPower >= Math.round(userBreakDom.criticalPower * 1.04),
    `Expected motivated solo breakaway >= 1.04*CP, got ${decSolo.targetPower}W`
  );
});

test('selectGrandTourTop5WithSprinter swaps top-rated sprinter into slot 4 when top 5 has none', () => {
  const makePro = (id: string, phenotype: string): ProRiderDefinition => ({
    id,
    name: id,
    team: 'Test Team',
    nationality: 'FRA',
    dob: '1998-01-01',
    age: 27,
    phenotype,
    criticalPower: 380,
    weightKg: 68,
  });

  const pool = [
    { pro: makePro('gc-1', 'GC/Climber'), rating: 75 },
    { pro: makePro('climber-2', 'Climber'), rating: 68 },
    { pro: makePro('puncheur-3', 'Puncheur'), rating: 65 },
    { pro: makePro('rouleur-4', 'Rouleur'), rating: 62 },
    { pro: makePro('dom-5', 'Climber/Domestique'), rating: 58 },
    { pro: makePro('sprinter-6', 'Sprinter'), rating: 54 },
    { pro: makePro('sprinter-7', 'Sprinter'), rating: 48 },
  ];

  const selected = selectGrandTourTop5WithSprinter(pool, undefined, 5);
  assert.equal(selected.length, 5);
  assert.ok(selected.some((item) => item.pro.id === 'sprinter-6'), 'Must bring highest-rated sprinter');
  assert.equal(selected[4].pro.id, 'sprinter-6', 'Top sprinter replaces 5th slot');
  assert.equal(selected.some((item) => item.pro.id === 'dom-5'), false);

  // Also verify real pro squad default selection preserves chosen rider in slot 0 and includes sprinter if team has one
  const defaultSel = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  assert.equal(defaultSel.riderIds[0], 'pro-tadej-poga-ar');
  const uaeSprinters = PRO_ROSTER.filter((r) => r.team === defaultSel.teamName && hasPhenotype(r, 'sprinter'));
  if (uaeSprinters.length > 0) {
    assert.ok(
      defaultSel.riderIds.some((id) => uaeSprinters.some((s) => s.id === id)),
      'Default GT squad includes team sprinter when available'
    );
  }
});

test('getRemainingBannerPointsPlaces lets Sprint/KOM job riders behind breakaway contest leftover points', () => {
  const sprintBanner = { id: 'sp-1', type: 'sprint' as const, name: 'Sprint 1', distanceKm: 20 };
  const komCat2 = { id: 'kom-1', type: 'kom' as const, category: 'cat2' as const, name: 'Col', distanceKm: 20 };

  // 2 breakaway riders have crossed 20.0 km, peloton is at 19.75 km
  const twoAcross = [
    { distance: 20100 },
    { distance: 20050 },
    { distance: 19750 },
  ];
  // Sprint banner pays top 5 -> 3 places remain!
  assert.equal(getRemainingBannerPointsPlaces(sprintBanner, twoAcross), 3);
  // Cat 2 KOM pays top 4 -> 2 places remain!
  assert.equal(getRemainingBannerPointsPlaces(komCat2, twoAcross), 2);

  // Once 5+ riders have crossed, 0 places remain
  const fiveAcross = [
    { distance: 20100 },
    { distance: 20080 },
    { distance: 20060 },
    { distance: 20040 },
    { distance: 20010 },
    { distance: 19750 },
  ];
  assert.equal(getRemainingBannerPointsPlaces(sprintBanner, fiveAcross), 0);

  // Verify Sprint-job rider in trailing peloton sprints for remaining banner points while GC rider stays drafting
  setActiveRoute(CLASSIC_ROUTE);
  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  resetPelotonAtDistance(peloton, 19750, 11.5);
  // Put 2 breakaway riders past the 20.0km sprint banner
  const brk1 = peloton.find((r) => !r.isUserTeam)!;
  const brk2 = peloton.find((r) => !r.isUserTeam && r.id !== brk1.id)!;
  brk1.distance = 20200;
  brk2.distance = 20180;

  const sprinterChaser = peloton.find((r) => !r.isUserTeam && r.id !== brk1.id && r.id !== brk2.id)!;
  sprinterChaser.stageJob = 'earn-sprint-points';
  sprinterChaser.wPrimeBal = sprinterChaser.wPrimeMax;
  sprinterChaser.attackCooldown = 0;

  const groups = partitionPelotonGroups(peloton, []);
  const decSprint = updateAiRiderDecisions(sprinterChaser, peloton, groups, 0.2, 'sit-in', [sprintBanner]);
  assert.equal(decSprint.role, 'attack', 'Sprint-job rider in trailing group contests remaining Sprint banner points');
});

test('Progressive attack curve & group harmony factor: low early, ramps late, high harmony suppresses', () => {
  // Team first quarter restricts non-breakaway to 0, allows breakaway low rate
  assert.equal(getRaceProgressAttackMultiplier(0.05, true, false), 0);
  const earlyBrk = getRaceProgressAttackMultiplier(0.05, true, true);
  assert.ok(earlyBrk > 0.1 && earlyBrk < 0.2, `Expected very low early rate, got ${earlyBrk}`);

  // Progressive ramp from 10% -> 90%+
  const p10 = getRaceProgressAttackMultiplier(0.10, false, false);
  const p40 = getRaceProgressAttackMultiplier(0.40, false, false);
  const p70 = getRaceProgressAttackMultiplier(0.70, false, false);
  const p95 = getRaceProgressAttackMultiplier(0.95, false, false);
  assert.ok(p10 < p40 && p40 < p70 && p70 < p95, `Curve must strictly ramp (${p10} < ${p40} < ${p70} < ${p95})`);
  assert.ok(p95 >= 2.0, `Last 10% attack rate should be very high (${p95})`);

  // Group harmony suppresses attacks at >=75 and unlocks full rate when harmony <40
  const highHarmonyFactor = getGroupHarmonyAttackFactor(90);
  const brokenHarmonyFactor = getGroupHarmonyAttackFactor(25);
  assert.ok(highHarmonyFactor <= 0.20, `High harmony must strongly suppress attacks (${highHarmonyFactor})`);
  assert.ok(brokenHarmonyFactor >= 1.0, `Broken harmony unlocks full progressive attack rate (${brokenHarmonyFactor})`);
});

test('Non-team races flash harmony badges briefly instead of pinning them continuously', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  const group = peloton.slice(0, 6);

  group.forEach((r, idx) => {
    r.raceMode = 'random';
    r.team = undefined;
    r.teamRole = undefined;
    r.stageJob = undefined;
    r.isPlayer = idx === 0;
    r.isUserTeam = false;
    r.distance = 22000 - idx * 1.2;
    r.speed = 11.0;
    r.targetRole = idx === 1 ? 'pull' : 'draft';
    r.harmony = 20;
    r.wPrimeBal = r.wPrimeMax;
    r.isBonked = false;
    r.attackCooldown = 60; // keep on non-attack harmony tick
    r.statusEmoji = null;
    r.statusEmojiTimer = 0;
    r.harmonyBadgeCooldown = 0;
  });

  const nonTeamRider = group[1];
  const groups = partitionPelotonGroups(group, []);
  groups[0].harmony = 20;

  let badgeVisibleSeconds = 0;
  let totalHarmonyTriggers = 0;
  for (let tick = 0; tick < 50; tick++) {
    const dt = 0.2;
    const dec = updateAiRiderDecisions(nonTeamRider, group, groups, dt, undefined, CLASSIC_ROUTE.banners);
    if (dec.triggerEmoji === '😠' || dec.triggerEmoji === '😤') {
      totalHarmonyTriggers++;
      nonTeamRider.statusEmoji = dec.triggerEmoji;
      nonTeamRider.statusEmojiTimer = 1.5;
    }
    if (getRiderActiveBadgeEmoji(nonTeamRider) === '😠' || getRiderActiveBadgeEmoji(nonTeamRider) === '😤') {
      badgeVisibleSeconds += dt;
    }
    if (nonTeamRider.statusEmojiTimer > 0) {
      nonTeamRider.statusEmojiTimer = Math.max(0, nonTeamRider.statusEmojiTimer - dt);
      if (nonTeamRider.statusEmojiTimer <= 0) nonTeamRider.statusEmoji = null;
    }
  }

  assert.equal(totalHarmonyTriggers, 1, 'Non-team harmony badge should trigger once per 30s cooldown, not every tick');
  assert.ok(
    badgeVisibleSeconds > 0.5 && badgeVisibleSeconds <= 1.8,
    `Non-team harmony badge must clear cleanly after brief flash (~1.5s), was visible for ${badgeVisibleSeconds.toFixed(1)}s`
  );
  assert.equal(getRiderActiveBadgeEmoji(nonTeamRider), null, 'Badge must stay cleared once brief timer expires');

  // Team mode retains persistent broken-harmony badge when harmony < 35
  nonTeamRider.raceMode = 'team';
  nonTeamRider.statusEmoji = null;
  assert.equal(getRiderActiveBadgeEmoji(nonTeamRider), '😠');
});

test('Final 10km breakaway pursuit chases hard in both non-team and team races and shrinks the gap', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const route = CLASSIC_ROUTE;
  const finishMeters = route.totalDistanceKm * 1000;

  for (const mode of ['random', 'team'] as const) {
    const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens', 8);
    const peloton = createCustomTeamPeloton(selection);
    if (mode === 'team') {
      applyStageJobsToPeloton(peloton, {}, route);
    } else {
      peloton.forEach((r) => {
        r.raceMode = 'random';
        r.team = undefined;
        r.teamRole = undefined;
        r.stageJob = undefined;
        r.isUserTeam = false;
      });
    }

    // Place peloton at 7.0km to go (41.5km), breakaway duo 180m ahead
    const chaseBase = finishMeters - 7000;
    resetPelotonAtDistance(peloton, chaseBase, 11.6);

    const brk1 = peloton.find((r) => !r.isPlayer && !r.isUserTeam)!;
    const brk2 = peloton.find((r) => !r.isPlayer && !r.isUserTeam && r.id !== brk1.id && r.team !== brk1.team) ||
      peloton.find((r) => !r.isPlayer && !r.isUserTeam && r.id !== brk1.id)!;
    brk1.stageJob = 'breakaway';
    brk2.stageJob = 'breakaway';
    brk1.distance = chaseBase + 180;
    brk2.distance = chaseBase + 178;
    brk1.speed = 11.8;
    brk2.speed = 11.8;

    const player = peloton.find((r) => r.isPlayer)!;
    player.controlMode = 'tactical';
    player.targetRole = 'draft';

    let groups = partitionPelotonGroups(peloton, []);
    const initialGap = groups[0].leadDistance - groups[groups.length - 1].leadDistance;
    assert.ok(initialGap >= 165, `Expected ~180m starting gap (${mode}), got ${initialGap.toFixed(1)}m`);

    let hardChaseObservations = 0;
    for (let tick = 0; tick < 600; tick++) {
      const dt = 0.1;
      updateAllRidersDraft(peloton, { instant: true });
      for (const r of peloton) {
        r.currentGradient = getGradientAtDistance(r.distance);
      }
      groups = partitionPelotonGroups(peloton, groups);
      updateGroupPacelines(groups, peloton, dt, mode === 'team' ? 'sit-in' : undefined);
      updateTacticalLanes(peloton, groups);

      for (const r of peloton) {
        if (r.isPlayer) {
          const res = calculateTacticalWattage(r, 'draft', peloton, groups);
          r.targetPower = res.calculatedWatts;
          r.targetRole = 'draft';
          r.posture = 'hoods';
        } else {
          const ai = updateAiRiderDecisions(r, peloton, groups, dt, mode === 'team' ? 'sit-in' : undefined, route.banners);
          r.targetRole = ai.role;
          r.targetPower = ai.targetPower;
          r.posture = ai.posture;
          if (
            r.id !== brk1.id &&
            r.id !== brk2.id &&
            (ai.role === 'bridge' || ai.role === 'follow-attack' || (ai.role === 'pull' && r.pacelinePhase === 'pulling')) &&
            ai.targetPower >= Math.round(r.criticalPower * 1.11)
          ) {
            hardChaseObservations++;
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
        r.lane3dM += ((r.pacelineLaneTargetM ?? 0) - r.lane3dM) * Math.min(1, dt * 3);
        const nextW = updateWPrimeBalance({
          currentWPrime: r.wPrimeBal,
          wPrimeMax: r.wPrimeMax,
          powerWatts: r.power,
          criticalPower: r.criticalPower,
          dtSeconds: dt,
        });
        r.wPrimeBal = nextW.newWPrime;
        if (nextW.isDepleted) r.isBonked = true;
      }
      applyPacelineCollisionAutoBrake(peloton, dt);
    }

    groups = partitionPelotonGroups(peloton, groups);
    const maxBreakDist = Math.max(brk1.distance, brk2.distance);
    const pelotonFrontDist = peloton
      .filter((r) => r.id !== brk1.id && r.id !== brk2.id)
      .reduce((max, r) => Math.max(max, r.distance), 0);
    const finalGap = maxBreakDist - pelotonFrontDist;

    assert.ok(
      hardChaseObservations >= 40,
      `Expected active >=111% CP chase/pull work in final 10km (${mode}), got ${hardChaseObservations}`
    );
    assert.ok(
      finalGap < initialGap - 30,
      `Final 10km chase must meaningfully close gap in ${mode} mode: started at ${initialGap.toFixed(1)}m, ended at ${finalGap.toFixed(1)}m`
    );
  }
});

test('Steady-state AI roles (bonked, attacking, chasing, rouleur pull) do not retrigger or pin status badges repeatedly', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');

  const scenarios: Array<{
    label: string;
    expectedEmoji: string;
    baseDist: number;
    setup: (r: RiderState) => void;
  }> = [
    {
      label: 'bonked',
      expectedEmoji: '💧',
      baseDist: 22000,
      setup: (r) => {
        r.isBonked = true;
        r.bonkTimer = 25;
        r.targetRole = 'recover';
      },
    },
    {
      label: 'attacking',
      expectedEmoji: '⚡',
      baseDist: 22000,
      setup: (r) => {
        r.isBonked = false;
        r.targetRole = 'attack';
        r.wPrimeBal = r.wPrimeMax;
        r.distance = 22008;
      },
    },
    {
      label: 'bridging',
      expectedEmoji: '🎯',
      baseDist: 22000,
      setup: (r) => {
        r.isBonked = false;
        r.targetRole = 'bridge';
        r.chaseCommitTimer = 20;
        r.wPrimeBal = r.wPrimeMax * 0.8;
      },
    },
    {
      label: 'rouleur pulling',
      expectedEmoji: '💨',
      baseDist: 12000,
      setup: (r) => {
        r.isBonked = false;
        r.archetype = 'rouleur';
        r.phenotype = 'Rouleur';
        r.targetRole = 'pull';
      },
    },
  ];

  for (const scenario of scenarios) {
    const peloton = createCustomTeamPeloton(selection);
    peloton.forEach((r, idx) => {
      r.raceMode = 'random';
      r.team = undefined;
      r.teamRole = undefined;
      r.teamTarget = undefined;
      r.stageJob = undefined;
      r.isUserTeam = false;
      r.distance = scenario.baseDist - idx * 1.2;
      r.speed = 11.5;
      r.harmony = 100;
      r.statusEmoji = null;
      r.statusEmojiTimer = 0;
      r.emojiCooldowns = undefined;
      r.lastBadgeRole = undefined;
      r.lastBadgeEmoji = undefined;
    });

    const subject = peloton[1];
    scenario.setup(subject);
    const groups = partitionPelotonGroups(peloton, []);

    let triggerCount = 0;
    let visibleSeconds = 0;
    const dt = 0.2;
    for (let tick = 0; tick < 75; tick++) {
      // 15 seconds simulated
      const prevRole = subject.targetRole;
      const dec = updateAiRiderDecisions(subject, peloton, groups, dt, undefined, CLASSIC_ROUTE.banners);
      subject.targetRole = dec.role;
      if (applyAiDecisionEmoji(subject, prevRole, dec.role, dec.triggerEmoji)) {
        triggerCount++;
      }
      if (getRiderActiveBadgeEmoji(subject) === scenario.expectedEmoji) {
        visibleSeconds += dt;
      }
      tickRiderEmojiCooldowns(subject, dt);
      if (subject.statusEmojiTimer > 0) {
        subject.statusEmojiTimer = Math.max(0, subject.statusEmojiTimer - dt);
        if (subject.statusEmojiTimer <= 0) subject.statusEmoji = null;
      }
    }

    assert.equal(
      triggerCount,
      1,
      `${scenario.label} should trigger '${scenario.expectedEmoji}' only once over 15s of steady-state ticks, got ${triggerCount}`
    );
    assert.ok(
      visibleSeconds > 0.5 && visibleSeconds <= 2.3,
      `${scenario.label} badge '${scenario.expectedEmoji}' must clear within ~2s instead of lingering (visible ${visibleSeconds.toFixed(1)}s)`
    );
    assert.equal(
      getRiderActiveBadgeEmoji(subject),
      null,
      `${scenario.label} badge must be cleared after brief display window`
    );
  }
});

test('3-phase pro AI attack pacing punches at 85% max sprint before settling to 128% CP clearance', () => {
  const puncheur = { criticalPower: 400, maxSprintPower: 1150, currentGradient: 0 };
  const expectedPunch = Math.round(puncheur.maxSprintPower * ATTACK_PUNCH_MAX_SPRINT_RATIO); // 978W
  const expectedClearance = Math.round(puncheur.criticalPower * ATTACK_CLEARANCE_CP_RATIO); // 512W

  // Launch power uses 85% of max sprint
  assert.equal(computeAttackLaunchWatts(puncheur), expectedPunch);

  // Phase 1a: immediate punch (< 4m clear) stands out of the saddle at 85% max sprint
  const punchLaunch = computeActiveAttackDecision({
    rider: puncheur,
    clearGapM: 2.0,
    wPrimeRatio: 0.9,
  });
  assert.equal(punchLaunch.phase, 'punch');
  assert.equal(punchLaunch.targetPower, expectedPunch);
  assert.equal(punchLaunch.posture, 'standing');

  // Phase 1b: 4m-7.9m clear on flat shifts into the drops while keeping punch watts
  const punchFlatDrops = computeActiveAttackDecision({
    rider: puncheur,
    clearGapM: 5.5,
    wPrimeRatio: 0.75,
  });
  assert.equal(punchFlatDrops.phase, 'punch');
  assert.equal(punchFlatDrops.targetPower, expectedPunch);
  assert.equal(punchFlatDrops.posture, 'drops');

  // Phase 1c: 4m-7.9m clear on steep gradient (> 3%) stays standing
  const punchClimb = computeActiveAttackDecision({
    rider: { ...puncheur, currentGradient: 0.05 },
    clearGapM: 5.5,
    wPrimeRatio: 0.75,
  });
  assert.equal(punchClimb.phase, 'punch');
  assert.equal(punchClimb.targetPower, expectedPunch);
  assert.equal(punchClimb.posture, 'standing');

  // Phase 2: once clear (>= 8m), eases to 128% CP clearance in the drops
  const clearance = computeActiveAttackDecision({
    rider: puncheur,
    clearGapM: ATTACK_PUNCH_GAP_CLEAR_M,
    wPrimeRatio: 0.7,
  });
  assert.equal(clearance.phase, 'clearance');
  assert.equal(clearance.targetPower, expectedClearance);
  assert.equal(clearance.posture, 'drops');

  // Low W' safeguard (< 35%) eases to clearance wattage even when gap < 8m
  const lowWPrime = computeActiveAttackDecision({
    rider: puncheur,
    clearGapM: 2.0,
    wPrimeRatio: ATTACK_PUNCH_MIN_WPRIME_RATIO - 0.01,
  });
  assert.equal(lowWPrime.phase, 'clearance');
  assert.equal(lowWPrime.targetPower, expectedClearance);
  assert.equal(lowWPrime.posture, 'drops');

  // Low-sprint diesel floors at 155% CP (still capped at maxSprintPower)
  const diesel = { criticalPower: 400, maxSprintPower: 680, currentGradient: 0 };
  assert.equal(
    computeAttackLaunchWatts(diesel),
    Math.round(Math.min(diesel.maxSprintPower, diesel.criticalPower * ATTACK_MIN_PUNCH_CP_RATIO))
  );
  const cappedDiesel = { criticalPower: 400, maxSprintPower: 590, currentGradient: 0 };
  assert.equal(computeAttackLaunchWatts(cappedDiesel), 590);
});

test('Direct follow-attack matches an active punch up to 85% max sprint, then caps at 150% CP', () => {
  const follower = { criticalPower: 400, maxSprintPower: 1150, wPrimeBal: 18000, wPrimeMax: 20000 };
  const punchAttacker = { criticalPower: 400, power: 978, targetPower: 978 };
  const clearanceAttacker = { criticalPower: 400, power: 512, targetPower: 512 };
  const expectedPunchCap = Math.round(follower.maxSprintPower * FOLLOW_ATTACK_PUNCH_MAX_SPRINT_RATIO); // 978W
  const expectedStandardCap = Math.round(follower.criticalPower * FOLLOW_ATTACK_STANDARD_CP_CAP); // 600W

  // Active punch within 30m and fresh W' unlocks 85% max sprint
  const active = computeFollowAttackMaxWatts({
    follower,
    attacker: punchAttacker,
    gapMeters: 10,
  });
  assert.equal(active.isPunchMatch, true);
  assert.equal(active.maxFollowWatts, expectedPunchCap);

  // Clearance pace (128% CP) stays at standard 150% CP cap
  const duringClearance = computeFollowAttackMaxWatts({
    follower,
    attacker: clearanceAttacker,
    gapMeters: 10,
  });
  assert.equal(duringClearance.isPunchMatch, false);
  assert.equal(duringClearance.maxFollowWatts, expectedStandardCap);

  // Gap beyond 30m stays at standard 150% CP cap
  const tooFar = computeFollowAttackMaxWatts({
    follower,
    attacker: punchAttacker,
    gapMeters: FOLLOW_ATTACK_PUNCH_MAX_GAP_M + 1,
  });
  assert.equal(tooFar.isPunchMatch, false);
  assert.equal(tooFar.maxFollowWatts, expectedStandardCap);

  // Depleted W' (< 35%) stays at standard 150% CP cap
  const lowWPrime = computeFollowAttackMaxWatts({
    follower: { ...follower, wPrimeBal: follower.wPrimeMax * (FOLLOW_ATTACK_PUNCH_MIN_WPRIME_RATIO - 0.01) },
    attacker: punchAttacker,
    gapMeters: 10,
  });
  assert.equal(lowWPrime.isPunchMatch, false);
  assert.equal(lowWPrime.maxFollowWatts, expectedStandardCap);

  // End-to-end calculateTacticalWattage: direct follower exceeds 150% CP to match active punch
  setActiveRoute(CLASSIC_ROUTE);
  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  resetPelotonAtDistance(peloton, 12000, 12.0);
  const attacker = peloton[0];
  const chaser = peloton[1];
  attacker.criticalPower = 400;
  attacker.maxSprintPower = 1150;
  attacker.targetRole = 'attack';
  attacker.power = 978;
  attacker.targetPower = 978;
  attacker.distance = 12010;
  attacker.speed = 13.5;

  chaser.criticalPower = 400;
  chaser.maxSprintPower = 1150;
  chaser.wPrimeMax = 20000;
  chaser.wPrimeBal = 18000;
  chaser.targetRole = 'follow-attack';
  chaser.attackReactionTargetId = attacker.id;
  chaser.followTargetId = attacker.id;
  chaser.distance = 12000;
  chaser.speed = 12.2;

  const groups = partitionPelotonGroups([attacker, chaser], []);
  const punchEval = calculateTacticalWattage(chaser, 'follow-attack', [attacker, chaser], groups);
  assert.ok(
    punchEval.calculatedWatts > expectedStandardCap && punchEval.calculatedWatts <= expectedPunchCap,
    `Expected direct follow-attack punch watts in (${expectedStandardCap}, ${expectedPunchCap}], got ${punchEval.calculatedWatts}`
  );

  // Once attacker eases to 128% CP clearance, direct follower caps back at 150% CP
  attacker.power = 512;
  attacker.targetPower = 512;
  const clearanceEval = calculateTacticalWattage(chaser, 'follow-attack', [attacker, chaser], groups);
  assert.ok(
    clearanceEval.calculatedWatts <= expectedStandardCap,
    `Expected follow-attack watts <= ${expectedStandardCap}W during clearance, got ${clearanceEval.calculatedWatts}`
  );
});

