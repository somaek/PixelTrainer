/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  RiderState,
  RiderArchetype,
  CompetitionTarget,
  CourseRoute,
  CUSTOM_TEAM_SIZE_OPTIONS,
  clampCustomTeamSize,
  getDefaultTeamSizeForDivision,
  getEffectiveSquadSizeForSelection,
  GroupRideSelection,
  MAX_CUSTOM_TEAM_SIZE,
  MENS_DEFAULT_TEAM_SIZE,
  MIN_CUSTOM_TEAM_SIZE,
  StageRaceDefinition,
  StageRaceTeamRole,
  StageRaceTeamSelection,
  TourDivision,
  WOMENS_DEFAULT_TEAM_SIZE,
} from "./types.ts";
import {
  GEL_ABSORPTION_DURATION_SEC,
  MAX_GELS,
  STARTING_GELS,
} from "./nutrition.ts";
import {
  ProRiderDefinition,
  PhenotypeRule,
  PHENOTYPE_RULES,
  TEAM_COLOR_PALETTES,
  NATIONALITY_FLAGS,
  PRO_ROSTER,
} from "./rosterData.ts";
import {
  WOMENS_PRO_ROSTER,
  WOMENS_TEAM_COLOR_PALETTES,
  WOMENS_EXTRA_NATIONALITY_FLAGS,
} from "./womensRosterData.ts";
import {
  selectClosestRatingTeammates,
} from "./groupRide.ts";
import { classifyCourseArchetype } from "./courseArchetype.ts";
import { computeStageLeadershipScore, resolveTeamStagePlan } from "./teamStagePlanner.ts";
import {
  applyUciRatingCeilingToPool,
  classifyTeamTiersFromRatings,
  selectStartlistTeamsByUciCategory,
  type TeamTier,
  type TeamTierInfo,
} from "./teamTiers.ts";
import { resolveUciRaceCategory, type UciRaceCategory } from "./uciCategories.ts";
import {
  buildDomesticNationalChampFillers,
  getMaxWorldChampionshipsPelotonSize,
  getNationalTeamDisplayName,
  getNationalTeamSpec,
  NATIONAL_CHAMPIONSHIPS_MAX_RIDERS,
  NATIONAL_CHAMPIONSHIPS_MIN_RIDERS,
  NationalKitPalette,
  resolveClashFreeNationalPalettes,
  WORLD_CHAMPIONSHIPS_MAX_PER_COUNTRY,
} from "./nationalTeams.ts";
import { appHeavyStorage } from "./appStorage.ts";
import { assignUciBibNumbers } from "./uciBibs.ts";
import {
  applySeasonFatigueToRiders,
  selectSeasonAiTeamSquad,
} from "./season.ts";
import { resolveRiderSkinToneForRender } from "./riderSkinTones.ts";
import { getRiderHeightCm } from "./riderPhysique.ts";

export const DEFAULT_PLAYER_RIDER_IDS: Record<TourDivision, string> = {
  mens: "pro-tadej-poga-ar",
  womens: "wpro-demi-vollering",
};

const RIDER_ID_ALIASES: Record<string, string> = {
  "pro-tadej-pogacar": "pro-tadej-poga-ar",
  "pro-primoz-roglic": "pro-primo-rogli-",
};

export function resolveCanonicalRiderId(riderId: string): string {
  return RIDER_ID_ALIASES[riderId] || riderId;
}

export type TeamKitPalette = { jersey: string; accent: string; helmet: string };

export const CUSTOM_ROSTER_STORAGE_KEYS: Record<TourDivision, string> = {
  mens: "velopixel_custom_roster_mens_v1",
  womens: "velopixel_custom_roster_womens_v1",
};

export const CUSTOM_TEAM_PALETTES_STORAGE_KEYS: Record<TourDivision, string> = {
  mens: "velopixel_custom_team_palettes_mens_v1",
  womens: "velopixel_custom_team_palettes_womens_v1",
};

const customRosterByDivision: Record<TourDivision, ProRiderDefinition[] | null> = {
  mens: null,
  womens: null,
};

const customTeamPalettesByDivision: Record<
  TourDivision,
  Record<string, TeamKitPalette>
> = {
  mens: {},
  womens: {},
};

let customDatabasesInitialized = false;

function hydrateCustomDatabasesFromStorage(): void {
  for (const div of ["mens", "womens"] as TourDivision[]) {
    customRosterByDivision[div] = null;
    customTeamPalettesByDivision[div] = {};
    try {
      const rawRoster = appHeavyStorage.getItem(CUSTOM_ROSTER_STORAGE_KEYS[div]);
      if (rawRoster) {
        const parsed = JSON.parse(rawRoster);
        if (Array.isArray(parsed) && parsed.length > 0) {
          customRosterByDivision[div] = parsed;
        }
      }
    } catch {}
    try {
      const rawPalettes = appHeavyStorage.getItem(CUSTOM_TEAM_PALETTES_STORAGE_KEYS[div]);
      if (rawPalettes) {
        const parsed = JSON.parse(rawPalettes);
        if (parsed && typeof parsed === "object") {
          customTeamPalettesByDivision[div] = parsed;
        }
      }
    } catch {}
  }
}

function ensureCustomDatabasesHydrated(): void {
  if (customDatabasesInitialized) return;
  customDatabasesInitialized = true;
  hydrateCustomDatabasesFromStorage();
}

export function reloadCustomRostersFromStorage(): void {
  customDatabasesInitialized = true;
  hydrateCustomDatabasesFromStorage();
}

export function getDefaultRosterForDivision(
  division: TourDivision = "mens"
): ProRiderDefinition[] {
  return division === "womens" ? WOMENS_PRO_ROSTER : PRO_ROSTER;
}

export function getDefaultTeamPalettesForDivision(
  division: TourDivision = "mens"
): Record<string, TeamKitPalette> {
  return division === "womens" ? WOMENS_TEAM_COLOR_PALETTES : TEAM_COLOR_PALETTES;
}

export function isCustomRosterActiveForDivision(division: TourDivision = "mens"): boolean {
  ensureCustomDatabasesHydrated();
  return Boolean(
    customRosterByDivision[division] && customRosterByDivision[division]!.length > 0
  );
}

export function getCustomTeamPalettesForDivision(
  division: TourDivision = "mens"
): Record<string, TeamKitPalette> {
  ensureCustomDatabasesHydrated();
  return { ...customTeamPalettesByDivision[division] };
}

export function setCustomRosterForDivision(
  division: TourDivision,
  riders: ProRiderDefinition[] | null,
  customPalettes?: Record<string, TeamKitPalette>
): void {
  ensureCustomDatabasesHydrated();
  customRosterByDivision[division] =
    riders && riders.length > 0 ? riders.map((r) => ({ ...r })) : null;
  if (customPalettes !== undefined) {
    customTeamPalettesByDivision[division] = { ...customPalettes };
  }
  try {
    if (customRosterByDivision[division]) {
      appHeavyStorage.setItem(
        CUSTOM_ROSTER_STORAGE_KEYS[division],
        JSON.stringify(customRosterByDivision[division])
      );
    } else {
      appHeavyStorage.removeItem?.(CUSTOM_ROSTER_STORAGE_KEYS[division]);
    }
    if (Object.keys(customTeamPalettesByDivision[division]).length > 0) {
      appHeavyStorage.setItem(
        CUSTOM_TEAM_PALETTES_STORAGE_KEYS[division],
        JSON.stringify(customTeamPalettesByDivision[division])
      );
    } else {
      appHeavyStorage.removeItem?.(CUSTOM_TEAM_PALETTES_STORAGE_KEYS[division]);
    }
  } catch {}
}

export function setCustomTeamPaletteForDivision(
  division: TourDivision,
  teamName: string,
  palette: TeamKitPalette
): void {
  ensureCustomDatabasesHydrated();
  customTeamPalettesByDivision[division] = {
    ...customTeamPalettesByDivision[division],
    [teamName]: { ...palette },
  };
  try {
    appHeavyStorage.setItem(
      CUSTOM_TEAM_PALETTES_STORAGE_KEYS[division],
      JSON.stringify(customTeamPalettesByDivision[division])
    );
  } catch {}
}

export function resetDivisionRosterToDefault(division: TourDivision): void {
  ensureCustomDatabasesHydrated();
  customRosterByDivision[division] = null;
  customTeamPalettesByDivision[division] = {};
  try {
    appHeavyStorage.removeItem?.(CUSTOM_ROSTER_STORAGE_KEYS[division]);
    appHeavyStorage.removeItem?.(CUSTOM_TEAM_PALETTES_STORAGE_KEYS[division]);
  } catch {}
}

export function getDefaultPlayerRiderId(division: TourDivision = "mens"): string {
  const roster = getRosterForDivision(division);
  const preferred = DEFAULT_PLAYER_RIDER_IDS[division] || DEFAULT_PLAYER_RIDER_IDS.mens;
  if (roster.some((r) => r.id === preferred)) {
    return preferred;
  }
  return roster[0]?.id || preferred;
}

export function inferDivisionFromRiderId(riderId?: string): TourDivision {
  if (!riderId) return "mens";
  if (riderId.startsWith("wpro-")) return "womens";
  ensureCustomDatabasesHydrated();
  if (
    customRosterByDivision.womens &&
    customRosterByDivision.womens.some((r) => r.id === riderId)
  ) {
    return "womens";
  }
  return "mens";
}

const ephemeralRosterOverrideByDivision: Record<TourDivision, ProRiderDefinition[] | null> = {
  mens: null,
  womens: null,
};

export function setEphemeralRosterOverride(
  division: TourDivision,
  riders: ProRiderDefinition[] | null
): void {
  ephemeralRosterOverrideByDivision[division] =
    riders && riders.length > 0 ? riders.map((r) => ({ ...r })) : null;
}

export function clearEphemeralRosterOverrides(): void {
  ephemeralRosterOverrideByDivision.mens = null;
  ephemeralRosterOverrideByDivision.womens = null;
}

export function getRosterForDivision(division: TourDivision = "mens"): ProRiderDefinition[] {
  const ephemeral = ephemeralRosterOverrideByDivision[division];
  if (ephemeral && ephemeral.length > 0) {
    return ephemeral;
  }
  ensureCustomDatabasesHydrated();
  const custom = customRosterByDivision[division];
  if (custom && custom.length > 0) {
    return custom;
  }
  return division === "womens" ? WOMENS_PRO_ROSTER : PRO_ROSTER;
}

export function generateDeterministicTeamPalette(teamName: string): TeamKitPalette {
  const PRESET_SWATCHES: TeamKitPalette[] = [
    { jersey: "#e11d48", accent: "#fde047", helmet: "#881337" },
    { jersey: "#0284c7", accent: "#38bdf8", helmet: "#0c4a6e" },
    { jersey: "#16a34a", accent: "#fef08a", helmet: "#14532d" },
    { jersey: "#9333ea", accent: "#f472b6", helmet: "#581c87" },
    { jersey: "#ea580c", accent: "#fde047", helmet: "#7c2d12" },
    { jersey: "#0d9488", accent: "#5eead4", helmet: "#134e4a" },
    { jersey: "#2563eb", accent: "#fbbf24", helmet: "#1e3a8a" },
    { jersey: "#eab308", accent: "#1e293b", helmet: "#713f12" },
    { jersey: "#db2777", accent: "#fbcfe8", helmet: "#831843" },
    { jersey: "#4f46e5", accent: "#a5b4fc", helmet: "#312e81" },
  ];
  let hash = 0;
  const clean = (teamName || "Custom Team").trim();
  for (let i = 0; i < clean.length; i++) {
    hash = (hash * 31 + clean.charCodeAt(i)) >>> 0;
  }
  return { ...PRESET_SWATCHES[hash % PRESET_SWATCHES.length] };
}

export function getTeamPalette(
  teamName: string,
  division?: TourDivision
): TeamKitPalette {
  ensureCustomDatabasesHydrated();
  if (division === "womens") {
    return (
      customTeamPalettesByDivision.womens[teamName] ||
      WOMENS_TEAM_COLOR_PALETTES[teamName] ||
      customTeamPalettesByDivision.mens[teamName] ||
      TEAM_COLOR_PALETTES[teamName] ||
      generateDeterministicTeamPalette(teamName)
    );
  }
  if (division === "mens") {
    return (
      customTeamPalettesByDivision.mens[teamName] ||
      TEAM_COLOR_PALETTES[teamName] ||
      customTeamPalettesByDivision.womens[teamName] ||
      WOMENS_TEAM_COLOR_PALETTES[teamName] ||
      generateDeterministicTeamPalette(teamName)
    );
  }
  return (
    customTeamPalettesByDivision.mens[teamName] ||
    customTeamPalettesByDivision.womens[teamName] ||
    TEAM_COLOR_PALETTES[teamName] ||
    WOMENS_TEAM_COLOR_PALETTES[teamName] ||
    generateDeterministicTeamPalette(teamName)
  );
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
    getRosterForDivision("mens").find((r) => r.id === canonicalId) ||
    getRosterForDivision("womens").find((r) => r.id === canonicalId) ||
    PRO_ROSTER.find((r) => r.id === canonicalId) ||
    WOMENS_PRO_ROSTER.find((r) => r.id === canonicalId)
  );
}

/**
 * Converts #RRGGBB hex color into CIE L*a*b* coordinates for perceptual contrast checks.
 */
export function hexToLab(hex: string): [number, number, number] {
  const clean = (hex || "#808080").replace("#", "");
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
export const BASE_CDA_REFERENCE = 0.285;
export const RATING_COMPOUND_DIVISOR: Record<TourDivision, number> = {
  mens: 42,
  womens: 32,
};
export const OFFICIAL_PHENOTYPES = [
  "Sprinter",
  "Puncheur",
  "Rouleur",
  "All-Rounder",
  "Domestique",
  "Climber",
] as const;
export type OfficialPhenotype = (typeof OFFICIAL_PHENOTYPES)[number];
export const MAX_SPRINT_BONUS = 0;       // Phenotype bonuses removed; riders use hardcoded base stats
export const MAX_SPRINT_MULTIPLIER = 4.0;

export function resolveRiderWPrimeJoules(rider: {
  wPrimeJoules?: number;
  wPrimeMax?: number;
} | null | undefined): number {
  const raw = rider?.wPrimeJoules ?? rider?.wPrimeMax;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw);
  }
  return BASE_W_PRIME_JOULES;
}

export function resolveRiderMaxSprintPower(rider: {
  criticalPower: number;
  maxSprintPower?: number;
} | null | undefined): number {
  const raw = rider?.maxSprintPower;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw);
  }
  const cp = typeof rider?.criticalPower === "number" && Number.isFinite(rider.criticalPower)
    ? rider.criticalPower
    : 300;
  return Math.round(cp * 2.5);
}

export function resolveRiderCda(rider: {
  cda?: number;
  cdaBase?: number;
  weightKg?: number;
  heightCm?: number;
  phenotype?: string;
} | null | undefined): number {
  const raw = rider?.cda ?? rider?.cdaBase;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0.12 && raw < 0.55) {
    return Math.round(raw * 10000) / 10000;
  }
  const w = Math.max(35, rider?.weightKg || 68);
  const h = getRiderHeightCm({
    heightCm: rider?.heightCm,
    weightKg: w,
    phenotype: rider?.phenotype,
  });
  const bsa = 0.007184 * Math.pow(w, 0.425) * Math.pow(h, 0.725);
  const estimated = Math.max(0.22, Math.min(0.36, bsa * 0.1518));
  return Math.round(estimated * 1000) / 1000;
}

export interface PhenotypeEvaluation {
  glycogenMultiplier: number;
  glycogenBonusPercent: number;
  sprintBonusPercent: number;
  wPrimeBonusPercent: number;
  wPrimeMax: number;
  maxSprintMultiplier: number;
  cdaReductionPercent: number;
  cdaMultiplier: number;
  ratingBonus: number;
  tendencies: string[];
  matchedRules: PhenotypeRule[];
}

export const PHENOTYPE_POSITION_WEIGHTS = [1.0, 0.75, 0.5, 0.25] as const;

/**
 * Resolves tactical tendencies for a rider phenotype.
 * All physiological/aero/rating bonuses are zeroed: riders operate strictly on hardcoded base stats.
 */
export function calculatePhenotypeBonuses(phenotypeString: string): PhenotypeEvaluation {
  const tendencies: string[] = [];
  const matchedRules: PhenotypeRule[] = [];

  if (phenotypeString) {
    const tokens = phenotypeString
      .split(/[\/,]/)
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0);

    for (const token of tokens) {
      const ruleKey = token.replace(/[^a-z0-9]+/g, "-");
      const rule = PHENOTYPE_RULES[ruleKey] || PHENOTYPE_RULES[token];
      if (rule) {
        matchedRules.push(rule);
        if (rule.tendency && !tendencies.includes(rule.tendency)) {
          tendencies.push(rule.tendency);
        }
      }
    }
  }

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
    tendencies,
    matchedRules,
  };
}

export function getProRiderSprintPower(rider: {
  criticalPower: number;
  maxSprintPower?: number;
  phenotype?: string;
}): number {
  return resolveRiderMaxSprintPower(rider);
}

export function calculateSprintPower(
  riderOrCp:
    | number
    | {
        criticalPower: number;
        maxSprintPower?: number;
        phenotype?: string;
      },
  _phenotypeString?: string
): number {
  if (typeof riderOrCp === "object" && riderOrCp !== null) {
    return resolveRiderMaxSprintPower(riderOrCp);
  }
  return Math.round(riderOrCp * 2.5);
}

export interface RiderRatingEvaluation {
  fiveMinutePower: number;
  compoundScore: number;
  compoundDivisor: number;
  compoundComponent: number;
  aeroBonus: number;
  cda: number;
  baseRating: number;
  ratingBonus: number;
  rating: number; // rounded to 1 decimal place, e.g. 96.7
  ratingDisplay: string;
  ratingInt: number;
}

export function calculateCompoundScore(
  criticalPower: number,
  wPrimeJoules: number,
  weightKg: number,
  division: TourDivision = "mens",
  cda: number = BASE_CDA_REFERENCE
): { fiveMinutePower: number; compoundScore: number; rating: number } {
  const weight = Math.max(30, weightKg || 70);
  const fiveMinutePower = criticalPower + wPrimeJoules / 300;
  const compoundScore = (fiveMinutePower * fiveMinutePower) / weight;
  const divisor =
    division === "womens"
      ? RATING_COMPOUND_DIVISOR.womens
      : RATING_COMPOUND_DIVISOR.mens;
  const aeroBonus = (BASE_CDA_REFERENCE - cda) * 100;
  const rating = compoundScore / divisor + aeroBonus;

  return {
    fiveMinutePower: Math.round(fiveMinutePower * 10) / 10,
    compoundScore: Math.round(compoundScore * 10) / 10,
    rating: Math.round(rating * 10) / 10,
  };
}

export function calculateRiderRating(
  rider: {
    id?: string;
    criticalPower: number;
    weightKg: number;
    heightCm?: number;
    phenotype?: string;
    wPrimeJoules?: number;
    wPrimeMax?: number;
    cda?: number;
    cdaBase?: number;
  },
  division?: TourDivision
): RiderRatingEvaluation {
  const resolvedDivision: TourDivision =
    division ?? (rider.id ? inferDivisionFromRiderId(rider.id) : "mens");
  const wPrime = resolveRiderWPrimeJoules(rider);
  const cp = rider.criticalPower;
  const weight = Math.max(30, rider.weightKg || 70);
  const cda = resolveRiderCda(rider);
  const compoundDivisor =
    resolvedDivision === "womens"
      ? RATING_COMPOUND_DIVISOR.womens
      : RATING_COMPOUND_DIVISOR.mens;

  const fiveMinutePower = cp + wPrime / 300;
  const compoundScore = (fiveMinutePower * fiveMinutePower) / weight;
  const compoundComponent = compoundScore / compoundDivisor;
  const aeroBonus = (BASE_CDA_REFERENCE - cda) * 100;
  const finalRating = compoundComponent + aeroBonus;
  const roundedRating = Math.round(finalRating * 10) / 10;

  return {
    fiveMinutePower: Math.round(fiveMinutePower * 10) / 10,
    compoundScore: Math.round(compoundScore * 10) / 10,
    compoundDivisor,
    compoundComponent: Math.round(compoundComponent * 10) / 10,
    aeroBonus: Math.round(aeroBonus * 10) / 10,
    cda,
    baseRating: Math.round(compoundComponent * 10) / 10,
    ratingBonus: 0,
    rating: roundedRating,
    ratingDisplay: roundedRating.toFixed(1),
    ratingInt: Math.round(finalRating),
  };
}

export function mapPhenotypeToLegacyArchetype(phenotypeString: string): RiderArchetype {
  const lower = phenotypeString.toLowerCase();
  if (lower.includes("sprinter")) return "sprinter";
  if (lower.includes("climber")) return "climber";
  if (lower.includes("puncheur")) return "puncheur";
  if (lower.includes("rouleur") || lower.includes("time trialist")) return "rouleur";
  return "all-rounder";
}

export function hasPhenotype(
  rider: { phenotype?: string },
  target: string
): boolean {
  if (!rider.phenotype) return false;
  const parts = rider.phenotype.toLowerCase().split(/[\/,]/).map((s) => s.trim());
  const tgt = target.toLowerCase().trim();
  return parts.some((p) => p === tgt || p.includes(tgt));
}

export function getCountryFlag(nationality: string): string {
  const code = (nationality || "").toUpperCase().trim();
  return NATIONALITY_FLAGS[code] || WOMENS_EXTRA_NATIONALITY_FLAGS[code] || "🏁";
}

export function createRiderStateFromPro(
  pro: ProRiderDefinition,
  isPlayer: boolean,
  bib: number,
  startDistance: number = 0,
  isRival: boolean = false,
  preserveProId: boolean = false,
  division?: TourDivision
): RiderState {
  const resolvedDivision = division ?? inferDivisionFromRiderId(pro.id);
  const wPrimeMax = resolveRiderWPrimeJoules(pro);
  const sprintWatts = resolveRiderMaxSprintPower(pro);
  const cdaBase = resolveRiderCda(pro);
  const ratingInfo = calculateRiderRating(pro, resolvedDivision);
  const teamPalette = getTeamPalette(pro.team, resolvedDivision);
  const skinTone = resolveRiderSkinToneForRender(pro);

  return {
    id: isPlayer && !preserveProId ? "player" : pro.id,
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

    weightKg: pro.weightKg,
    heightCm: getRiderHeightCm(pro),
    bikeWeightKg: 7.8,
    criticalPower: pro.criticalPower,
    baseCriticalPower: pro.criticalPower,
    wPrimeMax,
    baseWPrimeMax: wPrimeMax,
    seasonFatigue: 0,
    startingGlycogenPct: 1.0,
    isSeasonFatigued: false,
    cdaBase,
    maxSprintPower: sprintWatts,
    baseMaxSprintPower: sprintWatts,
    glycogenMultiplier: 1.0,
    rating: ratingInfo.rating,
    compoundScore: ratingInfo.compoundScore,
    fiveMinutePower: ratingInfo.fiveMinutePower,
    cdaReductionPercent: 0,
    ratingBonus: 0,
    isRival,

    distance: startDistance,
    speed: 8.5,
    power: Math.round(pro.criticalPower * 0.72),
    cadence: 90,
    wPrimeBal: wPrimeMax,
    totalWPrimeBurned: 0,
    glycogenPercent: 100,
    heartRate: 130,
    posture: "hoods",
    controlMode: "tactical",
    targetRole: "draft",
    targetPower: Math.round(pro.criticalPower * 0.72),
    draftBenefit: 0.25,
    currentGradient: 0.01,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 1.0,
    gelsRemaining: STARTING_GELS,
    gels: STARTING_GELS,
    maxGels: MAX_GELS,
    activeGelRemaining: 0,
    gelAbsorptionDurationSec: GEL_ABSORPTION_DURATION_SEC,
    gelCooldown: 0,
    nextFeedStationIndex: 0,
    harmony: 100,
    attackCooldown: 0,

    pedalAngle: 0,
    lane3dM: Math.round(((bib % 5) - 2) * 0.33 * 100) / 100,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
  };
}

export type PelotonMakeup =
  | "grand-tour"
  | "rivals"
  | "random"
  | "team"
  | "group-ride"
  | "world-championships"
  | "national-championships";

export interface PelotonConfig {
  playerRiderId?: string;
  pelotonSize?: number; // 8 to 150, default 25
  makeup?: PelotonMakeup;
  division?: TourDivision;
  groupRideRiderIds?: string[]; // Optional custom rider IDs (1..N) for Team Group Ride
}

export function extractPhenotypeTokens(phenotype: string): string[] {
  if (!phenotype) return [];
  return phenotype
    .toLowerCase()
    .split(/[\/,+&]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function sharesPhenotypeWith(phenotypeA: string, phenotypeB: string): boolean {
  const tokensA = new Set(extractPhenotypeTokens(phenotypeA));
  const tokensB = extractPhenotypeTokens(phenotypeB);
  return tokensB.some((t) => tokensA.has(t));
}

export interface ScoredRivalCandidate {
  pro: ProRiderDefinition;
  rating: number;
  sharesPhenotype: boolean;
  ratingDiff: number;
  tieBreaker: number;
}

export function selectRivalsForPlayer(
  playerDef: ProRiderDefinition,
  opponentPool: ProRiderDefinition[],
  playerRating: number,
  targetCount: number = 10,
  randomFn: () => number = Math.random,
  division?: TourDivision
): Array<{ pro: ProRiderDefinition; rating: number; sharesPhenotype: boolean; ratingDiff: number }> {
  const resolvedDivision = division ?? inferDivisionFromRiderId(playerDef.id);
  const scored: ScoredRivalCandidate[] = opponentPool.map((pro) => {
    const ratingInfo = calculateRiderRating(pro, resolvedDivision);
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

  const bracket1 = scored
    .filter((s) => s.sharesPhenotype && s.ratingDiff <= 4.0)
    .sort(compareByDiff);

  if (bracket1.length >= targetCount) {
    return bracket1.slice(0, targetCount);
  }

  const bracket2 = scored
    .filter((s) => s.sharesPhenotype && s.ratingDiff <= 10.0)
    .sort(compareByDiff);

  if (bracket2.length >= targetCount) {
    return bracket2.slice(0, targetCount);
  }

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
    lane3dM: Math.round(((idx % 5) - 2) * 0.33 * 100) / 100,
  }));

  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }

  for (let i = 0; i < n; i++) {
    peloton[i].distance = slots[i].distance;
    peloton[i].lane3dM = slots[i].lane3dM;
  }

  return peloton;
}

export function createConfiguredPeloton(config: PelotonConfig = {}): RiderState[] {
  const pelotonSize = Math.max(8, Math.min(150, config.pelotonSize ?? 25));
  const makeup: PelotonMakeup = config.makeup || "rivals";
  const division: TourDivision =
    config.division ?? inferDivisionFromRiderId(config.playerRiderId);
  const roster = getRosterForDivision(division);
  const playerRiderId = resolveCanonicalRiderId(
    config.playerRiderId || getDefaultPlayerRiderId(division)
  );

  let playerDef = roster.find((r) => r.id === playerRiderId);
  if (!playerDef) {
    playerDef =
      roster.find((r) => r.id === getDefaultPlayerRiderId(division)) || roster[0];
  }
  const playerRating = calculateRiderRating(playerDef, division).rating;
  const playerPhenotype = playerDef.phenotype;

  const opponentPool = roster.filter((r) => r.id !== playerDef.id);

  const scoredOpponents = opponentPool.map((pro) => {
    const ratingInfo = calculateRiderRating(pro, division);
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

  if (makeup === "grand-tour") {
    const sortedByRating = [...scoredOpponents].sort((a, b) => b.rating - a.rating);
    const selected = sortedByRating.slice(0, totalOpponentsNeeded);
    chosenOpponents = selected.map((item, index) => ({
      pro: item.pro,
      isRival: index < 10,
    }));
  } else if (makeup === "rivals") {
    const targetRivalsCount = Math.min(10, totalOpponentsNeeded);
    const top10Rivals = selectRivalsForPlayer(playerDef, opponentPool, playerRating, targetRivalsCount, Math.random, division);

    const rivalIdSet = new Set(top10Rivals.map((r) => r.pro.id));
    const remainingCount = totalOpponentsNeeded - top10Rivals.length;

    const eligibleSupporting = scoredOpponents.filter(
      (item) => !rivalIdSet.has(item.pro.id) && item.rating <= playerRating
    );

    eligibleSupporting.sort((a, b) => {
      if (a.sharesPhenotype !== b.sharesPhenotype) {
        return a.sharesPhenotype ? -1 : 1;
      }
      const ratingDiff = b.rating - a.rating;
      if (Math.abs(ratingDiff) > 0.001) return ratingDiff;
      return a.tieBreaker - b.tieBreaker;
    });

    let supportingRiders = eligibleSupporting.slice(0, remainingCount);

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
  } else if (makeup === "team") {
    const defaultTeamSize = getDefaultTeamSizeForDivision(division);
    const neededDomestiques = Math.max(0, defaultTeamSize - 1);
    const teamCounts = new Map<string, number>();
    for (const item of scoredOpponents) {
      teamCounts.set(item.pro.team, (teamCounts.get(item.pro.team) || 0) + 1);
    }

    const rivalPool = selectRivalsForPlayer(playerDef, opponentPool, playerRating, 30, Math.random, division);
    const rivalLeaders: { pro: ProRiderDefinition; rating: number }[] = [];
    const usedTeams = new Set<string>([playerDef.team]);
    const usedIds = new Set<string>([playerDef.id]);

    for (const candidate of rivalPool) {
      if (rivalLeaders.length >= 5) break;
      const teammatesAvailable = (teamCounts.get(candidate.pro.team) || 0) - 1;
      if (!usedTeams.has(candidate.pro.team) && teammatesAvailable >= neededDomestiques) {
        rivalLeaders.push(candidate);
        usedTeams.add(candidate.pro.team);
        usedIds.add(candidate.pro.id);
      }
    }
    if (rivalLeaders.length < 5) {
      for (const candidate of scoredOpponents) {
        if (rivalLeaders.length >= 5) break;
        const teammatesAvailable = (teamCounts.get(candidate.pro.team) || 0) - 1;
        if (
          !usedIds.has(candidate.pro.id) &&
          !usedTeams.has(candidate.pro.team) &&
          teammatesAvailable >= neededDomestiques
        ) {
          rivalLeaders.push(candidate);
          usedTeams.add(candidate.pro.team);
          usedIds.add(candidate.pro.id);
        }
      }
    }

    const allLeaders = [
      { pro: playerDef, rating: playerRating, isPlayer: true },
      ...rivalLeaders.map((r) => ({ pro: r.pro, rating: r.rating, isPlayer: false })),
    ];

    const peloton: RiderState[] = [];
    let bibCounter = 1;

    const playerRider = createRiderStateFromPro(playerDef, true, bibCounter++, 0, false, false, division);
    playerRider.teamRole = "leader";
    playerRider.teamTarget = inferCompetitionTargetFromPhenotype(playerDef.phenotype);
    playerRider.isUserTeam = true;
    playerRider.raceMode = "team";
    peloton.push(playerRider);

    for (const leader of rivalLeaders) {
      const idx = bibCounter - 1;
      const leaderRider = createRiderStateFromPro(leader.pro, false, bibCounter++, idx * 0.7, true, false, division);
      leaderRider.teamRole = "leader";
      leaderRider.teamTarget = inferCompetitionTargetFromPhenotype(leader.pro.phenotype);
      leaderRider.isUserTeam = false;
      leaderRider.raceMode = "team";
      peloton.push(leaderRider);
    }

    for (const leader of allLeaders) {
      const available = scoredOpponents
        .filter((item) => !usedIds.has(item.pro.id) && item.pro.team === leader.pro.team)
        .sort((a, b) => Math.abs(a.rating - leader.rating) - Math.abs(b.rating - leader.rating));

      const domestiques = available.slice(0, neededDomestiques);
      const attackerIdx = !leader.isPlayer && domestiques.length > 0
        ? Math.floor(Math.random() * domestiques.length)
        : -1;
      domestiques.forEach((dom, domIdx) => {
        usedIds.add(dom.pro.id);
        const idx = bibCounter - 1;
        const domRider = createRiderStateFromPro(dom.pro, false, bibCounter++, idx * 0.7, false, false, division);
        domRider.teamRole = "domestique";
        domRider.isUserTeam = leader.isPlayer;
        domRider.raceMode = "team";
        if (domIdx === attackerIdx) {
          domRider.isTeamAttacker = true;
          domRider.teamAttacksRemaining = 2;
        }
        peloton.push(domRider);
      });
    }

    assignUciBibNumbers(peloton);
    return randomizeStartingGrid(peloton);
  } else if (makeup === "group-ride") {
    const customIds = Array.isArray(config.groupRideRiderIds)
      ? config.groupRideRiderIds
          .map((rawId) => resolveCanonicalRiderId(rawId))
          .filter((id, idx, arr) => Boolean(id) && arr.indexOf(id) === idx)
      : [];

    const peloton: RiderState[] = [];
    let bibCounter = 1;

    if (customIds.length > 0) {
      const selectedDefs: ProRiderDefinition[] = [];
      for (const id of customIds) {
        const def = roster.find((r) => r.id === id);
        if (def && !selectedDefs.some((d) => d.id === def.id)) {
          selectedDefs.push(def);
        }
      }

      if (selectedDefs.length === 0) {
        selectedDefs.push(playerDef);
      }

      let resolvedPlayerDef = selectedDefs.find((d) => d.id === playerDef.id);
      if (!resolvedPlayerDef) {
        resolvedPlayerDef = selectedDefs[0];
      }

      const orderedDefs = [
        resolvedPlayerDef,
        ...selectedDefs.filter((d) => d.id !== resolvedPlayerDef!.id),
      ];

      orderedDefs.forEach((def, idx) => {
        const isP = def.id === resolvedPlayerDef!.id;
        const rider = createRiderStateFromPro(
          def,
          isP,
          bibCounter++,
          idx * 0.7,
          false,
          false,
          division
        );
        rider.teamRole = "domestique";
        rider.isUserTeam = true;
        rider.raceMode = "group-ride";
        rider.targetRole = "pull";
        peloton.push(rider);
      });
    } else {
      const teammates = selectClosestRatingTeammates(
        playerDef,
        roster,
        (pro) => calculateRiderRating(pro, division).rating,
        8
      );

      const pRider = createRiderStateFromPro(playerDef, true, bibCounter++, 0, false, false, division);
      pRider.teamRole = "domestique";
      pRider.isUserTeam = true;
      pRider.raceMode = "group-ride";
      pRider.targetRole = "pull";
      peloton.push(pRider);

      for (const mate of teammates) {
        const idx = bibCounter - 1;
        const mateRider = createRiderStateFromPro(mate, false, bibCounter++, idx * 0.7, false, false, division);
        mateRider.teamRole = "domestique";
        mateRider.isUserTeam = true;
        mateRider.raceMode = "group-ride";
        mateRider.targetRole = "pull";
        peloton.push(mateRider);
      }
    }

    assignUciBibNumbers(peloton);
    return randomizeStartingGrid(peloton);
  } else if (makeup === "world-championships") {
    const defaultSel = buildDefaultWorldChampionshipsTeamSelection(
      playerDef.id,
      division,
      pelotonSize
    );
    return createWorldChampionshipsPeloton(defaultSel, pelotonSize, division);
  } else if (makeup === "national-championships") {
    const playerNation = (playerDef.nationality || "").toUpperCase().trim();
    const compatriots = scoredOpponents
      .filter((item) => (item.pro.nationality || "").toUpperCase().trim() === playerNation)
      .sort((a, b) => {
        if (Math.abs(b.rating - a.rating) > 0.001) return b.rating - a.rating;
        return b.pro.criticalPower - a.pro.criticalPower;
      });
    const maxOpponents = Math.max(0, NATIONAL_CHAMPIONSHIPS_MAX_RIDERS - 1);
    const selectedCompatriots = compatriots.slice(0, maxOpponents);

    const peloton: RiderState[] = [];
    const pRider = createRiderStateFromPro(playerDef, true, 1, 0, false, false, division);
    pRider.raceMode = "national-championships";
    pRider.isUserTeam = true;
    peloton.push(pRider);

    selectedCompatriots.forEach((item, index) => {
      const bib = index + 2;
      const initialGap = (index + 1) * 0.7;
      const opp = createRiderStateFromPro(
        item.pro,
        false,
        bib,
        initialGap,
        index < 10,
        false,
        division
      );
      opp.raceMode = "national-championships";
      opp.isUserTeam = false;
      peloton.push(opp);
    });

    // Pad small nations (< 12 total riders) with deterministic domestic club riders of the same nationality
    const neededFillers = Math.max(0, NATIONAL_CHAMPIONSHIPS_MIN_RIDERS - peloton.length);
    if (neededFillers > 0) {
      const existingNames = new Set<string>(peloton.map((r) => r.name));
      const domesticFillers = buildDomesticNationalChampFillers({
        countryCode: playerNation || "ZZZ",
        division,
        neededCount: neededFillers,
        existingNames,
      });
      domesticFillers.forEach((fillerDef, idx) => {
        const slotIdx = selectedCompatriots.length + idx;
        const opp = createRiderStateFromPro(
          fillerDef,
          false,
          slotIdx + 2,
          (slotIdx + 1) * 0.7,
          slotIdx < 10,
          false,
          division
        );
        opp.raceMode = "national-championships";
        opp.isUserTeam = false;
        peloton.push(opp);
      });
    }

    assignUciBibNumbers(peloton);
    return randomizeStartingGrid(peloton);
  } else {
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

  const peloton: RiderState[] = [];
  const pRider = createRiderStateFromPro(playerDef, true, 1, 0, false, false, division);
  pRider.raceMode = makeup;
  peloton.push(pRider);

  chosenOpponents.forEach((item, index) => {
    const bib = index + 2;
    const initialGap = (index + 1) * 0.7;
    const opp = createRiderStateFromPro(item.pro, false, bib, initialGap, item.isRival, false, division);
    opp.raceMode = makeup;
    peloton.push(opp);
  });

  assignUciBibNumbers(peloton);
  return randomizeStartingGrid(peloton);
}

export function createPeloton(
  playerRiderId: string = "pro-tadej-pogacar",
  division?: TourDivision
): RiderState[] {
  return createConfiguredPeloton({
    playerRiderId,
    pelotonSize: 20,
    makeup: "rivals",
    division,
  });
}

export const FEATURED_RIDER_IDS = [
  "pro-tadej-poga-ar",
  "pro-jonas-vingegaard",
  "pro-wout-van-aert",
  "pro-mathieu-van-der-poel",
  "pro-remco-evenepoel",
  "pro-primo-rogli-",
  "pro-jasper-philipsen",
];

export function searchProRiders(
  query: string,
  phenotypeFilter: string = "all",
  sortBy: "rating" | "cp" | "wkg" | "sprint" | "name" = "rating",
  division: TourDivision = "mens"
): ProRiderDefinition[] {
  const roster = getRosterForDivision(division);
  const q = (query || "").toLowerCase().trim();
  const filter = (phenotypeFilter || "all").toLowerCase().trim();

  const filtered = roster.filter((r) => {
    if (filter !== "all") {
      const pheno = r.phenotype.toLowerCase();
      if (!pheno.includes(filter)) return false;
    }

    if (q.length > 0) {
      const matchName = r.name.toLowerCase().includes(q);
      const matchTeam = r.team.toLowerCase().includes(q);
      const matchNat = r.nationality.toLowerCase().includes(q);
      const matchPheno = r.phenotype.toLowerCase().includes(q);
      if (!matchName && !matchTeam && !matchNat && !matchPheno) return false;
    }

    return true;
  });

  const withRatings = filtered.map((r) => {
    const ratingInfo = calculateRiderRating(r, division);
    return {
      ...r,
      rating: ratingInfo.rating,
      compoundScore: ratingInfo.compoundScore,
      fiveMinutePower: ratingInfo.fiveMinutePower,
    };
  });

  if (sortBy === "rating") {
    withRatings.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
  } else if (sortBy === "cp") {
    withRatings.sort((a, b) => b.criticalPower - a.criticalPower);
  } else if (sortBy === "wkg") {
    withRatings.sort((a, b) => {
      const wkgA = a.criticalPower / Math.max(30, a.weightKg);
      const wkgB = b.criticalPower / Math.max(30, b.weightKg);
      if (Math.abs(wkgB - wkgA) > 1e-6) return wkgB - wkgA;
      return (b.rating ?? 0) - (a.rating ?? 0);
    });
  } else if (sortBy === "sprint") {
    withRatings.sort((a, b) => {
      const sA = getProRiderSprintPower(a);
      const sB = getProRiderSprintPower(b);
      return sB - sA;
    });
  } else if (sortBy === "name") {
    withRatings.sort((a, b) => a.name.localeCompare(b.name));
  }

  return withRatings;
}

export {
  CUSTOM_TEAM_SIZE_OPTIONS,
  clampCustomTeamSize,
  getDefaultTeamSizeForDivision,
  getEffectiveSquadSizeForSelection,
  MAX_CUSTOM_TEAM_SIZE,
  MENS_DEFAULT_TEAM_SIZE,
  MIN_CUSTOM_TEAM_SIZE,
  WOMENS_DEFAULT_TEAM_SIZE,
};

export interface WorldTourTeamSummary {
  teamName: string;
  riderCount: number;
  squadSize: number;
  teamRating: number;
  topSquadSumRating: number;
  top5SumRating: number;
  top5AvgRating: number;
  palette: { jersey: string; accent: string; helmet: string };
  topRiderNames: string[];
}

export function inferCompetitionTargetFromPhenotype(phenotype?: string): CompetitionTarget {
  const lower = (phenotype || "").toLowerCase();
  if (lower.includes("sprinter") || lower.includes("lead-out") || lower.includes("track")) {
    return "sprint";
  }
  if (lower.includes("climber")) {
    return "kom";
  }
  return "gc";
}

export function getWorldTourTeamSummaries(
  minRiders?: number,
  division: TourDivision = "mens",
  squadSizeArg?: number
): WorldTourTeamSummary[] {
  const defaultSquadSize = getDefaultTeamSizeForDivision(division);
  const effectiveMinRiders = minRiders ?? defaultSquadSize;
  const squadSize =
    squadSizeArg !== undefined
      ? clampCustomTeamSize(squadSizeArg, division)
      : minRiders !== undefined && minRiders >= MIN_CUSTOM_TEAM_SIZE
      ? clampCustomTeamSize(minRiders, division)
      : defaultSquadSize;
  const roster = getRosterForDivision(division);
  const byTeam = new Map<string, Array<{ pro: ProRiderDefinition; rating: number }>>();
  for (const pro of roster) {
    const rating = calculateRiderRating(pro, division).rating;
    const list = byTeam.get(pro.team) || [];
    list.push({ pro, rating });
    byTeam.set(pro.team, list);
  }

  const summaries: WorldTourTeamSummary[] = [];
  for (const [teamName, list] of byTeam.entries()) {
    if (list.length < effectiveMinRiders) continue;
    const sorted = [...list].sort((a, b) => b.rating - a.rating);
    const topSquad = sorted.slice(0, squadSize);
    const rawSum = topSquad.reduce((sum, item) => sum + item.rating, 0);
    const topSquadSumRating = Math.round(rawSum * 10) / 10;
    const teamRating =
      topSquad.length > 0 ? Math.round((rawSum / topSquad.length) * 10) / 10 : 0;
    const palette = getTeamPalette(teamName, division);
    summaries.push({
      teamName,
      riderCount: sorted.length,
      squadSize,
      teamRating,
      topSquadSumRating,
      top5SumRating: topSquadSumRating,
      top5AvgRating: teamRating,
      palette,
      topRiderNames: topSquad.slice(0, 3).map((item) => item.pro.name),
    });
  }

  return summaries.sort((a, b) => {
    if (Math.abs(b.teamRating - a.teamRating) > 0.001) {
      return b.teamRating - a.teamRating;
    }
    if (Math.abs(b.topSquadSumRating - a.topSquadSumRating) > 0.001) {
      return b.topSquadSumRating - a.topSquadSumRating;
    }
    return a.teamName.localeCompare(b.teamName);
  });
}

export function getEffectiveLeaderCount(
  selection?: Pick<StageRaceTeamSelection, "leaderCount"> | null
): 1 | 2 | 3 {
  if (selection?.leaderCount === 1) return 1;
  if (selection?.leaderCount === 3) return 3;
  return 2;
}

export function getTeamRoleForSlot(
  slotIdx: number,
  leaderCount: 1 | 2 | 3 = 2
): StageRaceTeamRole {
  if (slotIdx === 0) return "leader";
  if (slotIdx === 1 && leaderCount >= 2) return "secondary-leader";
  if (slotIdx === 2 && leaderCount >= 3) return "third-leader";
  return "domestique";
}

export function isLeaderTeamRole(role?: StageRaceTeamRole): boolean {
  return role === "leader" || role === "secondary-leader" || role === "third-leader";
}

export function getResolvedPlayerRiderIdInSelection(
  selection: StageRaceTeamSelection
): string {
  const canonicalIds = selection.riderIds.map((id) => resolveCanonicalRiderId(id));
  if (selection.playerRiderId) {
    const candidate = resolveCanonicalRiderId(selection.playerRiderId);
    if (canonicalIds.includes(candidate)) {
      return candidate;
    }
  }
  return canonicalIds[0] || "";
}

export function getSelectedPlayerSlotIndex(
  selection: StageRaceTeamSelection
): number {
  const playerId = getResolvedPlayerRiderIdInSelection(selection);
  const idx = selection.riderIds.findIndex(
    (id) => resolveCanonicalRiderId(id) === playerId
  );
  return idx >= 0 ? idx : 0;
}

export function getSelectedPlayerRoleInSquad(
  selection: StageRaceTeamSelection
): StageRaceTeamRole {
  const slotIdx = getSelectedPlayerSlotIndex(selection);
  return getTeamRoleForSlot(slotIdx, getEffectiveLeaderCount(selection));
}

export function setPlayerRiderInSelection(
  selection: StageRaceTeamSelection,
  riderId: string
): StageRaceTeamSelection {
  const canonical = resolveCanonicalRiderId(riderId);
  if (!selection.riderIds.some((id) => resolveCanonicalRiderId(id) === canonical)) {
    return selection;
  }
  return {
    ...selection,
    playerRiderId: canonical,
  };
}

export function promoteRiderSlotInSelection(
  selection: StageRaceTeamSelection,
  fromIdx: number,
  targetRoleIdx: 0 | 1 | 2
): StageRaceTeamSelection {
  const currentCount = getEffectiveLeaderCount(selection);
  const preservePlayerId = getResolvedPlayerRiderIdInSelection(selection);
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
      inferred = (["kom", "sprint", "gc"] as CompetitionTarget[]).find((t) => !used.has(t)) || inferred;
    }
    nextThirdTarget = inferred;
  }

  return {
    ...selection,
    riderIds: nextIds,
    playerRiderId: preservePlayerId,
    leaderCount: nextCount,
    thirdLeaderTarget: nextThirdTarget || selection.thirdLeaderTarget || "kom",
  };
}

export function demoteLeaderSlotInSelection(
  selection: StageRaceTeamSelection,
  slotIdx: 0 | 1 | 2
): StageRaceTeamSelection {
  const currentCount = getEffectiveLeaderCount(selection);
  const preservePlayerId = getResolvedPlayerRiderIdInSelection(selection);

  if (slotIdx === 0) {
    if (selection.riderIds.length < 2) return selection;
    const nextIds = [...selection.riderIds];
    const demotedL1 = nextIds[0];

    if (currentCount === 1) {
      // Swap L1 with the first domestique at slot 1; keep leaderCount = 1
      nextIds[0] = nextIds[1];
      nextIds[1] = demotedL1;
      const newL1Pro = findProRiderById(nextIds[0], selection.division);
      const inferredTarget = newL1Pro
        ? inferCompetitionTargetFromPhenotype(newL1Pro.phenotype)
        : selection.leaderTarget;
      return {
        ...selection,
        riderIds: nextIds,
        playerRiderId: preservePlayerId,
        leaderCount: 1,
        leaderTarget: inferredTarget,
      };
    }

    if (currentCount === 2) {
      // Shift L2 (slot 1) up to L1 (slot 0), move old L1 to slot 1 (now DOM 1), reduce leaderCount to 1
      nextIds[0] = nextIds[1];
      nextIds[1] = demotedL1;
      return {
        ...selection,
        riderIds: nextIds,
        playerRiderId: preservePlayerId,
        leaderCount: 1,
        leaderTarget: selection.secondaryLeaderTarget,
        secondaryLeaderTarget: selection.leaderTarget,
      };
    }

    // currentCount === 3: shift L2 -> L1, L3 -> L2, move old L1 to slot 2 (now DOM 1), reduce leaderCount to 2
    nextIds[0] = nextIds[1];
    nextIds[1] = nextIds[2];
    nextIds[2] = demotedL1;
    return {
      ...selection,
      riderIds: nextIds,
      playerRiderId: preservePlayerId,
      leaderCount: 2,
      leaderTarget: selection.secondaryLeaderTarget,
      secondaryLeaderTarget: selection.thirdLeaderTarget || "kom",
      thirdLeaderTarget: selection.leaderTarget,
    };
  }

  if (slotIdx === 2) {
    if (currentCount < 3) return selection;
    return {
      ...selection,
      playerRiderId: preservePlayerId,
      leaderCount: 2,
    };
  }

  if (currentCount < 2) return selection;
  if (currentCount === 2) {
    return {
      ...selection,
      playerRiderId: preservePlayerId,
      leaderCount: 1,
    };
  }

  const nextIds = [...selection.riderIds];
  const demotedId = nextIds[1];
  nextIds[1] = nextIds[2];
  nextIds[2] = demotedId;

  const promotedThirdTarget = selection.thirdLeaderTarget || "kom";
  const previousSecondaryTarget = selection.secondaryLeaderTarget;

  return {
    ...selection,
    riderIds: nextIds,
    playerRiderId: preservePlayerId,
    leaderCount: 2,
    secondaryLeaderTarget: promotedThirdTarget,
    thirdLeaderTarget: previousSecondaryTarget,
  };
}

export function setPlayerDomestiqueMode(
  selection: StageRaceTeamSelection,
  asDomestique: boolean
): StageRaceTeamSelection {
  const preservePlayerId = getResolvedPlayerRiderIdInSelection(selection);
  const slotIdx = getSelectedPlayerSlotIndex(selection);
  const currentRole = getSelectedPlayerRoleInSquad(selection);

  if (asDomestique) {
    if (currentRole === "domestique") {
      return {
        ...selection,
        playerRiderId: preservePlayerId,
      };
    }
    return demoteLeaderSlotInSelection(
      { ...selection, playerRiderId: preservePlayerId },
      slotIdx as 0 | 1 | 2
    );
  }

  if (currentRole !== "domestique") {
    return {
      ...selection,
      playerRiderId: preservePlayerId,
    };
  }

  return promoteRiderSlotInSelection(
    { ...selection, playerRiderId: preservePlayerId },
    slotIdx,
    0
  );
}

export const DEFAULT_TEAM_RACE_TEAM_COUNT = 6;

export function getMaxEligibleTeamCount(
  division: TourDivision = "mens",
  squadSize?: number
): number {
  const effectiveSquadSize =
    squadSize !== undefined
      ? clampCustomTeamSize(squadSize, division)
      : getDefaultTeamSizeForDivision(division);
  return getWorldTourTeamSummaries(effectiveSquadSize, division).length;
}

export function clampTeamRaceCount(
  teamCount: number | undefined,
  division: TourDivision = "mens",
  squadSize?: number
): number {
  const maxTeams = Math.max(2, getMaxEligibleTeamCount(division, squadSize));
  const raw =
    typeof teamCount === "number" && Number.isFinite(teamCount)
      ? Math.round(teamCount)
      : DEFAULT_TEAM_RACE_TEAM_COUNT;
  return Math.max(2, Math.min(maxTeams, raw));
}

export function getTeamCountPresets(
  division: TourDivision = "mens",
  squadSize?: number
): number[] {
  const maxTeams = Math.max(2, getMaxEligibleTeamCount(division, squadSize));
  const candidates = [6, 8, 12, 16, 18, maxTeams].filter((n) => n >= 2 && n <= maxTeams);
  return Array.from(new Set(candidates)).sort((a, b) => a - b);
}

export function resizeStageRaceTeamSelection(
  selection: StageRaceTeamSelection,
  nextRidersPerTeam: number,
  divisionArg?: TourDivision
): StageRaceTeamSelection {
  const division: TourDivision =
    divisionArg ?? selection.division ?? inferDivisionFromRiderId(selection.riderIds[0]);
  const targetSquadSize = clampCustomTeamSize(nextRidersPerTeam, division);
  const roster = getRosterForDivision(division);
  const summaries = getWorldTourTeamSummaries(targetSquadSize, division);
  const activeTeamName = summaries.some((s) => s.teamName === selection.teamName)
    ? selection.teamName
    : summaries[0]?.teamName || selection.teamName;

  const teamRoster = roster
    .filter((r) => r.team === activeTeamName)
    .map((pro) => ({ pro, rating: calculateRiderRating(pro, division).rating }))
    .sort((a, b) => b.rating - a.rating);
  const validTeamIds = new Set(teamRoster.map((item) => item.pro.id));

  const preservedPlayerId = getResolvedPlayerRiderIdInSelection(selection);
  const nextRiderIds: string[] = [];
  for (const rawId of selection.riderIds) {
    const id = resolveCanonicalRiderId(rawId);
    if (validTeamIds.has(id) && !nextRiderIds.includes(id)) {
      nextRiderIds.push(id);
    }
  }

  if (nextRiderIds.length > targetSquadSize) {
    const trimmed = nextRiderIds.slice(0, targetSquadSize);
    if (
      preservedPlayerId &&
      validTeamIds.has(preservedPlayerId) &&
      !trimmed.includes(preservedPlayerId)
    ) {
      trimmed[targetSquadSize - 1] = preservedPlayerId;
    }
    nextRiderIds.length = 0;
    nextRiderIds.push(...trimmed);
  } else if (nextRiderIds.length < targetSquadSize) {
    for (const item of teamRoster) {
      if (nextRiderIds.length >= targetSquadSize) break;
      if (!nextRiderIds.includes(item.pro.id)) {
        nextRiderIds.push(item.pro.id);
      }
    }
  }

  const nextLeaderCount = Math.min(
    getEffectiveLeaderCount(selection),
    Math.max(1, targetSquadSize)
  ) as 1 | 2 | 3;

  const nextPlayerRiderId =
    preservedPlayerId && nextRiderIds.includes(preservedPlayerId)
      ? preservedPlayerId
      : nextRiderIds[0];

  return {
    ...selection,
    division,
    teamName: activeTeamName,
    ridersPerTeam: targetSquadSize,
    riderIds: nextRiderIds,
    playerRiderId: nextPlayerRiderId,
    leaderCount: nextLeaderCount,
    teamCount: clampTeamRaceCount(selection.teamCount, division, targetSquadSize),
    seasonContext: selection.seasonContext
      ? {
          ...selection.seasonContext,
          ridersPerTeam: targetSquadSize,
        }
      : undefined,
  };
}

export function classifyDivisionTeamTiers(
  division: TourDivision = "mens"
): Record<string, TeamTierInfo> {
  const roster = getRosterForDivision(division);
  return classifyTeamTiersFromRatings(
    roster,
    (rider) => calculateRiderRating(rider as ProRiderDefinition, division).rating,
    { division }
  );
}

export interface CourseFitSquadSelectionParams {
  pool: Array<{ pro: ProRiderDefinition; rating: number }>;
  squadSize: number;
  division?: TourDivision;
  route?: CourseRoute | null;
  tour?: StageRaceDefinition | null;
  isStageRace?: boolean;
  uciCategory?: UciRaceCategory;
  teamTier?: TeamTier;
  preferredRiderId?: string;
}

/**
 * Selects a team's best-fit riders for a specific course or multi-stage tour.
 * - Mountain/punchy/cobbles one-day races select strictly by course fit (no forced sprinter).
 * - Sprint/reduced-sprint courses & tours with sprint stages include a fast finisher.
 * - On Class 1 (1.1 / 2.1) races, Tier-1 WorldTeams rest their top star captains when roster depth allows.
 */
export function selectCourseFitSquad(
  params: CourseFitSquadSelectionParams
): Array<{ pro: ProRiderDefinition; rating: number }> {
  const {
    pool,
    squadSize,
    division = "mens",
    route,
    tour,
    isStageRace = false,
    uciCategory,
    teamTier,
    preferredRiderId,
  } = params;

  if (pool.length <= squadSize) {
    return [...pool].sort((a, b) => b.rating - a.rating);
  }

  // Apply canonical UCI rating ceiling across all team tiers (.Pro / .1),
  // backfilling from the lowest-rated excluded riders if a team would drop below squadSize.
  const ceilingResult = applyUciRatingCeilingToPool(pool, {
    uciCategory,
    division,
    getRating: (item) => item.rating,
    getId: (item) => item.pro.id,
    squadSize,
    preferredRiderId,
    allowBackfill: true,
  });
  let activePool = ceilingResult.eligible;

  // Fallback for synthetic/small Tier-1 Class 1 pools where all riders sit under the ceiling
  if (
    uciCategory === "class1" &&
    teamTier === 1 &&
    ceilingResult.excludedByCeiling.length === 0 &&
    activePool.length > squadSize
  ) {
    const captainRatingThreshold = division === "womens" ? 80 : 83;
    const sortedByRaw = [...activePool].sort((a, b) => b.rating - a.rating);
    const maxRestable = Math.max(0, activePool.length - squadSize);
    const restCount = Math.min(3, maxRestable);
    const restedIds = new Set<string>();
    for (const item of sortedByRaw) {
      if (restedIds.size >= restCount) break;
      if (item.pro.id === preferredRiderId) continue;
      if (item.rating >= captainRatingThreshold) {
        restedIds.add(item.pro.id);
      }
    }
    if (restedIds.size > 0) {
      activePool = activePool.filter((item) => !restedIds.has(item.pro.id));
    }
  }

  const normalizedRating = (rating: number) =>
    division === "womens" ? ((rating - 60) / 32) * 100 : ((rating - 65) / 30) * 100;

  // Multi-stage tour selection: blend fit across all tour stages
  if (tour && tour.stages.length > 0) {
    const stageArchetypes = tour.stages
      .filter((s) => Boolean(s.route))
      .map((s) => classifyCourseArchetype(s.route!).archetype);
    const hasSprintStage = stageArchetypes.some(
      (a) => a === "pure-sprint" || a === "reduced-sprint"
    );
    const scored = activePool
      .map((item) => {
        const avgStageFit =
          stageArchetypes.length > 0
            ? stageArchetypes.reduce(
                (sum, arch) => sum + computeStageLeadershipScore({ ...item.pro, rating: item.rating }, arch, division),
                0
              ) / stageArchetypes.length
            : normalizedRating(item.rating);
        const fitScore = avgStageFit * 0.55 + normalizedRating(item.rating) * 0.45;
        return { ...item, fitScore };
      })
      .sort((a, b) => b.fitScore - a.fitScore || b.rating - a.rating);

    if (hasSprintStage) {
      return selectGrandTourTop5WithSprinter(scored, preferredRiderId, squadSize);
    }
    const chosen: Array<{ pro: ProRiderDefinition; rating: number }> = [];
    if (preferredRiderId) {
      const pref = scored.find((s) => s.pro.id === preferredRiderId);
      if (pref) chosen.push({ pro: pref.pro, rating: pref.rating });
    }
    for (const item of scored) {
      if (chosen.length >= squadSize) break;
      if (!chosen.some((c) => c.pro.id === item.pro.id)) {
        chosen.push({ pro: item.pro, rating: item.rating });
      }
    }
    return chosen;
  }

  // Single-route course-fit selection
  if (route) {
    const archetype = classifyCourseArchetype(route).archetype;
    const wantsSprinterSlot =
      archetype === "pure-sprint" || archetype === "reduced-sprint" || isStageRace;
    const scored = activePool
      .map((item) => {
        const archScore = computeStageLeadershipScore(
          { ...item.pro, rating: item.rating },
          archetype,
          division
        );
        const fitScore = archScore * 0.65 + normalizedRating(item.rating) * 0.35;
        return { ...item, fitScore };
      })
      .sort((a, b) => b.fitScore - a.fitScore || b.rating - a.rating);

    if (wantsSprinterSlot) {
      return selectGrandTourTop5WithSprinter(scored, preferredRiderId, squadSize);
    }

    const chosen: Array<{ pro: ProRiderDefinition; rating: number }> = [];
    if (preferredRiderId) {
      const pref = scored.find((s) => s.pro.id === preferredRiderId);
      if (pref) chosen.push({ pro: pref.pro, rating: pref.rating });
    }
    for (const item of scored) {
      if (chosen.length >= squadSize) break;
      if (!chosen.some((c) => c.pro.id === item.pro.id)) {
        chosen.push({ pro: item.pro, rating: item.rating });
      }
    }
    return chosen;
  }

  return selectGrandTourTop5WithSprinter(activePool, preferredRiderId, squadSize);
}

export function buildDefaultStageRaceTeamSelection(
  preferredRiderId?: string,
  divisionArg?: TourDivision,
  ridersPerTeamArg?: number,
  routeArg?: CourseRoute,
  isStageRaceArg?: boolean
): StageRaceTeamSelection {
  const division: TourDivision =
    divisionArg ?? inferDivisionFromRiderId(preferredRiderId);
  const squadSize = clampCustomTeamSize(ridersPerTeamArg, division);
  const roster = getRosterForDivision(division);
  const fallbackId = getDefaultPlayerRiderId(division);
  const resolvedPreferredId = preferredRiderId
    ? resolveCanonicalRiderId(preferredRiderId)
    : undefined;
  const preferred =
    (resolvedPreferredId ? roster.find((r) => r.id === resolvedPreferredId) : undefined) ||
    roster.find((r) => r.id === fallbackId) ||
    roster[0];

  const summaries = getWorldTourTeamSummaries(squadSize, division);
  const preferredTeamEligible = summaries.some((s) => s.teamName === preferred.team);
  const teamName = preferredTeamEligible ? preferred.team : summaries[0].teamName;

  const teamRiders = roster
    .filter((r) => r.team === teamName)
    .map((pro) => ({ pro, rating: calculateRiderRating(pro, division).rating }))
    .sort((a, b) => b.rating - a.rating);

  const effectiveIsStageRace =
    typeof isStageRaceArg === "boolean"
      ? isStageRaceArg
      : routeArg?.raceClassification === "stage-race";
  const uciCategory = routeArg
    ? resolveUciRaceCategory({
        uciCategory: routeArg.uciCategory,
        id: routeArg.id,
        name: routeArg.name,
      })
    : undefined;

  const chosenWithSprinter = routeArg
    ? selectCourseFitSquad({
        pool: teamRiders,
        squadSize,
        division,
        route: routeArg,
        isStageRace: effectiveIsStageRace,
        uciCategory,
        preferredRiderId: preferredTeamEligible ? preferred.id : undefined,
      })
    : selectGrandTourTop5WithSprinter(
        teamRiders,
        preferredTeamEligible ? preferred.id : undefined,
        squadSize
      );
  const chosen = chosenWithSprinter.map((item) => item.pro);

  if (routeArg) {
    const teamTierMap = classifyDivisionTeamTiers(division);
    const plan = resolveTeamStagePlan({
      squad: chosen.map((pro, idx) => ({
        ...pro,
        rating: chosenWithSprinter[idx]?.rating,
      })),
      route: routeArg,
      division,
      isStageRace: effectiveIsStageRace,
      uciCategory,
      teamTier: teamTierMap[teamName]?.tier,
      maxLeaders: 2,
    });
    return {
      division,
      teamName,
      ridersPerTeam: squadSize,
      riderIds: plan.orderedRiderIds,
      leaderCount: plan.leaderCount,
      leaderTarget: plan.leaderTarget,
      secondaryLeaderTarget: plan.secondaryLeaderTarget,
      thirdLeaderTarget: plan.thirdLeaderTarget,
      protectedSprinterId: plan.protectedSprinterId,
      opponentMode: "rival-match",
      uciCategory,
      isStageRace: effectiveIsStageRace,
      teamCount: clampTeamRaceCount(DEFAULT_TEAM_RACE_TEAM_COUNT, division, squadSize),
    };
  }

  const slot0 = chosen[0];
  const slot1 = chosen[1];
  const slot2 = chosen[2];
  const leaderTarget = inferCompetitionTargetFromPhenotype(slot0?.phenotype);
  let secondaryLeaderTarget = inferCompetitionTargetFromPhenotype(slot1?.phenotype);
  if (leaderTarget === "gc" && secondaryLeaderTarget === "gc") {
    const sprinterTeammate = chosen.find((r, i) => i > 0 && hasPhenotype(r, "sprinter"));
    if (sprinterTeammate && slot1?.id === sprinterTeammate.id) {
      secondaryLeaderTarget = "sprint";
    } else if (slot1 && hasPhenotype(slot1, "climber")) {
      secondaryLeaderTarget = "kom";
    } else if (slot1 && (hasPhenotype(slot1, "puncheur") || hasPhenotype(slot1, "rouleur"))) {
      secondaryLeaderTarget = hasPhenotype(slot1, "rouleur") ? "sprint" : "kom";
    }
  }

  let thirdLeaderTarget = inferCompetitionTargetFromPhenotype(slot2?.phenotype);
  const usedTargets = new Set([leaderTarget, secondaryLeaderTarget]);
  if (usedTargets.has(thirdLeaderTarget)) {
    const remainingTargets: CompetitionTarget[] = ["kom", "sprint", "gc"];
    const distinct = remainingTargets.find((t) => !usedTargets.has(t));
    if (distinct) thirdLeaderTarget = distinct;
  }

  return {
    division,
    teamName,
    ridersPerTeam: squadSize,
    riderIds: chosen.map((r) => r.id),
    leaderCount: 2,
    leaderTarget,
    secondaryLeaderTarget,
    thirdLeaderTarget,
    opponentMode: "rival-match",
    teamCount: clampTeamRaceCount(DEFAULT_TEAM_RACE_TEAM_COUNT, division, squadSize),
  };
}

export function buildDefaultGroupRideSelection(
  preferredRiderId?: string,
  divisionArg?: TourDivision
): GroupRideSelection {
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

  const teammates = selectClosestRatingTeammates(
    preferred,
    roster,
    (pro) => calculateRiderRating(pro, division).rating,
    8
  );

  return {
    division,
    teamName: preferred.team,
    playerRiderId: preferred.id,
    riderIds: [preferred.id, ...teammates.map((m) => m.id)],
  };
}

function getTargetAffinityPenalty(pro: ProRiderDefinition, target: CompetitionTarget): number {
  const p = pro.phenotype.toLowerCase();
  if (target === "sprint") {
    if (p.includes("sprinter")) return 0;
    if (p.includes("puncheur") || p.includes("rouleur")) return 4.5;
    return 11.0;
  }
  if (target === "kom") {
    if (p.includes("climber")) return 0;
    if (p.includes("all-rounder")) return 2.5;
    if (p.includes("puncheur")) return 4.0;
    return 10.5;
  }
  if (p.includes("all-rounder") || p.includes("climber")) return 0;
  if (p.includes("rouleur") || p.includes("puncheur")) return 3.5;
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
  const targetSquadSize = Math.max(leaderCount, userSlots.length);
  const candidates = sorted.slice(0, Math.min(sorted.length, Math.max(9, targetSquadSize + 3)));
  const l1Target = userSlots[0]?.target || "gc";
  const l2Target = userSlots[1]?.target || "gc";
  const l3Target = userSlots[2]?.target || "kom";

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

  const domPicked: Array<{ pro: ProRiderDefinition; rating: number }> = [];
  let domError = 0;
  for (let k = leaderCount; k < targetSquadSize; k++) {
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
  const leaderRoles: StageRaceTeamRole[] = ["leader", "secondary-leader", "third-leader"];

  return {
    teamName,
    totalError: bestError + domError,
    slots: [
      ...pickedLeaderCandidates.map((cand, lIdx) => ({
        pro: cand.pro,
        rating: cand.rating,
        role: leaderRoles[lIdx] || "domestique",
        target: leaderTargets[lIdx],
        isRival: true,
      })),
      ...domPicked.map((d) => ({
        pro: d.pro,
        rating: d.rating,
        role: "domestique" as const,
        isRival: false,
      })),
    ],
  };
}

export function selectGrandTourTop5WithSprinter(
  teamPool: Array<{ pro: ProRiderDefinition; rating: number }>,
  preserveFirstSlotProId?: string,
  squadSize: number = MENS_DEFAULT_TEAM_SIZE
): Array<{ pro: ProRiderDefinition; rating: number }> {
  const targetSize = Math.max(1, squadSize);
  const sorted = [...teamPool].sort((a, b) => b.rating - a.rating);
  if (sorted.length <= targetSize) return sorted;

  let base: Array<{ pro: ProRiderDefinition; rating: number }> = [];

  if (preserveFirstSlotProId) {
    const pIdx = sorted.findIndex((item) => item.pro.id === preserveFirstSlotProId);
    if (pIdx !== -1) {
      base.push(sorted[pIdx]);
      for (const item of sorted) {
        if (base.length >= targetSize) break;
        if (item.pro.id !== preserveFirstSlotProId) {
          base.push(item);
        }
      }
    } else {
      base = sorted.slice(0, targetSize);
    }
  } else {
    base = sorted.slice(0, targetSize);
  }

  if (base.some((item) => hasPhenotype(item.pro, "sprinter"))) {
    return base;
  }

  const baseIds = new Set(base.map((b) => b.pro.id));
  const candidateSprinter = sorted.find(
    (item) => !baseIds.has(item.pro.id) && hasPhenotype(item.pro, "sprinter")
  );

  if (!candidateSprinter) {
    const candidateBackupSprint = sorted.find(
      (item) => !baseIds.has(item.pro.id) && (hasPhenotype(item.pro, "puncheur") || hasPhenotype(item.pro, "rouleur"))
    );
    if (!candidateBackupSprint) return base;
    base[targetSize - 1] = candidateBackupSprint;
    return base;
  }

  base[targetSize - 1] = candidateSprinter;
  return base;
}

export function assignGrandTourLeadersForTop5(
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
    role: "leader",
    target: t0,
    isRival: true,
  });

  const usedTargets = new Set<CompetitionTarget>([t0]);
  const maxLeaders = Math.min(3, Math.max(1, top5.length - 1));
  let activeLeaders = 1;

  for (let idx = 1; idx < top5.length; idx++) {
    const item = top5[idx];
    const inferred = inferCompetitionTargetFromPhenotype(item.pro.phenotype);

    if (idx === 1 && activeLeaders === 1 && activeLeaders < maxLeaders) {
      const hasDistinctSpecialty = !usedTargets.has(inferred);
      if (
        item.rating >= 66 ||
        (item.rating >= 60 && hasDistinctSpecialty) ||
        (hasDistinctSpecialty && inferred === "sprint" && item.rating >= 48)
      ) {
        const sprPower = getProRiderSprintPower(item.pro);
        const strongSprintPuncheur =
          hasPhenotype(item.pro, "puncheur") &&
          !usedTargets.has("sprint") &&
          sprPower >= 1350;
        const chosenTarget = hasDistinctSpecialty
          ? inferred
          : hasPhenotype(item.pro, "sprinter") || hasPhenotype(item.pro, "rouleur") || strongSprintPuncheur
          ? "sprint"
          : hasPhenotype(item.pro, "climber") || hasPhenotype(item.pro, "puncheur")
          ? "kom"
          : inferred;
        usedTargets.add(chosenTarget);
        activeLeaders = 2;
        slots.push({
          pro: item.pro,
          rating: item.rating,
          role: "secondary-leader",
          target: chosenTarget,
          isRival: true,
        });
        continue;
      }
    } else if (idx === 2 && activeLeaders === 2 && activeLeaders < maxLeaders) {
      const hasDistinctSpecialty = !usedTargets.has(inferred);
      if (
        (item.rating >= 69 && hasDistinctSpecialty) ||
        (item.rating >= 74 && leader0.rating - item.rating <= 14) ||
        (hasDistinctSpecialty && inferred === "sprint" && item.rating >= 48)
      ) {
        const chosenTarget = hasDistinctSpecialty
          ? inferred
          : (["sprint", "kom", "gc"] as CompetitionTarget[]).find((t) => !usedTargets.has(t)) || inferred;
        usedTargets.add(chosenTarget);
        activeLeaders = 3;
        slots.push({
          pro: item.pro,
          rating: item.rating,
          role: "third-leader",
          target: chosenTarget,
          isRival: true,
        });
        continue;
      }
    } else if (
      activeLeaders < maxLeaders &&
      !usedTargets.has("sprint") &&
      hasPhenotype(item.pro, "sprinter") &&
      item.rating >= 45
    ) {
      const role = activeLeaders === 1 ? "secondary-leader" : "third-leader";
      usedTargets.add("sprint");
      activeLeaders++;
      slots.push({
        pro: item.pro,
        rating: item.rating,
        role,
        target: "sprint",
        isRival: true,
      });
      continue;
    }

    slots.push({
      pro: item.pro,
      rating: item.rating,
      role: "domestique",
      isRival: false,
    });
  }

  return slots;
}

export interface CustomTeamPelotonOptions {
  route?: CourseRoute | null;
  tour?: StageRaceDefinition | null;
  uciCategory?: UciRaceCategory;
  isStageRace?: boolean;
}

export function createCustomTeamPeloton(
  selection: StageRaceTeamSelection,
  divisionArg?: TourDivision,
  options?: CustomTeamPelotonOptions
): RiderState[] {
  const division = divisionArg ?? selection.division ?? inferDivisionFromRiderId(selection.riderIds[0]);
  const squadSize = getEffectiveSquadSizeForSelection(selection, division);
  const roster = getRosterForDivision(division);
  const summaries = getWorldTourTeamSummaries(squadSize, division);
  const validTeamName = summaries.some((s) => s.teamName === selection.teamName)
    ? selection.teamName
    : summaries[0].teamName;

  const effectiveLeaderCount = Math.min(
    getEffectiveLeaderCount(selection),
    Math.max(1, squadSize)
  ) as 1 | 2 | 3;
  const thirdTarget = selection.thirdLeaderTarget || "kom";

  const teamRoster = roster
    .filter((r) => r.team === validTeamName)
    .map((pro) => ({ pro, rating: calculateRiderRating(pro, division).rating }))
    .sort((a, b) => b.rating - a.rating);

  const userPros: ProRiderDefinition[] = [];
  for (const rawId of selection.riderIds) {
    const id = resolveCanonicalRiderId(rawId);
    const found = teamRoster.find((item) => item.pro.id === id)?.pro;
    if (found && !userPros.some((u) => u.id === found.id)) {
      userPros.push(found);
    }
    if (userPros.length >= squadSize) break;
  }

  for (const item of teamRoster) {
    if (userPros.length >= squadSize) break;
    if (!userPros.some((u) => u.id === item.pro.id)) {
      userPros.push(item.pro);
    }
  }

  const peloton: RiderState[] = [];
  let bibCounter = 1;
  const requestedPlayerId = selection.playerRiderId
    ? resolveCanonicalRiderId(selection.playerRiderId)
    : undefined;
  const resolvedPlayerId =
    requestedPlayerId && userPros.some((p) => p.id === requestedPlayerId)
      ? requestedPlayerId
      : userPros[0]?.id;

  const userSlotsMeta = userPros.map((pro, idx) => {
    const rating = calculateRiderRating(pro, division).rating;
    const role = getTeamRoleForSlot(idx, effectiveLeaderCount);
    const target =
      role === "leader"
        ? selection.leaderTarget
        : role === "secondary-leader"
        ? selection.secondaryLeaderTarget
        : role === "third-leader"
        ? thirdTarget
        : undefined;

    const rState = createRiderStateFromPro(
      pro,
      pro.id === resolvedPlayerId,
      bibCounter++,
      (bibCounter - 2) * 0.7,
      false,
      true,
      division
    );
    rState.teamRole = role;
    rState.teamTarget = target;
    rState.isUserTeam = true;
    rState.raceMode = "team";
    peloton.push(rState);

    return { pro, rating, role, target };
  });

  const teamPools = new Map<string, Array<{ pro: ProRiderDefinition; rating: number }>>();
  for (const pro of roster) {
    if (pro.team === validTeamName) continue;
    const rating = calculateRiderRating(pro, division).rating;
    const list = teamPools.get(pro.team) || [];
    list.push({ pro, rating });
    teamPools.set(pro.team, list);
  }

  const eligibleTeams = Array.from(teamPools.entries()).filter(
    ([, pool]) => pool.length >= squadSize
  );
  const totalTeams = clampTeamRaceCount(selection.teamCount, division, squadSize);
  const opponentLimit = Math.max(1, totalTeams - 1);

  const teamTierMap = classifyTeamTiersFromRatings(
    roster,
    (rider) => calculateRiderRating(rider as ProRiderDefinition, division).rating,
    { division }
  );
  const seasonEvent = selection.seasonContext
    ? selection.seasonContext.calendar[selection.seasonContext.eventIndex]
    : undefined;
  const effectiveRoute = options?.route ?? seasonEvent?.route ?? null;
  const effectiveTour = options?.tour ?? seasonEvent?.tour ?? null;
  const effectiveIsStageRace =
    options?.isStageRace ??
    selection.isStageRace ??
    Boolean(effectiveTour);
  const effectiveUciCategory: UciRaceCategory | undefined =
    options?.uciCategory ??
    selection.uciCategory ??
    seasonEvent?.uciCategory ??
    (effectiveTour
      ? resolveUciRaceCategory({
          uciCategory: effectiveTour.uciCategory,
          id: effectiveTour.id,
          name: effectiveTour.name,
          stageCount: effectiveTour.stages.length,
        })
      : effectiveRoute
        ? resolveUciRaceCategory({
            uciCategory: effectiveRoute.uciCategory,
            id: effectiveRoute.id,
            name: effectiveRoute.name,
          })
        : undefined);

  const buildStartlistCandidates = () =>
    eligibleTeams.map(([teamName, pool]) => {
      const topSlice = [...pool].sort((x, y) => y.rating - x.rating).slice(0, squadSize);
      const avgRating =
        topSlice.length > 0
          ? topSlice.reduce((sum, item) => sum + item.rating, 0) / topSlice.length
          : 0;
      const tier: TeamTier = teamTierMap[teamName]?.tier ?? 2;
      return {
        teamName,
        tier,
        avgRating,
        payload: pool,
      };
    });

  let chosenRivalSquads: MatchedRivalSquad[] = [];

  if (selection.seasonContext) {
    // Season / Career Mode: Independent fatigue-aware lookahead scheduler + UCI division startlist mix
    const {
      eventIndex,
      calendar,
      fatiguedRiderIds,
      aiRoleProfilesByRiderId,
    } = selection.seasonContext;

    const invitedTeams = selectStartlistTeamsByUciCategory(
      buildStartlistCandidates(),
      effectiveUciCategory,
      opponentLimit
    );

    chosenRivalSquads = invitedTeams.map(({ teamName, tier, payload: pool }) => {
      const teamPros = pool.map((p) => p.pro);
      const { selectedRiders } = selectSeasonAiTeamSquad({
        teamRiders: teamPros,
        currentEventIndex: eventIndex,
        calendar,
        fatiguedRiderIds,
        aiRoleProfilesByRiderId,
        division,
        ridersPerTeam: squadSize,
        eventUciCategory: effectiveUciCategory,
        teamTier: tier,
      });
      const selectedPool = selectedRiders.map((s) => ({
        pro: s.pro,
        rating: s.rating,
      }));
      return {
        teamName,
        totalError: -selectedRiders.reduce((sum, s) => sum + s.selectionScore, 0),
        slots: assignGrandTourLeadersForTop5(selectedPool),
      };
    });
  } else if (selection.opponentMode === "grand-tour-top5") {
    const invitedTeams = effectiveUciCategory
      ? selectStartlistTeamsByUciCategory(
          buildStartlistCandidates(),
          effectiveUciCategory,
          opponentLimit
        )
      : buildStartlistCandidates()
          .sort((a, b) => b.avgRating - a.avgRating || a.teamName.localeCompare(b.teamName))
          .slice(0, opponentLimit);

    chosenRivalSquads = invitedTeams.map(({ teamName, tier, payload: pool }) => {
      const topSquad =
        effectiveRoute || effectiveTour || effectiveUciCategory === "class1"
          ? selectCourseFitSquad({
              pool,
              squadSize,
              division,
              route: effectiveRoute,
              tour: effectiveTour,
              isStageRace: effectiveIsStageRace,
              uciCategory: effectiveUciCategory,
              teamTier: tier,
            })
          : selectGrandTourTop5WithSprinter(pool, undefined, squadSize);
      const avgRating =
        topSquad.length > 0
          ? topSquad.reduce((sum, item) => sum + item.rating, 0) / topSquad.length
          : 0;
      return {
        teamName,
        totalError: -avgRating,
        slots: assignGrandTourLeadersForTop5(topSquad),
      };
    });
  } else {
    // Rival-match mode: when a route is provided, bias rival pools toward course-fitting riders
    const candidateTeams =
      effectiveUciCategory === "class1"
        ? selectStartlistTeamsByUciCategory(
            buildStartlistCandidates(),
            effectiveUciCategory,
            Math.max(opponentLimit, Math.min(eligibleTeams.length, opponentLimit + 4))
          ).map((c) => [c.teamName, c.payload] as [string, Array<{ pro: ProRiderDefinition; rating: number }>])
        : eligibleTeams;

    chosenRivalSquads = candidateTeams
      .map(([teamName, pool]) => {
        const tier: TeamTier = teamTierMap[teamName]?.tier ?? 2;
        // If route or Class 1 gate is active, pre-filter/rank pool toward terrain-appropriate riders
        // while keeping enough depth for fair rating matching
        const workingPool =
          effectiveRoute || effectiveTour || effectiveUciCategory === "class1"
            ? selectCourseFitSquad({
                pool,
                squadSize: Math.min(pool.length, Math.max(squadSize + 4, Math.ceil(pool.length * 0.65))),
                division,
                route: effectiveRoute,
                tour: effectiveTour,
                isStageRace: effectiveIsStageRace,
                uciCategory: effectiveUciCategory,
                teamTier: tier,
              })
            : pool;
        return matchCandidateTeamToUserSlots(
          teamName,
          workingPool,
          userSlotsMeta,
          effectiveLeaderCount
        );
      })
      .sort((a, b) => a.totalError - b.totalError)
      .slice(0, opponentLimit);
  }

  for (const squad of chosenRivalSquads) {
    const domIndices = squad.slots
      .map((s, idx) => (s.role === "domestique" ? idx : -1))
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
      rState.raceMode = "team";
      if (sIdx === attackerSlotIdx) {
        rState.isTeamAttacker = true;
        rState.teamAttacksRemaining = 2;
      }
      peloton.push(rState);
    });
  }

  if (selection.seasonContext) {
    applySeasonFatigueToRiders(peloton, selection.seasonContext.fatiguedRiderIds);
  }

  assignUciBibNumbers(peloton);
  return randomizeStartingGrid(peloton);
}

export interface NationalTeamSummary {
  countryCode: string;
  teamName: string;
  flag: string;
  riderCount: number;
  maxSquadSize: number;
  top5SumRating: number;
  top5AvgRating: number;
  palette: NationalKitPalette;
  topRiderNames: string[];
}

export function getCountryRiderCount(
  countryCode: string,
  division: TourDivision = "mens"
): number {
  const code = (countryCode || "").toUpperCase().trim();
  return getRosterForDivision(division).filter(
    (r) => (r.nationality || "").toUpperCase().trim() === code
  ).length;
}

export function getNationalTeamSummaries(
  division: TourDivision = "mens"
): NationalTeamSummary[] {
  const roster = getRosterForDivision(division);
  const byCountry = new Map<string, Array<{ pro: ProRiderDefinition; rating: number }>>();
  for (const pro of roster) {
    const code = (pro.nationality || "").toUpperCase().trim();
    if (!code) continue;
    const rating = calculateRiderRating(pro, division).rating;
    const list = byCountry.get(code) || [];
    list.push({ pro, rating });
    byCountry.set(code, list);
  }

  const summaries: NationalTeamSummary[] = [];
  for (const [countryCode, list] of byCountry.entries()) {
    const sorted = [...list].sort((a, b) => {
      if (Math.abs(b.rating - a.rating) > 0.001) return b.rating - a.rating;
      return b.pro.criticalPower - a.pro.criticalPower;
    });
    const maxSquadSize = Math.min(WORLD_CHAMPIONSHIPS_MAX_PER_COUNTRY, sorted.length);
    const topCap = sorted.slice(0, maxSquadSize);
    const rawSum = topCap.reduce((sum, item) => sum + item.rating, 0);
    const top5SumRating = Math.round(rawSum * 10) / 10;
    const top5AvgRating = Math.round((rawSum / topCap.length) * 10) / 10;
    const spec = getNationalTeamSpec(countryCode);
    summaries.push({
      countryCode,
      teamName: spec.name,
      flag: getCountryFlag(countryCode),
      riderCount: sorted.length,
      maxSquadSize,
      top5SumRating,
      top5AvgRating,
      palette: spec.primary,
      topRiderNames: topCap.slice(0, 3).map((item) => item.pro.name),
    });
  }

  return summaries.sort((a, b) => {
    if (Math.abs(b.top5SumRating - a.top5SumRating) > 0.001) {
      return b.top5SumRating - a.top5SumRating;
    }
    if (b.riderCount !== a.riderCount) return b.riderCount - a.riderCount;
    return a.teamName.localeCompare(b.teamName);
  });
}

export function clampWorldChampionshipsPelotonSize(
  pelotonSize: number | undefined,
  division: TourDivision = "mens"
): number {
  const maxEligible = Math.max(8, getMaxWorldChampionshipsPelotonSize(division));
  const raw =
    typeof pelotonSize === "number" && Number.isFinite(pelotonSize)
      ? Math.round(pelotonSize)
      : 50;
  return Math.max(8, Math.min(maxEligible, raw));
}

export function getWorldChampionshipsPelotonPresets(
  division: TourDivision = "mens"
): number[] {
  const maxEligible = Math.max(8, getMaxWorldChampionshipsPelotonSize(division));
  const candidates = [25, 50, 75, 100, maxEligible].filter(
    (n) => n >= 8 && n <= maxEligible
  );
  return Array.from(new Set(candidates)).sort((a, b) => a - b);
}

function computeWorldChampCourseFitScore(
  pro: ProRiderDefinition,
  rating: number,
  division: TourDivision,
  route?: CourseRoute | null
): number {
  if (!route) return rating;
  const archetype = classifyCourseArchetype(route).archetype;
  const archScore = computeStageLeadershipScore({ ...pro, rating }, archetype, division);
  const normRating =
    division === "womens" ? ((rating - 60) / 32) * 100 : ((rating - 65) / 30) * 100;
  return archScore * 0.60 + normRating * 0.40;
}

export function buildWorldChampionshipsTeamSelectionForCountry(
  countryCode: string,
  division: TourDivision = "mens",
  preferredPlayerId?: string,
  pelotonSize?: number,
  routeArg?: CourseRoute | null
): StageRaceTeamSelection {
  const code = (countryCode || "").toUpperCase().trim();
  const roster = getRosterForDivision(division);
  const countryRiders = roster
    .filter((r) => (r.nationality || "").toUpperCase().trim() === code)
    .map((pro) => {
      const rating = calculateRiderRating(pro, division).rating;
      return {
        pro,
        rating,
        fitScore: computeWorldChampCourseFitScore(pro, rating, division, routeArg),
      };
    })
    .sort((a, b) => {
      if (Math.abs(b.fitScore - a.fitScore) > 0.001) return b.fitScore - a.fitScore;
      if (Math.abs(b.rating - a.rating) > 0.001) return b.rating - a.rating;
      return b.pro.criticalPower - a.pro.criticalPower;
    });

  const maxSquad = Math.min(WORLD_CHAMPIONSHIPS_MAX_PER_COUNTRY, countryRiders.length);
  const canonicalPref = preferredPlayerId
    ? resolveCanonicalRiderId(preferredPlayerId)
    : undefined;
  const chosen: ProRiderDefinition[] = [];

  if (canonicalPref) {
    const prefItem = countryRiders.find((item) => item.pro.id === canonicalPref);
    if (prefItem) {
      chosen.push(prefItem.pro);
    }
  }
  for (const item of countryRiders) {
    if (chosen.length >= maxSquad) break;
    if (!chosen.some((p) => p.id === item.pro.id)) {
      chosen.push(item.pro);
    }
  }

  if (routeArg && chosen.length > 0) {
    const plan = resolveTeamStagePlan({
      squad: chosen.map((p) => ({
        ...p,
        rating: calculateRiderRating(p, division).rating,
      })),
      route: routeArg,
      division,
      isStageRace: false,
      maxLeaders: chosen.length >= 3 ? 2 : 1,
    });
    return {
      division,
      teamName: getNationalTeamDisplayName(code),
      countryCode: code,
      worldChampPelotonSize: clampWorldChampionshipsPelotonSize(pelotonSize, division),
      riderIds: plan.orderedRiderIds,
      playerRiderId:
        canonicalPref && plan.orderedRiderIds.includes(canonicalPref)
          ? canonicalPref
          : plan.orderedRiderIds[0],
      leaderCount: plan.leaderCount,
      leaderTarget: plan.leaderTarget,
      secondaryLeaderTarget: plan.secondaryLeaderTarget,
      thirdLeaderTarget: plan.thirdLeaderTarget,
      protectedSprinterId: plan.protectedSprinterId,
      opponentMode: "grand-tour-top5",
      uciCategory: "worldtour",
      isStageRace: false,
    };
  }

  const slot0 = chosen[0];
  const slot1 = chosen[1];
  const slot2 = chosen[2];
  const leaderTarget = inferCompetitionTargetFromPhenotype(slot0?.phenotype);
  let secondaryLeaderTarget = inferCompetitionTargetFromPhenotype(slot1?.phenotype);
  if (leaderTarget === "gc" && secondaryLeaderTarget === "gc" && slot1) {
    if (hasPhenotype(slot1, "sprinter") || hasPhenotype(slot1, "rouleur")) {
      secondaryLeaderTarget = "sprint";
    }
  }
  const thirdLeaderTarget: CompetitionTarget = inferCompetitionTargetFromPhenotype(slot2?.phenotype);
  const leaderCount: 1 | 2 | 3 = chosen.length >= 3 ? 2 : 1;

  return {
    division,
    teamName: getNationalTeamDisplayName(code),
    countryCode: code,
    worldChampPelotonSize: clampWorldChampionshipsPelotonSize(pelotonSize, division),
    riderIds: chosen.map((p) => p.id),
    playerRiderId: chosen[0]?.id,
    leaderCount,
    leaderTarget,
    secondaryLeaderTarget,
    thirdLeaderTarget,
    opponentMode: "grand-tour-top5",
    uciCategory: "worldtour",
    isStageRace: false,
  };
}

export function buildDefaultWorldChampionshipsTeamSelection(
  preferredRiderId?: string,
  divisionArg?: TourDivision,
  pelotonSize?: number,
  routeArg?: CourseRoute | null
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

  return buildWorldChampionshipsTeamSelectionForCountry(
    preferred.nationality,
    division,
    preferred.id,
    pelotonSize,
    routeArg
  );
}

export interface WorldChampionshipsQualifiedNation {
  countryCode: string;
  teamName: string;
  flag: string;
  isUserNation: boolean;
  palette: NationalKitPalette;
  riders: Array<{ pro: ProRiderDefinition; rating: number }>;
  totalRating: number;
}

export function resolveWorldChampionshipsQualifiedField(
  selection: StageRaceTeamSelection,
  pelotonSizeArg?: number,
  divisionArg?: TourDivision,
  routeArg?: CourseRoute | null
): {
  division: TourDivision;
  targetPelotonSize: number;
  userNation: WorldChampionshipsQualifiedNation;
  rivalNations: WorldChampionshipsQualifiedNation[];
  allNations: WorldChampionshipsQualifiedNation[];
  resolvedPalettes: Record<string, NationalKitPalette>;
} {
  const division =
    divisionArg ?? selection.division ?? inferDivisionFromRiderId(selection.riderIds[0]);
  const roster = getRosterForDivision(division);

  const fallbackRider =
    findProRiderById(selection.playerRiderId || selection.riderIds[0] || "", division) ||
    roster[0];
  const playerCountry = (
    selection.countryCode ||
    fallbackRider?.nationality ||
    "BEL"
  )
    .toUpperCase()
    .trim();

  const countryRoster = roster
    .filter((r) => (r.nationality || "").toUpperCase().trim() === playerCountry)
    .map((pro) => {
      const rating = calculateRiderRating(pro, division).rating;
      return {
        pro,
        rating,
        fitScore: computeWorldChampCourseFitScore(pro, rating, division, routeArg),
      };
    })
    .sort((a, b) => {
      if (Math.abs(b.fitScore - a.fitScore) > 0.001) return b.fitScore - a.fitScore;
      if (Math.abs(b.rating - a.rating) > 0.001) return b.rating - a.rating;
      return b.pro.criticalPower - a.pro.criticalPower;
    });

  const maxUserSquad = Math.min(WORLD_CHAMPIONSHIPS_MAX_PER_COUNTRY, countryRoster.length);
  const userPros: Array<{ pro: ProRiderDefinition; rating: number }> = [];
  for (const rawId of selection.riderIds) {
    const id = resolveCanonicalRiderId(rawId);
    const found = countryRoster.find((item) => item.pro.id === id);
    if (found && !userPros.some((u) => u.pro.id === found.pro.id)) {
      userPros.push({ pro: found.pro, rating: found.rating });
    }
    if (userPros.length >= maxUserSquad) break;
  }
  for (const item of countryRoster) {
    if (userPros.length >= maxUserSquad) break;
    if (!userPros.some((u) => u.pro.id === item.pro.id)) {
      userPros.push({ pro: item.pro, rating: item.rating });
    }
  }

  const targetPelotonSize = clampWorldChampionshipsPelotonSize(
    pelotonSizeArg ?? selection.worldChampPelotonSize,
    division
  );
  const spotsForRivals = Math.max(0, targetPelotonSize - userPros.length);

  // Fill remaining peloton spots with the globally best-fit riders for the Worlds course
  // outside the player's country, strictly capped at 5 riders per country.
  const otherCandidates = roster
    .filter((pro) => (pro.nationality || "").toUpperCase().trim() !== playerCountry)
    .map((pro) => {
      const rating = calculateRiderRating(pro, division).rating;
      return {
        pro,
        rating,
        fitScore: computeWorldChampCourseFitScore(pro, rating, division, routeArg),
      };
    })
    .sort((a, b) => {
      if (Math.abs(b.fitScore - a.fitScore) > 0.001) return b.fitScore - a.fitScore;
      if (Math.abs(b.rating - a.rating) > 0.001) return b.rating - a.rating;
      if (b.pro.criticalPower !== a.pro.criticalPower) {
        return b.pro.criticalPower - a.pro.criticalPower;
      }
      return a.pro.id.localeCompare(b.pro.id);
    });

  const rivalCounts = new Map<string, number>();
  const rivalByCountry = new Map<string, Array<{ pro: ProRiderDefinition; rating: number; fitScore: number }>>();
  let admittedRivals = 0;

  for (const cand of otherCandidates) {
    if (admittedRivals >= spotsForRivals) break;
    const code = (cand.pro.nationality || "").toUpperCase().trim();
    if (!code) continue;
    const cnt = rivalCounts.get(code) || 0;
    if (cnt >= WORLD_CHAMPIONSHIPS_MAX_PER_COUNTRY) continue;
    rivalCounts.set(code, cnt + 1);
    const list = rivalByCountry.get(code) || [];
    list.push(cand);
    rivalByCountry.set(code, list);
    admittedRivals++;
  }

  const rivalEntries = Array.from(rivalByCountry.entries())
    .map(([countryCode, riders]) => {
      const sorted = [...riders]
        .sort((a, b) => b.fitScore - a.fitScore || b.rating - a.rating)
        .map(({ pro, rating }) => ({ pro, rating }));
      const totalRating =
        Math.round(sorted.reduce((sum, item) => sum + item.rating, 0) * 10) / 10;
      return { countryCode, riders: sorted, totalRating };
    })
    .sort((a, b) => {
      if (b.riders.length !== a.riders.length) return b.riders.length - a.riders.length;
      if (Math.abs(b.totalRating - a.totalRating) > 0.001) {
        return b.totalRating - a.totalRating;
      }
      return a.countryCode.localeCompare(b.countryCode);
    });

  const orderedCodes = [playerCountry, ...rivalEntries.map((r) => r.countryCode)];
  const resolvedPalettes = resolveClashFreeNationalPalettes(orderedCodes);

  const userTotalRating =
    Math.round(userPros.reduce((sum, item) => sum + item.rating, 0) * 10) / 10;
  const userNation: WorldChampionshipsQualifiedNation = {
    countryCode: playerCountry,
    teamName: getNationalTeamDisplayName(playerCountry),
    flag: getCountryFlag(playerCountry),
    isUserNation: true,
    palette: resolvedPalettes[playerCountry] || getNationalTeamSpec(playerCountry).primary,
    riders: userPros,
    totalRating: userTotalRating,
  };

  const rivalNations: WorldChampionshipsQualifiedNation[] = rivalEntries.map((entry) => ({
    countryCode: entry.countryCode,
    teamName: getNationalTeamDisplayName(entry.countryCode),
    flag: getCountryFlag(entry.countryCode),
    isUserNation: false,
    palette:
      resolvedPalettes[entry.countryCode] || getNationalTeamSpec(entry.countryCode).primary,
    riders: entry.riders,
    totalRating: entry.totalRating,
  }));

  return {
    division,
    targetPelotonSize,
    userNation,
    rivalNations,
    allNations: [userNation, ...rivalNations],
    resolvedPalettes,
  };
}

export function createWorldChampionshipsPeloton(
  selection: StageRaceTeamSelection,
  pelotonSizeArg?: number,
  divisionArg?: TourDivision,
  routeArg?: CourseRoute | null
): RiderState[] {
  const { division, userNation, rivalNations } = resolveWorldChampionshipsQualifiedField(
    selection,
    pelotonSizeArg,
    divisionArg,
    routeArg
  );

  const effectiveLeaderCount = Math.min(
    getEffectiveLeaderCount(selection),
    Math.max(1, userNation.riders.length)
  ) as 1 | 2 | 3;
  const thirdTarget = selection.thirdLeaderTarget || "kom";

  const requestedPlayerId = selection.playerRiderId
    ? resolveCanonicalRiderId(selection.playerRiderId)
    : undefined;
  const resolvedPlayerId =
    requestedPlayerId && userNation.riders.some((r) => r.pro.id === requestedPlayerId)
      ? requestedPlayerId
      : userNation.riders[0]?.pro.id;

  const peloton: RiderState[] = [];
  let bibCounter = 1;

  // Player's National Team
  userNation.riders.forEach((item, idx) => {
    const role = getTeamRoleForSlot(idx, effectiveLeaderCount);
    const target =
      role === "leader"
        ? selection.leaderTarget
        : role === "secondary-leader"
        ? selection.secondaryLeaderTarget
        : role === "third-leader"
        ? thirdTarget
        : undefined;

    const rState = createRiderStateFromPro(
      item.pro,
      item.pro.id === resolvedPlayerId,
      bibCounter++,
      (bibCounter - 2) * 0.7,
      false,
      true,
      division
    );
    rState.team = userNation.teamName;
    rState.jerseyColor = userNation.palette.jersey;
    rState.accentColor = userNation.palette.accent;
    rState.helmetColor = userNation.palette.helmet;
    rState.teamRole = role;
    rState.teamTarget = target;
    rState.isUserTeam = true;
    rState.raceMode = "team";
    peloton.push(rState);
  });

  // Rival National Teams (varying sizes 1..5 capped at 5 per country)
  for (const nation of rivalNations) {
    const slots = assignGrandTourLeadersForTop5(nation.riders);
    const domIndices = slots
      .map((s, idx) => (s.role === "domestique" ? idx : -1))
      .filter((idx) => idx !== -1);
    const attackerSlotIdx = domIndices.length > 0 ? domIndices[0] : -1;

    slots.forEach((slot, sIdx) => {
      const rState = createRiderStateFromPro(
        slot.pro,
        false,
        bibCounter++,
        (bibCounter - 2) * 0.7,
        slot.isRival,
        true,
        division
      );
      rState.team = nation.teamName;
      rState.jerseyColor = nation.palette.jersey;
      rState.accentColor = nation.palette.accent;
      rState.helmetColor = nation.palette.helmet;
      rState.teamRole = slot.role;
      rState.teamTarget = slot.target;
      rState.isUserTeam = false;
      rState.raceMode = "team";
      if (sIdx === attackerSlotIdx) {
        rState.isTeamAttacker = true;
        rState.teamAttacksRemaining = 2;
      }
      peloton.push(rState);
    });
  }

  assignUciBibNumbers(peloton);
  return randomizeStartingGrid(peloton);
}

export const MANUAL_ORDER_HOLD_SECONDS = 300;

export function switchActiveUserRider(
  peloton: RiderState[],
  targetRiderId: string
): RiderState | null {
  const target = peloton.find((r) => r.id === targetRiderId);
  if (!target || !target.isUserTeam) return null;
  const current = peloton.find((r) => r.isPlayer);
  if (current) {
    current.isPlayer = false;
    current.playerLaneSide = null;
    current.playerLaneSideTimer = 0;
    if (current.controlMode === "manual" && current.manualOrderArmed) {
      current.manualOrderTimer = MANUAL_ORDER_HOLD_SECONDS;
    } else {
      current.controlMode = "tactical";
      current.manualOrderTimer = 0;
      current.manualOrderArmed = false;
      current.followTargetId = null;
    }
  }
  target.isPlayer = true;
  return target;
}

export function clearRiderManualOrderHold(
  peloton: RiderState[],
  riderId: string
): RiderState | null {
  const rider = peloton.find((r) => r.id === riderId);
  if (!rider) return null;
  rider.manualOrderTimer = 0;
  rider.manualOrderArmed = false;
  rider.controlMode = "tactical";
  rider.followTargetId = null;
  return rider;
}
