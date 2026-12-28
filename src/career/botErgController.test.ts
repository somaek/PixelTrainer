/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  adjustBotErgTargetWatts,
  BOT_ERG_EASE_RATE_MAX_PER_SEC,
  BOT_ERG_LIFT_RATE_MAX_PER_SEC,
  BOT_ERG_MAX_MULTIPLIER,
  BOT_ERG_MAX_TARGET_WATTS,
  BOT_ERG_MIN_MULTIPLIER,
  BOT_ERG_MIN_TARGET_WATTS,
  BOT_ERG_TARGET_STEP_WATTS,
  BOT_ERG_WAIT_UP_SCALE,
  clampManualErgWatts,
  createBotErgState,
  cycleTrainingControlMode,
  getAllowedTrainingControlModes,
  getBotErgHudSnapshot,
  getDefaultBotErgTargetWatts,
  MANUAL_ERG_DEFAULT_WATTS,
  MANUAL_ERG_MAX_WATTS,
  MANUAL_ERG_MIN_WATTS,
  setBotErgEnabled,
  setBotErgTargetWatts,
  stepBotErgController,
  supportsBotErgForTrainingType,
  type BotErgState,
  type BotErgTickInput,
} from './botErgController.ts';
import {
  createTrainingTrackerState,
  finalizeTrainingSession,
  getTrainingHudSnapshot,
  stepTrainingTracker,
} from './trainingDisciplineTracker.ts';
import { updateAiRiderDecisions } from '../game/ai.ts';
import { computeRealistic3DDraft, partitionPelotonGroups } from '../game/drafting.ts';
import { stepPhysics } from '../game/physics.ts';
import {
  BOT_ERG_AI_PACER_W_PRIME_FLOOR_RATIO,
  resolveBotErgAiPacerWPrime,
  updateWPrimeBalance,
} from '../game/physiology.ts';
import { CourseSpline3D } from '../game/render3d/courseSpline3d.ts';
import { PackPositioning3D } from '../game/render3d/packPositioning3d.ts';
import type { CourseRoute, RiderState } from '../game/types.ts';

const CP = 300;

function advanceBotErg(
  initial: BotErgState,
  input: BotErgTickInput,
  totalSeconds: number,
  dt = 0.25
): BotErgState {
  let state = initial;
  const steps = Math.round(totalSeconds / dt);
  for (let i = 0; i < steps; i++) {
    state = stepBotErgController(state, input, dt);
  }
  return state;
}

function fmtTrace(label: string, s: BotErgState): string {
  return `[Bot ERG | ${label}] rolling5s=${(s.rolling5sPctCp * 100).toFixed(1)}% (${Math.round(s.rolling5sWatts)}W) | status=${s.status} | mult=${s.botPaceMultiplier.toFixed(3)}x | waitUpScale=${s.waitUpScale.toFixed(2)} | botBasePctCp=${(s.recommendedBotBasePctCp * 100).toFixed(1)}%`;
}

test('deadband stability: 60s at 65% CP in draft holds botPaceMultiplier === 1.0 and status locked', () => {
  let state = createBotErgState({ referenceCpWatts: CP, enabled: true });
  state = advanceBotErg(
    state,
    {
      rawWatts: Math.round(CP * 0.65),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: true,
    },
    60,
    0.25
  );

  console.log(`\n${fmtTrace('Deadband 60s @ 65%', state)}`);
  assert.equal(state.botPaceMultiplier, 1.0);
  assert.equal(state.status, 'locked');
  assert.equal(state.cueText, null);
  assert.equal(state.waitUpScale, 1.0);
  assert.equal(state.recommendedBotBasePctCp, 0.65);
});

test('smooth lifting & easing: 50% CP lifts toward <=1.25 and 82% CP eases toward >=0.65 with calmer bounded slew', () => {
  // Lifting (20s preview + 45s sustained)
  let liftState = createBotErgState({ referenceCpWatts: CP, enabled: true });
  let maxLiftStep = 0;
  for (let i = 0; i < 80; i++) {
    const prev = liftState.botPaceMultiplier;
    liftState = stepBotErgController(
      liftState,
      {
        rawWatts: Math.round(CP * 0.50),
        gapAheadOfPackMeters: 0,
        gapBehindPackMeters: 0,
        isOnFront: false,
        isDrafting: true,
      },
      0.25
    );
    maxLiftStep = Math.max(maxLiftStep, Math.abs(liftState.botPaceMultiplier - prev));
  }
  console.log(fmtTrace('Lifting 20s @ 50%', liftState));
  assert.equal(liftState.status, 'lifting');
  assert.ok(liftState.botPaceMultiplier > 1.12 && liftState.botPaceMultiplier <= BOT_ERG_MAX_MULTIPLIER);
  assert.ok(
    maxLiftStep <= BOT_ERG_LIFT_RATE_MAX_PER_SEC * 0.25 + 1e-6,
    `lift single-tick slew exceeded cap: ${maxLiftStep}`
  );

  const lift45 = advanceBotErg(
    liftState,
    {
      rawWatts: Math.round(CP * 0.50),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: true,
    },
    25,
    0.25
  );
  console.log(fmtTrace('Lifting 45s @ 50%', lift45));
  assert.equal(lift45.botPaceMultiplier, BOT_ERG_MAX_MULTIPLIER);

  // Easing (20s preview + 45s sustained)
  let easeState = createBotErgState({ referenceCpWatts: CP, enabled: true });
  let maxEaseStep = 0;
  for (let i = 0; i < 80; i++) {
    const prev = easeState.botPaceMultiplier;
    easeState = stepBotErgController(
      easeState,
      {
        rawWatts: Math.round(CP * 0.82),
        gapAheadOfPackMeters: 0,
        gapBehindPackMeters: 0,
        isOnFront: false,
        isDrafting: true,
      },
      0.25
    );
    maxEaseStep = Math.max(maxEaseStep, Math.abs(easeState.botPaceMultiplier - prev));
  }
  console.log(fmtTrace('Easing 20s @ 82%', easeState));
  assert.equal(easeState.status, 'easing');
  assert.ok(easeState.botPaceMultiplier < 0.88 && easeState.botPaceMultiplier >= BOT_ERG_MIN_MULTIPLIER);
  assert.ok(
    maxEaseStep <= BOT_ERG_EASE_RATE_MAX_PER_SEC * 0.25 + 1e-6,
    `ease single-tick slew exceeded cap: ${maxEaseStep}`
  );

  const ease45 = advanceBotErg(
    easeState,
    {
      rawWatts: Math.round(CP * 0.82),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: true,
    },
    25,
    0.25
  );
  console.log(fmtTrace('Easing 45s @ 82%', ease45));
  assert.equal(ease45.botPaceMultiplier, BOT_ERG_MIN_MULTIPLIER);
});

test('5-second rolling filter + 1.5s confirm buffers a brief 1s spike to 120% CP (keeps >= 0.98x)', () => {
  let state = createBotErgState({ referenceCpWatts: CP, enabled: true });
  const baseIn: BotErgTickInput = {
    rawWatts: Math.round(CP * 0.65),
    gapAheadOfPackMeters: 0,
    gapBehindPackMeters: 0,
    isOnFront: false,
    isDrafting: true,
  };
  state = advanceBotErg(state, baseIn, 10, 0.25);
  state = advanceBotErg(state, { ...baseIn, rawWatts: Math.round(CP * 1.20) }, 1, 0.25);
  let minMult = state.botPaceMultiplier;
  for (let i = 0; i < 20; i++) {
    state = stepBotErgController(state, baseIn, 0.25);
    minMult = Math.min(minMult, state.botPaceMultiplier);
  }

  console.log(fmtTrace('Spike 1s@120% + 5s@65%', state));
  assert.ok(
    minMult >= 0.98,
    `expected spike buffered >= 0.98x, dipped to ${minMult.toFixed(4)}x`
  );
  assert.equal(state.status, 'locked');
});

test('guardrails: coasting hold, off-front surge, front pull pause, wait-up assist, and FTMS ERG suppression', () => {
  // 1. Bottle / Coasting hold
  let coastState = createBotErgState({ referenceCpWatts: CP, enabled: true });
  coastState = advanceBotErg(
    coastState,
    {
      rawWatts: Math.round(CP * 0.65),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: true,
    },
    5,
    0.25
  );
  coastState = advanceBotErg(
    coastState,
    {
      rawWatts: 10,
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: true,
    },
    8,
    0.25
  );
  console.log(fmtTrace('Coast Hold 8s @ 10W', coastState));
  assert.equal(coastState.status, 'coasting_hold');
  assert.equal(coastState.botPaceMultiplier, 1.0);

  // 2. Off-the-front surge gate
  let surgeState = createBotErgState({ referenceCpWatts: CP, enabled: true });
  surgeState = advanceBotErg(
    surgeState,
    {
      rawWatts: Math.round(CP * 0.85),
      gapAheadOfPackMeters: 5.0,
      gapBehindPackMeters: 0,
      isOnFront: true,
      isDrafting: false,
    },
    6,
    0.25
  );
  console.log(fmtTrace('Off-Front Surge +5m @ 85%', surgeState));
  assert.equal(surgeState.status, 'off_front_surge');
  assert.equal(surgeState.botPaceMultiplier, 1.0);
  assert.equal(surgeState.cueText, 'Easy — drop back into the pack!');

  // 3. Voluntary front pull pause
  let pullState = createBotErgState({ referenceCpWatts: CP, enabled: true });
  pullState = advanceBotErg(
    pullState,
    {
      rawWatts: Math.round(CP * 0.68),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: true,
      isDrafting: false,
    },
    10,
    0.25
  );
  console.log(fmtTrace('Front Pull 10s @ 68%', pullState));
  assert.equal(pullState.status, 'front_pull');
  assert.equal(pullState.botPaceMultiplier, 1.0);

  // 4. Dropped wait-up assist & recovery release
  let waitState = createBotErgState({ referenceCpWatts: CP, enabled: true });
  waitState = advanceBotErg(
    waitState,
    {
      rawWatts: Math.round(CP * 0.60),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 6.0,
      isOnFront: false,
      isDrafting: false,
    },
    5,
    0.25
  );
  console.log(fmtTrace('Wait-Up -6m @ 60%', waitState));
  assert.equal(waitState.status, 'wait_up');
  assert.equal(waitState.waitUpActive, true);
  assert.equal(waitState.waitUpScale, BOT_ERG_WAIT_UP_SCALE);
  assert.equal(waitState.botPaceMultiplier, 1.0);

  waitState = advanceBotErg(
    waitState,
    {
      rawWatts: Math.round(CP * 0.65),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 1.5,
      isOnFront: false,
      isDrafting: true,
    },
    2,
    0.25
  );
  assert.equal(waitState.waitUpActive, false);
  assert.equal(waitState.waitUpScale, 1.0);
  assert.equal(waitState.status, 'locked');

  // 5. FTMS ERG suppression
  const suppressed = stepBotErgController(
    waitState,
    {
      rawWatts: Math.round(CP * 0.50),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: true,
      ftmsErgActive: true,
    },
    1.0
  );
  assert.equal(suppressed.status, 'disabled');
  assert.equal(suppressed.botPaceMultiplier, 1.0);

  // 6. Toggle off & back on via HUD helper
  const toggledOff = setBotErgEnabled(waitState, false);
  assert.equal(getBotErgHudSnapshot(toggledOff).enabled, false);
  assert.equal(getBotErgHudSnapshot(toggledOff).status, 'disabled');
  const toggledOn = setBotErgEnabled(toggledOff, true);
  assert.equal(getBotErgHudSnapshot(toggledOn).enabled, true);
  assert.equal(getBotErgHudSnapshot(toggledOn).status, 'locked');
});

test('bot_erg goalMode tracks wheel_discipline, pack_flow, and zone_lock into finalizeTrainingSession', () => {
  let tracker = createTrainingTrackerState({
    type: 'z2_group',
    referenceCpWatts: CP,
    targetDurationSec: 900,
    goalMode: 'bot_erg',
  });

  // 60s warmup + 620s steady Z2 riding smoothly inside pack draft
  for (let s = 0; s < 680; s++) {
    tracker = stepTrainingTracker(
      tracker,
      {
        powerWatts: Math.round(CP * 0.65),
        isOnFront: false,
        isDrafting: true,
        draftEfficiency: 0.88,
        gapToGroupMeters: 1.8,
      },
      1.0
    );
  }

  const snap = getTrainingHudSnapshot(tracker);
  assert.deepEqual(
    snap.goals.map((g) => g.id),
    ['wheel_discipline', 'pack_flow', 'zone_lock']
  );
  assert.equal(snap.goals[0].completed, true);
  assert.equal(snap.goals[1].completed, true);
  assert.equal(snap.goals[2].completed, true);

  const finalized = finalizeTrainingSession(tracker, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
  });
  assert.equal(finalized.eligibleForRewards, true);
  assert.equal(finalized.metrics.pacelineGoalsHit, 3);
  assert.deepEqual(finalized.completedGoals, ['wheel_discipline', 'pack_flow', 'zone_lock']);
  assert.ok(finalized.reward.totalXp > 0);
  assert.ok(finalized.reward.fatigueDelta < 0);
});

test('Bot ERG 6-rider Z2 pack avoids Flying V wedge, clears escort locks, staggers depth, and rotates front captains', () => {
  const straightCourse: CourseRoute = {
    id: 'bot-erg-flat',
    name: 'Bot ERG Flat Test',
    description: 'Flat straight training road for Bot ERG pack verification',
    totalDistanceKm: 50,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 'flat-straight',
        name: 'Flat Straight',
        description: 'Flat straight training road',
        startKm: 0,
        endKm: 50,
        avgGradient: 0,
        maxGradient: 0,
        roadType: 'tarmac',
      },
    ],
  };
  const spline = new CourseSpline3D(straightCourse);
  const positioning = new PackPositioning3D();

  const makePackRider = (
    id: string,
    isPlayer: boolean,
    idx: number,
    overrides: Partial<RiderState> = {}
  ): RiderState => ({
    id,
    name: isPlayer ? 'Player' : `Teammate ${idx}`,
    bib: idx + 1,
    isPlayer,
    archetype: 'all-rounder',
    distance: 2000 - idx * 0.6,
    speed: 10.6,
    power: 220,
    targetPower: 220,
    criticalPower: 300,
    wPrimeMax: 20000,
    wPrimeBal: 20000,
    weightKg: 70 + (idx % 3) * 1.5,
    bikeWeightKg: 7.5,
    cdaBase: 0.30,
    draftBenefit: 0,
    posture: 'hoods',
    targetRole: isPlayer ? 'draft' : 'pull',
    currentGradient: 0,
    isBonked: false,
    hasFinished: false,
    finishTime: null,
    team: 'My Team',
    teamRole: isPlayer ? 'leader' : 'domestique',
    raceMode: 'group-ride',
    botErgRacePackMode: true,
    botErgTargetPctCp: isPlayer ? undefined : 0.65,
    // Intentionally inject stale escortLaneTargetM on bots to prove Bot ERG clears/ignores them
    escortLaneTargetM: isPlayer ? undefined : idx % 2 === 0 ? -2.4 : 2.4,
    lane3dM: ((idx % 5) - 2) * 0.33,
    ...overrides,
  } as RiderState);

  const riders: RiderState[] = [
    makePackRider('player', true, 2),
    makePackRider('ai-1', false, 0),
    makePackRider('ai-2', false, 1),
    makePackRider('ai-3', false, 3),
    makePackRider('ai-4', false, 4),
    makePackRider('ai-5', false, 5),
  ];

  const dt = 0.1;
  let botErgState = createBotErgState({ referenceCpWatts: CP, enabled: true });

  let steadyMinLane = Infinity;
  let steadyMaxLane = -Infinity;
  let steadyAiMinLane = Infinity;
  let steadyAiMaxLane = -Infinity;
  let steadyMinSpread = Infinity;
  let steadyMaxSpread = 0;
  let steadySpreadSum = 0;
  let steadyPlayerDraftSum = 0;
  let steadySamples = 0;
  let captainsAt25s: string[] = [];
  let captainsAt75s: string[] = [];

  for (let step = 0; step < 1100; step++) {
    const tSec = step * dt;
    const groups = partitionPelotonGroups(riders);
    computeRealistic3DDraft(riders, { instant: false, dtSeconds: dt });

    const player = riders[0];
    const aiRiders = riders.slice(1);
    const aiFrontDist = Math.max(...aiRiders.map((r) => r.distance));
    const aiBackDist = Math.min(...aiRiders.map((r) => r.distance));

    // Player holds steady Z2 (~65% CP) with gentle natural modulation to stay inside the group draft
    const playerDepth = aiFrontDist - player.distance;
    const playerWatts = Math.round(
      CP * (playerDepth > 3.8 ? 0.69 : playerDepth < 1.8 ? 0.61 : 0.65)
    );
    player.targetPower = playerWatts;
    player.power = playerWatts;
    player.escortLaneTargetM = undefined;

    botErgState = stepBotErgController(
      botErgState,
      {
        rawWatts: playerWatts,
        gapAheadOfPackMeters: Math.max(0, player.distance - aiFrontDist),
        gapBehindPackMeters: Math.max(0, aiBackDist - player.distance),
        isOnFront: player.distance >= aiFrontDist - 0.5,
        isDrafting: (player.draftBenefit || 0) >= 0.15,
      },
      dt
    );

    for (const bot of aiRiders) {
      bot.botErgTargetPctCp = botErgState.recommendedBotBasePctCp;
      const decision = updateAiRiderDecisions(bot, riders, groups, dt);
      bot.targetPower = decision.targetPower;
      bot.power = decision.targetPower;
      bot.posture = decision.posture;
      bot.targetRole = decision.role;
    }

    for (const r of riders) {
      const next = stepPhysics({
        speedMps: r.speed,
        powerWatts: r.power,
        totalMassKg: (r.weightKg || 70) + (r.bikeWeightKg || 7.5),
        gradient: 0,
        cdaBase: r.cdaBase || 0.30,
        draftReduction: r.draftBenefit || 0,
        posture: r.posture,
        dtSeconds: dt,
      });
      r.distance += next.distanceTraveledMeters;
      r.speed = next.nextSpeedMps;
      r.lastAccelMps2 = next.acceleration;
    }

    positioning.update(riders, spline, dt, 50000, false);

    // Every tick: no leftover escort lane lock may survive in Bot ERG mode
    for (const r of riders) {
      assert.equal(r.escortLaneTargetM, undefined);
      const spatial = positioning.getRiderSpatialState(r.id);
      assert.equal(spatial?.escortLaneTargetM, null);
    }

    if (step === 250) {
      captainsAt25s = aiRiders
        .filter((r) => r.targetRole === 'pull')
        .map((r) => r.id)
        .sort();
    }
    if (step === 750) {
      captainsAt75s = aiRiders
        .filter((r) => r.targetRole === 'pull')
        .map((r) => r.id)
        .sort();
    }

    // Measure steady-state formation metrics after initial 20s settle (t = 20s..110s)
    if (tSec >= 20) {
      let minL = Infinity;
      let maxL = -Infinity;
      let aiMinL = Infinity;
      let aiMaxL = -Infinity;
      let frontD = -Infinity;
      let backD = Infinity;
      for (const r of riders) {
        const lane = r.lane3dM ?? 0;
        if (lane < minL) minL = lane;
        if (lane > maxL) maxL = lane;
        if (!r.isPlayer) {
          if (lane < aiMinL) aiMinL = lane;
          if (lane > aiMaxL) aiMaxL = lane;
        }
        if (r.distance > frontD) frontD = r.distance;
        if (r.distance < backD) backD = r.distance;
      }
      const spread = frontD - backD;
      steadyMinLane = Math.min(steadyMinLane, minL);
      steadyMaxLane = Math.max(steadyMaxLane, maxL);
      steadyAiMinLane = Math.min(steadyAiMinLane, aiMinL);
      steadyAiMaxLane = Math.max(steadyAiMaxLane, aiMaxL);
      steadyMinSpread = Math.min(steadyMinSpread, spread);
      steadyMaxSpread = Math.max(steadyMaxSpread, spread);
      steadySpreadSum += spread;
      steadyPlayerDraftSum += player.draftBenefit || 0;
      steadySamples++;
    }
  }

  const avgSpread = steadySpreadSum / Math.max(1, steadySamples);
  const avgPlayerDraft = steadyPlayerDraftSum / Math.max(1, steadySamples);

  console.log(
    `[BotERG 6-Rider Steady Z2] lane=${steadyMinLane.toFixed(2)}..${steadyMaxLane.toFixed(2)}m ` +
      `(AI=${steadyAiMinLane.toFixed(2)}..${steadyAiMaxLane.toFixed(2)}m), ` +
      `longSpread=${steadyMinSpread.toFixed(2)}..${steadyMaxSpread.toFixed(2)}m (avg=${avgSpread.toFixed(2)}m), ` +
      `playerAvgDraft=${(avgPlayerDraft * 100).toFixed(1)}%, ` +
      `captains@25s=[${captainsAt25s.join(',')}], captains@75s=[${captainsAt75s.join(',')}]`
  );

  // 1. Compact 2-to-3-wide lateral corridor (no Flying V fan-out to ±3.15m road edges)
  assert.ok(
    steadyAiMinLane >= -1.55 && steadyAiMaxLane <= 1.60,
    `AI lateral corridor exceeded compact bounds: ${steadyAiMinLane.toFixed(2)}..${steadyAiMaxLane.toFixed(2)}m`
  );
  assert.ok(
    steadyMaxLane - steadyMinLane <= 2.95,
    `Total 6-rider lateral span too wide: ${(steadyMaxLane - steadyMinLane).toFixed(2)}m`
  );

  // 2. Natural staggered longitudinal depth (2 captains front + mid/tail drafting ~2.2..5.5m behind)
  assert.ok(
    avgSpread >= 3.2 && avgSpread <= 6.5,
    `Expected natural staggered pack depth (~3.2..6.5m), got avg=${avgSpread.toFixed(2)}m`
  );

  // 3. Smooth ~45s front road-captain rotation
  assert.equal(captainsAt25s.length, 2, 'Expected 2 front road captains at t=25s');
  assert.equal(captainsAt75s.length, 2, 'Expected 2 front road captains at t=75s');
  assert.notDeepEqual(
    captainsAt25s,
    captainsAt75s,
    'Expected front road captains to rotate after ~45s'
  );

  // 4. Aero draft reduction is disabled (0%) in Bot ERG mode for 1:1 wattage parity
  assert.equal(
    avgPlayerDraft,
    0,
    `Expected 0% draft in Bot ERG mode, got ${(avgPlayerDraft * 100).toFixed(1)}%`
  );
});

test('training control modes: allowed modes, E-key cycling, and manual ERG clamping', () => {
  assert.equal(supportsBotErgForTrainingType('z2_group'), true);
  assert.equal(supportsBotErgForTrainingType('recon'), true);
  assert.equal(supportsBotErgForTrainingType('intervals_threshold'), true);
  assert.equal(supportsBotErgForTrainingType('intervals_vo2'), true);
  assert.equal(supportsBotErgForTrainingType('intervals_sprint'), true);
  assert.equal(supportsBotErgForTrainingType('chaingang'), false);

  assert.deepEqual(getAllowedTrainingControlModes('chaingang'), ['terrain', 'erg']);
  assert.deepEqual(getAllowedTrainingControlModes('z2_group'), ['terrain', 'erg', 'bot_erg']);
  assert.deepEqual(getAllowedTrainingControlModes('recon'), ['bot_erg']);
  assert.deepEqual(getAllowedTrainingControlModes('intervals_threshold'), ['terrain', 'erg', 'bot_erg']);

  // Chaingang cycles terrain <-> erg only
  assert.equal(cycleTrainingControlMode('terrain', 'chaingang'), 'erg');
  assert.equal(cycleTrainingControlMode('erg', 'chaingang'), 'terrain');

  // Recon is strictly locked to bot_erg
  assert.equal(cycleTrainingControlMode('terrain', 'recon'), 'bot_erg');
  assert.equal(cycleTrainingControlMode('erg', 'recon'), 'bot_erg');
  assert.equal(cycleTrainingControlMode('bot_erg', 'recon'), 'bot_erg');

  // Z2 / Workout cycle terrain -> erg -> bot_erg -> terrain
  assert.equal(cycleTrainingControlMode('terrain', 'z2_group'), 'erg');
  assert.equal(cycleTrainingControlMode('erg', 'z2_group'), 'bot_erg');
  assert.equal(cycleTrainingControlMode('bot_erg', 'z2_group'), 'terrain');

  // Manual ERG defaults and bounds
  assert.equal(MANUAL_ERG_DEFAULT_WATTS, 150);
  assert.equal(clampManualErgWatts(150), 150);
  assert.equal(clampManualErgWatts(10), MANUAL_ERG_MIN_WATTS);
  assert.equal(clampManualErgWatts(5000), MANUAL_ERG_MAX_WATTS);
});

test('Bot ERG default targets and dynamic ±5W target wattage adjustments with scaled deadband', () => {
  // Default starting targets: Z2 = 65% CP rounded to 5W, Recon = 70% CP rounded to 5W, Workout = active step
  assert.equal(getDefaultBotErgTargetWatts({ type: 'z2_group', referenceCpWatts: 300 }), 195);
  assert.equal(getDefaultBotErgTargetWatts({ type: 'recon', referenceCpWatts: 300 }), 210);
  assert.equal(
    getDefaultBotErgTargetWatts({
      type: 'intervals_threshold',
      referenceCpWatts: 300,
      workoutTargetWatts: 285,
    }),
    285
  );
  assert.equal(
    getDefaultBotErgTargetWatts({
      type: 'intervals_vo2',
      referenceCpWatts: 300,
      workoutTargetWatts: 340,
    }),
    340
  );

  // Create Bot ERG state at 280W threshold target and verify dynamic deadband & ±5W steps
  let state = createBotErgState({ referenceCpWatts: 300, enabled: true, targetWatts: 280 });
  assert.equal(state.targetWatts, 280);
  assert.ok(Math.abs(state.targetPctCp - 280 / 300) < 1e-6);
  const initialRecommended = state.recommendedBotBasePctCp;

  // Steady riding at 280W should stay locked at 1.00x
  state = advanceBotErg(
    state,
    {
      rawWatts: 280,
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: true,
    },
    15,
    0.25
  );
  assert.equal(state.status, 'locked');
  assert.equal(state.botPaceMultiplier, 1.0);

  // Adjusting target up by +5W increases targetWatts and recommendedBotBasePctCp immediately
  state = adjustBotErgTargetWatts(state, BOT_ERG_TARGET_STEP_WATTS);
  assert.equal(state.targetWatts, 285);
  assert.ok(state.recommendedBotBasePctCp > initialRecommended);

  // Adjusting down by -10W drops to 275W
  state = adjustBotErgTargetWatts(state, -10);
  assert.equal(state.targetWatts, 275);
  assert.equal(getBotErgHudSnapshot(state).targetWatts, 275);

  // Riding clearly below custom 275W target (e.g., 210W) lifts the bots so the player rises toward 275W
  const lifted = advanceBotErg(
    state,
    {
      rawWatts: 210,
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: true,
    },
    12,
    0.25
  );
  assert.equal(lifted.status, 'lifting');
  assert.ok(lifted.botPaceMultiplier > 1.05);

  // Riding clearly above custom 275W target (e.g., 340W) eases the bots so the player drops toward 275W
  const eased = advanceBotErg(
    state,
    {
      rawWatts: 340,
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: true,
    },
    12,
    0.25
  );
  assert.equal(eased.status, 'easing');
  assert.ok(eased.botPaceMultiplier < 0.95);

  // Clamping boundaries
  assert.equal(setBotErgTargetWatts(state, 10).targetWatts, BOT_ERG_MIN_TARGET_WATTS);
  assert.equal(setBotErgTargetWatts(state, 9999).targetWatts, BOT_ERG_MAX_TARGET_WATTS);
  assert.equal(
    createBotErgState({ referenceCpWatts: 300, enabled: true, targetWatts: 300 }).recommendedBotBasePctCp,
    1.0
  );
});

test('Bot ERG forces 0 aero drag reduction (1:1 wattage parity) while regular races retain draft', () => {
  const makePair = (botErgRacePackMode: boolean): RiderState[] => [
    {
      id: 'lead',
      name: 'Lead',
      bib: 1,
      isPlayer: false,
      archetype: 'all-rounder',
      distance: 1002.4,
      dist3dM: 1002.4,
      lane3dM: 0,
      speed: 11.0,
      power: 250,
      targetPower: 250,
      criticalPower: 300,
      wPrimeMax: 20000,
      wPrimeBal: 20000,
      weightKg: 70,
      bikeWeightKg: 7.5,
      cdaBase: 0.30,
      draftBenefit: 0.35, // stale pre-existing draft must be cleared to 0 in Bot ERG
      posture: 'hoods',
      targetRole: 'pull',
      currentGradient: 0,
      isBonked: false,
      hasFinished: false,
      finishTime: null,
      raceMode: botErgRacePackMode ? 'group-ride' : 'team',
      botErgRacePackMode,
    } as unknown as RiderState,
    {
      id: 'follow',
      name: 'Player',
      bib: 2,
      isPlayer: true,
      archetype: 'all-rounder',
      distance: 1000.0,
      dist3dM: 1000.0,
      lane3dM: 0,
      speed: 11.0,
      power: 250,
      targetPower: 250,
      criticalPower: 300,
      wPrimeMax: 20000,
      wPrimeBal: 20000,
      weightKg: 70,
      bikeWeightKg: 7.5,
      cdaBase: 0.30,
      draftBenefit: 0.35,
      posture: 'hoods',
      targetRole: 'draft',
      currentGradient: 0,
      isBonked: false,
      hasFinished: false,
      finishTime: null,
      raceMode: botErgRacePackMode ? 'group-ride' : 'team',
      botErgRacePackMode,
    } as unknown as RiderState,
  ];

  const botErgRiders = makePair(true);
  computeRealistic3DDraft(botErgRiders, { instant: true });
  assert.equal(botErgRiders[0].draftBenefit, 0);
  assert.equal(botErgRiders[1].draftBenefit, 0);

  const leadStep = stepPhysics({
    speedMps: 11.0,
    powerWatts: 250,
    totalMassKg: 77.5,
    gradient: 0,
    cdaBase: 0.30,
    draftReduction: botErgRiders[0].draftBenefit,
    posture: 'hoods',
    dtSeconds: 0.1,
  });
  const followStep = stepPhysics({
    speedMps: 11.0,
    powerWatts: 250,
    totalMassKg: 77.5,
    gradient: 0,
    cdaBase: 0.30,
    draftReduction: botErgRiders[1].draftBenefit,
    posture: 'hoods',
    dtSeconds: 0.1,
  });
  assert.equal(leadStep.nextSpeedMps, followStep.nextSpeedMps);
  assert.equal(leadStep.acceleration, followStep.acceleration);

  // Regular race mode must remain untouched with realistic positive draft
  const raceRiders = makePair(false);
  computeRealistic3DDraft(raceRiders, { instant: true });
  assert.ok(raceRiders[1].draftBenefit >= 0.25, `Expected race draft >= 25%, got ${raceRiders[1].draftBenefit}`);
});

test('Bot ERG AI teammates keep W\' >= 35% and never bonk at sustained 110% CP while player drains normally', () => {
  const cpWatts = 300;
  const wPrimeMax = 20000;
  const paceWatts = Math.round(cpWatts * 1.10); // 330W (30W/s excess over CP)
  const dt = 1.0;

  let aiWPrime = wPrimeMax;
  let aiBonked = false;
  let playerWPrime = wPrimeMax;
  let playerBonked = false;

  // 800s @ 110% CP burns 24,000J (> 20,000J wPrimeMax)
  for (let s = 0; s < 800; s++) {
    const aiRaw = updateWPrimeBalance({
      currentWPrime: aiWPrime,
      wPrimeMax,
      criticalPower: cpWatts,
      powerWatts: paceWatts,
      dtSeconds: dt,
      glycogenPercent: 100,
    });
    const aiGuard = resolveBotErgAiPacerWPrime({
      isPlayer: false,
      botErgRacePackMode: true,
      wPrimeMax,
      nextWPrime: aiRaw.newWPrime,
      isDepleted: aiRaw.isDepleted,
    });
    aiWPrime = aiGuard.wPrimeBal;
    if (!aiGuard.suppressBonk && aiGuard.isDepleted) aiBonked = true;

    const pRaw = updateWPrimeBalance({
      currentWPrime: playerWPrime,
      wPrimeMax,
      criticalPower: cpWatts,
      powerWatts: paceWatts,
      dtSeconds: dt,
      glycogenPercent: 100,
    });
    const pGuard = resolveBotErgAiPacerWPrime({
      isPlayer: true,
      botErgRacePackMode: true,
      wPrimeMax,
      nextWPrime: pRaw.newWPrime,
      isDepleted: pRaw.isDepleted,
    });
    playerWPrime = pGuard.wPrimeBal;
    if (!pGuard.suppressBonk && pGuard.isDepleted) playerBonked = true;
  }

  assert.equal(aiWPrime, wPrimeMax * BOT_ERG_AI_PACER_W_PRIME_FLOOR_RATIO);
  assert.equal(aiBonked, false);
  assert.equal(playerWPrime, 0);
  assert.equal(playerBonked, true);

  // Regular race AI rider (botErgRacePackMode: false) still drains & bonks normally
  const raceAiGuard = resolveBotErgAiPacerWPrime({
    isPlayer: false,
    botErgRacePackMode: false,
    wPrimeMax,
    nextWPrime: 0,
    isDepleted: true,
  });
  assert.equal(raceAiGuard.wPrimeBal, 0);
  assert.equal(raceAiGuard.isDepleted, true);
  assert.equal(raceAiGuard.suppressBonk, false);
});

test('tighter inner Bot ERG band lifts riders riding 5–7% below Sweet Spot (88%) and Tempo (70%) while leaving ±6% scoring band unchanged', () => {
  // Sweet Spot 88% CP = 264W on 300W CP -> riding at 82% (246W) previously sat inside ±7% and never lifted
  let ssState = createBotErgState({
    referenceCpWatts: CP,
    enabled: true,
    targetWatts: Math.round(CP * 0.88),
  });
  ssState = advanceBotErg(
    ssState,
    {
      rawWatts: Math.round(CP * 0.82),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: false,
    },
    12,
    0.25
  );
  assert.equal(ssState.status, 'lifting');
  assert.ok(
    ssState.botPaceMultiplier > 1.02,
    `Expected Sweet Spot 82% vs 88% target to gently lift bots (>1.02x), got ${ssState.botPaceMultiplier.toFixed(4)}x`
  );

  // Riding near the exact 88% target (87%) stays calm and locked
  const ssCentered = advanceBotErg(
    createBotErgState({ referenceCpWatts: CP, enabled: true, targetWatts: Math.round(CP * 0.88) }),
    {
      rawWatts: Math.round(CP * 0.87),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: false,
    },
    15,
    0.25
  );
  assert.equal(ssCentered.status, 'locked');
  assert.equal(ssCentered.botPaceMultiplier, 1.0);

  // Tempo 70% CP = 210W on 300W CP -> riding at 63% (189W) previously sat at the old deadband floor and never lifted
  let tempoState = createBotErgState({
    referenceCpWatts: CP,
    enabled: true,
    targetWatts: Math.round(CP * 0.70),
  });
  tempoState = advanceBotErg(
    tempoState,
    {
      rawWatts: Math.round(CP * 0.63),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: false,
    },
    12,
    0.25
  );
  assert.equal(tempoState.status, 'lifting');
  assert.ok(
    tempoState.botPaceMultiplier > 1.03,
    `Expected Tempo 63% vs 70% target to gently lift bots (>1.03x), got ${tempoState.botPaceMultiplier.toFixed(4)}x`
  );
});
