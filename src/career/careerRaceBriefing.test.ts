/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCareerDsRacePlan } from './careerRaceBriefing.ts';
import type { CourseRoute } from '../game/types.ts';

function makeRoute(overrides: Partial<CourseRoute>): CourseRoute {
  return {
    id: 'test-route',
    name: 'Test Route',
    description: 'Test description',
    totalDistanceKm: 120,
    totalAscentMeters: 600,
    maxGradient: 0.04,
    sectors: [],
    ...overrides,
  };
}

const SQUAD_DOM = [
  { id: 'leader-1', name: 'Tadej Pogacar', teamRole: 'leader' as const, teamTarget: 'gc' as const, job: 'win-stage' as const },
  { id: 'player-1', name: 'Alex Domestique', teamRole: 'domestique' as const, job: 'protect-leader' as const },
  { id: 'dom-2', name: 'Tim Wellens', teamRole: 'domestique' as const, job: 'breakaway' as const },
];

test('flat sprint domestique briefing names leader, terrain, and read-only radio orders', () => {
  const plan = buildCareerDsRacePlan({
    route: makeRoute({
      id: 'flat-sprint',
      name: 'Flat Finish',
      totalDistanceKm: 165,
      totalAscentMeters: 420,
      sectors: [
        { id: 's1', name: 'Flat', description: 'Flat road', startKm: 0, endKm: 165, avgGradient: 0.0, maxGradient: 0.01, roadType: 'tarmac' },
      ],
    }),
    eventKind: 'season',
    isStageRace: false,
    playerId: 'player-1',
    playerRole: 'domestique',
    playerJob: 'protect-leader',
    squad: SQUAD_DOM,
  });

  assert.equal(plan.archetype, 'pure-sprint');
  assert.equal(plan.archetypeLabel, 'Flat Sprint');
  assert.equal(plan.isReadOnlyOrders, true);
  assert.equal(plan.isSoloEntry, false);
  assert.match(plan.paragraph, /165 km/);
  assert.match(plan.paragraph, /420 m/);
  assert.match(plan.paragraph, /Pogacar/);
  assert.match(plan.ordersNote, /live radio/i);
});

test('cobbled classic domestique lead-out names protected sprinter', () => {
  const plan = buildCareerDsRacePlan({
    route: makeRoute({
      id: 'roubaix-test',
      name: 'Hell of the North',
      totalDistanceKm: 60,
      totalAscentMeters: 320,
      sectors: [
        { id: 's1', name: 'Tarmac', description: 'Approach', startKm: 0, endKm: 20, avgGradient: 0.001, maxGradient: 0.02, roadType: 'tarmac' },
        { id: 's2', name: 'Cobbles 1', description: 'Pave', startKm: 20, endKm: 26, avgGradient: 0.002, maxGradient: 0.03, roadType: 'cobbles' },
        { id: 's3', name: 'Tarmac 2', description: 'Transition', startKm: 26, endKm: 40, avgGradient: 0.001, maxGradient: 0.02, roadType: 'tarmac' },
        { id: 's4', name: 'Cobbles 2', description: 'Pave', startKm: 40, endKm: 48, avgGradient: 0.002, maxGradient: 0.03, roadType: 'cobbles' },
        { id: 's5', name: 'Final', description: 'Finish', startKm: 48, endKm: 60, avgGradient: 0.001, maxGradient: 0.02, roadType: 'tarmac' },
      ],
    }),
    eventKind: 'season',
    isStageRace: false,
    playerId: 'player-1',
    playerRole: 'domestique',
    playerJob: 'lead-out',
    protectedSprinterId: 'sprinter-9',
    squad: [
      { id: 'sprinter-9', name: 'Jasper Philipsen', teamRole: 'leader', teamTarget: 'sprint', job: 'win-stage' },
      { id: 'player-1', name: 'Alex Pilot', teamRole: 'domestique', job: 'lead-out' },
    ],
  });

  assert.equal(plan.archetype, 'cobbles');
  assert.equal(plan.jobShortLabel, 'Lead-Out');
  assert.match(plan.paragraph, /cobbled/i);
  assert.match(plan.paragraph, /Philipsen/);
});

test('punchy classic leader briefing updates dynamically when teammate jobs change', () => {
  const route = makeRoute({
    id: 'ardennes-test',
    name: 'Ardennes Classic',
    totalDistanceKm: 55,
    totalAscentMeters: 780,
    sectors: [
      { id: 'c1', name: 'Steep 1', description: 'Climb', startKm: 15, endKm: 17, avgGradient: 0.075, maxGradient: 0.12, roadType: 'tarmac', category: 'cat3' },
      { id: 'c2', name: 'Steep 2', description: 'Climb', startKm: 32, endKm: 34, avgGradient: 0.08, maxGradient: 0.13, roadType: 'tarmac', category: 'cat3' },
      { id: 'c3', name: 'Steep 3', description: 'Climb', startKm: 48, endKm: 50, avgGradient: 0.085, maxGradient: 0.14, roadType: 'tarmac', category: 'cat3' },
    ],
  });

  const base = buildCareerDsRacePlan({
    route,
    eventKind: 'season',
    isStageRace: false,
    playerId: 'player-1',
    playerRole: 'leader',
    playerJob: 'win-stage',
    squad: [
      { id: 'player-1', name: 'Alex Leader', teamRole: 'leader', teamTarget: 'gc', job: 'win-stage' },
      { id: 'dom-1', name: 'Sam Support', teamRole: 'domestique', job: 'protect-leader' },
      { id: 'dom-2', name: 'Ben Helper', teamRole: 'domestique', job: 'protect-leader' },
    ],
  });
  assert.equal(base.isReadOnlyOrders, false);
  assert.match(base.paragraph, /2 teammates shelter you/);
  assert.match(base.ordersNote, /adjust teammate jobs/i);

  const edited = buildCareerDsRacePlan({
    route,
    eventKind: 'season',
    isStageRace: false,
    playerId: 'player-1',
    playerRole: 'leader',
    playerJob: 'win-stage',
    squad: [
      { id: 'player-1', name: 'Alex Leader', teamRole: 'leader', teamTarget: 'gc', job: 'win-stage' },
      { id: 'dom-1', name: 'Sam Support', teamRole: 'domestique', job: 'protect-leader' },
      { id: 'dom-2', name: 'Ben Helper', teamRole: 'domestique', job: 'breakaway' },
    ],
  });
  assert.match(edited.paragraph, /1 teammate shelters you/);
  assert.match(edited.paragraph, /1 covers the breakaway/);
});

test('multi-stage high-mountain briefing includes stage number and summit finish context', () => {
  const plan = buildCareerDsRacePlan({
    route: makeRoute({
      id: 'alpe-stage',
      name: 'Mountain Finish',
      totalDistanceKm: 158,
      totalAscentMeters: 4400,
      isSummitFinish: true,
      finishKomCategory: 'hc',
      sectors: [
        { id: 'm1', name: 'Col 1', description: 'HC climb', startKm: 50, endKm: 66, avgGradient: 0.075, maxGradient: 0.11, roadType: 'tarmac', category: 'hc' },
        { id: 'm2', name: 'Col 2', description: 'Summit finish', startKm: 144, endKm: 158, avgGradient: 0.082, maxGradient: 0.12, roadType: 'tarmac', category: 'hc' },
      ],
    }),
    isStageRace: true,
    stageNumber: 3,
    totalStages: 8,
    playerId: 'player-1',
    playerRole: 'domestique',
    playerJob: 'mark-gc',
    squad: SQUAD_DOM,
  });

  assert.equal(plan.archetype, 'high-mountain-gc');
  assert.match(plan.paragraph, /Stage 3 of 8/);
  assert.match(plan.paragraph, /summit finish/i);
  assert.match(plan.paragraph, /Pogacar/);
});

test('nationals solo entry and worlds national squad briefings render cleanly', () => {
  const nationalsPlan = buildCareerDsRacePlan({
    route: makeRoute({ id: 'nat', name: 'Nationals', totalDistanceKm: 170, totalAscentMeters: 1800 }),
    eventKind: 'nationals',
    isStageRace: false,
    playerId: 'player-1',
    playerRole: 'domestique',
    playerJob: 'win-stage',
    squad: [
      { id: 'player-1', name: 'Alex Solo', teamRole: 'leader', job: 'win-stage' },
    ],
  });
  assert.equal(nationalsPlan.isSoloEntry, true);
  assert.equal(nationalsPlan.isReadOnlyOrders, false);
  assert.match(nationalsPlan.paragraph, /National Championships/i);
  assert.match(nationalsPlan.paragraph, /solo/i);
  assert.match(nationalsPlan.ordersNote, /national title/i);

  const worldsPlan = buildCareerDsRacePlan({
    route: makeRoute({ id: 'worlds', name: 'Worlds', totalDistanceKm: 265, totalAscentMeters: 3900 }),
    eventKind: 'worlds',
    isStageRace: false,
    playerId: 'player-1',
    playerRole: 'domestique',
    playerJob: 'protect-leader',
    squad: [
      { id: 'w-leader', name: 'Mathieu van der Poel', teamRole: 'leader', teamTarget: 'gc', job: 'win-stage' },
      { id: 'player-1', name: 'Alex Support', teamRole: 'domestique', job: 'protect-leader' },
    ],
  });
  assert.equal(worldsPlan.isSoloEntry, false);
  assert.equal(worldsPlan.isReadOnlyOrders, true);
  assert.match(worldsPlan.paragraph, /World Championships/i);
  assert.match(worldsPlan.paragraph, /Poel/);
});

test('non-nationals solo club squad uses generic solo note without mentioning national title', () => {
  const plan = buildCareerDsRacePlan({
    route: makeRoute({ id: 'solo-club', name: 'Club Race', totalDistanceKm: 110, totalAscentMeters: 700 }),
    eventKind: 'season',
    isStageRace: false,
    playerId: 'player-1',
    playerRole: 'leader',
    playerJob: 'win-stage',
    squad: [
      { id: 'player-1', name: 'Alex Lone', teamRole: 'leader', job: 'win-stage' },
    ],
  });
  assert.equal(plan.isSoloEntry, true);
  assert.doesNotMatch(plan.ordersNote, /national title/i);
});

test('domestique release label does not duplicate km to go and exposes expectedRank/fieldSize', () => {
  const plan = buildCareerDsRacePlan({
    route: makeRoute({ id: 'flat-dup', name: 'Flat Stage', totalDistanceKm: 43.8, totalAscentMeters: 180 }),
    eventKind: 'season',
    isStageRace: true,
    stageNumber: 1,
    totalStages: 5,
    playerId: 'player-1',
    playerRole: 'domestique',
    playerJob: 'lead-out',
    squad: [
      { id: 'leader-1', name: 'Dylan Groenewegen', teamRole: 'leader', teamTarget: 'sprint', job: 'win-stage' },
      { id: 'player-1', name: 'Rowdy Yates', teamRole: 'domestique', job: 'lead-out' },
    ],
    domestiqueReleasePlan: {
      releaseDistanceKm: 41.8,
      distanceRemainingAtReleaseKm: 2.0,
      landmarkLabel: '2.0 km to go (Lead-Out)',
      shortLabel: '2.0 km',
      reasonText: 'Deliver the sprinter into the final 2 km.',
      isMountainTrainEligible: false,
      leaderWkgRatio: null,
      fieldMetricPercentile: 0.9,
      metricKind: 'sprint',
    },
    expectedRank: 50,
    fieldSize: 72,
  });
  assert.equal(plan.releaseCheckpointSummary, '2.0 km to go (Lead-Out)');
  assert.equal(plan.expectedRank, 50);
  assert.equal(plan.fieldSize, 72);
  assert.doesNotMatch(plan.paragraph, /\(2\.0 km to go\)/);
});

test('leader briefing preserves compound surnames and names leaderGoalRiderName accurately', () => {
  const plan = buildCareerDsRacePlan({
    route: makeRoute({
      id: 'lombardia-test',
      name: 'Lombardia 2',
      totalDistanceKm: 64.6,
      totalAscentMeters: 874,
      sectors: [
        { id: 'c1', name: 'Final Climb', description: 'Climb', startKm: 60.6, endKm: 64.6, avgGradient: 0.051, maxGradient: 0.08, roadType: 'tarmac', category: 'cat3' },
      ],
    }),
    eventKind: 'season',
    isStageRace: false,
    playerId: 'pro-arnaud-de-lie',
    playerRole: 'leader',
    playerJob: 'win-stage',
    squad: [
      { id: 'pro-arnaud-de-lie', name: 'Arnaud De Lie', teamRole: 'leader', teamTarget: 'gc', job: 'win-stage' },
      { id: 'pro-lennert-van-eetvelt', name: 'Lennert Van Eetvelt', teamRole: 'secondary-leader', teamTarget: 'gc', job: 'win-stage' },
    ],
    leaderGoal: {
      targetRank: 10,
      leaderMetricRank: 8,
      fieldSize: 72,
      metricKind: 'compound',
      metricLabel: 'Compound Score',
      rationaleLabel: 'Top 10 (#8 in Compound Score)',
      archetype: 'punchy-classic',
    },
    leaderGoalRiderName: 'Arnaud De Lie',
    expectedRank: 12,
    fieldSize: 72,
  });
  assert.equal(plan.leaderGoalSummary, 'De Lie: Top 10 (#8 in Compound Score)');
  assert.match(plan.paragraph, /Co-leader Van Eetvelt/);
  assert.match(plan.paragraph, /target for De Lie: Top 10 \(#8 in Compound Score\)/);
});

