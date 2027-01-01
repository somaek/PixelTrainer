/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type OfficialUciRaceCategory = 'worldtour' | 'proseries' | 'class1';
export type ChampionshipUciCategory = 'world_championship' | 'national_championship';
export type UciRaceCategory = OfficialUciRaceCategory | ChampionshipUciCategory | 'exhibition';
export type SeasonCampaignLevel = 'mixed' | OfficialUciRaceCategory;

export const UCI_RACE_CATEGORY_OPTIONS: readonly UciRaceCategory[] = [
  'worldtour',
  'proseries',
  'class1',
  'world_championship',
  'national_championship',
  'exhibition',
] as const;

export const SEASON_CAMPAIGN_LEVEL_OPTIONS: readonly SeasonCampaignLevel[] = [
  'mixed',
  'worldtour',
  'proseries',
  'class1',
] as const;

export interface UciCategoryMeta {
  category: UciRaceCategory;
  label: string;
  shortLabel: string;
  uciCode: string;
  tier: 1 | 2 | 3;
  badgeClass: string;
  accentColor: string;
}

export function isExhibitionCategory(value: unknown): value is 'exhibition' {
  return value === 'exhibition';
}

export function isChampionshipCategory(value: unknown): value is ChampionshipUciCategory {
  return value === 'world_championship' || value === 'national_championship';
}

export function isStandardCalendarExcludedCategory(value: unknown): boolean {
  return isExhibitionCategory(value) || isChampionshipCategory(value);
}

export function isOfficialUciRaceCategory(value: unknown): value is OfficialUciRaceCategory {
  return value === 'worldtour' || value === 'proseries' || value === 'class1';
}

export function isUciRaceCategory(value: unknown): value is UciRaceCategory {
  return (
    isOfficialUciRaceCategory(value) ||
    isChampionshipCategory(value) ||
    isExhibitionCategory(value)
  );
}

export function isSeasonCampaignLevel(value: unknown): value is SeasonCampaignLevel {
  return (
    value === 'mixed' ||
    value === 'worldtour' ||
    value === 'proseries' ||
    value === 'class1'
  );
}

export function uciCategoryToTier(cat: UciRaceCategory): 1 | 2 | 3 {
  if (cat === 'worldtour' || cat === 'world_championship') return 1;
  if (cat === 'proseries' || cat === 'national_championship') return 2;
  return 3;
}

export function tierToUciCategory(tier: number): UciRaceCategory {
  if (tier <= 1) return 'worldtour';
  if (tier === 2) return 'proseries';
  return 'class1';
}

const MONUMENT_PATTERNS = [
  'milano-sanremo',
  'milano sanremo',
  'milan-san remo',
  'milan san remo',
  'ronde van vlaanderen',
  'tour of flanders',
  'flanders',
  'paris-roubaix',
  'paris roubaix',
  'li-ge-bastogne',
  'liege-bastogne',
  'liège-bastogne',
  'lombardia',
  'tour of lombardy',
] as const;

export function isMonumentCourse(id?: string, name?: string): boolean {
  const hay = `${id || ''} ${name || ''}`.toLowerCase();
  if (!hay.trim()) return false;
  return MONUMENT_PATTERNS.some((pat) => hay.includes(pat));
}

export function inferShippedUciCategory(
  id?: string,
  name?: string,
  stageCount?: number
): UciRaceCategory | null {
  const hay = `${id || ''} ${name || ''}`.toLowerCase();
  if (!hay.trim()) {
    return typeof stageCount === 'number' && stageCount >= 8 ? 'worldtour' : null;
  }

  // Championships
  if (hay.includes('world-championship') || hay.includes('world championship')) {
    return 'world_championship';
  }
  if (hay.includes('national-championship') || hay.includes('national championship')) {
    return 'national_championship';
  }

  // Class 1
  if (hay.includes('philly')) {
    return 'class1';
  }

  // ProSeries
  const proSeriesPatterns = [
    'tro-bro',
    'tro bro',
    'tour-of-poland',
    'tour of poland',
    'tour de pologne',
    'renewi',
    'benelux',
  ];
  for (const pat of proSeriesPatterns) {
    if (hay.includes(pat)) {
      return 'proseries';
    }
  }

  // Monuments are always WorldTour
  if (isMonumentCourse(id, name)) {
    return 'worldtour';
  }

  // WorldTour Classics & Stage Races
  const worldTourPatterns = [
    'strade-bianche',
    'strade bianche',
    'strade  bianche',
    'fleche-wallon',
    'fleche wallon',
    'flèche wallon',
    'amstel gold',
    'amstel-gold',
    'gent-wevelgem',
    'gent wevelgem',
    'e3 saxo',
    'e3-saxo',
    'harelbeke',
    'omloop',
    'dwars door vlaanderen',
    'dwars-door-vlaanderen',
    'brugge-de panne',
    'de panne',
    'san sebastian',
    'san sebastián',
    'donostia',
    'plouay',
    'bretagne classic',
    'eschborn-frankfurt',
    'cyclassics',
    'hamburg',
    'quebec',
    'québec',
    'montreal',
    'montréal',
    'tour-de-france',
    'tour de france',
    'giro d\'italia',
    'giro-d-italia',
    'giro ditalia',
    'vuelta a espana',
    'vuelta a españa',
    'la vuelta',
    'tirreno',
    'paris-nice',
    'paris nice',
    'dauphine',
    'dauphiné',
    'romandie',
    'catalunya',
    'tour de suisse',
    'tour-de-suisse',
    'itzulia',
    'basque',
    'tour-down-under',
    'tour down under',
    'uae tour',
    'uae-tour',
    'guangxi',
    'poyang',
  ];
  for (const pat of worldTourPatterns) {
    if (hay.includes(pat)) {
      return 'worldtour';
    }
  }

  if (typeof stageCount === 'number' && stageCount >= 8) {
    return 'worldtour';
  }

  return null;
}

export function resolveUciRaceCategory(input?: {
  uciCategory?: unknown;
  tier?: unknown;
  stageCount?: number;
  isMonument?: boolean;
  isGrandTour?: boolean;
  id?: string;
  name?: string;
}): UciRaceCategory {
  if (!input) return 'proseries';

  if (isUciRaceCategory(input.uciCategory)) {
    return input.uciCategory;
  }

  if (
    input.isMonument ||
    input.isGrandTour ||
    (typeof input.stageCount === 'number' && input.stageCount >= 8)
  ) {
    return 'worldtour';
  }

  const inferred = inferShippedUciCategory(input.id, input.name, input.stageCount);
  if (inferred) {
    return inferred;
  }

  if (typeof input.tier === 'number' && Number.isFinite(input.tier)) {
    return tierToUciCategory(input.tier);
  }
  if (input.tier === 'tier-1') {
    return 'worldtour';
  }
  if (input.tier === 'tier-2') {
    return 'proseries';
  }

  return 'proseries';
}

export function getUciCategoryMeta(
  cat: UciRaceCategory,
  opts?: { isStageRace?: boolean; division?: 'men' | 'women' | 'mens' | 'womens' }
): UciCategoryMeta {
  const isStage = Boolean(opts?.isStageRace);
  const isWomen = opts?.division === 'women' || opts?.division === 'womens';

  switch (cat) {
    case 'worldtour':
      return {
        category: 'worldtour',
        label: 'WorldTour',
        shortLabel: 'WT',
        uciCode: isStage ? (isWomen ? '2.WWT' : '2.UWT') : isWomen ? '1.WWT' : '1.UWT',
        tier: 1,
        badgeClass: 'bg-amber-500/20 border-amber-400 text-amber-200',
        accentColor: '#FFD700',
      };
    case 'proseries':
      return {
        category: 'proseries',
        label: 'ProSeries',
        shortLabel: 'Pro',
        uciCode: isStage ? '2.Pro' : '1.Pro',
        tier: 2,
        badgeClass: 'bg-violet-500/20 border-violet-400 text-violet-200',
        accentColor: '#A78BFA',
      };
    case 'class1':
      return {
        category: 'class1',
        label: 'Class 1',
        shortLabel: isStage ? '2.1' : '1.1',
        uciCode: isStage ? '2.1' : '1.1',
        tier: 3,
        badgeClass: 'bg-emerald-500/20 border-emerald-400 text-emerald-200',
        accentColor: '#34D399',
      };
    case 'world_championship':
      return {
        category: 'world_championship',
        label: 'World Champs',
        shortLabel: 'WC',
        uciCode: 'WC',
        tier: 1,
        badgeClass: 'bg-sky-500/20 border-sky-400 text-sky-200',
        accentColor: '#38BDF8',
      };
    case 'national_championship':
      return {
        category: 'national_championship',
        label: 'National Champs',
        shortLabel: 'NC',
        uciCode: 'NC',
        tier: 2,
        badgeClass: 'bg-teal-500/20 border-teal-400 text-teal-200',
        accentColor: '#2DD4BF',
      };
    case 'exhibition':
      return {
        category: 'exhibition',
        label: 'Exhibition',
        shortLabel: 'EXH',
        uciCode: 'EXH',
        tier: 3,
        badgeClass: 'bg-slate-600/25 border-slate-400/70 text-slate-200',
        accentColor: '#94A3B8',
      };
  }
}

export function getAdjacentUciCategories(target: UciRaceCategory): OfficialUciRaceCategory[] {
  if (target === 'class1') return ['class1', 'proseries', 'worldtour'];
  if (target === 'proseries') return ['proseries', 'class1', 'worldtour'];
  return ['worldtour', 'proseries', 'class1'];
}

export function normalizeRaceEventName(name?: string): string {
  return (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

