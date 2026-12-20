/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { CourseBanner, CourseRoute, CourseSector, FinishPointsType, KomCategory, RouteTheme } from './types.ts';
import { normalizeFeedStationsKm } from './nutrition.ts';
import { appHeavyStorage, appHybridStorage, type StorageLike } from './appStorage.ts';
import { extractGeoPointsSpine } from './gpxParser.ts';
import { isUciRaceCategory, type UciRaceCategory } from './uciCategories.ts';

export const SAVED_ROUTES_STORAGE_KEY = 'velopixel_saved_routes_v1';
export const ACTIVE_ROUTE_STORAGE_KEY = 'velopixel_custom_route';

export type { StorageLike };

const savedRoutesCache = new WeakMap<StorageLike, CourseRoute[]>();

function getCacheTargets(storage: StorageLike): StorageLike[] {
  if (storage === appHeavyStorage || storage === appHybridStorage) {
    return [appHeavyStorage, appHybridStorage];
  }
  return [storage];
}

function setCachedSavedRoutes(storage: StorageLike, routes: CourseRoute[]): void {
  const snapshot = [...routes];
  for (const target of getCacheTargets(storage)) {
    savedRoutesCache.set(target, snapshot);
  }
}

export function invalidateSavedRoutesCache(storageArg?: StorageLike | null): void {
  const targets = storageArg
    ? getCacheTargets(storageArg)
    : [appHeavyStorage, appHybridStorage];
  for (const target of targets) {
    if (target) {
      savedRoutesCache.delete(target);
    }
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event: StorageEvent) => {
    if (
      event.key === null ||
      event.key === SAVED_ROUTES_STORAGE_KEY ||
      event.key === ACTIVE_ROUTE_STORAGE_KEY
    ) {
      invalidateSavedRoutesCache();
    }
  });
}


function sanitizeBannersForStorage(
  banners: CourseBanner[] | undefined,
  totalDistanceKm: number
): CourseBanner[] | undefined {
  if (!Array.isArray(banners)) return undefined;
  const maxKm = Math.max(0.6, totalDistanceKm - 0.5);
  return banners
    .map((b, idx) => ({
      id: b.id || `banner-${idx + 1}`,
      type: (b.type === 'sprint' ? 'sprint' : 'kom') as 'kom' | 'sprint',
      distanceKm: Math.round(Math.max(0.5, Math.min(maxKm, Number(b.distanceKm) || 0.5)) * 10) / 10,
      name: (b.name || (b.type === 'sprint' ? 'Intermediate Sprint' : 'KOM Summit')).trim(),
      ...(b.type === 'kom' ? { category: b.category || 'cat3' } : {}),
    }))
    .sort((a, b) => a.distanceKm - b.distanceKm);
}

/**
 * Rounds floating-point GPX profile values to compact precision so dozens of
 * full Grand Tour stages fit comfortably within localStorage without affecting
 * gradient physics or visual fidelity.
 */
export function compactRouteForStorage(route: CourseRoute): CourseRoute {
  const sectors: CourseSector[] = route.sectors.map((s, idx) => ({
    ...s,
    id: s.id || `sec-${idx + 1}`,
    startKm: Math.round(s.startKm * 100) / 100,
    endKm: Math.round(s.endKm * 100) / 100,
    lengthKm: Math.round((s.lengthKm ?? (s.endKm - s.startKm)) * 100) / 100,
    avgGradient: Math.round(s.avgGradient * 10000) / 10000,
    maxGradient: Math.round(s.maxGradient * 10000) / 10000,
    roadType: s.roadType || 'tarmac',
    theme: s.theme || route.theme || 'classic',
  }));

  const dominantTheme = resolveDominantTheme(sectors, route.theme);
  const banners = sanitizeBannersForStorage(route.banners, route.totalDistanceKm);

  const compacted: CourseRoute = {
    ...route,
    totalDistanceKm: Math.round(route.totalDistanceKm * 100) / 100,
    totalAscentMeters: Math.round(route.totalAscentMeters),
    maxGradient: Math.round(route.maxGradient * 10000) / 10000,
    sectors,
    theme: dominantTheme,
    ...(Array.isArray(route.feedStationsKm)
      ? {
          feedStationsKm: normalizeFeedStationsKm(
            route.feedStationsKm,
            route.totalDistanceKm
          ),
        }
      : {}),
    ...(banners !== undefined ? { banners } : {}),
    ...(route.finishPointsType !== undefined ? { finishPointsType: route.finishPointsType } : {}),
    ...(route.finishKomCategory !== undefined ? { finishKomCategory: route.finishKomCategory } : {}),
    ...(isUciRaceCategory(route.uciCategory) ? { uciCategory: route.uciCategory } : {}),
  };

  if (route.gpxProfile?.points && route.gpxProfile.points.length > 0) {
    compacted.gpxProfile = {
      smoothingWindowMeters: route.gpxProfile.smoothingWindowMeters || 250,
      sampleStepMeters: route.gpxProfile.sampleStepMeters || 30,
      points: route.gpxProfile.points.map((pt) => ({
        distanceKm: Math.round(pt.distanceKm * 1000) / 1000,
        rawElevationM: Math.round(pt.rawElevationM * 10) / 10,
        smoothedElevationM: Math.round(pt.smoothedElevationM * 10) / 10,
        gradient: Math.round(pt.gradient * 10000) / 10000,
      })),
    };
  }

  if (route.gpxTrackPoints && route.gpxTrackPoints.length > 1) {
    const src = route.gpxTrackPoints;
    const maxPts = 1200;
    const stride = src.length > maxPts ? Math.ceil(src.length / maxPts) : 1;
    const compactedTrack = [];
    for (let i = 0; i < src.length; i += stride) {
      const pt = src[i];
      compactedTrack.push({
        lat: Math.round(pt.lat * 1e6) / 1e6,
        lon: Math.round(pt.lon * 1e6) / 1e6,
        ele: Math.round(pt.ele * 10) / 10,
        cumulativeDistanceMeters: Math.round(pt.cumulativeDistanceMeters * 10) / 10,
      });
    }
    const last = src[src.length - 1];
    const lastCompacted = compactedTrack[compactedTrack.length - 1];
    if (lastCompacted && lastCompacted.cumulativeDistanceMeters < last.cumulativeDistanceMeters) {
      compactedTrack.push({
        lat: Math.round(last.lat * 1e6) / 1e6,
        lon: Math.round(last.lon * 1e6) / 1e6,
        ele: Math.round(last.ele * 10) / 10,
        cumulativeDistanceMeters: Math.round(last.cumulativeDistanceMeters * 10) / 10,
      });
    }
    compacted.gpxTrackPoints = compactedTrack;
  }

  if (Array.isArray(route.geoPoints) && route.geoPoints.length >= 2) {
    compacted.geoPoints = route.geoPoints.map(([lat, lon]) => [
      Math.round(lat * 1e5) / 1e5,
      Math.round(lon * 1e5) / 1e5,
    ]);
  } else if (compacted.gpxTrackPoints && compacted.gpxTrackPoints.length >= 2) {
    const spine = extractGeoPointsSpine(compacted.gpxTrackPoints, 250);
    if (spine.length >= 2) {
      compacted.geoPoints = spine;
    }
  }

  return compacted;
}

export function resolveDominantTheme(
  sectors: CourseSector[],
  fallback: RouteTheme = 'classic'
): RouteTheme {
  const counts = new Map<RouteTheme, number>();
  for (const s of sectors) {
    if (s.theme) {
      const weight = Math.max(0.5, s.endKm - s.startKm);
      counts.set(s.theme, (counts.get(s.theme) || 0) + weight);
    }
  }
  let best = fallback;
  let bestWeight = -1;
  for (const [theme, weight] of counts.entries()) {
    if (weight > bestWeight) {
      bestWeight = weight;
      best = theme;
    }
  }
  return best;
}

/**
 * Updates customized GPX route sector styling/names while strictly preserving
 * authentic gpxProfile sample points and course geometry.
 */
export function buildCustomizedRoute(
  baseRoute: CourseRoute,
  params: {
    id?: string;
    name: string;
    description?: string;
    sectors: CourseSector[];
    feedStationsKm?: number[];
    banners?: CourseBanner[];
    finishPointsType?: FinishPointsType;
    finishKomCategory?: KomCategory;
    sourceOrigin?: CourseRoute['sourceOrigin'];
    startLocation?: string;
    finishLocation?: string;
    finishFeature?: string;
    finishElevationM?: number;
    isSummitFinish?: boolean;
    raceClassification?: CourseRoute['raceClassification'];
    uciCategory?: UciRaceCategory;
    stageNumber?: number;
    raceSeriesName?: string;
    farLayerOverride?: string;
    midLayerOverride?: string;
    roadsideTextureOverride?: CourseRoute['roadsideTextureOverride'];
  }
): CourseRoute {
  const cleanedName = params.name.trim() || baseRoute.name || 'Custom GPX Stage';
  const clonedSectors = params.sectors.map((s) => ({
    ...s,
    roadType: s.roadType || 'tarmac',
    theme: s.theme || baseRoute.theme || 'classic',
  }));
  const dominantTheme = resolveDominantTheme(clonedSectors, baseRoute.theme || 'classic');
  const nextFeedStations =
    params.feedStationsKm !== undefined
      ? normalizeFeedStationsKm(params.feedStationsKm, baseRoute.totalDistanceKm)
      : Array.isArray(baseRoute.feedStationsKm)
      ? normalizeFeedStationsKm(baseRoute.feedStationsKm, baseRoute.totalDistanceKm)
      : undefined;
  const nextBanners = sanitizeBannersForStorage(
    params.banners ?? baseRoute.banners,
    baseRoute.totalDistanceKm
  );
  const nextFinishPointsType =
    'finishPointsType' in params
      ? params.finishPointsType
      : baseRoute.finishPointsType;
  const nextFinishKomCategory =
    nextFinishPointsType === 'kom'
      ? ('finishKomCategory' in params ? params.finishKomCategory : baseRoute.finishKomCategory)
      : undefined;

  const nextStartLocation =
    'startLocation' in params ? params.startLocation : baseRoute.startLocation;
  const nextFinishLocation =
    'finishLocation' in params ? params.finishLocation : baseRoute.finishLocation;
  const nextFinishFeature =
    'finishFeature' in params ? params.finishFeature : baseRoute.finishFeature;
  const nextFinishElevationM =
    'finishElevationM' in params ? params.finishElevationM : baseRoute.finishElevationM;
  const nextIsSummitFinish =
    'isSummitFinish' in params ? params.isSummitFinish : baseRoute.isSummitFinish;
  const nextClassification =
    'raceClassification' in params ? params.raceClassification : baseRoute.raceClassification;
  const nextUciCategory =
    'uciCategory' in params ? params.uciCategory : baseRoute.uciCategory;
  const nextStageNumber =
    'stageNumber' in params ? params.stageNumber : baseRoute.stageNumber;
  const nextRaceSeriesName =
    'raceSeriesName' in params ? params.raceSeriesName : baseRoute.raceSeriesName;
  const nextFarLayerOverride =
    'farLayerOverride' in params ? params.farLayerOverride : baseRoute.farLayerOverride;
  const nextMidLayerOverride =
    'midLayerOverride' in params ? params.midLayerOverride : baseRoute.midLayerOverride;
  const nextRoadsideTextureOverride =
    'roadsideTextureOverride' in params
      ? params.roadsideTextureOverride
      : baseRoute.roadsideTextureOverride;

  return {
    ...baseRoute,
    id: params.id || baseRoute.id,
    name: cleanedName,
    description: params.description ?? baseRoute.description,
    sectors: clonedSectors,
    theme: dominantTheme,
    farLayerOverride: nextFarLayerOverride || undefined,
    midLayerOverride: nextMidLayerOverride || undefined,
    roadsideTextureOverride: nextRoadsideTextureOverride || undefined,
    ...(nextFeedStations !== undefined ? { feedStationsKm: nextFeedStations } : {}),
    ...(nextBanners !== undefined ? { banners: nextBanners } : {}),
    finishPointsType: nextFinishPointsType,
    finishKomCategory: nextFinishKomCategory,
    ...(nextStartLocation ? { startLocation: nextStartLocation } : {}),
    ...(nextFinishLocation ? { finishLocation: nextFinishLocation } : {}),
    ...(nextFinishFeature ? { finishFeature: nextFinishFeature } : {}),
    ...(nextFinishElevationM !== undefined ? { finishElevationM: nextFinishElevationM } : {}),
    ...(nextIsSummitFinish !== undefined ? { isSummitFinish: nextIsSummitFinish } : {}),
    ...(nextClassification ? { raceClassification: nextClassification } : {}),
    ...(nextUciCategory ? { uciCategory: nextUciCategory } : {}),
    ...(nextStageNumber !== undefined ? { stageNumber: nextStageNumber } : {}),
    ...(nextRaceSeriesName ? { raceSeriesName: nextRaceSeriesName } : {}),
    isCustom: true,
    isGpxDefault: false,
    sourceOrigin: params.sourceOrigin ?? baseRoute.sourceOrigin ?? 'saved',
    updatedAt: Date.now(),
    gpxProfile: baseRoute.gpxProfile
      ? {
          ...baseRoute.gpxProfile,
          points: baseRoute.gpxProfile.points,
        }
      : undefined,
  };
}

export function cloneRouteAsEditableCopy(
  source: CourseRoute,
  suffix = ''
): CourseRoute {
  const baseName = source.name.replace(/\s+\(Custom\)$/i, '');
  const nextName = suffix ? `${baseName} ${suffix}`.trim() : source.name;
  return {
    ...source,
    id: `custom-gpx-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    name: nextName,
    isCustom: true,
    isGpxDefault: false,
    sourceOrigin: source.isGpxDefault ? 'preset' : source.sourceOrigin || 'saved',
    sectors: source.sectors.map((s, idx) => ({
      ...s,
      id: s.id || `sec-${idx + 1}`,
      roadType: s.roadType || 'tarmac',
      theme: s.theme || source.theme || 'classic',
    })),
    ...(Array.isArray(source.feedStationsKm)
      ? { feedStationsKm: [...source.feedStationsKm] }
      : {}),
    ...(Array.isArray(source.banners)
      ? { banners: source.banners.map((b) => ({ ...b })) }
      : {}),
    gpxProfile: source.gpxProfile
      ? {
          ...source.gpxProfile,
          points: [...source.gpxProfile.points],
        }
      : undefined,
    ...(source.gpxTrackPoints ? { gpxTrackPoints: [...source.gpxTrackPoints] } : {}),
  };
}

export function loadSavedRoutes(storageArg?: StorageLike | null): CourseRoute[] {
  const storage = storageArg ?? appHeavyStorage;
  if (!storage) return [];

  const cached = savedRoutesCache.get(storage);
  if (cached !== undefined) {
    return [...cached];
  }

  try {
    const raw = storage.getItem(SAVED_ROUTES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const routes = parsed.filter(
          (r): r is CourseRoute =>
            Boolean(
              r &&
                typeof r.id === 'string' &&
                r.id.trim() &&
                typeof r.name === 'string' &&
                typeof r.totalDistanceKm === 'number' &&
                Number.isFinite(r.totalDistanceKm) &&
                r.totalDistanceKm > 0 &&
                Array.isArray(r.sectors) &&
                r.sectors.length > 0
            )
        );
        setCachedSavedRoutes(storage, routes);
        return [...routes];
      }
    }

    // Legacy migration: if old single custom route exists, surface it as a saved route
    const legacyRaw = storage.getItem(ACTIVE_ROUTE_STORAGE_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw) as CourseRoute;
      if (
        legacy &&
        legacy.isCustom &&
        typeof legacy.totalDistanceKm === 'number' &&
        Number.isFinite(legacy.totalDistanceKm) &&
        legacy.totalDistanceKm > 0 &&
        Array.isArray(legacy.sectors) &&
        legacy.sectors.length > 0
      ) {
        const migrated = [compactRouteForStorage(legacy)];
        setCachedSavedRoutes(storage, migrated);
        return [...migrated];
      }
    }
  } catch {
    return [];
  }

  setCachedSavedRoutes(storage, []);
  return [];
}

export function upsertSavedRoute(
  route: CourseRoute,
  storageArg?: StorageLike | null
): { routes: CourseRoute[]; savedRoute: CourseRoute; error?: string } {
  const storage = storageArg ?? appHeavyStorage;
  const existing = loadSavedRoutes(storage);
  const prepared = compactRouteForStorage({
    ...route,
    isCustom: true,
    isGpxDefault: false,
    updatedAt: Date.now(),
  });

  const idx = existing.findIndex((r) => r.id === prepared.id);
  const nextRoutes =
    idx >= 0
      ? [prepared, ...existing.filter((_, i) => i !== idx)]
      : [prepared, ...existing];

  if (storage) {
    try {
      storage.setItem(SAVED_ROUTES_STORAGE_KEY, JSON.stringify(nextRoutes));
    } catch {
      return {
        routes: existing,
        savedRoute: prepared,
        error:
          'Browser storage quota reached. Delete older saved routes before adding more.',
      };
    }
    setCachedSavedRoutes(storage, nextRoutes);
  }

  return { routes: [...nextRoutes], savedRoute: prepared };
}

export function deleteSavedRoute(
  routeId: string,
  storageArg?: StorageLike | null
): CourseRoute[] {
  const storage = storageArg ?? appHeavyStorage;
  const existing = loadSavedRoutes(storage);
  const nextRoutes = existing.filter((r) => r.id !== routeId);

  if (storage) {
    try {
      storage.setItem(SAVED_ROUTES_STORAGE_KEY, JSON.stringify(nextRoutes));
      setCachedSavedRoutes(storage, nextRoutes);
    } catch {
      invalidateSavedRoutesCache(storage);
    }
  }

  return [...nextRoutes];
}

export function clearSavedRoutes(storageArg?: StorageLike | null): void {
  const storage = storageArg ?? appHeavyStorage;
  if (!storage) return;

  try {
    if (typeof storage.removeItem === 'function') {
      storage.removeItem(SAVED_ROUTES_STORAGE_KEY);
    } else {
      storage.setItem(SAVED_ROUTES_STORAGE_KEY, '[]');
    }
  } catch {
    // Ignore storage clear errors
  }

  invalidateSavedRoutesCache(storage);
}
