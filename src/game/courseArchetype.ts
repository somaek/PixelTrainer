/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  CourseArchetype,
  CourseRoute,
  KomCategory,
} from './types.ts';
import type { StageThreatProfileKind } from './teamTacticsConfig.ts';

export interface CourseArchetypeWeights {
  flatWeight: number;
  hillyWeight: number;
  mountainWeight: number;
}

export interface CourseArchetypeClassification {
  archetype: CourseArchetype;
  weights: CourseArchetypeWeights;
  threatKind: StageThreatProfileKind;
  simpleTerrainKind: 'flat' | 'rolling' | 'hilly' | 'mountain';
  seasonProfileKind: 'flat' | 'hilly' | 'mountain';
  allowsSprintFinish: boolean;
  isSummitFinish: boolean;
  totalAscentM: number;
  ascentPerKm: number;
  cobblesMeters: number;
  cobblesShare: number;
  final2KmAvgGrad: number;
  hasHcOrCat1: boolean;
  hasCat2Plus: boolean;
  punchyClimbCount: number;
  lateKicker: boolean;
}

const CLIMB_CATS = new Set<string>(['hc', 'cat1', 'cat2', 'cat3', 'cat4']);
const ARCHETYPE_CACHE = new WeakMap<CourseRoute, Map<string, CourseArchetypeClassification>>();

function getRouteCacheKey(route: CourseRoute): string {
  const sectors = route.sectors || [];
  const last = sectors[sectors.length - 1];
  const gpxLen = route.gpxProfile?.points?.length ?? 0;
  return `${route.id}:${route.name}:${route.totalDistanceKm}:${route.totalAscentMeters ?? 0}:${route.isSummitFinish ? 1 : 0}:${route.finishKomCategory ?? ''}:${sectors.length}:${last?.avgGradient ?? 0}:${last?.category ?? ''}:${gpxLen}`;
}

const DEFAULT_CLASSIFICATION: CourseArchetypeClassification = {
  archetype: 'pure-sprint',
  weights: { flatWeight: 0.78, hillyWeight: 0.17, mountainWeight: 0.05 },
  threatKind: 'flat',
  simpleTerrainKind: 'flat',
  seasonProfileKind: 'flat',
  allowsSprintFinish: true,
  isSummitFinish: false,
  totalAscentM: 0,
  ascentPerKm: 0,
  cobblesMeters: 0,
  cobblesShare: 0,
  final2KmAvgGrad: 0,
  hasHcOrCat1: false,
  hasCat2Plus: false,
  punchyClimbCount: 0,
  lateKicker: false,
};

/**
 * Single canonical classifier for one-day routes and stage-race stages.
 * Uses sustained vertical gain, categorized climbs, cobbles/gravel share,
 * and final-2 km gradient — never classifying a flat or classics route as
 * `mountain` from a single instantaneous `maxGradient` spike.
 */
export function classifyCourseArchetype(
  route?: CourseRoute | null
): CourseArchetypeClassification {
  if (!route) return DEFAULT_CLASSIFICATION;

  const cacheKey = getRouteCacheKey(route);
  let routeMap = ARCHETYPE_CACHE.get(route);
  if (routeMap) {
    const cached = routeMap.get(cacheKey);
    if (cached) return cached;
  }

  const sectors = route.sectors || [];
  const totalKm = Math.max(1, route.totalDistanceKm || 40);

  let derivedAscentM = 0;
  let cobblesMeters = 0;
  let hasHcOrCat1 = false;
  let hasCat2Plus = false;
  let punchyClimbCount = 0;
  let lateKicker = false;

  for (let i = 0; i < sectors.length; i++) {
    const s = sectors[i];
    const lenKm = Math.max(0, s.endKm - s.startKm);
    const lenM = lenKm * 1000;
    const vertGain = s.avgGradient > 0 ? lenM * s.avgGradient : 0;

    if (vertGain > 0) {
      derivedAscentM += vertGain;
    }

    if (s.roadType === 'cobbles' || s.roadType === 'sterrato' || s.roadType === 'ribinou') {
      cobblesMeters += lenM;
    }

    const cat = s.category as KomCategory | undefined;
    if (cat === 'hc' || cat === 'cat1' || vertGain >= 450) {
      hasHcOrCat1 = true;
      hasCat2Plus = true;
    } else if (cat === 'cat2' || vertGain >= 300) {
      hasCat2Plus = true;
    }

    if (
      (s.avgGradient >= 0.045 && lenKm >= 0.5) ||
      cat === 'cat3' ||
      cat === 'cat4'
    ) {
      punchyClimbCount += 1;
    }

    if (s.avgGradient >= 0.035 && lenKm >= 0.6 && totalKm - s.endKm <= 15) {
      lateKicker = true;
    }
  }

  const totalAscentM =
    typeof route.totalAscentMeters === 'number' && route.totalAscentMeters > 0
      ? route.totalAscentMeters
      : derivedAscentM;
  const ascentPerKm = totalAscentM / totalKm;
  const cobblesShare = cobblesMeters / (totalKm * 1000);

  const lastSector = sectors.length > 0 ? sectors[sectors.length - 1] : undefined;
  const lastSectorLenM = lastSector ? Math.max(0, (lastSector.endKm - lastSector.startKm) * 1000) : 0;
  const lastSectorVertGain =
    lastSector && lastSector.avgGradient > 0 ? lastSectorLenM * lastSector.avgGradient : 0;

  let final2KmAvgGrad = 0;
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
    const gpxFinishGrad = (endPt.smoothedElevationM - refPt.smoothedElevationM) / spanMeters;
    // Only let a sustained final sector (>= 1.5 km) raise the GPX-derived gradient
    final2KmAvgGrad =
      lastSector && lastSectorLenM >= 1500
        ? Math.max(lastSector.avgGradient ?? 0, gpxFinishGrad)
        : gpxFinishGrad;
  } else if (sectors.length > 0) {
    const windowStartKm = Math.max(0, totalKm - 2.0);
    let weightedGradSum = 0;
    let coveredKm = 0;
    for (const s of sectors) {
      const ovStart = Math.max(windowStartKm, s.startKm);
      const ovEnd = Math.min(totalKm, s.endKm);
      if (ovEnd > ovStart) {
        const ovKm = ovEnd - ovStart;
        weightedGradSum += ovKm * (s.avgGradient ?? 0);
        coveredKm += ovKm;
      }
    }
    final2KmAvgGrad = coveredKm > 0 ? weightedGradSum / coveredKm : (lastSector?.avgGradient ?? 0);
  }

  const lastCat = lastSector?.category as KomCategory | undefined;
  const lastHasClimbCat = Boolean(lastCat && CLIMB_CATS.has(lastCat));
  const isSummitFinish =
    Boolean(route.isSummitFinish) ||
    final2KmAvgGrad >= 0.038 ||
    (lastHasClimbCat && final2KmAvgGrad >= 0.028);

  const isHcOrCat1Finish =
    route.finishKomCategory === 'hc' ||
    route.finishKomCategory === 'cat1' ||
    (isSummitFinish &&
      (lastCat === 'hc' ||
        lastCat === 'cat1' ||
        lastSectorVertGain >= 300 ||
        (final2KmAvgGrad >= 0.055 && (hasCat2Plus || ascentPerKm >= 16))));

  const text = `${route.id} ${route.name} ${route.description || ''}`.toLowerCase();
  const isChampsSprint =
    text.includes('champs') || (text.includes('paris') && !text.includes('roubaix'));
  const isSanremo = text.includes('sanremo') || text.includes('san remo');

  let archetype: CourseArchetype;
  let weights: CourseArchetypeWeights;
  let threatKind: StageThreatProfileKind;
  let simpleTerrainKind: 'flat' | 'rolling' | 'hilly' | 'mountain';
  let seasonProfileKind: 'flat' | 'hilly' | 'mountain';
  let allowsSprintFinish: boolean;

  if (
    isHcOrCat1Finish ||
    ascentPerKm >= 24 ||
    (hasHcOrCat1 && ascentPerKm >= 16) ||
    totalAscentM >= 1150
  ) {
    archetype = 'high-mountain-gc';
    weights = { flatWeight: 0.05, hillyWeight: 0.20, mountainWeight: 0.75 };
    threatKind = 'mountain';
    simpleTerrainKind = 'mountain';
    seasonProfileKind = 'mountain';
    allowsSprintFinish = false;
  } else if (!isChampsSprint && (cobblesMeters >= 5000 || cobblesShare >= 0.12)) {
    archetype = 'cobbles';
    if (ascentPerKm >= 12) {
      weights = { flatWeight: 0.12, hillyWeight: 0.63, mountainWeight: 0.25 };
      simpleTerrainKind = 'hilly';
      allowsSprintFinish = !isSummitFinish;
    } else {
      weights = { flatWeight: 0.35, hillyWeight: 0.55, mountainWeight: 0.10 };
      simpleTerrainKind = 'rolling';
      allowsSprintFinish = true;
    }
    threatKind = 'classics';
    seasonProfileKind = 'hilly';
  } else if ((hasCat2Plus && ascentPerKm >= 13) || ascentPerKm >= 16.5) {
    archetype = 'medium-mountain';
    weights = { flatWeight: 0.10, hillyWeight: 0.35, mountainWeight: 0.55 };
    threatKind = 'mountain';
    simpleTerrainKind = 'mountain';
    seasonProfileKind = 'mountain';
    allowsSprintFinish = !isSummitFinish;
  } else if (
    isSummitFinish ||
    (ascentPerKm >= 14.5 && !isSanremo) ||
    (ascentPerKm >= 11.5 && punchyClimbCount >= 3 && !isSanremo)
  ) {
    archetype = 'punchy-classic';
    weights = { flatWeight: 0.15, hillyWeight: 0.65, mountainWeight: 0.20 };
    threatKind = 'classics';
    simpleTerrainKind = 'hilly';
    seasonProfileKind = 'hilly';
    allowsSprintFinish = !isSummitFinish;
  } else if (
    isChampsSprint ||
    isSanremo ||
    ascentPerKm >= 7.5 ||
    lateKicker ||
    punchyClimbCount >= 2
  ) {
    archetype = 'reduced-sprint';
    weights = { flatWeight: 0.48, hillyWeight: 0.42, mountainWeight: 0.10 };
    threatKind = 'classics';
    simpleTerrainKind = 'rolling';
    seasonProfileKind = 'hilly';
    allowsSprintFinish = true;
  } else {
    archetype = 'pure-sprint';
    weights = { flatWeight: 0.78, hillyWeight: 0.17, mountainWeight: 0.05 };
    threatKind = 'flat';
    simpleTerrainKind = 'flat';
    seasonProfileKind = 'flat';
    allowsSprintFinish = true;
  }

  const result: CourseArchetypeClassification = {
    archetype,
    weights,
    threatKind,
    simpleTerrainKind,
    seasonProfileKind,
    allowsSprintFinish,
    isSummitFinish,
    totalAscentM,
    ascentPerKm,
    cobblesMeters,
    cobblesShare,
    final2KmAvgGrad,
    hasHcOrCat1,
    hasCat2Plus,
    punchyClimbCount,
    lateKicker,
  };

  if (!routeMap) {
    routeMap = new Map();
    ARCHETYPE_CACHE.set(route, routeMap);
  }
  routeMap.set(cacheKey, result);
  return result;
}
