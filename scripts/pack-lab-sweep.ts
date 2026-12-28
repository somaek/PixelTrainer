/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Headless Pack-Dynamics Benchmark & Parameter Optimizer
 *
 * Usage:
 *   npm run pack:eval
 *   npm run pack:sweep
 *   npx tsx scripts/pack-lab-sweep.ts --mode sweep --trials 35 --seeds 2 --seconds 20
 *   npx tsx scripts/pack-lab-sweep.ts --mode eval --config best-pack-tuning.json
 */

import fs from 'node:fs';
import {
  DEFAULT_PACK_TUNING,
  type PackTuningConfig,
} from '../src/game/packTuningConfig.ts';
import {
  diffTuningFromDefault,
  evaluateTuningSuite,
  formatEvalTable,
  type SuiteEvalOptions,
} from '../src/pack-lab/evaluator.ts';
import { createSeededRng } from '../src/pack-lab/scenarios.ts';

interface ParamRange {
  key: keyof PackTuningConfig;
  min: number;
  max: number;
  step: number;
}

/**
 * Curated subset of high-impact steering, cornering, spacing, and drafting knobs
 * searched during headless optimization.
 */
const SWEEP_PARAMS: readonly ParamRange[] = [
  { key: 'bendCompressionStrength', min: 0.45, max: 0.95, step: 0.05 },
  { key: 'racingLineAdherence', min: 0.32, max: 1.12, step: 0.08 },
  { key: 'cornerLookaheadMidM', min: 28, max: 52, step: 4 },
  { key: 'cornerApexLeadBaseSec', min: 0.45, max: 1.05, step: 0.05 },
  { key: 'cornerTrafficCautionPenalty', min: 0.02, max: 0.10, step: 0.01 },
  { key: 'cornerExitSepLatM', min: 0.65, max: 0.95, step: 0.05 },
  { key: 'softBufferLatM', min: 0.62, max: 0.86, step: 0.04 },
  { key: 'passingClearanceLatM', min: 0.78, max: 1.04, step: 0.04 },
  { key: 'wheelClaimContentionPenalty', min: 0.24, max: 0.96, step: 0.08 },
  { key: 'maxLaneVelMps', min: 1.15, max: 1.95, step: 0.1 },
  { key: 'calmLaneVelMps', min: 0.34, max: 0.72, step: 0.04 },
  { key: 'calmSteerGain', min: 0.95, max: 1.85, step: 0.1 },
  { key: 'blockedConeAheadM', min: 1.25, max: 2.15, step: 0.1 },
  { key: 'surgeSlipMaxBiasM', min: 0.85, max: 1.45, step: 0.1 },
  { key: 'elongationRampStartMps', min: 9.8, max: 12.2, step: 0.3 },
  { key: 'elongationRampFullMps', min: 12.4, max: 15.0, step: 0.3 },
  { key: 'earlyEnvelopeRatio', min: 0.42, max: 0.64, step: 0.02 },
];

function quantize(value: number, min: number, max: number, step: number): number {
  const clamped = Math.max(min, Math.min(max, value));
  const steps = Math.round((clamped - min) / step);
  return Number((min + steps * step).toFixed(4));
}

function parseArgs(argv: string[]): {
  mode: 'eval' | 'sweep';
  trials: number;
  seeds: number[];
  seconds: number;
  riders: number;
  configPath: string | null;
  outPath: string | null;
  rngSeed: number;
} {
  let mode: 'eval' | 'sweep' = 'eval';
  let trials = 28;
  let seedCount = 2;
  let seconds = 20;
  let riders = 16;
  let configPath: string | null = null;
  let outPath: string | null = null;
  let rngSeed = 42;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--mode' && (next === 'eval' || next === 'sweep')) {
      mode = next;
      i++;
    } else if (a === '--trials' && next) {
      trials = Math.max(4, parseInt(next, 10) || 28);
      i++;
    } else if (a === '--seeds' && next) {
      seedCount = Math.max(1, Math.min(6, parseInt(next, 10) || 2));
      i++;
    } else if (a === '--seconds' && next) {
      seconds = Math.max(8, parseInt(next, 10) || 20);
      i++;
    } else if (a === '--riders' && next) {
      riders = Math.max(6, Math.min(32, parseInt(next, 10) || 16));
      i++;
    } else if (a === '--config' && next) {
      configPath = next;
      i++;
    } else if (a === '--out' && next) {
      outPath = next;
      i++;
    } else if (a === '--rng-seed' && next) {
      rngSeed = parseInt(next, 10) || 42;
      i++;
    }
  }

  const presetSeeds = [1, 7, 19, 31, 53, 89];
  return {
    mode,
    trials,
    seeds: presetSeeds.slice(0, seedCount),
    seconds,
    riders,
    configPath,
    outPath,
    rngSeed,
  };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const evalOpts: SuiteEvalOptions = {
    seeds: args.seeds,
    riderCount: args.riders,
    durationSec: args.seconds,
    warmupSec: 3,
  };

  let initialOverrides: Partial<PackTuningConfig> = {};
  if (args.configPath) {
    const raw = fs.readFileSync(args.configPath, 'utf8');
    initialOverrides = JSON.parse(raw) as Partial<PackTuningConfig>;
  }

  const baseline = evaluateTuningSuite(initialOverrides, evalOpts);
  console.log(
    formatEvalTable(
      args.configPath ? `CONFIG (${args.configPath})` : 'BASELINE (DEFAULT_PACK_TUNING)',
      baseline
    )
  );

  if (args.mode === 'eval') {
    return;
  }

  const rngSource = createSeededRng(args.rngSeed);
  const rng = () => rngSource.next();
  let bestConfig: Partial<PackTuningConfig> = { ...initialOverrides };
  let bestResult = baseline;

  const exploreTrials = Math.max(4, Math.floor(args.trials * 0.6));
  const refineTrials = Math.max(4, args.trials - exploreTrials);

  console.log(
    `\nRunning headless parameter sweep (${exploreTrials} explore + ${refineTrials} local-refine trials, ${args.seeds.length} seeds, ${args.seconds}s/run)...`
  );

  // Stage 1: Global random exploration (perturbing 4-8 parameters per trial around defaults/best)
  for (let t = 1; t <= exploreTrials; t++) {
    const candidate: Partial<PackTuningConfig> = { ...bestConfig };
    const anchor = t % 2 === 1 ? DEFAULT_PACK_TUNING : { ...DEFAULT_PACK_TUNING, ...bestConfig };
    const k = 4 + Math.floor(rng() * 5);
    for (let j = 0; j < k; j++) {
      const p = SWEEP_PARAMS[Math.floor(rng() * SWEEP_PARAMS.length)];
      const sampled =
        rng() < 0.65
          ? p.min + rng() * (p.max - p.min)
          : anchor[p.key] + (rng() - 0.5) * (p.max - p.min) * 0.65;
      candidate[p.key] = quantize(sampled, p.min, p.max, p.step);
    }
    // Maintain sensible ordering: elongationRampFullMps >= elongationRampStartMps + 1.2
    const startV = candidate.elongationRampStartMps ?? DEFAULT_PACK_TUNING.elongationRampStartMps;
    const fullV = candidate.elongationRampFullMps ?? DEFAULT_PACK_TUNING.elongationRampFullMps;
    if (fullV < startV + 1.2) {
      candidate.elongationRampFullMps = quantize(startV + 1.5, 12.4, 15.0, 0.3);
    }

    const res = evaluateTuningSuite(candidate, evalOpts);
    const marker = res.compositeScore > bestResult.compositeScore ? ' ★ NEW BEST' : '';
    if (res.compositeScore > bestResult.compositeScore) {
      bestResult = res;
      bestConfig = { ...candidate };
    }
    console.log(
      `[Explore ${String(t).padStart(2)}/${exploreTrials}] score=${res.compositeScore.toFixed(2)} (Line=${res.subScores.racingLine.toFixed(1)} Draft=${res.subScores.draftCoherence.toFixed(1)} NoBump=${res.subScores.zeroBumping.toFixed(1)} Flow=${res.subScores.flowAndSpeed.toFixed(1)})${marker}`
    );
  }

  // Stage 2: Focused local refinement around current best (1-3 parameters per step)
  for (let t = 1; t <= refineTrials; t++) {
    const candidate: Partial<PackTuningConfig> = { ...bestConfig };
    const k = 1 + Math.floor(rng() * 3);
    for (let j = 0; j < k; j++) {
      const p = SWEEP_PARAMS[Math.floor(rng() * SWEEP_PARAMS.length)];
      const cur = candidate[p.key] ?? DEFAULT_PACK_TUNING[p.key];
      const span = (p.max - p.min) * 0.28;
      const sampled = cur + (rng() * 2 - 1) * span;
      candidate[p.key] = quantize(sampled, p.min, p.max, p.step);
    }
    const startV = candidate.elongationRampStartMps ?? DEFAULT_PACK_TUNING.elongationRampStartMps;
    const fullV = candidate.elongationRampFullMps ?? DEFAULT_PACK_TUNING.elongationRampFullMps;
    if (fullV < startV + 1.2) {
      candidate.elongationRampFullMps = quantize(startV + 1.5, 12.4, 15.0, 0.3);
    }

    const res = evaluateTuningSuite(candidate, evalOpts);
    const marker = res.compositeScore > bestResult.compositeScore ? ' ★ NEW BEST' : '';
    if (res.compositeScore > bestResult.compositeScore) {
      bestResult = res;
      bestConfig = { ...candidate };
    }
    console.log(
      `[Refine  ${String(t).padStart(2)}/${refineTrials}] score=${res.compositeScore.toFixed(2)} (Line=${res.subScores.racingLine.toFixed(1)} Draft=${res.subScores.draftCoherence.toFixed(1)} NoBump=${res.subScores.zeroBumping.toFixed(1)} Flow=${res.subScores.flowAndSpeed.toFixed(1)})${marker}`
    );
  }

  console.log(formatEvalTable('BEST FOUND BY SWEEP', bestResult));
  const delta = bestResult.compositeScore - baseline.compositeScore;
  console.log(`\nImprovement vs baseline: ${delta >= 0 ? '+' : ''}${delta.toFixed(2)} pts`);

  const cleanDiff = diffTuningFromDefault(bestConfig);
  console.log('\nModified tuning JSON (paste/inspect in /pack.html):');
  console.log(JSON.stringify(cleanDiff, null, 2));

  if (args.outPath) {
    fs.writeFileSync(args.outPath, JSON.stringify(cleanDiff, null, 2) + '\n', 'utf8');
    console.log(`\nSaved best config to ${args.outPath}`);
  }
}

main();
