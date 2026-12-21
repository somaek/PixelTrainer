/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CourseBanner,
  CourseRoute,
  CourseSector,
  FarTerrainBand,
  FarTerrainProfile,
  FinishPointsType,
  GpxTrackPoint,
  KomCategory,
  MidLandCover,
  MidTerrainBand,
  RoadsideTextureId,
  RouteTheme,
  StageRaceDefinition,
  StageRaceStage,
  UrbanZone,
  UrbanZoneDensity,
} from './types.ts';
import { normalizeFeedStationsKm } from './nutrition.ts';
import { resolveDominantTheme } from './savedRoutes.ts';
import { resolveUciRaceCategory } from './uciCategories.ts';
import {
  convertExternalJsonToCourseRoute,
  isExternalEditorJson,
} from './externalRouteImporter.ts';

export const VELOPIXEL_JSON_SCHEMA_VERSION = 1;

export interface PortableCourseRouteEnvelope {
  schemaVersion: number;
  kind: 'velopixel-course-route';
  exportedAt: string;
  route: CourseRoute;
}

export interface PortableStageRaceEnvelope {
  schemaVersion: number;
  kind: 'velopixel-stage-race';
  exportedAt: string;
  tour: StageRaceDefinition;
}

function slugifyForFilename(raw: string, fallback: string): string {
  const cleaned = (raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

export function buildRouteJsonFilename(routeName: string): string {
  const slug = slugifyForFilename(routeName, 'custom-route');
  return `${slug}.route.json`;
}

export function buildStageRaceJsonFilename(tourName: string): string {
  const slug = slugifyForFilename(tourName, 'custom-stage-race');
  return `${slug}.stage-race.json`;
}

export function triggerJsonFileDownload(jsonText: string, filename: string): void {
  if (typeof document === 'undefined' || typeof Blob === 'undefined') return;
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sanitizePortableBanners(
  banners: CourseBanner[] | undefined,
  totalDistanceKm: number
): CourseBanner[] | undefined {
  if (!Array.isArray(banners)) return undefined;
  const maxKm = Math.max(0.6, totalDistanceKm - 0.5);
  return banners
    .filter((b) => Boolean(b && typeof b === 'object'))
    .map((b, idx) => {
      const isSprint = b.type === 'sprint';
      const rawKm = Number(b.distanceKm);
      const clampedKm =
        Math.round(Math.max(0.5, Math.min(maxKm, Number.isFinite(rawKm) ? rawKm : 0.5)) * 10) /
        10;
      return {
        id: typeof b.id === 'string' && b.id.trim() ? b.id.trim() : `banner-${idx + 1}`,
        type: (isSprint ? 'sprint' : 'kom') as 'kom' | 'sprint',
        distanceKm: clampedKm,
        name:
          typeof b.name === 'string' && b.name.trim()
            ? b.name.trim()
            : isSprint
            ? `Intermediate Sprint (${clampedKm.toFixed(1)}km)`
            : `KOM Summit (${clampedKm.toFixed(1)}km)`,
        ...(!isSprint ? { category: (b.category || 'cat3') as KomCategory } : {}),
      };
    })
    .sort((a, b) => a.distanceKm - b.distanceKm);
}

function sanitizePortableUrbanZones(
  zones: UrbanZone[] | undefined,
  totalDistanceKm: number
): UrbanZone[] | undefined {
  if (!Array.isArray(zones)) return undefined;
  const maxMeters = Math.max(100, Math.round(totalDistanceKm * 1000));
  const cleaned: UrbanZone[] = [];

  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    if (!z || typeof z !== 'object') continue;
    const rawStart = Number(z.startM);
    const rawEnd = Number(z.endM);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;

    const startM = Math.round(Math.max(0, Math.min(maxMeters, rawStart)));
    const endM = Math.round(Math.max(0, Math.min(maxMeters, rawEnd)));
    if (endM <= startM) continue;

    const density: UrbanZoneDensity =
      z.density === 'village' || z.density === 'town' || z.density === 'city'
        ? z.density
        : 'town';
    const name = typeof z.name === 'string' && z.name.trim() ? z.name.trim() : undefined;

    cleaned.push({
      startM,
      endM,
      density,
      ...(name ? { name } : {}),
    });
  }

  cleaned.sort((a, b) => (a.startM !== b.startM ? a.startM - b.startM : a.endM - b.endM));
  return cleaned.length > 0 ? cleaned : undefined;
}

function sanitizePortableGeoPoints(
  geoPoints: [number, number][] | undefined
): [number, number][] | undefined {
  if (!Array.isArray(geoPoints) || geoPoints.length === 0) return undefined;
  const cleaned: [number, number][] = [];
  for (let i = 0; i < geoPoints.length; i++) {
    const pt = geoPoints[i];
    if (!Array.isArray(pt) || pt.length < 2) continue;
    const lat = Number(pt[0]);
    const lon = Number(pt[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    cleaned.push([Math.round(lat * 1e5) / 1e5, Math.round(lon * 1e5) / 1e5]);
  }
  return cleaned.length >= 2 ? cleaned : undefined;
}

const VALID_MID_LAND_COVERS = new Set<MidLandCover>([
  'forest',
  'meadow',
  'farmland',
  'rock',
  'snow',
  'water',
  'arid',
]);

function sanitizePortableMidTerrainBands(
  rawBands: MidTerrainBand[] | undefined
): MidTerrainBand[] | undefined {
  if (!Array.isArray(rawBands) || rawBands.length === 0) return undefined;

  const midBands: MidTerrainBand[] = [];
  for (let bi = 0; bi < rawBands.length; bi++) {
    const b = rawBands[bi];
    if (!b || typeof b !== 'object') continue;
    const offsetKm = Number(b.offsetKm);
    if (!Number.isFinite(offsetKm) || offsetKm <= 0) continue;
    if (
      !Array.isArray(b.distM) ||
      !Array.isArray(b.elevationsM) ||
      !Array.isArray(b.roadElevM) ||
      !Array.isArray(b.tintColors) ||
      !Array.isArray(b.cover)
    ) {
      continue;
    }
    const len = Math.min(
      b.distM.length,
      b.elevationsM.length,
      b.roadElevM.length,
      b.tintColors.length,
      b.cover.length
    );
    if (len < 2) continue;

    const distM: number[] = [];
    const elevationsM: number[] = [];
    const roadElevM: number[] = [];
    const tintColors: string[] = [];
    const cover: MidLandCover[] = [];
    let validBand = true;

    for (let i = 0; i < len; i++) {
      const d = Number(b.distM[i]);
      const ele = Number(b.elevationsM[i]);
      const rEle = Number(b.roadElevM[i]);
      if (!Number.isFinite(d) || !Number.isFinite(ele) || !Number.isFinite(rEle)) {
        validBand = false;
        break;
      }
      const rawColor = typeof b.tintColors[i] === 'string' ? b.tintColors[i].trim() : '';
      const color = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor.toLowerCase() : '#687860';
      const rawCover = b.cover[i] as MidLandCover;
      const cleanCover: MidLandCover = VALID_MID_LAND_COVERS.has(rawCover) ? rawCover : 'meadow';

      distM.push(Math.round(d * 10) / 10);
      elevationsM.push(Math.round(ele * 10) / 10);
      roadElevM.push(Math.round(rEle * 10) / 10);
      tintColors.push(color);
      cover.push(cleanCover);
    }

    if (validBand) {
      midBands.push({
        offsetKm: Math.round(offsetKm * 100) / 100,
        distM,
        elevationsM,
        roadElevM,
        tintColors,
        cover,
      });
    }
  }

  if (midBands.length === 0) return undefined;
  midBands.sort((a, b) => b.offsetKm - a.offsetKm);
  return midBands;
}

function sanitizePortableFarTerrain(
  profile: FarTerrainProfile | undefined
): FarTerrainProfile | undefined {
  if (!profile || typeof profile !== 'object') return undefined;
  const sampleStepM = Number(profile.sampleStepM);
  if (!Number.isFinite(sampleStepM) || sampleStepM <= 0) return undefined;
  const lookSide: 1 | -1 = profile.lookSide === -1 ? -1 : 1;
  if (!Array.isArray(profile.bands) || profile.bands.length === 0) return undefined;

  const bands: FarTerrainBand[] = [];
  for (let bi = 0; bi < profile.bands.length; bi++) {
    const b = profile.bands[bi];
    if (!b || typeof b !== 'object') continue;
    const offsetKm = Number(b.offsetKm);
    if (!Number.isFinite(offsetKm) || offsetKm <= 0) continue;
    if (
      !Array.isArray(b.elevationsM) ||
      !Array.isArray(b.colors) ||
      !Array.isArray(b.isWater)
    ) {
      continue;
    }
    const len = Math.min(b.elevationsM.length, b.colors.length, b.isWater.length);
    if (len < 2) continue;

    const elevationsM: number[] = [];
    const colors: string[] = [];
    const isWater: boolean[] = [];
    let validBand = true;
    for (let i = 0; i < len; i++) {
      const ele = Number(b.elevationsM[i]);
      if (!Number.isFinite(ele)) {
        validBand = false;
        break;
      }
      const rawColor = typeof b.colors[i] === 'string' ? b.colors[i].trim() : '';
      const color = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor.toLowerCase() : '#687860';
      elevationsM.push(Math.round(ele * 10) / 10);
      colors.push(color);
      isWater.push(Boolean(b.isWater[i]));
    }
    if (validBand) {
      bands.push({
        offsetKm: Math.round(offsetKm * 100) / 100,
        elevationsM,
        colors,
        isWater,
      });
    }
  }

  if (bands.length === 0) return undefined;
  bands.sort((a, b) => b.offsetKm - a.offsetKm);

  const sanitized: FarTerrainProfile = {
    sampleStepM: Math.round(sampleStepM),
    lookSide,
    bands,
  };

  if (typeof profile.version === 'number' && Number.isFinite(profile.version)) {
    sanitized.version = Math.round(profile.version);
  }
  if (typeof profile.startOffsetM === 'number' && Number.isFinite(profile.startOffsetM)) {
    sanitized.startOffsetM = Math.round(profile.startOffsetM);
  }
  if (typeof profile.meanLat === 'number' && Number.isFinite(profile.meanLat)) {
    sanitized.meanLat = Math.round(profile.meanLat * 10000) / 10000;
  }
  if (
    typeof profile.midSampleStepM === 'number' &&
    Number.isFinite(profile.midSampleStepM) &&
    profile.midSampleStepM > 0
  ) {
    sanitized.midSampleStepM = Math.round(profile.midSampleStepM);
  }
  if (
    typeof profile.midLeadInM === 'number' &&
    Number.isFinite(profile.midLeadInM) &&
    profile.midLeadInM >= 0
  ) {
    sanitized.midLeadInM = Math.round(profile.midLeadInM);
  }
  if (
    typeof profile.midLeadOutM === 'number' &&
    Number.isFinite(profile.midLeadOutM) &&
    profile.midLeadOutM >= 0
  ) {
    sanitized.midLeadOutM = Math.round(profile.midLeadOutM);
  }

  const midBands = sanitizePortableMidTerrainBands(profile.midBands);
  if (midBands) {
    sanitized.midBands = midBands;
  }

  return sanitized;
}

/**
 * Prepares a CourseRoute for full-fidelity portable JSON export.
 * Preserves all custom road surfaces, themes, scenery overrides, laps, feed zones,
 * KOM/Sprint banners, gpxProfile points, and FULL gpxTrackPoints (lat/lon/ele/distance)
 * without downsampling so FIT map exports retain complete GPS accuracy.
 */
export function prepareFullCourseRouteForExport(route: CourseRoute): CourseRoute {
  const totalDistanceKm = Math.round(Math.max(0.1, Number(route.totalDistanceKm) || 1) * 100) / 100;
  const sectors: CourseSector[] = (Array.isArray(route.sectors) ? route.sectors : []).map(
    (s, idx) => {
      const startKm = Math.round((Number(s.startKm) || 0) * 100) / 100;
      const endKm = Math.round((Number(s.endKm) || startKm + 1) * 100) / 100;
      return {
        ...s,
        id: typeof s.id === 'string' && s.id.trim() ? s.id.trim() : `sec-${idx + 1}`,
        name: typeof s.name === 'string' && s.name.trim() ? s.name.trim() : `Segment ${idx + 1}`,
        startKm,
        endKm,
        lengthKm: Math.round((Number(s.lengthKm) || Math.max(0.1, endKm - startKm)) * 100) / 100,
        avgGradient: Math.round((Number(s.avgGradient) || 0) * 10000) / 10000,
        maxGradient: Math.round((Number(s.maxGradient) || 0) * 10000) / 10000,
        roadType:
          s.roadType === 'cobbles' || s.roadType === 'sterrato' || s.roadType === 'ribinou'
            ? s.roadType
            : 'tarmac',
        theme: (s.theme || route.theme || 'classic') as RouteTheme,
      };
    }
  );

  const dominantTheme = resolveDominantTheme(sectors, route.theme || 'classic');
  const banners = sanitizePortableBanners(route.banners, totalDistanceKm);
  const urbanZones = sanitizePortableUrbanZones(route.urbanZones, totalDistanceKm);
  const geoPoints = sanitizePortableGeoPoints(route.geoPoints);
  const farTerrain = sanitizePortableFarTerrain(route.farTerrain);
  const feedStationsKm = Array.isArray(route.feedStationsKm)
    ? normalizeFeedStationsKm(route.feedStationsKm, totalDistanceKm)
    : undefined;

  const exported: CourseRoute = {
    ...route,
    id: typeof route.id === 'string' && route.id.trim() ? route.id.trim() : `route-${Date.now()}`,
    name: typeof route.name === 'string' && route.name.trim() ? route.name.trim() : 'Custom Course',
    description: typeof route.description === 'string' ? route.description : '',
    totalDistanceKm,
    totalAscentMeters: Math.round(Number(route.totalAscentMeters) || 0),
    maxGradient: Math.round((Number(route.maxGradient) || 0) * 10000) / 10000,
    sectors,
    theme: dominantTheme,
    uciCategory: resolveUciRaceCategory({
      uciCategory: route.uciCategory,
      id: route.id,
      name: route.name,
    }),
    ...(route.farLayerOverride ? { farLayerOverride: route.farLayerOverride } : {}),
    ...(route.midLayerOverride ? { midLayerOverride: route.midLayerOverride } : {}),
    ...(route.roadsideTextureOverride
      ? { roadsideTextureOverride: route.roadsideTextureOverride as RoadsideTextureId }
      : {}),
    ...(feedStationsKm !== undefined ? { feedStationsKm } : {}),
    ...(banners !== undefined ? { banners } : {}),
    ...(route.finishPointsType ? { finishPointsType: route.finishPointsType as FinishPointsType } : {}),
    ...(route.finishKomCategory ? { finishKomCategory: route.finishKomCategory as KomCategory } : {}),
    ...(route.lapCount !== undefined ? { lapCount: Math.max(1, Math.round(Number(route.lapCount) || 1)) } : {}),
    ...(route.singleLapDistanceKm !== undefined
      ? { singleLapDistanceKm: Math.round(Number(route.singleLapDistanceKm) * 100) / 100 }
      : {}),
    ...(route.isLoop !== undefined ? { isLoop: Boolean(route.isLoop) } : {}),
    ...(route.loopGapMeters !== undefined ? { loopGapMeters: Math.round(Number(route.loopGapMeters) || 0) } : {}),
  };

  if (urbanZones !== undefined) {
    exported.urbanZones = urbanZones;
  } else {
    delete exported.urbanZones;
  }

  if (geoPoints !== undefined) {
    exported.geoPoints = geoPoints;
  } else {
    delete exported.geoPoints;
  }

  if (farTerrain !== undefined) {
    exported.farTerrain = farTerrain;
  } else {
    delete exported.farTerrain;
  }

  if (route.gpxProfile?.points && Array.isArray(route.gpxProfile.points) && route.gpxProfile.points.length > 0) {
    exported.gpxProfile = {
      smoothingWindowMeters: Number(route.gpxProfile.smoothingWindowMeters) || 250,
      sampleStepMeters: Number(route.gpxProfile.sampleStepMeters) || 30,
      points: route.gpxProfile.points.map((pt) => ({
        distanceKm: Math.round((Number(pt.distanceKm) || 0) * 1000) / 1000,
        rawElevationM: Math.round((Number(pt.rawElevationM) || 0) * 10) / 10,
        smoothedElevationM: Math.round((Number(pt.smoothedElevationM) || 0) * 10) / 10,
        gradient: Math.round((Number(pt.gradient) || 0) * 10000) / 10000,
      })),
    };
  }

  // Keep FULL GPS lat/lon track points without downsampling so FIT map exports retain full coordinates
  if (Array.isArray(route.gpxTrackPoints) && route.gpxTrackPoints.length > 0) {
    const fullTrack: GpxTrackPoint[] = route.gpxTrackPoints
      .filter(
        (pt) =>
          pt &&
          Number.isFinite(Number(pt.lat)) &&
          Number.isFinite(Number(pt.lon))
      )
      .map((pt) => ({
        lat: Math.round(Number(pt.lat) * 1e6) / 1e6,
        lon: Math.round(Number(pt.lon) * 1e6) / 1e6,
        ele: Math.round((Number(pt.ele) || 0) * 10) / 10,
        cumulativeDistanceMeters: Math.round((Number(pt.cumulativeDistanceMeters) || 0) * 10) / 10,
      }));
    if (fullTrack.length > 0) {
      exported.gpxTrackPoints = fullTrack;
    }
  }

  return exported;
}

export function serializeCourseRouteToJson(route: CourseRoute): string {
  const prepared = prepareFullCourseRouteForExport(route);
  const envelope: PortableCourseRouteEnvelope = {
    schemaVersion: VELOPIXEL_JSON_SCHEMA_VERSION,
    kind: 'velopixel-course-route',
    exportedAt: new Date().toISOString(),
    route: prepared,
  };
  return JSON.stringify(envelope, null, 2);
}

function isLikelyCourseRouteObject(obj: any): obj is CourseRoute {
  return Boolean(
    obj &&
      typeof obj === 'object' &&
      typeof obj.name === 'string' &&
      typeof obj.totalDistanceKm === 'number' &&
      Number.isFinite(obj.totalDistanceKm) &&
      obj.totalDistanceKm > 0 &&
      Array.isArray(obj.sectors) &&
      obj.sectors.length > 0
  );
}

/**
 * Parses and validates a CourseRoute from a JSON string.
 * Accepts:
 * 1. An external route-editor JSON (`{ latMid, lonMid, roads, route }`, e.g. `*.gpx.json`)
 * 2. A `PortableCourseRouteEnvelope` (`{ kind: 'velopixel-course-route', route }`)
 * 3. A raw `CourseRoute` object
 * 4. A single-stage `PortableStageRaceEnvelope` or `StageRaceDefinition` (extracts stage 1's route)
 */
export function parseCourseRouteFromJson(
  jsonText: string,
  options?: { fallbackName?: string }
): CourseRoute {
  let parsed: any;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid JSON file. Could not parse JSON syntax.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid route JSON: expected a JSON object.');
  }

  let candidate: any = null;
  if (isExternalEditorJson(parsed)) {
    candidate = convertExternalJsonToCourseRoute(parsed, options);
  } else if (parsed.kind === 'velopixel-course-route' && parsed.route) {
    candidate = parsed.route;
  } else if (isLikelyCourseRouteObject(parsed)) {
    candidate = parsed;
  } else if (parsed.route && isLikelyCourseRouteObject(parsed.route)) {
    candidate = parsed.route;
  } else if (
    (parsed.kind === 'velopixel-stage-race' && Array.isArray(parsed.tour?.stages)) ||
    Array.isArray(parsed.stages)
  ) {
    const stages: any[] = parsed.tour?.stages || parsed.stages;
    const firstWithRoute = stages.find((s) => s && isLikelyCourseRouteObject(s.route));
    if (firstWithRoute) {
      candidate = firstWithRoute.route;
    }
  }

  if (!isLikelyCourseRouteObject(candidate)) {
    throw new Error(
      'JSON does not contain a valid VeloPixel course route (missing totalDistanceKm or sectors).'
    );
  }

  const normalized = prepareFullCourseRouteForExport(candidate);
  return {
    ...normalized,
    isCustom: true,
    isGpxDefault: false,
    sourceOrigin: normalized.sourceOrigin || 'saved',
    updatedAt: Date.now(),
  };
}

export function prepareStageRaceForExport(tour: StageRaceDefinition): StageRaceDefinition {
  const stages: StageRaceStage[] = (Array.isArray(tour.stages) ? tour.stages : []).map(
    (stage, idx) => {
      const preparedRoute = stage.route ? prepareFullCourseRouteForExport(stage.route) : null;
      return {
        ...stage,
        id: typeof stage.id === 'string' && stage.id.trim() ? stage.id.trim() : `stage-${idx + 1}`,
        stageNumber: idx + 1,
        name:
          typeof stage.name === 'string' && stage.name.trim()
            ? stage.name.trim()
            : preparedRoute?.name || `Stage ${idx + 1}`,
        ...(preparedRoute?.startLocation || stage.startLocation
          ? { startLocation: preparedRoute?.startLocation || stage.startLocation }
          : {}),
        ...(preparedRoute?.finishLocation || stage.finishLocation
          ? { finishLocation: preparedRoute?.finishLocation || stage.finishLocation }
          : {}),
        ...(preparedRoute?.finishFeature || stage.finishFeature
          ? { finishFeature: preparedRoute?.finishFeature || stage.finishFeature }
          : {}),
        ...(preparedRoute?.finishElevationM !== undefined || stage.finishElevationM !== undefined
          ? { finishElevationM: preparedRoute?.finishElevationM ?? stage.finishElevationM }
          : {}),
        ...(preparedRoute?.isSummitFinish !== undefined || stage.isSummitFinish !== undefined
          ? { isSummitFinish: Boolean(preparedRoute?.isSummitFinish ?? stage.isSummitFinish) }
          : {}),
        route: preparedRoute,
      };
    }
  );

  return {
    id:
      typeof tour.id === 'string' && tour.id.trim()
        ? tour.id.trim()
        : `custom-tour-${Date.now()}`,
    name:
      typeof tour.name === 'string' && tour.name.trim()
        ? tour.name.trim()
        : 'Custom Stage Race',
    description:
      typeof tour.description === 'string' && tour.description.trim()
        ? tour.description.trim()
        : `${stages.length}-stage custom tour`,
    ...(typeof tour.badgeEmoji === 'string' && tour.badgeEmoji.trim()
      ? { badgeEmoji: tour.badgeEmoji.trim() }
      : {}),
    uciCategory: resolveUciRaceCategory({
      uciCategory: tour.uciCategory,
      id: tour.id,
      name: tour.name,
      stageCount: stages.length,
    }),
    stages,
  };
}

export function serializeStageRaceToJson(tour: StageRaceDefinition): string {
  const prepared = prepareStageRaceForExport(tour);
  const envelope: PortableStageRaceEnvelope = {
    schemaVersion: VELOPIXEL_JSON_SCHEMA_VERSION,
    kind: 'velopixel-stage-race',
    exportedAt: new Date().toISOString(),
    tour: prepared,
  };
  return JSON.stringify(envelope, null, 2);
}

/**
 * Parses and validates a StageRaceDefinition from a JSON string.
 * Accepts:
 * 1. A `PortableStageRaceEnvelope` (`{ kind: 'velopixel-stage-race', tour }`)
 * 2. A raw `StageRaceDefinition` (`{ id, name, stages }`)
 * 3. A single `PortableCourseRouteEnvelope` or `CourseRoute` (wraps it into a 1-stage tour so a route JSON can also be imported into the Stage Race Editor!)
 */
export function parseStageRaceFromJson(
  jsonText: string,
  options?: { fallbackName?: string }
): StageRaceDefinition {
  let parsed: any;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid JSON file. Could not parse JSON syntax.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid stage race JSON: expected a JSON object.');
  }

  let candidateTour: any = null;
  if (parsed.kind === 'velopixel-stage-race' && parsed.tour) {
    candidateTour = parsed.tour;
  } else if (Array.isArray(parsed.stages)) {
    candidateTour = parsed;
  } else if (parsed.tour && Array.isArray(parsed.tour.stages)) {
    candidateTour = parsed.tour;
  } else if (
    isExternalEditorJson(parsed) ||
    (parsed.kind === 'velopixel-course-route' && isLikelyCourseRouteObject(parsed.route)) ||
    isLikelyCourseRouteObject(parsed)
  ) {
    const rawSingleRoute = isExternalEditorJson(parsed)
      ? convertExternalJsonToCourseRoute(parsed, options)
      : parsed.kind === 'velopixel-course-route'
      ? parsed.route
      : parsed;
    const singleRoute = prepareFullCourseRouteForExport(rawSingleRoute);
    return prepareStageRaceForExport({
      id: `imported-tour-${Date.now()}`,
      name: singleRoute.raceSeriesName || singleRoute.name,
      description: singleRoute.description || `Imported from ${singleRoute.name}`,
      stages: [
        {
          id: `stage-1-${Date.now()}`,
          stageNumber: 1,
          name: `Stage 1 · ${singleRoute.name}`,
          route: singleRoute,
        },
      ],
    });
  }

  if (!candidateTour || !Array.isArray(candidateTour.stages) || candidateTour.stages.length === 0) {
    throw new Error(
      'JSON does not contain a valid VeloPixel stage race (missing stages array).'
    );
  }

  const normalized = prepareStageRaceForExport(candidateTour);
  const validStageCount = normalized.stages.filter(
    (s) => s.route !== null || Boolean(s.gpxUrl)
  ).length;
  if (validStageCount === 0) {
    throw new Error(
      'Stage race JSON has no stages with embedded route data or GPX URLs.'
    );
  }

  return normalized;
}
