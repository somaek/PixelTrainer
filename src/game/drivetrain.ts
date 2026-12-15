/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { CourseRoute, RiderArchetype, UserPowerProfile } from './types.ts';
import { analyzeStageProfile } from './stageTactics.ts';
import { hasPhenotype } from './roster.ts';

export const DEFAULT_MAX_CHAINRING_TEETH = 50;
export const MIN_CHAINRING_TEETH = 36;
export const MAX_CHAINRING_TEETH = 60;

export const DEFAULT_MIN_COG_TEETH = 11;
export const MIN_COG_TEETH = 9;
export const MAX_COG_TEETH = 14;

export type CourseGearingCategory =
  | 'flat-rolling-classics'
  | 'hilly-mountain'
  | 'mountain-summit';

export interface ProVirtualGearing {
  chainring: number;
  cog: number;
  proMaxRatio: number;
  label: string;
  courseCategory: CourseGearingCategory;
  categoryLabel: string;
}

export interface DrivetrainScalingSummary {
  userChainring: number;
  userCog: number;
  userGearingLabel: string;
  userMaxRatio: number;
  proGearing: ProVirtualGearing;
  gearScaleFactor: number;
  resistanceBonusPercent: number;
  hudText: string;
}

export function clampMaxChainringTeeth(val: unknown): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return DEFAULT_MAX_CHAINRING_TEETH;
  return Math.max(MIN_CHAINRING_TEETH, Math.min(MAX_CHAINRING_TEETH, Math.round(num)));
}

export function clampMinCogTeeth(val: unknown): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return DEFAULT_MIN_COG_TEETH;
  return Math.max(MIN_COG_TEETH, Math.min(MAX_COG_TEETH, Math.round(num)));
}

export function calculateGearRatio(chainringTeeth: number, cogTeeth: number): number {
  const ring = Math.max(1, chainringTeeth);
  const cog = Math.max(1, cogTeeth);
  return ring / cog;
}

/**
 * Classifies a CourseRoute into one of the three gearing terrain bands:
 * - 'mountain-summit': Summit finishes, alpine passes, HC/Cat1 climbs, or >=28 m/km ascent
 * - 'hilly-mountain': Stages with major Cat2+ climbs, Ardennes-style punchy hills, or >=14 m/km ascent
 * - 'flat-rolling-classics': Flat, rolling, coastal, and cobbled/sterrato classics courses
 */
export function classifyCourseForGearing(route: CourseRoute | null | undefined): CourseGearingCategory {
  if (!route) return 'flat-rolling-classics';

  const totalKm = Math.max(1, route.totalDistanceKm || 1);
  const ascentPerKm = (route.totalAscentMeters ?? 0) / totalKm;
  const profile = analyzeStageProfile(route);

  const hasHcOrCat1 = route.sectors.some(
    (s) => s.category === 'hc' || s.category === 'cat1'
  );
  const isClassicsCourse =
    route.theme === 'roubaix' ||
    route.theme === 'northern-classics' ||
    route.theme === 'strade' ||
    route.theme === 'tuscany' ||
    route.raceClassification === 'classic' ||
    route.sectors.some((s) => s.roadType === 'cobbles');

  if (
    route.isSummitFinish ||
    route.theme === 'alpine' ||
    hasHcOrCat1 ||
    ascentPerKm >= 28
  ) {
    return 'mountain-summit';
  }

  if (
    route.theme === 'ardennes' ||
    route.theme === 'alpine-foothills' ||
    route.theme === 'front-range' ||
    ascentPerKm >= 15 ||
    (profile.isMountainStage && !isClassicsCourse)
  ) {
    return 'hilly-mountain';
  }

  return 'flat-rolling-classics';
}

function getCourseCategoryLabel(category: CourseGearingCategory): string {
  switch (category) {
    case 'mountain-summit':
      return 'Mountain / Summit';
    case 'hilly-mountain':
      return 'Hilly / Mountain';
    default:
      return 'Flat / Rolling / Classics';
  }
}

/**
 * Resolves the target virtual pro top gear ratio using the rider archetype/phenotype
 * and selected course profile:
 * - Time Trialist / TT Bike (any course): 58 / 11 (5.27 ratio)
 * - Sprinter / Rouleur on Flat / Rolling / Cobbled Classics course: 56 / 10 (5.60 ratio)
 * - All-Rounder / Puncheur on Flat / Rolling / Classics course: 54 / 10 (5.40 ratio)
 * - All-Rounder / GC Contender on Hilly / Mountain course: 54 / 11 (4.91 ratio)
 * - Pure Climber on Mountain / Summit Finish course: 52 / 11 (4.73 ratio)
 */
export function resolveProVirtualGearing(
  rider: { phenotype?: string; archetype?: RiderArchetype } | null | undefined,
  route: CourseRoute | null | undefined
): ProVirtualGearing {
  const courseCategory = classifyCourseForGearing(route);
  const categoryLabel = getCourseCategoryLabel(courseCategory);

  const rawPhenotype = (rider?.phenotype || '').toLowerCase();
  const tokens = rawPhenotype
    .split(/[\/,]/)
    .map((t) => t.trim())
    .filter(Boolean);
  const primaryToken = tokens[0] || '';

  const isTimeTrialist =
    primaryToken === 'time trialist' ||
    primaryToken === 'tt' ||
    (hasPhenotype(rider || {}, 'time trialist') &&
      !hasPhenotype(rider || {}, 'gc') &&
      !hasPhenotype(rider || {}, 'all-rounder') &&
      !hasPhenotype(rider || {}, 'climber') &&
      !hasPhenotype(rider || {}, 'sprinter'));

  const isTtCourse = Boolean(
    route &&
      (/\b(tt|time trial|chrono)\b/i.test(route.name) ||
        /\b(tt|chrono)\b/i.test(route.id))
  );

  if (isTimeTrialist || isTtCourse) {
    return {
      chainring: 58,
      cog: 11,
      proMaxRatio: 58 / 11,
      label: '58-11',
      courseCategory,
      categoryLabel: 'TT Setup',
    };
  }

  const isSprinter =
    hasPhenotype(rider || {}, 'sprinter') ||
    hasPhenotype(rider || {}, 'lead-out') ||
    hasPhenotype(rider || {}, 'track') ||
    rider?.archetype === 'sprinter';

  const isRouleur =
    hasPhenotype(rider || {}, 'rouleur') ||
    hasPhenotype(rider || {}, 'classics') ||
    rider?.archetype === 'rouleur';

  const isPureClimber =
    (primaryToken === 'climber' || rider?.archetype === 'climber') &&
    !hasPhenotype(rider || {}, 'gc') &&
    !hasPhenotype(rider || {}, 'all-rounder') &&
    !hasPhenotype(rider || {}, 'sprinter') &&
    !hasPhenotype(rider || {}, 'rouleur');

  if (courseCategory === 'flat-rolling-classics') {
    if (isSprinter || (isRouleur && !hasPhenotype(rider || {}, 'gc') && !hasPhenotype(rider || {}, 'all-rounder') && !hasPhenotype(rider || {}, 'puncheur'))) {
      return {
        chainring: 56,
        cog: 10,
        proMaxRatio: 56 / 10,
        label: '56-10',
        courseCategory,
        categoryLabel,
      };
    }
    // All-Rounder / Puncheur / GC / Climber on Flat / Rolling / Classics
    return {
      chainring: 54,
      cog: 10,
      proMaxRatio: 54 / 10,
      label: '54-10',
      courseCategory,
      categoryLabel,
    };
  }

  if (courseCategory === 'mountain-summit' && isPureClimber) {
    return {
      chainring: 52,
      cog: 11,
      proMaxRatio: 52 / 11,
      label: '52-11',
      courseCategory,
      categoryLabel,
    };
  }

  // Hilly / Mountain or Summit Finish (All-Rounder / GC Contender / Rouleur / Puncheur)
  return {
    chainring: 54,
    cog: 11,
    proMaxRatio: 54 / 11,
    label: '54-11',
    courseCategory,
    categoryLabel,
  };
}

/**
 * Computes gearScaleFactor = Math.max(1.0, proMaxRatio / userMaxRatio).
 */
export function calculateGearScaleFactor(
  proMaxRatio: number,
  maxChainringTeeth: number = DEFAULT_MAX_CHAINRING_TEETH,
  minCogTeeth: number = DEFAULT_MIN_COG_TEETH
): number {
  const ring = clampMaxChainringTeeth(maxChainringTeeth);
  const cog = clampMinCogTeeth(minCogTeeth);
  const userMaxRatio = calculateGearRatio(ring, cog);
  if (!Number.isFinite(proMaxRatio) || proMaxRatio <= 0 || userMaxRatio <= 0) {
    return 1.0;
  }
  return Math.max(1.0, proMaxRatio / userMaxRatio);
}

/**
 * Computes the effective Wind Resistance Coefficient (Cw) multiplier sent to the FTMS trainer.
 * - On flat or descents (grade <= 0): scales Cw by Math.pow(gearScaleFactor, 2) so the player
 *   experiences realistic top-end resistance without spinning out in their physical top gear.
 * - Below +2% grade (0 < grade < 0.02): smoothly blends down from gearScaleFactor^2 to 1.0.
 * - On positive climbs >= +2%: returns 1.0 so climbs do not become artificially harder than
 *   the existing pro power-scaling curve already accounts for.
 */
export function computeEffectiveGearCwMultiplier(
  gearScaleFactor: number,
  gradeDecimal: number
): number {
  const safeScale = Number.isFinite(gearScaleFactor) ? Math.max(1.0, gearScaleFactor) : 1.0;
  if (safeScale <= 1.0001) return 1.0;

  const fullAeroMultiplier = Math.pow(safeScale, 2);
  if (!Number.isFinite(gradeDecimal) || gradeDecimal <= 0) {
    return fullAeroMultiplier;
  }
  if (gradeDecimal >= 0.02) {
    return 1.0;
  }
  const blend = 1 - gradeDecimal / 0.02;
  return 1 + (fullAeroMultiplier - 1) * blend;
}

export function formatResistanceBonusPercent(gearScaleFactor: number): number {
  return Math.max(0, Math.round((gearScaleFactor - 1) * 1000) / 10);
}

export function buildDrivetrainScalingSummary(
  profile: Pick<UserPowerProfile, 'maxChainringTeeth' | 'minCogTeeth'>,
  rider: { phenotype?: string; archetype?: RiderArchetype } | null | undefined,
  route: CourseRoute | null | undefined
): DrivetrainScalingSummary {
  const userChainring = clampMaxChainringTeeth(profile.maxChainringTeeth);
  const userCog = clampMinCogTeeth(profile.minCogTeeth);
  const userMaxRatio = calculateGearRatio(userChainring, userCog);
  const proGearing = resolveProVirtualGearing(rider, route);
  const gearScaleFactor = Math.max(1.0, proGearing.proMaxRatio / userMaxRatio);
  const resistanceBonusPercent = formatResistanceBonusPercent(gearScaleFactor);
  const pctLabel = Number.isInteger(resistanceBonusPercent)
    ? `${resistanceBonusPercent}`
    : resistanceBonusPercent.toFixed(1);

  return {
    userChainring,
    userCog,
    userGearingLabel: `${userChainring}-${userCog}`,
    userMaxRatio,
    proGearing,
    gearScaleFactor,
    resistanceBonusPercent,
    hudText:
      resistanceBonusPercent > 0
        ? `Virtual Gearing: ${proGearing.label} (+${pctLabel}% trainer resistance)`
        : `Virtual Gearing: ${proGearing.label} (1:1 ratio match)`,
  };
}
