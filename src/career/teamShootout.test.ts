/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProRiderDefinition } from '../game/rosterData.ts';
import type { CourseRoute } from '../game/types.ts';
import {
  buildShootoutDebriefRows,
  buildShootoutRiderStates,
  calculateShootoutBaseXp,
  calculateShootoutPerformanceMultiplier,
  calculateShootoutReward,
  evaluateShootoutPredictions,
  formatShootoutBib,
} from './teamShootout.ts';

function makeFlatRoute(distanceKm: number): CourseRoute {
  const stepCount = 20;
  const pts = Array.from({ length: stepCount + 1 }, (_, i) => ({
    distanceKm: Number(((i / stepCount) * distanceKm).toFixed(3)),
    elevation: 100,
    gradient: 0,
  }));
  return {
    id: `flat-${distanceKm}`,
    name: `Flat Circuit ${distanceKm}km`,
    country: 'BE',
    totalDistance: distanceKm * 1000,
    totalDistanceKm: distanceKm,
    totalAscentMeters: 20,
    sectors: [{ id: 's1', name: 'Flat', startKm: 0, endKm: distanceKm, lengthMeters: distanceKm * 1000, avgGradient: 0, roadType: 'tarmac' }],
  } as unknown as CourseRoute;
}

function makeMountainRoute(distanceKm: number): CourseRoute {
  const stepCount = 20;
  const pts = Array.from({ length: stepCount + 1 }, (_, i) => ({
    distanceKm: Number(((i / stepCount) * distanceKm).toFixed(3)),
    elevation: 400 + i * 75,
    gradient: 0.065,
  }));
  return {
    id: `mtn-${distanceKm}`,
    name: `Alpine Summit ${distanceKm}km`,
    country: 'FR',
    totalDistance: distanceKm * 1000,
    totalDistanceKm: distanceKm,
    totalAscentMeters: 1500,
    isSummitFinish: true,
    sectors: [{ id: 's1', name: 'Col', startKm: 0, endKm: distanceKm, lengthMeters: distanceKm * 1000, avgGradient: 6.5, roadType: 'tarmac', category: '1' }],
  } as unknown as CourseRoute;
}

function makeSquad(): ProRiderDefinition[] {
  return [
    {
      id: 'climber-1',
      name: 'Alice Climber',
      team: 'Team Apex',
      nationality: 'FR',
      phenotype: 'Climber',
      rating: 88,
      weightKg: 58,
      heightCm: 170,
      criticalPower: 380,
      wPrimeJoules: 19000,
      maxSprintPower: 980,
      cda: 0.275,
    },
    {
      id: 'sprinter-1',
      name: 'Ben Sprinter',
      team: 'Team Apex',
      nationality: 'BE',
      phenotype: 'Sprinter',
      rating: 86,
      weightKg: 76,
      heightCm: 184,
      criticalPower: 390,
      wPrimeJoules: 24000,
      maxSprintPower: 1450,
      cda: 0.28,
    },
    {
      id: 'player-1',
      name: 'Casey Player',
      team: 'Team Apex',
      nationality: 'US',
      phenotype: 'All-Rounder',
      rating: 80,
      weightKg: 68,
      heightCm: 178,
      criticalPower: 365,
      wPrimeJoules: 21000,
      maxSprintPower: 1120,
      cda: 0.275,
    },
    {
      id: 'dom-1',
      name: 'Dana Domestique',
      team: 'Team Apex',
      nationality: 'NL',
      phenotype: 'Rouleur',
      rating: 76,
      weightKg: 72,
      heightCm: 182,
      criticalPower: 345,
      wPrimeJoules: 18500,
      maxSprintPower: 1010,
      cda: 0.285,
    },
    {
      id: 'dom-2',
      name: 'Evan Helper',
      team: 'Team Apex',
      nationality: 'ES',
      phenotype: 'Climber',
      rating: 72,
      weightKg: 66,
      heightCm: 175,
      criticalPower: 315,
      wPrimeJoules: 16000,
      maxSprintPower: 900,
      cda: 0.29,
    },
  ] as ProRiderDefinition[];
}

test('formatShootoutBib zero-pads single digits and preserves 10+', () => {
  assert.equal(formatShootoutBib(1), '01');
  assert.equal(formatShootoutBib(2), '02');
  assert.equal(formatShootoutBib(9), '09');
  assert.equal(formatShootoutBib(10), '10');
  assert.equal(formatShootoutBib(14), '14');
});

test('evaluateShootoutPredictions adapts favorite and bibs to course profile', () => {
  const squad = makeSquad();
  const flatPred = evaluateShootoutPredictions({
    squad,
    playerRiderId: 'player-1',
    route: makeFlatRoute(30),
    division: 'mens',
  });
  const mtnPred = evaluateShootoutPredictions({
    squad,
    playerRiderId: 'player-1',
    route: makeMountainRoute(30),
    division: 'mens',
  });

  assert.equal(flatPred.predictions[0].riderId, 'sprinter-1');
  assert.equal(flatPred.predictions[0].bib, 1);
  assert.equal(flatPred.predictions[0].bibLabel, '01');
  assert.equal(flatPred.predictions[1].bibLabel, '02');

  assert.equal(mtnPred.predictions[0].riderId, 'climber-1');
  assert.equal(mtnPred.predictions[0].bib, 1);
  assert.equal(mtnPred.predictions[0].bibLabel, '01');
  assert.equal(mtnPred.teamSize, 5);
});

test('calculateShootoutPerformanceMultiplier scales linearly from 75% to 125%', () => {
  // Predicted 3rd of 5:
  // 1st -> 1.25, 2nd -> 1.125, 3rd -> 1.0, 4th -> 0.875, 5th -> 0.75
  assert.equal(calculateShootoutPerformanceMultiplier({ finishRank: 1, expectedRank: 3, teamSize: 5 }), 1.25);
  assert.equal(calculateShootoutPerformanceMultiplier({ finishRank: 2, expectedRank: 3, teamSize: 5 }), 1.125);
  assert.equal(calculateShootoutPerformanceMultiplier({ finishRank: 3, expectedRank: 3, teamSize: 5 }), 1.0);
  assert.equal(calculateShootoutPerformanceMultiplier({ finishRank: 4, expectedRank: 3, teamSize: 5 }), 0.875);
  assert.equal(calculateShootoutPerformanceMultiplier({ finishRank: 5, expectedRank: 3, teamSize: 5 }), 0.75);

  // Predicted 1st finishing 1st stays 1.0; finishing last hits 0.75
  assert.equal(calculateShootoutPerformanceMultiplier({ finishRank: 1, expectedRank: 1, teamSize: 5 }), 1.0);
  assert.equal(calculateShootoutPerformanceMultiplier({ finishRank: 5, expectedRank: 1, teamSize: 5 }), 0.75);

  // Predicted last finishing last stays 1.0; finishing 1st hits 1.25
  assert.equal(calculateShootoutPerformanceMultiplier({ finishRank: 5, expectedRank: 5, teamSize: 5 }), 1.0);
  assert.equal(calculateShootoutPerformanceMultiplier({ finishRank: 1, expectedRank: 5, teamSize: 5 }), 1.25);
});

test('calculateShootoutReward applies 40/60 split, 0 fatigue, block limits, and trust bonus only when beating expectation', () => {
  const base30 = calculateShootoutBaseXp(30);
  assert.ok(calculateShootoutBaseXp(60) > base30);

  const beat = calculateShootoutReward({
    distanceKm: 30,
    finishRank: 1,
    expectedRank: 4,
    teamSize: 5,
    archetype: 'high-mountain-gc',
    sessionsAlreadyInBlock: 0,
    trainingFocus: 'criticalPower',
  });
  assert.equal(beat.performanceMultiplier, 1.25);
  assert.equal(beat.fatigueDelta, 0);
  assert.equal(beat.dsTrustDelta, 3);
  assert.equal(beat.specificXp + beat.flexXp, beat.totalXp);
  assert.equal(beat.targetStat, 'criticalPower');
  assert.ok(beat.focusBonusXp > 0);

  const missed = calculateShootoutReward({
    distanceKm: 30,
    finishRank: 5,
    expectedRank: 2,
    teamSize: 5,
    archetype: 'pure-sprint',
    sessionsAlreadyInBlock: 0,
  });
  assert.equal(missed.performanceMultiplier, 0.75);
  assert.equal(missed.dsTrustDelta, 0); // no penalty for missing
  assert.equal(missed.fatigueDelta, 0);
  assert.equal(missed.targetStat, 'maxSprintPower');

  const diminished = calculateShootoutReward({
    distanceKm: 30,
    finishRank: 1,
    expectedRank: 4,
    teamSize: 5,
    archetype: 'high-mountain-gc',
    sessionsAlreadyInBlock: 2,
  });
  assert.equal(diminished.blockMultiplier, 0.5);
  assert.equal(diminished.dsTrustDelta, 0);
});

test('buildShootoutRiderStates isolates every teammate with unique team key and predicted bib', () => {
  const squad = makeSquad();
  const evalRes = evaluateShootoutPredictions({
    squad,
    playerRiderId: 'player-1',
    route: makeFlatRoute(20),
    division: 'mens',
  });
  const riders = buildShootoutRiderStates({
    squad,
    playerRiderId: 'player-1',
    predictions: evalRes.predictions,
    division: 'mens',
  });

  assert.equal(riders.length, squad.length);
  const uniqueTeams = new Set(riders.map((r) => r.team));
  assert.equal(uniqueTeams.size, squad.length);
  for (let i = 0; i < riders.length; i++) {
    assert.equal(riders[i].bib, i + 1);
    assert.equal(riders[i].raceMode, 'rivals');
    assert.equal(riders[i].teamRole, 'leader');
  }
});

test('buildShootoutDebriefRows sorts by actual finish and calculates deltas', () => {
  const squad = makeSquad();
  const evalRes = evaluateShootoutPredictions({
    squad,
    playerRiderId: 'player-1',
    route: makeFlatRoute(20),
    division: 'mens',
  });
  const playerPred = evalRes.predictions.find((p) => p.isPlayer)!;
  const rows = buildShootoutDebriefRows({
    predictions: evalRes.predictions,
    finishers: evalRes.predictions.map((p, idx) => ({
      riderId: p.isPlayer ? 'player' : p.riderId,
      isPlayer: p.isPlayer,
      rank: p.isPlayer ? 1 : idx === 0 ? playerPred.predictedRank : idx + 1,
    })),
  });
  assert.equal(rows[0].isPlayer, true);
  assert.equal(rows[0].actualRank, 1);
  assert.equal(rows[0].delta, playerPred.predictedRank - 1);
});
