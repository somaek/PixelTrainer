/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  BannerCrossingRecord,
  BannerType,
  CourseBanner,
  CourseRoute,
  DifficultyLevel,
  FinishPointsType,
  KomCategory,
  MidStageRiderSnapshot,
  RaceFinisher,
  RiderState,
  RiderTourStats,
  RouteTheme,
  StageRaceDefinition,
  StageRaceMidStageSnapshot,
  StageRaceSaveData,
  StageRaceStage,
  StageRaceTeamSelection,
  TourDivision,
  TourLockedRiderDef,
  TourStageResult,
} from './types.ts';
import {
  buildDefaultStageRaceTeamSelection,
  createCustomTeamPeloton,
  getEffectiveLeaderCount,
  getResolvedPlayerRiderIdInSelection,
  getTeamRoleForSlot,
  inferDivisionFromRiderId,
  MAX_SPRINT_MULTIPLIER,
  randomizeStartingGrid,
  resolveCanonicalRiderId,
} from './roster.ts';
import { PRO_ROSTER } from './rosterData.ts';
import {
  parseGpx,
  precomputeGpxTrackPoints,
  smoothElevationProfile,
  segmentProfileIntoSectors,
} from './gpxParser.ts';
import { compactRouteForStorage, StorageLike } from './savedRoutes.ts';
import { STARTING_GELS } from './nutrition.ts';
import {
  extractGpxFallbackLocations,
  formatStandardRaceRouteName,
  resolveOsmRouteLocations,
  GpxContextHint,
} from './gpxLocation.ts';

export const STAGE_RACE_SAVE_KEYS: Record<TourDivision, string> = {
  mens: 'velopixel_stage_race_save_v1',
  womens: 'velopixel_stage_race_womens_v1',
};

export const STAGE_RACE_SAVE_KEY = STAGE_RACE_SAVE_KEYS.mens;

export function getStageRaceSaveKey(division: TourDivision = 'mens'): string {
  return STAGE_RACE_SAVE_KEYS[division] || STAGE_RACE_SAVE_KEYS.mens;
}

export function inferTourDivision(
  data?: Partial<Pick<StageRaceSaveData, 'division' | 'teamSelection' | 'lockedRoster' | 'playerRiderId'>> | null
): TourDivision {
  if (data?.division === 'womens' || data?.division === 'mens') return data.division;
  if (data?.teamSelection?.division === 'womens' || data?.teamSelection?.division === 'mens') {
    return data.teamSelection.division;
  }
  if (data?.playerRiderId?.startsWith('wpro-')) return 'womens';
  if (Array.isArray(data?.lockedRoster) && data.lockedRoster.some((r) => r.id.startsWith('wpro-'))) {
    return 'womens';
  }
  return 'mens';
}

export const KOM_POINTS_BY_CATEGORY: Record<KomCategory, number[]> = {
  hc: [20, 15, 12, 10, 8, 6, 4, 2],
  cat1: [10, 8, 6, 4, 2, 1],
  cat2: [5, 3, 2, 1],
  cat3: [3, 2, 1],
  cat4: [2, 1],
};

export const KOM_CATEGORY_LABELS: Record<KomCategory, string> = {
  hc: 'HC',
  cat1: 'Cat 1',
  cat2: 'Cat 2',
  cat3: 'Cat 3',
  cat4: 'Cat 4',
};

export const SPRINT_BANNER_POINTS = [10, 6, 4, 2, 1];
export const SPRINT_BANNER_TIME_BONUSES = [3, 2, 1];

export const FINISH_SPRINT_POINTS = [15, 12, 10, 8, 6, 5, 4, 3, 2, 1];
export const FINISH_TIME_BONUSES = [10, 6, 4];

/**
 * Infers default finish-line classification points from the closing kilometers of a course:
 * - Climb / summit finishes award category-matched KOM points.
 * - Flat, rolling, or downhill finishes award modest Sprint points.
 */
export function inferDefaultFinishPoints(route: CourseRoute | null | undefined): {
  finishPointsType: FinishPointsType;
  finishKomCategory?: KomCategory;
} {
  if (!route || !Array.isArray(route.sectors) || route.sectors.length === 0) {
    return { finishPointsType: 'sprint' };
  }

  const totalKm = Math.max(0.5, route.totalDistanceKm || 0);
  const lastSector = route.sectors[route.sectors.length - 1];
  const climbCats = new Set<KomCategory>(['hc', 'cat1', 'cat2', 'cat3', 'cat4']);

  let finishStretchGrad = lastSector?.avgGradient ?? 0;
  let final2KmGainM = 0;

  const gpxPts = route.gpxProfile?.points;
  if (Array.isArray(gpxPts) && gpxPts.length >= 2) {
    const endPt = gpxPts[gpxPts.length - 1];
    const windowStartKm = Math.max(0, totalKm - 2.0);
    let refPt = gpxPts[0];
    for (let i = gpxPts.length - 1; i >= 0; i--) {
      if (gpxPts[i].distanceKm <= windowStartKm) {
        refPt = gpxPts[i];
        break;
      }
      refPt = gpxPts[i];
    }
    const spanMeters = Math.max(200, (endPt.distanceKm - refPt.distanceKm) * 1000);
    final2KmGainM = endPt.smoothedElevationM - refPt.smoothedElevationM;
    const gpxFinishGrad = final2KmGainM / spanMeters;
    finishStretchGrad = Math.max(lastSector?.avgGradient ?? 0, gpxFinishGrad);
  }

  const lastCat = lastSector?.category as KomCategory | undefined;
  const hasClimbCatAtFinish = Boolean(lastCat && climbCats.has(lastCat));
  const isSummitFinish =
    (hasClimbCatAtFinish && finishStretchGrad >= 0.028) ||
    finishStretchGrad >= 0.035;

  if (!isSummitFinish) {
    return { finishPointsType: 'sprint' };
  }

  if (hasClimbCatAtFinish && lastCat) {
    return { finishPointsType: 'kom', finishKomCategory: lastCat };
  }

  // Size finish KOM category from the contiguous climbing approach into the finish
  let climbGainM = 0;
  for (let i = route.sectors.length - 1; i >= 0; i--) {
    const sec = route.sectors[i];
    if (sec.avgGradient < 0.02) break;
    const lenM = Math.max(0, (sec.endKm - sec.startKm) * 1000);
    climbGainM += lenM * sec.avgGradient;
  }
  const effectiveGain = Math.max(climbGainM, final2KmGainM);

  const finishKomCategory: KomCategory =
    effectiveGain >= 480
      ? 'hc'
      : effectiveGain >= 300
      ? 'cat1'
      : effectiveGain >= 170
      ? 'cat2'
      : effectiveGain >= 80
      ? 'cat3'
      : 'cat4';

  return { finishPointsType: 'kom', finishKomCategory };
}

/**
 * Resolves effective finish-line classification points for a route,
 * honoring explicit player selection or falling back to terrain defaults.
 */
export function resolveStageFinishPoints(route: CourseRoute | null | undefined): {
  finishPointsType: FinishPointsType;
  finishKomCategory?: KomCategory;
  isExplicit: boolean;
} {
  if (!route) {
    return { finishPointsType: 'sprint', isExplicit: false };
  }
  if (route.finishPointsType === 'neither') {
    return { finishPointsType: 'neither', isExplicit: true };
  }
  if (route.finishPointsType === 'sprint') {
    return { finishPointsType: 'sprint', isExplicit: true };
  }
  if (route.finishPointsType === 'kom') {
    const inferred = inferDefaultFinishPoints(route);
    return {
      finishPointsType: 'kom',
      finishKomCategory: route.finishKomCategory || inferred.finishKomCategory || 'cat2',
      isExplicit: true,
    };
  }
  const inferred = inferDefaultFinishPoints(route);
  return {
    ...inferred,
    isExplicit: false,
  };
}

export interface NextMilestoneInfo {
  kind: 'kom' | 'sprint' | 'finish' | 'finished';
  labelType: string;
  name: string;
  remainingMeters: number;
  maxPoints: number;
  pointsCategory: 'kom' | 'sprint' | 'none';
  pointsBadgeText: string;
}

/**
 * Resolves the upcoming milestone (next KOM/Sprint banner or Finish Line)
 * along with its max available classification points and points type.
 */
export function getNextMilestoneInfo(params: {
  nextBanner: CourseBanner | undefined;
  route: CourseRoute | null | undefined;
  playerDistanceMeters: number;
  hasFinished?: boolean;
}): NextMilestoneInfo {
  const { nextBanner, route, playerDistanceMeters, hasFinished } = params;
  const totalCourseM = (route?.totalDistanceKm ?? 1) * 1000;

  if (nextBanner) {
    const remainingMeters = Math.max(0, nextBanner.distanceKm * 1000 - playerDistanceMeters);
    if (nextBanner.type === 'kom') {
      const cat: KomCategory = nextBanner.category || 'cat3';
      const catLabel = KOM_CATEGORY_LABELS[cat].toUpperCase();
      const maxPoints = KOM_POINTS_BY_CATEGORY[cat]?.[0] ?? KOM_POINTS_BY_CATEGORY.cat3[0];
      return {
        kind: 'kom',
        labelType: catLabel.includes('KOM') ? catLabel : `KOM ${catLabel}`,
        name: nextBanner.name,
        remainingMeters,
        maxPoints,
        pointsCategory: 'kom',
        pointsBadgeText: `${maxPoints} pts KOM`,
      };
    }

    const maxPoints = SPRINT_BANNER_POINTS[0];
    return {
      kind: 'sprint',
      labelType: 'SPRINT',
      name: nextBanner.name,
      remainingMeters,
      maxPoints,
      pointsCategory: 'sprint',
      pointsBadgeText: `${maxPoints} pts SPR`,
    };
  }

  if (hasFinished || playerDistanceMeters >= totalCourseM) {
    return {
      kind: 'finished',
      labelType: 'FINISHED',
      name: '',
      remainingMeters: 0,
      maxPoints: 0,
      pointsCategory: 'none',
      pointsBadgeText: '',
    };
  }

  const remainingMeters = Math.max(0, totalCourseM - playerDistanceMeters);
  const finishInfo = resolveStageFinishPoints(route);
  if (finishInfo.finishPointsType === 'sprint') {
    const maxPoints = FINISH_SPRINT_POINTS[0];
    return {
      kind: 'finish',
      labelType: 'FINISH',
      name: 'Finish Line',
      remainingMeters,
      maxPoints,
      pointsCategory: 'sprint',
      pointsBadgeText: `${maxPoints} pts SPR`,
    };
  }
  if (finishInfo.finishPointsType === 'kom') {
    const cat: KomCategory = finishInfo.finishKomCategory || 'cat2';
    const maxPoints = KOM_POINTS_BY_CATEGORY[cat]?.[0] ?? KOM_POINTS_BY_CATEGORY.cat2[0];
    return {
      kind: 'finish',
      labelType: 'FINISH',
      name: 'Finish Line',
      remainingMeters,
      maxPoints,
      pointsCategory: 'kom',
      pointsBadgeText: `${maxPoints} pts KOM`,
    };
  }

  return {
    kind: 'finish',
    labelType: 'FINISH',
    name: 'Finish Line',
    remainingMeters,
    maxPoints: 0,
    pointsCategory: 'none',
    pointsBadgeText: 'No Pts',
  };
}

/**
 * Infers regional visual theme overrides (e.g. Kyushu Japan autumn scenery) from route hints.
 */
export function resolveDefaultThemeForRouteContext(hints?: {
  id?: string;
  name?: string;
  raceSeriesName?: string;
  gpxUrl?: string;
}): RouteTheme | undefined {
  if (!hints) return undefined;
  let decodedUrl = hints.gpxUrl || '';
  if (decodedUrl) {
    try {
      decodedUrl = decodeURIComponent(decodedUrl);
    } catch {
      // keep original if malformed percent encoding
    }
  }
  const hay = [hints.id, hints.name, hints.raceSeriesName, hints.gpxUrl, decodedUrl]
    .filter(Boolean)
    .join(' ');
  if (/gyeongnam|geoje|tongyeong|sacheon|namhae|changwon/i.test(hay)) {
    return 'gyeongnam';
  }
  if (/kyushu/i.test(hay)) {
    return 'kyushu';
  }
  if (/croatia|\bcro[\s_-]*race\b|trogir|novalja|\bpag\b|labin|kr[sš]an|rijeka|ozalj|sveta[\s_-]*nedelja|dugo[\s_-]*selo|zagreb/i.test(hay)) {
    return 'croatia';
  }
  if (/poyang|jiangxi|chongyi|anyuan|sanbaishan|guangchang|zixi|longhushan|yongfeng|xinyu|tonggu|nanchang|wanli|pengze/i.test(hay)) {
    return 'poyang';
  }
  if (/poland|pologne|koszalin|szczecin|zielona[\s_-]*g[oó]ra|sosn[oó]wka|karkonosze|le[sś]nica|sierockie|ko[sś]cielisko|tatra|polan[oó]w|goleni[oó]w|trzebiech[oó]w|pr[oó]szk[oó]w/i.test(hay)) {
    return 'poland';
  }
  if (/tdff|tour[\s_-]*de[\s_-]*france|ventoux|lausanne|gen[eè]ve|poligny|dijon|beaujolais|tournon|b[eé]doin|syens|aubonne|chapois|chiroubles|tou[eë]t/i.test(hay)) {
    return 'france';
  }
  if (/al[\s_-]*ula|saudi|\buae\b|abu[\s_-]*dhabi|dubai|sharjah|jebel[\s_-]*hafeet|jebel[\s_-]*jais|\boman\b|muscat|qatar|doha|bahrain|neom|riyadh|diriyah|wadi[\s_-]*rum|petra|middle[\s_-]*east/i.test(hay)) {
    return 'middleeast';
  }
  return undefined;
}

function formatFinishDeltaText(deltaSec: number): string {
  const totalTenths = Math.round(Math.max(0, deltaSec) * 10);
  const wholeSec = Math.floor(totalTenths / 10);
  const dec = totalTenths % 10;
  const m = Math.floor(wholeSec / 60);
  const s = wholeSec % 60;
  return `+${m > 0 ? `${m}:` : ''}${s.toString().padStart(m > 0 ? 2 : 1, '0')}.${dec}`;
}

/**
 * Applies the UCI 3-second bunch rule continuously on crossing order:
 * any rider crossing within < 3.0s of the immediately preceding finisher inherits
 * that finisher's bunch GC finish time (`ST` for the winning bunch, shared delta behind).
 */
export function applyUciThreeSecondRule(finishers: RaceFinisher[]): RaceFinisher[] {
  if (finishers.length === 0) return [];

  const ordered = [...finishers].sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.finishTimeSec - b.finishTimeSec;
  });

  const winnerTimeSec = ordered[0].finishTimeSec;
  let currentBunchTimeSec = winnerTimeSec;

  return ordered.map((fin, idx) => {
    const rank = idx + 1;
    if (idx === 0) {
      currentBunchTimeSec = fin.finishTimeSec;
      return {
        ...fin,
        rank,
        gcFinishTimeSec: currentBunchTimeSec,
        deltaSeconds: 0,
        deltaText: 'Winner',
      };
    }

    const prev = ordered[idx - 1];
    const gapToPrev = fin.finishTimeSec - prev.finishTimeSec;
    if (gapToPrev >= 3.0) {
      currentBunchTimeSec = fin.finishTimeSec;
    }

    const deltaSeconds = Math.max(0, currentBunchTimeSec - winnerTimeSec);
    const deltaText = deltaSeconds < 0.05 ? 'ST' : formatFinishDeltaText(deltaSeconds);

    return {
      ...fin,
      rank,
      gcFinishTimeSec: currentBunchTimeSec,
      deltaSeconds,
      deltaText,
    };
  });
}

export const TOUR_DE_GYEONGNAM_PRESET: StageRaceDefinition = {
  id: 'tour-de-gyeongnam-2026',
  name: 'Tour de Gyeongnam 2026',
  description:
    '5-stage premier South Korean coastal stage race through Geoje, Tongyeong, Sacheon, Namhae, and Changwon.',
  stages: [
    {
      id: 'gyeongnam-s1',
      stageNumber: 1,
      name: 'Stage 1 - Tour de Gyeongnam - Geoje',
      subtitle: 'Rugged coastal hills & dramatic sea vistas of Geoje Island (35.4 km)',
      startLocation: 'Geoje',
      finishLocation: 'Geoje',
      finishElevationM: 42,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/e99c83278b9501ff273d07a08d43d7451ae352c2/gpx/Pro%20Bike%20Races/Tour%20of%20Gyeongnam%202026/Tour%20de%20Gyeongnam%20-%20S1%20-%20Geoje.gpx',
      localGpxPath:
        '/gpx/Tour of Gyeongnam 2026/Tour de Gyeongnam - S1 - Geoje.gpx',
      route: null,
    },
    {
      id: 'gyeongnam-s2',
      stageNumber: 2,
      name: 'Stage 2 - Tour de Gyeongnam - Tongyeong',
      subtitle: 'Rolling maritime peninsula & historic harbor circuit through Tongyeong (38.1 km)',
      startLocation: 'Tongyeong',
      finishLocation: 'Tongyeong',
      finishElevationM: 18,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/e99c83278b9501ff273d07a08d43d7451ae352c2/gpx/Pro%20Bike%20Races/Tour%20of%20Gyeongnam%202026/Tour%20de%20Gyeongnam%20-%20S2%20-%20Tongyeong.gpx',
      localGpxPath:
        '/gpx/Tour of Gyeongnam 2026/Tour de Gyeongnam - S2 - Tongyeong.gpx',
      route: null,
    },
    {
      id: 'gyeongnam-s3',
      stageNumber: 3,
      name: 'Stage 3 - Tour de Gyeongnam - Sacheon',
      subtitle: 'Fast coastal plains & crosswind stretches of Sacheon Bay (37.6 km)',
      startLocation: 'Sacheon',
      finishLocation: 'Sacheon',
      finishElevationM: 22,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/e99c83278b9501ff273d07a08d43d7451ae352c2/gpx/Pro%20Bike%20Races/Tour%20of%20Gyeongnam%202026/Tour%20de%20Gyeongnam%20-%20S3%20-%20Sacheon.gpx',
      localGpxPath:
        '/gpx/Tour of Gyeongnam 2026/Tour de Gyeongnam - S3 - Sacheon.gpx',
      route: null,
    },
    {
      id: 'gyeongnam-s4',
      stageNumber: 4,
      name: 'Stage 4 - Tour de Gyeongnam - Namhae',
      subtitle: 'Scenic seaside island punchy climbs & steep hairpins of Namhae (30.8 km)',
      startLocation: 'Namhae',
      finishLocation: 'Namhae',
      finishElevationM: 35,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/e99c83278b9501ff273d07a08d43d7451ae352c2/gpx/Pro%20Bike%20Races/Tour%20of%20Gyeongnam%202026/Tour%20de%20Gyeongnam%20-%20S4%20-%20Namhae.gpx',
      localGpxPath:
        '/gpx/Tour of Gyeongnam 2026/Tour de Gyeongnam - S4 - Namhae.gpx',
      route: null,
    },
    {
      id: 'gyeongnam-s5',
      stageNumber: 5,
      name: 'Stage 5 - Tour de Gyeongnam - Changwon',
      subtitle: 'High-speed sprinters circuit finale in the provincial capital Changwon (5.0 km)',
      startLocation: 'Changwon',
      finishLocation: 'Changwon',
      finishElevationM: 15,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/e99c83278b9501ff273d07a08d43d7451ae352c2/gpx/Pro%20Bike%20Races/Tour%20of%20Gyeongnam%202026/Tour%20de%20Gyeongnam%20-%20S5%20-%20Changwon.gpx',
      localGpxPath:
        '/gpx/Tour of Gyeongnam 2026/Tour de Gyeongnam - S5 - Changwon.gpx',
      route: null,
    },
  ],
};

export const TOUR_DE_KYUSHU_PRESET: StageRaceDefinition = {
  id: 'tour-de-kyushu-2026',
  name: 'Tour de Kyushu 2026',
  description:
    '3-stage Japanese mountain & coastal stage race from Itoshima-Fukuoka through Taketa-Minamiaso highlands to Nichinan-Miyazaki.',
  stages: [
    {
      id: 'kyushu-s1',
      stageNumber: 1,
      name: 'Stage 1 - Tour de Kyushu - Itoshima-Fukuoka',
      subtitle: 'Opening road stage across Northern Kyushu',
      startLocation: 'Itoshima',
      finishLocation: 'Fukuoka',
      finishElevationM: 27,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/refs/heads/main/gpx/Pro%20Bike%20Races/Tour%20de%20Kyushu%20Stage%201%20%202026%20SAGA-FUKUOKA.gpx',
      route: null,
    },
    {
      id: 'kyushu-s2',
      stageNumber: 2,
      name: 'Stage 2 - Tour de Kyushu - Taketa-Minamiaso',
      subtitle: 'Queen mountain stage across Aso volcanic highlands',
      startLocation: 'Taketa',
      finishLocation: 'Minamiaso',
      finishElevationM: 379,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/refs/heads/main/gpx/Pro%20Bike%20Races/Tour%20de%20Kyushu%20Stage%202%20%202026%20OITA-KUMAMOTO%20.gpx',
      route: null,
    },
    {
      id: 'kyushu-s3',
      stageNumber: 3,
      name: 'Stage 3 - Tour de Kyushu - Nichinan-Miyazaki',
      subtitle: 'Coastal finale with decisive late climbs & sprint',
      startLocation: 'Nichinan',
      finishLocation: 'Miyazaki',
      finishElevationM: 10,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/refs/heads/main/gpx/Pro%20Bike%20Races/Tour%20de%20Kyushu%20Stage%203%20%202026%20MIYAZAKI%20NICHINAN.gpx',
      route: null,
    },
  ],
};

export const TOUR_DE_FRANCE_FEMMES_2026_PRESET: StageRaceDefinition = {
  id: 'tour-de-france-femmes-2026',
  name: 'Tour de France Femmes 2026',
  description:
    '9-stage Grand Tour from Lausanne & Genève through Burgundy and a Mont Ventoux HC summit finish to the Nice Riviera finale.',
  stages: [
    {
      id: 'tdff26-s1',
      stageNumber: 1,
      name: 'Stage 1 - Tour de France Femmes - Syens-Lausanne',
      subtitle: 'Hilly opener with an uphill kick to the line (47.4 km)',
      startLocation: 'Syens',
      finishLocation: 'Lausanne',
      finishElevationM: 490,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/refs/heads/main/gpx/Pro%20Bike%20Races/TDFF26/Stage%201.gpx',
      route: null,
    },
    {
      id: 'tdff26-s2',
      stageNumber: 2,
      name: 'Stage 2 - Tour de France Femmes - Aubonne-Genève',
      subtitle: 'Endurance rolling road stage with classified climbs (55.5 km)',
      startLocation: 'Aubonne',
      finishLocation: 'Genève',
      finishElevationM: 374,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/refs/heads/main/gpx/Pro%20Bike%20Races/TDFF26/Stage%202.gpx',
      route: null,
    },
    {
      id: 'tdff26-s3',
      stageNumber: 3,
      name: 'Stage 3 - Tour de France Femmes - Chapois-Poligny',
      subtitle: 'High-speed sprinters stage over rolling terrain (35.4 km)',
      startLocation: 'Chapois',
      finishLocation: 'Poligny',
      finishElevationM: 282,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/refs/heads/main/gpx/Pro%20Bike%20Races/TDFF26/Stage%203.gpx',
      route: null,
    },
    {
      id: 'tdff26-s4',
      stageNumber: 4,
      name: 'Stage 4 - Tour de France Femmes - Gevrey-Chambertin-Dijon',
      subtitle: 'Short, sharp tactical stage built for late attacks (21.3 km)',
      startLocation: 'Gevrey-Chambertin',
      finishLocation: 'Dijon',
      finishElevationM: 235,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/refs/heads/main/gpx/Pro%20Bike%20Races/TDFF26/Stage%204.gpx',
      route: null,
    },
    {
      id: 'tdff26-s5',
      stageNumber: 5,
      name: 'Stage 5 - Tour de France Femmes - Chiroubles-Belleville-en-Beaujolais',
      subtitle: 'Medium-mountain test featuring a Cat 2 climb (31.4 km)',
      startLocation: 'Chiroubles',
      finishLocation: 'Belleville-en-Beaujolais',
      finishElevationM: 186,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/refs/heads/main/gpx/Pro%20Bike%20Races/TDFF26/Stage%205.gpx',
      route: null,
    },
    {
      id: 'tdff26-s6',
      stageNumber: 6,
      name: 'Stage 6 - Tour de France Femmes - Saint-Félicien-Tournon-sur-Rhône',
      subtitle: 'Dynamic transitional stage for breakaways & sprints (34.4 km)',
      startLocation: 'Saint-Félicien',
      finishLocation: 'Tournon-sur-Rhône',
      finishElevationM: 120,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/refs/heads/main/gpx/Pro%20Bike%20Races/TDFF26/Stage%206.gpx',
      route: null,
    },
    {
      id: 'tdff26-s7',
      stageNumber: 7,
      name: 'Stage 7 - Tour de France Femmes - Bédoin-Mont Ventoux',
      subtitle: 'HC & Cat 1 high-mountain summit finish on Mont Ventoux with +1591m D+ (22.7 km)',
      startLocation: 'Bédoin',
      finishLocation: 'Mont Ventoux',
      finishFeature: 'Mont Ventoux',
      finishElevationM: 1897,
      isSummitFinish: true,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/refs/heads/main/gpx/Pro%20Bike%20Races/TDFF26/Stage%207.gpx',
      route: null,
    },
    {
      id: 'tdff26-s8',
      stageNumber: 8,
      name: 'Stage 8 - Tour de France Femmes - Touët-sur-Var-Nice',
      subtitle: 'Long fast run toward the final Riviera weekend (53.1 km)',
      startLocation: 'Touët-sur-Var',
      finishLocation: 'Nice',
      finishElevationM: 6,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/refs/heads/main/gpx/Pro%20Bike%20Races/TDFF26/Stage%208.gpx',
      route: null,
    },
    {
      id: 'tdff26-s9',
      stageNumber: 9,
      name: 'Stage 9 - Tour de France Femmes - Nice-Nice',
      subtitle: 'Decisive Cat 1 mountain closing stage (41.9 km)',
      startLocation: 'Nice',
      finishLocation: 'Nice',
      finishElevationM: 6,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/refs/heads/main/gpx/Pro%20Bike%20Races/TDFF26/Stage%209.gpx',
      route: null,
    },
  ],
};

export const CRO_RACE_2026_PRESET: StageRaceDefinition = {
  id: 'cro-race-2026',
  name: 'CRO Race 2026',
  description:
    '6-stage Croatian cycling tour from the Dalmatian coast and Pag Island through Istria and over Mt. Učka to the Zagreb finale.',
  stages: [
    {
      id: 'cro-race-s1',
      stageNumber: 1,
      name: 'Stage 1 - CRO Race - Trogir',
      subtitle: 'Dalmatian coastal opening circuit around historic Trogir (34.3 km)',
      startLocation: 'Trogir',
      finishLocation: 'Trogir',
      finishElevationM: 8,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/CRO%20Race%202026/CRO%20Race%20S1%202026%20Circuit.gpx',
      localGpxPath: '/gpx/CRO Race 2026/CRO Race S1 2026 Circuit.gpx',
      route: null,
    },
    {
      id: 'cro-race-s2',
      stageNumber: 2,
      name: 'Stage 2 - CRO Race - Pag-Novalja',
      subtitle: 'Sunlit limestone ridge & crosswind coastal run across Pag Island (34.3 km)',
      startLocation: 'Pag',
      finishLocation: 'Novalja',
      finishElevationM: 25,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/CRO%20Race%202026/CRO%20Race%20S2%202026%201%20hour.gpx',
      localGpxPath: '/gpx/CRO Race 2026/CRO Race S2 2026 1 hour.gpx',
      route: null,
    },
    {
      id: 'cro-race-s3',
      stageNumber: 3,
      name: 'Stage 3 - CRO Race - Labin',
      subtitle: 'Steep Istrian hilltop circuit with a punchy uphill finish in Labin (36.7 km)',
      startLocation: 'Labin',
      finishLocation: 'Labin',
      finishElevationM: 273,
      isSummitFinish: true,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/CRO%20Race%202026/CRO%20Race%20S3%202026%20Circuit.gpx',
      localGpxPath: '/gpx/CRO Race 2026/CRO Race S3 2026 Circuit.gpx',
      route: null,
    },
    {
      id: 'cro-race-s4',
      stageNumber: 4,
      name: 'Stage 4 - CRO Race - Kršan-Rijeka',
      subtitle: 'Queen mountain stage ascending HC Mt. Učka before the Kvarner Bay finish in Rijeka (66.7 km)',
      startLocation: 'Kršan',
      finishLocation: 'Rijeka',
      finishElevationM: 9,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/CRO%20Race%202026/CRO%20Race%20S4%202026.gpx',
      localGpxPath: '/gpx/CRO Race 2026/CRO Race S4 2026.gpx',
      route: null,
    },
    {
      id: 'cro-race-s5',
      stageNumber: 5,
      name: 'Stage 5 - CRO Race - Ozalj-Sveta Nedelja',
      subtitle: 'Rolling inland hills & punchy bergs through Karlovac County to Sveta Nedelja (64.4 km)',
      startLocation: 'Ozalj',
      finishLocation: 'Sveta Nedelja',
      finishElevationM: 131,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/CRO%20Race%202026/CRO%20Race%20S5%202026.gpx',
      localGpxPath: '/gpx/CRO Race 2026/CRO Race S5 2026.gpx',
      route: null,
    },
    {
      id: 'cro-race-s6',
      stageNumber: 6,
      name: 'Stage 6 - CRO Race - Dugo Selo-Zagreb',
      subtitle: 'Fast capital-city sprint finale from Dugo Selo into Zagreb (82.2 km)',
      startLocation: 'Dugo Selo',
      finishLocation: 'Zagreb',
      finishElevationM: 112,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/CRO%20Race%202026/CRO%20Race%20S6%202026.gpx',
      localGpxPath: '/gpx/CRO Race 2026/CRO Race S6 2026.gpx',
      route: null,
    },
  ],
};

export const TOUR_OF_POYANG_2026_PRESET: StageRaceDefinition = {
  id: 'tour-of-poyang-2026',
  name: 'Tour of Poyang 2026',
  description:
    '10-stage Jiangxi Province Grand Tour circling Poyang Lake from Chongyi & Sanbaishan summit finish through Longhushan Danxia cliffs and Meiling hills to the Pengze lakeside finale.',
  stages: [
    {
      id: 'poyang-s1',
      stageNumber: 1,
      name: 'Stage 1 - Tour of Poyang - Chongyi',
      subtitle: 'Hilly southern Jiangxi opener featuring a Cat 2 climb & 3 Cat 4 crests around Chongyi (68.9 km)',
      startLocation: 'Chongyi',
      finishLocation: 'Chongyi',
      finishElevationM: 208,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poyang%202026/Tour%20of%20Poyang%20S1%202026.gpx',
      localGpxPath: '/gpx/Tour of Poyang 2026/Tour of Poyang S1 2026.gpx',
      route: null,
    },
    {
      id: 'poyang-s2',
      stageNumber: 2,
      name: 'Stage 2 - Tour of Poyang - Anyuan-Sanbaishan',
      subtitle: 'Queen mountain stage finishing atop Sanbaishan after a decisive Cat 2 summit climb (52.1 km)',
      startLocation: 'Anyuan',
      finishLocation: 'Sanbaishan',
      finishFeature: 'Sanbaishan',
      finishElevationM: 881,
      isSummitFinish: true,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poyang%202026/Tour%20of%20Poyang%20S2%202026.gpx',
      localGpxPath: '/gpx/Tour of Poyang 2026/Tour of Poyang S2 2026.gpx',
      route: null,
    },
    {
      id: 'poyang-s3',
      stageNumber: 3,
      name: 'Stage 3 - Tour of Poyang - Guangchang-Yiqian',
      subtitle: 'Rolling lotus-valley road stage with a late Cat 3 climb from Guangchang to Yiqian (74.5 km)',
      startLocation: 'Guangchang',
      finishLocation: 'Yiqian',
      finishElevationM: 289,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poyang%202026/Tour%20of%20Poyang%20S3%202026.gpx',
      localGpxPath: '/gpx/Tour of Poyang 2026/Tour of Poyang S3 2026.gpx',
      route: null,
    },
    {
      id: 'poyang-s4',
      stageNumber: 4,
      name: 'Stage 4 - Tour of Poyang - Zixi',
      subtitle: 'Relentless forest mountain loop packing +1,056m D+ over Cat 3 & Cat 4 ascents in Zixi (75.3 km)',
      startLocation: 'Zixi',
      finishLocation: 'Zixi',
      finishElevationM: 207,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poyang%202026/Tour%20of%20Poyang%20S4%202026.gpx',
      localGpxPath: '/gpx/Tour of Poyang 2026/Tour of Poyang S4 2026.gpx',
      route: null,
    },
    {
      id: 'poyang-s5',
      stageNumber: 5,
      name: 'Stage 5 - Tour of Poyang - Longhushan',
      subtitle: 'Fast scenic circuit beneath the UNESCO Danxia red-cliff peaks of Mount Longhu (29.9 km)',
      startLocation: 'Longhushan',
      finishLocation: 'Longhushan',
      finishElevationM: 64,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poyang%202026/Tour%20of%20Poyang%20S5%202026%20Circuit.gpx',
      localGpxPath: '/gpx/Tour of Poyang 2026/Tour of Poyang S5 2026 Circuit.gpx',
      route: null,
    },
    {
      id: 'poyang-s6',
      stageNumber: 6,
      name: 'Stage 6 - Tour of Poyang - Yongfeng',
      subtitle: 'Long transitional sprinters & breakaway stage across Ji\'an County with a late Cat 4 kicker (74.9 km)',
      startLocation: 'Yongfeng',
      finishLocation: 'Yongfeng',
      finishElevationM: 140,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poyang%202026/Tour%20of%20Poyang%20S6%202026.gpx',
      localGpxPath: '/gpx/Tour of Poyang 2026/Tour of Poyang S6 2026.gpx',
      route: null,
    },
    {
      id: 'poyang-s7',
      stageNumber: 7,
      name: 'Stage 7 - Tour of Poyang - Xinyu',
      subtitle: 'Punchy rolling lakeside circuit along Fairy Lake Boulevard in Xinyu (41.2 km)',
      startLocation: 'Xinyu',
      finishLocation: 'Xinyu',
      finishElevationM: 55,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poyang%202026/Tour%20of%20Poyang%20S7%202026%20Circuit.gpx',
      localGpxPath: '/gpx/Tour of Poyang 2026/Tour of Poyang S7 2026 Circuit.gpx',
      route: null,
    },
    {
      id: 'poyang-s8',
      stageNumber: 8,
      name: 'Stage 8 - Tour of Poyang - Tonggu',
      subtitle: 'Short, sharp mountain-town circuit with a steep Cat 4 climb through Tonggu (23.1 km)',
      startLocation: 'Tonggu',
      finishLocation: 'Tonggu',
      finishElevationM: 181,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poyang%202026/Tour%20of%20Poyang%20S8%202026%20Circuit.gpx',
      localGpxPath: '/gpx/Tour of Poyang 2026/Tour of Poyang S8 2026 Circuit.gpx',
      route: null,
    },
    {
      id: 'poyang-s9',
      stageNumber: 9,
      name: 'Stage 9 - Tour of Poyang - Nanchang-Wanli',
      subtitle: 'Penultimate GC showdown climbing the 6.6 km Cat 2 Meiling ascent above Nanchang (34.3 km)',
      startLocation: 'Nanchang',
      finishLocation: 'Wanli',
      finishElevationM: 50,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poyang%202026/Tour%20of%20Poyang%20S9%202026%20Circuit.gpx',
      localGpxPath: '/gpx/Tour of Poyang 2026/Tour of Poyang S9 2026 Circuit.gpx',
      route: null,
    },
    {
      id: 'poyang-s10',
      stageNumber: 10,
      name: 'Stage 10 - Tour of Poyang - Pengze',
      subtitle: 'High-speed flat lakeside sprint finale beside Poyang Lake & the Yangtze in Pengze (18.7 km)',
      startLocation: 'Pengze',
      finishLocation: 'Pengze',
      finishElevationM: 48,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poyang%202026/Tour%20of%20Poyang%20S10%202026%20Circuit.gpx',
      localGpxPath: '/gpx/Tour of Poyang 2026/Tour of Poyang S10 2026 Circuit.gpx',
      route: null,
    },
  ],
};

export const TOUR_OF_POLAND_2026_PRESET: StageRaceDefinition = {
  id: 'tour-of-poland-2026',
  name: 'Tour of Poland 2026',
  description:
    '6-stage Polish tour stretching from West Pomerania and the Baltic plains through Lower Silesia and the Karkonosze Mountains to a brutal Tatra summit finale.',
  stages: [
    {
      id: 'poland-s1',
      stageNumber: 1,
      name: 'Stage 1 - Tour of Poland - Polanów-Koszalin',
      subtitle: 'Rolling West Pomeranian opener featuring two late Cat 4 climbs into Koszalin (39.8 km)',
      startLocation: 'Polanów',
      finishLocation: 'Koszalin',
      finishElevationM: 34,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poland/Tour%20of%20Poland%20S1.gpx',
      localGpxPath: '/gpx/Tour of Poland/Tour of Poland S1.gpx',
      route: null,
    },
    {
      id: 'poland-s2',
      stageNumber: 2,
      name: 'Stage 2 - Tour of Poland - Goleniów-Szczecin',
      subtitle: 'High-speed Baltic sprinters stage across the Oder valley into Szczecin (39.3 km)',
      startLocation: 'Goleniów',
      finishLocation: 'Szczecin',
      finishElevationM: 4,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poland/Tour%20of%20Poland%20S2.gpx',
      localGpxPath: '/gpx/Tour of Poland/Tour of Poland S2.gpx',
      route: null,
    },
    {
      id: 'poland-s3',
      stageNumber: 3,
      name: 'Stage 3 - Tour of Poland - Trzebiechów-Zielona Góra',
      subtitle: 'Punchy Lubusz wine-country rollers with a late Cat 4 climb to Zielona Góra (37.2 km)',
      startLocation: 'Trzebiechów',
      finishLocation: 'Zielona Góra',
      finishElevationM: 140,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poland/Tour%20of%20Poland%20S3.gpx',
      localGpxPath: '/gpx/Tour of Poland/Tour of Poland S3.gpx',
      route: null,
    },
    {
      id: 'poland-s4',
      stageNumber: 4,
      name: 'Stage 4 - Tour of Poland - Antoniów-Sosnówka',
      subtitle: 'Karkonosze foothill test climbing 3 km at 6.0% to an uphill summit finish in Sosnówka (34.2 km)',
      startLocation: 'Antoniów',
      finishLocation: 'Sosnówka',
      finishFeature: 'Sosnówka',
      finishElevationM: 567,
      isSummitFinish: true,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poland/Tour%20of%20Poland%20S4.gpx',
      localGpxPath: '/gpx/Tour of Poland/Tour of Poland S4.gpx',
      route: null,
    },
    {
      id: 'poland-s5',
      stageNumber: 5,
      name: 'Stage 5 - Tour of Poland - Prószków-Leśnica',
      subtitle: 'Tactical Opole stage tackling back-to-back Cat 4 & Cat 3 climbs before Leśnica (35.9 km)',
      startLocation: 'Prószków',
      finishLocation: 'Leśnica',
      finishElevationM: 223,
      isSummitFinish: false,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poland/Tour%20of%20Poland%20S5.gpx',
      localGpxPath: '/gpx/Tour of Poland/Tour of Poland S5.gpx',
      route: null,
    },
    {
      id: 'poland-s6',
      stageNumber: 6,
      name: 'Stage 6 - Tour of Poland - Kościelisko-Sierockie',
      subtitle: 'Queen Tatra Mountains finale featuring a steep 9.5% Cat 2 wall up to 959m in Sierockie (31.5 km)',
      startLocation: 'Kościelisko',
      finishLocation: 'Sierockie',
      finishFeature: 'Sierockie',
      finishElevationM: 959,
      isSummitFinish: true,
      gpxUrl:
        'https://raw.githubusercontent.com/somaek/somaek.github.io/4cd4c4847923f94d49e74cdeb3c247dba98daef5/gpx/Pro%20Bike%20Races/Tour%20of%20Poland/Tour%20of%20Poland%20S6.gpx',
      localGpxPath: '/gpx/Tour of Poland/Tour of Poland S6.gpx',
      route: null,
    },
  ],
};

export const STAGE_RACE_PRESETS: Array<{
  id: string;
  shortLabel: string;
  badgeEmoji: string;
  description: string;
  recommendedDivision: TourDivision;
  preset: StageRaceDefinition;
  coverImage?: string;
}> = [
  {
    id: TOUR_DE_GYEONGNAM_PRESET.id,
    shortLabel: 'Tour de Gyeongnam (5 Stages)',
    badgeEmoji: '🇰🇷',
    description: '5-stage coastal Grand Tour across Geoje, Tongyeong, Sacheon, Namhae & Changwon',
    recommendedDivision: 'mens',
    preset: TOUR_DE_GYEONGNAM_PRESET,
    coverImage: '/assets/aistudio/geoje_2_20b86021.jpeg',
  },
  {
    id: CRO_RACE_2026_PRESET.id,
    shortLabel: 'CRO Race (6 Stages)',
    badgeEmoji: '🇭🇷',
    description: '6-stage Adriatic & inland tour across Trogir, Pag, Labin, Mt. Učka, Rijeka & Zagreb',
    recommendedDivision: 'mens',
    preset: CRO_RACE_2026_PRESET,
  },
  {
    id: TOUR_OF_POYANG_2026_PRESET.id,
    shortLabel: 'Tour of Poyang (10 Stages)',
    badgeEmoji: '🇨🇳',
    description: '10-stage Poyang Lake & Jiangxi mountain tour featuring Sanbaishan summit finish, Longhushan & Meiling',
    recommendedDivision: 'mens',
    preset: TOUR_OF_POYANG_2026_PRESET,
  },
  {
    id: TOUR_OF_POLAND_2026_PRESET.id,
    shortLabel: 'Tour of Poland (6 Stages)',
    badgeEmoji: '🇵🇱',
    description: '6-stage Polish tour from Koszalin & Szczecin through Karkonosze to the Tatra Mountains summit finale',
    recommendedDivision: 'mens',
    preset: TOUR_OF_POLAND_2026_PRESET,
  },
  {
    id: TOUR_DE_KYUSHU_PRESET.id,
    shortLabel: 'Tour de Kyushu (3 Stages)',
    badgeEmoji: '🇯🇵',
    description: 'Reload the 3 official 2026 Tour de Kyushu GPX stages',
    recommendedDivision: 'mens',
    preset: TOUR_DE_KYUSHU_PRESET,
  },
  {
    id: TOUR_DE_FRANCE_FEMMES_2026_PRESET.id,
    shortLabel: 'TDFF 2026 (9 Stages)',
    badgeEmoji: '🇫🇷',
    description: 'Load the 9-stage Tour de France Femmes 2026 GPX race',
    recommendedDivision: 'womens',
    preset: TOUR_DE_FRANCE_FEMMES_2026_PRESET,
  },
];

export function getDefaultTourPresetForDivision(division: TourDivision = 'mens'): StageRaceDefinition {
  const source = division === 'womens' ? TOUR_DE_FRANCE_FEMMES_2026_PRESET : TOUR_DE_GYEONGNAM_PRESET;
  return {
    ...source,
    stages: source.stages.map((s) => ({ ...s })),
  };
}

/**
 * Normalizes banners to valid route bounds (0.5 km to totalDistanceKm - 0.5 km),
 * rounded to 0.1 km and sorted ascending.
 */
export function normalizeRouteBanners(
  banners: CourseBanner[] | undefined,
  totalDistanceKm: number
): CourseBanner[] {
  if (!Array.isArray(banners) || totalDistanceKm <= 1.2) return [];

  const minKm = 0.5;
  const maxKm = Math.max(minKm + 0.1, Math.round((totalDistanceKm - 0.5) * 10) / 10);

  const normalized = banners
    .filter((b) => b && Number.isFinite(Number(b.distanceKm)))
    .map((b, idx) => {
      const type: BannerType = b.type === 'sprint' ? 'sprint' : 'kom';
      const dist = Math.round(Math.max(minKm, Math.min(maxKm, Number(b.distanceKm))) * 10) / 10;
      const defaultName = type === 'sprint' ? `Sprint ${idx + 1}` : `KOM ${idx + 1}`;
      return {
        id: b.id || `${type}-${idx + 1}-${Math.round(dist * 10)}`,
        type,
        distanceKm: dist,
        name: (b.name || defaultName).trim() || defaultName,
        ...(type === 'kom' ? { category: b.category || 'cat3' } : {}),
      };
    })
    .sort((a, b) => a.distanceKm - b.distanceKm);

  // Deduplicate exact overlapping banners of same type within 0.2 km
  const deduped: CourseBanner[] = [];
  for (const banner of normalized) {
    const tooClose = deduped.some(
      (existing) =>
        existing.type === banner.type && Math.abs(existing.distanceKm - banner.distanceKm) < 0.2
    );
    if (!tooClose) {
      deduped.push(banner);
    }
  }
  return deduped;
}

/**
 * Resolves the active KOM & Sprint banners for any course route.
 * Explicit `route.banners` always wins (including `[]`); the Classic preset retains
 * its signature Cat 2 KOM Summit at 29.0 km if no custom banners were saved.
 */
export function resolveRouteBanners(route: CourseRoute | null | undefined): CourseBanner[] {
  if (!route) return [];
  if (Array.isArray(route.banners)) {
    return normalizeRouteBanners(route.banners, route.totalDistanceKm);
  }
  if (route.id === 'classic-stage') {
    return [
      {
        id: 'classic-kom-29',
        type: 'kom',
        distanceKm: 29.0,
        name: 'Col Summit (8%)',
        category: 'cat2',
      },
    ];
  }
  return [];
}

/**
 * Automatically detects realistic KOM summits and Intermediate Sprint banners
 * from a route's sectors & elevation profile.
 */
export function autoDetectRouteBanners(route: CourseRoute): CourseBanner[] {
  const totalKm = Math.max(2, route.totalDistanceKm || 0);
  const banners: CourseBanner[] = [];

  // 1. Place KOM banners at crests of classified climb sectors
  const climbCats = new Set(['hc', 'cat1', 'cat2', 'cat3', 'cat4']);
  let komCount = 0;
  for (const sector of route.sectors) {
    if (sector.category && climbCats.has(sector.category)) {
      const targetKm = Math.min(totalKm - 0.8, Math.max(1.0, sector.endKm));
      komCount += 1;
      banners.push({
        id: `auto-kom-${komCount}-${Math.round(targetKm * 10)}`,
        type: 'kom',
        distanceKm: Math.round(targetKm * 10) / 10,
        name: sector.name.replace(/\s*\([^)]*\)$/, '') || `KOM #${komCount}`,
        category: sector.category as KomCategory,
      });
    }
  }

  // Fallback KOM if route has significant relief/climb points without tagged sector category
  if (banners.length === 0 && route.gpxProfile?.points?.length) {
    const pts = route.gpxProfile.points;
    let peakPt = pts[0];
    for (const p of pts) {
      if (p.distanceKm >= 1.5 && p.distanceKm <= totalKm - 1.0 && p.smoothedElevationM > peakPt.smoothedElevationM) {
        peakPt = p;
      }
    }
    const baseEle = pts[0].smoothedElevationM;
    const gain = peakPt.smoothedElevationM - baseEle;
    if (gain >= 60) {
      const cat: KomCategory = gain >= 400 ? 'cat1' : gain >= 220 ? 'cat2' : gain >= 110 ? 'cat3' : 'cat4';
      banners.push({
        id: `auto-kom-peak-${Math.round(peakPt.distanceKm * 10)}`,
        type: 'kom',
        distanceKm: Math.round(peakPt.distanceKm * 10) / 10,
        name: 'Summit KOM',
        category: cat,
      });
    }
  }

  // 2. Place 1-2 Intermediate Sprint banners on flat/gentle sections well away from start, finish & KOMs
  const sprintCandidates = route.sectors.filter((s) => {
    const midKm = (s.startKm + s.endKm) / 2;
    return (
      midKm >= totalKm * 0.18 &&
      midKm <= totalKm * 0.82 &&
      s.avgGradient <= 0.025 &&
      s.avgGradient >= -0.025
    );
  });

  const targetSprintCount = totalKm >= 70 ? 2 : 1;
  let sprintsPlaced = 0;

  for (const s of sprintCandidates) {
    if (sprintsPlaced >= targetSprintCount) break;
    const midKm = Math.round(((s.startKm + s.endKm) / 2) * 10) / 10;
    const nearExisting = banners.some((b) => Math.abs(b.distanceKm - midKm) < 3.0);
    if (!nearExisting) {
      sprintsPlaced += 1;
      banners.push({
        id: `auto-sprint-${sprintsPlaced}-${Math.round(midKm * 10)}`,
        type: 'sprint',
        distanceKm: midKm,
        name: targetSprintCount > 1 ? `Sprint ${sprintsPlaced}` : 'Intermediate Sprint',
      });
    }
  }

  // Fallback sprint if route had no purely flat middle sector
  if (sprintsPlaced === 0 && totalKm >= 8) {
    const fallbackKm = Math.round(totalKm * 0.35 * 10) / 10;
    const nearKom = banners.some((b) => Math.abs(b.distanceKm - fallbackKm) < 2.0);
    const placedKm = nearKom ? Math.round(totalKm * 0.68 * 10) / 10 : fallbackKm;
    banners.push({
      id: `auto-sprint-fallback-${Math.round(placedKm * 10)}`,
      type: 'sprint',
      distanceKm: placedKm,
      name: 'Intermediate Sprint',
    });
  }

  return normalizeRouteBanners(banners, totalKm);
}

/**
 * Builds a compacted, simulation-ready CourseRoute from raw GPX XML text
 * and automatically detects starter KOM & Sprint banners.
 */
export function buildCourseRouteFromGpxXml(
  xmlString: string,
  fallbackName?: string,
  routeId?: string,
  gpxUrl?: string,
  contextHint?: GpxContextHint
): CourseRoute {
  const parsed = parseGpx(xmlString);
  const smoothed = smoothElevationProfile(parsed.points, 250, 30);
  const detectedSectors = segmentProfileIntoSectors(
    smoothed,
    { granularity: 'balanced' },
    parsed.waypoints
  );

  const totalKm = Math.round(parsed.totalDistanceKm * 100) / 100;
  let totalAscent = 0;
  for (let i = 1; i < smoothed.length; i++) {
    const diff = smoothed[i].smoothedElevationM - smoothed[i - 1].smoothedElevationM;
    if (diff > 0) totalAscent += diff;
  }
  const maxGrad = detectedSectors.reduce(
    (acc, s) => Math.max(acc, Math.abs(s.maxGradient || s.avgGradient)),
    0
  );
  const fallbackMeta = extractGpxFallbackLocations(parsed, detectedSectors, {
    ...contextHint,
    gpxUrl: contextHint?.gpxUrl || gpxUrl,
    rawName: contextHint?.rawName || fallbackName || parsed.name,
  });

  const contextTheme = resolveDefaultThemeForRouteContext({
    id: routeId,
    name: fallbackName || parsed.name,
    raceSeriesName: fallbackMeta.raceSeriesName,
    gpxUrl: contextHint?.gpxUrl || gpxUrl,
  });
  const defaultTheme: RouteTheme = contextTheme || detectedSectors[0]?.theme || 'classic';
  const themedSectors =
    contextTheme === 'gyeongnam' ||
    contextTheme === 'kyushu' ||
    contextTheme === 'croatia' ||
    contextTheme === 'poyang' ||
    contextTheme === 'poland' ||
    contextTheme === 'france' ||
    contextTheme === 'middleeast'
      ? detectedSectors.map((sector) => ({ ...sector, theme: contextTheme }))
      : detectedSectors;

  const formattedFallback = formatStandardRaceRouteName(fallbackMeta);
  const resolvedName = fallbackName?.trim() || formattedFallback;

  const route: CourseRoute = {
    id: routeId || `gpx-stage-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    name: resolvedName,
    description: parsed.description || `${totalKm} km · +${Math.round(totalAscent)} m D+`,
    totalDistanceKm: totalKm,
    totalAscentMeters: Math.round(totalAscent || parsed.rawAscentMeters),
    maxGradient: Math.round(maxGrad * 1000) / 1000,
    sectors: themedSectors,
    isCustom: true,
    sourceOrigin: 'github',
    theme: defaultTheme,
    gpxUrl,
    startLocation: fallbackMeta.startLocation,
    finishLocation: fallbackMeta.finishLocation,
    ...(fallbackMeta.finishFeature ? { finishFeature: fallbackMeta.finishFeature } : {}),
    ...(fallbackMeta.finishElevationM !== undefined ? { finishElevationM: fallbackMeta.finishElevationM } : {}),
    isSummitFinish: fallbackMeta.isSummitFinish,
    raceClassification: fallbackMeta.raceClassification,
    ...(fallbackMeta.stageNumber !== undefined ? { stageNumber: fallbackMeta.stageNumber } : {}),
    ...(fallbackMeta.raceSeriesName ? { raceSeriesName: fallbackMeta.raceSeriesName } : {}),
    ...(parsed.startCoord ? { startCoord: parsed.startCoord } : {}),
    ...(parsed.finishCoord ? { finishCoord: parsed.finishCoord } : {}),
    gpxTrackPoints: precomputeGpxTrackPoints(parsed.points),
    gpxProfile: {
      smoothingWindowMeters: 250,
      sampleStepMeters: 30,
      points: smoothed.map((p) => ({
        distanceKm: p.distanceKm,
        rawElevationM: p.rawElevationM,
        smoothedElevationM: p.smoothedElevationM,
        gradient: p.gradient,
      })),
    },
  };

  route.banners = autoDetectRouteBanners(route);
  return compactRouteForStorage(route);
}

/**
 * Fetches & parses a remote GPX stage URL into a compacted CourseRoute,
 * preserving preset location/summit metadata or enriching unenriched tracks via OSM.
 */
export async function fetchGpxStageRoute(stage: StageRaceStage): Promise<CourseRoute> {
  if (!stage.gpxUrl && !stage.localGpxPath) {
    throw new Error(`Stage ${stage.stageNumber} does not specify a GPX URL.`);
  }

  let xml = '';
  if (stage.localGpxPath) {
    try {
      const localRes = await fetch(stage.localGpxPath);
      if (localRes.ok) {
        xml = await localRes.text();
      }
    } catch {
      // Retain fallback to gpxUrl
    }
  }

  if (!xml && stage.gpxUrl) {
    const res = await fetch(stage.gpxUrl);
    if (!res.ok) {
      throw new Error(`Failed to fetch ${stage.name} (HTTP ${res.status}).`);
    }
    xml = await res.text();
  }

  if (!xml || !xml.trim()) {
    throw new Error(`Downloaded GPX file for ${stage.name} was empty.`);
  }

  const hint: GpxContextHint = {
    gpxUrl: stage.gpxUrl,
    rawName: stage.name,
    stageNumberHint: stage.stageNumber,
    classificationHint: 'stage-race',
  };
  let built = buildCourseRouteFromGpxXml(xml, stage.name, stage.id, stage.gpxUrl, hint);

  if (stage.startLocation && stage.finishLocation) {
    built = {
      ...built,
      startLocation: stage.startLocation,
      finishLocation: stage.finishLocation,
      ...(stage.finishFeature ? { finishFeature: stage.finishFeature } : {}),
      ...(stage.finishElevationM !== undefined ? { finishElevationM: stage.finishElevationM } : {}),
      ...(stage.isSummitFinish !== undefined ? { isSummitFinish: stage.isSummitFinish } : {}),
    };
  } else if (built.startCoord && built.finishCoord) {
    try {
      const osmMeta = await resolveOsmRouteLocations({
        startCoord: built.startCoord,
        finishCoord: built.finishCoord,
        fallback: {
          startLocation: built.startLocation || 'Start',
          finishLocation: built.finishLocation || 'Finish',
          finishFeature: built.finishFeature,
          finishElevationM: built.finishElevationM,
          isSummitFinish: Boolean(built.isSummitFinish),
          raceClassification: built.raceClassification || 'stage-race',
          stageNumber: built.stageNumber ?? stage.stageNumber,
          raceSeriesName: built.raceSeriesName,
          source: 'gpx-fallback',
        },
      });
      if (osmMeta.source === 'osm') {
        built = {
          ...built,
          startLocation: osmMeta.startLocation,
          finishLocation: osmMeta.finishLocation,
          ...(osmMeta.finishFeature ? { finishFeature: osmMeta.finishFeature } : {}),
          isSummitFinish: osmMeta.isSummitFinish,
        };
      }
    } catch {
      // Retain synchronous GPX fallback if OSM is offline
    }
  }

  const stageTheme = resolveDefaultThemeForRouteContext({
    id: stage.id,
    name: stage.name,
    gpxUrl: stage.gpxUrl,
  });
  if (
    stageTheme === 'gyeongnam' ||
    stageTheme === 'kyushu' ||
    stageTheme === 'croatia' ||
    stageTheme === 'poyang' ||
    stageTheme === 'poland' ||
    stageTheme === 'france' ||
    stageTheme === 'middleeast'
  ) {
    built = {
      ...built,
      theme: stageTheme,
      sectors: built.sectors.map((s) => ({ ...s, theme: stageTheme })),
    };
  }

  return built;
}

/**
 * Replenishes 75% of the rider's glycogen deficit between stages.
 * Example: 20% left -> deficit 80% -> +60% -> starts tomorrow at 80%.
 */
export function computeReplenishedGlycogen(endGlycogenPercent: number): number {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(endGlycogenPercent) ? endGlycogenPercent : 100));
  const next = Math.min(100, clamped + 0.75 * (100 - clamped));
  return Math.round(next * 10) / 10;
}

/**
 * Evaluates banner crossings for all riders in a simulation step.
 * Uses linear distance interpolation to preserve exact crossing order when multiple
 * riders cross a banner in the same frame.
 */
export interface BannerAwardEvent {
  bannerId: string;
  bannerName: string;
  bannerType: BannerType;
  category?: KomCategory;
  distanceKm: number;
  firstCrossedByBanner: boolean;
  awards: Array<{
    riderId: string;
    riderName: string;
    position: number;
    points: number;
    bonusSeconds: number;
  }>;
}

export function evaluateBannerCrossings(
  banners: CourseBanner[],
  prevDistances: Record<string, number>,
  riders: RiderState[],
  records: BannerCrossingRecord[]
): BannerAwardEvent[] {
  const events: BannerAwardEvent[] = [];
  if (banners.length === 0 || riders.length === 0) return events;

  for (const banner of banners) {
    const bannerMeters = banner.distanceKm * 1000;
    let record = records.find((r) => r.bannerId === banner.id);
    if (!record) {
      record = {
        bannerId: banner.id,
        bannerName: banner.name,
        bannerType: banner.type,
        category: banner.category,
        distanceKm: banner.distanceKm,
        riderOrderIds: [],
      };
      records.push(record);
    }

    const alreadyCrossed = new Set(record.riderOrderIds);
    const newlyCrossing: Array<{ rider: RiderState; crossFrac: number }> = [];

    for (const rider of riders) {
      if (alreadyCrossed.has(rider.id)) continue;
      const prevD = prevDistances[rider.id] ?? rider.distance;
      if (rider.distance >= bannerMeters && prevD < bannerMeters) {
        const stepDist = Math.max(0.0001, rider.distance - prevD);
        const crossFrac = Math.max(0, Math.min(1, (bannerMeters - prevD) / stepDist));
        newlyCrossing.push({ rider, crossFrac });
      }
    }

    if (newlyCrossing.length === 0) continue;

    newlyCrossing.sort((a, b) => {
      if (Math.abs(a.crossFrac - b.crossFrac) > 1e-6) {
        return a.crossFrac - b.crossFrac;
      }
      return b.rider.distance - a.rider.distance;
    });

    const firstCrossedByBanner = record.riderOrderIds.length === 0;
    const awards: BannerAwardEvent['awards'] = [];

    const pointsScale =
      banner.type === 'kom'
        ? KOM_POINTS_BY_CATEGORY[banner.category || 'cat3']
        : SPRINT_BANNER_POINTS;

    for (const item of newlyCrossing) {
      const posIdx = record.riderOrderIds.length;
      record.riderOrderIds.push(item.rider.id);

      const pts = posIdx < pointsScale.length ? pointsScale[posIdx] : 0;
      const bonus =
        banner.type === 'sprint' && posIdx < SPRINT_BANNER_TIME_BONUSES.length
          ? SPRINT_BANNER_TIME_BONUSES[posIdx]
          : 0;

      if (pts > 0 || bonus > 0) {
        awards.push({
          riderId: item.rider.id,
          riderName: item.rider.name,
          position: posIdx + 1,
          points: pts,
          bonusSeconds: bonus,
        });
      }
    }

    if (firstCrossedByBanner || awards.some((a) => a.points > 0)) {
      events.push({
        bannerId: banner.id,
        bannerName: banner.name,
        bannerType: banner.type,
        category: banner.category,
        distanceKm: banner.distanceKm,
        firstCrossedByBanner,
        awards,
      });
    }
  }

  return events;
}

function lockTourRidersFromPeloton(riders: RiderState[]): {
  lockedRoster: TourLockedRiderDef[];
  initialStats: Record<string, RiderTourStats>;
} {
  // Sort deterministically by bib for clean roster presentation
  const byBib = [...riders].sort((a, b) => a.bib - b.bib);
  const lockedRoster: TourLockedRiderDef[] = byBib.map((r) => {
    const matchedPro = PRO_ROSTER.find((p) => p.name === r.name);
    return {
      id: r.id,
      proId: matchedPro?.id || r.id,
      name: r.name,
      bib: r.bib,
      isPlayer: r.isPlayer,
      archetype: r.archetype,
      phenotype: r.phenotype,
      team: r.team,
      nationality: r.nationality,
      jerseyColor: r.jerseyColor,
      accentColor: r.accentColor,
      helmetColor: r.helmetColor,
      skinTone: r.skinTone,
      weightKg: r.weightKg,
      bikeWeightKg: r.bikeWeightKg,
      criticalPower: r.criticalPower,
      wPrimeMax: r.wPrimeMax,
      cdaBase: r.cdaBase,
      maxSprintPower: r.maxSprintPower,
      glycogenMultiplier: r.glycogenMultiplier,
      rating: r.rating,
      compoundScore: r.compoundScore,
      fiveMinutePower: r.fiveMinutePower,
      cdaReductionPercent: r.cdaReductionPercent,
      ratingBonus: r.ratingBonus,
      isRival: r.isRival,
      isUserTeam: r.isUserTeam,
      teamRole: r.teamRole,
      teamTarget: r.teamTarget,
      isTeamAttacker: r.isTeamAttacker,
      teamAttacksRemaining: r.teamAttacksRemaining,
    };
  });

  const initialStats: Record<string, RiderTourStats> = {};
  for (const def of lockedRoster) {
    initialStats[def.id] = {
      riderId: def.id,
      riderName: def.name,
      bib: def.bib,
      team: def.team || 'WorldTour',
      nationality: def.nationality || 'FRA',
      jerseyColor: def.jerseyColor,
      isPlayer: def.isPlayer,
      isUserTeam: def.isUserTeam,
      teamRole: def.teamRole,
      teamTarget: def.teamTarget,
      rating: def.rating,
      phenotype: def.phenotype,
      stageTimeSumSec: 0,
      bonusSeconds: 0,
      netGcTimeSec: 0,
      komPoints: 0,
      sprintPoints: 0,
      stageRanks: [],
      lastGlycogenPercent: 100,
    };
  }

  return { lockedRoster, initialStats };
}

/**
 * Generates and freezes a 30-rider Stage Race peloton roster from a full StageRaceTeamSelection
 * (user's chosen team, 5 riders, leader/secondary targets + opponent mode).
 */
export function createTourLockedRosterFromTeamSelection(
  selection: StageRaceTeamSelection,
  divisionArg?: TourDivision
): {
  lockedRoster: TourLockedRiderDef[];
  initialStats: Record<string, RiderTourStats>;
} {
  const division =
    divisionArg ?? selection.division ?? inferDivisionFromRiderId(selection.riderIds[0]);
  const riders = createCustomTeamPeloton(selection, division);
  return lockTourRidersFromPeloton(riders);
}

/**
 * Synchronizes a StageRaceSaveData's lockedRoster, riderStats, playerRiderId, and focusedRiderId
 * when the player adjusts squad roles, targets, or Domestique Mode before a stage.
 */
export function syncStageRaceSaveWithTeamSelection(
  saveData: StageRaceSaveData,
  selection: StageRaceTeamSelection
): StageRaceSaveData {
  const effectiveLeaderCount = getEffectiveLeaderCount(selection);
  const thirdTarget = selection.thirdLeaderTarget || 'kom';
  const canonicalSlotIds = selection.riderIds.map((id) => resolveCanonicalRiderId(id));
  const resolvedPlayerProId = getResolvedPlayerRiderIdInSelection(selection);

  let nextFocusedRiderId = saveData.focusedRiderId;
  const nextLockedRoster = saveData.lockedRoster.map((def) => {
    const isUserSquad =
      def.isUserTeam ?? (def.team === selection.teamName || def.isPlayer);
    if (!isUserSquad) {
      return def;
    }
    const defCanonicalId = resolveCanonicalRiderId(def.proId || def.id);
    const slotIdx = canonicalSlotIds.findIndex((id) => id === defCanonicalId);
    const effectiveIdx = slotIdx >= 0 ? slotIdx : 4;
    const role = getTeamRoleForSlot(effectiveIdx, effectiveLeaderCount);
    const target =
      role === 'leader'
        ? selection.leaderTarget
        : role === 'secondary-leader'
        ? selection.secondaryLeaderTarget
        : role === 'third-leader'
        ? thirdTarget
        : undefined;
    const isPlayer = defCanonicalId === resolvedPlayerProId;
    if (isPlayer) {
      nextFocusedRiderId = def.id;
    }
    return {
      ...def,
      isUserTeam: true,
      isPlayer,
      teamRole: role,
      teamTarget: target,
    };
  });

  const nextRiderStats: Record<string, RiderTourStats> = { ...saveData.riderStats };
  for (const def of nextLockedRoster) {
    if (def.isUserTeam && nextRiderStats[def.id]) {
      nextRiderStats[def.id] = {
        ...nextRiderStats[def.id],
        isPlayer: def.isPlayer,
        isUserTeam: true,
        teamRole: def.teamRole,
        teamTarget: def.teamTarget,
      };
    }
  }

  return {
    ...saveData,
    playerRiderId: resolvedPlayerProId || saveData.playerRiderId,
    focusedRiderId: nextFocusedRiderId,
    teamSelection: selection,
    lockedRoster: nextLockedRoster,
    riderStats: nextRiderStats,
  };
}

/**
 * Generates and freezes a 30-rider Team Race peloton roster for an entire stage race,
 * plus initial Tour classification records.
 */
export function createTourLockedRoster(
  playerRiderId: string,
  divisionArg?: TourDivision
): {
  lockedRoster: TourLockedRiderDef[];
  initialStats: Record<string, RiderTourStats>;
} {
  const division = divisionArg ?? inferDivisionFromRiderId(playerRiderId);
  const defaultSelection = buildDefaultStageRaceTeamSelection(playerRiderId, division);
  return createTourLockedRosterFromTeamSelection(defaultSelection, division);
}

/**
 * Instantiates fresh stage RiderStates from the locked tour roster, resetting W'
 * and gels while replenishing 75% of each rider's previous stage glycogen deficit.
 */
export function instantiateStagePelotonFromRoster(
  lockedRoster: TourLockedRiderDef[],
  riderStats?: Record<string, RiderTourStats>,
  focusedRiderId?: string
): RiderState[] {
  const playerDef = lockedRoster.find((d) => d.isPlayer);
  const userTeamName = playerDef?.team;
  const hasExplicitFocus = Boolean(
    focusedRiderId && lockedRoster.some((d) => d.id === focusedRiderId)
  );

  const peloton: RiderState[] = lockedRoster.map((def, idx) => {
    const prevGlycogen = riderStats?.[def.id]?.lastGlycogenPercent ?? 100;
    const startGlycogen = riderStats ? computeReplenishedGlycogen(prevGlycogen) : 100;
    const isUserTeam = def.isUserTeam ?? (userTeamName ? def.team === userTeamName : def.isPlayer);
    const isPlayerNow = hasExplicitFocus ? def.id === focusedRiderId : def.isPlayer;

    return {
      id: def.id,
      name: def.name,
      bib: def.bib,
      isPlayer: isPlayerNow,
      archetype: def.archetype,
      phenotype: def.phenotype,
      team: def.team,
      nationality: def.nationality,
      jerseyColor: def.jerseyColor,
      accentColor: def.accentColor,
      helmetColor: def.helmetColor,
      skinTone: def.skinTone,
      weightKg: def.weightKg,
      bikeWeightKg: def.bikeWeightKg,
      criticalPower: def.criticalPower,
      wPrimeMax: def.wPrimeMax,
      cdaBase: def.cdaBase,
      maxSprintPower: Math.min(def.maxSprintPower, Math.round(def.criticalPower * MAX_SPRINT_MULTIPLIER)),
      glycogenMultiplier: def.glycogenMultiplier,
      rating: def.rating,
      compoundScore: def.compoundScore,
      fiveMinutePower: def.fiveMinutePower,
      cdaReductionPercent: def.cdaReductionPercent,
      ratingBonus: def.ratingBonus,
      isRival: def.isRival,
      isUserTeam,
      teamRole: def.teamRole,
      teamTarget: def.teamTarget,
      raceMode: 'team',
      isTeamAttacker: def.isTeamAttacker,
      teamAttacksRemaining: def.isTeamAttacker ? 2 : def.teamAttacksRemaining,

      distance: idx * 0.7,
      speed: 8.5,
      power: Math.round(def.criticalPower * 0.72),
      cadence: 90,
      wPrimeBal: def.wPrimeMax,
      glycogenPercent: startGlycogen,
      heartRate: 130,
      posture: 'hoods',
      controlMode: 'tactical',
      targetRole: 'draft',
      targetPower: Math.round(def.criticalPower * 0.72),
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

      pedalAngle: 0,
      laneOffset: ((def.bib % 5) - 2) * 0.15,
      statusEmoji: null,
      statusEmojiTimer: 0,
      recentSpeech: null,
      recentSpeechTimer: 0,
    };
  });

  return randomizeStartingGrid(peloton);
}

export interface FinishScoringOptions {
  finishPointsType?: FinishPointsType;
  finishKomCategory?: KomCategory;
}

/**
 * Tallies KOM points, Sprint points, and Bonus Seconds earned within a stage's
 * banner crossings and finish line.
 */
export function tallyStageBannerAndFinishScores(
  bannerCrossings: BannerCrossingRecord[],
  finishers: RaceFinisher[],
  options?: FinishScoringOptions
): {
  komPointsByRider: Record<string, number>;
  sprintPointsByRider: Record<string, number>;
  bonusSecondsByRider: Record<string, number>;
} {
  const komPointsByRider: Record<string, number> = {};
  const sprintPointsByRider: Record<string, number> = {};
  const bonusSecondsByRider: Record<string, number> = {};

  for (const record of bannerCrossings) {
    if (record.bannerType === 'kom') {
      const scale = KOM_POINTS_BY_CATEGORY[record.category || 'cat3'];
      record.riderOrderIds.forEach((riderId, idx) => {
        if (idx < scale.length) {
          komPointsByRider[riderId] = (komPointsByRider[riderId] || 0) + scale[idx];
        }
      });
    } else {
      record.riderOrderIds.forEach((riderId, idx) => {
        if (idx < SPRINT_BANNER_POINTS.length) {
          sprintPointsByRider[riderId] =
            (sprintPointsByRider[riderId] || 0) + SPRINT_BANNER_POINTS[idx];
        }
        if (idx < SPRINT_BANNER_TIME_BONUSES.length) {
          bonusSecondsByRider[riderId] =
            (bonusSecondsByRider[riderId] || 0) + SPRINT_BANNER_TIME_BONUSES[idx];
        }
      });
    }
  }

  const finishPointsType: FinishPointsType = options?.finishPointsType ?? 'sprint';
  const finishKomScale = KOM_POINTS_BY_CATEGORY[options?.finishKomCategory || 'cat2'];

  // Stage finish line classification points (Sprint, KOM, or Neither) and GC time bonuses (top 3)
  for (let i = 0; i < finishers.length; i++) {
    const f = finishers[i];
    const rankIdx = Math.max(0, (f.rank || i + 1) - 1);
    if (finishPointsType === 'sprint' && rankIdx < FINISH_SPRINT_POINTS.length) {
      sprintPointsByRider[f.riderId] =
        (sprintPointsByRider[f.riderId] || 0) + FINISH_SPRINT_POINTS[rankIdx];
    } else if (finishPointsType === 'kom' && rankIdx < finishKomScale.length) {
      komPointsByRider[f.riderId] =
        (komPointsByRider[f.riderId] || 0) + finishKomScale[rankIdx];
    }
    if (rankIdx < FINISH_TIME_BONUSES.length) {
      bonusSecondsByRider[f.riderId] =
        (bonusSecondsByRider[f.riderId] || 0) + FINISH_TIME_BONUSES[rankIdx];
    }
  }

  return { komPointsByRider, sprintPointsByRider, bonusSecondsByRider };
}

/**
 * Produces updated cumulative Tour stats & stage summary when a stage finishes.
 * Ensures any rider who had not crossed the finish line yet receives an accurate projected finish time
 * and applies the UCI 3-second bunch rule to stage GC finishing times.
 */
export function finalizeStageForTour(params: {
  stageNumber: number;
  stageName: string;
  stageDistanceKm: number;
  previousStats: Record<string, RiderTourStats>;
  lockedRoster: TourLockedRiderDef[];
  riders: RiderState[];
  finishers: RaceFinisher[];
  bannerCrossings: BannerCrossingRecord[];
  finishPointsType?: FinishPointsType;
  finishKomCategory?: KomCategory;
}): {
  updatedStats: Record<string, RiderTourStats>;
  stageResult: TourStageResult;
} {
  const {
    stageNumber,
    stageName,
    stageDistanceKm,
    previousStats,
    lockedRoster,
    riders,
    finishers,
    bannerCrossings,
    finishPointsType = 'sprint',
    finishKomCategory,
  } = params;

  const totalMeters = Math.max(100, stageDistanceKm * 1000);
  const completedFinishers: RaceFinisher[] = [...finishers];
  const finishedIds = new Set(completedFinishers.map((f) => f.riderId));

  // Assign projected finish times for any riders still on course when player opens Stage Results
  const remaining = [...riders]
    .filter((r) => !finishedIds.has(r.id))
    .sort((a, b) => b.distance - a.distance);

  const lastFinishTime =
    completedFinishers.length > 0
      ? completedFinishers[completedFinishers.length - 1].finishTimeSec
      : 0;
  const winnerTime =
    completedFinishers.length > 0 ? completedFinishers[0].finishTimeSec : lastFinishTime;

  for (const r of remaining) {
    const remainingMeters = Math.max(0, totalMeters - r.distance);
    const estRemainingSec = remainingMeters / Math.max(6.0, r.speed || 9.0);
    const projectedFinishSec = Math.max(lastFinishTime + 0.5, winnerTime + estRemainingSec);
    const rank = completedFinishers.length + 1;
    const deltaSec = Math.max(0, projectedFinishSec - winnerTime);
    const deltaText = rank === 1 ? 'Winner' : formatFinishDeltaText(deltaSec);
    completedFinishers.push({
      riderId: r.id,
      rank,
      name: r.name,
      lastName: r.name.split(' ').slice(-1)[0] || r.name,
      team: r.team || 'WorldTour',
      nationality: r.nationality || 'FRA',
      jerseyColor: r.jerseyColor,
      finishTimeSec: projectedFinishSec,
      deltaSeconds: deltaSec,
      deltaText,
      isPlayer: r.isPlayer,
      isUserTeam: r.isUserTeam,
      phenotype: r.phenotype,
    });
  }

  const uciFinishers = applyUciThreeSecondRule(completedFinishers);

  const { komPointsByRider, sprintPointsByRider, bonusSecondsByRider } =
    tallyStageBannerAndFinishScores(bannerCrossings, uciFinishers, {
      finishPointsType,
      finishKomCategory,
    });

  const updatedStats: Record<string, RiderTourStats> = {};
  for (const def of lockedRoster) {
    const prev = previousStats[def.id] || {
      riderId: def.id,
      riderName: def.name,
      bib: def.bib,
      team: def.team || 'WorldTour',
      nationality: def.nationality || 'FRA',
      jerseyColor: def.jerseyColor,
      isPlayer: def.isPlayer,
      isUserTeam: def.isUserTeam,
      teamRole: def.teamRole,
      teamTarget: def.teamTarget,
      rating: def.rating,
      phenotype: def.phenotype,
      stageTimeSumSec: 0,
      bonusSeconds: 0,
      netGcTimeSec: 0,
      komPoints: 0,
      sprintPoints: 0,
      stageRanks: [],
      lastGlycogenPercent: 100,
    };

    const fin = uciFinishers.find((f) => f.riderId === def.id);
    const liveRider = riders.find((r) => r.id === def.id);

    const stageTime = fin ? (fin.gcFinishTimeSec ?? fin.finishTimeSec) : prev.stageTimeSumSec;
    const stageTimeSumSec = Math.round((prev.stageTimeSumSec + stageTime) * 10) / 10;
    const bonusSeconds = prev.bonusSeconds + (bonusSecondsByRider[def.id] || 0);
    const netGcTimeSec = Math.round((stageTimeSumSec - bonusSeconds) * 10) / 10;

    updatedStats[def.id] = {
      ...prev,
      stageTimeSumSec,
      bonusSeconds,
      netGcTimeSec,
      komPoints: prev.komPoints + (komPointsByRider[def.id] || 0),
      sprintPoints: prev.sprintPoints + (sprintPointsByRider[def.id] || 0),
      stageRanks: [...prev.stageRanks, fin ? fin.rank : lockedRoster.length],
      lastGlycogenPercent:
        liveRider !== undefined
          ? Math.round(Math.max(0, Math.min(100, liveRider.glycogenPercent)) * 10) / 10
          : prev.lastGlycogenPercent,
    };
  }

  const winner = uciFinishers[0];
  const userFinisher =
    uciFinishers.find((f) => f.isPlayer) ||
    uciFinishers.find((f) => f.isUserTeam) ||
    uciFinishers[0];
  const playerFinisher = userFinisher;

  const stageResult: TourStageResult = {
    stageNumber,
    stageName,
    stageDistanceKm,
    winnerId: winner?.riderId || '',
    winnerName: winner?.name || 'Winner',
    winnerTeam: winner?.team || 'WorldTour',
    finishers: uciFinishers,
    bannerCrossings: bannerCrossings.map((b) => ({
      ...b,
      riderOrderIds: [...b.riderOrderIds],
    })),
    playerRank: playerFinisher?.rank || 1,
    playerTimeSec: playerFinisher ? (playerFinisher.gcFinishTimeSec ?? playerFinisher.finishTimeSec) : 0,
    playerDeltaText: playerFinisher?.deltaText || 'Winner',
    finishPointsType,
    ...(finishPointsType === 'kom' && finishKomCategory ? { finishKomCategory } : {}),
  };

  return { updatedStats, stageResult };
}

/**
 * Computes virtual live standings during an ongoing stage by combining completed-stage
 * cumulative totals with points/bonuses already won on the current stage and current gaps.
 */
export function computeLiveVirtualTourStats(
  baseStats: Record<string, RiderTourStats>,
  riders: RiderState[],
  bannerCrossings: BannerCrossingRecord[],
  finishers: RaceFinisher[],
  finishOptions?: FinishScoringOptions
): RiderTourStats[] {
  const uciFinishers = applyUciThreeSecondRule(finishers);
  const { komPointsByRider, sprintPointsByRider, bonusSecondsByRider } =
    tallyStageBannerAndFinishScores(bannerCrossings, uciFinishers, finishOptions);

  const sortedOnRoad = [...riders].sort((a, b) => {
    if (a.hasFinished && b.hasFinished) {
      return (a.finishRank || 999) - (b.finishRank || 999);
    }
    if (a.hasFinished) return -1;
    if (b.hasFinished) return 1;
    return b.distance - a.distance;
  });
  const leader = sortedOnRoad[0];

  return Object.values(baseStats).map((st) => {
    const r = riders.find((item) => item.id === st.riderId);
    const fin = uciFinishers.find((f) => f.riderId === st.riderId);

    let virtualStageSec = 0;
    if (fin) {
      virtualStageSec = fin.gcFinishTimeSec ?? fin.finishTimeSec;
    } else if (r && leader) {
      const gapMeters = Math.max(0, leader.distance - r.distance);
      const refSpeed = Math.max(5.5, leader.speed || 10.0);
      virtualStageSec = gapMeters / refSpeed;
    }

    const totalStageTime = st.stageTimeSumSec + virtualStageSec;
    const totalBonus = st.bonusSeconds + (bonusSecondsByRider[st.riderId] || 0);
    return {
      ...st,
      stageTimeSumSec: totalStageTime,
      bonusSeconds: totalBonus,
      netGcTimeSec: totalStageTime - totalBonus,
      komPoints: st.komPoints + (komPointsByRider[st.riderId] || 0),
      sprintPoints: st.sprintPoints + (sprintPointsByRider[st.riderId] || 0),
    };
  });
}

export function getSortedGcStandings(stats: RiderTourStats[]): RiderTourStats[] {
  return [...stats].sort((a, b) => {
    const diff = a.netGcTimeSec - b.netGcTimeSec;
    if (Math.abs(diff) > 0.05) return diff;
    const rankSumA = a.stageRanks.reduce((acc, v) => acc + v, 0);
    const rankSumB = b.stageRanks.reduce((acc, v) => acc + v, 0);
    if (rankSumA !== rankSumB) return rankSumA - rankSumB;
    const lastA = a.stageRanks[a.stageRanks.length - 1] ?? 999;
    const lastB = b.stageRanks[b.stageRanks.length - 1] ?? 999;
    if (lastA !== lastB) return lastA - lastB;
    return a.bib - b.bib;
  });
}

export function getSortedKomStandings(stats: RiderTourStats[]): RiderTourStats[] {
  return [...stats].sort((a, b) => {
    if (b.komPoints !== a.komPoints) return b.komPoints - a.komPoints;
    const diff = a.netGcTimeSec - b.netGcTimeSec;
    if (Math.abs(diff) > 0.05) return diff;
    return a.bib - b.bib;
  });
}

export function getSortedSprintStandings(stats: RiderTourStats[]): RiderTourStats[] {
  return [...stats].sort((a, b) => {
    if (b.sprintPoints !== a.sprintPoints) return b.sprintPoints - a.sprintPoints;
    const diff = a.netGcTimeSec - b.netGcTimeSec;
    if (Math.abs(diff) > 0.05) return diff;
    return a.bib - b.bib;
  });
}

export interface TeamTourStanding {
  team: string;
  jerseyColor: string;
  totalTimeSec: number;
  riderCount: number;
  hasPlayerTeam: boolean;
}

export function getSortedTeamStandings(stats: RiderTourStats[]): TeamTourStanding[] {
  const byTeam = new Map<string, RiderTourStats[]>();
  for (const s of stats) {
    const list = byTeam.get(s.team) || [];
    list.push(s);
    byTeam.set(s.team, list);
  }

  const teams: TeamTourStanding[] = [];
  for (const [team, list] of byTeam.entries()) {
    const sortedMembers = [...list].sort((a, b) => a.stageTimeSumSec - b.stageTimeSumSec);
    const counting = sortedMembers.slice(0, Math.min(3, sortedMembers.length));
    const totalTimeSec = counting.reduce((acc, r) => acc + r.stageTimeSumSec, 0);
    teams.push({
      team,
      jerseyColor: list[0]?.jerseyColor || '#2563eb',
      totalTimeSec: Math.round(totalTimeSec * 10) / 10,
      riderCount: list.length,
      hasPlayerTeam: list.some((r) => r.isUserTeam || r.isPlayer),
    });
  }

  return teams.sort((a, b) => a.totalTimeSec - b.totalTimeSec);
}

/**
 * Formats seconds into cycling clock format (e.g. "1:42:18" or "42:18").
 */
export function formatTourTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}h ${mins.toString().padStart(2, '0')}'${secs.toString().padStart(2, '0')}"`;
  }
  return `${mins}'${secs.toString().padStart(2, '0')}"`;
}

/**
 * Formats GC time gap relative to leader ("0:00" / "+0:14" / "+2:08").
 */
export function formatTimeGap(deltaSeconds: number): string {
  const safe = Math.max(0, Math.round(deltaSeconds));
  if (safe === 0) return '—';
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `+${hrs}h ${mins.toString().padStart(2, '0')}'${secs.toString().padStart(2, '0')}"`;
  }
  if (mins > 0) {
    return `+${mins}'${secs.toString().padStart(2, '0')}"`;
  }
  return `+${secs}"`;
}

/**
 * Builds serializable MidStageRiderSnapshot from live RiderState.
 */
export function serializeMidStageRiders(riders: RiderState[]): MidStageRiderSnapshot[] {
  return riders.map((r) => ({
    id: r.id,
    distance: Math.round(r.distance * 100) / 100,
    speed: Math.round(r.speed * 100) / 100,
    power: Math.round(r.power * 10) / 10,
    cadence: Math.round(r.cadence),
    wPrimeBal: Math.round(r.wPrimeBal),
    glycogenPercent: Math.round(r.glycogenPercent * 100) / 100,
    heartRate: Math.round(r.heartRate),
    posture: r.posture,
    controlMode: r.controlMode,
    targetRole: r.targetRole,
    targetPower: Math.round(r.targetPower),
    draftBenefit: Math.round(r.draftBenefit * 1000) / 1000,
    currentGradient: Math.round(r.currentGradient * 10000) / 10000,
    isBonked: r.isBonked,
    bonkTimer: Math.round(r.bonkTimer * 10) / 10,
    pullTimer: Math.round(r.pullTimer * 10) / 10,
    fatigueIndex: r.fatigueIndex,
    gelsRemaining: r.gelsRemaining,
    gelCooldown: Math.round(r.gelCooldown * 10) / 10,
    nextFeedStationIndex: r.nextFeedStationIndex,
    harmony: Math.round(r.harmony),
    attackCooldown: r.attackCooldown ? Math.round(r.attackCooldown * 10) / 10 : 0,
    roleCooldown: r.roleCooldown ? Math.round(r.roleCooldown * 10) / 10 : 0,
    chaseCommitTimer: r.chaseCommitTimer ? Math.round(r.chaseCommitTimer * 10) / 10 : 0,
    chaseCooldown: r.chaseCooldown ? Math.round(r.chaseCooldown * 10) / 10 : 0,
    failedAttackCount: r.failedAttackCount || 0,
    teamAttacksRemaining: r.teamAttacksRemaining,
    followTargetId: r.followTargetId,
    sprintReactionRolled: r.sprintReactionRolled,
    sprintReactionDelay: r.sprintReactionDelay,
    attackReactionDelay: r.attackReactionDelay,
    sprintElapsedSeconds: r.sprintElapsedSeconds,
    isRecoveringWPrime: r.isRecoveringWPrime,
    isPullOrderRecovering: r.isPullOrderRecovering,
    wasInGroup1: r.wasInGroup1,
    outsideGroup1Seconds: r.outsideGroup1Seconds,
    gcTimeGapSeconds: r.gcTimeGapSeconds,
    manualOrderTimer: r.manualOrderTimer ? Math.round(r.manualOrderTimer * 10) / 10 : 0,
    manualOrderArmed: r.manualOrderArmed ?? false,
    hasFinished: r.hasFinished,
    finishTime: r.finishTime,
    finishRank: r.finishRank,
    finishDeltaText: r.finishDeltaText,
    pedalAngle: Math.round(r.pedalAngle * 100) / 100,
    laneOffset: Math.round(r.laneOffset * 100) / 100,
    pacelineLaneTarget: r.pacelineLaneTarget,
    pacelinePhase: r.pacelinePhase,
    rotatingTimer: r.rotatingTimer,
    stageJob: r.stageJob,
    gcRank: r.gcRank,
    komRank: r.komRank,
    sprintRank: r.sprintRank,
  }));
}

/**
 * Reconstructs live RiderStates from lockedRoster + MidStageRiderSnapshot list.
 */
export function restoreMidStageRiders(
  lockedRoster: TourLockedRiderDef[],
  snapshots: MidStageRiderSnapshot[],
  focusedRiderId?: string
): RiderState[] {
  const byId = new Map(snapshots.map((s) => [s.id, s]));
  const playerDef = lockedRoster.find((d) => d.isPlayer);
  const userTeamName = playerDef?.team;
  const hasExplicitFocus = Boolean(
    focusedRiderId && lockedRoster.some((d) => d.id === focusedRiderId)
  );

  return lockedRoster.map((def) => {
    const snap = byId.get(def.id);
    if (!snap) {
      return instantiateStagePelotonFromRoster([def], undefined, focusedRiderId)[0];
    }
    const isUserTeam = def.isUserTeam ?? (userTeamName ? def.team === userTeamName : def.isPlayer);
    const isPlayerNow = hasExplicitFocus ? def.id === focusedRiderId : def.isPlayer;

    return {
      id: def.id,
      name: def.name,
      bib: def.bib,
      isPlayer: isPlayerNow,
      archetype: def.archetype,
      phenotype: def.phenotype,
      team: def.team,
      nationality: def.nationality,
      jerseyColor: def.jerseyColor,
      accentColor: def.accentColor,
      helmetColor: def.helmetColor,
      skinTone: def.skinTone,
      weightKg: def.weightKg,
      bikeWeightKg: def.bikeWeightKg,
      criticalPower: def.criticalPower,
      wPrimeMax: def.wPrimeMax,
      cdaBase: def.cdaBase,
      maxSprintPower: Math.min(def.maxSprintPower, Math.round(def.criticalPower * MAX_SPRINT_MULTIPLIER)),
      glycogenMultiplier: def.glycogenMultiplier,
      rating: def.rating,
      compoundScore: def.compoundScore,
      fiveMinutePower: def.fiveMinutePower,
      cdaReductionPercent: def.cdaReductionPercent,
      ratingBonus: def.ratingBonus,
      isRival: def.isRival,
      isUserTeam,
      teamRole: def.teamRole,
      teamTarget: def.teamTarget,
      stageJob: snap.stageJob,
      gcRank: snap.gcRank,
      komRank: snap.komRank,
      sprintRank: snap.sprintRank,
      raceMode: 'team',
      isTeamAttacker: def.isTeamAttacker,

      distance: snap.distance,
      speed: snap.speed,
      power: snap.power,
      cadence: snap.cadence,
      wPrimeBal: snap.wPrimeBal,
      glycogenPercent: snap.glycogenPercent,
      heartRate: snap.heartRate,
      posture: snap.posture,
      controlMode: snap.controlMode,
      targetRole: snap.targetRole,
      targetPower: snap.targetPower,
      draftBenefit: snap.draftBenefit,
      currentGradient: snap.currentGradient,
      isBonked: snap.isBonked,
      bonkTimer: snap.bonkTimer,
      pullTimer: snap.pullTimer,
      fatigueIndex: snap.fatigueIndex,
      gelsRemaining: snap.gelsRemaining,
      gelCooldown: snap.gelCooldown,
      nextFeedStationIndex: snap.nextFeedStationIndex ?? 0,
      harmony: snap.harmony,
      attackCooldown: snap.attackCooldown ?? 0,
      roleCooldown: snap.roleCooldown ?? 0,
      chaseCommitTimer: snap.chaseCommitTimer ?? 0,
      chaseCooldown: snap.chaseCooldown ?? 0,
      failedAttackCount: snap.failedAttackCount ?? 0,
      teamAttacksRemaining: snap.teamAttacksRemaining,
      followTargetId: snap.followTargetId,
      sprintReactionRolled: snap.sprintReactionRolled,
      sprintReactionDelay: snap.sprintReactionDelay,
      attackReactionDelay: snap.attackReactionDelay,
      sprintElapsedSeconds: snap.sprintElapsedSeconds,
      isRecoveringWPrime: snap.isRecoveringWPrime,
      isPullOrderRecovering: snap.isPullOrderRecovering,
      wasInGroup1: snap.wasInGroup1,
      outsideGroup1Seconds: snap.outsideGroup1Seconds,
      gcTimeGapSeconds: snap.gcTimeGapSeconds,
      manualOrderTimer: snap.manualOrderTimer ?? 0,
      manualOrderArmed: snap.manualOrderArmed ?? false,
      hasFinished: snap.hasFinished,
      finishTime: snap.finishTime,
      finishRank: snap.finishRank,
      finishDeltaText: snap.finishDeltaText,
      pedalAngle: snap.pedalAngle,
      laneOffset: snap.laneOffset,
      pacelineLaneTarget: snap.pacelineLaneTarget,
      pacelinePhase: snap.pacelinePhase,
      rotatingTimer: snap.rotatingTimer,
      statusEmoji: null,
      statusEmojiTimer: 0,
      recentSpeech: null,
      recentSpeechTimer: 0,
    };
  });
}

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function compactSaveData(data: StageRaceSaveData, resolvedDivision: TourDivision): StageRaceSaveData {
  return {
    ...data,
    version: 1,
    division: resolvedDivision,
    updatedAt: Date.now(),
    tour: {
      ...data.tour,
      stages: data.tour.stages.map((s) => ({
        ...s,
        route: s.route ? compactRouteForStorage(s.route) : null,
      })),
    },
    midStageSnapshot: data.midStageSnapshot
      ? {
          ...data.midStageSnapshot,
          commentary: data.midStageSnapshot.commentary.slice(-40),
        }
      : undefined,
  };
}

function isTourDivisionArg(val: unknown): val is TourDivision {
  return val === 'mens' || val === 'womens';
}

export function saveStageRace(
  data: StageRaceSaveData,
  storageOrDivision?: StorageLike | TourDivision | null,
  divisionOrStorage?: TourDivision | StorageLike | null
): { ok: boolean; saved: StageRaceSaveData; error?: string } {
  const explicitDivision = isTourDivisionArg(storageOrDivision)
    ? storageOrDivision
    : isTourDivisionArg(divisionOrStorage)
    ? divisionOrStorage
    : undefined;
  const resolvedDivision = explicitDivision ?? inferTourDivision(data);
  const saveKey = getStageRaceSaveKey(resolvedDivision);
  const explicitStorage = !isTourDivisionArg(storageOrDivision)
    ? storageOrDivision
    : !isTourDivisionArg(divisionOrStorage)
    ? divisionOrStorage
    : undefined;
  const storage = explicitStorage ?? getDefaultStorage();
  const compacted = compactSaveData(data, resolvedDivision);

  if (!storage) {
    return { ok: false, saved: compacted, error: 'Storage unavailable.' };
  }

  try {
    storage.setItem(saveKey, JSON.stringify(compacted));
    return { ok: true, saved: compacted };
  } catch {
    // Fallback: trim older commentary if storage tight
    try {
      const trimmed: StageRaceSaveData = {
        ...compacted,
        midStageSnapshot: compacted.midStageSnapshot
          ? { ...compacted.midStageSnapshot, commentary: [] }
          : undefined,
      };
      storage.setItem(saveKey, JSON.stringify(trimmed));
      return { ok: true, saved: trimmed };
    } catch {
      return {
        ok: false,
        saved: compacted,
        error: 'Browser storage quota exceeded while saving stage race progress.',
      };
    }
  }
}

export function loadStageRace(
  storageOrDivision?: StorageLike | TourDivision | null,
  storageArg?: StorageLike | null
): StageRaceSaveData | null {
  const division: TourDivision = isTourDivisionArg(storageOrDivision) ? storageOrDivision : 'mens';
  const storage =
    (isTourDivisionArg(storageOrDivision) ? storageArg : storageOrDivision) ??
    getDefaultStorage();
  if (!storage) return null;

  try {
    const raw = storage.getItem(getStageRaceSaveKey(division));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StageRaceSaveData;
    if (
      !parsed ||
      parsed.version !== 1 ||
      !parsed.tour ||
      !Array.isArray(parsed.tour.stages) ||
      parsed.tour.stages.length === 0 ||
      !Array.isArray(parsed.completedStages) ||
      typeof parsed.currentStageIndex !== 'number' ||
      !Number.isFinite(parsed.currentStageIndex) ||
      !Array.isArray(parsed.lockedRoster) ||
      parsed.lockedRoster.length === 0 ||
      !parsed.riderStats
    ) {
      return null;
    }
    const validStages = parsed.tour.stages.every(
      (s) =>
        Boolean(s) &&
        (!s.route ||
          (Array.isArray(s.route.sectors) &&
            s.route.sectors.length > 0 &&
            typeof s.route.totalDistanceKm === 'number' &&
            Number.isFinite(s.route.totalDistanceKm) &&
            s.route.totalDistanceKm > 0))
    );
    if (!validStages) return null;
    return {
      ...parsed,
      division: parsed.division ?? inferTourDivision(parsed),
    };
  } catch {
    return null;
  }
}

export function clearStageRace(
  storageOrDivision?: StorageLike | TourDivision | null,
  storageArg?: StorageLike | null
): void {
  const division: TourDivision = isTourDivisionArg(storageOrDivision) ? storageOrDivision : 'mens';
  const storage =
    (isTourDivisionArg(storageOrDivision) ? storageArg : storageOrDivision) ??
    getDefaultStorage();
  if (!storage) return;
  const saveKey = getStageRaceSaveKey(division);
  try {
    if (typeof storage.removeItem === 'function') {
      storage.removeItem(saveKey);
    } else {
      storage.setItem(saveKey, '');
    }
  } catch {
    // Ignore cleanup errors
  }
}

/**
 * Helper to create a clean starting midStageSnapshot object.
 */
export function buildMidStageSnapshot(params: {
  stageNumber: number;
  elapsedSeconds: number;
  winnerFinishTime: number | null;
  lastKomAnnounced: boolean;
  lastFinishAnnounced: boolean;
  allFinishedAnnounced: boolean;
  activeSectorId: string;
  tacticalStatusText: string;
  final600Slowed?: boolean;
  feedStationsMeters: number[];
  announcedFeedStations: Set<number>;
  playerTeamOrder: StageRaceMidStageSnapshot['playerTeamOrder'];
  yellCooldownSec?: number;
  finishers: RaceFinisher[];
  bannerCrossings: BannerCrossingRecord[];
  commentary: StageRaceMidStageSnapshot['commentary'];
  riders: RiderState[];
}): StageRaceMidStageSnapshot {
  return {
    stageNumber: params.stageNumber,
    elapsedSeconds: Math.round(params.elapsedSeconds * 100) / 100,
    winnerFinishTime: params.winnerFinishTime,
    lastKomAnnounced: params.lastKomAnnounced,
    lastFinishAnnounced: params.lastFinishAnnounced,
    allFinishedAnnounced: params.allFinishedAnnounced,
    activeSectorId: params.activeSectorId,
    tacticalStatusText: params.tacticalStatusText,
    final600Slowed: params.final600Slowed,
    feedStationsMeters: [...params.feedStationsMeters],
    announcedFeedStations: Array.from(params.announcedFeedStations),
    playerTeamOrder: params.playerTeamOrder,
    yellCooldownSec: params.yellCooldownSec ? Math.round(params.yellCooldownSec * 10) / 10 : 0,
    finishers: [...params.finishers],
    bannerCrossings: params.bannerCrossings.map((b) => ({
      ...b,
      riderOrderIds: [...b.riderOrderIds],
    })),
    commentary: params.commentary.slice(-40),
    riders: serializeMidStageRiders(params.riders),
  };
}
