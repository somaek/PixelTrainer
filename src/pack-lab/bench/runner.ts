/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import os from 'node:os';
import { Worker } from 'node:worker_threads';
import type { PackTuningConfig } from '../../game/packTuningConfig.ts';
import type { PackSolverVersion } from '../../game/render3d/packPositioningTypes.ts';
import { PACK_LAB_SITUATIONS } from '../scenarios.ts';
import { computeBenchSummary, runBenchEpisode } from './metrics.ts';
import type {
  BenchRunArtifact,
  BenchSummary,
  BenchTier,
  EpisodeRecord,
  EpisodeSpec,
} from './types.ts';

export function buildTierEpisodes(tier: BenchTier = 'fast'): EpisodeSpec[] {
  const specs: EpisodeSpec[] = [];
  if (tier === 'fast') {
    // 6 existing pack:eval scenarios x 8 seeds (1..8) = 48 episodes
    for (const sit of PACK_LAB_SITUATIONS) {
      for (let seed = 1; seed <= 8; seed++) {
        specs.push({
          scenario: sit.id,
          seed,
          riderCount: 16,
          durationSec: 28,
          warmupSec: 3,
        });
      }
    }
    // 3 Trainer-Feel scenarios x 6 seeds (1..6) = 18 episodes
    for (let seed = 1; seed <= 6; seed++) {
      specs.push({
        scenario: 'trainer-z2-wheel-hold',
        seed,
        riderCount: 32,
        durationSec: 28,
        warmupSec: 3,
      });
    }
    for (let seed = 1; seed <= 6; seed++) {
      specs.push({
        scenario: 'trainer-climb-punch-moveup',
        seed,
        riderCount: 48,
        durationSec: 28,
        warmupSec: 2,
      });
    }
    for (let seed = 1; seed <= 6; seed++) {
      specs.push({
        scenario: 'trainer-bias-and-command',
        seed,
        riderCount: 32,
        durationSec: 28,
        warmupSec: 2,
      });
    }
  }
  return sortEpisodeSpecs(specs);
}

export function sortEpisodeSpecs(specs: readonly EpisodeSpec[]): EpisodeSpec[] {
  return [...specs].sort((a, b) => {
    const cmp = a.scenario.localeCompare(b.scenario);
    return cmp !== 0 ? cmp : a.seed - b.seed;
  });
}

export function sortEpisodeRecords(records: readonly EpisodeRecord[]): EpisodeRecord[] {
  return [...records].sort((a, b) => {
    const cmp = a.scenario.localeCompare(b.scenario);
    return cmp !== 0 ? cmp : a.seed - b.seed;
  });
}

export interface RunBenchOptions {
  tier?: BenchTier;
  episodes?: readonly EpisodeSpec[];
  workers?: number;
  configOverride?: Partial<PackTuningConfig>;
  solver?: PackSolverVersion;
}

function resolveWorkerExecArgv(): string[] {
  // Preserve tsx loader flags when executed via `tsx` so workers load .ts files cleanly.
  if (process.execArgv.length > 0) {
    return [...process.execArgv];
  }
  return ['--import', 'tsx'];
}

export async function runEpisodesInParallel(
  specs: readonly EpisodeSpec[],
  workersRequested: number,
  configOverride?: Partial<PackTuningConfig>,
  solver: PackSolverVersion = 'v2'
): Promise<EpisodeRecord[]> {
  const orderedSpecs = sortEpisodeSpecs(specs);
  if (orderedSpecs.length === 0) return [];

  const workerCount = Math.max(
    1,
    Math.min(Math.floor(workersRequested || 1), orderedSpecs.length)
  );

  // In-process deterministic execution when workers=1
  if (workerCount === 1) {
    const records: EpisodeRecord[] = [];
    for (const spec of orderedSpecs) {
      records.push(runBenchEpisode(spec, configOverride, solver));
    }
    return sortEpisodeRecords(records);
  }

  const workerUrl = new URL('./worker.ts', import.meta.url);
  const execArgv = resolveWorkerExecArgv();
  const records: EpisodeRecord[] = new Array(orderedSpecs.length);
  let nextIdx = 0;
  let completed = 0;

  return new Promise<EpisodeRecord[]>((resolve, reject) => {
    let settled = false;
    const pool: Worker[] = [];

    const cleanup = () => {
      for (const w of pool) {
        w.removeAllListeners();
        void w.terminate();
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const dispatch = (w: Worker) => {
      if (settled) return;
      if (nextIdx >= orderedSpecs.length) return;
      const taskId = nextIdx++;
      w.postMessage({ type: 'run', taskId, spec: orderedSpecs[taskId] });
    };

    for (let i = 0; i < workerCount; i++) {
      const w = new Worker(workerUrl, {
        execArgv,
        workerData: {
          configOverride: configOverride ? { ...configOverride } : undefined,
          solver,
        },
      });
      pool.push(w);

      w.on(
        'message',
        (msg: { type: 'result' | 'error'; taskId: number; record?: EpisodeRecord; error?: string }) => {
          if (settled) return;
          if (msg.type === 'error') {
            fail(new Error(`Worker episode ${msg.taskId} failed: ${msg.error}`));
            return;
          }
          if (!msg.record) {
            fail(new Error(`Worker episode ${msg.taskId} returned empty record`));
            return;
          }
          records[msg.taskId] = msg.record;
          completed++;
          if (completed === orderedSpecs.length) {
            settled = true;
            cleanup();
            resolve(sortEpisodeRecords(records));
          } else {
            dispatch(w);
          }
        }
      );

      w.on('error', (err) => fail(err instanceof Error ? err : new Error(String(err))));
      w.on('exit', (code) => {
        if (!settled && code !== 0) {
          fail(new Error(`Worker exited unexpectedly with code ${code}`));
        }
      });

      dispatch(w);
    }
  });
}

export async function runPackBench(options: RunBenchOptions = {}): Promise<BenchRunArtifact> {
  const t0 = performance.now();
  const tier: BenchTier = options.tier ?? 'fast';
  const specs = options.episodes ? [...options.episodes] : buildTierEpisodes(tier);
  const defaultWorkers = Math.max(1, os.cpus().length - 1);
  const workers = Math.max(1, Math.floor(options.workers ?? defaultWorkers));
  const configOverride = options.configOverride ? { ...options.configOverride } : {};
  const solver: PackSolverVersion = options.solver === 'v1' ? 'v1' : 'v2';

  const episodes = await runEpisodesInParallel(specs, workers, configOverride, solver);
  const summary: BenchSummary = computeBenchSummary(tier, episodes);
  const elapsedWallMs = performance.now() - t0;

  return {
    schemaVersion: 1,
    tier,
    solver,
    createdAtIso: new Date().toISOString(),
    workers,
    elapsedWallMs,
    configOverride,
    summary,
    episodes,
  };
}

export function formatBenchReport(artifact: BenchRunArtifact): string {
  const { summary } = artifact;
  const g = summary.hardGates;
  const o = summary.objectives;
  const r = summary.raw;
  const lines: string[] = [];

  lines.push(
    `\n=== PACK BENCH (${artifact.tier}) | solver=${artifact.solver ?? 'v2'} | ${summary.episodeCount} episodes | ${artifact.workers} workers | ${(artifact.elapsedWallMs / 1000).toFixed(2)}s ===`
  );
  if (Object.keys(artifact.configOverride).length > 0) {
    lines.push(`Overrides: ${JSON.stringify(artifact.configOverride)}`);
  }

  lines.push('\n--- HARD GATES ---');
  lines.push(
    `Status: ${g.passed ? 'PASS' : 'FAIL (' + g.failures.join('; ') + ')'}`
  );
  lines.push(
    `  straightTeleports=${g.straightTeleports} (==0) | offEdgeTicks=${g.offEdgeTicks} (==0) | quicksandRiders=${g.quicksandRiders} (==0) | uncommandedClimbCollapses=${g.uncommandedClimbCollapses} (==0) | straightSnapsPerRiderMin=${g.straightSnapsPerRiderMin.toFixed(3)} (<=0.100, ${g.straightSnapEpisodes} snaps / ${g.totalRiderMinutes.toFixed(1)} rider-min)`
  );

  lines.push('\n--- 4-OBJECTIVE PARETO VECTOR (0..100, higher = better) ---');
  lines.push(
    `  tailSafety : ${o.tailSafety.toFixed(1).padStart(5)} | CVaR5 overlap=${r.cvar5OverlapDepthM.toFixed(3)}m, hardContact=${r.cvar5HardContactPct.toFixed(1)}%, straightJerk=${r.cvar5StraightLatJerkMps3.toFixed(1)} m/s³`
  );
  lines.push(
    `  packFlow   : ${o.packFlow.toFixed(1).padStart(5)} | bendLineErr=${r.bendLineErrM.toFixed(2)}m, renderLag=${r.renderLagM.toFixed(2)}m, sameWheelPileup=${r.sameWheelPileupPct.toFixed(1)}%, BlkBrk=${r.blockedBrakePct.toFixed(1)}%`
  );
  lines.push(
    `  trainerFeel: ${o.trainerFeel.toFixed(1).padStart(5)} | climbLatency=${r.effortToProgressLatencySec.toFixed(2)}s (${r.climbPlacesGained.toFixed(1)} pl), Z2 draft=${r.z2DraftPct.toFixed(1)}% phBrk=${r.z2PhantomBrakePct.toFixed(1)}% spdJit=${r.z2SpeedMicroJitterMps.toFixed(3)}m/s pwrJit=${r.z2PowerMicroJitterW.toFixed(1)}W, steerMono=${r.steeringMonotonicity.toFixed(2)}`
  );
  lines.push(
    `  paceRealism: ${o.paceRealism.toFixed(1).padStart(5)} | meanSpd=${r.meanSpeedMps.toFixed(2)}m/s, spdCV=${r.speedCvPct.toFixed(2)}%, L/W flat=${r.flatAspectRatio.toFixed(2)} bend=${r.bendAspectRatio.toFixed(2)} narrow=${r.narrowingAspectRatio.toFixed(2)}`
  );

  lines.push('\n--- PER-SCENARIO SUMMARY ---');
  lines.push(
    'Scenario                   | N | LineErr | Lag   | Draft% | Pileup% | BlkBrk% | Spd   | LxW(m)    | CVaR5 Ovlp/HC%/Jerk      | Gates (T/E/Q/C/Sn/rm)'
  );
  lines.push(
    '---------------------------+---+---------+-------+--------+---------+---------+-------+-----------+--------------------------+-----------------------'
  );
  for (const s of summary.scenarios) {
    const lxw = `${s.packLengthM.toFixed(1)}x${s.packWidthM.toFixed(1)}`;
    const cvar = `${s.cvar5OverlapDepthM.toFixed(2)}m/${s.cvar5HardContactPct.toFixed(0)}%/${s.cvar5StraightLatJerkMps3.toFixed(1)}`;
    const gates = `${s.straightTeleports}/${s.offEdgeTicks}/${s.quicksandRiders}/${s.uncommandedClimbCollapses}/${s.straightSnapsPerRiderMin.toFixed(2)}`;
    lines.push(
      `${s.scenario.padEnd(26)} | ${String(s.seedCount).padStart(1)} | ${s.bendLineErrM.toFixed(2).padStart(6)}m | ${s.renderLagM.toFixed(2).padStart(4)}m | ${s.meanDraftPct.toFixed(1).padStart(5)}% | ${s.sameWheelPileupPct.toFixed(1).padStart(6)}% | ${s.blockedBrakePct.toFixed(1).padStart(6)}% | ${s.meanSpeedMps.toFixed(2).padStart(5)} | ${lxw.padStart(9)} | ${cvar.padStart(24)} | ${gates}`
    );
  }

  return lines.join('\n');
}
