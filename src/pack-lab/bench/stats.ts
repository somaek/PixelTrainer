/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { createSeededRng } from '../scenarios.ts';
import type {
  BenchSummary,
  CompareReport,
  EpisodeRecord,
  MetricDeltaCI,
  ParetoObjectiveScores,
  VerdictTag,
} from './types.ts';

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  return sum / values.length;
}

/**
 * Computes a deterministic paired bootstrap 95% confidence interval for the mean
 * difference (candidate - baseline) over matched (scenario, seed) pairs.
 *
 * When `higherIsBetter` is false (e.g. error/overlap/latency), positive delta in
 * the returned `deltaMean` / `ciLow` / `ciHigh` still represents raw (cand - base),
 * while `verdict` flips direction so:
 *   - IMPROVED = 95% CI strictly better than 0
 *   - REGRESSED = 95% CI strictly worse than 0
 *   - NOISE = 95% CI straddles 0
 */
export function computePairedBootstrapCI(
  metric: string,
  baselineValues: readonly number[],
  candidateValues: readonly number[],
  options: {
    resamples?: number;
    seed?: number;
    higherIsBetter?: boolean;
  } = {}
): MetricDeltaCI {
  const resamples = Math.max(100, options.resamples ?? 1000);
  const higherIsBetter = options.higherIsBetter ?? true;
  const n = Math.min(baselineValues.length, candidateValues.length);
  if (n === 0) {
    return {
      metric,
      baselineMean: 0,
      candidateMean: 0,
      deltaMean: 0,
      ciLow: 0,
      ciHigh: 0,
      pairCount: 0,
      verdict: 'NOISE',
      higherIsBetter,
    };
  }

  const diffs = new Float64Array(n);
  let baseSum = 0;
  let candSum = 0;
  for (let i = 0; i < n; i++) {
    baseSum += baselineValues[i];
    candSum += candidateValues[i];
    diffs[i] = candidateValues[i] - baselineValues[i];
  }
  const baselineMean = baseSum / n;
  const candidateMean = candSum / n;
  const deltaMean = candidateMean - baselineMean;

  // Deterministic PRNG seeded by metric name + options.seed
  let metricHash = options.seed ?? 20261230;
  for (let i = 0; i < metric.length; i++) {
    metricHash = (Math.imul(metricHash, 31) + metric.charCodeAt(i)) >>> 0;
  }
  const rng = createSeededRng(metricHash || 1);

  const bootMeans = new Float64Array(resamples);
  for (let r = 0; r < resamples; r++) {
    let s = 0;
    for (let i = 0; i < n; i++) {
      const idx = Math.floor(rng.next() * n);
      s += diffs[idx];
    }
    bootMeans[r] = s / n;
  }
  bootMeans.sort();

  const loIdx = Math.max(0, Math.min(resamples - 1, Math.floor(0.025 * resamples)));
  const hiIdx = Math.max(0, Math.min(resamples - 1, Math.ceil(0.975 * resamples) - 1));
  const ciLow = bootMeans[loIdx];
  const ciHigh = bootMeans[hiIdx];

  let verdict: VerdictTag = 'NOISE';
  if (higherIsBetter) {
    if (ciLow > 0) verdict = 'IMPROVED';
    else if (ciHigh < 0) verdict = 'REGRESSED';
  } else {
    if (ciHigh < 0) verdict = 'IMPROVED';
    else if (ciLow > 0) verdict = 'REGRESSED';
  }

  return {
    metric,
    baselineMean,
    candidateMean,
    deltaMean,
    ciLow,
    ciHigh,
    pairCount: n,
    verdict,
    higherIsBetter,
  };
}

function episodeKey(ep: Pick<EpisodeRecord, 'scenario' | 'seed'>): string {
  return `${ep.scenario}::${ep.seed}`;
}

/**
 * Compares candidate episodes against baseline episodes using Common Random Numbers
 * (paired strictly by identical `(scenario, seed)` keys) and 1,000-resample bootstrap 95% CIs.
 */
export function compareBenchRuns(
  baselineEpisodes: readonly EpisodeRecord[],
  candidateEpisodes: readonly EpisodeRecord[],
  candidateSummary: BenchSummary,
  baselinePath: string,
  resamples = 1000
): CompareReport {
  const baseMap = new Map<string, EpisodeRecord>();
  for (const ep of baselineEpisodes) {
    baseMap.set(episodeKey(ep), ep);
  }

  const matchedPairs: Array<{ base: EpisodeRecord; cand: EpisodeRecord }> = [];
  for (const cand of candidateEpisodes) {
    const base = baseMap.get(episodeKey(cand));
    if (base) matchedPairs.push({ base, cand });
  }
  matchedPairs.sort((a, b) => {
    const cmp = a.cand.scenario.localeCompare(b.cand.scenario);
    return cmp !== 0 ? cmp : a.cand.seed - b.cand.seed;
  });

  const trainerPairs = matchedPairs.filter(
    (p) =>
      p.base.isTrainerScenario &&
      p.cand.isTrainerScenario &&
      p.base.episodeScores.trainerFeel !== null &&
      p.cand.episodeScores.trainerFeel !== null
  );

  const objEntries: Array<[keyof ParetoObjectiveScores, MetricDeltaCI]> = [
    [
      'tailSafety',
      computePairedBootstrapCI(
        'tailSafety',
        matchedPairs.map((p) => p.base.episodeScores.tailSafety),
        matchedPairs.map((p) => p.cand.episodeScores.tailSafety),
        { resamples, higherIsBetter: true }
      ),
    ],
    [
      'packFlow',
      computePairedBootstrapCI(
        'packFlow',
        matchedPairs.map((p) => p.base.episodeScores.packFlow),
        matchedPairs.map((p) => p.cand.episodeScores.packFlow),
        { resamples, higherIsBetter: true }
      ),
    ],
    [
      'trainerFeel',
      computePairedBootstrapCI(
        'trainerFeel',
        trainerPairs.map((p) => p.base.episodeScores.trainerFeel ?? 0),
        trainerPairs.map((p) => p.cand.episodeScores.trainerFeel ?? 0),
        { resamples, higherIsBetter: true }
      ),
    ],
    [
      'paceRealism',
      computePairedBootstrapCI(
        'paceRealism',
        matchedPairs.map((p) => p.base.episodeScores.paceRealism),
        matchedPairs.map((p) => p.cand.episodeScores.paceRealism),
        { resamples, higherIsBetter: true }
      ),
    ],
  ];

  const objectives = Object.fromEntries(objEntries) as Record<
    keyof ParetoObjectiveScores,
    MetricDeltaCI
  >;

  const bendPairs = matchedPairs.filter(
    (p) =>
      p.base.scenario === 'descent-hairpin' ||
      p.base.scenario === 'tight-bend' ||
      p.base.scenario === 's-curve' ||
      p.base.scenario === 'trainer-bias-and-command'
  );
  const z2Pairs = matchedPairs.filter((p) => p.base.scenario === 'trainer-z2-wheel-hold');
  const climbPairs = matchedPairs.filter((p) => p.base.scenario === 'trainer-climb-punch-moveup');
  const biasPairs = matchedPairs.filter((p) => p.base.scenario === 'trainer-bias-and-command');

  const keyRawMetrics: MetricDeltaCI[] = [
    computePairedBootstrapCI(
      'cvar5OverlapDepthM',
      matchedPairs.map((p) => p.base.cvar5OverlapDepthM),
      matchedPairs.map((p) => p.cand.cvar5OverlapDepthM),
      { resamples, higherIsBetter: false }
    ),
    computePairedBootstrapCI(
      'cvar5HardContactPct',
      matchedPairs.map((p) => p.base.cvar5HardContactPct),
      matchedPairs.map((p) => p.cand.cvar5HardContactPct),
      { resamples, higherIsBetter: false }
    ),
    computePairedBootstrapCI(
      'cvar5StraightLatJerkMps3',
      matchedPairs.map((p) => p.base.cvar5StraightLatJerkMps3),
      matchedPairs.map((p) => p.cand.cvar5StraightLatJerkMps3),
      { resamples, higherIsBetter: false }
    ),
    computePairedBootstrapCI(
      'bendLineErrM',
      bendPairs.map((p) => p.base.bendLineErrM),
      bendPairs.map((p) => p.cand.bendLineErrM),
      { resamples, higherIsBetter: false }
    ),
    computePairedBootstrapCI(
      'renderLagM',
      bendPairs.map((p) => p.base.renderLagM),
      bendPairs.map((p) => p.cand.renderLagM),
      { resamples, higherIsBetter: false }
    ),
    computePairedBootstrapCI(
      'sameWheelPileupPct',
      matchedPairs.map((p) => p.base.sameWheelPileupPct),
      matchedPairs.map((p) => p.cand.sameWheelPileupPct),
      { resamples, higherIsBetter: false }
    ),
    computePairedBootstrapCI(
      'blockedBrakePct',
      matchedPairs.map((p) => p.base.blockedBrakePct),
      matchedPairs.map((p) => p.cand.blockedBrakePct),
      { resamples, higherIsBetter: false }
    ),
    computePairedBootstrapCI(
      'z2DraftPct',
      z2Pairs.map((p) => p.base.trainer?.z2DraftPct ?? 0),
      z2Pairs.map((p) => p.cand.trainer?.z2DraftPct ?? 0),
      { resamples, higherIsBetter: true }
    ),
    computePairedBootstrapCI(
      'z2PhantomBrakePct',
      z2Pairs.map((p) => p.base.trainer?.z2PhantomBrakePct ?? 0),
      z2Pairs.map((p) => p.cand.trainer?.z2PhantomBrakePct ?? 0),
      { resamples, higherIsBetter: false }
    ),
    computePairedBootstrapCI(
      'effortToProgressLatencySec',
      climbPairs.map((p) => p.base.trainer?.effortToProgressLatencySec ?? 23.0),
      climbPairs.map((p) => p.cand.trainer?.effortToProgressLatencySec ?? 23.0),
      { resamples, higherIsBetter: false }
    ),
    computePairedBootstrapCI(
      'steeringMonotonicity',
      biasPairs.map((p) => p.base.trainer?.steeringMonotonicity ?? 0),
      biasPairs.map((p) => p.cand.trainer?.steeringMonotonicity ?? 0),
      { resamples, higherIsBetter: true }
    ),
  ];

  const hardGatesPassed = candidateSummary.hardGates.passed;
  const objVerdicts = Object.values(objectives).map((o) => o.verdict);
  const improvedCount = objVerdicts.filter((v) => v === 'IMPROVED').length;
  const regressedCount = objVerdicts.filter((v) => v === 'REGRESSED').length;

  let baseVerdict = 'NOISE';
  if (improvedCount > 0 && regressedCount === 0) {
    baseVerdict = 'IMPROVED';
  } else if (regressedCount > 0 && improvedCount === 0) {
    baseVerdict = 'REGRESSED';
  } else if (improvedCount > 0 && regressedCount > 0) {
    baseVerdict = 'TRADEOFF';
  }

  const overallVerdict = hardGatesPassed
    ? baseVerdict
    : `REJECTED (HARD GATE) — ${baseVerdict}`;

  // Silence unused warning if future stats helpers need mean
  void mean;

  return {
    baselinePath,
    pairCount: matchedPairs.length,
    resamples,
    hardGatesPassed,
    overallVerdict,
    objectives,
    keyRawMetrics,
  };
}

export function formatCompareReport(report: CompareReport): string {
  const lines: string[] = [];
  lines.push(
    `\n=== Paired CRN Comparison vs ${report.baselinePath} (${report.pairCount} pairs, ${report.resamples} bootstrap resamples) ===`
  );
  lines.push(`VERDICT: ${report.overallVerdict}`);
  lines.push('Objective    | Base   | Cand   | Delta   | 95% CI                | Tag');
  lines.push('-------------+--------+--------+---------+-----------------------+----------');
  for (const key of ['tailSafety', 'packFlow', 'trainerFeel', 'paceRealism'] as const) {
    const o = report.objectives[key];
    const sign = o.deltaMean >= 0 ? '+' : '';
    const ciStr = `[${o.ciLow >= 0 ? '+' : ''}${o.ciLow.toFixed(2)}, ${o.ciHigh >= 0 ? '+' : ''}${o.ciHigh.toFixed(2)}]`;
    lines.push(
      `${key.padEnd(12)} | ${o.baselineMean.toFixed(2).padStart(6)} | ${o.candidateMean.toFixed(2).padStart(6)} | ${(sign + o.deltaMean.toFixed(2)).padStart(7)} | ${ciStr.padStart(21)} | ${o.verdict}`
    );
  }
  lines.push('\nKey Raw Metrics (paired deltas):');
  lines.push('Metric                     | Base    | Cand    | Delta    | 95% CI                | Tag');
  lines.push('---------------------------+---------+---------+----------+-----------------------+----------');
  for (const m of report.keyRawMetrics) {
    if (m.pairCount === 0) continue;
    const sign = m.deltaMean >= 0 ? '+' : '';
    const ciStr = `[${m.ciLow >= 0 ? '+' : ''}${m.ciLow.toFixed(3)}, ${m.ciHigh >= 0 ? '+' : ''}${m.ciHigh.toFixed(3)}]`;
    lines.push(
      `${m.metric.padEnd(26)} | ${m.baselineMean.toFixed(3).padStart(7)} | ${m.candidateMean.toFixed(3).padStart(7)} | ${(sign + m.deltaMean.toFixed(3)).padStart(8)} | ${ciStr.padStart(21)} | ${m.verdict}`
    );
  }
  return lines.join('\n');
}
