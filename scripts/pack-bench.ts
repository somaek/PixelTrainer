/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Parallel Multi-Seed Peloton Benchmarking Harness (Step 1)
 *
 * Usage:
 *   npm run pack:bench
 *   npm run pack:bench -- --save-baseline
 *   npm run pack:bench -- --config-json=candidate.json --compare
 *   npm run pack:bench -- --workers=4 --json
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { PackTuningConfig } from '../src/game/packTuningConfig.ts';
import type { PackSolverVersion } from '../src/game/render3d/packPositioningTypes.ts';
import { formatBenchReport, runPackBench } from '../src/pack-lab/bench/runner.ts';
import { compareBenchRuns, formatCompareReport } from '../src/pack-lab/bench/stats.ts';
import type { BenchRunArtifact, BenchTier } from '../src/pack-lab/bench/types.ts';

const DEFAULT_DIR = '.pack-bench';
const DEFAULT_BASELINE_PATH = path.join(DEFAULT_DIR, 'baseline.json');
const DEFAULT_LATEST_PATH = path.join(DEFAULT_DIR, 'latest.json');

interface CliArgs {
  tier: BenchTier;
  solver: PackSolverVersion;
  workers: number;
  configJsonPath: string | null;
  saveBaselinePath: string | null;
  comparePath: string | null;
  jsonOutput: boolean;
}

function parseSolverFlag(raw: string): PackSolverVersion {
  if (raw === 'v1' || raw === 'v2') return raw;
  throw new Error(`Invalid --solver value "${raw}" (expected "v1" or "v2").`);
}

function parseArgs(argv: string[]): CliArgs {
  let tier: BenchTier = 'fast';
  let solver: PackSolverVersion = 'v1';
  let workers = Math.max(1, os.cpus().length - 1);
  let configJsonPath: string | null = null;
  let saveBaselinePath: string | null = null;
  let comparePath: string | null = null;
  let jsonOutput = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--tier=')) {
      const val = a.slice('--tier='.length);
      if (val === 'fast') tier = val;
      else {
        console.warn(`Unknown --tier=${val}; using 'fast'.`);
      }
    } else if (a === '--tier' && argv[i + 1]) {
      const val = argv[++i];
      if (val === 'fast') tier = val;
    } else if (a.startsWith('--workers=')) {
      workers = Math.max(1, parseInt(a.slice('--workers='.length), 10) || workers);
    } else if (a === '--workers' && argv[i + 1]) {
      workers = Math.max(1, parseInt(argv[++i], 10) || workers);
    } else if (a.startsWith('--config-json=')) {
      configJsonPath = a.slice('--config-json='.length);
    } else if (a === '--config-json' && argv[i + 1]) {
      configJsonPath = argv[++i];
    } else if (a === '--save-baseline') {
      saveBaselinePath = DEFAULT_BASELINE_PATH;
    } else if (a.startsWith('--save-baseline=')) {
      saveBaselinePath = a.slice('--save-baseline='.length) || DEFAULT_BASELINE_PATH;
    } else if (a === '--compare') {
      comparePath = DEFAULT_BASELINE_PATH;
    } else if (a.startsWith('--compare=')) {
      comparePath = a.slice('--compare='.length) || DEFAULT_BASELINE_PATH;
    } else if (a.startsWith('--solver=')) {
      solver = parseSolverFlag(a.slice('--solver='.length));
    } else if (a === '--solver' && argv[i + 1]) {
      solver = parseSolverFlag(argv[++i]);
    } else if (a === '--json') {
      jsonOutput = true;
    }
  }

  return {
    tier,
    solver,
    workers,
    configJsonPath,
    saveBaselinePath,
    comparePath,
    jsonOutput,
  };
}

function ensureParentDir(filePath: string): void {
  const dir = path.dirname(filePath);
  if (dir && dir !== '.') {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function loadConfigOverride(filePath: string): Partial<PackTuningConfig> {
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`--config-json file must contain a JSON object: ${filePath}`);
  }
  return parsed as Partial<PackTuningConfig>;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const configOverride = args.configJsonPath
    ? loadConfigOverride(args.configJsonPath)
    : undefined;

  const artifact = await runPackBench({
    tier: args.tier,
    workers: args.workers,
    configOverride,
    solver: args.solver,
  });

  ensureParentDir(DEFAULT_LATEST_PATH);
  fs.writeFileSync(DEFAULT_LATEST_PATH, JSON.stringify(artifact, null, 2) + '\n', 'utf8');

  if (args.saveBaselinePath) {
    ensureParentDir(args.saveBaselinePath);
    fs.writeFileSync(args.saveBaselinePath, JSON.stringify(artifact, null, 2) + '\n', 'utf8');
  }

  let compareReport = null;
  if (args.comparePath) {
    const rawBase = fs.readFileSync(args.comparePath, 'utf8');
    const baseline = JSON.parse(rawBase) as BenchRunArtifact;
    compareReport = compareBenchRuns(
      baseline.episodes,
      artifact.episodes,
      artifact.summary,
      args.comparePath,
      1000
    );
  }

  if (args.jsonOutput) {
    const payload = compareReport ? { ...artifact, compare: compareReport } : artifact;
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    return;
  }

  console.log(formatBenchReport(artifact));
  if (args.saveBaselinePath) {
    console.log(`\nSaved baseline to ${args.saveBaselinePath}`);
  }
  if (compareReport) {
    console.log(formatCompareReport(compareReport));
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
