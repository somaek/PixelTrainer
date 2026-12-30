/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  DEFAULT_PACK_TUNING,
  PACK_TUNING,
  applyPackTuningOverrides,
  resetPackTuning,
  type PackTuningConfig,
} from '../game/packTuningConfig.ts';
import { createRacingLineSample3D } from '../game/render3d/courseSpline3d.ts';
import {
  DEFAULT_PACK_LAB_ROAD_CONFIG,
  PACK_LAB_SITUATIONS,
  type PackLabRoadConfig,
  type PackLabSituationId,
} from './scenarios.ts';
import { PACK_LAB_FIXED_DT, PackLabSimulation } from './simulationEngine.ts';

export interface ScenarioEvalMetrics {
  situation: PackLabSituationId;
  /** Curvature-weighted mean |renderLaneM - yellowRacingLine| during bends (m). Lower is better. */
  bendLineErrM: number;
  /** Mean |laneM - renderLaneM| lag during bends (m). Lower is better. */
  renderLagM: number;
  /** Mean aero draft percentage (0-100) across non-front riders. Higher is better. */
  meanDraftPct: number;
  /** % of non-front rider-ticks receiving >= 25% draft. Higher is better. */
  shelteredPct: number;
  /** % of rider-ticks with hard-core separation contact. Lower is better. */
  hardContactPct: number;
  /** % of close rendered rider pairs overlapping (|ds| < 1.92m & |dx| < 0.72m). Lower is better. */
  overlapPairPct: number;
  /** % of rider-ticks where two abreast riders (|ds| < 1.8m) target the exact same draftLeaderId. Lower is better. */
  sameWheelPileupPct: number;
  /** % of rider-ticks with blocked power governor or active pack braking. Lower is better. */
  blockedBrakePct: number;
  /** Mean pack speed (m/s). Higher means less accordion/brake drag. */
  meanSpeedMps: number;
  /** Mean lateral velocity sign reversals per rider per minute. Lower is smoother. */
  latReversalsPerMin: number;
  /** Featured rider net advance vs pack median in boxed-in-sprint (m). */
  sprintAdvanceM: number;
  /** Number of sampled ticks (30 Hz) containing at least one overlapping close pair (target: 0). */
  touchingFrames: number;
  /** Mean riders abreast (peers within |ds| < 1.0m longitudinally, incl. self). */
  ridersAbreastAvg: number;
  /** 90th-percentile riders abreast across sampled ticks. */
  ridersAbreastP90: number;
  /** Mean longitudinal pack span max(s) - min(s) (m). */
  packLengthM: number;
  /** Mean lateral pack span max(lane) - min(lane) (m). */
  packWidthM: number;
  /** Single-tick straight-road (|k|<0.004) teleports: |dRenderLaneM|>0.08 or |dLaneM|>0.10. */
  straightTeleportTicks: number;
  /** Debounced 0.40s straight-road lateral snap episodes (|dRenderLane0.4s|>=0.80, |v|>1.8, or |a|>4.5). */
  straightSnapEpisodes: number;
  /** Normalized 0-100 scenario quality score. */
  score: number;
}

export interface SuiteEvalResult {
  compositeScore: number;
  subScores: {
    racingLine: number;
    draftCoherence: number;
    zeroBumping: number;
    flowAndSpeed: number;
    smoothness: number;
    overtaking: number;
  };
  scenarios: ScenarioEvalMetrics[];
  elapsedWallMs: number;
}

export interface SuiteEvalOptions {
  situations?: readonly PackLabSituationId[];
  seeds?: readonly number[];
  riderCount?: number;
  durationSec?: number;
  warmupSec?: number;
  roadConfig?: PackLabRoadConfig;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function avg(arr: number[]): number {
  if (arr.length === 0) return 0;
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  return s / arr.length;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function computeBumpScore(
  m: Pick<ScenarioEvalMetrics, 'hardContactPct' | 'overlapPairPct' | 'sameWheelPileupPct'>
): number {
  const penalty =
    m.hardContactPct * 0.045 + m.overlapPairPct * 0.065 + m.sameWheelPileupPct * 0.012;
  return clamp(100 * Math.exp(-penalty), 0, 100);
}

function scoreScenario(m: Omit<ScenarioEvalMetrics, 'score'>): number {
  const isBend =
    m.situation === 'descent-hairpin' ||
    m.situation === 'tight-bend' ||
    m.situation === 's-curve';
  const isSprint = m.situation === 'boxed-in-sprint';

  // 1. Racing line adherence (only scored heavily on bend scenarios)
  const lineScore = isBend
    ? clamp(100 - Math.max(0, m.bendLineErrM - 0.35) * 48 - m.renderLagM * 35, 0, 100)
    : clamp(100 - m.renderLagM * 30, 0, 100);

  // 2. Draft coherence (higher mean draft & higher % sheltered)
  const draftTarget = isSprint ? 36 : isBend ? 42 : 48;
  const draftScore = clamp(
    (m.meanDraftPct / draftTarget) * 55 + (m.shelteredPct / 80) * 45,
    0,
    100
  );

  // 3. Anti-bumping & clean slotting (smooth non-saturating score across contacts, overlaps, pileups)
  const bumpScore = computeBumpScore(m);

  // 4. Flow & speed (low blocked/pack braking + healthy speed)
  const flowScore = clamp(
    100 - m.blockedBrakePct * 2.4 - Math.max(0, 12.6 - m.meanSpeedMps) * 14,
    0,
    100
  );

  // 5. Lateral smoothness (avoid zigzag/twitching; ideal <= 12 reversals/min)
  const smoothScore = clamp(100 - Math.max(0, m.latReversalsPerMin - 10) * 2.8, 0, 100);

  // 6. Sprint escape (boxed-in-sprint only)
  const sprintScore = isSprint ? clamp(50 + m.sprintAdvanceM * 2.5, 0, 100) : 100;

  if (isBend) {
    return (
      lineScore * 0.30 +
      draftScore * 0.22 +
      bumpScore * 0.22 +
      flowScore * 0.16 +
      smoothScore * 0.10
    );
  }
  if (isSprint) {
    return (
      sprintScore * 0.25 +
      draftScore * 0.18 +
      bumpScore * 0.24 +
      flowScore * 0.23 +
      smoothScore * 0.10
    );
  }
  return (
    draftScore * 0.30 +
    bumpScore * 0.28 +
    flowScore * 0.28 +
    smoothScore * 0.14
  );
}

export function evaluateSingleRun(
  situation: PackLabSituationId,
  seed: number,
  riderCount: number,
  durationSec: number,
  warmupSec: number,
  roadConfig: PackLabRoadConfig,
  tuningOverride?: Partial<PackTuningConfig>
): ScenarioEvalMetrics {
  const sim = new PackLabSimulation(
    situation,
    riderCount,
    seed,
    roadConfig,
    [],
    false,
    undefined,
    tuningOverride
  );
  const pos = sim.positioning;
  const rls = createRacingLineSample3D();

  const dt = PACK_LAB_FIXED_DT;
  const totalTicks = Math.round(durationSec / dt);
  const warmupTicks = Math.round(warmupSec / dt);

  let bendLineWeightedErr = 0;
  let bendLineWeightSum = 0;
  let bendLagSum = 0;
  let bendLagCount = 0;

  let draftPctSum = 0;
  let shelteredCount = 0;
  let nonFrontCount = 0;

  let hardContactTicks = 0;
  let blockedBrakeTicks = 0;
  let speedSum = 0;
  let riderTickCount = 0;

  let overlapPairs = 0;
  let checkedClosePairs = 0;
  let sameWheelPileupTicks = 0;
  let touchingFrames = 0;
  let packLengthSum = 0;
  let packWidthSum = 0;
  let shapeSamples = 0;
  const abreastSamples: number[] = [];

  const prevLatSign = new Int8Array(riderCount);
  let totalReversals = 0;
  let measuredSec = 0;

  let initFeaturedLeadM = 0;
  let endFeaturedLeadM = 0;
  let capturedInitFeatured = false;

  const HIST_LEN = 25; // 24 ticks = 0.40s at 60 Hz
  const laneRing = new Float64Array(riderCount * HIST_LEN);
  const laneRingCount = new Int32Array(riderCount);
  const snapCooldownUntilTick = new Int32Array(riderCount);
  let straightTeleportTicks = 0;
  let straightSnapEpisodes = 0;

  for (let tick = 0; tick < totalTicks; tick++) {
    sim.step(dt);

    if (tick === warmupTicks && sim.featuredRiderId) {
      const med = median(sim.riders.map((r) => r.distance));
      const feat = sim.riders.find((r) => r.id === sim.featuredRiderId);
      if (feat) {
        initFeaturedLeadM = feat.distance - med;
        capturedInitFeatured = true;
      }
    }

    // Track straight-road (|κ| < 0.004) jumps on EVERY 60 Hz tick (including warmup history fill)
    const tickRiders = sim.riders;
    const slot = tick % HIST_LEN;
    for (let i = 0; i < tickRiders.length; i++) {
      const r = tickRiders[i];
      const st = pos.getRiderSpatialState(r.id);
      if (!st) continue;
      const baseOff = i * HIST_LEN;
      laneRing[baseOff + slot] = st.renderLaneM;
      const filled = laneRingCount[i] + 1;
      laneRingCount[i] = filled;

      if (tick < warmupTicks) continue;
      if (Math.abs(sim.spline.sampleRoadCurvature(r.distance)) >= 0.004) continue;

      const dRender1 = Math.abs(st.renderLaneM - st.prevRenderLaneM);
      const dSim1 = Math.abs(st.laneM - st.prevLaneM);
      if (dRender1 > 0.08 || dSim1 > 0.10) {
        straightTeleportTicks++;
      }

      const lookback = filled - 1 < 24 ? filled - 1 : 24;
      let maxDelta04 = 0;
      for (let k = 1; k <= lookback; k++) {
        const pastSlot = (tick - k + HIST_LEN) % HIST_LEN;
        const d = Math.abs(st.renderLaneM - laneRing[baseOff + pastSlot]);
        if (d > maxDelta04) maxDelta04 = d;
      }
      if (
        (maxDelta04 >= 0.80 ||
          Math.abs(st.renderLaneVelMps) > 1.8 ||
          Math.abs(st.latAccelMps2) > 4.5) &&
        tick >= snapCooldownUntilTick[i]
      ) {
        straightSnapEpisodes++;
        snapCooldownUntilTick[i] = tick + 24;
      }
    }

    if (tick < warmupTicks) continue;
    measuredSec += dt;

    // Sample every 2nd tick (30 Hz) for fast yet accurate evaluation
    if ((tick & 1) !== 0) continue;

    const riders = sim.riders;
    const n = riders.length;

    // Track pairwise overlaps, same-wheel abreast pileups, riders abreast & pack LxW
    const pileupFlag = new Uint8Array(n);
    const abreastCount = new Uint8Array(n);
    let tickHadTouch = false;
    let minS = Infinity;
    let maxS = -Infinity;
    let minL = Infinity;
    let maxL = -Infinity;
    for (let i = 0; i < n; i++) {
      const ri = riders[i];
      const sti = pos.getRiderSpatialState(ri.id);
      if (!sti) continue;

      const distI = ri.dist3dM ?? ri.distance;
      const laneI = sti.renderLaneM;
      abreastCount[i] += 1;
      if (distI < minS) minS = distI;
      if (distI > maxS) maxS = distI;
      if (laneI < minL) minL = laneI;
      if (laneI > maxL) maxL = laneI;

      for (let j = i + 1; j < n; j++) {
        const rj = riders[j];
        const stj = pos.getRiderSpatialState(rj.id);
        if (!stj) continue;

        const ds = Math.abs((rj.dist3dM ?? rj.distance) - distI);
        if (ds < 1.0) {
          abreastCount[i] += 1;
          abreastCount[j] += 1;
        }
        if (ds < 2.2) {
          checkedClosePairs++;
          const dx = Math.abs(stj.renderLaneM - laneI);
          if (ds < 1.92 && dx < 0.62) {
            overlapPairs++;
            tickHadTouch = true;
          }
          if (
            ds < 1.8 &&
            sti.draftLeaderId !== null &&
            sti.draftLeaderId === stj.draftLeaderId
          ) {
            pileupFlag[i] = 1;
            pileupFlag[j] = 1;
          }
        }
      }
    }
    if (tickHadTouch) touchingFrames++;
    if (maxS >= minS && maxL >= minL) {
      packLengthSum += maxS - minS;
      packWidthSum += maxL - minL;
      shapeSamples++;
      let sumAbr = 0;
      for (let i = 0; i < n; i++) sumAbr += abreastCount[i];
      abreastSamples.push(n > 0 ? sumAbr / n : 0);
    }

    for (let i = 0; i < n; i++) {
      const r = riders[i];
      const st = pos.getRiderSpatialState(r.id);
      if (!st) continue;

      riderTickCount++;
      speedSum += r.speed;

      if (st.hadHardCoreContact) hardContactTicks++;
      if (pileupFlag[i]) sameWheelPileupTicks++;
      const desiredW = r.desiredPowerWatts ?? r.targetPower;
      const isMeaningfullyBlocked =
        Boolean(r.isBoxedIn) || (Boolean(r.isBlockedPowerGoverned) && desiredW - r.power > 25);
      if (Boolean(r.isBraking) || (r.brakeIntensity ?? 0) > 0.05 || isMeaningfullyBlocked) {
        blockedBrakeTicks++;
      }

      if (st.rankFromFront > 0) {
        nonFrontCount++;
        const dp = (r.draftBenefit ?? 0) * 100;
        draftPctSum += dp;
        if (dp >= 25) shelteredCount++;
      }

      const absCurv = Math.abs(sim.spline.sampleRoadCurvature(r.distance));
      if (absCurv >= 0.005) {
        sim.spline.sampleRacingLineData(r.distance, rls);
        const w = Math.min(3.0, absCurv / 0.012);
        bendLineWeightedErr += Math.abs(st.renderLaneM - rls.idealOffset) * w;
        bendLineWeightSum += w;
        bendLagSum += Math.abs(st.laneM - st.renderLaneM);
        bendLagCount++;
      }

      const v = st.renderLaneVelMps;
      const sign: -1 | 0 | 1 = v > 0.14 ? 1 : v < -0.14 ? -1 : 0;
      if (sign !== 0) {
        if (prevLatSign[i] !== 0 && prevLatSign[i] !== sign) {
          totalReversals++;
        }
        prevLatSign[i] = sign;
      }
    }
  }

  if (capturedInitFeatured && sim.featuredRiderId) {
    const med = median(sim.riders.map((r) => r.distance));
    const feat = sim.riders.find((r) => r.id === sim.featuredRiderId);
    if (feat) {
      endFeaturedLeadM = feat.distance - med;
    }
  }

  const sortedAbr = [...abreastSamples].sort((a, b) => a - b);
  const p90Idx = sortedAbr.length > 0 ? Math.min(sortedAbr.length - 1, Math.floor(sortedAbr.length * 0.9)) : 0;

  const base: Omit<ScenarioEvalMetrics, 'score'> = {
    situation,
    bendLineErrM: bendLineWeightSum > 0 ? bendLineWeightedErr / bendLineWeightSum : 0,
    renderLagM: bendLagCount > 0 ? bendLagSum / bendLagCount : 0,
    meanDraftPct: nonFrontCount > 0 ? draftPctSum / nonFrontCount : 0,
    shelteredPct: nonFrontCount > 0 ? (shelteredCount / nonFrontCount) * 100 : 0,
    hardContactPct: riderTickCount > 0 ? (hardContactTicks / riderTickCount) * 100 : 0,
    overlapPairPct: checkedClosePairs > 0 ? (overlapPairs / checkedClosePairs) * 100 : 0,
    sameWheelPileupPct: riderTickCount > 0 ? (sameWheelPileupTicks / riderTickCount) * 100 : 0,
    blockedBrakePct: riderTickCount > 0 ? (blockedBrakeTicks / riderTickCount) * 100 : 0,
    meanSpeedMps: riderTickCount > 0 ? speedSum / riderTickCount : 0,
    latReversalsPerMin:
      measuredSec > 0 ? (totalReversals / Math.max(1, riderCount)) * (60 / measuredSec) : 0,
    sprintAdvanceM: capturedInitFeatured ? endFeaturedLeadM - initFeaturedLeadM : 0,
    touchingFrames,
    ridersAbreastAvg: avg(abreastSamples),
    ridersAbreastP90: sortedAbr.length > 0 ? sortedAbr[p90Idx] : 0,
    packLengthM: shapeSamples > 0 ? packLengthSum / shapeSamples : 0,
    packWidthM: shapeSamples > 0 ? packWidthSum / shapeSamples : 0,
    straightTeleportTicks,
    straightSnapEpisodes,
  };

  return {
    ...base,
    score: scoreScenario(base),
  };
}

export function evaluateTuningSuite(
  tuningOverrides: Partial<PackTuningConfig> = {},
  options: SuiteEvalOptions = {}
): SuiteEvalResult {
  const t0 = performance.now();
  const situations = options.situations ?? PACK_LAB_SITUATIONS.map((s) => s.id);
  const seeds = options.seeds ?? [1, 7];
  const riderCount = options.riderCount ?? 16;
  const durationSec = options.durationSec ?? 28;
  const warmupSec = options.warmupSec ?? 3;
  const roadConfig = options.roadConfig ?? DEFAULT_PACK_LAB_ROAD_CONFIG;

  const saved: PackTuningConfig = { ...PACK_TUNING };
  resetPackTuning();
  applyPackTuningOverrides(tuningOverrides);

  const scenarios: ScenarioEvalMetrics[] = [];
  try {
    for (const sit of situations) {
      const seedRuns: ScenarioEvalMetrics[] = [];
      for (const seed of seeds) {
        seedRuns.push(
          evaluateSingleRun(sit, seed, riderCount, durationSec, warmupSec, roadConfig)
        );
      }
      const merged: Omit<ScenarioEvalMetrics, 'score'> = {
        situation: sit,
        bendLineErrM: avg(seedRuns.map((r) => r.bendLineErrM)),
        renderLagM: avg(seedRuns.map((r) => r.renderLagM)),
        meanDraftPct: avg(seedRuns.map((r) => r.meanDraftPct)),
        shelteredPct: avg(seedRuns.map((r) => r.shelteredPct)),
        hardContactPct: avg(seedRuns.map((r) => r.hardContactPct)),
        overlapPairPct: avg(seedRuns.map((r) => r.overlapPairPct)),
        sameWheelPileupPct: avg(seedRuns.map((r) => r.sameWheelPileupPct)),
        blockedBrakePct: avg(seedRuns.map((r) => r.blockedBrakePct)),
        meanSpeedMps: avg(seedRuns.map((r) => r.meanSpeedMps)),
        latReversalsPerMin: avg(seedRuns.map((r) => r.latReversalsPerMin)),
        sprintAdvanceM: avg(seedRuns.map((r) => r.sprintAdvanceM)),
        touchingFrames: avg(seedRuns.map((r) => r.touchingFrames)),
        ridersAbreastAvg: avg(seedRuns.map((r) => r.ridersAbreastAvg)),
        ridersAbreastP90: avg(seedRuns.map((r) => r.ridersAbreastP90)),
        packLengthM: avg(seedRuns.map((r) => r.packLengthM)),
        packWidthM: avg(seedRuns.map((r) => r.packWidthM)),
        straightTeleportTicks: avg(seedRuns.map((r) => r.straightTeleportTicks)),
        straightSnapEpisodes: avg(seedRuns.map((r) => r.straightSnapEpisodes)),
      };
      scenarios.push({
        ...merged,
        score: scoreScenario(merged),
      });
    }
  } finally {
    Object.assign(PACK_TUNING, saved);
  }

  const bendScenarios = scenarios.filter(
    (s) =>
      s.situation === 'descent-hairpin' ||
      s.situation === 'tight-bend' ||
      s.situation === 's-curve'
  );
  const sprintScenario = scenarios.find((s) => s.situation === 'boxed-in-sprint');

  const racingLineSub =
    bendScenarios.length > 0
      ? avg(
          bendScenarios.map((m) =>
            clamp(100 - Math.max(0, m.bendLineErrM - 0.35) * 48 - m.renderLagM * 35, 0, 100)
          )
        )
      : 100;
  const draftSub = avg(
    scenarios.map((m) => clamp((m.meanDraftPct / 45) * 55 + (m.shelteredPct / 80) * 45, 0, 100))
  );
  const bumpSub = avg(scenarios.map((m) => computeBumpScore(m)));
  const flowSub = avg(
    scenarios.map((m) =>
      clamp(100 - m.blockedBrakePct * 2.4 - Math.max(0, 12.6 - m.meanSpeedMps) * 14, 0, 100)
    )
  );
  const smoothSub = avg(
    scenarios.map((m) => clamp(100 - Math.max(0, m.latReversalsPerMin - 10) * 2.8, 0, 100))
  );
  const overtakeSub = sprintScenario
    ? clamp(50 + sprintScenario.sprintAdvanceM * 2.5, 0, 100)
    : 100;

  const compositeScore = avg(scenarios.map((s) => s.score));

  return {
    compositeScore,
    subScores: {
      racingLine: racingLineSub,
      draftCoherence: draftSub,
      zeroBumping: bumpSub,
      flowAndSpeed: flowSub,
      smoothness: smoothSub,
      overtaking: overtakeSub,
    },
    scenarios,
    elapsedWallMs: performance.now() - t0,
  };
}

export function formatEvalTable(label: string, result: SuiteEvalResult): string {
  const lines: string[] = [];
  lines.push(
    `\n=== ${label} | Composite: ${result.compositeScore.toFixed(1)}/100 (${(result.elapsedWallMs / 1000).toFixed(2)}s) ===`
  );
  lines.push(
    `Sub-scores -> Line: ${result.subScores.racingLine.toFixed(1)} | Draft: ${result.subScores.draftCoherence.toFixed(1)} | NoBump: ${result.subScores.zeroBumping.toFixed(1)} | Flow: ${result.subScores.flowAndSpeed.toFixed(1)} | Smooth: ${result.subScores.smoothness.toFixed(1)} | Pass: ${result.subScores.overtaking.toFixed(1)}`
  );
  lines.push(
    'Scenario          | Score | LineErr | Lag   | Draft% | HardC% | Ovlp% | TouchF | Pileup% | BlkBrk% | Spd  | Swerv | Abr(p90)  | LxW(m)    | Jumps | SprAdv'
  );
  lines.push(
    '------------------+-------+---------+-------+--------+--------+-------+--------+---------+---------+------+-------+-----------+-----------+-------+-------'
  );
  for (const m of result.scenarios) {
    const abr = `${m.ridersAbreastAvg.toFixed(2)}(${m.ridersAbreastP90.toFixed(1)})`;
    const lxw = `${m.packLengthM.toFixed(1)}x${m.packWidthM.toFixed(1)}`;
    const jumps = `${Math.round(m.straightTeleportTicks)}/${m.straightSnapEpisodes.toFixed(1)}`;
    lines.push(
      `${m.situation.padEnd(17)} | ${m.score.toFixed(1).padStart(5)} | ${m.bendLineErrM.toFixed(2).padStart(6)}m | ${m.renderLagM.toFixed(2).padStart(4)}m | ${m.meanDraftPct.toFixed(1).padStart(5)}% | ${m.hardContactPct.toFixed(2).padStart(5)}% | ${m.overlapPairPct.toFixed(2).padStart(4)}% | ${Math.round(m.touchingFrames).toString().padStart(6)} | ${m.sameWheelPileupPct.toFixed(1).padStart(6)}% | ${m.blockedBrakePct.toFixed(1).padStart(6)}% | ${m.meanSpeedMps.toFixed(1).padStart(4)} | ${m.latReversalsPerMin.toFixed(1).padStart(5)} | ${abr.padStart(9)} | ${lxw.padStart(9)} | ${jumps.padStart(5)} | ${m.sprintAdvanceM.toFixed(1).padStart(5)}m`
    );
  }
  return lines.join('\n');
}

export function diffTuningFromDefault(
  candidate: Partial<PackTuningConfig>
): Partial<PackTuningConfig> {
  const diff: Partial<PackTuningConfig> = {};
  for (const key of Object.keys(candidate) as Array<keyof PackTuningConfig>) {
    const val = candidate[key];
    if (typeof val === 'number' && Math.abs(val - DEFAULT_PACK_TUNING[key]) > 1e-5) {
      diff[key] = Number(val.toFixed(4));
    }
  }
  return diff;
}
