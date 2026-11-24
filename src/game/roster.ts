/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  RiderState,
  RiderArchetype,
  CompetitionTarget,
  StageRaceTeamRole,
  StageRaceTeamSelection,
  TourDivision,
} from './types.ts';
import { STARTING_GELS } from './nutrition.ts';
import {
  ProRiderDefinition,
  PhenotypeRule,
  PHENOTYPE_RULES,
  TEAM_COLOR_PALETTES,
  NATIONALITY_FLAGS,
  PRO_ROSTER,
} from './rosterData.ts';
import {
  WOMENS_PRO_ROSTER,
  WOMENS_TEAM_COLOR_PALETTES,
  WOMENS_FEATURED_RIDER_IDS,
  WOMENS_EXTRA_NATIONALITY_FLAGS,
} from './womensRosterData.ts';

export const DEFAULT_PLAYER_RIDER_IDS: Record<TourDivision, string> = {
  mens: 'pro-tadej-poga-ar',
  womens: 'wpro-demi-vollering',
};

const RIDER_ID_ALIASES: Record<string, string> = {
  'pro-tadej-pogacar': 'pro-tadej-poga-ar',
  'pro-primoz-roglic': 'pro-primo-rogli-',
};

export function resolveCanonicalRiderId(riderId: string): string {
  return RIDER_ID_ALIASES[riderId] || riderId;
}

export function getDefaultPlayerRiderId(division: TourDivision = 'mens'): string {
  return DEFAULT_PLAYER_RIDER_IDS[division] || DEFAULT_PLAYER_RIDER_IDS.mens;
}

export function inferDivisionFromRiderId(riderId?: string): TourDivision {
  if (riderId && riderId.startsWith('wpro-')) return 'womens';
  return 'mens';
}

export function getRosterForDivision(division: TourDivision = 'mens'): ProRiderDefinition[] {
  return division === 'womens' ? WOMENS_PRO_ROSTER : PRO_ROSTER;
}

export function getTeamPalettesForDivision(
  division: TourDivision = 'mens'
): Record<string, { jersey: string; accent: string; helmet: string }> {
  return division === 'womens' ? WOMENS_TEAM_COLOR_PALETTES : TEAM_COLOR_PALETTES;
}

export function getTeamPalette(
  teamName: string,
  division?: TourDivision
): { jersey: string; accent: string; helmet: string } {
  const fallback = { jersey: '#2563eb', accent: '#fbbf24', helmet: '#1e3a8a' };
  if (division === 'womens') {
    return WOMENS_TEAM_COLOR_PALETTES[teamName] || TEAM_COLOR_PALETTES[teamName] || fallback;
  }
  if (division === 'mens') {
    return TEAM_COLOR_PALETTES[teamName] || WOMENS_TEAM_COLOR_PALETTES[teamName] || fallback;
  }
  return TEAM_COLOR_PALETTES[teamName] || WOMENS_TEAM_COLOR_PALETTES[teamName] || fallback;
}

export function findProRiderById(
  riderId: string,
  division?: TourDivision
): ProRiderDefinition | undefined {
  const canonicalId = resolveCanonicalRiderId(riderId);
  if (division) {
    return getRosterForDivision(division).find((r) => r.id === canonicalId);
  }
  return (
    PRO_ROSTER.find((r) => r.id === canonicalId) ||
    WOMENS_PRO_ROSTER.find((r) => r.id === canonicalId)
  );
}

/**
 * Converts #RRGGBB hex color into CIE L*a*b* coordinates for perceptual contrast checks.
 */
export function hexToLab(hex: string): [number, number, number] {
  const clean = (hex || '#808080').replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  const linearize = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const R = linearize(r);
  const G = linearize(g);
  const B = linearize(b);
  const X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const Y = (R * 0.2126 + G * 0.7152 + B * 0.0722) / 1.0;
  const Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X);
  const fy = f(Y);
  const fz = f(Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function computeColorDeltaE(hex1: string, hex2: string): number {
  const [L1, a1, b1] = hexToLab(hex1);
  const [L2, a2, b2] = hexToLab(hex2);
  return Math.hypot(L1 - L2, a1 - a2, b1 - b2);
}

export function computeKitDistance(
  a: { jersey: string; accent: string; helmet: string },
  b: { jersey: string; accent: string; helmet: string }
): number {
  const dJersey = computeColorDeltaE(a.jersey, b.jersey);
  const dAccent = computeColorDeltaE(a.accent, b.accent);
  const dHelmet = computeColorDeltaE(a.helmet, b.helmet);
  return Math.round((dJersey * 0.65 + dAccent * 0.25 + dHelmet * 0.10) * 10) / 10;
}

export const BASE_W_PRIME_JOULES = 20000;

export interface PhenotypeEvaluation {
  glycogenMultiplier: number;
  glycogenBonusPercent: number;
  sprintBonusPercent: number;
  wPrimeBonusPercent: number;
  wPrimeMax: number;
  maxSprintMultiplier: number; // e.g. 2.0 * (1 + bonus)
  cdaReductionPercent: number; // e.g. 5, 10, 15
  cdaMultiplier: number;       // e.g. 0.95, 0.90, 0.85
  ratingBonus: number;         // e.g. 2.5, 5.0, 7.5
  tendencies: string[];
  matchedRules: PhenotypeRule[];
}

/**
 * Calculates additive phenotype bonuses for single or dual phenotypes (e.g. "GC/Puncheur", "GC/Time Trialist").
 * - Single or dual phenotypes stack bonuses additively.
 * - Base sprint wattage is CP * 2.0, modified by sprint bonus: CP * 2.0 * (1.0 + sum(sprintBonus)).
 * - Base W' balance is 20,000 J, modified by W' bonus: 20000 * (1.0 + sum(wPrimeBonus)).
 * - Glycogen capacity multiplier is 1.0 + sum(glycogenBonus).
 * - Aerodynamic CdA reduction stacks additively (e.g. 5% for GC + 10% for TT = 15% reduction).
 * - Rating bonus stacks additively (e.g. +2.5 for GC, +5 for TT, +2.5 for Track).
 */
export function calculatePhenotypeBonuses(phenotypeString: string): PhenotypeEvaluation {
  if (!phenotypeString) {
    return {
      glycogenMultiplier: 1.0,
      glycogenBonusPercent: 0,
      sprintBonusPercent: 0,
      wPrimeBonusPercent: 0,
      wPrimeMax: BASE_W_PRIME_JOULES,
      maxSprintMultiplier: 2.0,
      cdaReductionPercent: 0,
      cdaMultiplier: 1.0,
      ratingBonus: 0,
      tendencies: [],
      matchedRules: [],
    };
  }

  // Split dual or compound phenotypes like "GC/Puncheur" or "GC/Time Trialist"
  const tokens = phenotypeString
    .split(/[\/,]/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);

  let glycogenBonus = 0.0;
  let sprintBonus = 0.0;
  let wPrimeBonus = 0.0;
  let cdaReduction = 0.0;
  let ratingBonus = 0.0;
  const tendencies: string[] = [];
  const matchedRules: PhenotypeRule[] = [];

  for (const token of tokens) {
    const ruleKey = token.replace(/[^a-z0-9]+/g, '-');
    const rule = PHENOTYPE_RULES[ruleKey] || PHENOTYPE_RULES[token];
    if (rule) {
      matchedRules.push(rule);
      glycogenBonus += rule.glycogenBonus;
      sprintBonus += rule.sprintBonus;
      wPrimeBonus += rule.wPrimeBonus;
      cdaReduction += rule.cdaReduction || 0;
      ratingBonus += rule.ratingBonus || 0;
      if (rule.tendency && !tendencies.includes(rule.tendency)) {
        tendencies.push(rule.tendency);
      }
    }
  }

  const wPrimeMax = Math.round(BASE_W_PRIME_JOULES * (1.0 + wPrimeBonus));
  const glycogenMultiplier = Math.max(0.5, 1.0 + glycogenBonus);
  const maxSprintMultiplier = 2.0 * (1.0 + sprintBonus);
  // Mass-start road bikes use modest aero differences: scale phenotype CdA reduction to 25% (max 3% reduction)
  const scaledCdaReduction = Math.min(0.03, Math.max(0, cdaReduction * 0.25));
  const cdaReductionPercent = Math.round(scaledCdaReduction * 1000) / 10;
  const cdaMultiplier = Math.round((1.0 - scaledCdaReduction) * 10000) / 10000;

  return {
    glycogenMultiplier,
    glycogenBonusPercent: Math.round(glycogenBonus * 100),
    sprintBonusPercent: Math.round(sprintBonus * 100),
    wPrimeBonusPercent: Math.round(wPrimeBonus * 100),
    wPrimeMax,
    maxSprintMultiplier,
    cdaReductionPercent,
    cdaMultiplier,
    ratingBonus,
    tendencies,
    matchedRules,
  };
}

/**
 * Calculates top sprint power for a rider with given CP and phenotype.
 * Default sprint power is strictly CP * 2.0, scaled by the phenotype sprint bonus.
 * e.g. Climber CP 350W -> 700W; Sprinter CP 350W (+100% bonus) -> 1400W.
 */
export function calculateSprintPower(criticalPower: number, phenotypeString: string): number {
  const evalResult = calculatePhenotypeBonuses(phenotypeString);
  return Math.round(criticalPower * evalResult.maxSprintMultiplier);
}

export interface RiderRatingEvaluation {
  fiveMinutePower: number;
  compoundScore: number;
  baseRating: number;
  ratingBonus: number;
  rating: number; // rounded to 1 decimal place, e.g. 40.5 or 95.2
  ratingDisplay: string;
  ratingInt: number;
}

/**
 * Calculates 5-minute power, 5-minute compound score, and rider rating based on cycling physiology research.
 * - 5-Minute Power: CP + (W' / 300)
 * - Compound Score: (5-Minute Power)^2 / weightKg
 * - Rider Rating: (Compound Score / 45) + ratingBonus (scaled out of ~100)
 *
 * Example:
 * 75 kg rider with CP of 300W and total W' of 21,000J:
 * 5-Minute Power: 300 + (21000 / 300) = 370W
 * Compound Score: 370^2 / 75 = 1825.3
 * Rider rating: 1825.3 / 45 = 40.5 (or 40.6)
 */
export function calculateCompoundScore(
  criticalPower: number,
  wPrimeJoules: number,
  weightKg: number,
  ratingBonus: number = 0
): { fiveMinutePower: number; compoundScore: number; rating: number } {
  const weight = Math.max(30, weightKg || 70);
  const fiveMinutePower = criticalPower + (wPrimeJoules / 300);
  const compoundScore = (fiveMinutePower * fiveMinutePower) / weight;
  const rating = (compoundScore / 45) + ratingBonus;

  return {
    fiveMinutePower: Math.round(fiveMinutePower * 10) / 10,
    compoundScore: Math.round(compoundScore * 10) / 10,
    rating: Math.round(rating * 10) / 10,
  };
}

/**
 * Calculates the comprehensive 5-minute compound score rating for any rider.
 * Determines total W' from phenotype modifiers (base 20,000 J + bonuses).
 * Integrates direct aerodynamic rating bonuses (+2.5 for GC, +5 for TT, +2.5 for Track).
 */
export function calculateRiderRating(rider: {
  criticalPower: number;
  weightKg: number;
  phenotype: string;
}): RiderRatingEvaluation {
  const bonuses = calculatePhenotypeBonuses(rider.phenotype);
  const wPrime = bonuses.wPrimeMax;
  const cp = rider.criticalPower;
  const weight = Math.max(30, rider.weightKg || 70);

  const fiveMinutePower = cp + (wPrime / 300);
  const compoundScore = (fiveMinutePower * fiveMinutePower) / weight;
  const baseRating = compoundScore / 45;
  const finalRating = baseRating + bonuses.ratingBonus;
  const roundedRating = Math.round(finalRating * 10) / 10;

  return {
    fiveMinutePower: Math.round(fiveMinutePower * 10) / 10,
    compoundScore: Math.round(compoundScore * 10) / 10,
    baseRating: Math.round(baseRating * 10) / 10,
    ratingBonus: bonuses.ratingBonus,
    rating: roundedRating,
    ratingDisplay: roundedRating.toFixed(1),
    ratingInt: Math.round(finalRating),
  };
}

/**
 * Maps complex phenotype strings to standard legacy archetype for backward compatibility.
 */
export function mapPhenotypeToLegacyArchetype(phenotypeString: string): RiderArchetype {
  const lower = phenotypeString.toLowerCase();
  if (lower.includes('sprinter')) return 'sprinter';
  if (lower.includes('climber')) return 'climber';
  if (lower.includes('puncheur')) return 'puncheur';
  if (lower.includes('rouleur') || lower.includes('time trialist')) return 'rouleur';
  return 'all-rounder';
}

/**
 * Checks if a rider has a given phenotype (case-insensitive substring or token check).
 */
export function hasPhenotype(
  rider: { phenotype?: string },
  target: string
): boolean {
  if (!rider.phenotype) return false;
  const parts = rider.phenotype.toLowerCase().split(/[\/,]/).map((s) => s.trim());
  const tgt = target.toLowerCase().trim();
  return parts.some((p) => p === tgt || p.includes(tgt));
}

/**
 * Get country flag emoji for nationality code.
 */
export function getCountryFlag(nationality: string): string {
  const code = (nationality || '').toUpperCase().trim();
  return NATIONALITY_FLAGS[code] || WOMENS_EXTRA_NATIONALITY_FLAGS[code] || '🏁';
}

/**
 * Creates a full live RiderState from a ProRiderDefinition.
 */
export function createRiderStateFromPro(
  pro: ProRiderDefinition,
  isPlayer: boolean,
  bib: number,
  startDistance: number = 0,
  isRival: boolean = false,
  preserveProId: boolean = false,
  division?: TourDivision
): RiderState {
  const bonuses = calculatePhenotypeBonuses(pro.phenotype);
  const sprintWatts = Math.round(pro.criticalPower * bonuses.maxSprintMultiplier);
  const ratingInfo = calculateRiderRating(pro);
  const resolvedDivision = division ?? inferDivisionFromRiderId(pro.id);
  const teamPalette = getTeamPalette(pro.team, resolvedDivision);

  // Aerodynamic CdA based realistically on body weight and stature, scaled by phenotype CdA reduction
  const rawCda = Math.max(0.26, Math.min(0.35, 0.27 + (pro.weightKg - 60) * 0.0022));
  const cdaBase = Math.round(rawCda * bonuses.cdaMultiplier * 10000) / 10000;

  // Realistic skin tones
  const skinTones = ['#fed7aa', '#fcd34d', '#fdba74', '#fbcfe8', '#d97706', '#b45309'];
  const skinTone = skinTones[(bib + pro.age) % skinTones.length];

  return {
    id: isPlayer && !preserveProId ? 'player' : pro.id,
    name: pro.name,
    bib,
    isPlayer,
    archetype: mapPhenotypeToLegacyArchetype(pro.phenotype),
    phenotype: pro.phenotype,
    team: pro.team,
    nationality: pro.nationality,
    jerseyColor: teamPalette.jersey,
    accentColor: teamPalette.accent,
    helmetColor: teamPalette.helmet,
    skinTone,

    // Physiological specifications
    weightKg: pro.weightKg,
    bikeWeightKg: 7.8, // UCI compliant race rig
    criticalPower: pro.criticalPower,
    wPrimeMax: bonuses.wPrimeMax,
    cdaBase,
    maxSprintPower: sprintWatts,
    glycogenMultiplier: bonuses.glycogenMultiplier,
    rating: ratingInfo.rating,
    compoundScore: ratingInfo.compoundScore,
    fiveMinutePower: ratingInfo.fiveMinutePower,
    cdaReductionPercent: bonuses.cdaReductionPercent,
    ratingBonus: bonuses.ratingBonus,
    isRival,

    // Live race telemetry
    distance: startDistance,
    speed: 8.5,
    power: Math.round(pro.criticalPower * 0.72),
    cadence: 90,
    wPrimeBal: bonuses.wPrimeMax,
    glycogenPercent: 100,
    heartRate: 130,
    posture: 'hoods',
    controlMode: 'tactical',
    targetRole: 'draft',
    targetPower: Math.round(pro.criticalPower * 0.72),
    draftBenefit: 0.25,
    currentGradient: 0.01,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 1.0,
    gelsRemaining: STARTING_GELS,
    gelCooldown: 0,
    nextFeedStationIndex: 0,
    harmony: 100,
    attackCooldown: 0,

    // Visual sprite state
    pedalAngle: 0,
    laneOffset: (bib % 5 - 2) * 0.15,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
  };
}

export type PelotonMakeup = 'grand-tour' | 'rivals' | 'random' | 'team';

export interface PelotonConfig {
  playerRiderId?: string;
  pelotonSize?: number; // 8 to 150, default 25
  makeup?: PelotonMakeup; // 'grand-tour' | 'rivals' | 'random' | 'team'
  division?: TourDivision;
}

/**
 * Extracts normalized individual phenotype tokens from a rider's phenotype string.
 * e.g. "GC / Puncheur / Time Trialist" -> ["gc", "puncheur", "time trialist"]
 */
export function extractPhenotypeTokens(phenotype: string): string[] {
  if (!phenotype) return [];
  return phenotype
    .toLowerCase()
    .split(/[\/,+&]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Checks whether two riders share at least 1 phenotype in common.
 */
export function sharesPhenotypeWith(phenotypeA: string, phenotypeB: string): boolean {
  const tokensA = new Set(extractPhenotypeTokens(phenotypeA));
  const tokensB = extractPhenotypeTokens(phenotypeB);
  return tokensB.some((t) => tokensA.has(t));
}

/**
 * Scored candidate evaluation for rival selection.
 */
export interface ScoredRivalCandidate {
  pro: ProRiderDefinition;
  rating: number;
  sharesPhenotype: boolean;
  ratingDiff: number;
  tieBreaker: number;
}

/**
 * Selects up to `targetCount` (normally 10) rivals for the player rider using a multi-tier rating bracket:
 * 1. Look at all opponents sharing >= 1 phenotype with the player within +/- 4.0 rating points.
 *    If >= targetCount, choose the ones closest in rating difference (with random tie-breaking).
 * 2. If < targetCount within +/- 4.0 points, expand to +/- 10.0 rating points for phenotype-sharing opponents,
 *    and pick the closest in rating difference.
 * 3. If still < targetCount within +/- 10.0 points, take all phenotype matches in that bracket and fill
 *    the remaining spots with riders from the entire roster closest in rating difference to the player rider.
 */
export function selectRivalsForPlayer(
  playerDef: ProRiderDefinition,
  opponentPool: ProRiderDefinition[],
  playerRating: number,
  targetCount: number = 10,
  randomFn: () => number = Math.random
): Array<{ pro: ProRiderDefinition; rating: number; sharesPhenotype: boolean; ratingDiff: number }> {
  const scored: ScoredRivalCandidate[] = opponentPool.map((pro) => {
    const ratingInfo = calculateRiderRating(pro);
    const diff = Math.round(Math.abs(ratingInfo.rating - playerRating) * 10) / 10;
    const sharesPhenotype = sharesPhenotypeWith(playerDef.phenotype, pro.phenotype);
    return {
      pro,
      rating: ratingInfo.rating,
      sharesPhenotype,
      ratingDiff: diff,
      tieBreaker: randomFn(),
    };
  });

  const compareByDiff = (a: ScoredRivalCandidate, b: ScoredRivalCandidate) => {
    const d = a.ratingDiff - b.ratingDiff;
    if (Math.abs(d) > 0.001) return d;
    return a.tieBreaker - b.tieBreaker;
  };

  // Bracket 1: Shared phenotype within +/- 4.0 rating points
  const bracket1 = scored
    .filter((s) => s.sharesPhenotype && s.ratingDiff <= 4.0)
    .sort(compareByDiff);

  if (bracket1.length >= targetCount) {
    return bracket1.slice(0, targetCount);
  }

  // Bracket 2: Expand to +/- 10.0 rating points
  const bracket2 = scored
    .filter((s) => s.sharesPhenotype && s.ratingDiff <= 10.0)
    .sort(compareByDiff);

  if (bracket2.length >= targetCount) {
    return bracket2.slice(0, targetCount);
  }

  // Shortfall Fallback: take all bracket2 phenotype matches, then fill remaining spots up to targetCount
  // with riders from the entire roster closest in rating difference to the player rider
  const bracket2Ids = new Set(bracket2.map((s) => s.pro.id));
  const fallback = scored
    .filter((s) => !bracket2Ids.has(s.pro.id))
    .sort(compareByDiff);

  const needed = targetCount - bracket2.length;
  const combined = [...bracket2, ...fallback.slice(0, needed)];
  return combined;
}

export function randomizeStartingGrid(peloton: RiderState[]): RiderState[] {
  const n = peloton.length;
  const slots = Array.from({ length: n }, (_, idx) => ({
    distance: Math.round(idx * 0.7 * 100) / 100,
    laneOffset: ((idx % 5) - 2) * 0.15,
  }));

  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }

  for (let i = 0; i < n; i++) {
    peloton[i].distance = slots[i].distance;
    peloton[i].laneOffset = slots[i].laneOffset;
  }

  return peloton;
}

/**
 * Creates a configured peloton based on user choices:
 * - Peloton Size: 8 to 150 riders (default 25)
 * - Competitor Makeup:
 *   1) 'grand-tour': Picks the top-rated riders across the global roster.
 *   2) 'rivals': Picks the best rivals in the player's rating bracket (+/- 4 or +/- 10) sharing >=1 phenotype,
 *      plus remaining riders rated <= player rider (preferring matching phenotype).
 *   3) 'random': Completely random draw from 520+ WorldTour riders.
 */
export function createConfiguredPeloton(config: PelotonConfig = {}): RiderState[] {
  const pelotonSize = Math.max(8, Math.min(150, config.pelotonSize ?? 25));
  const makeup: PelotonMakeup = config.makeup || 'rivals';
  const division: TourDivision =
    config.division ?? inferDivisionFromRiderId(config.playerRiderId);
  const roster = getRosterForDivision(division);
  const playerRiderId = resolveCanonicalRiderId(
    config.playerRiderId || getDefaultPlayerRiderId(division)
  );

  // 1. Locate player rider definition inside the active division roster
  let playerDef = roster.find((r) => r.id === playerRiderId);
  if (!playerDef) {
    playerDef =
      roster.find((r) => r.id === getDefaultPlayerRiderId(division)) || roster[0];
  }
  const playerRating = calculateRiderRating(playerDef).rating;
  const playerPhenotype = playerDef.phenotype;

  // 2. Full opponent pool (excluding chosen player rider)
  const opponentPool = roster.filter((r) => r.id !== playerDef.id);

  // Score all opponents
  const scoredOpponents = opponentPool.map((pro) => {
    const ratingInfo = calculateRiderRating(pro);
    const sharesPhenotype = sharesPhenotypeWith(playerPhenotype, pro.phenotype);
    return {
      pro,
      rating: ratingInfo.rating,
      sharesPhenotype,
      ratingDiff: Math.abs(ratingInfo.rating - playerRating),
      tieBreaker: Math.random(),
    };
  });

  const totalOpponentsNeeded = pelotonSize - 1;
  let chosenOpponents: Array<{ pro: ProRiderDefinition; isRival: boolean }> = [];

  if (makeup === 'grand-tour') {
    // Grand Tour Stage: Picks the top-rated racers based on the number of competitors selected
    const sortedByRating = [...scoredOpponents].sort((a, b) => b.rating - a.rating);
    const selected = sortedByRating.slice(0, totalOpponentsNeeded);
    chosenOpponents = selected.map((item, index) => ({
      pro: item.pro,
      isRival: index < 10,
    }));
  } else if (makeup === 'rivals') {
    // Rivals Race:
    // 1) 10 best rivals selected via multi-tier rating bracket algorithm
    const targetRivalsCount = Math.min(10, totalOpponentsNeeded);
    const top10Rivals = selectRivalsForPlayer(playerDef, opponentPool, playerRating, targetRivalsCount);

    const rivalIdSet = new Set(top10Rivals.map((r) => r.pro.id));
    const remainingCount = totalOpponentsNeeded - top10Rivals.length;

    // 2) Remaining riders rated equal to or below the player rider, with a preference for same phenotype
    const eligibleSupporting = scoredOpponents.filter(
      (item) => !rivalIdSet.has(item.pro.id) && item.rating <= playerRating
    );

    // Sort: preference for same phenotype (true first), then descending by rating (closest to player level)
    eligibleSupporting.sort((a, b) => {
      if (a.sharesPhenotype !== b.sharesPhenotype) {
        return a.sharesPhenotype ? -1 : 1;
      }
      const ratingDiff = b.rating - a.rating;
      if (Math.abs(ratingDiff) > 0.001) return ratingDiff;
      return a.tieBreaker - b.tieBreaker;
    });

    let supportingRiders = eligibleSupporting.slice(0, remainingCount);

    // If there aren't enough riders rated <= playerRating, fill from other opponents sorted by lowest rating
    if (supportingRiders.length < remainingCount) {
      const chosenSupportingIds = new Set(supportingRiders.map((r) => r.pro.id));
      const backupPool = scoredOpponents
        .filter((item) => !rivalIdSet.has(item.pro.id) && !chosenSupportingIds.has(item.pro.id))
        .sort((a, b) => a.rating - b.rating);
      supportingRiders = [
        ...supportingRiders,
        ...backupPool.slice(0, remainingCount - supportingRiders.length),
      ];
    }

    chosenOpponents = [
      ...top10Rivals.map((r) => ({ pro: r.pro, isRival: true })),
      ...supportingRiders.map((r) => ({ pro: r.pro, isRival: false })),
    ];
  } else if (makeup === 'team') {
    // Team Race: 6 teams of 5 riders each (30 riders total)
    // 1) Choose 5 of the best rivals from 5 different teams (distinct from player's team)
    //    that each have at least 4 teammates available in the roster
    const teamCounts = new Map<string, number>();
    for (const item of scoredOpponents) {
      teamCounts.set(item.pro.team, (teamCounts.get(item.pro.team) || 0) + 1);
    }

    const rivalPool = selectRivalsForPlayer(playerDef, opponentPool, playerRating, 30);
    const rivalLeaders: { pro: ProRiderDefinition; rating: number }[] = [];
    const usedTeams = new Set<string>([playerDef.team]);
    const usedIds = new Set<string>([playerDef.id]);

    for (const candidate of rivalPool) {
      if (rivalLeaders.length >= 5) break;
      const teammatesAvailable = (teamCounts.get(candidate.pro.team) || 0) - 1;
      if (!usedTeams.has(candidate.pro.team) && teammatesAvailable >= 4) {
        rivalLeaders.push(candidate);
        usedTeams.add(candidate.pro.team);
        usedIds.add(candidate.pro.id);
      }
    }
    // Fallback if fewer than 5 distinct teams in rivalPool
    if (rivalLeaders.length < 5) {
      for (const candidate of scoredOpponents) {
        if (rivalLeaders.length >= 5) break;
        const teammatesAvailable = (teamCounts.get(candidate.pro.team) || 0) - 1;
        if (!usedIds.has(candidate.pro.id) && !usedTeams.has(candidate.pro.team) && teammatesAvailable >= 4) {
          rivalLeaders.push(candidate);
          usedTeams.add(candidate.pro.team);
          usedIds.add(candidate.pro.id);
        }
      }
    }

    // 2) For each of the 6 leaders (player + 5 rival leaders), pick 4 domestiques from their actual team closest in rating
    const allLeaders = [
      { pro: playerDef, rating: playerRating, isPlayer: true },
      ...rivalLeaders.map((r) => ({ pro: r.pro, rating: r.rating, isPlayer: false })),
    ];

    const peloton: RiderState[] = [];
    let bibCounter = 1;

    // Player is Bib #1
    const playerRider = createRiderStateFromPro(playerDef, true, bibCounter++, 0, false, false, division);
    playerRider.teamRole = 'leader';
    playerRider.teamTarget = inferCompetitionTargetFromPhenotype(playerDef.phenotype);
    playerRider.isUserTeam = true;
    playerRider.raceMode = 'team';
    peloton.push(playerRider);

    // Add 5 rival leaders
    for (const leader of rivalLeaders) {
      const idx = bibCounter - 1;
      const leaderRider = createRiderStateFromPro(leader.pro, false, bibCounter++, idx * 0.7, true, false, division);
      leaderRider.teamRole = 'leader';
      leaderRider.teamTarget = inferCompetitionTargetFromPhenotype(leader.pro.phenotype);
      leaderRider.isUserTeam = false;
      leaderRider.raceMode = 'team';
      peloton.push(leaderRider);
    }

    // Pick 4 closest-rated domestiques from each leader's actual team
    for (const leader of allLeaders) {
      const available = scoredOpponents
        .filter((item) => !usedIds.has(item.pro.id) && item.pro.team === leader.pro.team)
        .sort((a, b) => Math.abs(a.rating - leader.rating) - Math.abs(b.rating - leader.rating));

      const domestiques = available.slice(0, 4);
      const attackerIdx = !leader.isPlayer && domestiques.length > 0
        ? Math.floor(Math.random() * domestiques.length)
        : -1;
      domestiques.forEach((dom, domIdx) => {
        usedIds.add(dom.pro.id);
        const idx = bibCounter - 1;
        const domRider = createRiderStateFromPro(dom.pro, false, bibCounter++, idx * 0.7, false, false, division);
        domRider.teamRole = 'domestique';
        domRider.isUserTeam = leader.isPlayer;
        domRider.raceMode = 'team';
        if (domIdx === attackerIdx) {
          domRider.isTeamAttacker = true;
          domRider.teamAttacksRemaining = 2;
        }
        peloton.push(domRider);
      });
    }

    return randomizeStartingGrid(peloton);
  } else {
    // Random Mix: Completely random selection across all WorldTour riders
    const shuffled = [...scoredOpponents];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const selected = shuffled.slice(0, totalOpponentsNeeded);
    const sortedInRandom = [...selected].sort((a, b) => b.rating - a.rating);
    const top10Ids = new Set(sortedInRandom.slice(0, 10).map((r) => r.pro.id));

    chosenOpponents = selected.map((item) => ({
      pro: item.pro,
      isRival: top10Ids.has(item.pro.id),
    }));
  }

  // Build peloton array
  const peloton: RiderState[] = [];

  // 1. Player rider at Bib #1
  const pRider = createRiderStateFromPro(playerDef, true, 1, 0, false, false, division);
  pRider.raceMode = makeup;
  peloton.push(pRider);

  // 2. Opponents at Bibs #2 through #pelotonSize
  chosenOpponents.forEach((item, index) => {
    const bib = index + 2;
    const initialGap = (index + 1) * 0.7;
    const opp = createRiderStateFromPro(item.pro, false, bib, initialGap, item.isRival, false, division);
    opp.raceMode = makeup;
    peloton.push(opp);
  });

  return randomizeStartingGrid(peloton);
}

/**
 * Creates a competitive 20-rider peloton consisting of:
 * - 1 player selected rider (Bib #1)
 * - 10 competitive peer rivals closely matched to the player's 5-minute compound score rating (Bibs #2-#11)
 * - 9 random WorldTour wildcard riders for variety and peloton diversity (Bibs #12-#20)
 */
export function createPeloton(
  playerRiderId: string = 'pro-tadej-pogacar',
  division?: TourDivision
): RiderState[] {
  return createConfiguredPeloton({
    playerRiderId,
    pelotonSize: 20,
    makeup: 'rivals',
    division,
  });
}

/**
 * Featured star riders for quick selection in the modal.
 */
export const FEATURED_RIDER_IDS = [
  'pro-tadej-poga-ar',
  'pro-jonas-vingegaard',
  'pro-wout-van-aert',
  'pro-mathieu-van-der-poel',
  'pro-remco-evenepoel',
  'pro-primo-rogli-',
  'pro-jasper-philipsen',
];

/**
 * Returns featured riders from the active division roster with attached rating metadata.
 */
export function getFeaturedProRiders(division: TourDivision = 'mens'): ProRiderDefinition[] {
  const roster = getRosterForDivision(division);
  const featuredIds = division === 'womens' ? WOMENS_FEATURED_RIDER_IDS : FEATURED_RIDER_IDS;
  const result: ProRiderDefinition[] = [];
  for (const id of featuredIds) {
    const found = roster.find((r) => r.id === id);
    if (found) {
      const ratingInfo = calculateRiderRating(found);
      result.push({
        ...found,
        rating: ratingInfo.rating,
        compoundScore: ratingInfo.compoundScore,
        fiveMinutePower: ratingInfo.fiveMinutePower,
      });
    }
  }
  return result;
}

/**
 * Searches, filters, and sorts the active division roster by query string, phenotype category, and sort criteria.
 */
export function searchProRiders(
  query: string,
  phenotypeFilter: string = 'all',
  sortBy: 'rating' | 'cp' | 'sprint' | 'name' = 'rating',
  division: TourDivision = 'mens'
): ProRiderDefinition[] {
  const roster = getRosterForDivision(division);
  const q = (query || '').toLowerCase().trim();
  const filter = (phenotypeFilter || 'all').toLowerCase().trim();

  const filtered = roster.filter((r) => {
    // Phenotype filter match
    if (filter !== 'all') {
      const pheno = r.phenotype.toLowerCase();
      if (!pheno.includes(filter)) return false;
    }

    // Text search query match (rider name, team, nationality)
    if (q.length > 0) {
      const matchName = r.name.toLowerCase().includes(q);
      const matchTeam = r.team.toLowerCase().includes(q);
      const matchNat = r.nationality.toLowerCase().includes(q);
      const matchPheno = r.phenotype.toLowerCase().includes(q);
      if (!matchName && !matchTeam && !matchNat && !matchPheno) return false;
    }

    return true;
  });

  // Attach rating info and sort
  const withRatings = filtered.map((r) => {
    const ratingInfo = calculateRiderRating(r);
    return {
      ...r,
      rating: ratingInfo.rating,
      compoundScore: ratingInfo.compoundScore,
      fiveMinutePower: ratingInfo.fiveMinutePower,
    };
  });

  if (sortBy === 'rating') {
    withRatings.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
  } else if (sortBy === 'cp') {
    withRatings.sort((a, b) => b.criticalPower - a.criticalPower);
  } else if (sortBy === 'sprint') {
    withRatings.sort((a, b) => {
      const sA = calculateSprintPower(a.criticalPower, a.phenotype);
      const sB = calculateSprintPower(b.criticalPower, b.phenotype);
      return sB - sA;
    });
  } else if (sortBy === 'name') {
    withRatings.sort((a, b) => a.name.localeCompare(b.name));
  }

  return withRatings;
}

export interface WorldTourTeamSummary {
  teamName: string;
  riderCount: number;
  top5SumRating: number;
  top5AvgRating: number;
  palette: { jersey: string; accent: string; helmet: string };
  topRiderNames: string[];
}

/**
 * Infers the most natural competition classification target ('gc' | 'kom' | 'sprint')
 * from a rider's phenotype string.
 */
export function inferCompetitionTargetFromPhenotype(phenotype?: string): CompetitionTarget {
  const lower = (phenotype || '').toLowerCase();
  if (lower.includes('sprinter') || lower.includes('lead-out') || lower.includes('track')) {
    return 'sprint';
  }
  if (lower.includes('climber') && !lower.includes('gc')) {
    return 'kom';
  }
  if (lower.includes('climber') && lower.includes('breakaway')) {
    return 'kom';
  }
  return 'gc';
}

/**
 * Lists all WorldTour squads from the specified division roster that meet the minimum rider count (default 5),
 * sorted descending by their Top-5 riders' summed compound ratings (`top5SumRating`).
 */
export function getWorldTourTeamSummaries(
  minRiders: number = 5,
  division: TourDivision = 'mens'
): WorldTourTeamSummary[] {
  const roster = getRosterForDivision(division);
  const byTeam = new Map<string, Array<{ pro: ProRiderDefinition; rating: number }>>();
  for (const pro of roster) {
    const rating = calculateRiderRating(pro).rating;
    const list = byTeam.get(pro.team) || [];
    list.push({ pro, rating });
    byTeam.set(pro.team, list);
  }

  const summaries: WorldTourTeamSummary[] = [];
  for (const [teamName, list] of byTeam.entries()) {
    if (list.length < minRiders) continue;
    const sorted = [...list].sort((a, b) => b.rating - a.rating);
    const top5 = sorted.slice(0, 5);
    const rawSum = top5.reduce((sum, item) => sum + item.rating, 0);
    const top5SumRating = Math.round(rawSum * 10) / 10;
    const top5AvgRating = Math.round((rawSum / top5.length) * 10) / 10;
    const palette = getTeamPalette(teamName, division);
    summaries.push({
      teamName,
      riderCount: sorted.length,
      top5SumRating,
      top5AvgRating,
      palette,
      topRiderNames: top5.slice(0, 3).map((item) => item.pro.name),
    });
  }

  return summaries.sort((a, b) => b.top5SumRating - a.top5SumRating);
}

export function getEffectiveLeaderCount(
  selection?: Pick<StageRaceTeamSelection, 'leaderCount'> | null
): 1 | 2 | 3 {
  if (selection?.leaderCount === 1) return 1;
  if (selection?.leaderCount === 3) return 3;
  return 2;
}

export function getTeamRoleForSlot(
  slotIdx: number,
  leaderCount: 1 | 2 | 3 = 2
): StageRaceTeamRole {
  if (slotIdx === 0) return 'leader';
  if (slotIdx === 1 && leaderCount >= 2) return 'secondary-leader';
  if (slotIdx === 2 && leaderCount >= 3) return 'third-leader';
  return 'domestique';
}

export function isLeaderTeamRole(role?: StageRaceTeamRole): boolean {
  return role === 'leader' || role === 'secondary-leader' || role === 'third-leader';
}

export function promoteRiderSlotInSelection(
  selection: StageRaceTeamSelection,
  fromIdx: number,
  targetRoleIdx: 0 | 1 | 2
): StageRaceTeamSelection {
  const currentCount = getEffectiveLeaderCount(selection);
  const clampedTarget: 0 | 1 | 2 =
    targetRoleIdx === 2 && currentCount < 2 ? 1 : targetRoleIdx;

  if (
    fromIdx < 0 ||
    fromIdx >= selection.riderIds.length ||
    clampedTarget >= selection.riderIds.length
  ) {
    return selection;
  }

  const nextIds = [...selection.riderIds];
  if (fromIdx !== clampedTarget) {
    const tmp = nextIds[clampedTarget];
    nextIds[clampedTarget] = nextIds[fromIdx];
    nextIds[fromIdx] = tmp;
  }

  let nextCount: 1 | 2 | 3 = currentCount;
  if (clampedTarget === 1 && currentCount < 2) {
    nextCount = 2;
  } else if (clampedTarget === 2 && currentCount < 3) {
    nextCount = 3;
  }

  let nextThirdTarget = selection.thirdLeaderTarget;
  if (nextCount === 3 && !nextThirdTarget) {
    const promotedPro = findProRiderById(nextIds[2], selection.division);
    let inferred = inferCompetitionTargetFromPhenotype(promotedPro?.phenotype);
    const used = new Set([selection.leaderTarget, selection.secondaryLeaderTarget]);
    if (used.has(inferred)) {
      inferred = (['kom', 'sprint', 'gc'] as CompetitionTarget[]).find((t) => !used.has(t)) || inferred;
    }
    nextThirdTarget = inferred;
  }

  return {
    ...selection,
    riderIds: nextIds,
    leaderCount: nextCount,
    thirdLeaderTarget: nextThirdTarget || selection.thirdLeaderTarget || 'kom',
  };
}

export function demoteLeaderSlotInSelection(
  selection: StageRaceTeamSelection,
  slotIdx: 1 | 2
): StageRaceTeamSelection {
  const currentCount = getEffectiveLeaderCount(selection);
  if (slotIdx === 2) {
    if (currentCount < 3) return selection;
    return {
      ...selection,
      leaderCount: 2,
    };
  }

  // Demoting slot 1 (L2)
  if (currentCount < 2) return selection;
  if (currentCount === 2) {
    return {
      ...selection,
      leaderCount: 1,
    };
  }

  // currentCount === 3: move L3 (index 2) into L2 (index 1) and move demoted L2 into index 2 (DOM 1)
  const nextIds = [...selection.riderIds];
  const demotedId = nextIds[1];
  nextIds[1] = nextIds[2];
  nextIds[2] = demotedId;

  const promotedThirdTarget = selection.thirdLeaderTarget || 'kom';
  const previousSecondaryTarget = selection.secondaryLeaderTarget;

  return {
    ...selection,
    riderIds: nextIds,
    leaderCount: 2,
    secondaryLeaderTarget: promotedThirdTarget,
    thirdLeaderTarget: previousSecondaryTarget,
  };
}

export const DEFAULT_TEAM_RACE_TEAM_COUNT = 6;

export function getMaxEligibleTeamCount(division: TourDivision = 'mens'): number {
  return getWorldTourTeamSummaries(5, division).length;
}

export function clampTeamRaceCount(
  teamCount: number | undefined,
  division: TourDivision = 'mens'
): number {
  const maxTeams = Math.max(2, getMaxEligibleTeamCount(division));
  const raw =
    typeof teamCount === 'number' && Number.isFinite(teamCount)
      ? Math.round(teamCount)
      : DEFAULT_TEAM_RACE_TEAM_COUNT;
  return Math.max(2, Math.min(maxTeams, raw));
}

export function getTeamCountPresets(division: TourDivision = 'mens'): number[] {
  const maxTeams = Math.max(2, getMaxEligibleTeamCount(division));
  const candidates = [6, 8, 12, 16, maxTeams].filter((n) => n >= 2 && n <= maxTeams);
  return Array.from(new Set(candidates)).sort((a, b) => a - b);
}

/**
 * Builds a sensible default 5-rider StageRaceTeamSelection centered on a preferred rider's squad
 * (falling back cleanly to UAE Team Emirates XRG or the strongest eligible team).
 */
export function buildDefaultStageRaceTeamSelection(
  preferredRiderId?: string,
  divisionArg?: TourDivision
): StageRaceTeamSelection {
  const division: TourDivision =
    divisionArg ?? inferDivisionFromRiderId(preferredRiderId);
  const roster = getRosterForDivision(division);
  const fallbackId = getDefaultPlayerRiderId(division);
  const resolvedPreferredId = preferredRiderId
    ? resolveCanonicalRiderId(preferredRiderId)
    : undefined;
  const preferred =
    (resolvedPreferredId ? roster.find((r) => r.id === resolvedPreferredId) : undefined) ||
    roster.find((r) => r.id === fallbackId) ||
    roster[0];

  const summaries = getWorldTourTeamSummaries(5, division);
  const preferredTeamHasFive = summaries.some((s) => s.teamName === preferred.team);
  const teamName = preferredTeamHasFive ? preferred.team : summaries[0].teamName;

  const teamRiders = roster
    .filter((r) => r.team === teamName)
    .map((pro) => ({ pro, rating: calculateRiderRating(pro).rating }))
    .sort((a, b) => b.rating - a.rating);

  const chosenWithSprinter = selectGrandTourTop5WithSprinter(
    teamRiders,
    preferredTeamHasFive ? preferred.id : undefined
  );
  const chosen = chosenWithSprinter.map((item) => item.pro);

  const slot0 = chosen[0];
  const slot1 = chosen[1];
  const slot2 = chosen[2];
  const leaderTarget = inferCompetitionTargetFromPhenotype(slot0?.phenotype);
  let secondaryLeaderTarget = inferCompetitionTargetFromPhenotype(slot1?.phenotype);
  if (leaderTarget === 'gc' && secondaryLeaderTarget === 'gc') {
    const sprinterTeammate = chosen.find((r, i) => i > 0 && hasPhenotype(r, 'sprinter'));
    if (sprinterTeammate && slot1?.id === sprinterTeammate.id) {
      secondaryLeaderTarget = 'sprint';
    } else if (slot1 && (hasPhenotype(slot1, 'climber') || hasPhenotype(slot1, 'breakaway'))) {
      secondaryLeaderTarget = 'kom';
    } else if (slot1 && (hasPhenotype(slot1, 'classics') || hasPhenotype(slot1, 'lead-out'))) {
      secondaryLeaderTarget = 'sprint';
    }
  }

  let thirdLeaderTarget = inferCompetitionTargetFromPhenotype(slot2?.phenotype);
  const usedTargets = new Set([leaderTarget, secondaryLeaderTarget]);
  if (usedTargets.has(thirdLeaderTarget)) {
    const remainingTargets: CompetitionTarget[] = ['kom', 'sprint', 'gc'];
    const distinct = remainingTargets.find((t) => !usedTargets.has(t));
    if (distinct) thirdLeaderTarget = distinct;
  }

  return {
    division,
    teamName,
    riderIds: chosen.map((r) => r.id),
    leaderCount: 2,
    leaderTarget,
    secondaryLeaderTarget,
    thirdLeaderTarget,
    opponentMode: 'rival-match',
    teamCount: DEFAULT_TEAM_RACE_TEAM_COUNT,
  };
}

function getTargetAffinityPenalty(pro: ProRiderDefinition, target: CompetitionTarget): number {
  const p = pro.phenotype.toLowerCase();
  if (target === 'sprint') {
    if (p.includes('sprinter') || p.includes('lead-out') || p.includes('track')) return 0;
    if (p.includes('classics') || p.includes('puncheur')) return 4.5;
    return 11.0;
  }
  if (target === 'kom') {
    if (p.includes('climber') || p.includes('gc')) return 0;
    if (p.includes('puncheur') || p.includes('breakaway')) return 4.0;
    return 10.5;
  }
  // 'gc'
  if (p.includes('gc') || p.includes('time trialist') || p.includes('climber')) return 0;
  if (p.includes('puncheur') || p.includes('rouleur') || p.includes('all-rounder')) return 3.5;
  return 9.5;
}

interface MatchedRivalSquad {
  teamName: string;
  totalError: number;
  slots: Array<{
    pro: ProRiderDefinition;
    rating: number;
    role: StageRaceTeamRole;
    target?: CompetitionTarget;
    isRival: boolean;
  }>;
}

function matchCandidateTeamToUserSlots(
  teamName: string,
  teamPool: Array<{ pro: ProRiderDefinition; rating: number }>,
  userSlots: Array<{
    rating: number;
    target?: CompetitionTarget;
  }>,
  leaderCount: 1 | 2 | 3
): MatchedRivalSquad {
  const sorted = [...teamPool].sort((a, b) => b.rating - a.rating);
  const candidates = sorted.slice(0, Math.min(sorted.length, 9));
  const l1Target = userSlots[0]?.target || 'gc';
  const l2Target = userSlots[1]?.target || 'gc';
  const l3Target = userSlots[2]?.target || 'kom';

  let bestError = Infinity;
  let bestLeaderIndices: number[] = [0];

  if (leaderCount === 1) {
    let bestIdx = 0;
    for (let i = 0; i < candidates.length; i++) {
      const l1 = candidates[i];
      const err =
        Math.abs(l1.rating - userSlots[0].rating) * 1.15 +
        getTargetAffinityPenalty(l1.pro, l1Target);
      if (err < bestError) {
        bestError = err;
        bestIdx = i;
      }
    }
    bestLeaderIndices = [bestIdx];
  } else if (leaderCount === 2) {
    let bestPair: [number, number] = [0, Math.min(1, candidates.length - 1)];
    for (let i = 0; i < candidates.length; i++) {
      const l1 = candidates[i];
      const l1Err =
        Math.abs(l1.rating - userSlots[0].rating) * 1.15 +
        getTargetAffinityPenalty(l1.pro, l1Target);

      for (let j = 0; j < candidates.length; j++) {
        if (i === j) continue;
        const l2 = candidates[j];
        const l2Err =
          Math.abs(l2.rating - (userSlots[1]?.rating ?? userSlots[0].rating)) +
          getTargetAffinityPenalty(l2.pro, l2Target);
        const pairErr = l1Err + l2Err;
        if (pairErr < bestError) {
          bestError = pairErr;
          bestPair = [i, j];
        }
      }
    }
    bestLeaderIndices = bestPair;
  } else {
    let bestTriple: [number, number, number] = [
      0,
      Math.min(1, candidates.length - 1),
      Math.min(2, candidates.length - 1),
    ];
    for (let i = 0; i < candidates.length; i++) {
      const l1 = candidates[i];
      const l1Err =
        Math.abs(l1.rating - userSlots[0].rating) * 1.15 +
        getTargetAffinityPenalty(l1.pro, l1Target);

      for (let j = 0; j < candidates.length; j++) {
        if (i === j) continue;
        const l2 = candidates[j];
        const l2Err =
          Math.abs(l2.rating - (userSlots[1]?.rating ?? userSlots[0].rating)) +
          getTargetAffinityPenalty(l2.pro, l2Target);

        for (let k = 0; k < candidates.length; k++) {
          if (k === i || k === j) continue;
          const l3 = candidates[k];
          const l3Err =
            Math.abs(l3.rating - (userSlots[2]?.rating ?? userSlots[0].rating)) * 0.95 +
            getTargetAffinityPenalty(l3.pro, l3Target);
          const tripleErr = l1Err + l2Err + l3Err;
          if (tripleErr < bestError) {
            bestError = tripleErr;
            bestTriple = [i, j, k];
          }
        }
      }
    }
    bestLeaderIndices = bestTriple;
  }

  const pickedLeaderCandidates = bestLeaderIndices.map((idx) => candidates[idx]).filter(Boolean);
  const usedIds = new Set(pickedLeaderCandidates.map((c) => c.pro.id));
  const remaining = sorted.filter((c) => !usedIds.has(c.pro.id));

  // Match remaining (5 - leaderCount) domestiques to user domestique slots by closest rating
  const domPicked: Array<{ pro: ProRiderDefinition; rating: number }> = [];
  let domError = 0;
  for (let k = leaderCount; k < 5; k++) {
    const targetRating = userSlots[k]?.rating ?? userSlots[0].rating - 4;
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let idx = 0; idx < remaining.length; idx++) {
      const diff = Math.abs(remaining[idx].rating - targetRating);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = idx;
      }
    }
    const chosen = remaining.splice(bestIdx, 1)[0];
    if (chosen) {
      domPicked.push(chosen);
      domError += bestDiff * 0.7;
    }
  }

  const leaderTargets: CompetitionTarget[] = [l1Target, l2Target, l3Target];
  const leaderRoles: StageRaceTeamRole[] = ['leader', 'secondary-leader', 'third-leader'];

  return {
    teamName,
    totalError: bestError + domError,
    slots: [
      ...pickedLeaderCandidates.map((cand, lIdx) => ({
        pro: cand.pro,
        rating: cand.rating,
        role: leaderRoles[lIdx] || 'domestique',
        target: leaderTargets[lIdx],
        isRival: true,
      })),
      ...domPicked.map((d) => ({
        pro: d.pro,
        rating: d.rating,
        role: 'domestique' as const,
        isRival: false,
      })),
    ],
  };
}

/**
 * Selects 5 riders for a Grand Tour squad from a team's pool of riders.
 * Takes the highest-rated riders, but ensures the team brings its highest-rated
 * sprinter even if they are not ranked in the top 5 overall.
 * If preserveFirstSlotProId is provided (e.g., player's chosen rider), that rider remains in slot 0.
 */
export function selectGrandTourTop5WithSprinter(
  teamPool: Array<{ pro: ProRiderDefinition; rating: number }>,
  preserveFirstSlotProId?: string
): Array<{ pro: ProRiderDefinition; rating: number }> {
  const sorted = [...teamPool].sort((a, b) => b.rating - a.rating);
  if (sorted.length <= 5) return sorted;

  let base5: Array<{ pro: ProRiderDefinition; rating: number }> = [];

  if (preserveFirstSlotProId) {
    const pIdx = sorted.findIndex((item) => item.pro.id === preserveFirstSlotProId);
    if (pIdx !== -1) {
      base5.push(sorted[pIdx]);
      for (const item of sorted) {
        if (base5.length >= 5) break;
        if (item.pro.id !== preserveFirstSlotProId) {
          base5.push(item);
        }
      }
    } else {
      base5 = sorted.slice(0, 5);
    }
  } else {
    base5 = sorted.slice(0, 5);
  }

  // Check if any rider in base5 has 'sprinter' phenotype
  const hasSprinterInBase5 = base5.some((item) => hasPhenotype(item.pro, 'sprinter'));
  if (hasSprinterInBase5) {
    return base5;
  }

  // Find the highest rated rider with 'sprinter' phenotype in the remaining pool
  const base5Ids = new Set(base5.map((b) => b.pro.id));
  const candidateSprinter = sorted.find(
    (item) => !base5Ids.has(item.pro.id) && hasPhenotype(item.pro, 'sprinter')
  );

  if (!candidateSprinter) {
    // If no pure 'sprinter', check for 'lead-out'
    const candidateLeadout = sorted.find(
      (item) => !base5Ids.has(item.pro.id) && hasPhenotype(item.pro, 'lead-out')
    );
    if (!candidateLeadout) return base5;
    base5[4] = candidateLeadout;
    return base5;
  }

  // Replace slot 4 (the 5th rider) with the highest-rated sprinter
  base5[4] = candidateSprinter;
  return base5;
}

/**
 * Fits 1–3 Grand Tour leader roles dynamically to an opponent team's top-5 roster
 * based on individual ratings and phenotype specialization.
 */
function assignGrandTourLeadersForTop5(
  top5: Array<{ pro: ProRiderDefinition; rating: number }>
): Array<{
  pro: ProRiderDefinition;
  rating: number;
  role: StageRaceTeamRole;
  target?: CompetitionTarget;
  isRival: boolean;
}> {
  const slots: Array<{
    pro: ProRiderDefinition;
    rating: number;
    role: StageRaceTeamRole;
    target?: CompetitionTarget;
    isRival: boolean;
  }> = [];

  const leader0 = top5[0];
  const t0 = inferCompetitionTargetFromPhenotype(leader0.pro.phenotype);
  slots.push({
    pro: leader0.pro,
    rating: leader0.rating,
    role: 'leader',
    target: t0,
    isRival: true,
  });

  const usedTargets = new Set<CompetitionTarget>([t0]);
  let activeLeaders = 1;

  for (let idx = 1; idx < top5.length; idx++) {
    const item = top5[idx];
    const inferred = inferCompetitionTargetFromPhenotype(item.pro.phenotype);

    if (idx === 1 && activeLeaders === 1) {
      const hasDistinctSpecialty = !usedTargets.has(inferred);
      const isStrongCoLeader =
        item.rating >= 66.0 ||
        (item.rating >= 60.0 && hasDistinctSpecialty) ||
        (hasDistinctSpecialty && inferred === 'sprint' && item.rating >= 48.0);
      if (isStrongCoLeader) {
        const chosenTarget: CompetitionTarget = hasDistinctSpecialty
          ? inferred
          : hasPhenotype(item.pro, 'sprinter') || hasPhenotype(item.pro, 'classics')
          ? 'sprint'
          : hasPhenotype(item.pro, 'climber')
          ? 'kom'
          : inferred;
        usedTargets.add(chosenTarget);
        activeLeaders = 2;
        slots.push({
          pro: item.pro,
          rating: item.rating,
          role: 'secondary-leader',
          target: chosenTarget,
          isRival: true,
        });
        continue;
      }
    } else if (idx === 2 && activeLeaders === 2) {
      const hasDistinctSpecialty = !usedTargets.has(inferred);
      const isThirdStar =
        (item.rating >= 69.0 && hasDistinctSpecialty) ||
        (item.rating >= 74.0 && leader0.rating - item.rating <= 14.0) ||
        (hasDistinctSpecialty && inferred === 'sprint' && item.rating >= 48.0);
      if (isThirdStar) {
        const remaining: CompetitionTarget[] = ['sprint', 'kom', 'gc'];
        const chosenTarget: CompetitionTarget = hasDistinctSpecialty
          ? inferred
          : remaining.find((t) => !usedTargets.has(t)) || inferred;
        usedTargets.add(chosenTarget);
        activeLeaders = 3;
        slots.push({
          pro: item.pro,
          rating: item.rating,
          role: 'third-leader',
          target: chosenTarget,
          isRival: true,
        });
        continue;
      }
    } else if (activeLeaders < 3 && !usedTargets.has('sprint') && hasPhenotype(item.pro, 'sprinter') && item.rating >= 45.0) {
      // Sprinter brought into the squad: designate as co-leader for sprint stages if slot available
      const role: StageRaceTeamRole = activeLeaders === 1 ? 'secondary-leader' : 'third-leader';
      usedTargets.add('sprint');
      activeLeaders++;
      slots.push({
        pro: item.pro,
        rating: item.rating,
        role,
        target: 'sprint',
        isRival: true,
      });
      continue;
    }

    slots.push({
      pro: item.pro,
      rating: item.rating,
      role: 'domestique',
      isRival: false,
    });
  }

  return slots;
}

/**
 * Builds a complete Stage Race / Team Race peloton (`teamCount` squads x 5 riders, default 6 = 30 riders)
 * from explicit user team selection:
 * - User squad (Bibs #1-#5): Slots 0..(leaderCount-1) = L1..L3 with individual targets; remaining = Domestiques.
 *   All 5 riders retain their unique `pro.id`, have `isUserTeam = true`, and Slot 0 starts with `isPlayer = true`.
 * - Opponent squads (Bibs #6..): `teamCount - 1` rival squads either mirroring player's 1-3 leader count &
 *   specialties (`rival-match`) or fitting 1-3 leaders dynamically from top-5 team rosters (`grand-tour-top5`).
 */
export function createCustomTeamPeloton(
  selection: StageRaceTeamSelection,
  divisionArg?: TourDivision
): RiderState[] {
  const division: TourDivision =
    divisionArg ?? selection.division ?? inferDivisionFromRiderId(selection.riderIds[0]);
  const roster = getRosterForDivision(division);
  const summaries = getWorldTourTeamSummaries(5, division);
  const validTeamName = summaries.some((s) => s.teamName === selection.teamName)
    ? selection.teamName
    : summaries[0].teamName;
  const effectiveLeaderCount = getEffectiveLeaderCount(selection);
  const thirdTarget = selection.thirdLeaderTarget || 'kom';

  const teamRoster = roster
    .filter((r) => r.team === validTeamName)
    .map((pro) => ({ pro, rating: calculateRiderRating(pro).rating }))
    .sort((a, b) => b.rating - a.rating);

  const userPros: ProRiderDefinition[] = [];
  for (const rawId of selection.riderIds) {
    const id = resolveCanonicalRiderId(rawId);
    const found = teamRoster.find((item) => item.pro.id === id)?.pro;
    if (found && !userPros.some((u) => u.id === found.id)) {
      userPros.push(found);
    }
    if (userPros.length >= 5) break;
  }
  for (const item of teamRoster) {
    if (userPros.length >= 5) break;
    if (!userPros.some((u) => u.id === item.pro.id)) {
      userPros.push(item.pro);
    }
  }

  const peloton: RiderState[] = [];
  let bibCounter = 1;

  // 1. User's 5-rider squad (Bibs 1..5)
  const userSlotsMeta = userPros.map((pro, idx) => {
    const rating = calculateRiderRating(pro).rating;
    const role = getTeamRoleForSlot(idx, effectiveLeaderCount);
    const target: CompetitionTarget | undefined =
      role === 'leader'
        ? selection.leaderTarget
        : role === 'secondary-leader'
        ? selection.secondaryLeaderTarget
        : role === 'third-leader'
        ? thirdTarget
        : undefined;

    const rState = createRiderStateFromPro(
      pro,
      idx === 0,
      bibCounter++,
      (bibCounter - 2) * 0.7,
      false,
      true,
      division
    );
    rState.teamRole = role;
    rState.teamTarget = target;
    rState.isUserTeam = true;
    rState.raceMode = 'team';
    peloton.push(rState);

    return { pro, rating, role, target };
  });

  // 2. Build pool of eligible opponent teams (distinct from user team, >= 5 riders)
  const teamPools = new Map<string, Array<{ pro: ProRiderDefinition; rating: number }>>();
  for (const pro of roster) {
    if (pro.team === validTeamName) continue;
    const rating = calculateRiderRating(pro).rating;
    const list = teamPools.get(pro.team) || [];
    list.push({ pro, rating });
    teamPools.set(pro.team, list);
  }

  const eligibleTeams = Array.from(teamPools.entries())
    .filter(([, pool]) => pool.length >= 5);

  const totalTeams = clampTeamRaceCount(selection.teamCount, division);
  const opponentLimit = Math.max(1, totalTeams - 1);

  let chosenRivalSquads: MatchedRivalSquad[] = [];

  if (selection.opponentMode === 'grand-tour-top5') {
    chosenRivalSquads = eligibleTeams
      .map(([teamName, pool]) => {
        const top5 = selectGrandTourTop5WithSprinter(pool);
        const topSum = top5.reduce((sum, item) => sum + item.rating, 0);
        return {
          teamName,
          totalError: -topSum, // negate so ascending sort puts strongest top-5 first
          slots: assignGrandTourLeadersForTop5(top5),
        };
      })
      .sort((a, b) => a.totalError - b.totalError)
      .slice(0, opponentLimit);
  } else {
    // 'rival-match': Compete directly against player's 1-3 leaders and remaining domestiques
    chosenRivalSquads = eligibleTeams
      .map(([teamName, pool]) =>
        matchCandidateTeamToUserSlots(teamName, pool, userSlotsMeta, effectiveLeaderCount)
      )
      .sort((a, b) => a.totalError - b.totalError)
      .slice(0, opponentLimit);
  }

  for (const squad of chosenRivalSquads) {
    const domIndices = squad.slots
      .map((s, idx) => (s.role === 'domestique' ? idx : -1))
      .filter((idx) => idx !== -1);
    const attackerSlotIdx = domIndices.length > 0 ? domIndices[0] : -1;

    squad.slots.forEach((slot, sIdx) => {
      const rState = createRiderStateFromPro(
        slot.pro,
        false,
        bibCounter++,
        (bibCounter - 2) * 0.7,
        slot.isRival,
        true,
        division
      );
      rState.teamRole = slot.role;
      rState.teamTarget = slot.target;
      rState.isUserTeam = false;
      rState.raceMode = 'team';
      if (sIdx === attackerSlotIdx) {
        rState.isTeamAttacker = true;
        rState.teamAttacksRemaining = 2;
      }
      peloton.push(rState);
    });
  }

  return randomizeStartingGrid(peloton);
}

/**
 * Duration (in race simulation seconds) that an explicit player manual/tactical
 * order stays locked on a switched-off teammate before reverting to AI.
 */
export const MANUAL_ORDER_HOLD_SECONDS = 300;

/**
 * Transfers live player control (`isPlayer`) onto a teammate rider (`targetRiderId`).
 * If the previously controlled rider had an explicit player order armed (wattage, tactical role,
 * or wheel follow), they hold that order for 5 minutes (300s race time) before reverting to AI.
 */
export function switchActiveUserRider(
  riders: RiderState[],
  targetRiderId: string,
  options?: { holdDurationSec?: number }
): RiderState | null {
  const currentPlayer = riders.find((r) => r.isPlayer);
  const target = riders.find((r) => r.id === targetRiderId);
  if (!target) return null;

  const isEligible = Boolean(
    target.isUserTeam || (currentPlayer?.team && target.team === currentPlayer.team)
  );
  if (!isEligible) return null;

  const holdDurationSec = options?.holdDurationSec ?? MANUAL_ORDER_HOLD_SECONDS;

  if (currentPlayer && currentPlayer.id !== target.id) {
    currentPlayer.isPlayer = false;
    const hasActiveOrderToHold = Boolean(
      currentPlayer.manualOrderArmed ||
        currentPlayer.controlMode === 'manual' ||
        currentPlayer.followTargetId
    );
    if (hasActiveOrderToHold && !currentPlayer.hasFinished && !currentPlayer.isBonked && holdDurationSec > 0) {
      currentPlayer.manualOrderTimer = holdDurationSec;
      currentPlayer.manualOrderArmed = true;
    } else {
      currentPlayer.controlMode = 'tactical';
      currentPlayer.manualOrderTimer = 0;
      currentPlayer.manualOrderArmed = false;
      if (currentPlayer.targetRole === 'auto') {
        currentPlayer.targetRole = 'draft';
      }
    }
    if (currentPlayer.followTargetId === currentPlayer.id) {
      currentPlayer.followTargetId = null;
    }
  }

  target.isPlayer = true;
  target.manualOrderTimer = 0;
  target.manualOrderArmed = Boolean(
    target.controlMode === 'manual' || target.followTargetId
  );
  if (target.followTargetId === target.id) {
    target.followTargetId = null;
  }

  return target;
}

/**
 * Immediately clears an AI teammate's remaining manual order hold timer and returns
 * them to normal squad tactical AI control.
 */
export function clearRiderManualOrderHold(
  riders: RiderState[],
  riderId: string
): RiderState | null {
  const rider = riders.find((r) => r.id === riderId);
  if (!rider) return null;

  rider.manualOrderTimer = 0;
  rider.manualOrderArmed = false;
  if (!rider.isPlayer) {
    rider.controlMode = 'tactical';
    rider.followTargetId = null;
    if (rider.targetRole === 'auto') {
      rider.targetRole = 'draft';
    }
  }
  return rider;
}


