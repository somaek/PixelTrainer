/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculatePhenotypeBonuses,
  createRiderStateFromPro,
} from './roster.ts';
import { PRO_ROSTER } from './rosterData.ts';
import {
  calculateAeroForce,
  calculateRollingResistanceForce,
  calculateGravityForce,
} from './physics.ts';
import { partitionPelotonGroups } from './drafting.ts';
import {
  updateAiRiderDecisions,
  triggerTacticalAttackResponse,
  stepAiPowerRamp,
} from './ai.ts';
import { CLASSIC_ROUTE, ALPINE_ROUTE, setActiveRoute } from './track.ts';
import type { RiderState } from './types.ts';

test('CdA rebalancing: phenotype CdA bonuses scale to 25% capped at 3% and balance Remco vs Tadej', () => {
  const stackedExtreme = calculatePhenotypeBonuses('GC/Time Trialist/Track/Rouleur/Breakaway');
  assert.ok(stackedExtreme.cdaReductionPercent <= 3.0, 'Phenotype CdA reduction must never exceed 3.0%');
  assert.ok(stackedExtreme.cdaMultiplier >= 0.97, 'Phenotype CdA multiplier must be >= 0.97');

  const pogacarDef = PRO_ROSTER.find((r) => r.id === 'pro-tadej-poga-ar')!;
  const remcoDef = PRO_ROSTER.find((r) => r.id === 'pro-remco-evenepoel')!;
  assert.ok(pogacarDef && remcoDef);

  const pogacar = createRiderStateFromPro(pogacarDef, true, 1, 0, false);
  const remco = createRiderStateFromPro(remcoDef, false, 2, 0, true);

  // Tadej (GC/Puncheur/Climber -> 1.25% reduction) vs Remco (GC/TT/Classics -> 2.5% reduction)
  assert.ok(
    Math.abs(pogacar.cdaBase - remco.cdaBase) < 0.015,
    `Effective road-bike CdA gap must be small (<0.015 m^2), got ${Math.abs(pogacar.cdaBase - remco.cdaBase).toFixed(4)}`
  );

  // At 45 km/h (12.5 m/s) on flat tarmac, both sit near ~87% of their respective CP rather than Remco dominating
  const vFlat = 12.5;
  const remcoFlatPower =
    (calculateAeroForce(remco.cdaBase, 1.225, vFlat, 0) + calculateRollingResistanceForce(remco.weightKg + 7.5, 0.004)) *
    vFlat;
  const pogacarFlatPower =
    (calculateAeroForce(pogacar.cdaBase, 1.225, vFlat, 0) + calculateRollingResistanceForce(pogacar.weightKg + 7.5, 0.004)) *
    vFlat;

  const remcoCpRatio = remcoFlatPower / remco.criticalPower;
  const pogacarCpRatio = pogacarFlatPower / pogacar.criticalPower;
  assert.ok(
    Math.abs(remcoCpRatio - pogacarCpRatio) < 0.07,
    `Flat %CP threshold load should stay within 7% (Remco ${(remcoCpRatio * 100).toFixed(1)}%, Tadej ${(pogacarCpRatio * 100).toFixed(1)}%)`
  );

  // On an 8% climb at 6 m/s (21.6 km/h), Tadej's higher CP + sprint/W' keeps him competitive or faster in relative margin
  const vClimb = 6.0;
  const grad = 0.08;
  const pogacarClimbWatts =
    (calculateAeroForce(pogacar.cdaBase, 1.225, vClimb, 0) +
      calculateRollingResistanceForce(pogacar.weightKg + 7.5, 0.004) +
      calculateGravityForce(pogacar.weightKg + 7.5, grad)) *
    vClimb;
  const remcoClimbWatts =
    (calculateAeroForce(remco.cdaBase, 1.225, vClimb, 0) +
      calculateRollingResistanceForce(remco.weightKg + 7.5, 0.004) +
      calculateGravityForce(remco.weightKg + 7.5, grad)) *
    vClimb;

  assert.ok(
    pogacar.criticalPower - pogacarClimbWatts >= remco.criticalPower - remcoClimbWatts - 8,
    'Tadej climbing headroom must not trail Remco artificially due to road-bike CdA inflation'
  );
});

test('Early-race conservation & harmony-gated progressive attack likelihood (quiet 0-25%, harmony suppresses attacks, broken harmony ramps)', () => {
  setActiveRoute(CLASSIC_ROUTE); // 48.5 km total

  const baseRider: Partial<RiderState> = {
    id: 'test-1',
    name: 'Test Contender',
    bib: 7,
    archetype: 'puncheur',
    phenotype: 'Puncheur',
    criticalPower: 380,
    wPrimeMax: 24000,
    wPrimeBal: 24000,
    maxSprintPower: 1150,
    weightKg: 68,
    speed: 12.0,
    power: 320,
    targetRole: 'pull',
    harmony: 0,
    isBonked: false,
    pacelinePhase: 'following',
  };

  const mate: Partial<RiderState> = {
    ...baseRider,
    id: 'test-2',
    bib: 12,
    archetype: 'all-rounder',
    phenotype: 'All-Rounder',
    harmony: 100,
    targetRole: 'draft',
  };

  // Phase 1 (< 25% = 6,000m / 48,500m = 12.4%): Quiet opening protects early race
  baseRider.distance = 6000;
  mate.distance = 5998;
  const earlyBreakaway: Partial<RiderState> = {
    ...baseRider,
    id: 'brk-1',
    phenotype: 'Breakaway',
    harmony: 70,
  };
  const ridersEarly = [baseRider as RiderState, mate as RiderState, earlyBreakaway as RiderState];
  const groupsEarly = partitionPelotonGroups(ridersEarly);
  groupsEarly[0].harmony = 0;

  for (let i = 0; i < 150; i++) {
    baseRider.attackCooldown = 0;
    earlyBreakaway.attackCooldown = 0;
    const puncheurDec = updateAiRiderDecisions(baseRider as RiderState, ridersEarly, groupsEarly, 1.0);
    const brkDec = updateAiRiderDecisions(earlyBreakaway as RiderState, ridersEarly, groupsEarly, 1.0);
    assert.notEqual(puncheurDec.role, 'attack', 'Contender must not attack in quiet first 25%');
    assert.notEqual(brkDec.role, 'attack', 'Breakaway must wait past 25% quiet opening in non-team mode');
  }

  // Phase 2 (25%–50% = 18,000m / 48,500m = 37.1%):
  // - When group harmony is high (85), riders are very unlikely to attack!
  // - When group harmony breaks down (0), progressive attacks unlock cleanly even before 50%.
  baseRider.distance = 18000;
  mate.distance = 17998;
  baseRider.harmony = 85;
  earlyBreakaway.distance = 18000;
  const ridersHarmonious = [baseRider as RiderState, mate as RiderState];
  const groupsHarmonious = partitionPelotonGroups(ridersHarmonious);
  groupsHarmonious[0].harmony = 85;

  let harmoniousAttacks = 0;
  for (let i = 0; i < 200; i++) {
    baseRider.attackCooldown = 0;
    const dec = updateAiRiderDecisions(baseRider as RiderState, ridersHarmonious, groupsHarmonious, 1.0);
    if (dec.role === 'attack') harmoniousAttacks++;
  }
  assert.equal(harmoniousAttacks, 0, 'High group harmony keeps contenders restrained from attacking');

  // Now break harmony at 37.1%: progressive attack likelihood kicks in
  baseRider.harmony = 0;
  const ridersBrokenMid = [baseRider as RiderState, mate as RiderState];
  const groupsBrokenMid = partitionPelotonGroups(ridersBrokenMid);
  groupsBrokenMid[0].harmony = 0;
  baseRider.attackCooldown = 0;
  const brokenMidDec = updateAiRiderDecisions(baseRider as RiderState, ridersBrokenMid, groupsBrokenMid, 1.0);
  assert.equal(brokenMidDec.role, 'attack', 'Broken group harmony unlocks attacks past 25%');

  // Breakaway flyers can also go between 25% and 50%
  let brkAttackCount = 0;
  const brkGroupRiders = [earlyBreakaway as RiderState, mate as RiderState];
  const brkGroups = partitionPelotonGroups(brkGroupRiders);
  brkGroups[0].harmony = 85;
  for (let i = 0; i < 600; i++) {
    earlyBreakaway.attackCooldown = 0;
    const brkDec = updateAiRiderDecisions(earlyBreakaway as RiderState, brkGroupRiders, brkGroups, 1.0);
    if (brkDec.role === 'attack') brkAttackCount++;
  }
  assert.ok(brkAttackCount > 0, 'Rare breakaway flyer can go between 25% and 50%');

  // Phase 3 (> 50% = 28,000m / 48,500m = 57.7%): Contenders attack strongly when harmony collapses
  baseRider.distance = 28000;
  mate.distance = 27998;
  const ridersLate = [baseRider as RiderState, mate as RiderState];
  const groupsLate = partitionPelotonGroups(ridersLate);
  groupsLate[0].harmony = 0;
  baseRider.attackCooldown = 0;
  const lateDecision = updateAiRiderDecisions(baseRider as RiderState, ridersLate, groupsLate, 1.0);
  assert.equal(lateDecision.role, 'attack', 'Contenders should attack cleanly past 50% race midpoint');
});

test('Team Race coordination: squad sits in when a teammate attacks/chases/leads ahead, bridging only in final 20% or if leader is behind', () => {
  setActiveRoute(CLASSIC_ROUTE); // 48.5 km

  // Scenario A: Teammate A is attacking at 40% distance while Team Leader and Domestique B are in Group 0
  const teammateAttacker: Partial<RiderState> = {
    id: 'team-a1',
    name: 'Team Attacker',
    bib: 2,
    team: 'Team Blue',
    raceMode: 'team',
    teamRole: 'domestique',
    phenotype: 'Breakaway',
    archetype: 'rouleur',
    criticalPower: 370,
    wPrimeMax: 20000,
    wPrimeBal: 18000,
    maxSprintPower: 950,
    weightKg: 70,
    distance: 19400, // 40% of 48.5 km
    speed: 12.5,
    power: 500,
    targetRole: 'attack',
    harmony: 80,
  };
  const teamLeaderFront: Partial<RiderState> = {
    ...teammateAttacker,
    id: 'team-a-ldr',
    bib: 1,
    teamRole: 'leader',
    phenotype: 'GC/Puncheur',
    archetype: 'puncheur',
    distance: 19395,
    targetRole: 'pull',
  };
  const teammateDomestique: Partial<RiderState> = {
    ...teammateAttacker,
    id: 'team-a2',
    bib: 3,
    teamRole: 'domestique',
    phenotype: 'Rouleur',
    archetype: 'rouleur',
    distance: 19394,
    targetRole: 'pull',
  };
  const rivalRider: Partial<RiderState> = {
    ...teammateAttacker,
    id: 'rival-1',
    bib: 11,
    team: 'Team Red',
    teamRole: 'leader',
    isRival: true,
    rating: 85,
    distance: 19393,
    targetRole: 'pull',
  };

  const ridersA = [
    teammateAttacker as RiderState,
    teamLeaderFront as RiderState,
    teammateDomestique as RiderState,
    rivalRider as RiderState,
  ];
  const groupsA = partitionPelotonGroups(ridersA);

  const domDecisionEarly = updateAiRiderDecisions(teammateDomestique as RiderState, ridersA, groupsA, 1.0);
  const ldrDecisionEarly = updateAiRiderDecisions(teamLeaderFront as RiderState, ridersA, groupsA, 1.0);
  assert.equal(domDecisionEarly.role, 'draft', 'Domestique must sit in when a teammate is attacking at 40%');
  assert.notEqual(ldrDecisionEarly.role, 'attack', 'Team leader must not attack over own teammate at 40%');
  assert.notEqual(ldrDecisionEarly.role, 'bridge', 'Team leader must not bridge over own teammate');
  assert.notEqual(ldrDecisionEarly.role, 'follow-attack', 'Team leader must not follow-attack over own teammate');

  // Scenario B: Teammate A is up front in Group 0; Domestique B is stuck in Group 1 (> 30m behind) at 40%
  teammateAttacker.targetRole = 'pull';
  teammateAttacker.distance = 20100;
  rivalRider.distance = 20098;
  teamLeaderFront.distance = 20097; // Leader is already safely in Group 0!
  teammateDomestique.distance = 19950; // Domestique B is in Group 1 behind
  teammateDomestique.targetRole = 'draft';
  teammateDomestique.roleCooldown = 0;
  const partnerInG1: Partial<RiderState> = {
    ...rivalRider,
    id: 'rival-g1',
    bib: 22,
    distance: 19948,
    targetRole: 'draft',
  };

  const ridersB = [
    teammateAttacker as RiderState,
    rivalRider as RiderState,
    teamLeaderFront as RiderState,
    teammateDomestique as RiderState,
    partnerInG1 as RiderState,
  ];
  const groupsB = partitionPelotonGroups(ridersB);
  assert.equal(groupsB.length, 2, 'Two distinct groups separated by > 100m');

  const domBehindWait = updateAiRiderDecisions(teammateDomestique as RiderState, ridersB, groupsB, 1.0);
  assert.equal(domBehindWait.role, 'draft', 'Teammate in trailing group sits in when leader is already up front before final 20%');

  // Triggered attack response at 40% also respects teammate ahead and avoids sending teammate across
  const rx = triggerTacticalAttackResponse('rival-1', groupsB, ridersB, false, CLASSIC_ROUTE.totalDistanceKm);
  assert.ok(!rx.reactingRiderIds.includes('team-a2'), 'Must not pull teammate from Group 1 while squad has rider ahead before final 20%');

  // Scenario C: Team Leader drops back to Group 1 with Domestique B -> Domestique actively bridges / pulls harder!
  teamLeaderFront.distance = 19949;
  const groupsLeaderBehind = partitionPelotonGroups(ridersB);
  const domHelpLeader = updateAiRiderDecisions(teammateDomestique as RiderState, ridersB, groupsLeaderBehind, 1.0);
  assert.equal(domHelpLeader.role, 'pull', 'Domestique works when team leader is also caught behind');
  assert.ok(domHelpLeader.targetPower >= Math.round(teammateDomestique.criticalPower! * 1.10), 'Domestique pulls hard to bring leader back');

  // Scenario D: Second half (41,000m / 48,500m = 84.5%) with leader in Group 0 (lead group) -> Domestique sits in instead of following into a breakaway
  teammateAttacker.distance = 41200;
  teammateAttacker.targetRole = 'pull';
  rivalRider.distance = 41198;
  teamLeaderFront.distance = 41197;
  teamLeaderFront.targetRole = 'pull';
  teamLeaderFront.wasInGroup1 = true;
  teamLeaderFront.outsideGroup1Seconds = 0;
  teammateDomestique.distance = 41050;
  teammateDomestique.targetRole = 'draft';
  teammateDomestique.wPrimeBal = 19000;
  teammateDomestique.chaseCooldown = 0;
  partnerInG1.distance = 41048;
  const groupsFinal20G1 = partitionPelotonGroups(ridersB);
  const domSitInG1 = updateAiRiderDecisions(teammateDomestique as RiderState, ridersB, groupsFinal20G1, 1.0);
  assert.equal(domSitInG1.role, 'draft', 'In second half when leader is in Group 1, trailing domestique sits in');

  // If leader is in Group 2 (groups[1]) and either was never in Group 1 or >=60s after dropping, trailing domestique bridges up
  teamLeaderFront.distance = 41120; // Group 2 between front break (41200) and Group 3 tail (41050)
  teamLeaderFront.wasInGroup1 = false;
  teammateDomestique.distance = 41050;
  const groupsLeaderG2 = partitionPelotonGroups(ridersB);
  assert.ok(groupsLeaderG2.length >= 3, 'Three groups: breakaway ahead, leader in G2, domestique in G3');
  const domRescueG2 = updateAiRiderDecisions(teammateDomestique as RiderState, ridersB, groupsLeaderG2, 1.0);
  assert.equal(domRescueG2.role, 'bridge', 'Domestique bridges up in second half to help leader in Group 2+');
});

test('Trailing pursuit: riders and contenders behind with W\' > 65% rotate harder or bridge instead of sitting in and losing time', () => {
  setActiveRoute(ALPINE_ROUTE);

  const leaderAhead: Partial<RiderState> = {
    id: 'front-1',
    name: 'Front Attacker',
    bib: 2,
    archetype: 'puncheur',
    phenotype: 'Puncheur',
    criticalPower: 380,
    wPrimeMax: 22000,
    wPrimeBal: 15000,
    maxSprintPower: 1100,
    weightKg: 66,
    distance: 20500,
    speed: 12.0,
    power: 390,
    targetRole: 'pull',
    harmony: 100,
  };

  // Trailing group (60m behind) with Climber + Sprinter both holding 95% W' balance
  const trailingClimber: Partial<RiderState> = {
    id: 'trail-climb',
    name: 'Dropped Climber',
    bib: 3,
    archetype: 'climber',
    phenotype: 'Climber',
    criticalPower: 370,
    wPrimeMax: 22000,
    wPrimeBal: 21000, // 95.5% W' (> 65%)
    maxSprintPower: 900,
    weightKg: 62,
    distance: 20440, // 60m behind (> 25m)
    currentGradient: 0.0,
    speed: 11.5,
    power: 280,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    harmony: 100,
  };

  const trailingSprinter: Partial<RiderState> = {
    ...trailingClimber,
    id: 'trail-sprint',
    name: 'Dropped Sprinter',
    bib: 5,
    archetype: 'sprinter',
    phenotype: 'Sprinter',
    weightKg: 74,
    distance: 20438,
    targetRole: 'draft',
    pacelinePhase: 'following',
  };

  const riders = [leaderAhead as RiderState, trailingClimber as RiderState, trailingSprinter as RiderState];
  const groups = partitionPelotonGroups(riders);
  assert.equal(groups.length, 2, 'Trailing pack forms Group 1 behind front rider');

  // Even on flat terrain where a climber would normally draft, a trailing contender with >65% W' must rotate hard!
  const climberDec = updateAiRiderDecisions(trailingClimber as RiderState, riders, groups, 1.0);
  assert.equal(climberDec.role, 'pull', 'Dropped contender with >65% W\' rotates to bridge instead of sitting in');
  assert.ok(
    climberDec.targetPower >= Math.round(trailingClimber.criticalPower! * 1.15),
    `Expected boosted high-W' pull power (>= ${(trailingClimber.criticalPower! * 1.15).toFixed(0)}W), got ${climberDec.targetPower}W`
  );

  // If everyone in the trailing group is sitting in (all targetRole === 'draft') and carrying >65% W',
  // the group does not stall: contender launches an active 'bridge'!
  trailingClimber.targetRole = 'draft';
  trailingClimber.chaseCooldown = 0;
  const stalledDecision = updateAiRiderDecisions(trailingClimber as RiderState, riders, groups, 1.0);
  assert.equal(stalledDecision.role, 'bridge', 'Fresh contender (>65% W\') breaks stall and launches bridge if nobody is pulling');

  // Dropped solo rider with >65% W' also commits to 'bridge' to close back
  const soloDropped = [leaderAhead as RiderState, { ...trailingClimber, chaseCooldown: 0, targetRole: 'draft' } as RiderState];
  const soloGroups = partitionPelotonGroups(soloDropped);
  const soloDec = updateAiRiderDecisions(soloDropped[1], soloDropped, soloGroups, 1.0);
  assert.equal(soloDec.role, 'bridge', 'Dropped solo rider with >65% W\' actively bridges back on');

  setActiveRoute(CLASSIC_ROUTE);
});

test('stepAiPowerRamp applies realistic neuromuscular pacing, sprint surge, and coasting curves', () => {
  const dt = 1 / 60;

  // 1. Steady pacing jump (220W -> 420W): smooth ~2-3s ramp, never instant
  let steadyW = 220;
  for (let f = 0; f < 12; f++) {
    // 0.2s elapsed
    steadyW = stepAiPowerRamp({
      currentPowerWatts: steadyW,
      targetPowerWatts: 420,
      dtSeconds: dt,
      criticalPowerWatts: 380,
      maxSprintPowerWatts: 1150,
      targetRole: 'pull',
      posture: 'hoods',
    });
  }
  assert.ok(
    steadyW > 240 && steadyW < 290,
    `Steady pacing at 0.2s should ramp gradually rather than snap (got ${steadyW.toFixed(1)}W)`
  );

  for (let f = 0; f < 138; f++) {
    // total 2.5s elapsed
    steadyW = stepAiPowerRamp({
      currentPowerWatts: steadyW,
      targetPowerWatts: 420,
      dtSeconds: dt,
      criticalPowerWatts: 380,
      maxSprintPowerWatts: 1150,
      targetRole: 'pull',
      posture: 'hoods',
    });
  }
  assert.ok(
    steadyW >= 400 && steadyW <= 420,
    `Steady pacing should reach >=90% of step within 2.5s (got ${steadyW.toFixed(1)}W)`
  );

  // 2. Standing sprint surge (300W -> 1150W): crisp ~1.0-1.5s launch, faster than steady but still non-instant
  let sprintW = 300;
  for (let f = 0; f < 12; f++) {
    // 0.2s elapsed
    sprintW = stepAiPowerRamp({
      currentPowerWatts: sprintW,
      targetPowerWatts: 1150,
      dtSeconds: dt,
      criticalPowerWatts: 380,
      maxSprintPowerWatts: 1150,
      targetRole: 'attack',
      posture: 'standing',
      isSprinting: true,
    });
  }
  assert.ok(
    sprintW > 450 && sprintW < 700,
    `Sprint surge at 0.2s should accelerate sharply without teleporting (got ${sprintW.toFixed(1)}W)`
  );

  for (let f = 0; f < 78; f++) {
    // total 1.5s elapsed
    sprintW = stepAiPowerRamp({
      currentPowerWatts: sprintW,
      targetPowerWatts: 1150,
      dtSeconds: dt,
      criticalPowerWatts: 380,
      maxSprintPowerWatts: 1150,
      targetRole: 'attack',
      posture: 'standing',
      isSprinting: true,
    });
  }
  assert.ok(
    sprintW >= 1060 && sprintW <= 1150,
    `Sprint surge should settle near full sprint within 1.5s (got ${sprintW.toFixed(1)}W)`
  );

  // 3. Ease-off into draft (420W -> 200W) and coasting to 0W stay smooth and non-negative
  let easeW = 420;
  for (let f = 0; f < 12; f++) {
    easeW = stepAiPowerRamp({
      currentPowerWatts: easeW,
      targetPowerWatts: 200,
      dtSeconds: dt,
      criticalPowerWatts: 380,
      targetRole: 'draft',
    });
  }
  assert.ok(easeW > 320 && easeW < 395, `Ease-off at 0.2s should roll down smoothly (got ${easeW.toFixed(1)}W)`);

  let coastW = 360;
  for (let f = 0; f < 90; f++) {
    coastW = stepAiPowerRamp({
      currentPowerWatts: coastW,
      targetPowerWatts: 0,
      dtSeconds: dt,
      criticalPowerWatts: 380,
      posture: 'super-tuck',
    });
    assert.ok(coastW >= 0, 'Coasting wattage must never go negative');
  }
  assert.ok(coastW <= 15, `Coasting to 0W should decay cleanly within 1.5s (got ${coastW.toFixed(1)}W)`);
});

test('Steep descent group dynamics: 58kg Jonas Vingegaard holds wheels in a heavier peloton group instead of getting dropped', async () => {
  const { stepPhysics } = await import('./physics.ts');
  const { computeRealistic3DDraft, apply3DSoftWheelLockAndBlocking } = await import('./drafting.ts');

  const descentRoute = {
    id: 'test-steep-descent',
    name: 'Alpine Steep Descent Test',
    description: 'Continuous -6.5% descent for 6 km',
    totalDistanceKm: 6,
    totalAscentMeters: 0,
    maxGradient: -0.065,
    sectors: [
      {
        id: 's4',
        name: 'Fast Mountain Descent',
        startKm: 0,
        endKm: 6,
        description: '',
        avgGradient: -0.065,
        maxGradient: -0.065,
        terrainStyle: 'steady' as const,
      },
    ],
    banners: [],
  };
  setActiveRoute(descentRoute);

  const vingegaardDef = PRO_ROSTER.find((r) => r.id === 'pro-jonas-vingegaard')!;
  assert.ok(vingegaardDef, 'Jonas Vingegaard must exist in PRO_ROSTER');

  const heavyDefs = PRO_ROSTER.filter((r) => r.weightKg >= 74 && r.weightKg <= 79 && r.criticalPower >= 400).slice(0, 5);
  assert.equal(heavyDefs.length, 5, 'Should find 5 heavier WorldTour riders (74-79kg)');

  const riders: RiderState[] = [
    ...heavyDefs.map((def, idx) => {
      const r = createRiderStateFromPro(def, false, idx + 1, 500 - idx * 2.2, false);
      r.speed = 15.0;
      r.currentGradient = -0.065;
      r.lane3dM = 0;
      r.dist3dM = r.distance;
      return r;
    }),
    (() => {
      const v = createRiderStateFromPro(vingegaardDef, true, 6, 500 - 5 * 2.2, false);
      v.speed = 15.0;
      v.currentGradient = -0.065;
      v.lane3dM = 0;
      v.dist3dM = v.distance;
      return v;
    })(),
  ];

  const vingegaard = riders[riders.length - 1];
  const dt = 0.05; // 20Hz simulation step
  let maxGapToLeadM = 0;

  for (let tick = 0; tick < 2000; tick++) {
    // 100 seconds (~2 km) of steep -6.5% descending
    for (const r of riders) {
      r.currentGradient = -0.065;
      r.dist3dM = r.distance;
    }
    computeRealistic3DDraft(riders, { dtSeconds: dt });
    const groups = partitionPelotonGroups(riders);

    for (const r of riders) {
      const dec = updateAiRiderDecisions(r, riders, groups, dt);
      r.targetPower = dec.targetPower;
      r.posture = dec.posture;
      r.targetRole = dec.role;
      r.power = stepAiPowerRamp({
        currentPowerWatts: r.power,
        targetPowerWatts: r.targetPower,
        dtSeconds: dt,
        criticalPowerWatts: r.criticalPower,
        maxSprintPowerWatts: r.maxSprintPower,
        targetRole: r.targetRole,
        posture: r.posture,
      });
      const step = stepPhysics({
        speedMps: r.speed,
        powerWatts: r.power,
        totalMassKg: r.weightKg + r.bikeWeightKg,
        gradient: -0.065,
        cdaBase: r.cdaBase,
        draftReduction: r.draftBenefit,
        posture: r.posture,
        dtSeconds: dt,
      });
      r.lastAccelMps2 = step.acceleration;
      r.speed = step.nextSpeedMps;
      r.distance += step.distanceTraveledMeters;
    }
    apply3DSoftWheelLockAndBlocking(riders, dt);

    const leadDist = Math.max(...riders.map((r) => r.distance));
    const gap = leadDist - vingegaard.distance;
    if (gap > maxGapToLeadM) maxGapToLeadM = gap;
  }

  const finalGroups = partitionPelotonGroups(riders);
  const finalLeadDist = Math.max(...riders.map((r) => r.distance));
  const finalGap = finalLeadDist - vingegaard.distance;

  assert.equal(
    finalGroups.length,
    1,
    `Jonas Vingegaard must stay in the descending group (groups=${finalGroups.length}, finalGap=${finalGap.toFixed(1)}m, maxGap=${maxGapToLeadM.toFixed(1)}m)`
  );
  assert.ok(
    finalGap < 18,
    `Jonas Vingegaard must hold wheels cleanly down a -6.5% descent (finalGap=${finalGap.toFixed(1)}m, maxGap=${maxGapToLeadM.toFixed(1)}m)`
  );

  // Sanity check: solo (0% draft, 0W coasting in super-tuck) heavier rider still descends faster than lighter rider
  let soloHeavySpd = 15.0;
  let soloLightSpd = 15.0;
  for (let t = 0; t < 400; t++) {
    soloHeavySpd = stepPhysics({
      speedMps: soloHeavySpd,
      powerWatts: 0,
      totalMassKg: heavyDefs[0].weightKg + 7.8,
      gradient: -0.065,
      cdaBase: riders[0].cdaBase,
      draftReduction: 0,
      posture: 'super-tuck',
      dtSeconds: dt,
    }).nextSpeedMps;
    soloLightSpd = stepPhysics({
      speedMps: soloLightSpd,
      powerWatts: 0,
      totalMassKg: vingegaard.weightKg + 7.8,
      gradient: -0.065,
      cdaBase: vingegaard.cdaBase,
      draftReduction: 0,
      posture: 'super-tuck',
      dtSeconds: dt,
    }).nextSpeedMps;
  }
  assert.ok(
    soloHeavySpd > soloLightSpd,
    `Solo downhill physics remains realistic: heavier rider (${soloHeavySpd.toFixed(2)} m/s) still coasts faster solo than 58kg climber (${soloLightSpd.toFixed(2)} m/s)`
  );
});


