/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { classifyCourseArchetype } from '../game/courseArchetype.ts';
import { getRiderSprintRating } from '../game/sprintTrain.ts';
import type {
  CourseArchetype,
  CourseRoute,
  StageJob,
  TeamStageGoal,
  TourDivision,
} from '../game/types.ts';

/**
 * Uniform minimum helper W/kg relative to the Mountain Train leader.
 * Shared across Mountain Train lineup selection (player & AI) and climbing-stage
 * domestique release-point calculation.
 */
export const MOUNTAIN_TRAIN_MIN_WKG_RATIO = 0.85;

export type DsObjectiveMetricKind = 'wkg' | 'compound' | 'sprint';

export interface ObjectiveRiderInput {
  id: string;
  proId?: string;
  name?: string;
  criticalPower?: number;
  weightKg?: number;
  wPrimeJoules?: number;
  wPrimeMax?: number;
  maxSprintPower?: number;
  cda?: number;
  cdaBase?: number;
  compoundScore?: number;
  rating?: number;
  phenotype?: string;
  archetype?: string;
  isProtectedSprinter?: boolean;
}

export interface RealisticLeaderGoal {
  targetRank: number;
  leaderMetricRank: number;
  fieldSize: number;
  metricKind: DsObjectiveMetricKind;
  metricLabel: string;
  rationaleLabel: string;
  archetype: CourseArchetype;
}

export interface DomestiqueReleasePlan {
  releaseDistanceKm: number;
  distanceRemainingAtReleaseKm: number;
  landmarkLabel: string;
  shortLabel: string;
  reasonText: string;
  isMountainTrainEligible: boolean;
  leaderWkgRatio: number | null;
  fieldMetricPercentile: number; // 0..1 (1 = strongest in field)
  metricKind: DsObjectiveMetricKind;
}

interface CourseClimbSegment {
  startKm: number;
  endKm: number;
  lengthKm: number;
  avgGradient: number;
  vertGainM: number;
  name: string;
  isCategorized: boolean;
  isCobbles: boolean;
}

const STRETCH_TIER_RULES: ReadonlyArray<{ maxRank: number; targetRank: number }> = [
  { maxRank: 4, targetRank: 3 },
  { maxRank: 7, targetRank: 5 },
  { maxRank: 12, targetRank: 10 },
  { maxRank: 19, targetRank: 15 },
  { maxRank: 26, targetRank: 20 },
  { maxRank: 38, targetRank: 30 },
  { maxRank: Infinity, targetRank: 40 },
];

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function roundTenth(v: number): number {
  return Math.round(v * 10) / 10;
}

export function computeObjectiveWPerKg(
  rider: ObjectiveRiderInput,
  division: TourDivision = 'mens'
): number {
  const defaultCp = division === 'womens' ? 280 : 380;
  const defaultWt = division === 'womens' ? 58 : 70;
  const cp = Math.max(120, rider.criticalPower ?? defaultCp);
  const weightKg = Math.max(40, rider.weightKg ?? defaultWt);
  return cp / weightKg;
}

export function computeObjectiveCompoundScore(
  rider: ObjectiveRiderInput,
  division: TourDivision = 'mens'
): number {
  if (
    typeof rider.compoundScore === 'number' &&
    Number.isFinite(rider.compoundScore) &&
    rider.compoundScore > 0
  ) {
    return rider.compoundScore;
  }
  const defaultCp = division === 'womens' ? 280 : 380;
  const defaultWt = division === 'womens' ? 58 : 70;
  const cp = Math.max(120, rider.criticalPower ?? defaultCp);
  const weightKg = Math.max(40, rider.weightKg ?? defaultWt);
  const wPrime = Math.max(
    6000,
    rider.wPrimeJoules ?? rider.wPrimeMax ?? weightKg * (division === 'womens' ? 280 : 330)
  );
  const fiveMinPower = cp + wPrime / 300;
  return (fiveMinPower * fiveMinPower) / weightKg;
}

export function computeObjectiveSprintScore(
  rider: ObjectiveRiderInput,
  division: TourDivision = 'mens'
): number {
  const defaultCp = division === 'womens' ? 280 : 380;
  const cp = Math.max(120, rider.criticalPower ?? defaultCp);
  const pheno = String(rider.phenotype ?? rider.archetype ?? '').toLowerCase();
  const fallbackSprintMult =
    pheno.includes('sprinter') ? 3.6 : pheno.includes('puncheur') ? 3.25 : 2.95;
  const maxSprintPower = Math.max(
    500,
    rider.maxSprintPower ?? Math.round(cp * fallbackSprintMult)
  );
  const cdaBase = rider.cdaBase ?? rider.cda ?? 0.285;
  return getRiderSprintRating({
    maxSprintPower,
    criticalPower: cp,
    cdaBase,
    rating: rider.rating ?? 75,
  });
}

export function computeObjectiveMetricValue(
  rider: ObjectiveRiderInput,
  metricKind: DsObjectiveMetricKind,
  division: TourDivision = 'mens'
): number {
  if (metricKind === 'wkg') return computeObjectiveWPerKg(rider, division);
  if (metricKind === 'compound') return computeObjectiveCompoundScore(rider, division);
  return computeObjectiveSprintScore(rider, division);
}

export function resolveMetricKindForStage(params: {
  archetype: CourseArchetype;
  teamStageGoal?: TeamStageGoal;
  leader?: ObjectiveRiderInput;
}): DsObjectiveMetricKind {
  const { archetype, teamStageGoal, leader } = params;
  if (archetype === 'high-mountain-gc' || archetype === 'medium-mountain') {
    return 'wkg';
  }
  if (archetype === 'pure-sprint') {
    return 'sprint';
  }
  if (archetype === 'reduced-sprint') {
    const pheno = String(leader?.phenotype ?? leader?.archetype ?? '').toLowerCase();
    const isSprinterLeader =
      teamStageGoal === 'sprint-stage' ||
      Boolean(leader?.isProtectedSprinter) ||
      pheno.includes('sprinter');
    return isSprinterLeader ? 'sprint' : 'compound';
  }
  // punchy-classic, cobbles
  return 'compound';
}

export function getObjectiveMetricLabel(metricKind: DsObjectiveMetricKind): string {
  if (metricKind === 'wkg') return 'W/kg';
  if (metricKind === 'compound') return 'Compound Score';
  return 'Sprint Rating';
}

/**
 * Maps a leader's 1-based field rank on the active stage metric to a realistic
 * stretch tier (Top 3, 5, 10, 15, 20, 30, 40), clamped to the race field size.
 * Examples: #17 -> Top 15, #34 -> Top 30.
 */
export function mapMetricRankToStretchTarget(
  metricRank: number,
  fieldSize: number
): number {
  const safeField = Math.max(1, Math.round(fieldSize));
  const safeRank = clamp(Math.round(metricRank), 1, safeField);
  let target = 40;
  for (const rule of STRETCH_TIER_RULES) {
    if (safeRank <= rule.maxRank) {
      target = rule.targetRank;
      break;
    }
  }
  return clamp(target, 1, safeField);
}

function normalizeRiderKey(id?: string): string {
  return (id || '').trim().toLowerCase();
}

function sameRider(a: ObjectiveRiderInput, b: ObjectiveRiderInput): boolean {
  const aId = normalizeRiderKey(a.id);
  const bId = normalizeRiderKey(b.id);
  if (aId && bId && aId === bId) return true;
  const aPro = normalizeRiderKey(a.proId);
  const bPro = normalizeRiderKey(b.proId);
  if (aPro && bPro && aPro === bPro) return true;
  if (aId && bPro && aId === bPro) return true;
  if (aPro && bId && aPro === bId) return true;
  return false;
}

/**
 * Ranks a target rider (1-based) against the field on the specified metric,
 * returning both 1-based rank and normalized strength percentile (1 = #1, 0 = last).
 */
export function rankRiderInFieldByMetric(params: {
  rider: ObjectiveRiderInput;
  field: readonly ObjectiveRiderInput[];
  metricKind: DsObjectiveMetricKind;
  division?: TourDivision;
}): { rank: number; fieldSize: number; percentile: number; value: number } {
  const { rider, field, metricKind, division = 'mens' } = params;
  const targetVal = computeObjectiveMetricValue(rider, metricKind, division);

  const uniqueField: ObjectiveRiderInput[] = [];
  let targetIncluded = false;
  for (const entry of field) {
    if (sameRider(entry, rider)) {
      if (!targetIncluded) {
        uniqueField.push(rider);
        targetIncluded = true;
      }
      continue;
    }
    uniqueField.push(entry);
  }
  if (!targetIncluded) {
    uniqueField.push(rider);
  }

  const fieldSize = Math.max(1, uniqueField.length);
  let strictlyBetter = 0;
  for (const other of uniqueField) {
    if (sameRider(other, rider)) continue;
    const otherVal = computeObjectiveMetricValue(other, metricKind, division);
    if (otherVal > targetVal + 1e-6) {
      strictlyBetter += 1;
    }
  }
  const rank = clamp(strictlyBetter + 1, 1, fieldSize);
  const percentile = fieldSize <= 1 ? 1 : clamp((fieldSize - rank) / (fieldSize - 1), 0, 1);

  return { rank, fieldSize, percentile, value: targetVal };
}

/**
 * Resolves a realistic stage finish target rank for the team's leader by comparing
 * their terrain-relevant capability against the actual race startlist.
 */
export function resolveRealisticLeaderGoal(params: {
  route?: CourseRoute | null;
  leader: ObjectiveRiderInput;
  field: readonly ObjectiveRiderInput[];
  division?: TourDivision;
  teamStageGoal?: TeamStageGoal;
}): RealisticLeaderGoal {
  const { route, leader, field, division = 'mens', teamStageGoal } = params;
  const classification = classifyCourseArchetype(route);
  const metricKind = resolveMetricKindForStage({
    archetype: classification.archetype,
    teamStageGoal,
    leader,
  });
  const metricLabel = getObjectiveMetricLabel(metricKind);
  const { rank, fieldSize } = rankRiderInFieldByMetric({
    rider: leader,
    field,
    metricKind,
    division,
  });
  const targetRank = mapMetricRankToStretchTarget(rank, fieldSize);
  const rationaleLabel = `Top ${targetRank} (#${rank} in ${metricLabel})`;

  return {
    targetRank,
    leaderMetricRank: rank,
    fieldSize,
    metricKind,
    metricLabel,
    rationaleLabel,
    archetype: classification.archetype,
  };
}

function extractCourseClimbSegments(
  route?: CourseRoute | null,
  includeCobbles = false
): CourseClimbSegment[] {
  if (!route) return [];
  const totalKm = Math.max(1, route.totalDistanceKm || 40);
  const sectors = route.sectors || [];
  const segments: CourseClimbSegment[] = [];

  for (const s of sectors) {
    const startKm = clamp(s.startKm, 0, totalKm);
    const endKm = clamp(s.endKm, startKm, totalKm);
    const lengthKm = endKm - startKm;
    if (lengthKm <= 0.25) continue;

    const isCategorized = Boolean(
      s.category === 'hc' ||
        s.category === 'cat1' ||
        s.category === 'cat2' ||
        s.category === 'cat3' ||
        s.category === 'cat4'
    );
    const isCobbles =
      s.roadType === 'cobbles' || s.roadType === 'sterrato' || s.roadType === 'ribinou';
    const avgGradient = s.avgGradient ?? 0;
    const vertGainM = avgGradient > 0 ? lengthKm * 1000 * avgGradient : 0;

    const qualifiesClimb =
      isCategorized ||
      (avgGradient >= 0.038 && lengthKm >= 0.6) ||
      (avgGradient >= 0.03 && vertGainM >= 45);
    const qualifiesCobbles = includeCobbles && isCobbles && lengthKm >= 0.5;

    if (qualifiesClimb || qualifiesCobbles) {
      segments.push({
        startKm,
        endKm,
        lengthKm,
        avgGradient,
        vertGainM,
        name: s.name?.trim() || (isCobbles ? 'Cobbled Sector' : 'Climb'),
        isCategorized,
        isCobbles,
      });
    }
  }

  if (segments.length > 0) {
    segments.sort((a, b) => a.startKm - b.startKm);
    return segments;
  }

  // Fallback: derive sustained climbs directly from GPX elevation profile when sectors are absent
  const pts = route.gpxProfile?.points;
  if (Array.isArray(pts) && pts.length >= 4) {
    let climbStartIdx: number | null = null;
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1];
      const curr = pts[i];
      const dKm = curr.distanceKm - prev.distanceKm;
      const grad = dKm > 0.01 ? (curr.smoothedElevationM - prev.smoothedElevationM) / (dKm * 1000) : 0;
      if (grad >= 0.035) {
        if (climbStartIdx === null) climbStartIdx = i - 1;
      } else if (climbStartIdx !== null) {
        const startPt = pts[climbStartIdx];
        const endPt = pts[i - 1];
        const lenKm = endPt.distanceKm - startPt.distanceKm;
        const vertGainM = Math.max(0, endPt.smoothedElevationM - startPt.smoothedElevationM);
        if (lenKm >= 0.8 && vertGainM >= 40) {
          segments.push({
            startKm: startPt.distanceKm,
            endKm: endPt.distanceKm,
            lengthKm: lenKm,
            avgGradient: vertGainM / (lenKm * 1000),
            vertGainM,
            name: 'Decisive Climb',
            isCategorized: vertGainM >= 150,
            isCobbles: false,
          });
        }
        climbStartIdx = null;
      }
    }
    if (climbStartIdx !== null) {
      const startPt = pts[climbStartIdx];
      const endPt = pts[pts.length - 1];
      const lenKm = endPt.distanceKm - startPt.distanceKm;
      const vertGainM = Math.max(0, endPt.smoothedElevationM - startPt.smoothedElevationM);
      if (lenKm >= 0.8 && vertGainM >= 40) {
        segments.push({
          startKm: startPt.distanceKm,
          endKm: endPt.distanceKm,
          lengthKm: lenKm,
          avgGradient: vertGainM / (lenKm * 1000),
          vertGainM,
          name: 'Final Climb',
          isCategorized: vertGainM >= 150,
          isCobbles: false,
        });
      }
    }
  }

  return segments.sort((a, b) => a.startKm - b.startKm);
}

function pickSegmentByPercentile(
  segments: CourseClimbSegment[],
  percentile: number,
  totalKm: number
): CourseClimbSegment | undefined {
  if (segments.length === 0) return undefined;
  if (segments.length === 1) return segments[0];

  // Prefer decisive climbs/sectors in the back 65% of the stage when multiple exist
  const backHalf = segments.filter((s) => s.startKm >= totalKm * 0.30);
  const pool = backHalf.length > 0 ? backHalf : segments;
  if (pool.length === 1) return pool[0];

  // Map 0..1 strength percentile onto candidate climbs ordered along the course:
  // lower percentile -> earlier climb; higher percentile -> later / final climb.
  const idx = clamp(
    Math.round(percentile * (pool.length - 1)),
    0,
    pool.length - 1
  );
  return pool[idx];
}

function cleanClimbLabel(rawName: string, fallback: string): string {
  const cleaned = rawName.trim();
  if (!cleaned) return fallback;
  // Keep HUD-friendly concise name
  return cleaned.length > 26 ? `${cleaned.slice(0, 24).trim()}…` : cleaned;
}

/**
 * Computes a course-aware and capability-aware Domestique Release Point where
 * the player's DS compliance score locks in cleanly (preventing late-stage score bleed).
 * Staying in the leader's group past this point earns Overtime Bonus Flex XP & DS Trust.
 *
 * Rules:
 * - Climbing stages:
 *     - Mountain Train-eligible (>= 85% leader W/kg): halfway up the selected climb.
 *     - Non-climbing domestiques (< 85% leader W/kg): base of the selected climb.
 *   (Selected climb scales with the domestique's W/kg percentile relative to the field.)
 * - Hilly / Classics stages:
 *     - Base of a decisive hill or cobbled sector scaled to Compound Score percentile.
 * - Sprint stages:
 *     - Lead-out job -> 2.0 km to go.
 *     - Non-lead-out domestique -> start of the final flat stretch.
 */
export function resolveDomestiqueReleasePoint(params: {
  route?: CourseRoute | null;
  domestique: ObjectiveRiderInput;
  leader?: ObjectiveRiderInput;
  field: readonly ObjectiveRiderInput[];
  stageJob?: StageJob;
  division?: TourDivision;
}): DomestiqueReleasePlan {
  const {
    route,
    domestique,
    leader,
    field,
    stageJob = 'protect-leader',
    division = 'mens',
  } = params;

  const totalKm = Math.max(5, route?.totalDistanceKm || 40);
  const classification = classifyCourseArchetype(route);
  const archetype = classification.archetype;

  const domWkg = computeObjectiveWPerKg(domestique, division);
  const leaderWkg = leader ? computeObjectiveWPerKg(leader, division) : null;
  const leaderWkgRatio =
    leaderWkg && leaderWkg > 0 ? domWkg / leaderWkg : null;
  const isMountainTrainEligible =
    leaderWkgRatio !== null
      ? leaderWkgRatio >= MOUNTAIN_TRAIN_MIN_WKG_RATIO
      : false;

  // -------------------------------------------------------------------------
  // 1. Climbing Stages (high-mountain-gc, medium-mountain)
  // -------------------------------------------------------------------------
  if (archetype === 'high-mountain-gc' || archetype === 'medium-mountain') {
    const fieldRank = rankRiderInFieldByMetric({
      rider: domestique,
      field,
      metricKind: 'wkg',
      division,
    });
    const allClimbs = extractCourseClimbSegments(route, false);
    const categorizedOrMajor = allClimbs.filter(
      (c) => c.isCategorized || c.vertGainM >= 140 || c.lengthKm >= 2.0
    );
    const climbPool = categorizedOrMajor.length > 0 ? categorizedOrMajor : allClimbs;
    const chosenClimb = pickSegmentByPercentile(
      climbPool,
      fieldRank.percentile,
      totalKm
    );

    if (chosenClimb) {
      const climbName = cleanClimbLabel(
        chosenClimb.name,
        chosenClimb === climbPool[climbPool.length - 1] ? 'Final Climb' : 'Key Climb'
      );
      if (isMountainTrainEligible) {
        const midpointKm = chosenClimb.startKm + chosenClimb.lengthKm * 0.5;
        const releaseKm = roundTenth(
          clamp(midpointKm, totalKm * 0.35, Math.max(totalKm * 0.35, totalKm - 1.0))
        );
        const remKm = roundTenth(Math.max(0, totalKm - releaseKm));
        return {
          releaseDistanceKm: releaseKm,
          distanceRemainingAtReleaseKm: remKm,
          landmarkLabel: `Midpoint of ${climbName}`,
          shortLabel: 'MID-CLIMB',
          reasonText: `Mountain Train eligible (${Math.round((leaderWkgRatio ?? 0.85) * 100)}% of leader W/kg) — duty runs halfway up ${climbName} (${remKm.toFixed(1)} km to go).`,
          isMountainTrainEligible: true,
          leaderWkgRatio,
          fieldMetricPercentile: fieldRank.percentile,
          metricKind: 'wkg',
        };
      }

      const releaseKm = roundTenth(
        clamp(chosenClimb.startKm, totalKm * 0.30, Math.max(totalKm * 0.30, totalKm - 2.0))
      );
      const remKm = roundTenth(Math.max(0, totalKm - releaseKm));
      return {
        releaseDistanceKm: releaseKm,
        distanceRemainingAtReleaseKm: remKm,
        landmarkLabel: `Base of ${climbName}`,
        shortLabel: 'CLIMB BASE',
        reasonText: `Deliver the leader to the base of ${climbName} (${remKm.toFixed(1)} km to go) before the climbing pace ramps up.`,
        isMountainTrainEligible: false,
        leaderWkgRatio,
        fieldMetricPercentile: fieldRank.percentile,
        metricKind: 'wkg',
      };
    }

    // Fallback when route has no explicit climb sectors
    const fallbackFrac = isMountainTrainEligible ? 0.78 : 0.65;
    const releaseKm = roundTenth(clamp(totalKm * fallbackFrac, 2, totalKm - 1.5));
    const remKm = roundTenth(Math.max(0, totalKm - releaseKm));
    return {
      releaseDistanceKm: releaseKm,
      distanceRemainingAtReleaseKm: remKm,
      landmarkLabel: isMountainTrainEligible ? 'Midpoint of Final Climb' : 'Base of Final Climb',
      shortLabel: isMountainTrainEligible ? 'MID-CLIMB' : 'CLIMB BASE',
      reasonText: isMountainTrainEligible
        ? `Work partway into the decisive ascent (${remKm.toFixed(1)} km to go) before your score locks.`
        : `Deliver the leader to the decisive climb (${remKm.toFixed(1)} km to go) before your score locks.`,
      isMountainTrainEligible,
      leaderWkgRatio,
      fieldMetricPercentile: fieldRank.percentile,
      metricKind: 'wkg',
    };
  }

  // -------------------------------------------------------------------------
  // 2. Hilly / Classics Stages (punchy-classic, cobbles)
  // -------------------------------------------------------------------------
  if (archetype === 'punchy-classic' || archetype === 'cobbles') {
    const fieldRank = rankRiderInFieldByMetric({
      rider: domestique,
      field,
      metricKind: 'compound',
      division,
    });
    const decisiveSectors = extractCourseClimbSegments(
      route,
      archetype === 'cobbles'
    );
    const chosenSector = pickSegmentByPercentile(
      decisiveSectors,
      fieldRank.percentile,
      totalKm
    );

    if (chosenSector) {
      const sectorName = cleanClimbLabel(
        chosenSector.name,
        chosenSector.isCobbles ? 'Key Sector' : 'Decisive Hill'
      );
      const releaseKm = roundTenth(
        clamp(chosenSector.startKm, totalKm * 0.40, Math.max(totalKm * 0.40, totalKm - 2.0))
      );
      const remKm = roundTenth(Math.max(0, totalKm - releaseKm));
      return {
        releaseDistanceKm: releaseKm,
        distanceRemainingAtReleaseKm: remKm,
        landmarkLabel: `Base of ${sectorName}`,
        shortLabel: chosenSector.isCobbles ? 'KEY SECTOR' : 'HILL BASE',
        reasonText: `Position the leader into ${sectorName} (${remKm.toFixed(1)} km to go) — scaled to your Compound Score rank (#${fieldRank.rank}/${fieldRank.fieldSize}).`,
        isMountainTrainEligible,
        leaderWkgRatio,
        fieldMetricPercentile: fieldRank.percentile,
        metricKind: 'compound',
      };
    }

    const fallbackFrac = clamp(0.65 + fieldRank.percentile * 0.22, 0.65, 0.87);
    const releaseKm = roundTenth(clamp(totalKm * fallbackFrac, 2, totalKm - 2.0));
    const remKm = roundTenth(Math.max(0, totalKm - releaseKm));
    return {
      releaseDistanceKm: releaseKm,
      distanceRemainingAtReleaseKm: remKm,
      landmarkLabel: `${remKm.toFixed(1)} km to go (Finale Entry)`,
      shortLabel: 'FINALE ENTRY',
      reasonText: `Keep the leader sheltered until ${remKm.toFixed(1)} km to go before your score locks.`,
      isMountainTrainEligible,
      leaderWkgRatio,
      fieldMetricPercentile: fieldRank.percentile,
      metricKind: 'compound',
    };
  }

  // -------------------------------------------------------------------------
  // 3. Sprint / Flat Stages (pure-sprint, reduced-sprint)
  // -------------------------------------------------------------------------
  const fieldRank = rankRiderInFieldByMetric({
    rider: domestique,
    field,
    metricKind: 'sprint',
    division,
  });

  if (stageJob === 'lead-out') {
    const releaseKm = roundTenth(Math.max(totalKm * 0.5, totalKm - 2.0));
    const remKm = roundTenth(Math.max(0, totalKm - releaseKm));
    return {
      releaseDistanceKm: releaseKm,
      distanceRemainingAtReleaseKm: remKm,
      landmarkLabel: `${remKm.toFixed(1)} km to go (Lead-Out)`,
      shortLabel: '2.0 KM LEAD-OUT',
      reasonText: `Stay in the lead-out train until ${remKm.toFixed(1)} km to go; your score locks as the final sprint unfolds.`,
      isMountainTrainEligible,
      leaderWkgRatio,
      fieldMetricPercentile: fieldRank.percentile,
      metricKind: 'sprint',
    };
  }

  // Non-lead-out domestique on sprint stage: release at the start of the final flat stretch
  const hillsBeforeFinish = extractCourseClimbSegments(route, false).filter(
    (s) => s.endKm <= totalKm - 2.0
  );
  const lastHill =
    hillsBeforeFinish.length > 0
      ? hillsBeforeFinish[hillsBeforeFinish.length - 1]
      : undefined;

  let releaseKm: number;
  let landmarkLabel: string;
  if (
    lastHill &&
    lastHill.endKm >= totalKm * 0.45 &&
    lastHill.endKm <= totalKm - 3.0
  ) {
    releaseKm = roundTenth(lastHill.endKm);
    landmarkLabel = `Final Flat Stretch (after ${cleanClimbLabel(lastHill.name, 'Last Rise')})`;
  } else {
    const runInKm = clamp(totalKm * 0.14, 4.0, 8.0);
    releaseKm = roundTenth(clamp(totalKm - runInKm, totalKm * 0.55, totalKm - 3.0));
    landmarkLabel = `Final Flat Stretch (${roundTenth(totalKm - releaseKm).toFixed(1)} km to go)`;
  }

  const remKm = roundTenth(Math.max(0, totalKm - releaseKm));
  return {
    releaseDistanceKm: releaseKm,
    distanceRemainingAtReleaseKm: remKm,
    landmarkLabel,
    shortLabel: 'FINAL FLAT',
    reasonText: `Protect the squad until the final flat stretch (${remKm.toFixed(1)} km to go) before sprint trains take over.`,
    isMountainTrainEligible,
    leaderWkgRatio,
    fieldMetricPercentile: fieldRank.percentile,
    metricKind: 'sprint',
  };
}
