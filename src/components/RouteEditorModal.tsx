/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  CourseRoute,
  CourseSector,
  FinishPointsType,
  KomCategory,
  RoadsideTextureId,
  RouteTheme,
  SceneryPresetId,
} from '../game/types.ts';
import {
  FINISH_SPRINT_POINTS,
  KOM_CATEGORY_LABELS,
  KOM_POINTS_BY_CATEGORY,
  inferDefaultFinishPoints,
  resolveStageFinishPoints,
} from '../game/stageRace.ts';
import { DEFAULT_GPX_ROUTES } from '../game/defaultGpxRoutes.ts';
import {
  parseGpx,
  precomputeGpxTrackPoints,
  smoothElevationProfile,
  segmentProfileIntoSectors,
  detectGpxLoop,
  buildMultiLapRoute,
  MAX_GPX_LAPS,
  GpxParsedTrack,
} from '../game/gpxParser.ts';
import { SAMPLE_GPX_ROUTES } from '../game/sampleGpx.ts';
import {
  GithubGpxEntry,
  fetchGithubGpxLibrary,
  fetchGithubGpxXml,
} from '../game/githubGpxLibrary.ts';
import {
  buildCustomizedRoute,
  cloneRouteAsEditableCopy,
  resolveDominantTheme,
} from '../game/savedRoutes.ts';
import {
  buildRouteJsonFilename,
  parseCourseRouteFromJson,
  serializeCourseRouteToJson,
  triggerJsonFileDownload,
} from '../game/courseJsonPortable.ts';
import { generateElevationProfile } from '../game/track.ts';
import { buildProfileGradientStops } from '../game/gradientColors.ts';
import { ROAD_SURFACE_STRIP_STYLE } from '../game/courseProfileGeometry.ts';
import {
  analyzeRouteNutrition,
  formatDurationMinutes,
  normalizeFeedStationsKm,
} from '../game/nutrition.ts';
import {
  GpxContextHint,
  RouteLocationMetadata,
  applyLocationMetadataToRoute,
  extractGpxFallbackLocations,
  formatStandardRaceRouteName,
  formatStartFinishSummary,
  formatSummitFinishHighlight,
  resolveOsmRouteLocations,
} from '../game/gpxLocation.ts';
import { triggerBackgroundFarTerrainSampling } from '../game/farTerrainSampler.ts';
import {
  FAR_LAYER_OPTIONS,
  GpxTerrainStats,
  MID_LAYER_OPTIONS,
  ROADSIDE_TEXTURE_OPTIONS,
  SCENERY_PRESET_LIST,
  SceneryGeoData,
  computeGpxTerrainStats,
  getSceneryPreset,
  normalizeSceneryPresetId,
  selectDefaultScenery,
} from '../game/scenerySelector.ts';

function routeToLocationMeta(route: CourseRoute): RouteLocationMetadata | null {
  if (
    !route.startLocation &&
    !route.finishLocation &&
    !route.isSummitFinish &&
    !route.raceClassification
  ) {
    return null;
  }
  return {
    startLocation: route.startLocation || 'Start',
    finishLocation: route.finishLocation || 'Finish',
    ...(route.finishFeature ? { finishFeature: route.finishFeature } : {}),
    ...(route.finishElevationM !== undefined ? { finishElevationM: route.finishElevationM } : {}),
    isSummitFinish: Boolean(route.isSummitFinish),
    raceClassification:
      route.raceClassification || (route.stageNumber ? 'stage-race' : 'classic'),
    ...(route.stageNumber !== undefined ? { stageNumber: route.stageNumber } : {}),
    ...(route.raceSeriesName ? { raceSeriesName: route.raceSeriesName } : {}),
    source: 'gpx-fallback',
  };
}

const PRESET_LAND_COLORS: Record<
  SceneryPresetId,
  { shortLabel: string; landColor: string; accentHex: string }
> = {
  alpine: { shortLabel: 'Alpine', landColor: '#e2e8f0', accentHex: '#38bdf8' },
  'northern-classics': {
    shortLabel: 'N. Classics',
    landColor: '#78716c',
    accentHex: '#94a3b8',
  },
  'french-countryside': {
    shortLabel: 'French Country',
    landColor: '#4ade80',
    accentHex: '#eab308',
  },
  tuscany: { shortLabel: 'Tuscany', landColor: '#d97706', accentHex: '#fb923c' },
  mediterranean: { shortLabel: 'Mediterranean', landColor: '#0ea5e9', accentHex: '#22d3ee' },
  arid: { shortLabel: 'Arid', landColor: '#c6985e', accentHex: '#d97706' },
  desert: { shortLabel: 'Desert', landColor: '#d89854', accentHex: '#ea580c' },
  'east-asia': { shortLabel: 'East Asia', landColor: '#7b8b45', accentHex: '#0ea5e9' },
  nordic: { shortLabel: 'Nordic', landColor: '#56521b', accentHex: '#38bdf8' },
  city: { shortLabel: 'City Circuit', landColor: '#64748b', accentHex: '#00E5FF' },
  'alpine-foothills': {
    shortLabel: 'Alpine Foothills',
    landColor: '#2f6707',
    accentHex: '#38bdf8',
  },
  'front-range': { shortLabel: 'Front Range', landColor: '#b68850', accentHex: '#f59e0b' },
  ardennes: { shortLabel: 'Ardennes', landColor: '#15803d', accentHex: '#4ade80' },
};

export const THEME_OPTIONS: Array<{
  id: SceneryPresetId;
  label: string;
  shortLabel: string;
  description: string;
  skyFrom: string;
  skyTo: string;
  landColor: string;
  accentHex: string;
  farLayer: string;
  midLayer: string;
  roadsideTexture: RoadsideTextureId;
}> = SCENERY_PRESET_LIST.map((preset) => {
  const visual = PRESET_LAND_COLORS[preset.id];
  return {
    id: preset.id,
    label: preset.label,
    shortLabel: visual.shortLabel,
    description: preset.description,
    skyFrom: preset.skyTopColor,
    skyTo: preset.skyBottomColor,
    landColor: visual.landColor,
    accentHex: visual.accentHex,
    farLayer: preset.farLayer,
    midLayer: preset.midLayer,
    roadsideTexture: preset.roadsideTexture,
  };
});

export const SURFACE_OPTIONS: Array<{
  id: 'tarmac' | 'cobbles' | 'sterrato';
  label: string;
  crrLabel: string;
  description: string;
  stripColor: string;
}> = [
  {
    id: 'tarmac',
    label: ROAD_SURFACE_STRIP_STYLE.tarmac.label,
    crrLabel: 'Crr 0.0045',
    description: 'Fast smooth paved asphalt road',
    stripColor: ROAD_SURFACE_STRIP_STYLE.tarmac.stripColor,
  },
  {
    id: 'cobbles',
    label: ROAD_SURFACE_STRIP_STYLE.cobbles.label,
    crrLabel: 'Crr 0.0095',
    description: 'Heavy granite cobblestones with high rolling drag',
    stripColor: ROAD_SURFACE_STRIP_STYLE.cobbles.stripColor,
  },
  {
    id: 'sterrato',
    label: ROAD_SURFACE_STRIP_STYLE.sterrato.label,
    crrLabel: 'Crr 0.0070',
    description: 'White Tuscan unpaved gravel with moderate drag',
    stripColor: ROAD_SURFACE_STRIP_STYLE.sterrato.stripColor,
  },
];

function getThemeMeta(theme?: RouteTheme) {
  const normalized = normalizeSceneryPresetId(theme);
  return THEME_OPTIONS.find((t) => t.id === normalized) || THEME_OPTIONS[0];
}

function getSurfaceMeta(roadType?: 'tarmac' | 'cobbles' | 'sterrato') {
  return SURFACE_OPTIONS.find((s) => s.id === roadType) || SURFACE_OPTIONS[0];
}

interface RouteEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  routeToEdit: CourseRoute | null;
  savedRoutes: CourseRoute[];
  onSaveToLibrary: (route: CourseRoute) => { savedRoute: CourseRoute; error?: string };
  onApplyAndRace: (route: CourseRoute, shouldSaveToLibrary?: boolean) => void;
}

type SourceTab = 'github' | 'upload' | 'existing';
type ViewMode = 'source' | 'customize';

export const RouteEditorModal: React.FC<RouteEditorModalProps> = ({
  isOpen,
  onClose,
  routeToEdit,
  savedRoutes,
  onSaveToLibrary,
  onApplyAndRace,
}) => {
  // Primary mode: selecting a GPX source OR customizing segments of a loaded GPX route
  const [viewMode, setViewMode] = useState<ViewMode>('source');
  const [sourceTab, setSourceTab] = useState<SourceTab>('github');

  // GitHub Pro Bike Races state
  const [ghEntries, setGhEntries] = useState<GithubGpxEntry[]>([]);
  const [ghFolders, setGhFolders] = useState<string[]>([]);
  const [ghSelectedFolder, setGhSelectedFolder] = useState<string>('ALL');
  const [ghSearch, setGhSearch] = useState<string>('');
  const [ghLoading, setGhLoading] = useState<boolean>(false);
  const [ghFromCache, setGhFromCache] = useState<boolean>(false);
  const [ghFetchedAt, setGhFetchedAt] = useState<number | null>(null);
  const [ghError, setGhError] = useState<string | null>(null);
  const [downloadingPath, setDownloadingPath] = useState<string | null>(null);

  // Local GPX / JSON upload / paste state
  const [isDraggingGpx, setIsDraggingGpx] = useState<boolean>(false);
  const [showPasteModal, setShowPasteModal] = useState<boolean>(false);
  const [rawPastedXml, setRawPastedXml] = useState<string>('');
  const [gpxError, setGpxError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);

  // Raw parsed GPX state (populated when loading fresh GPX XML from GitHub / upload / sample)
  const [gpxParsed, setGpxParsed] = useState<GpxParsedTrack | null>(null);
  const [gpxSmoothingWindow, setGpxSmoothingWindow] = useState<number>(250);
  const [gpxGranularity, setGpxGranularity] = useState<'fewer' | 'balanced' | 'detailed'>('balanced');

  // Working Route & Segment Styling State
  const [workingRoute, setWorkingRoute] = useState<CourseRoute | null>(null);
  const [stageTitle, setStageTitle] = useState<string>('');
  const [workingSectors, setWorkingSectors] = useState<CourseSector[]>([]);
  const [selectedSectorIndex, setSelectedSectorIndex] = useState<number>(0);
  const [editingSavedId, setEditingSavedId] = useState<string | null>(null);
  const [sourceOrigin, setSourceOrigin] = useState<CourseRoute['sourceOrigin']>('github');
  const [hoveredKm, setHoveredKm] = useState<number | null>(null);
  const [feedStationsKm, setFeedStationsKm] = useState<number[]>([]);
  const [manualFeedKmInput, setManualFeedKmInput] = useState<string>('');
  const [profileClickMode, setProfileClickMode] = useState<'segment' | 'feed'>('segment');
  const [finishPointsType, setFinishPointsType] = useState<FinishPointsType | undefined>(undefined);
  const [finishKomCategory, setFinishKomCategory] = useState<KomCategory | undefined>(undefined);
  const [farLayerOverride, setFarLayerOverride] = useState<string>('');
  const [midLayerOverride, setMidLayerOverride] = useState<string>('');
  const [roadsideTextureOverride, setRoadsideTextureOverride] = useState<RoadsideTextureId | ''>('');

  // GPX Location, Summit Finish & Auto-Naming State
  const [locationMeta, setLocationMeta] = useState<RouteLocationMetadata | null>(null);
  const [osmResolving, setOsmResolving] = useState<boolean>(false);
  const userEditedTitleRef = useRef<boolean>(false);
  const userEditedSceneryRef = useRef<boolean>(false);
  const autoSelectedThemeRef = useRef<RouteTheme | null>(null);
  const lastContextHintRef = useRef<GpxContextHint | undefined>(undefined);
  const osmLookupSeqRef = useRef<number>(0);

  // Save feedback
  const [saveNotice, setSaveNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const loadGithubIndex = useCallback(async (forceRefresh = false) => {
    setGhLoading(true);
    setGhError(null);
    try {
      const result = await fetchGithubGpxLibrary(forceRefresh);
      setGhEntries(result.entries);
      setGhFolders(result.folders);
      setGhFromCache(result.fromCache);
      setGhFetchedAt(result.fetchedAt);
    } catch (err: any) {
      setGhError(err?.message || 'Failed to load GitHub Pro Bike Races library.');
    } finally {
      setGhLoading(false);
    }
  }, []);

  // Hydrate modal cleanly every time it opens
  useEffect(() => {
    if (!isOpen) return;
    setSaveNotice(null);
    setGpxError(null);
    setDownloadingPath(null);
    setHoveredKm(null);

    if (routeToEdit) {
      const isSaved = Boolean(routeToEdit.isCustom);
      const hydrated = isSaved
        ? routeToEdit
        : cloneRouteAsEditableCopy(routeToEdit, '(Custom)');
      osmLookupSeqRef.current += 1;
      userEditedTitleRef.current = true;
      userEditedSceneryRef.current = true;
      autoSelectedThemeRef.current = null;
      lastContextHintRef.current = undefined;
      setOsmResolving(false);
      setLocationMeta(routeToLocationMeta(hydrated));
      setWorkingRoute(hydrated);
      setStageTitle(hydrated.name);
      setWorkingSectors(
        hydrated.sectors.map((s) => ({
          ...s,
          roadType: s.roadType || 'tarmac',
          theme: s.theme || hydrated.theme || 'classic',
        }))
      );
      setEditingSavedId(isSaved ? hydrated.id : null);
      setSourceOrigin(isSaved ? hydrated.sourceOrigin || 'saved' : 'preset');
      setFeedStationsKm(
        Array.isArray(hydrated.feedStationsKm) ? [...hydrated.feedStationsKm] : []
      );
      setManualFeedKmInput('');
      setProfileClickMode('segment');
      setFinishPointsType(hydrated.finishPointsType);
      setFinishKomCategory(hydrated.finishKomCategory);
      setFarLayerOverride(hydrated.farLayerOverride || '');
      setMidLayerOverride(hydrated.midLayerOverride || '');
      setRoadsideTextureOverride(hydrated.roadsideTextureOverride || '');
      setGpxParsed(null);
      setSelectedSectorIndex(0);
      setViewMode('customize');
    } else {
      osmLookupSeqRef.current += 1;
      userEditedTitleRef.current = false;
      userEditedSceneryRef.current = false;
      autoSelectedThemeRef.current = null;
      lastContextHintRef.current = undefined;
      setOsmResolving(false);
      setLocationMeta(null);
      setWorkingRoute(null);
      setStageTitle('');
      setWorkingSectors([]);
      setFeedStationsKm([]);
      setManualFeedKmInput('');
      setProfileClickMode('segment');
      setFinishPointsType(undefined);
      setFinishKomCategory(undefined);
      setFarLayerOverride('');
      setMidLayerOverride('');
      setRoadsideTextureOverride('');
      setEditingSavedId(null);
      setGpxParsed(null);
      setSelectedSectorIndex(0);
      setViewMode('source');
      setSourceTab('github');
    }
  }, [isOpen, routeToEdit]);

  // Fetch GitHub library index when modal opens cleanly
  useEffect(() => {
    if (isOpen && ghEntries.length === 0 && !ghLoading) {
      loadGithubIndex(false);
    }
  }, [isOpen, ghEntries.length, ghLoading, loadGithubIndex]);

  // Filtered GitHub catalog entries
  const filteredGhEntries = useMemo(() => {
    const q = ghSearch.trim().toLowerCase();
    return ghEntries.filter((entry) => {
      if (ghSelectedFolder !== 'ALL' && entry.folder !== ghSelectedFolder) return false;
      if (q) {
        const hay = `${entry.name} ${entry.folder}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [ghEntries, ghSelectedFolder, ghSearch]);

  // Helper: convert parsed GPX track into editable CourseRoute + sectors
  const buildFromParsedGpx = useCallback(
    (
      parsed: GpxParsedTrack,
      smoothingWindow: number,
      granularity: 'fewer' | 'balanced' | 'detailed',
      origin: CourseRoute['sourceOrigin'],
      preserveTitle?: string,
      contextHint?: GpxContextHint,
      presetMetaOverride?: Partial<RouteLocationMetadata>,
      preferredTheme?: RouteTheme
    ): { meta: RouteLocationMetadata; gpxStats: GpxTerrainStats } => {
      const smoothed = smoothElevationProfile(parsed.points, smoothingWindow, 30);

      const totalKm = Math.round(parsed.totalDistanceKm * 100) / 100;
      let totalAscent = 0;
      for (let i = 1; i < smoothed.length; i++) {
        const diff = smoothed[i].smoothedElevationM - smoothed[i - 1].smoothedElevationM;
        if (diff > 0) totalAscent += diff;
      }

      const gpxStats = computeGpxTerrainStats(parsed, totalAscent);
      const initialTheme: RouteTheme =
        preferredTheme || selectDefaultScenery(null, gpxStats).theme;

      const detectedSectors = segmentProfileIntoSectors(
        smoothed,
        {
          smoothingWindowMeters: smoothingWindow,
          granularity,
          preferredTheme: initialTheme,
        },
        parsed.waypoints || []
      );

      const maxGrad = detectedSectors.reduce(
        (acc, s) => Math.max(acc, Math.abs(s.maxGradient || s.avgGradient)),
        0
      );
      const defaultTheme = detectedSectors[0]?.theme || initialTheme;

      const baseMeta = extractGpxFallbackLocations(parsed, detectedSectors, contextHint);
      const resolvedMeta: RouteLocationMetadata = presetMetaOverride
        ? {
            ...baseMeta,
            ...presetMetaOverride,
            startLocation: presetMetaOverride.startLocation || baseMeta.startLocation,
            finishLocation: presetMetaOverride.finishLocation || baseMeta.finishLocation,
            isSummitFinish:
              presetMetaOverride.isSummitFinish !== undefined
                ? presetMetaOverride.isSummitFinish
                : baseMeta.isSummitFinish,
            raceClassification:
              presetMetaOverride.raceClassification || baseMeta.raceClassification,
          }
        : baseMeta;

      const autoFormattedTitle = formatStandardRaceRouteName({
        raceClassification: resolvedMeta.raceClassification,
        stageNumber: resolvedMeta.stageNumber,
        raceSeriesName: resolvedMeta.raceSeriesName,
        startLocation: resolvedMeta.startLocation,
        finishLocation: resolvedMeta.finishLocation,
      });
      const title = preserveTitle?.trim() || autoFormattedTitle || parsed.name;

      const baseBuilt: CourseRoute = {
        id: `custom-gpx-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        name: title,
        description: parsed.description,
        totalDistanceKm: totalKm,
        totalAscentMeters: Math.round(totalAscent || parsed.rawAscentMeters),
        maxGradient: Math.round(maxGrad * 1000) / 1000,
        sectors: detectedSectors,
        isCustom: true,
        sourceOrigin: origin,
        theme: defaultTheme,
        ...(parsed.startCoord ? { startCoord: parsed.startCoord } : {}),
        ...(parsed.finishCoord ? { finishCoord: parsed.finishCoord } : {}),
        ...(parsed.isLoop
          ? {
              isLoop: true,
              loopGapMeters: parsed.loopGapMeters,
              lapCount: 1,
              singleLapDistanceKm: totalKm,
            }
          : {}),
        ...(parsed.geoPoints && parsed.geoPoints.length >= 2 ? { geoPoints: parsed.geoPoints } : {}),
        gpxTrackPoints: precomputeGpxTrackPoints(parsed.points),
        gpxProfile: {
          smoothingWindowMeters: smoothingWindow,
          sampleStepMeters: 30,
          points: smoothed.map((p) => ({
            distanceKm: p.distanceKm,
            rawElevationM: p.rawElevationM,
            smoothedElevationM: p.smoothedElevationM,
            gradient: p.gradient,
          })),
        },
      };

      const built = applyLocationMetadataToRoute(baseBuilt, resolvedMeta, {
        updateName: !preserveTitle?.trim(),
      });

      // Trigger non-blocking far-terrain prefetch & IndexedDB caching for imported GPX routes
      triggerBackgroundFarTerrainSampling(
        { course: built },
        {
          onResolved: (profile) => {
            setWorkingRoute((prevRoute) =>
              prevRoute && prevRoute.id === built.id
                ? { ...prevRoute, farTerrain: profile }
                : prevRoute
            );
          },
        }
      );

      setLocationMeta(resolvedMeta);
      setWorkingRoute(built);
      setStageTitle(built.name);
      setWorkingSectors(detectedSectors);
      setFeedStationsKm([]);
      setManualFeedKmInput('');
      setProfileClickMode('segment');
      setFinishPointsType(undefined);
      setFinishKomCategory(undefined);
      setFarLayerOverride('');
      setMidLayerOverride('');
      setRoadsideTextureOverride('');
      setSelectedSectorIndex(0);
      setEditingSavedId(null);
      setSourceOrigin(origin);
      setSaveNotice(null);
      setViewMode('customize');
      return { meta: resolvedMeta, gpxStats };
    },
    []
  );

  // Re-segment raw GPX track when smoothing or granularity changes
  const handleReSegmentGpx = (
    nextSmoothing: number,
    nextGranularity: 'fewer' | 'balanced' | 'detailed'
  ) => {
    setGpxSmoothingWindow(nextSmoothing);
    setGpxGranularity(nextGranularity);
    if (gpxParsed) {
      const preservedTheme = resolveDominantTheme(
        workingSectors,
        autoSelectedThemeRef.current || workingRoute?.theme || 'classic'
      );
      buildFromParsedGpx(
        gpxParsed,
        nextSmoothing,
        nextGranularity,
        sourceOrigin,
        stageTitle,
        lastContextHintRef.current,
        locationMeta || undefined,
        preservedTheme
      );
    }
  };

  // Apply location + elevation auto-selected scenery unless the user already overrode it manually
  const applyAutoSelectedScenery = useCallback(
    (geoData: SceneryGeoData, gpxStats: GpxTerrainStats) => {
      const selection = selectDefaultScenery(geoData, gpxStats);
      console.log(selection.logMessage);
      autoSelectedThemeRef.current = selection.theme;

      if (userEditedSceneryRef.current) {
        return;
      }

      setWorkingSectors((prev) => prev.map((s) => ({ ...s, theme: selection.theme })));
      setWorkingRoute((prevRoute) =>
        prevRoute
          ? {
              ...prevRoute,
              theme: selection.theme,
              sectors: prevRoute.sectors.map((s) => ({ ...s, theme: selection.theme })),
            }
          : prevRoute
      );
    },
    []
  );

  // Process raw GPX XML string
  const processGpxString = (
    xmlString: string,
    origin: CourseRoute['sourceOrigin'],
    fallbackTitle?: string,
    contextHint?: GpxContextHint,
    presetMetaOverride?: Partial<RouteLocationMetadata>
  ) => {
    try {
      setGpxError(null);
      const parsed = parseGpx(xmlString);
      if (fallbackTitle && (!parsed.name || parsed.name === 'Imported GPX Route')) {
        parsed.name = fallbackTitle;
      }
      userEditedTitleRef.current = false;
      userEditedSceneryRef.current = false;
      autoSelectedThemeRef.current = null;
      lastContextHintRef.current = contextHint;
      osmLookupSeqRef.current += 1;
      const lookupSeq = osmLookupSeqRef.current;

      setGpxParsed(parsed);
      setGpxSmoothingWindow(250);
      setGpxGranularity('balanced');
      const { meta: fallbackMeta, gpxStats } = buildFromParsedGpx(
        parsed,
        250,
        'balanced',
        origin,
        undefined,
        contextHint,
        presetMetaOverride
      );

      if (parsed.startCoord && parsed.finishCoord && !presetMetaOverride) {
        setOsmResolving(true);
        let scenerySelectedForLookup = false;
        const selectSceneryOnce = (geo: SceneryGeoData) => {
          if (scenerySelectedForLookup || osmLookupSeqRef.current !== lookupSeq) return;
          scenerySelectedForLookup = true;
          applyAutoSelectedScenery(geo, gpxStats);
        };

        void resolveOsmRouteLocations({
          startCoord: parsed.startCoord,
          finishCoord: parsed.finishCoord,
          trackPoints: parsed.points,
          totalDistanceMeters: parsed.totalDistanceKm * 1000,
          fallback: fallbackMeta,
          onStartGeoResolved: (startGeo) => {
            if (startGeo.countryCode || startGeo.region) {
              selectSceneryOnce({
                countryCode: startGeo.countryCode,
                region: startGeo.region,
                county: startGeo.county,
                lat: parsed.startCoord?.lat,
                lon: parsed.startCoord?.lon,
              });
            }
          },
        })
          .then((osmMeta) => {
            if (osmLookupSeqRef.current !== lookupSeq) return;
            setOsmResolving(false);
            setLocationMeta((prev) => {
              const merged: RouteLocationMetadata = {
                ...osmMeta,
                raceClassification: prev?.raceClassification || osmMeta.raceClassification,
                stageNumber:
                  prev?.raceClassification === 'stage-race'
                    ? prev.stageNumber || osmMeta.stageNumber || 1
                    : prev?.stageNumber ?? osmMeta.stageNumber,
                raceSeriesName: prev?.raceSeriesName ?? osmMeta.raceSeriesName,
              };
              const shouldAutoUpdateName = !userEditedTitleRef.current;
              setWorkingRoute((prevRoute) =>
                prevRoute
                  ? applyLocationMetadataToRoute(prevRoute, merged, {
                      updateName: shouldAutoUpdateName,
                    })
                  : prevRoute
              );
              if (shouldAutoUpdateName) {
                setStageTitle(
                  formatStandardRaceRouteName({
                    raceClassification: merged.raceClassification,
                    stageNumber: merged.stageNumber,
                    raceSeriesName: merged.raceSeriesName,
                    startLocation: merged.startLocation,
                    finishLocation: merged.finishLocation,
                  })
                );
              }
              return merged;
            });

            selectSceneryOnce({
              countryCode: osmMeta.startCountryCode,
              region: osmMeta.startRegion,
              county: osmMeta.startCounty,
              lat: parsed.startCoord?.lat,
              lon: parsed.startCoord?.lon,
            });
          })
          .catch(() => {
            if (osmLookupSeqRef.current === lookupSeq) {
              setOsmResolving(false);
              selectSceneryOnce({
                lat: parsed.startCoord?.lat,
                lon: parsed.startCoord?.lon,
              });
            }
          });
      } else {
        setOsmResolving(false);
        applyAutoSelectedScenery(
          {
            countryCode: fallbackMeta.startCountryCode,
            region: fallbackMeta.startRegion,
            county: fallbackMeta.startCounty,
            lat: parsed.startCoord?.lat,
            lon: parsed.startCoord?.lon,
          },
          gpxStats
        );
      }
    } catch (err: any) {
      setOsmResolving(false);
      setGpxError(err?.message || 'Failed to parse GPX file. Verify it is valid GPX XML.');
    }
  };

  const handleSelectGithubEntry = async (entry: GithubGpxEntry) => {
    setDownloadingPath(entry.path);
    setGhError(null);
    setGpxError(null);
    try {
      const xml = await fetchGithubGpxXml(entry);
      processGpxString(xml, 'github', entry.name, {
        fileName: entry.name,
        folder: entry.folder,
        gpxUrl: entry.rawUrl,
      });
    } catch (err: any) {
      setGhError(err?.message || `Failed to download ${entry.name}.`);
    } finally {
      setDownloadingPath(null);
    }
  };

  const processJsonRouteString = (jsonContent: string) => {
    try {
      setGpxError(null);
      setGhError(null);
      const imported = parseCourseRouteFromJson(jsonContent);
      handleSelectExistingRoute(imported);
      setSaveNotice({
        type: 'success',
        text: `Imported "${imported.name}" from JSON (${imported.totalDistanceKm} km · ${imported.sectors.length} segments)`,
      });
    } catch (err: any) {
      setGpxError(err?.message || 'Failed to parse route JSON file.');
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const isJsonFile = /\.json$/i.test(file.name);
    const cleanName = file.name.replace(/\.(gpx|json)$/i, '');
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      if (!content) return;
      if (isJsonFile || content.trim().startsWith('{')) {
        processJsonRouteString(content);
      } else {
        processGpxString(content, 'upload', cleanName, { fileName: file.name });
      }
    };
    reader.onerror = () => setGpxError('Failed to read file from disk.');
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingGpx(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    const isJsonFile = /\.json$/i.test(file.name);
    const cleanName = file.name.replace(/\.(gpx|json)$/i, '');
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      if (!content) return;
      if (isJsonFile || content.trim().startsWith('{')) {
        processJsonRouteString(content);
      } else {
        processGpxString(content, 'upload', cleanName, { fileName: file.name });
      }
    };
    reader.onerror = () => setGpxError('Failed to read dropped file.');
    reader.readAsText(file);
  };

  const handleExportRouteJson = (targetRoute?: CourseRoute | null) => {
    const routeToExport = targetRoute || livePreviewRoute || workingRoute;
    if (!routeToExport) return;
    const cleanedTitle = (targetRoute ? targetRoute.name : stageTitle.trim()) || routeToExport.name;
    const finalRoute: CourseRoute = {
      ...routeToExport,
      name: cleanedTitle,
    };
    const jsonText = serializeCourseRouteToJson(finalRoute);
    const filename = buildRouteJsonFilename(finalRoute.name);
    triggerJsonFileDownload(jsonText, filename);
    setSaveNotice({
      type: 'success',
      text: `Exported "${finalRoute.name}" as ${filename}`,
    });
  };

  const handleSelectExistingRoute = (route: CourseRoute) => {
    const isSaved = Boolean(route.isCustom);
    const hydrated = isSaved ? route : cloneRouteAsEditableCopy(route, '(Custom)');
    osmLookupSeqRef.current += 1;
    userEditedTitleRef.current = true;
    userEditedSceneryRef.current = true;
    autoSelectedThemeRef.current = null;
    lastContextHintRef.current = undefined;
    setOsmResolving(false);
    setLocationMeta(routeToLocationMeta(hydrated));
    setWorkingRoute(hydrated);
    setStageTitle(hydrated.name);
    setWorkingSectors(
      hydrated.sectors.map((s) => ({
        ...s,
        roadType: s.roadType || 'tarmac',
        theme: s.theme || hydrated.theme || 'classic',
      }))
    );
    setEditingSavedId(isSaved ? hydrated.id : null);
    setSourceOrigin(isSaved ? hydrated.sourceOrigin || 'saved' : 'preset');
    setFeedStationsKm(
      Array.isArray(hydrated.feedStationsKm) ? [...hydrated.feedStationsKm] : []
    );
    setManualFeedKmInput('');
    setProfileClickMode('segment');
    setFinishPointsType(hydrated.finishPointsType);
    setFinishKomCategory(hydrated.finishKomCategory);
    setFarLayerOverride(hydrated.farLayerOverride || '');
    setMidLayerOverride(hydrated.midLayerOverride || '');
    setRoadsideTextureOverride(hydrated.roadsideTextureOverride || '');
    setGpxParsed(null);
    setSelectedSectorIndex(0);
    setSaveNotice(null);
    setViewMode('customize');
  };

  // Sector editing helpers
  const activeSectorIndex = Math.max(
    0,
    Math.min(selectedSectorIndex, Math.max(0, workingSectors.length - 1))
  );
  const currentSector = workingSectors[activeSectorIndex];

  const handleUpdateSector = (index: number, patch: Partial<CourseSector>) => {
    if (patch.theme !== undefined) {
      userEditedSceneryRef.current = true;
    }
    setWorkingSectors((prev) => {
      const next = [...prev];
      if (!next[index]) return prev;
      next[index] = { ...next[index], ...patch };
      return next;
    });
    setSaveNotice(null);
  };

  const handleApplySurfaceToAll = (roadType: 'tarmac' | 'cobbles' | 'sterrato') => {
    setWorkingSectors((prev) => prev.map((s) => ({ ...s, roadType })));
    setSaveNotice(null);
  };

  const handleApplyThemeToAll = (theme: RouteTheme) => {
    userEditedSceneryRef.current = true;
    setWorkingSectors((prev) => prev.map((s) => ({ ...s, theme })));
    setSaveNotice(null);
  };

  const handleCopyFromPrevious = () => {
    if (activeSectorIndex <= 0) return;
    const prevSec = workingSectors[activeSectorIndex - 1];
    if (!prevSec) return;
    handleUpdateSector(activeSectorIndex, {
      roadType: prevSec.roadType || 'tarmac',
      theme: prevSec.theme || 'classic',
    });
  };

  // Live SVG profile preview using the preserved GPX elevation curve
  const livePreviewRoute: CourseRoute | null = useMemo(() => {
    if (!workingRoute) return null;
    return buildCustomizedRoute(workingRoute, {
      id: editingSavedId || workingRoute.id,
      name: stageTitle || workingRoute.name,
      sectors: workingSectors,
      feedStationsKm,
      sourceOrigin,
      finishPointsType,
      finishKomCategory: finishPointsType === 'kom' ? finishKomCategory : undefined,
      farLayerOverride: farLayerOverride || undefined,
      midLayerOverride: midLayerOverride || undefined,
      roadsideTextureOverride: roadsideTextureOverride || undefined,
      ...(locationMeta
        ? {
            startLocation: locationMeta.startLocation,
            finishLocation: locationMeta.finishLocation,
            finishFeature: locationMeta.finishFeature,
            finishElevationM: locationMeta.finishElevationM,
            isSummitFinish: locationMeta.isSummitFinish,
            raceClassification: locationMeta.raceClassification,
            stageNumber: locationMeta.stageNumber,
            raceSeriesName: locationMeta.raceSeriesName,
          }
        : {}),
    });
  }, [
    workingRoute,
    editingSavedId,
    stageTitle,
    workingSectors,
    feedStationsKm,
    sourceOrigin,
    finishPointsType,
    finishKomCategory,
    farLayerOverride,
    midLayerOverride,
    roadsideTextureOverride,
    locationMeta,
  ]);

  const loopInfo = useMemo(
    () => detectGpxLoop(livePreviewRoute || workingRoute),
    [livePreviewRoute, workingRoute]
  );

  const handleChangeLapCount = (nextLaps: number) => {
    const source = livePreviewRoute || workingRoute;
    if (!source) return;
    const clamped = Math.max(1, Math.min(MAX_GPX_LAPS, Math.round(nextLaps)));
    const nextRoute = buildMultiLapRoute(source, clamped);
    setWorkingRoute(nextRoute);
    setWorkingSectors(nextRoute.sectors);
    setStageTitle(nextRoute.name);
    if (Array.isArray(nextRoute.feedStationsKm)) {
      setFeedStationsKm(nextRoute.feedStationsKm);
    }
    setSelectedSectorIndex((prev) => Math.min(prev, Math.max(0, nextRoute.sectors.length - 1)));
    setSaveNotice(null);
  };

  const routeNutrition = useMemo(() => {
    if (!livePreviewRoute) return null;
    return analyzeRouteNutrition(livePreviewRoute);
  }, [livePreviewRoute]);

  const handleAutoAddFeedStations = () => {
    if (!routeNutrition || !livePreviewRoute) return;
    setFeedStationsKm(
      normalizeFeedStationsKm(
        routeNutrition.recommendedFeedStationsKm,
        livePreviewRoute.totalDistanceKm
      )
    );
    setSaveNotice(null);
  };

  const handleAddFeedStationKm = (kmVal: number) => {
    if (!livePreviewRoute || !Number.isFinite(kmVal)) return;
    setFeedStationsKm((prev) =>
      normalizeFeedStationsKm([...prev, kmVal], livePreviewRoute.totalDistanceKm)
    );
    setSaveNotice(null);
  };

  const handleRemoveFeedStationKm = (kmToRemove: number) => {
    setFeedStationsKm((prev) => prev.filter((k) => Math.abs(k - kmToRemove) > 0.05));
    setSaveNotice(null);
  };

  const handleClearFeedStations = () => {
    setFeedStationsKm([]);
    setSaveNotice(null);
  };

  const profilePoints = useMemo(() => {
    if (!livePreviewRoute) return [];
    return generateElevationProfile(livePreviewRoute, 180);
  }, [livePreviewRoute]);

  const svgWidth = 740;
  const svgHeight = 124;
  const paddingX = 24;
  const paddingTop = 18;
  const paddingBottom = 22;

  const totalKm = livePreviewRoute?.totalDistanceKm || 1;
  const minEle = useMemo(() => {
    if (profilePoints.length === 0) return 0;
    return Math.floor(Math.min(...profilePoints.map((p) => p.elevationM)) / 25) * 25 - 15;
  }, [profilePoints]);

  const maxEle = useMemo(() => {
    if (profilePoints.length === 0) return 100;
    return Math.ceil(Math.max(...profilePoints.map((p) => p.elevationM)) / 25) * 25 + 25;
  }, [profilePoints]);

  const getSvgX = (km: number) => paddingX + (km / totalKm) * (svgWidth - paddingX * 2);
  const getSvgY = (eleM: number) => {
    const range = Math.max(25, maxEle - minEle);
    const frac = (eleM - minEle) / range;
    return svgHeight - paddingBottom - frac * (svgHeight - paddingTop - paddingBottom);
  };

  const linePath = useMemo(() => {
    if (profilePoints.length === 0) return '';
    return profilePoints
      .map(
        (p, i) =>
          `${i === 0 ? 'M' : 'L'} ${getSvgX(p.distanceKm).toFixed(1)} ${getSvgY(p.elevationM).toFixed(1)}`
      )
      .join(' ');
  }, [profilePoints, minEle, maxEle, totalKm]);

  const areaPath = useMemo(() => {
    if (!linePath) return '';
    const baseLine = svgHeight - paddingBottom;
    return `${linePath} L ${getSvgX(totalKm)} ${baseLine} L ${getSvgX(0)} ${baseLine} Z`;
  }, [linePath, totalKm]);

  const profileGradientStops = useMemo(
    () => buildProfileGradientStops(profilePoints, totalKm),
    [profilePoints, totalKm]
  );

  const rawGpxLinePath = useMemo(() => {
    if (!gpxParsed || !livePreviewRoute?.gpxProfile?.points?.length) return '';
    const pts = livePreviewRoute.gpxProfile.points;
    const stride = Math.max(1, Math.floor(pts.length / 180));
    const sampled = pts.filter((_, i) => i % stride === 0 || i === pts.length - 1);
    return sampled
      .map(
        (p, i) =>
          `${i === 0 ? 'M' : 'L'} ${getSvgX(p.distanceKm).toFixed(1)} ${getSvgY(p.rawElevationM).toFixed(1)}`
      )
      .join(' ');
  }, [gpxParsed, livePreviewRoute, minEle, maxEle, totalKm]);

  if (!isOpen) return null;

  const commitSave = (asNewCopy = false): CourseRoute | null => {
    if (!workingRoute) return null;
    const cleanedTitle = stageTitle.trim();
    if (!cleanedTitle) {
      setSaveNotice({ type: 'error', text: 'Enter a stage title before saving.' });
      return null;
    }

    const nextId =
      asNewCopy || !editingSavedId
        ? `custom-gpx-${Date.now()}-${Math.floor(Math.random() * 1000)}`
        : editingSavedId;

    const nextName =
      asNewCopy && cleanedTitle === workingRoute.name
        ? `${cleanedTitle} (Copy)`
        : cleanedTitle;

    const built = buildCustomizedRoute(workingRoute, {
      id: nextId,
      name: nextName,
      sectors: workingSectors,
      feedStationsKm,
      sourceOrigin,
      finishPointsType,
      finishKomCategory: finishPointsType === 'kom' ? finishKomCategory : undefined,
      farLayerOverride: farLayerOverride || undefined,
      midLayerOverride: midLayerOverride || undefined,
      roadsideTextureOverride: roadsideTextureOverride || undefined,
      ...(locationMeta
        ? {
            startLocation: locationMeta.startLocation,
            finishLocation: locationMeta.finishLocation,
            finishFeature: locationMeta.finishFeature,
            finishElevationM: locationMeta.finishElevationM,
            isSummitFinish: locationMeta.isSummitFinish,
            raceClassification: locationMeta.raceClassification,
            stageNumber: locationMeta.stageNumber,
            raceSeriesName: locationMeta.raceSeriesName,
          }
        : {}),
    });

    const result = onSaveToLibrary(built);
    if (result.error) {
      setSaveNotice({ type: 'error', text: result.error });
      return null;
    }

    setEditingSavedId(result.savedRoute.id);
    setWorkingRoute(result.savedRoute);
    setStageTitle(result.savedRoute.name);
    setSaveNotice({
      type: 'success',
      text: `Saved "${result.savedRoute.name}" to Saved Routes`,
    });
    return result.savedRoute;
  };

  const handleSaveAndRace = () => {
    const saved = commitSave(false);
    if (!saved) return;
    onApplyAndRace(saved, false);
    onClose();
  };

  const dominantTheme = resolveDominantTheme(workingSectors, 'classic');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#070B14]/85 p-2 sm:p-4 overflow-y-auto backdrop-blur-xs font-mono">
      <div className="pixel-box-navy text-slate-100 w-full max-w-5xl max-h-[94vh] flex flex-col shadow-2xl overflow-hidden">
        <div className="racing-stripe-bar flex-shrink-0" />
        {/* Modal Header */}
        <div className="bg-[#0B0F1A] px-4 py-2.5 border-b-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="text-xl shrink-0">🗺️</span>
            <div className="min-w-0">
              <h2 className="font-pixel text-[15px] text-[#FFD700] tracking-wider truncate">
                GPX ROUTE STUDIO
              </h2>
              <div className="text-xs text-[#00E5FF] truncate">
                Load real GPX stages, customize each segment&apos;s road surface &amp; scenery, and save to your library
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <input
              type="file"
              ref={jsonFileInputRef}
              onChange={handleFileUpload}
              accept=".json,application/json"
              className="hidden"
            />
            <button
              type="button"
              data-testid="route-editor-import-json-btn"
              onClick={() => jsonFileInputRef.current?.click()}
              title="Import a previously exported VeloPixel route (.json)"
              className="pixel-btn text-xs px-2.5 py-1.5 bg-[#243049] hover:bg-[#2F3E5E] text-emerald-300 border border-emerald-500/60 font-bold whitespace-nowrap cursor-pointer"
            >
              ↑ Import .JSON
            </button>
            {viewMode === 'customize' && (
              <button
                type="button"
                onClick={() => setViewMode('source')}
                className="pixel-btn text-xs px-2.5 py-1.5 bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] border border-[#3A4D73] font-bold whitespace-nowrap cursor-pointer"
              >
                ← Pick Another GPX
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Route Studio"
              className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold px-2.5 py-1 text-[13px] cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {viewMode === 'source' ? (
            <div className="space-y-4">
              {/* Source Switcher Tabs */}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-[#0B0F1A] p-1.5 border-2 border-[#2C3B59]">
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setSourceTab('github')}
                    className={`pixel-btn px-3 py-1.5 text-[13px] font-bold whitespace-nowrap cursor-pointer transition-colors ${
                      sourceTab === 'github'
                        ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824]'
                        : 'text-slate-300 hover:bg-[#1C263B] hover:text-[#00E5FF]'
                    }`}
                  >
                    Pro Bike Races (GitHub)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSourceTab('upload')}
                    className={`pixel-btn px-3 py-1.5 text-[13px] font-bold whitespace-nowrap cursor-pointer transition-colors ${
                      sourceTab === 'upload'
                        ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824]'
                        : 'text-slate-300 hover:bg-[#1C263B] hover:text-[#00E5FF]'
                    }`}
                  >
                    Upload or Paste GPX
                  </button>
                  <button
                    type="button"
                    onClick={() => setSourceTab('existing')}
                    className={`pixel-btn px-3 py-1.5 text-[13px] font-bold whitespace-nowrap cursor-pointer transition-colors ${
                      sourceTab === 'existing'
                        ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824]'
                        : 'text-slate-300 hover:bg-[#1C263B] hover:text-[#00E5FF]'
                    }`}
                  >
                    Saved &amp; Base Courses ({savedRoutes.length + DEFAULT_GPX_ROUTES.length})
                  </button>
                </div>

                {workingRoute && (
                  <button
                    type="button"
                    onClick={() => setViewMode('customize')}
                    className="pixel-btn px-3 py-1.5 text-[13px] font-bold bg-[#00E5FF] hover:bg-[#33ECFF] text-[#121824] whitespace-nowrap cursor-pointer"
                  >
                    Return to Editing Current Stage →
                  </button>
                )}
              </div>

              {/* Error Feedback */}
              {(ghError || gpxError) && (
                <div className="bg-[#E52521]/20 border-2 border-[#E52521]/70 p-2.5 text-[13px] text-rose-200 flex items-center justify-between gap-2">
                  <span>{ghError || gpxError}</span>
                  {ghError && (
                    <button
                      type="button"
                      onClick={() => loadGithubIndex(true)}
                      className="pixel-btn bg-[#E52521] hover:bg-[#ff3b37] text-white px-2.5 py-1 text-xs font-bold whitespace-nowrap cursor-pointer"
                    >
                      Retry Sync
                    </button>
                  )}
                </div>
              )}

              {/* TAB A: Live Pro Bike Races GitHub Library */}
              {sourceTab === 'github' && (
                <div className="space-y-3">
                  {/* Search + Sync Toolbar */}
                  <div className="bg-[#0B0F1A] border-2 border-[#2C3B59] p-3 space-y-2.5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <div className="font-pixel text-[13px] text-[#FFD700]">
                          PRO BIKE RACES · GITHUB REPOSITORY (MAIN)
                        </div>
                        <div className="text-xs text-slate-400 tabular-nums mt-0.5">
                          {ghLoading
                            ? 'Fetching repository tree from main...'
                            : `${ghEntries.length} GPX courses indexed · ${
                                ghFromCache ? 'Cached locally' : 'Synced live'
                              }${
                                ghFetchedAt
                                  ? ` · ${new Date(ghFetchedAt).toLocaleTimeString([], {
                                      hour: '2-digit',
                                      minute: '2-digit',
                                    })}`
                                  : ''
                              }`}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={ghSearch}
                          onChange={(e) => setGhSearch(e.target.value)}
                          placeholder="Search race, stage, classic..."
                          className="w-full sm:w-64 bg-[#121824] border-2 border-[#2C3B59] px-2.5 py-1.5 text-[13px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#00E5FF]"
                        />
                        <button
                          type="button"
                          disabled={ghLoading}
                          onClick={() => loadGithubIndex(true)}
                          className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] disabled:opacity-50 text-[#00E5FF] border border-[#3A4D73] px-3 py-1.5 text-[13px] font-bold whitespace-nowrap cursor-pointer"
                        >
                          {ghLoading ? 'Syncing...' : 'Refresh'}
                        </button>
                      </div>
                    </div>

                    {/* Folder Filter Tabs */}
                    <div className="flex flex-wrap items-center gap-1 pt-2 border-t border-[#2C3B59]/80">
                      <button
                        type="button"
                        onClick={() => setGhSelectedFolder('ALL')}
                        className={`px-2.5 py-1 text-[13px] font-bold border whitespace-nowrap cursor-pointer transition-colors ${
                          ghSelectedFolder === 'ALL'
                            ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824] border-[#FFD700]'
                            : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF]/60 hover:text-white'
                        }`}
                      >
                        All Folders ({ghEntries.length})
                      </button>
                      {ghFolders.map((folder) => {
                        const count = ghEntries.filter((e) => e.folder === folder).length;
                        return (
                          <button
                            key={folder}
                            type="button"
                            onClick={() => setGhSelectedFolder(folder)}
                            className={`px-2.5 py-1 text-[13px] font-bold border whitespace-nowrap cursor-pointer transition-colors ${
                              ghSelectedFolder === folder
                                ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824] border-[#FFD700]'
                                : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF]/60 hover:text-white'
                            }`}
                          >
                            {folder} ({count})
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Course Grid */}
                  {ghLoading && ghEntries.length === 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {Array.from({ length: 9 }).map((_, idx) => (
                        <div
                          key={idx}
                          className="h-16 bg-[#0B0F1A] border border-[#2C3B59] animate-pulse p-3"
                        />
                      ))}
                    </div>
                  ) : filteredGhEntries.length === 0 ? (
                    <div className="bg-[#0B0F1A] border-2 border-[#2C3B59] p-8 text-center text-[13px] text-slate-400">
                      No GPX courses match &ldquo;{ghSearch}&rdquo; in {ghSelectedFolder === 'ALL' ? 'any folder' : ghSelectedFolder}.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-[48vh] overflow-y-auto pr-1">
                      {filteredGhEntries.map((entry) => {
                        const isFetchingFile = downloadingPath === entry.path;
                        return (
                          <button
                            key={entry.id}
                            type="button"
                            disabled={Boolean(downloadingPath)}
                            onClick={() => handleSelectGithubEntry(entry)}
                            className={`text-left p-2.5 border-2 transition-colors cursor-pointer flex flex-col justify-between gap-1 ${
                              isFetchingFile
                                ? 'bg-[#243049] border-[#FFD700] text-slate-100 shadow-[2px_2px_0px_#070B14]'
                                : 'bg-[#121824] hover:bg-[#1C263B] border-[#2C3B59] hover:border-[#00E5FF]/70 text-slate-200'
                            } disabled:opacity-60`}
                          >
                            <div className="text-[13px] font-bold text-[#FFD700] truncate">
                              {entry.name}
                            </div>
                            <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                              <span className="truncate">{entry.folder} · GPX</span>
                              <span className="text-[#00E5FF] font-bold whitespace-nowrap">
                                {isFetchingFile ? 'Loading...' : 'Select →'}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* TAB B: Upload / Drop / Paste / Samples */}
              {sourceTab === 'upload' && (
                <div className="space-y-4">
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDraggingGpx(true);
                    }}
                    onDragLeave={() => setIsDraggingGpx(false)}
                    onDrop={handleDrop}
                    className={`border-2 border-dashed p-6 text-center transition-colors ${
                      isDraggingGpx
                        ? 'border-[#00E5FF] bg-[#243049]/60 text-slate-100'
                        : 'border-[#3A4D73] bg-[#0B0F1A] text-slate-300'
                    }`}
                  >
                    <h3 className="font-pixel text-[13px] text-[#FFD700] mb-1.5">
                      DROP A GPX OR ROUTE .JSON FILE
                    </h3>
                    <p className="text-[13px] text-slate-400 max-w-lg mx-auto mb-4">
                      Import any Strava, Garmin, Komoot, or RideWithGPS `.gpx` track, or load an exported VeloPixel `.json` route with custom surfaces, laps, feed zones, and GPS coordinates intact.
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2.5">
                      <input
                        type="file"
                        ref={fileInputRef}
                        onChange={handleFileUpload}
                        accept=".gpx,.json,application/gpx+xml,application/json,text/xml"
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="pixel-btn bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] text-[13px] px-4 py-2 font-bold cursor-pointer whitespace-nowrap"
                      >
                        Browse .GPX / .JSON File
                      </button>
                      <button
                        type="button"
                        onClick={() => jsonFileInputRef.current?.click()}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-emerald-300 border border-emerald-500/60 text-[13px] px-4 py-2 font-bold cursor-pointer whitespace-nowrap"
                      >
                        ↑ Import Route .JSON
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowPasteModal((v) => !v)}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] border border-[#3A4D73] text-[13px] px-4 py-2 font-bold cursor-pointer whitespace-nowrap"
                      >
                        {showPasteModal ? 'Hide XML / JSON Input' : 'Paste GPX XML or JSON'}
                      </button>
                    </div>
                  </div>

                  {showPasteModal && (
                    <div className="bg-[#0B0F1A] border-2 border-[#00E5FF]/50 p-3 space-y-2.5">
                      <div className="text-[13px] font-bold text-[#FFD700]">
                        Paste Raw GPX XML Data
                      </div>
                      <textarea
                        rows={6}
                        value={rawPastedXml}
                        onChange={(e) => setRawPastedXml(e.target.value)}
                        placeholder="Paste <?xml version=...><gpx>...</gpx> here"
                        className="w-full bg-[#121824] border-2 border-[#2C3B59] text-xs font-mono p-2.5 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#00E5FF]"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setShowPasteModal(false)}
                          className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-200 border border-[#3A4D73] text-[13px] px-3 py-1.5 cursor-pointer whitespace-nowrap"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={!rawPastedXml.trim()}
                          onClick={() => {
                            if (rawPastedXml.trim().startsWith('{')) {
                              processJsonRouteString(rawPastedXml);
                            } else {
                              processGpxString(rawPastedXml, 'upload');
                            }
                          }}
                          className="pixel-btn bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] disabled:opacity-40 text-[#121824] text-[13px] px-4 py-1.5 font-bold cursor-pointer whitespace-nowrap"
                        >
                          Parse &amp; Customize Segments
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Quick Iconic GPX Test Samples (only shown if any samples are configured) */}
                  {SAMPLE_GPX_ROUTES.length > 0 && (
                    <div className="bg-[#0B0F1A] border-2 border-[#2C3B59] p-3 space-y-2">
                      <div className="text-[13px] font-bold text-[#00E5FF]">
                        Quick Built-In GPX Samples (Offline Ready)
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2">
                        {SAMPLE_GPX_ROUTES.map((sample) => {
                          const startFinish = formatStartFinishSummary(sample);
                          const summitText = formatSummitFinishHighlight(sample);
                          return (
                            <button
                              key={sample.id}
                              type="button"
                              onClick={() =>
                                processGpxString(
                                  sample.xml,
                                  'upload',
                                  sample.name,
                                  { fileName: sample.name, classificationHint: 'classic' },
                                  {
                                    startLocation: sample.startLocation,
                                    finishLocation: sample.finishLocation,
                                    ...(sample.finishFeature
                                      ? { finishFeature: sample.finishFeature }
                                      : {}),
                                    ...(sample.finishElevationM !== undefined
                                      ? { finishElevationM: sample.finishElevationM }
                                      : {}),
                                    isSummitFinish: sample.isSummitFinish,
                                    raceClassification: 'classic',
                                  }
                                )
                              }
                              className="text-left p-2.5 bg-[#121824] hover:bg-[#1C263B] border-2 border-[#2C3B59] hover:border-[#00E5FF]/70 text-slate-200 transition-colors cursor-pointer"
                            >
                              <div className="text-[13px] font-bold text-[#FFD700] truncate">
                                {sample.name}
                              </div>
                              {startFinish && (
                                <div className="text-xs font-semibold text-slate-300 mt-0.5 leading-snug">
                                  {startFinish}
                                </div>
                              )}
                              {summitText && (
                                <div className="text-xs font-bold text-rose-400 mt-0.5 leading-snug">
                                  ▲ {summitText}
                                </div>
                              )}
                              <div className="text-xs text-slate-400 mt-1 tabular-nums">
                                {sample.distance} · {sample.ascent} D+
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* TAB C: Reopen Saved Custom Routes & Built-In GPX Stages */}
              {sourceTab === 'existing' && (
                <div className="space-y-4">
                  {savedRoutes.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[13px] font-bold text-emerald-400">
                        Saved Custom Routes ({savedRoutes.length})
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {savedRoutes.map((route) => {
                          const startFinish = formatStartFinishSummary(route);
                          const summitText = formatSummitFinishHighlight(route);
                          return (
                            <div
                              key={route.id}
                              onClick={() => handleSelectExistingRoute(route)}
                              className="text-left p-3 bg-[#121824] hover:bg-[#1C263B] border-2 border-emerald-500/50 hover:border-emerald-400 transition-colors cursor-pointer flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <div className="text-[13px] font-bold text-emerald-300 truncate">
                                  {route.name}
                                </div>
                                {(startFinish || summitText) && (
                                  <div className="text-xs mt-0.5 flex flex-wrap items-center gap-x-2 leading-snug">
                                    {startFinish && (
                                      <span className="font-semibold text-slate-300">
                                        {startFinish}
                                      </span>
                                    )}
                                    {summitText && (
                                      <span className="font-bold text-rose-400">
                                        ▲ {summitText}
                                      </span>
                                    )}
                                  </div>
                                )}
                                <div className="text-xs text-slate-400 mt-0.5 tabular-nums">
                                  {route.totalDistanceKm} km · +{route.totalAscentMeters}m D+ · {route.sectors.length} segments
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  data-testid={`export-saved-route-json-${route.id}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleExportRouteJson(route);
                                  }}
                                  title={`Export "${route.name}" as a full-fidelity .json file`}
                                  className="px-2 py-1 text-[11px] font-bold bg-[#243049] hover:bg-[#2F3E5E] text-[#FFD700] border border-[#FFD700]/70 whitespace-nowrap cursor-pointer"
                                >
                                  ↓ .JSON
                                </button>
                                <span className="text-xs font-bold text-emerald-400 whitespace-nowrap">
                                  Edit →
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="space-y-2">
                    <div className="text-[13px] font-bold text-[#FFD700]">
                      Base Game Courses · src/courses ({DEFAULT_GPX_ROUTES.length})
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {DEFAULT_GPX_ROUTES.map((route) => {
                        const startFinish = formatStartFinishSummary(route);
                        const summitText = formatSummitFinishHighlight(route);
                        return (
                          <button
                            key={route.id}
                            type="button"
                            onClick={() => handleSelectExistingRoute(route)}
                            className="text-left p-3 bg-[#121824] hover:bg-[#1C263B] border-2 border-[#2C3B59] hover:border-[#00E5FF]/70 transition-colors cursor-pointer flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="text-[13px] font-bold text-[#FFD700] truncate">
                                {route.name}
                              </div>
                              {(startFinish || summitText) && (
                                <div className="text-xs mt-0.5 flex flex-wrap items-center gap-x-2 leading-snug">
                                  {startFinish && (
                                    <span className="font-semibold text-slate-300">
                                      {startFinish}
                                    </span>
                                  )}
                                  {summitText && (
                                    <span className="font-bold text-rose-400">
                                      ▲ {summitText}
                                    </span>
                                  )}
                                </div>
                              )}
                              <div className="text-xs text-slate-400 mt-0.5 tabular-nums">
                                {route.totalDistanceKm} km · +{route.totalAscentMeters}m D+ · {route.sectors.length} segments
                              </div>
                            </div>
                            <span className="text-xs font-bold text-[#00E5FF] shrink-0 whitespace-nowrap">
                              Customize →
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* VIEW MODE 2: GPX SEGMENT CUSTOMIZER */
            livePreviewRoute && (
              <div className="space-y-4">
                {/* Course Title & GPX Detection Tuning Bar */}
                <div className="bg-[#0B0F1A] border-2 border-[#2C3B59] p-3 space-y-3">
                  <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label className="text-xs text-[#00E5FF] font-bold">
                          Stage Title
                        </label>
                        {locationMeta && (
                          <button
                            type="button"
                            onClick={() => {
                              userEditedTitleRef.current = false;
                              setStageTitle(
                                formatStandardRaceRouteName({
                                  raceClassification: locationMeta.raceClassification,
                                  stageNumber: locationMeta.stageNumber,
                                  raceSeriesName: locationMeta.raceSeriesName,
                                  startLocation: locationMeta.startLocation,
                                  finishLocation: locationMeta.finishLocation,
                                })
                              );
                              setSaveNotice(null);
                            }}
                            className="text-xs text-[#00E5FF] hover:text-[#66F0FF] underline cursor-pointer whitespace-nowrap"
                          >
                            Auto-Name from Locations
                          </button>
                        )}
                      </div>
                      <input
                        type="text"
                        value={stageTitle}
                        onChange={(e) => {
                          userEditedTitleRef.current = true;
                          setStageTitle(e.target.value);
                          setSaveNotice(null);
                        }}
                        placeholder="Enter stage title..."
                        className="w-full bg-[#121824] border-2 border-[#2C3B59] px-3 py-1.5 text-[15px] text-slate-100 font-bold placeholder:text-slate-500 focus:outline-none focus:border-[#00E5FF]"
                      />
                    </div>

                    <div className="text-xs text-slate-300 tabular-nums shrink-0 pb-1">
                      <span>{livePreviewRoute.totalDistanceKm} km</span>
                      <span className="mx-1.5 text-slate-600">·</span>
                      <span className="text-emerald-400 font-bold">
                        +{livePreviewRoute.totalAscentMeters}m D+
                      </span>
                      <span className="mx-1.5 text-slate-600">·</span>
                      <span>Max {(livePreviewRoute.maxGradient * 100).toFixed(1)}%</span>
                      <span className="mx-1.5 text-slate-600">·</span>
                      <span className="text-[#FFD700] font-bold">
                        {workingSectors.length} segments
                      </span>
                    </div>
                  </div>

                  {/* Start / Finish Geography, Summit Finish Highlight & Race Classification */}
                  {(locationMeta || osmResolving) && (
                    <div className="pt-2 border-t border-[#2C3B59]/80 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
                        {formatStartFinishSummary(locationMeta || livePreviewRoute) && (
                          <span className="font-semibold text-[#FFD700]">
                            {formatStartFinishSummary(locationMeta || livePreviewRoute)}
                          </span>
                        )}
                        {formatSummitFinishHighlight(locationMeta || livePreviewRoute) && (
                          <span className="font-bold text-rose-400">
                            ▲ {formatSummitFinishHighlight(locationMeta || livePreviewRoute)}
                          </span>
                        )}
                        <span className="text-[11px] text-slate-400">
                          {osmResolving
                            ? 'Looking up OpenStreetMap places…'
                            : locationMeta?.source === 'osm'
                            ? 'OpenStreetMap verified'
                            : 'GPX location metadata'}
                        </span>
                      </div>

                      {locationMeta && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs text-slate-400 mr-0.5">Format:</span>
                          {(['classic', 'stage-race'] as const).map((cls) => {
                            const active = locationMeta.raceClassification === cls;
                            return (
                              <button
                                key={cls}
                                type="button"
                                onClick={() => {
                                  const nextMeta: RouteLocationMetadata = {
                                    ...locationMeta,
                                    raceClassification: cls,
                                    stageNumber:
                                      cls === 'stage-race' ? locationMeta.stageNumber || 1 : undefined,
                                    raceSeriesName:
                                      cls === 'stage-race'
                                        ? locationMeta.raceSeriesName || 'Stage Race'
                                        : locationMeta.raceSeriesName,
                                  };
                                  setLocationMeta(nextMeta);
                                  userEditedTitleRef.current = false;
                                  setStageTitle(formatStandardRaceRouteName(nextMeta));
                                  setSaveNotice(null);
                                }}
                                className={`px-2 py-0.5 text-xs font-bold border cursor-pointer whitespace-nowrap ${
                                  active
                                    ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824] border-[#FFD700]'
                                    : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF]/60 hover:text-white'
                                }`}
                              >
                                {cls === 'classic' ? 'Classic' : 'Stage Race'}
                              </button>
                            );
                          })}

                          {locationMeta.raceClassification === 'stage-race' && (
                            <>
                              <input
                                type="number"
                                min={1}
                                max={30}
                                value={locationMeta.stageNumber || 1}
                                onChange={(e) => {
                                  const num = Math.max(1, parseInt(e.target.value, 10) || 1);
                                  const nextMeta: RouteLocationMetadata = {
                                    ...locationMeta,
                                    stageNumber: num,
                                  };
                                  setLocationMeta(nextMeta);
                                  if (!userEditedTitleRef.current) {
                                    setStageTitle(formatStandardRaceRouteName(nextMeta));
                                  }
                                  setSaveNotice(null);
                                }}
                                title="Stage number"
                                className="w-12 bg-[#121824] border-2 border-[#2C3B59] px-1.5 py-0.5 text-xs text-slate-100 tabular-nums focus:outline-none focus:border-[#00E5FF]"
                              />
                              <input
                                type="text"
                                value={locationMeta.raceSeriesName || ''}
                                onChange={(e) => {
                                  const nextMeta: RouteLocationMetadata = {
                                    ...locationMeta,
                                    raceSeriesName: e.target.value,
                                  };
                                  setLocationMeta(nextMeta);
                                  if (!userEditedTitleRef.current) {
                                    setStageTitle(formatStandardRaceRouteName(nextMeta));
                                  }
                                  setSaveNotice(null);
                                }}
                                placeholder="Race name..."
                                className="w-36 bg-[#121824] border-2 border-[#2C3B59] px-2 py-0.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#00E5FF]"
                              />
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Finish Line Classification Selector */}
                  {(() => {
                    const inferredFin = inferDefaultFinishPoints(livePreviewRoute);
                    const resolvedFin = resolveStageFinishPoints(livePreviewRoute);
                    return (
                      <div className="pt-2.5 border-t border-[#2C3B59] flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs text-[#FFD700] font-bold mr-1">
                            🏁 Finish Line Points:
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setFinishPointsType(undefined);
                              setFinishKomCategory(undefined);
                              setSaveNotice(null);
                            }}
                            className={`px-2 py-1 text-xs font-bold border cursor-pointer whitespace-nowrap ${
                              !finishPointsType
                                ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824] border-[#FFD700]'
                                : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF]/60 hover:text-white'
                            }`}
                          >
                            Auto (
                            {inferredFin.finishPointsType === 'kom'
                              ? `KOM ${KOM_CATEGORY_LABELS[inferredFin.finishKomCategory || 'cat3']}`
                              : 'Sprint'}
                            )
                          </button>
                          {(
                            [
                              { id: 'sprint' as FinishPointsType, label: '🟢 Sprint Pts' },
                              { id: 'kom' as FinishPointsType, label: '🔴 KOM Pts' },
                              { id: 'neither' as FinishPointsType, label: '⚪ Neither (GC Only)' },
                            ]
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => {
                                setFinishPointsType(opt.id);
                                if (opt.id === 'kom') {
                                  setFinishKomCategory(
                                    (prev) => prev || inferredFin.finishKomCategory || 'cat2'
                                  );
                                } else {
                                  setFinishKomCategory(undefined);
                                }
                                setSaveNotice(null);
                              }}
                              className={`px-2 py-1 text-xs font-bold border cursor-pointer whitespace-nowrap ${
                                finishPointsType === opt.id
                                  ? opt.id === 'kom'
                                    ? 'bg-[#E52521] text-white border-rose-400'
                                    : opt.id === 'sprint'
                                    ? 'bg-emerald-600 text-white border-emerald-400'
                                    : 'bg-[#3A4D73] text-white border-slate-400'
                                  : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF]/60 hover:text-white'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}

                          {resolvedFin.finishPointsType === 'kom' && (
                            <select
                              value={finishKomCategory || resolvedFin.finishKomCategory || 'cat2'}
                              onChange={(e) => {
                                setFinishPointsType('kom');
                                setFinishKomCategory(e.target.value as KomCategory);
                                setSaveNotice(null);
                              }}
                              className="bg-[#121824] border-2 border-[#E52521] px-2 py-1 text-xs font-bold text-rose-300 focus:outline-none focus:border-[#00E5FF]"
                            >
                              {(['hc', 'cat1', 'cat2', 'cat3', 'cat4'] as KomCategory[]).map(
                                (cat) => (
                                  <option key={cat} value={cat}>
                                    {KOM_CATEGORY_LABELS[cat]} (
                                    {KOM_POINTS_BY_CATEGORY[cat].join('-')} pts)
                                  </option>
                                )
                              )}
                            </select>
                          )}
                        </div>

                        <span className="text-[11px] text-slate-400 tabular-nums">
                          {resolvedFin.finishPointsType === 'sprint'
                            ? `Finish awards ${FINISH_SPRINT_POINTS[0]}..1 Sprint pts + 10/6/4s`
                            : resolvedFin.finishPointsType === 'kom'
                            ? `Finish awards ${KOM_POINTS_BY_CATEGORY[resolvedFin.finishKomCategory || 'cat3'].join('-')} KOM pts + 10/6/4s`
                            : 'No Finish classification pts · 10/6/4s GC bonus'}
                        </span>
                      </div>
                    );
                  })()}

                  {/* Loop Circuit Laps Control (shown automatically when GPX course is a closed loop) */}
                  {loopInfo.isLoop && workingRoute && (
                    <div
                      data-testid="route-editor-loop-laps"
                      className="pt-2.5 border-t border-[#2C3B59] flex flex-wrap items-center justify-between gap-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2 tabular-nums">
                        <span className="font-pixel text-[11px] px-1.5 py-0.5 bg-emerald-900/90 text-emerald-200 border border-emerald-500/70">
                          LOOP CIRCUIT
                        </span>
                        <span className="text-slate-200 font-semibold">
                          {(workingRoute.singleLapDistanceKm || loopInfo.singleLapDistanceKm).toFixed(2)} km / lap
                        </span>
                        <span className="text-slate-400">
                          (Start–finish {loopInfo.gapMeters}m apart)
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                        <span className="text-slate-400 font-bold uppercase text-[11px] mr-0.5">Laps:</span>
                        <button
                          type="button"
                          data-testid="route-editor-laps-dec"
                          onClick={() => handleChangeLapCount((workingRoute.lapCount || 1) - 1)}
                          disabled={(workingRoute.lapCount || 1) <= 1}
                          className="w-7 h-7 bg-[#243049] hover:bg-[#2F3E5E] disabled:opacity-40 text-[#00E5FF] font-bold border border-[#3A4D73] cursor-pointer"
                        >
                          −
                        </button>
                        <span
                          data-testid="route-editor-laps-value"
                          className="min-w-[2.2rem] text-center font-bold text-[#FFD700] text-sm"
                        >
                          {workingRoute.lapCount || 1}
                        </span>
                        <button
                          type="button"
                          data-testid="route-editor-laps-inc"
                          onClick={() => handleChangeLapCount((workingRoute.lapCount || 1) + 1)}
                          disabled={(workingRoute.lapCount || 1) >= MAX_GPX_LAPS}
                          className="w-7 h-7 bg-[#243049] hover:bg-[#2F3E5E] disabled:opacity-40 text-[#00E5FF] font-bold border border-[#3A4D73] cursor-pointer"
                        >
                          +
                        </button>
                        <div className="flex items-center gap-1 ml-1">
                          {[1, 2, 3, 5, 10].map((preset) => {
                            const active = (workingRoute.lapCount || 1) === preset;
                            return (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => handleChangeLapCount(preset)}
                                className={`px-2 py-1 text-[11px] font-bold border cursor-pointer transition-colors ${
                                  active
                                    ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824] border-[#FFD700]'
                                    : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF]/60 hover:text-white'
                                }`}
                              >
                                {preset}x
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* GPX Smoothing & Segment Granularity (when raw GPX points are active) */}
                  {gpxParsed && (
                    <div className="pt-2.5 border-t border-[#2C3B59] grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div>
                        <div className="flex justify-between text-slate-400 mb-1 tabular-nums">
                          <span>Altimeter Smoothing Window</span>
                          <span className="text-[#FFD700] font-bold">{gpxSmoothingWindow}m</span>
                        </div>
                        <input
                          type="range"
                          min="100"
                          max="350"
                          step="25"
                          value={gpxSmoothingWindow}
                          onChange={(e) =>
                            handleReSegmentGpx(parseInt(e.target.value, 10), gpxGranularity)
                          }
                          className="w-full accent-[#00E5FF] cursor-pointer"
                        />
                      </div>

                      <div>
                        <div className="text-slate-400 mb-1">Detected Segment Granularity</div>
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              { id: 'fewer', label: 'Fewer (Longer)' },
                              { id: 'balanced', label: 'Balanced' },
                              { id: 'detailed', label: 'Detailed' },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => handleReSegmentGpx(gpxSmoothingWindow, opt.id)}
                              className={`py-1 px-2 text-xs font-bold border whitespace-nowrap cursor-pointer transition-colors ${
                                gpxGranularity === opt.id
                                  ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824] border-[#FFD700]'
                                  : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF]/60 hover:text-white'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Sticky Interactive Elevation & Surface Map */}
                <div className="sticky top-0 z-20 bg-[#0B0F1A] border-2 border-[#3A4D73] p-3 shadow-xl">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2 text-[11px]">
                    <span className="font-pixel text-[#FFD700]">
                      {profileClickMode === 'feed'
                        ? 'ELEVATION PROFILE · CLICK PROFILE TO PLACE A FEED ZONE'
                        : 'ELEVATION PROFILE · CLICK ANY SEGMENT TO CUSTOMIZE'}
                    </span>
                    <div className="flex flex-wrap items-center gap-3 text-slate-400">
                      <span className="flex items-center gap-1.5">
                        <span className="inline-block w-3 h-1.5 bg-[#78716c]" /> Tarmac
                      </span>
                      <span className="flex items-center gap-1.5">
                        <span className="inline-block w-3 h-1.5 bg-[#cbd5e1]" /> Cobbles
                      </span>
                      <span className="flex items-center gap-1.5">
                        <span className="inline-block w-3 h-1.5 bg-[#d97706]" /> Sterrato
                      </span>
                      <span className="flex items-center gap-1.5">
                        <span className="inline-block w-2.5 h-2.5 bg-[#FFD700] border border-[#070B14]" /> Feed Zone
                      </span>
                      <span className="text-slate-500">Top bar = Background theme</span>
                    </div>
                  </div>

                  {/* SVG Graph */}
                  <div className="relative bg-[#121824] border border-[#2C3B59] p-1">
                    <svg
                      viewBox={`0 0 ${svgWidth} ${svgHeight}`}
                      className={`w-full h-28 sm:h-32 overflow-visible ${
                        profileClickMode === 'feed' ? 'cursor-crosshair' : ''
                      }`}
                      preserveAspectRatio="none"
                      onMouseMove={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        const relX = ((e.clientX - rect.left) / rect.width) * svgWidth;
                        const km = Math.max(
                          0,
                          Math.min(totalKm, ((relX - paddingX) / (svgWidth - paddingX * 2)) * totalKm)
                        );
                        setHoveredKm(Math.round(km * 10) / 10);
                      }}
                      onMouseLeave={() => setHoveredKm(null)}
                      onClick={(e) => {
                        if (profileClickMode !== 'feed') return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        const relX = ((e.clientX - rect.left) / rect.width) * svgWidth;
                        const km = Math.max(
                          0,
                          Math.min(totalKm, ((relX - paddingX) / (svgWidth - paddingX * 2)) * totalKm)
                        );
                        handleAddFeedStationKm(km);
                      }}
                    >
                      <defs>
                        <linearGradient
                          id="gpxStudioFillGrad"
                          gradientUnits="userSpaceOnUse"
                          x1={paddingX}
                          y1="0"
                          x2={svgWidth - paddingX}
                          y2="0"
                        >
                          {profileGradientStops.map((stop, idx) => (
                            <stop
                              key={`gf-${idx}`}
                              offset={`${stop.offsetPercent}%`}
                              stopColor={stop.color}
                              stopOpacity="0.38"
                            />
                          ))}
                        </linearGradient>
                        <linearGradient id="gpxStudioFadeGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#070B14" stopOpacity="0" />
                          <stop offset="100%" stopColor="#070B14" stopOpacity="0.6" />
                        </linearGradient>
                        <linearGradient
                          id="gpxStudioStrokeGrad"
                          gradientUnits="userSpaceOnUse"
                          x1={paddingX}
                          y1="0"
                          x2={svgWidth - paddingX}
                          y2="0"
                        >
                          {profileGradientStops.map((stop, idx) => (
                            <stop
                              key={`gs-${idx}`}
                              offset={`${stop.offsetPercent}%`}
                              stopColor={stop.color}
                            />
                          ))}
                        </linearGradient>
                      </defs>

                      {/* Raw GPS trace when available */}
                      {rawGpxLinePath && (
                        <path
                          d={rawGpxLinePath}
                          fill="none"
                          stroke="#64748b"
                          strokeWidth="1"
                          opacity="0.55"
                        />
                      )}

                      {/* Smoothed Area & Gradient Spectrum Spline */}
                      {areaPath && (
                        <>
                          <path d={areaPath} fill="url(#gpxStudioFillGrad)" />
                          <path d={areaPath} fill="url(#gpxStudioFadeGrad)" />
                        </>
                      )}
                      {linePath && (
                        <path
                          d={linePath}
                          fill="none"
                          stroke="url(#gpxStudioStrokeGrad)"
                          strokeWidth="2.6"
                          strokeLinejoin="round"
                          strokeLinecap="round"
                        />
                      )}

                      {/* Interactive Segment Bands */}
                      {workingSectors.map((sec, idx) => {
                        const x1 = getSvgX(sec.startKm);
                        const x2 = getSvgX(sec.endKm);
                        const width = Math.max(3, x2 - x1);
                        const isSelected = idx === activeSectorIndex;
                        const themeMeta = getThemeMeta(sec.theme || dominantTheme);
                        const surfaceMeta = getSurfaceMeta(sec.roadType);

                        return (
                          <g
                            key={sec.id || `seg-${idx}`}
                            onClick={() => {
                              if (profileClickMode === 'segment') {
                                setSelectedSectorIndex(idx);
                              }
                            }}
                            className={
                              profileClickMode === 'feed'
                                ? 'cursor-crosshair'
                                : 'cursor-pointer'
                            }
                          >
                            {/* Clickable vertical slice */}
                            <rect
                              x={x1}
                              y={paddingTop}
                              width={width}
                              height={svgHeight - paddingTop - paddingBottom}
                              fill={
                                isSelected
                                  ? 'rgba(0, 229, 255, 0.2)'
                                  : 'rgba(255, 255, 255, 0.02)'
                              }
                              stroke={isSelected ? '#FFD700' : 'transparent'}
                              strokeWidth={isSelected ? 1.5 : 0}
                            />

                            {/* Top Theme Scenery Color Strip */}
                            <rect
                              x={x1}
                              y={paddingTop - 4}
                              width={width}
                              height={4}
                              fill={themeMeta.accentHex}
                              opacity={isSelected ? 1 : 0.72}
                            />

                            {/* Bottom Road Surface Strip */}
                            <rect
                              x={x1}
                              y={svgHeight - paddingBottom + 2}
                              width={width}
                              height={6}
                              fill={surfaceMeta.stripColor}
                            />

                            {/* Segment boundary divider */}
                            {idx > 0 && (
                              <line
                                x1={x1}
                                y1={paddingTop}
                                x2={x1}
                                y2={svgHeight - paddingBottom}
                                stroke={isSelected ? '#FFD700' : '#334155'}
                                strokeWidth={isSelected ? 1.5 : 1}
                                strokeDasharray={isSelected ? undefined : '2 2'}
                              />
                            )}

                            {/* Segment index label */}
                            <text
                              x={x1 + 3}
                              y={paddingTop + 10}
                              fill={isSelected ? '#FFD700' : '#94a3b8'}
                              fontSize="8.5"
                              fontFamily="monospace"
                              fontWeight={isSelected ? 'bold' : 'normal'}
                            >
                              #{idx + 1}
                            </text>
                          </g>
                        );
                      })}

                      {/* Feed Station Pins */}
                      {feedStationsKm.map((fsKm, fIdx) => {
                        const fx = getSvgX(fsKm);
                        return (
                          <g key={`studio-fz-${fsKm}-${fIdx}`} pointerEvents="none">
                            <line
                              x1={fx}
                              y1={paddingTop}
                              x2={fx}
                              y2={svgHeight - paddingBottom}
                              stroke="#FFD700"
                              strokeWidth="1.6"
                              strokeDasharray="3 2"
                            />
                            <rect
                              x={fx - 16}
                              y={paddingTop - 16}
                              width="32"
                              height="12"
                              rx="2"
                              fill="#FFD700"
                              stroke="#070B14"
                              strokeWidth="1"
                            />
                            <text
                              x={fx}
                              y={paddingTop - 7}
                              fill="#121824"
                              fontSize="7.5"
                              fontWeight="bold"
                              textAnchor="middle"
                              fontFamily="monospace"
                            >
                              FEED
                            </text>
                            <title>{`Feed Zone #${fIdx + 1} at ${fsKm.toFixed(1)} km (+1 Gel)`}</title>
                          </g>
                        );
                      })}

                      {/* Hover Scrubber */}
                      {hoveredKm !== null && (
                        <g pointerEvents="none">
                          <line
                            x1={getSvgX(hoveredKm)}
                            y1={paddingTop}
                            x2={getSvgX(hoveredKm)}
                            y2={svgHeight - paddingBottom}
                            stroke={profileClickMode === 'feed' ? '#FFD700' : '#00E5FF'}
                            strokeWidth="1.5"
                          />
                          <text
                            x={Math.min(svgWidth - 55, Math.max(8, getSvgX(hoveredKm) - 16))}
                            y={paddingTop - 7}
                            fill={profileClickMode === 'feed' ? '#FFD700' : '#00E5FF'}
                            fontSize="9"
                            fontWeight="bold"
                            fontFamily="monospace"
                          >
                            {hoveredKm.toFixed(1)} km
                          </text>
                        </g>
                      )}
                    </svg>
                  </div>

                  {/* Horizontal Segment Selector Strip */}
                  <div className="flex items-center gap-1.5 overflow-x-auto pt-2.5 pb-0.5">
                    {workingSectors.map((sec, idx) => {
                      const isSelected = idx === activeSectorIndex;
                      const surfaceMeta = getSurfaceMeta(sec.roadType);
                      const themeMeta = getThemeMeta(sec.theme || dominantTheme);

                      return (
                        <button
                          key={sec.id || `btn-${idx}`}
                          type="button"
                          onClick={() => setSelectedSectorIndex(idx)}
                          className={`px-2.5 py-1.5 text-xs border whitespace-nowrap shrink-0 flex items-center gap-2 cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824] border-[#FFD700] font-bold'
                              : 'bg-[#121824] hover:bg-[#1C263B] text-slate-200 border-[#2C3B59] hover:border-[#00E5FF]/60'
                          }`}
                        >
                          <span
                            className="inline-block w-2 h-2 shrink-0 border border-black/30"
                            style={{ backgroundColor: surfaceMeta.stripColor }}
                            title={`Surface: ${surfaceMeta.label}`}
                          />
                          <span className="tabular-nums">#{idx + 1}</span>
                          <span className="truncate max-w-[120px]">{sec.name}</span>
                          <span
                            className={`tabular-nums ${
                              isSelected ? 'text-[#121824]' : 'text-[#00E5FF]'
                            }`}
                          >
                            {(sec.avgGradient * 100).toFixed(1)}%
                          </span>
                          <span
                            className={`text-[11px] ${
                              isSelected ? 'text-[#121824]/80' : 'text-slate-400'
                            }`}
                          >
                            · {themeMeta.shortLabel}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Course Nutrition & Feed Station Builder */}
                {routeNutrition && (
                  <div className="bg-[#0B0F1A] border-2 border-[#FFD700]/60 p-3.5 space-y-3">
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="font-pixel text-xs text-[#FFD700]">
                          FEED ZONES &amp; COURSE GEL ALLOWANCE
                        </div>
                        <div className="text-xs text-slate-300 tabular-nums">
                          <span>
                            Est. Peloton Time:{' '}
                            <strong className="text-[#00E5FF]">
                              {formatDurationMinutes(routeNutrition.expectedMinutes)}
                            </strong>{' '}
                            (~{routeNutrition.estimatedAvgKph.toFixed(1)} km/h)
                          </span>
                          <span className="mx-1.5 text-slate-600">·</span>
                          <span>Start Pocket: 1 Gel</span>
                          <span className="mx-1.5 text-slate-600">·</span>
                          <span>
                            Recommended Feed Stations:{' '}
                            <strong className="text-[#FFD700]">
                              {routeNutrition.recommendedFeedStationsKm.length}
                            </strong>{' '}
                            (1 per 45m, evenly spaced)
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setProfileClickMode((m) => (m === 'feed' ? 'segment' : 'feed'))
                          }
                          className={`pixel-btn px-2.5 py-1.5 text-xs font-bold border whitespace-nowrap cursor-pointer transition-colors ${
                            profileClickMode === 'feed'
                              ? 'bg-[#00E5FF] text-[#121824] border-[#00E5FF]'
                              : 'bg-[#243049] hover:bg-[#2F3E5E] text-[#FFD700] border-[#3A4D73]'
                          }`}
                        >
                          {profileClickMode === 'feed'
                            ? '✓ Click Profile to Place (Active)'
                            : '+ Click Profile to Place'}
                        </button>

                        <button
                          type="button"
                          onClick={handleAutoAddFeedStations}
                          className="pixel-btn bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] px-3 py-1.5 text-xs font-bold whitespace-nowrap cursor-pointer"
                        >
                          Auto-Add Feed Stations ({routeNutrition.recommendedFeedStationsKm.length})
                        </button>

                        {feedStationsKm.length > 0 && (
                          <button
                            type="button"
                            onClick={handleClearFeedStations}
                            className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-200 border border-[#3A4D73] px-2.5 py-1.5 text-xs font-bold whitespace-nowrap cursor-pointer"
                          >
                            Clear All
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Manual Km Entry & Active Station Chips */}
                    <div className="pt-2.5 border-t border-[#2C3B59] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {feedStationsKm.length === 0 ? (
                          <span className="text-xs text-slate-400">
                            No Feed Stations placed yet (riders carry 1 starting gel).{' '}
                            {routeNutrition.recommendedFeedStationsKm.length > 0
                              ? `Click Auto-Add to evenly space ${routeNutrition.recommendedFeedStationsKm.length} across the stage.`
                              : 'Stage is under 45 minutes — optional manual stations can still be added.'}
                          </span>
                        ) : (
                          feedStationsKm.map((fsKm, idx) => (
                            <span
                              key={`chip-${fsKm}-${idx}`}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#243049] border border-[#FFD700]/70 text-[#FFD700] text-xs font-bold tabular-nums"
                            >
                              <span>
                                FEED #{idx + 1}: {fsKm.toFixed(1)} km (+1 Gel)
                              </span>
                              <button
                                type="button"
                                onClick={() => handleRemoveFeedStationKm(fsKm)}
                                aria-label={`Remove feed station at ${fsKm} km`}
                                className="text-slate-300 hover:text-rose-400 font-bold cursor-pointer"
                              >
                                ✕
                              </button>
                            </span>
                          ))
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <input
                          type="number"
                          step="0.5"
                          min="0.5"
                          max={Math.max(0.5, totalKm - 0.5)}
                          value={manualFeedKmInput}
                          onChange={(e) => setManualFeedKmInput(e.target.value)}
                          placeholder={`Km (0.5-${Math.max(0.5, totalKm - 0.5).toFixed(1)})`}
                          className="w-36 bg-[#121824] border-2 border-[#2C3B59] px-2 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#00E5FF] tabular-nums"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const parsed = parseFloat(manualFeedKmInput);
                            if (!isNaN(parsed)) {
                              handleAddFeedStationKm(parsed);
                              setManualFeedKmInput('');
                            }
                          }}
                          className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-[#FFD700] border border-[#3A4D73] px-2.5 py-1 text-xs font-bold whitespace-nowrap cursor-pointer"
                        >
                          + Add Km
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Selected Segment Surface & Background Customizer */}
                {currentSector && (
                  <div className="bg-[#0B0F1A] border-2 border-[#2C3B59] p-4 space-y-4">
                    {/* Segment Inspector Header & Telemetry */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#2C3B59]">
                      <div className="space-y-0.5">
                        <div className="font-pixel text-xs text-[#FFD700]">
                          SEGMENT #{activeSectorIndex + 1} OF {workingSectors.length}
                        </div>
                        <div className="text-xs text-slate-400 tabular-nums">
                          {currentSector.startKm.toFixed(1)} → {currentSector.endKm.toFixed(1)} km (
                          {(currentSector.endKm - currentSector.startKm).toFixed(1)} km)
                          <span className="mx-1.5 text-slate-600">·</span>
                          Avg {(currentSector.avgGradient * 100).toFixed(1)}%
                          <span className="mx-1.5 text-slate-600">·</span>
                          Max {(currentSector.maxGradient * 100).toFixed(1)}%
                          {currentSector.category && (
                            <>
                              <span className="mx-1.5 text-slate-600">·</span>
                              <span className="text-[#00E5FF] uppercase font-bold">
                                {currentSector.category}
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={activeSectorIndex === 0}
                          onClick={handleCopyFromPrevious}
                          className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] disabled:opacity-35 text-[#00E5FF] border border-[#3A4D73] px-2.5 py-1 text-xs font-bold whitespace-nowrap cursor-pointer"
                          title="Copy surface & background imagery from previous segment"
                        >
                          Copy Prev Styling
                        </button>
                        <button
                          type="button"
                          disabled={activeSectorIndex === 0}
                          onClick={() => setSelectedSectorIndex(activeSectorIndex - 1)}
                          className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] disabled:opacity-35 text-[#FFD700] border border-[#3A4D73] px-2.5 py-1 text-xs font-bold whitespace-nowrap cursor-pointer"
                        >
                          ← Prev
                        </button>
                        <button
                          type="button"
                          disabled={activeSectorIndex >= workingSectors.length - 1}
                          onClick={() => setSelectedSectorIndex(activeSectorIndex + 1)}
                          className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] disabled:opacity-35 text-[#FFD700] border border-[#3A4D73] px-2.5 py-1 text-xs font-bold whitespace-nowrap cursor-pointer"
                        >
                          Next →
                        </button>
                      </div>
                    </div>

                    {/* Editable Segment Name */}
                    <div>
                      <label className="text-xs text-[#00E5FF] font-bold block mb-1">
                        Segment Name
                      </label>
                      <input
                        type="text"
                        value={currentSector.name}
                        onChange={(e) =>
                          handleUpdateSector(activeSectorIndex, { name: e.target.value })
                        }
                        className="w-full bg-[#121824] border-2 border-[#2C3B59] px-3 py-1.5 text-[13px] text-slate-100 font-bold focus:outline-none focus:border-[#00E5FF]"
                      />
                    </div>

                    {/* Road Surface Type Selector */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-xs text-[#00E5FF] font-bold">
                          Road Surface Type (Physics Rolling Resistance &amp; Road Texture)
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            handleApplySurfaceToAll(currentSector.roadType || 'tarmac')
                          }
                          className="text-xs text-[#FFD700] hover:text-[#FFE44D] underline cursor-pointer whitespace-nowrap"
                        >
                          Apply {getSurfaceMeta(currentSector.roadType).label} to All Segments
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        {SURFACE_OPTIONS.map((surf) => {
                          const isActive = (currentSector.roadType || 'tarmac') === surf.id;
                          return (
                            <button
                              key={surf.id}
                              type="button"
                              onClick={() =>
                                handleUpdateSector(activeSectorIndex, { roadType: surf.id })
                              }
                              className={`text-left p-2.5 border-2 transition-colors cursor-pointer ${
                                isActive
                                  ? 'bg-[#243049] border-[#FFD700] text-slate-100 shadow-[2px_2px_0px_#070B14]'
                                  : 'bg-[#121824] hover:bg-[#1C263B] border-[#2C3B59] hover:border-[#00E5FF]/60 text-slate-300'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 mb-1">
                                <span className="flex items-center gap-2 text-[13px] font-bold">
                                  <span
                                    className="w-3.5 h-3.5 border border-black/40 shrink-0"
                                    style={{ backgroundColor: surf.stripColor }}
                                  />
                                  <span>{surf.label}</span>
                                </span>
                                <span className="text-xs font-mono text-[#00E5FF] tabular-nums">
                                  {surf.crrLabel}
                                </span>
                              </div>
                              <div className="text-xs text-slate-400 leading-snug">
                                {surf.description}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Background Imagery & Scenery Preset Selector */}
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-xs text-[#00E5FF] font-bold">
                          Scenery Preset (9 Core Biomes + 3 Regional Mixes)
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            handleApplyThemeToAll(
                              normalizeSceneryPresetId(currentSector.theme || dominantTheme)
                            )
                          }
                          className="text-xs text-[#FFD700] hover:text-[#FFE44D] underline cursor-pointer whitespace-nowrap"
                        >
                          Apply {getThemeMeta(currentSector.theme || dominantTheme).shortLabel} to All Segments
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {THEME_OPTIONS.map((opt) => {
                          const activeTheme = normalizeSceneryPresetId(
                            currentSector.theme || dominantTheme
                          );
                          const isActive = activeTheme === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() =>
                                handleUpdateSector(activeSectorIndex, { theme: opt.id })
                              }
                              className={`text-left p-2.5 border-2 transition-colors cursor-pointer flex items-start gap-2.5 ${
                                isActive
                                  ? 'bg-[#243049] border-[#FFD700] text-slate-100 shadow-[2px_2px_0px_#070B14]'
                                  : 'bg-[#121824] hover:bg-[#1C263B] border-[#2C3B59] hover:border-[#00E5FF]/60 text-slate-300'
                              }`}
                            >
                              {/* Mini Parallax Backdrop Swatch */}
                              <div
                                className="w-10 h-10 shrink-0 border border-black/50 flex flex-col overflow-hidden"
                                aria-hidden="true"
                              >
                                <div
                                  className="flex-1"
                                  style={{
                                    background: `linear-gradient(to bottom, ${opt.skyFrom}, ${opt.skyTo})`,
                                  }}
                                />
                                <div
                                  className="h-3.5"
                                  style={{ backgroundColor: opt.landColor }}
                                />
                              </div>

                              <div className="min-w-0">
                                <div className="text-[13px] font-bold truncate">{opt.label}</div>
                                <div className="text-xs text-slate-400 leading-snug mt-0.5">
                                  {opt.description}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>

                      {/* Manual Mix-and-Match Layer & Roadside Overrides */}
                      {(() => {
                        const activePreset = getSceneryPreset(
                          currentSector.theme || dominantTheme
                        );
                        const hasOverrides = Boolean(
                          farLayerOverride || midLayerOverride || roadsideTextureOverride
                        );
                        return (
                          <div className="bg-[#0B0F1A] border border-[#2C3B59] p-3 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <div className="text-xs font-bold text-[#FFD700]">
                                  Mix-and-Match Layer &amp; Roadside Overrides (Optional)
                                </div>
                                <div className="text-[11px] text-slate-400">
                                  Override individual parallax PNG layers or lock a specific roadside grass/verge texture across the entire course.
                                </div>
                              </div>
                              {hasOverrides && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setFarLayerOverride('');
                                    setMidLayerOverride('');
                                    setRoadsideTextureOverride('');
                                    setSaveNotice(null);
                                  }}
                                  className="text-xs text-[#00E5FF] hover:underline cursor-pointer whitespace-nowrap"
                                >
                                  Reset to Preset Defaults
                                </button>
                              )}
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                              {/* Far Layer Override */}
                              <div>
                                <label
                                  htmlFor="route-far-layer-override"
                                  className="block text-[11px] text-slate-300 font-bold mb-1"
                                >
                                  Far Background Layer
                                </label>
                                <select
                                  id="route-far-layer-override"
                                  value={farLayerOverride}
                                  onChange={(e) => {
                                    userEditedSceneryRef.current = true;
                                    setFarLayerOverride(e.target.value);
                                    setSaveNotice(null);
                                  }}
                                  className="w-full bg-[#121824] border border-[#3A4D73] text-slate-100 text-xs px-2 py-1.5 focus:outline-none focus:border-[#00E5FF]"
                                >
                                  <option value="">
                                    Preset Default ({activePreset.farLayer.replace('/assets/', '')})
                                  </option>
                                  {FAR_LAYER_OPTIONS.map((layer) => (
                                    <option key={layer.path} value={layer.path}>
                                      {layer.label}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              {/* Mid Layer Override */}
                              <div>
                                <label
                                  htmlFor="route-mid-layer-override"
                                  className="block text-[11px] text-slate-300 font-bold mb-1"
                                >
                                  Midground Layer
                                </label>
                                <select
                                  id="route-mid-layer-override"
                                  value={midLayerOverride}
                                  onChange={(e) => {
                                    userEditedSceneryRef.current = true;
                                    setMidLayerOverride(e.target.value);
                                    setSaveNotice(null);
                                  }}
                                  className="w-full bg-[#121824] border border-[#3A4D73] text-slate-100 text-xs px-2 py-1.5 focus:outline-none focus:border-[#00E5FF]"
                                >
                                  <option value="">
                                    Preset Default ({activePreset.midLayer.replace('/assets/', '')})
                                  </option>
                                  {MID_LAYER_OPTIONS.map((layer) => (
                                    <option key={layer.path} value={layer.path}>
                                      {layer.label}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              {/* Roadside Texture Override */}
                              <div>
                                <label
                                  htmlFor="route-roadside-texture-override"
                                  className="block text-[11px] text-slate-300 font-bold mb-1"
                                >
                                  Roadside Texture (Locked)
                                </label>
                                <select
                                  id="route-roadside-texture-override"
                                  value={roadsideTextureOverride}
                                  onChange={(e) => {
                                    userEditedSceneryRef.current = true;
                                    setRoadsideTextureOverride(
                                      e.target.value as RoadsideTextureId | ''
                                    );
                                    setSaveNotice(null);
                                  }}
                                  className="w-full bg-[#121824] border border-[#3A4D73] text-slate-100 text-xs px-2 py-1.5 focus:outline-none focus:border-[#00E5FF]"
                                >
                                  <option value="">
                                    Preset Default ({activePreset.roadsideTexture})
                                  </option>
                                  {ROADSIDE_TEXTURE_OPTIONS.map((tex) => (
                                    <option key={tex.id} value={tex.id}>
                                      {tex.label}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                )}
              </div>
            )
          )}
        </div>

        {/* Modal Footer */}
        <div className="bg-[#0B0F1A] px-4 py-3 border-t-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-2">
          <div className="text-[13px] min-h-[1.25rem]">
            {saveNotice && (
              <span
                className={
                  saveNotice.type === 'error'
                    ? 'text-rose-400 font-bold'
                    : 'text-emerald-400 font-bold'
                }
              >
                {saveNotice.text}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] text-[13px] px-3 py-1.5 font-bold whitespace-nowrap cursor-pointer"
            >
              Cancel
            </button>

            {viewMode === 'customize' && workingRoute && (
              <>
                <button
                  type="button"
                  data-testid="route-editor-export-json-btn"
                  onClick={() => handleExportRouteJson()}
                  title="Download this route (including road surfaces, scenery, laps, feed zones, banners, and full GPS coordinates) as a .json file"
                  className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-emerald-300 border border-emerald-500/70 text-[13px] px-3 py-1.5 font-bold whitespace-nowrap cursor-pointer"
                >
                  ↓ Export .JSON
                </button>
                {editingSavedId && (
                  <button
                    type="button"
                    onClick={() => commitSave(true)}
                    className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-[#FFD700] border border-[#3A4D73] text-[13px] px-3 py-1.5 font-bold whitespace-nowrap cursor-pointer"
                  >
                    Save as New Copy
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => commitSave(false)}
                  className="pixel-btn bg-[#00E5FF] hover:bg-[#33ECFF] text-[#121824] text-[13px] px-3.5 py-1.5 font-bold whitespace-nowrap cursor-pointer"
                >
                  Save Route
                </button>
                <button
                  type="button"
                  onClick={handleSaveAndRace}
                  className="pixel-btn bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] text-[13px] px-4 py-1.5 font-bold shadow-md whitespace-nowrap cursor-pointer"
                >
                  Save &amp; Select Stage
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
