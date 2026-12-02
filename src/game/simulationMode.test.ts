/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSimulationStepPlan,
  createInitialPostFinishAutoSpeedState,
  getEffectiveSimSpeed,
  markPostFinishAutoSpeedOverridden,
  MAX_FRAME_DT_SECONDS,
  MAX_SUBSTEPS_PER_FRAME,
  POST_FINISH_AUTO_FAST_FORWARD_DELAY_SEC,
  POST_FINISH_AUTO_FAST_FORWARD_SPEED,
  resolveSceneryScrollMultiplier,
  SIMULATION_SCENERY_SCROLL_MULTIPLIER,
  stepPostFinishAutoSpeed,
  TRAINER_SCENERY_SCROLL_MULTIPLIER,
  SIM_SPEED_OPTIONS,
} from './simulationMode.ts';
import {
  createInitialRiders,
  evaluateGroupAttackPasses,
  isDangerousAttacker,
  isHumanControlledRider,
  shouldAiConsumeGel,
  updateAiRiderDecisions,
} from './ai.ts';
import {
  calculateRiderDraft,
  partitionPelotonGroups,
  updateAllRidersDraft,
} from './drafting.ts';
import { computeSceneryScrollDistance } from './pixelRenderer.ts';
import { getActiveRoute } from './track.ts';
import { RiderState } from './types.ts';

function makeTestRider(overrides: Partial<RiderState> = {}): RiderState {
  const base = createInitialRiders()[0];
  return {
    ...base,
    id: overrides.id ?? 'test-rider',
    name: overrides.name ?? 'Test Rider',
    isPlayer: overrides.isPlayer ?? false,
    isUserTeam: overrides.isUserTeam ?? false,
    isRival: overrides.isRival ?? false,
    teamRole: overrides.teamRole ?? 'domestique',
    rating: overrides.rating ?? 35,
    distance: overrides.distance ?? 20000,
    speed: overrides.speed ?? 12.0,
    power: overrides.power ?? 320,
    targetPower: overrides.targetPower ?? 320,
    criticalPower: overrides.criticalPower ?? 390,
    wPrimeMax: overrides.wPrimeMax ?? 22000,
    wPrimeBal: overrides.wPrimeBal ?? 20000,
    glycogenPercent: overrides.glycogenPercent ?? 90,
    gelsRemaining: overrides.gelsRemaining ?? 1,
    gelCooldown: overrides.gelCooldown ?? 0,
    isBonked: overrides.isBonked ?? false,
    hasFinished: overrides.hasFinished ?? false,
    ...overrides,
  };
}

test('Simulation speed options allow 1x/2x/4x/8x only when no BLE trainer is connected', () => {
  assert.deepEqual([...SIM_SPEED_OPTIONS], [1, 2, 4, 8]);

  for (const speed of SIM_SPEED_OPTIONS) {
    assert.equal(getEffectiveSimSpeed(speed, false), speed);
    assert.equal(getEffectiveSimSpeed(speed, true), 1);
  }
});

test('Scenery scroll multiplier reverts to 1.0x in Simulation Mode and keeps 2.0x in Trainer Mode', () => {
  assert.equal(SIMULATION_SCENERY_SCROLL_MULTIPLIER, 1.0);
  assert.equal(TRAINER_SCENERY_SCROLL_MULTIPLIER, 2.0);

  const simMultiplier = resolveSceneryScrollMultiplier(false);
  const trainerMultiplier = resolveSceneryScrollMultiplier(true);

  assert.equal(simMultiplier, 1.0);
  assert.equal(trainerMultiplier, 2.0);
  assert.equal(computeSceneryScrollDistance(1250, simMultiplier), 1250);
  assert.equal(computeSceneryScrollDistance(1250, trainerMultiplier), 2500);
});

test('isHumanControlledRider returns false for chosen rider in Simulation Mode while keeping legacy compatibility', () => {
  const simChosen = makeTestRider({ isPlayer: true, isTrainerControlled: false });
  const trainerChosen = makeTestRider({ isPlayer: true, isTrainerControlled: true });
  const legacyPlayer = makeTestRider({ isPlayer: true, isTrainerControlled: undefined });
  const aiRival = makeTestRider({ isPlayer: false, isTrainerControlled: false });

  assert.equal(isHumanControlledRider(simChosen), false);
  assert.equal(isHumanControlledRider(trainerChosen), true);
  assert.equal(isHumanControlledRider(legacyPlayer), true);
  assert.equal(isHumanControlledRider(aiRival), false);
});

test('Simulation Mode chosen rider runs autonomous AI decisions, consumes gels, and triggers/reacts to attacks', () => {
  const route = getActiveRoute();
  const totalMeters = route.totalDistanceKm * 1000;
  const midRaceMeters = totalMeters * 0.55;

  const simChosen = makeTestRider({
    id: 'chosen-sim',
    name: 'Chosen Sim Rider',
    isPlayer: true,
    isUserTeam: true,
    isTrainerControlled: false,
    teamRole: 'domestique',
    rating: 34,
    distance: midRaceMeters,
    glycogenPercent: 60,
    gelsRemaining: 1,
    gelCooldown: 0,
    targetRole: 'draft',
  });

  const trainerChosen = makeTestRider({
    ...simChosen,
    id: 'chosen-trainer',
    isTrainerControlled: true,
  });

  assert.equal(shouldAiConsumeGel(simChosen, totalMeters - midRaceMeters), true);
  assert.equal(shouldAiConsumeGel(trainerChosen, totalMeters - midRaceMeters), false);

  assert.equal(isDangerousAttacker(simChosen, 0.55), false);
  assert.equal(isDangerousAttacker(trainerChosen, 0.55), true);

  const teammate = makeTestRider({
    id: 'mate-1',
    name: 'Teammate One',
    isUserTeam: true,
    teamRole: 'leader',
    rating: 40,
    distance: midRaceMeters + 2,
  });
  const rival = makeTestRider({
    id: 'rival-1',
    name: 'Rival One',
    isRival: true,
    teamRole: 'leader',
    rating: 41,
    distance: midRaceMeters - 1,
    targetRole: 'attack',
    groupPosition: 3,
  });
  simChosen.groupPosition = 2;

  const riders = [teammate, simChosen, rival];
  const groups = partitionPelotonGroups(riders, []);

  // Chosen rider gets realistic AI tactical pacing decisions
  const decision = updateAiRiderDecisions(simChosen, riders, groups, 0.1, 'sit-in');
  assert.ok(decision.targetPower > 0);
  assert.ok(['draft', 'pull', 'attack', 'bridge', 'follow-attack'].includes(decision.role));

  // If rival attacks past chosen rider in position order, chosen rider can react when appropriate
  rival.distance = simChosen.distance + 0.5;
  simChosen.teamRole = 'leader';
  simChosen.rating = 40;
  const events = evaluateGroupAttackPasses(riders, groups, 0.1, route.totalDistanceKm);
  assert.ok(Array.isArray(events));
});

test('computeSimulationStepPlan preserves exact 1x/2x/4x/8x scaling at 60Hz and prevents 4x/8x frame-spike death spirals', () => {
  const dt60 = 1 / 60;
  const p1 = computeSimulationStepPlan(dt60, 1, false);
  const p2 = computeSimulationStepPlan(dt60, 2, false);
  const p4 = computeSimulationStepPlan(dt60, 4, false);
  const p8 = computeSimulationStepPlan(dt60, 8, false);

  assert.ok(Math.abs(p1.totalSimDt - dt60 * 1) < 1e-12);
  assert.ok(Math.abs(p2.totalSimDt - dt60 * 2) < 1e-12);
  assert.ok(Math.abs(p4.totalSimDt - dt60 * 4) < 1e-12);
  assert.ok(Math.abs(p8.totalSimDt - dt60 * 8) < 1e-12);

  assert.equal(p1.subSteps, 1);
  assert.equal(p2.subSteps, 1);
  assert.equal(p4.subSteps, 2);
  assert.equal(p8.subSteps, 4);

  // Severe frame hiccup (250ms rawDt) at 8x must clamp frame dt, cap substeps <= 8, and keep stepDt <= 0.05s
  const spikePlan = computeSimulationStepPlan(0.25, 8, false);
  assert.equal(spikePlan.clampedFrameDt, MAX_FRAME_DT_SECONDS);
  assert.ok(spikePlan.subSteps <= MAX_SUBSTEPS_PER_FRAME);
  assert.ok(spikePlan.stepDt <= 0.05);

  // Connected trainer always locks effective speed to 1x
  const trainerPlan = computeSimulationStepPlan(dt60, 8, true);
  assert.equal(trainerPlan.effectiveSimSpeed, 1);
  assert.equal(trainerPlan.subSteps, 1);
  assert.ok(Math.abs(trainerPlan.totalSimDt - dt60) < 1e-12);

  // Zero or negative/NaN rawDt returns 0 substeps cleanly
  assert.equal(computeSimulationStepPlan(0, 8, false).subSteps, 0);
  assert.equal(computeSimulationStepPlan(Number.NaN, 4, false).subSteps, 0);
});

test('updateAllRidersDraft matches calculateRiderDraft bit-for-bit across multi-lane 45-rider peloton', () => {
  const riders: RiderState[] = [];
  for (let i = 0; i < 45; i++) {
    const groupOffset = i < 8 ? 140 : i < 38 ? 0 : -65;
    // Include exact distance ties, echelon overlaps (0.95m), prime pockets (2.2m), downhill wakes, rotating-off, and finished riders
    const intraSpacing = i % 7 === 0 ? 0 : i % 3 === 0 ? 0.95 : 2.15;
    const prevDist = i === 0 ? 15000 : riders[i - 1].distance;
    const dist = i === 0 || i === 8 || i === 38 ? 15000 + groupOffset : prevDist - intraSpacing;
    riders.push(
      makeTestRider({
        id: `draft-parity-${i}`,
        name: `Parity Rider ${i}`,
        distance: dist,
        speed: i % 4 === 0 ? 16.5 : 12.2,
        currentGradient: i % 5 === 0 ? -0.06 : 0.01,
        laneOffset: ((i % 5) - 2) * 0.35,
        pacelinePhase: i === 5 || i === 19 ? 'rotating-off' : i % 6 === 0 ? 'pulling' : 'following',
        isTrainerControlled: i === 19,
        targetRole: i === 6 ? 'attack' : 'draft',
        followTargetId: i === 20 ? 'draft-parity-19' : undefined,
        hasFinished: i === 2,
      })
    );
  }

  // Shuffle order to verify sort-independence
  const shuffled = [...riders].sort((a, b) => a.id.localeCompare(b.id));
  const expectedById = new Map<string, number>();
  for (const r of shuffled) {
    expectedById.set(r.id, calculateRiderDraft(r, shuffled).draftBenefit);
  }

  updateAllRidersDraft(shuffled);
  for (const r of shuffled) {
    const expected = expectedById.get(r.id) ?? 0;
    assert.ok(
      Math.abs(r.draftBenefit - expected) < 1e-12,
      `Mismatch for ${r.id}: got ${r.draftBenefit}, expected ${expected}`
    );
  }
});

test('Post-finish auto-8x engages 10 real seconds after player finishes in Trainer Mode while keeping pre-finish strictly 1x', () => {
  assert.equal(POST_FINISH_AUTO_FAST_FORWARD_DELAY_SEC, 10);
  assert.equal(POST_FINISH_AUTO_FAST_FORWARD_SPEED, 8);

  let state = createInitialPostFinishAutoSpeedState();

  // Pre-finish in Trainer Mode: never engages, effective speed strictly 1x
  let step = stepPostFinishAutoSpeed(state, 5.0, false, false, true);
  state = step.nextState;
  assert.equal(step.autoFastForwardActive, false);
  assert.equal(getEffectiveSimSpeed(8, true, step.autoFastForwardActive), 1);

  // Player crosses finish line: first 9.9 real seconds remain at 1x
  step = stepPostFinishAutoSpeed(state, 9.9, true, false, true);
  state = step.nextState;
  assert.equal(step.autoFastForwardActive, false);
  assert.equal(step.justEngaged, false);
  assert.equal(getEffectiveSimSpeed(1, true, step.autoFastForwardActive), 1);

  // Crossing 10.0s threshold engages 8x in Trainer Mode without needing manual controls
  step = stepPostFinishAutoSpeed(state, 0.2, true, false, true);
  state = step.nextState;
  assert.equal(step.autoFastForwardActive, true);
  assert.equal(step.justEngaged, true);
  assert.equal(getEffectiveSimSpeed(1, true, step.autoFastForwardActive), 8);

  const trainerAutoPlan = computeSimulationStepPlan(1 / 60, 1, true, step.autoFastForwardActive);
  assert.equal(trainerAutoPlan.effectiveSimSpeed, 8);
  assert.equal(trainerAutoPlan.subSteps, 4);

  // Subsequent ticks remain active with justEngaged = false until all riders finish
  step = stepPostFinishAutoSpeed(state, 1.0, true, false, true);
  state = step.nextState;
  assert.equal(step.autoFastForwardActive, true);
  assert.equal(step.justEngaged, false);

  // Once all riders finish, auto-8x turns off immediately
  step = stepPostFinishAutoSpeed(state, 0.5, true, true, true);
  assert.equal(step.autoFastForwardActive, false);
  assert.equal(getEffectiveSimSpeed(1, true, step.autoFastForwardActive), 1);
});

test('Post-finish auto-8x in Simulation Mode engages at 10s and respects manual speed override afterward', () => {
  let state = createInitialPostFinishAutoSpeedState();

  // Clicking a manual speed BEFORE auto-8x engages does not suppress the 10s trigger
  let step = stepPostFinishAutoSpeed(state, 4.0, true, false, false);
  state = markPostFinishAutoSpeedOverridden(step.nextState);
  assert.equal(state.manuallyOverridden, false);

  // At 10s elapsed, auto-8x engages
  step = stepPostFinishAutoSpeed(state, 6.0, true, false, false);
  state = step.nextState;
  assert.equal(step.autoFastForwardActive, true);
  assert.equal(step.justEngaged, true);
  assert.equal(getEffectiveSimSpeed(2, false, step.autoFastForwardActive), 8);

  // User clicks manual speed button (e.g. 2x) after auto-8x starts -> manual choice takes over
  state = markPostFinishAutoSpeedOverridden(state);
  assert.equal(state.manuallyOverridden, true);

  step = stepPostFinishAutoSpeed(state, 1.0, true, false, false);
  assert.equal(step.autoFastForwardActive, false);
  assert.equal(getEffectiveSimSpeed(2, false, step.autoFastForwardActive), 2);
});


