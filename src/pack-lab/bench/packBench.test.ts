/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PACK_TUNING,
  PACK_TUNING,
} from '../../game/packTuningConfig.ts';
import { HumanPowerJitterFilter } from '../scenarios.ts';
import { computeBenchSummary, computeCvarUpper } from './metrics.ts';
import { runEpisodesInParallel } from './runner.ts';
import { compareBenchRuns, computePairedBootstrapCI } from './stats.ts';
import type { EpisodeRecord, EpisodeSpec } from './types.ts';

function makeSyntheticEpisode(
  scenario: EpisodeRecord['scenario'],
  seed: number,
  overrides: {
    tailSafety?: number;
    packFlow?: number;
    trainerFeel?: number | null;
    paceRealism?: number;
    straightTeleports?: number;
    offEdgeTicks?: number;
    quicksandRiders?: number;
    uncommandedClimbCollapses?: number;
    straightSnapEpisodes?: number;
  } = {}
): EpisodeRecord {
  const isTrainer = scenario.startsWith('trainer-');
  return {
    scenario,
    seed,
    riderCount: 16,
    durationSec: 10,
    warmupSec: 1,
    isTrainerScenario: isTrainer,
    bendLineErrM: 0.8,
    renderLagM: 0.2,
    meanDraftPct: 42,
    shelteredPct: 75,
    hardContactPct: 2.0,
    overlapPairPct: 1.5,
    sameWheelPileupPct: 3.0,
    blockedBrakePct: 12.0,
    meanSpeedMps: 12.0,
    speedStdMps: 0.3,
    speedCvPct: 2.5,
    latReversalsPerMin: 12,
    sprintAdvanceM: 0,
    touchingFrames: 5,
    ridersAbreastAvg: 2.4,
    ridersAbreastP90: 3.0,
    packLengthM: 18,
    packWidthM: 3.4,
    aspectRatio: 5.2,
    cvar5OverlapDepthM: 0.12,
    cvar5HardContactPct: 10,
    cvar5StraightLatJerkMps3: 6.5,
    tailBucketCount: 100,
    gates: {
      straightTeleports: overrides.straightTeleports ?? 0,
      offEdgeTicks: overrides.offEdgeTicks ?? 0,
      quicksandRiders: overrides.quicksandRiders ?? 0,
      uncommandedClimbCollapses: overrides.uncommandedClimbCollapses ?? 0,
      straightSnapEpisodes: overrides.straightSnapEpisodes ?? 0,
      riderMinutes: 10,
    },
    trainer: isTrainer
      ? {
          z2DraftPct: 45,
          z2PhantomBrakePct: 2,
          z2SpeedMicroJitterMps: 0.08,
          z2PowerMicroJitterW: 6,
          effortToProgressLatencySec: 4.5,
          placesGained: 8,
          climbPlayerQuicksandTicks: 0,
          steeringMonotonicity: 0.85,
        }
      : null,
    episodeScores: {
      tailSafety: overrides.tailSafety ?? 70,
      packFlow: overrides.packFlow ?? 60,
      trainerFeel: isTrainer ? (overrides.trainerFeel ?? 75) : null,
      paceRealism: overrides.paceRealism ?? 80,
    },
  };
}

test('HumanPowerJitterFilter is deterministic, bounded +-12W, and low-pass smooth', () => {
  const f1 = new HumanPowerJitterFilter(42, 12, 0.75);
  const f2 = new HumanPowerJitterFilter(42, 12, 0.75);
  const dt = 1 / 60;
  const samples: number[] = [];

  for (let i = 0; i < 600; i++) {
    const v1 = f1.next(dt);
    const v2 = f2.next(dt);
    assert.equal(v1, v2);
    assert.ok(v1 >= -12 && v1 <= 12, `out of bounds: ${v1}`);
    samples.push(v1);
  }

  // Lag-1 autocorrelation must be high (>0.95) confirming smooth low-pass, not white noise
  let num = 0;
  let den = 0;
  for (let i = 1; i < samples.length; i++) {
    num += samples[i] * samples[i - 1];
    den += samples[i - 1] * samples[i - 1];
  }
  const r1 = num / den;
  assert.ok(r1 > 0.95, `expected smooth low-pass autocorrelation > 0.95, got ${r1}`);
});

test('computeCvarUpper computes mean of worst 5% buckets', () => {
  const vals = Array.from({ length: 100 }, (_, i) => i + 1); // 1..100
  const cvar5 = computeCvarUpper(vals, 0.05);
  // Worst 5 values: 96, 97, 98, 99, 100 => mean = 98
  assert.equal(cvar5, 98);
});

test('worker determinism: workers=1 vs workers=3 yields bit-identical records', async () => {
  const specs: EpisodeSpec[] = [
    { scenario: 'straight-flat', seed: 1, riderCount: 12, durationSec: 8, warmupSec: 2 },
    { scenario: 'tight-bend', seed: 2, riderCount: 12, durationSec: 8, warmupSec: 2 },
    { scenario: 'trainer-z2-wheel-hold', seed: 1, riderCount: 16, durationSec: 8, warmupSec: 2 },
  ];

  const single = await runEpisodesInParallel(specs, 1);
  const parallel = await runEpisodesInParallel(specs, 3);

  assert.equal(single.length, parallel.length);
  assert.deepStrictEqual(parallel, single);
});

test('config override propagates inside worker without mutating global PACK_TUNING', async () => {
  const before = { ...PACK_TUNING };
  const specs: EpisodeSpec[] = [
    { scenario: 'straight-flat', seed: 1, riderCount: 12, durationSec: 10, warmupSec: 2 },
    { scenario: 'tight-bend', seed: 1, riderCount: 12, durationSec: 10, warmupSec: 2 },
  ];

  const baseline = await runEpisodesInParallel(specs, 2);
  const overridden = await runEpisodesInParallel(specs, 2, {
    maxDraft: 0.25,
    wakePeak: 0.12,
    racingLineAdherence: 1.0,
    bendCompressionStrength: 0.9,
  });

  // Globals must remain untouched after worker runs
  assert.deepStrictEqual(PACK_TUNING, before);
  assert.deepStrictEqual(PACK_TUNING, DEFAULT_PACK_TUNING);

  // Override must measurably shift simulation outputs (dramatically lower draft on straight-flat)
  const baseFlat = baseline.find((e) => e.scenario === 'straight-flat')!;
  const ovFlat = overridden.find((e) => e.scenario === 'straight-flat')!;
  assert.ok(
    ovFlat.meanDraftPct < baseFlat.meanDraftPct - 5.0,
    `expected override maxDraft=0.25 to reduce draft noticeably (${ovFlat.meanDraftPct.toFixed(2)}% vs ${baseFlat.meanDraftPct.toFixed(2)}%)`
  );

  // Subsequent default run must still match baseline bit-for-bit
  const afterDefault = await runEpisodesInParallel(specs, 1);
  assert.deepStrictEqual(afterDefault, baseline);
});

test('paired bootstrap CI classifies IMPROVED, REGRESSED, NOISE, and REJECTED (HARD GATE)', () => {
  const baseEps: EpisodeRecord[] = [];
  const improvedEps: EpisodeRecord[] = [];
  const regressedEps: EpisodeRecord[] = [];
  const noiseEps: EpisodeRecord[] = [];
  const gateFailEps: EpisodeRecord[] = [];

  for (let seed = 1; seed <= 12; seed++) {
    baseEps.push(
      makeSyntheticEpisode('straight-flat', seed, { tailSafety: 60, packFlow: 60, paceRealism: 70 })
    );
    improvedEps.push(
      makeSyntheticEpisode('straight-flat', seed, { tailSafety: 68, packFlow: 65, paceRealism: 70 })
    );
    regressedEps.push(
      makeSyntheticEpisode('straight-flat', seed, { tailSafety: 52, packFlow: 55, paceRealism: 70 })
    );
    // Zero-mean alternating noise (+2 / -2)
    const jitter = seed % 2 === 0 ? 2 : -2;
    noiseEps.push(
      makeSyntheticEpisode('straight-flat', seed, {
        tailSafety: 60 + jitter,
        packFlow: 60 - jitter,
        paceRealism: 70 + jitter,
      })
    );
    gateFailEps.push(
      makeSyntheticEpisode('straight-flat', seed, {
        tailSafety: 75,
        packFlow: 75,
        paceRealism: 80,
        straightTeleports: seed === 3 ? 1 : 0,
      })
    );
  }
  for (let seed = 1; seed <= 6; seed++) {
    baseEps.push(makeSyntheticEpisode('trainer-z2-wheel-hold', seed, { trainerFeel: 65 }));
    improvedEps.push(makeSyntheticEpisode('trainer-z2-wheel-hold', seed, { trainerFeel: 74 }));
    regressedEps.push(makeSyntheticEpisode('trainer-z2-wheel-hold', seed, { trainerFeel: 55 }));
    noiseEps.push(
      makeSyntheticEpisode('trainer-z2-wheel-hold', seed, {
        trainerFeel: 65 + (seed % 2 === 0 ? 2 : -2),
      })
    );
    gateFailEps.push(makeSyntheticEpisode('trainer-z2-wheel-hold', seed, { trainerFeel: 80 }));
  }

  const cmpImproved = compareBenchRuns(
    baseEps,
    improvedEps,
    computeBenchSummary('fast', improvedEps),
    'synthetic-base.json',
    1000
  );
  assert.equal(cmpImproved.objectives.tailSafety.verdict, 'IMPROVED');
  assert.equal(cmpImproved.objectives.packFlow.verdict, 'IMPROVED');
  assert.equal(cmpImproved.objectives.trainerFeel.verdict, 'IMPROVED');
  assert.equal(cmpImproved.objectives.paceRealism.verdict, 'NOISE');
  assert.equal(cmpImproved.overallVerdict, 'IMPROVED');

  const cmpRegressed = compareBenchRuns(
    baseEps,
    regressedEps,
    computeBenchSummary('fast', regressedEps),
    'synthetic-base.json',
    1000
  );
  assert.equal(cmpRegressed.objectives.tailSafety.verdict, 'REGRESSED');
  assert.equal(cmpRegressed.objectives.packFlow.verdict, 'REGRESSED');
  assert.equal(cmpRegressed.objectives.trainerFeel.verdict, 'REGRESSED');
  assert.equal(cmpRegressed.overallVerdict, 'REGRESSED');

  const cmpNoise = compareBenchRuns(
    baseEps,
    noiseEps,
    computeBenchSummary('fast', noiseEps),
    'synthetic-base.json',
    1000
  );
  assert.equal(cmpNoise.objectives.tailSafety.verdict, 'NOISE');
  assert.equal(cmpNoise.objectives.packFlow.verdict, 'NOISE');
  assert.equal(cmpNoise.objectives.trainerFeel.verdict, 'NOISE');
  assert.equal(cmpNoise.overallVerdict, 'NOISE');

  const cmpGateFail = compareBenchRuns(
    baseEps,
    gateFailEps,
    computeBenchSummary('fast', gateFailEps),
    'synthetic-base.json',
    1000
  );
  assert.equal(cmpGateFail.hardGatesPassed, false);
  assert.ok(
    cmpGateFail.overallVerdict.startsWith('REJECTED (HARD GATE)'),
    `expected REJECTED (HARD GATE) prefix, got: ${cmpGateFail.overallVerdict}`
  );

  // Lower-is-better metric sign flip check
  const lowerBetter = computePairedBootstrapCI(
    'overlapErr',
    [1.0, 1.1, 0.9, 1.0, 1.2, 0.8],
    [0.5, 0.6, 0.4, 0.5, 0.7, 0.3],
    { resamples: 1000, higherIsBetter: false }
  );
  assert.equal(lowerBetter.verdict, 'IMPROVED');
  assert.ok(lowerBetter.ciHigh < 0);
});
