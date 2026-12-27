/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { CourseRoute } from '../game/types.ts';
import {
  MOUNTAIN_TRAIN_MIN_WKG_RATIO,
  computeObjectiveCompoundScore,
  computeObjectiveSprintScore,
  computeObjectiveWPerKg,
  mapMetricRankToStretchTarget,
  resolveDomestiqueReleasePoint,
  resolveRealisticLeaderGoal,
  type ObjectiveRiderInput,
} from './careerDsObjectives.ts';

function makeMountainRoute(): CourseRoute {
  return {
    id: 'test-mountain',
    name: 'Alpine Queen Stage',
    description: 'Two big alpine climbs with a summit finish',
    totalDistanceKm: 120,
    totalAscentMeters: 3400,
    maxGradient: 0.11,
    isSummitFinish: true,
    finishKomCategory: 'hc',
    sectors: [
      { id: 's1', name: 'Valley Start', description: 'Flat', startKm: 0, endKm: 35, avgGradient: 0.005, maxGradient: 0.02, roadType: 'tarmac' },
      { id: 's2', name: 'Col de la Croix', description: 'Cat 1', startKm: 35, endKm: 50, avgGradient: 0.072, maxGradient: 0.10, roadType: 'tarmac', category: 'cat1' },
      { id: 's3', name: 'Descent & Valley', description: 'Down', startKm: 50, endKm: 80, avgGradient: -0.02, maxGradient: 0.02, roadType: 'tarmac' },
      { id: 's4', name: 'Col du Galibier', description: 'HC', startKm: 80, endKm: 96, avgGradient: 0.078, maxGradient: 0.11, roadType: 'tarmac', category: 'hc' },
      { id: 's5', name: 'Final Valley', description: 'Down', startKm: 96, endKm: 106, avgGradient: -0.03, maxGradient: 0.02, roadType: 'tarmac' },
      { id: 's6', name: 'Alpe dHuez', description: 'HC Summit', startKm: 106, endKm: 120, avgGradient: 0.082, maxGradient: 0.11, roadType: 'tarmac', category: 'hc' },
    ],
  };
}

function makeHillyRoute(): CourseRoute {
  return {
    id: 'test-hilly',
    name: 'Ardennes Classics',
    description: 'Multiple punchy climbs',
    totalDistanceKm: 55,
    totalAscentMeters: 780,
    maxGradient: 0.14,
    sectors: [
      { id: 'h1', name: 'Approach', description: 'Flat', startKm: 0, endKm: 18, avgGradient: 0.002, maxGradient: 0.02, roadType: 'tarmac' },
      { id: 'h2', name: 'Cote de Wanne', description: 'Cat 3', startKm: 18, endKm: 20, avgGradient: 0.075, maxGradient: 0.12, roadType: 'tarmac', category: 'cat3' },
      { id: 'h3', name: 'Rolling', description: 'Flat', startKm: 20, endKm: 34, avgGradient: 0.003, maxGradient: 0.03, roadType: 'tarmac' },
      { id: 'h4', name: 'La Redoute', description: 'Cat 3', startKm: 34, endKm: 36, avgGradient: 0.085, maxGradient: 0.13, roadType: 'tarmac', category: 'cat3' },
      { id: 'h5', name: 'Rolling 2', description: 'Flat', startKm: 36, endKm: 47, avgGradient: 0.004, maxGradient: 0.03, roadType: 'tarmac' },
      { id: 'h6', name: 'Roche-aux-Faucons', description: 'Cat 3', startKm: 47, endKm: 49, avgGradient: 0.085, maxGradient: 0.14, roadType: 'tarmac', category: 'cat3' },
      { id: 'h7', name: 'Run-in', description: 'Flat', startKm: 49, endKm: 55, avgGradient: 0.0, maxGradient: 0.02, roadType: 'tarmac' },
    ],
  };
}

function makeSprintRoute(): CourseRoute {
  return {
    id: 'test-sprint',
    name: 'Boulevard Sprint',
    description: 'Flat sprint finish with an early bump',
    totalDistanceKm: 110,
    totalAscentMeters: 360,
    maxGradient: 0.045,
    sectors: [
      { id: 'f1', name: 'Rollout', description: 'Flat', startKm: 0, endKm: 40, avgGradient: 0.0, maxGradient: 0.01, roadType: 'tarmac' },
      { id: 'f2', name: 'Mid-race Rise', description: 'Bump', startKm: 40, endKm: 44, avgGradient: 0.04, maxGradient: 0.045, roadType: 'tarmac', category: 'cat4' },
      { id: 'f3', name: 'Flat Run-in', description: 'Flat', startKm: 44, endKm: 110, avgGradient: 0.002, maxGradient: 0.01, roadType: 'tarmac' },
    ],
  };
}

function makeField(count: number): ObjectiveRiderInput[] {
  const field: ObjectiveRiderInput[] = [];
  for (let i = 0; i < count; i++) {
    // Linearly descending climbing W/kg from 6.60 down to 4.65
    const wkg = 6.6 - (i / Math.max(1, count - 1)) * 1.95;
    const weightKg = 68;
    const cp = Math.round(wkg * weightKg);
    field.push({
      id: `rider-${i + 1}`,
      criticalPower: cp,
      wPrimeMax: 21000,
      weightKg,
      maxSprintPower: 1150 + ((count - i) % 10) * 45,
    });
  }
  return field;
}

test('mapMetricRankToStretchTarget maps field ranks onto realistic stretch tiers Top 3/5/10/15/20/30/40', () => {
  assert.equal(mapMetricRankToStretchTarget(1, 72), 3);
  assert.equal(mapMetricRankToStretchTarget(3, 72), 3);
  assert.equal(mapMetricRankToStretchTarget(5, 72), 5);
  assert.equal(mapMetricRankToStretchTarget(10, 72), 10);
  assert.equal(mapMetricRankToStretchTarget(17, 72), 15);
  assert.equal(mapMetricRankToStretchTarget(23, 72), 20);
  assert.equal(mapMetricRankToStretchTarget(34, 72), 30);
  assert.equal(mapMetricRankToStretchTarget(48, 72), 40);
  // Clamps cleanly to smaller field sizes
  assert.equal(mapMetricRankToStretchTarget(30, 32), 30);
  assert.equal(mapMetricRankToStretchTarget(25, 25), 20);
});

test('resolveRealisticLeaderGoal uses W/kg on climbing stages (#17 -> Top 15, #34 -> Top 30)', () => {
  const field = makeField(60);
  const route = makeMountainRoute();

  const leader17 = field[16]; // 17th best W/kg
  const goal17 = resolveRealisticLeaderGoal({ route, leader: leader17, field });
  assert.equal(goal17.metricKind, 'wkg');
  assert.equal(goal17.leaderMetricRank, 17);
  assert.equal(goal17.targetRank, 15);
  assert.match(goal17.rationaleLabel, /^Top 15/);

  const leader34 = field[33]; // 34th best W/kg
  const goal34 = resolveRealisticLeaderGoal({ route, leader: leader34, field });
  assert.equal(goal34.metricKind, 'wkg');
  assert.equal(goal34.leaderMetricRank, 34);
  assert.equal(goal34.targetRank, 30);
  assert.match(goal34.rationaleLabel, /^Top 30/);
});

test('resolveRealisticLeaderGoal uses Compound Score on hilly stages and Sprint Rating on flat stages', () => {
  const hillyRoute = makeHillyRoute();
  const sprintRoute = makeSprintRoute();

  const puncheurLeader: ObjectiveRiderInput = {
    id: 'punch-leader',
    criticalPower: 410,
    wPrimeMax: 30000, // huge 5-min power -> strong compound score
    weightKg: 66,
    maxSprintPower: 1180,
  };
  const pureSprinterLeader: ObjectiveRiderInput = {
    id: 'sprint-leader',
    criticalPower: 380,
    wPrimeMax: 20000,
    weightKg: 76,
    maxSprintPower: 1750,
  };
  const field = [puncheurLeader, pureSprinterLeader, ...makeField(40)];

  const hillyGoal = resolveRealisticLeaderGoal({
    route: hillyRoute,
    leader: puncheurLeader,
    field,
  });
  assert.equal(hillyGoal.metricKind, 'compound');
  assert.ok(
    computeObjectiveCompoundScore(puncheurLeader) > computeObjectiveCompoundScore(pureSprinterLeader)
  );
  assert.equal(hillyGoal.targetRank, 3);

  const sprintGoal = resolveRealisticLeaderGoal({
    route: sprintRoute,
    leader: pureSprinterLeader,
    field,
  });
  assert.equal(sprintGoal.metricKind, 'sprint');
  assert.ok(
    computeObjectiveSprintScore(pureSprinterLeader) > computeObjectiveSprintScore(puncheurLeader)
  );
  assert.equal(sprintGoal.leaderMetricRank, 1);
  assert.equal(sprintGoal.targetRank, 3);
});

test('Climbing stage release point: >=85% leader W/kg releases halfway up climb, <85% releases at climb base', () => {
  const route = makeMountainRoute();
  const field = makeField(50);
  const leader: ObjectiveRiderInput = {
    id: 'gc-leader',
    criticalPower: 410,
    wPrimeMax: 22000,
    weightKg: 62, // 6.61 W/kg
    maxSprintPower: 1100,
  };
  const mountainDom: ObjectiveRiderInput = {
    id: 'dom-climber',
    criticalPower: 385,
    wPrimeMax: 21000,
    weightKg: 65, // 5.92 W/kg -> 89.6% of leader (>= 85%!)
    maxSprintPower: 1050,
  };
  const flatDom: ObjectiveRiderInput = {
    id: 'dom-rouleur',
    criticalPower: 365,
    wPrimeMax: 21000,
    weightKg: 74, // 4.93 W/kg -> 74.6% of leader (< 85%!)
    maxSprintPower: 1200,
  };
  const fullField = [leader, mountainDom, flatDom, ...field];

  assert.ok(
    computeObjectiveWPerKg(mountainDom) / computeObjectiveWPerKg(leader) >=
      MOUNTAIN_TRAIN_MIN_WKG_RATIO
  );
  assert.ok(
    computeObjectiveWPerKg(flatDom) / computeObjectiveWPerKg(leader) <
      MOUNTAIN_TRAIN_MIN_WKG_RATIO
  );

  const mtnPlan = resolveDomestiqueReleasePoint({
    route,
    domestique: mountainDom,
    leader,
    field: fullField,
    stageJob: 'protect-leader',
  });
  assert.equal(mtnPlan.isMountainTrainEligible, true);
  assert.equal(mtnPlan.shortLabel, 'MID-CLIMB');
  assert.ok(
    mtnPlan.releaseDistanceKm > 80,
    `expected deep mid-climb release, got ${mtnPlan.releaseDistanceKm}`
  );
  assert.match(mtnPlan.landmarkLabel, /midpoint of/i);
  assert.match(mtnPlan.reasonText, /halfway up/i);

  const basePlan = resolveDomestiqueReleasePoint({
    route,
    domestique: flatDom,
    leader,
    field: fullField,
    stageJob: 'protect-leader',
  });
  assert.equal(basePlan.isMountainTrainEligible, false);
  assert.match(basePlan.landmarkLabel, /base of/i);
  assert.ok(
    basePlan.releaseDistanceKm < mtnPlan.releaseDistanceKm,
    `non-climbing domestique (${basePlan.releaseDistanceKm}km) should release earlier than mountain-train domestique (${mtnPlan.releaseDistanceKm}km)`
  );
});

test('Hilly stage release point scales decisive hill base by Compound Score percentile', () => {
  const route = makeHillyRoute();
  const field = makeField(40);
  const strongPuncheurDom: ObjectiveRiderInput = {
    id: 'dom-punch',
    criticalPower: 405,
    wPrimeMax: 28000,
    weightKg: 67,
    maxSprintPower: 1300,
  };
  const weakDom: ObjectiveRiderInput = {
    id: 'dom-weak',
    criticalPower: 315,
    wPrimeMax: 16000,
    weightKg: 74,
    maxSprintPower: 1050,
  };
  const fullField = [strongPuncheurDom, weakDom, ...field];

  const strongPlan = resolveDomestiqueReleasePoint({
    route,
    domestique: strongPuncheurDom,
    field: fullField,
    stageJob: 'protect-leader',
  });
  const weakPlan = resolveDomestiqueReleasePoint({
    route,
    domestique: weakDom,
    field: fullField,
    stageJob: 'protect-leader',
  });

  assert.equal(strongPlan.metricKind, 'compound');
  assert.equal(weakPlan.metricKind, 'compound');
  assert.match(strongPlan.landmarkLabel, /base of/i);
  assert.match(weakPlan.landmarkLabel, /base of/i);
  assert.ok(
    strongPlan.releaseDistanceKm > weakPlan.releaseDistanceKm,
    `stronger compound-score domestique (${strongPlan.releaseDistanceKm}km) should stay on duty to a later hill than weaker domestique (${weakPlan.releaseDistanceKm}km)`
  );
});

test('Sprint stage release point: lead-out holds until 2.0 km to go; non-lead-out releases at final flat stretch', () => {
  const route = makeSprintRoute();
  const field = makeField(40);
  const dom = field[15];

  const leadOutPlan = resolveDomestiqueReleasePoint({
    route,
    domestique: dom,
    field,
    stageJob: 'lead-out',
  });
  assert.equal(leadOutPlan.metricKind, 'sprint');
  assert.equal(leadOutPlan.releaseDistanceKm, 108); // 110 - 2.0 km
  assert.match(leadOutPlan.landmarkLabel, /2\.0 km/i);

  const protectPlan = resolveDomestiqueReleasePoint({
    route,
    domestique: dom,
    field,
    stageJob: 'protect-leader',
  });
  assert.equal(protectPlan.metricKind, 'sprint');
  assert.match(protectPlan.landmarkLabel, /final flat stretch/i);
  assert.ok(
    protectPlan.releaseDistanceKm < leadOutPlan.releaseDistanceKm,
    `non-lead-out (${protectPlan.releaseDistanceKm}km) should release before 2km lead-out (${leadOutPlan.releaseDistanceKm}km)`
  );
});
