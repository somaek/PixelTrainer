/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  CourseBanner,
  CourseRoute,
  FinishPointsType,
  KomCategory,
  StageRaceDefinition,
  StageRaceStage,
  TourDivision,
} from '../game/types.ts';
import {
  UCI_RACE_CATEGORY_OPTIONS,
  getUciCategoryMeta,
  resolveUciRaceCategory,
} from '../game/uciCategories.ts';
import {
  STAGE_RACE_PRESETS,
  KOM_CATEGORY_LABELS,
  KOM_POINTS_BY_CATEGORY,
  FINISH_SPRINT_POINTS,
  autoDetectRouteBanners,
  buildCourseRouteFromGpxXml,
  fetchGpxStageRoute,
  getDefaultTourPresetForDivision,
  inferDefaultFinishPoints,
  normalizeRouteBanners,
  resolveRouteBanners,
  resolveStageFinishPoints,
} from '../game/stageRace.ts';
import {
  createEmptyCustomStageRace,
  isOfficialStageRacePresetId,
} from '../game/savedStageRaces.ts';
import {
  analyzeRouteNutrition,
  formatDurationMinutes,
  normalizeFeedStationsKm,
  resolveCourseFeedStations,
} from '../game/nutrition.ts';
import { generateElevationProfile, getElevationAtDistance, getGradientAtDistance, PRESET_ROUTES } from '../game/track.ts';
import { DEFAULT_GPX_ROUTES } from '../game/defaultGpxRoutes.ts';
import { formatStartFinishSummary, formatSummitFinishHighlight } from '../game/gpxLocation.ts';
import { buildProfileGradientStops } from '../game/gradientColors.ts';
import { soundManager } from '../game/audio.ts';
import {
  buildRouteJsonFilename,
  buildStageRaceJsonFilename,
  parseCourseRouteFromJson,
  parseStageRaceFromJson,
  serializeCourseRouteToJson,
  serializeStageRaceToJson,
  triggerJsonFileDownload,
} from '../game/courseJsonPortable.ts';
import {
  DEFAULT_TOUR_BADGE,
  getTourBadgeEmoji,
  TOUR_BADGE_OPTIONS,
} from '../game/tourBadges.ts';

interface StageRaceEditorModalProps {
  isOpen: boolean;
  tourDivision?: TourDivision;
  initialTour: StageRaceDefinition;
  savedRoutes: CourseRoute[];
  savedCustomTours?: StageRaceDefinition[];
  onSaveCustomTour?: (tour: StageRaceDefinition) => string | undefined;
  onDeleteCustomTour?: (tourId: string) => void;
  onOpenStageRouteEditor: (stageId: string, route: CourseRoute) => void;
  onUpdateTour: (tour: StageRaceDefinition) => void;
  onNextToTeamSelect: (tour: StageRaceDefinition) => void;
  onClose: () => void;
  backLabel?: string;
}

type ProfileClickMode = 'kom' | 'sprint' | 'feed';

function normalizeRouteToken(text: string): string {
  return text
    .toLowerCase()
    .replace(/[→\-–—·:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getStageDisplayTitle(stage: StageRaceStage, tourName: string): string {
  const startFinish = formatStartFinishSummary(stage.route || stage);
  let cleaned = (stage.name || '').trim();

  const seriesName = stage.route?.raceSeriesName?.trim();
  const tourBase = tourName.replace(/\b20\d{2}\b/g, '').trim();
  const prefixes = [tourName.trim(), tourBase, seriesName].filter(
    (p): p is string => Boolean(p && p.length >= 3)
  );

  let changed = true;
  while (changed) {
    changed = false;
    const beforeStage = cleaned;
    cleaned = cleaned.replace(/^stage\s*\d+\s*(?:[·:\-–—]+\s*)?/i, '').trim();
    if (cleaned !== beforeStage) changed = true;

    for (const prefix of prefixes) {
      const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`^${escaped}\\s*(?:[·:\\-–—]+\\s*)?`, 'i');
      const next = cleaned.replace(re, '').trim();
      if (next !== cleaned) {
        cleaned = next;
        changed = true;
      }
    }
  }

  if (!cleaned) {
    return startFinish || `Stage ${stage.stageNumber}`;
  }

  if (startFinish) {
    const cleanedNorm = normalizeRouteToken(cleaned);
    const sfNorm = normalizeRouteToken(startFinish);
    const startNorm = normalizeRouteToken((stage.route || stage).startLocation || '');
    const finishNorm = normalizeRouteToken((stage.route || stage).finishLocation || '');
    if (
      cleanedNorm === sfNorm ||
      (startNorm && finishNorm && startNorm === finishNorm && cleanedNorm === startNorm)
    ) {
      return startFinish;
    }
  }

  return cleaned;
}

export const StageRaceEditorModal: React.FC<StageRaceEditorModalProps> = ({
  isOpen,
  tourDivision = 'mens',
  initialTour,
  savedRoutes,
  savedCustomTours = [],
  onSaveCustomTour,
  onDeleteCustomTour,
  onOpenStageRouteEditor,
  onUpdateTour,
  onNextToTeamSelect,
  onClose,
  backLabel = '← BACK TO RIDER',
}) => {
  const [tour, setTour] = useState<StageRaceDefinition>(initialTour);
  const [selectedStageId, setSelectedStageId] = useState<string>(
    initialTour.stages[0]?.id || ''
  );
  const [isEditMode, setIsEditMode] = useState<boolean>(
    initialTour.stages.length === 0
  );
  const [isBannerPanelOpen, setIsBannerPanelOpen] = useState<boolean>(true);
  const [clickMode, setClickMode] = useState<ProfileClickMode>('kom');
  const [komCategory, setKomCategory] = useState<KomCategory>('cat2');
  const [bannerNameInput, setBannerNameInput] = useState<string>('');
  const [hoveredKm, setHoveredKm] = useState<number | null>(null);
  const [stageLoading, setStageLoading] = useState<Record<string, boolean>>({});
  const [stageErrors, setStageErrors] = useState<Record<string, string>>({});
  const [showAddStagePicker, setShowAddStagePicker] = useState<boolean>(
    initialTour.stages.length === 0
  );
  const [stageRouteFilter, setStageRouteFilter] = useState<string>('');
  const [confirmDeleteTourId, setConfirmDeleteTourId] = useState<string | null>(null);
  const [showFlagPicker, setShowFlagPicker] = useState<boolean>(false);
  const [flagSearch, setFlagSearch] = useState<string>('');
  const [customEmojiInput, setCustomEmojiInput] = useState<string>('');
  const [jsonNotice, setJsonNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  const tourJsonInputRef = React.useRef<HTMLInputElement | null>(null);
  const gpxStageInputRef = React.useRef<HTMLInputElement | null>(null);
  const tourNameInputRef = React.useRef<HTMLInputElement | null>(null);
  const flagPickerRef = React.useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!showFlagPicker) return;
    const handleOutside = (event: MouseEvent) => {
      if (
        flagPickerRef.current &&
        !flagPickerRef.current.contains(event.target as Node)
      ) {
        setShowFlagPicker(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowFlagPicker(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [showFlagPicker]);

  const filteredBadgeOptions = useMemo(() => {
    const q = flagSearch.trim().toLowerCase();
    if (!q) return TOUR_BADGE_OPTIONS;
    return TOUR_BADGE_OPTIONS.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.code.toLowerCase().includes(q) ||
        opt.emoji.includes(q)
    );
  }, [flagSearch]);

  const tourRef = React.useRef<StageRaceDefinition>(tour);
  const loadedStageRoutesRef = React.useRef<Record<string, CourseRoute>>({});
  const loadingStageIdsRef = React.useRef<Set<string>>(new Set());

  // Sync external tour updates (e.g. after editing segment surfaces in RouteEditorModal)
  useEffect(() => {
    const merged: StageRaceDefinition = {
      ...initialTour,
      stages: initialTour.stages.map((s) => {
        if (s.route) {
          loadedStageRoutesRef.current[s.id] = s.route;
          return s;
        }
        const cached = loadedStageRoutesRef.current[s.id];
        return cached ? { ...s, route: cached } : s;
      }),
    };
    tourRef.current = merged;
    setTour(merged);
    if (!merged.stages.some((s) => s.id === selectedStageId)) {
      setSelectedStageId(merged.stages[0]?.id || '');
    }
  }, [initialTour]);

  const commitTour = (next: StageRaceDefinition, options?: { skipPersist?: boolean }) => {
    const renumbered: StageRaceDefinition = {
      ...next,
      stages: next.stages.map((s, idx) => ({ ...s, stageNumber: idx + 1 })),
    };
    tourRef.current = renumbered;
    setTour(renumbered);
    onUpdateTour(renumbered);
    if (!options?.skipPersist && (!isOfficialStageRacePresetId(renumbered.id) || renumbered.isCustom)) {
      const saveErr = onSaveCustomTour?.(renumbered);
      if (saveErr) {
        setJsonNotice({ type: 'error', text: saveErr });
      }
    }
  };

  // Auto-fetch any Tour stages that have a gpxUrl but haven't been parsed yet
  const loadStageFromGpxUrl = async (stage: StageRaceStage) => {
    if (!stage.gpxUrl || loadingStageIdsRef.current.has(stage.id)) return;
    loadingStageIdsRef.current.add(stage.id);
    setStageLoading((prev) => ({ ...prev, [stage.id]: true }));
    setStageErrors((prev) => {
      const copy = { ...prev };
      delete copy[stage.id];
      return copy;
    });
    try {
      const route = await fetchGpxStageRoute(stage);
      loadedStageRoutesRef.current[stage.id] = route;
      const baseTour = tourRef.current;
      const updated: StageRaceDefinition = {
        ...baseTour,
        stages: baseTour.stages.map((s) =>
          loadedStageRoutesRef.current[s.id]
            ? { ...s, route: loadedStageRoutesRef.current[s.id] }
            : s
        ),
      };
      tourRef.current = updated;
      setTour(updated);
      onUpdateTour(updated);
    } catch (err: any) {
      setStageErrors((prev) => ({
        ...prev,
        [stage.id]: err?.message || 'Failed to download GPX stage.',
      }));
    } finally {
      loadingStageIdsRef.current.delete(stage.id);
      setStageLoading((prev) => ({ ...prev, [stage.id]: false }));
    }
  };

  useEffect(() => {
    setConfirmDeleteTourId(null);
    if (!isOpen) return;
    tourRef.current.stages.forEach((st) => {
      if (st.gpxUrl && !st.route && !loadingStageIdsRef.current.has(st.id) && !stageErrors[st.id]) {
        void loadStageFromGpxUrl(st);
      }
    });
  }, [isOpen, tour.id]);

  const selectedStage =
    tour.stages.find((s) => s.id === selectedStageId) || tour.stages[0] || null;
  const stageRoute = selectedStage?.route || null;

  const stageBanners = useMemo(
    () => (stageRoute ? resolveRouteBanners(stageRoute) : []),
    [stageRoute]
  );

  const stageFeedStations = useMemo(
    () => (stageRoute ? resolveCourseFeedStations(stageRoute) : []),
    [stageRoute]
  );

  const inferredStageFinish = useMemo(
    () => (stageRoute ? inferDefaultFinishPoints(stageRoute) : null),
    [stageRoute]
  );

  const resolvedStageFinish = useMemo(
    () => (stageRoute ? resolveStageFinishPoints(stageRoute) : null),
    [stageRoute]
  );

  const nutritionAnalysis = useMemo(
    () => (stageRoute ? analyzeRouteNutrition(stageRoute) : null),
    [stageRoute]
  );

  const profilePoints = useMemo(
    () => (stageRoute ? generateElevationProfile(stageRoute, 200) : []),
    [stageRoute]
  );

  const totalKm = stageRoute?.totalDistanceKm || 10;
  const profileGradientStops = useMemo(
    () => buildProfileGradientStops(profilePoints, totalKm),
    [profilePoints, totalKm]
  );

  const availableAddRoutes = useMemo(
    () => [...savedRoutes, ...DEFAULT_GPX_ROUTES, ...PRESET_ROUTES],
    [savedRoutes]
  );

  const filteredAddRoutes = useMemo(() => {
    const q = stageRouteFilter.trim().toLowerCase();
    if (!q) return availableAddRoutes;
    return availableAddRoutes.filter((r) => {
      const hay = `${r.name} ${r.startLocation || ''} ${r.finishLocation || ''} ${r.description || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [availableAddRoutes, stageRouteFilter]);

  if (!isOpen) return null;

  const updateSelectedStageRoute = (updater: (route: CourseRoute) => CourseRoute) => {
    if (!selectedStage || !selectedStage.route) return;
    const nextRoute = updater(selectedStage.route);
    commitTour({
      ...tour,
      stages: tour.stages.map((s) =>
        s.id === selectedStage.id ? { ...s, route: nextRoute } : s
      ),
    });
  };

  const handlePlaceAtKm = (km: number) => {
    if (!stageRoute) return;
    soundManager.playClick();

    if (clickMode === 'feed') {
      const nextFeeds = normalizeFeedStationsKm(
        [...stageFeedStations, km],
        stageRoute.totalDistanceKm
      );
      updateSelectedStageRoute((r) => ({ ...r, feedStationsKm: nextFeeds }));
      return;
    }

    const totalKm = stageRoute.totalDistanceKm;
    const clampedKm = Math.round(Math.max(0.5, Math.min(totalKm - 0.5, km)) * 10) / 10;

    if (clickMode === 'kom') {
      const existingKomCount = stageBanners.filter((b) => b.type === 'kom').length;
      const defaultName =
        bannerNameInput.trim() || `KOM ${existingKomCount + 1} (${clampedKm.toFixed(1)}km)`;
      const newBanner: CourseBanner = {
        id: `kom-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        type: 'kom',
        distanceKm: clampedKm,
        name: defaultName,
        category: komCategory,
      };
      const nextBanners = normalizeRouteBanners([...stageBanners, newBanner], totalKm);
      updateSelectedStageRoute((r) => ({ ...r, banners: nextBanners }));
      setBannerNameInput('');
    } else {
      const existingSprintCount = stageBanners.filter((b) => b.type === 'sprint').length;
      const defaultName =
        bannerNameInput.trim() || `Sprint ${existingSprintCount + 1} (${clampedKm.toFixed(1)}km)`;
      const newBanner: CourseBanner = {
        id: `spr-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        type: 'sprint',
        distanceKm: clampedKm,
        name: defaultName,
      };
      const nextBanners = normalizeRouteBanners([...stageBanners, newBanner], totalKm);
      updateSelectedStageRoute((r) => ({ ...r, banners: nextBanners }));
      setBannerNameInput('');
    }
  };

  const handleUpdateBanner = (bannerId: string, patch: Partial<CourseBanner>) => {
    if (!stageRoute) return;
    const updated = stageBanners.map((b) =>
      b.id === bannerId ? { ...b, ...patch } : b
    );
    const normalized = normalizeRouteBanners(updated, stageRoute.totalDistanceKm);
    updateSelectedStageRoute((r) => ({ ...r, banners: normalized }));
  };

  const handleDeleteBanner = (bannerId: string) => {
    if (!stageRoute) return;
    soundManager.playClick();
    const filtered = stageBanners.filter((b) => b.id !== bannerId);
    updateSelectedStageRoute((r) => ({ ...r, banners: filtered }));
  };

  const handleAutoDetectBanners = () => {
    if (!stageRoute) return;
    soundManager.playClick();
    const autoBanners = autoDetectRouteBanners(stageRoute);
    updateSelectedStageRoute((r) => ({ ...r, banners: autoBanners }));
  };

  const handleAutoFeedStations = () => {
    if (!stageRoute || !nutritionAnalysis) return;
    soundManager.playClick();
    updateSelectedStageRoute((r) => ({
      ...r,
      feedStationsKm: [...nutritionAnalysis.recommendedFeedStationsKm],
    }));
  };

  const handleAddStageFromRoute = (route: CourseRoute) => {
    soundManager.playClick();
    const seededRoute: CourseRoute = {
      ...route,
      banners:
        Array.isArray(route.banners) && route.banners.length > 0
          ? route.banners
          : autoDetectRouteBanners(route),
    };
    const nextNum = tour.stages.length + 1;
    const newStage: StageRaceStage = {
      id: `stage-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      stageNumber: nextNum,
      name: `Stage ${nextNum} · ${route.name}`,
      route: seededRoute,
    };
    commitTour({
      ...tour,
      stages: [...tour.stages, newStage],
    });
    setSelectedStageId(newStage.id);
    setShowAddStagePicker(false);
  };

  const handleMoveStage = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= tour.stages.length) return;
    soundManager.playClick();
    const copy = [...tour.stages];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    commitTour({ ...tour, stages: copy });
  };

  const isCurrentTourCustom = !isOfficialStageRacePresetId(tour.id);

  const handleCreateNewTour = () => {
    soundManager.playClick();
    const newTour = createEmptyCustomStageRace(savedCustomTours);
    setConfirmDeleteTourId(null);
    setStageErrors({});
    setSelectedStageId('');
    setStageRouteFilter('');
    setIsEditMode(true);
    setShowAddStagePicker(true);
    setJsonNotice({
      type: 'success',
      text: `Created "${newTour.name}" — pick routes on the left or upload .GPX files to add stages.`,
    });
    commitTour(newTour);
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        tourNameInputRef.current?.focus();
        tourNameInputRef.current?.select();
      });
    }
  };

  const handleSelectCustomTour = (customTour: StageRaceDefinition) => {
    soundManager.playClick();
    setConfirmDeleteTourId(null);
    setJsonNotice(null);
    setStageErrors((prev) => {
      const copy = { ...prev };
      for (const s of customTour.stages) delete copy[s.id];
      return copy;
    });
    const hydrated: StageRaceDefinition = {
      ...customTour,
      isCustom: true,
      stages: customTour.stages.map((s, idx) => ({
        ...s,
        stageNumber: idx + 1,
        route: s.route || loadedStageRoutesRef.current[s.id] || null,
      })),
    };
    commitTour(hydrated, { skipPersist: true });
    setSelectedStageId(hydrated.stages[0]?.id || '');
    setShowAddStagePicker(hydrated.stages.length === 0);
    hydrated.stages.forEach((st) => {
      if (!st.route && st.gpxUrl) {
        void loadStageFromGpxUrl(st);
      }
    });
  };

  const handleConfirmDeleteCustomTour = (tourId: string) => {
    soundManager.playClick();
    const deletedName = tour.name;
    onDeleteCustomTour?.(tourId);
    setConfirmDeleteTourId(null);

    const remainingCustom = savedCustomTours.filter((ct) => ct.id !== tourId);
    if (remainingCustom.length > 0) {
      const nextCustom = remainingCustom[0];
      handleSelectCustomTour(nextCustom);
    } else {
      const fallbackPreset = getDefaultTourPresetForDivision(tourDivision);
      handleSelectPreset(fallbackPreset);
    }
    setJsonNotice({
      type: 'success',
      text: `Deleted custom tour "${deletedName}".`,
    });
  };

  const handleUploadGpxStageFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;

    const files = Array.from(fileList).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    );
    e.target.value = '';

    const addedStages: StageRaceStage[] = [];
    const failures: string[] = [];
    const baseStageCount = tourRef.current.stages.length;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      try {
        const fileText = await file.text();
        const isJsonFile = /\.json$/i.test(file.name) || fileText.trim().startsWith('{');
        const baseName = file.name
          .replace(/\.(route\.|gpx\.)?(gpx|json)$/i, '')
          .replace(/[_-]+/g, ' ')
          .trim();
        const fallbackStageName =
          baseName || `Stage ${baseStageCount + addedStages.length + 1}`;
        const route = isJsonFile
          ? parseCourseRouteFromJson(fileText, { fallbackName: fallbackStageName })
          : buildCourseRouteFromGpxXml(fileText, fallbackStageName);
        const stageNum = baseStageCount + addedStages.length + 1;
        const stageId = `stage-${Date.now()}-${i}-${Math.floor(Math.random() * 1000)}`;
        loadedStageRoutesRef.current[stageId] = route;
        addedStages.push({
          id: stageId,
          stageNumber: stageNum,
          name: `Stage ${stageNum} · ${route.name}`,
          startLocation: route.startLocation,
          finishLocation: route.finishLocation,
          finishFeature: route.finishFeature,
          finishElevationM: route.finishElevationM,
          isSummitFinish: route.isSummitFinish,
          route,
        });
      } catch (err: any) {
        failures.push(`${file.name}: ${err?.message || 'invalid route file'}`);
      }
    }

    if (addedStages.length > 0) {
      soundManager.playClick();
      const current = tourRef.current;
      commitTour({
        ...current,
        stages: [...current.stages, ...addedStages],
      });
      setSelectedStageId(addedStages[0].id);
      setShowAddStagePicker(false);
    }

    if (failures.length > 0 && addedStages.length === 0) {
      setJsonNotice({
        type: 'error',
        text: `Failed to import GPX stage: ${failures[0]}`,
      });
    } else if (failures.length > 0) {
      setJsonNotice({
        type: 'error',
        text: `Added ${addedStages.length} GPX stage${addedStages.length === 1 ? '' : 's'}, skipped ${failures.length} (${failures[0]}).`,
      });
    } else if (addedStages.length > 0) {
      setJsonNotice({
        type: 'success',
        text: `Added ${addedStages.length} GPX stage${addedStages.length === 1 ? '' : 's'} to "${tourRef.current.name}".`,
      });
    }
  };

  const handleRemoveStage = (stageId: string) => {
    if (!isCurrentTourCustom && tour.stages.length <= 1) return;
    soundManager.playClick();
    const remaining = tour.stages.filter((s) => s.id !== stageId);
    commitTour({ ...tour, stages: remaining });
    if (remaining.length === 0) {
      setSelectedStageId('');
      setShowAddStagePicker(true);
    } else if (selectedStageId === stageId) {
      setSelectedStageId(remaining[0].id);
    }
  };

  const handleSelectPreset = (preset: StageRaceDefinition) => {
    soundManager.playClick();
    setConfirmDeleteTourId(null);
    const isSamePreset = tour.id === preset.id;
    setStageErrors((prev) => {
      const copy = { ...prev };
      for (const s of preset.stages) delete copy[s.id];
      return copy;
    });
    if (isSamePreset) {
      for (const s of preset.stages) {
        if (s.route) {
          loadedStageRoutesRef.current[s.id] = s.route;
        } else {
          delete loadedStageRoutesRef.current[s.id];
        }
      }
    }
    const fresh: StageRaceDefinition = {
      ...preset,
      isCustom: false,
      stages: preset.stages.map((s) => ({
        ...s,
        route:
          s.route ||
          (!isSamePreset && loadedStageRoutesRef.current[s.id]
            ? loadedStageRoutesRef.current[s.id]
            : null),
      })),
    };
    commitTour(fresh, { skipPersist: true });
    setSelectedStageId(fresh.stages[0]?.id || '');
    setShowAddStagePicker(false);
    fresh.stages.forEach((st) => {
      if (!st.route && st.gpxUrl) {
        void loadStageFromGpxUrl(st);
      }
    });
  };

  const handleExportTourJson = () => {
    soundManager.playClick();
    const jsonText = serializeStageRaceToJson(tour);
    const filename = buildStageRaceJsonFilename(tour.name);
    triggerJsonFileDownload(jsonText, filename);
    setJsonNotice({
      type: 'success',
      text: `Exported "${tour.name}" (${tour.stages.length} stages) as ${filename}`,
    });
  };

  const handleExportSelectedStageJson = () => {
    if (!selectedStage || !stageRoute) return;
    soundManager.playClick();
    const jsonText = serializeCourseRouteToJson(stageRoute);
    const filename = buildRouteJsonFilename(
      `${tour.name}-stage-${selectedStage.stageNumber}-${stageRoute.name}`
    );
    triggerJsonFileDownload(jsonText, filename);
    setJsonNotice({
      type: 'success',
      text: `Exported Stage ${selectedStage.stageNumber} ("${stageRoute.name}") as ${filename}`,
    });
  };

  const handleImportTourJsonFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fallbackName = file.name
      .replace(/\.(stage-race\.|route\.|gpx\.)?json$/i, '')
      .replace(/[_-]+/g, ' ')
      .trim();
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      if (!content) return;
      try {
        const parsedTour = parseStageRaceFromJson(content, {
          fallbackName: fallbackName || undefined,
        });
        const importedTour: StageRaceDefinition = {
          ...parsedTour,
          id: isOfficialStageRacePresetId(parsedTour.id)
            ? `custom-tour-${Date.now()}-${Math.floor(Math.random() * 10000)}`
            : parsedTour.id,
          isCustom: true,
        };
        soundManager.playClick();
        setConfirmDeleteTourId(null);
        for (const st of importedTour.stages) {
          if (st.route) {
            loadedStageRoutesRef.current[st.id] = st.route;
          }
        }
        commitTour(importedTour);
        setSelectedStageId(importedTour.stages[0]?.id || '');
        setShowAddStagePicker(importedTour.stages.length === 0);
        importedTour.stages.forEach((st) => {
          if (!st.route && st.gpxUrl) {
            void loadStageFromGpxUrl(st);
          }
        });
        setJsonNotice({
          type: 'success',
          text: `Imported & saved "${importedTour.name}" (${importedTour.stages.length} stages)`,
        });
      } catch (err: any) {
        setJsonNotice({
          type: 'error',
          text: err?.message || 'Failed to parse stage race JSON file.',
        });
      }
    };
    reader.onerror = () =>
      setJsonNotice({ type: 'error', text: 'Failed to read stage race JSON file from disk.' });
    reader.readAsText(file);
    e.target.value = '';
  };

  const allStagesReady =
    tour.stages.length > 0 && tour.stages.every((s) => s.route !== null);
  const anyStageLoading = Object.values(stageLoading).some(Boolean);
  const totalTourKm = Math.round(
    tour.stages.reduce((acc, s) => acc + (s.route?.totalDistanceKm || 0), 0) * 10
  ) / 10;
  const totalTourAscent = Math.round(
    tour.stages.reduce((acc, s) => acc + (s.route?.totalAscentMeters || 0), 0)
  );

  // SVG Profile geometry
  const svgW = 860;
  const svgH = 190;
  const padX = 36;
  const padTop = 32;
  const padBottom = 22;
  const minEle =
    profilePoints.length > 0
      ? Math.floor(Math.min(...profilePoints.map((p) => p.elevationM)) / 20) * 20 - 15
      : 0;
  const maxEle =
    profilePoints.length > 0
      ? Math.ceil(Math.max(...profilePoints.map((p) => p.elevationM)) / 20) * 20 + 25
      : 200;

  const getSvgX = (km: number) =>
    padX + (Math.max(0, Math.min(totalKm, km)) / Math.max(0.1, totalKm)) * (svgW - padX * 2);
  const getSvgY = (eleM: number) => {
    const range = Math.max(25, maxEle - minEle);
    const frac = (eleM - minEle) / range;
    return svgH - padBottom - frac * (svgH - padTop - padBottom);
  };

  const linePath = profilePoints
    .map(
      (p, i) =>
        `${i === 0 ? 'M' : 'L'} ${getSvgX(p.distanceKm).toFixed(1)} ${getSvgY(p.elevationM).toFixed(1)}`
    )
    .join(' ');
  const fillPath =
    profilePoints.length > 0
      ? `${linePath} L ${getSvgX(totalKm).toFixed(1)} ${getSvgY(minEle).toFixed(1)} L ${getSvgX(0).toFixed(1)} ${getSvgY(minEle).toFixed(1)} Z`
      : '';

  return (
    <div
      data-testid="stage-race-editor-modal"
      className="fixed inset-0 z-50 bg-[#070B14]/85 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
    >
      <div className="max-w-6xl w-full pixel-box-navy overflow-hidden relative z-10 shadow-2xl my-auto max-h-[95vh] flex flex-col text-slate-100">
        <div className="racing-stripe-bar flex-shrink-0" />
        <div className="p-4 flex-1 min-h-0 flex flex-col overflow-hidden">
          <input
            type="file"
            ref={tourJsonInputRef}
            onChange={handleImportTourJsonFile}
            accept=".json,application/json"
            className="hidden"
          />
          <input
            type="file"
            ref={gpxStageInputRef}
            onChange={(e) => void handleUploadGpxStageFiles(e)}
            accept=".gpx,.json,application/gpx+xml,application/json,text/xml"
            multiple
            className="hidden"
          />

          {/* Compact Single-Row Top Bar */}
          {(() => {
            const activePresetEntry = STAGE_RACE_PRESETS.find((item) => item.id === tour.id);
            const activeCustomEntry = !activePresetEntry
              ? savedCustomTours.find((item) => item.id === tour.id)
              : undefined;
            const selectValue = activePresetEntry
              ? activePresetEntry.id
              : activeCustomEntry
              ? activeCustomEntry.id
              : '__custom__';

            return (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2.5 pb-2.5 border-b-2 border-[#2C3B59] mb-2.5 flex-shrink-0">
                  <div className="flex items-center gap-2.5 flex-wrap min-w-0">
                    <label
                      htmlFor="stage-race-preset-select"
                      className="font-pixel text-[11px] text-[#00E5FF] uppercase tracking-wider whitespace-nowrap"
                    >
                      STAGE RACE:
                    </label>
                    <select
                      id="stage-race-preset-select"
                      data-testid="stage-race-preset-select"
                      aria-label="Select Stage Race Tour"
                      value={selectValue}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '__new__') {
                          handleCreateNewTour();
                          return;
                        }
                        const chosenCustom = savedCustomTours.find((item) => item.id === val);
                        if (chosenCustom) {
                          handleSelectCustomTour(chosenCustom);
                          return;
                        }
                        const chosenPreset = STAGE_RACE_PRESETS.find((item) => item.id === val);
                        if (chosenPreset) handleSelectPreset(chosenPreset.preset);
                      }}
                      title={
                        activePresetEntry?.description ||
                        activeCustomEntry?.description ||
                        'Select a saved custom tour, official preset, or create a new stage race'
                      }
                      className="pixel-btn text-xs sm:text-[13px] py-1.5 pl-2.5 pr-7 font-bold bg-[#0B0F1A] hover:bg-[#161E2E] text-[#FFD700] border-2 border-[#FFD700]/70 cursor-pointer focus:outline-none focus:border-[#00E5FF] max-w-[270px] sm:max-w-[340px]"
                    >
                      <option value="__new__">+ Create New Stage Race...</option>
                      {!activePresetEntry && !activeCustomEntry && (
                        <option value="__custom__" disabled>
                          {getTourBadgeEmoji(tour)} {tour.name || 'Custom Tour'} ({tour.stages.length}{' '}
                          {tour.stages.length === 1 ? 'Stage' : 'Stages'})
                        </option>
                      )}
                      {savedCustomTours.length > 0 && (
                        <optgroup label="Saved Custom Tours">
                          {savedCustomTours.map((ct) => {
                            const ctMeta = getUciCategoryMeta(
                              resolveUciRaceCategory({
                                uciCategory: ct.uciCategory,
                                id: ct.id,
                                name: ct.name,
                                stageCount: ct.stages.length,
                              }),
                              { isStageRace: true, division: tourDivision }
                            );
                            return (
                              <option key={ct.id} value={ct.id}>
                                {getTourBadgeEmoji(ct)} {ct.name} [{ctMeta.uciCode}] ({ct.stages.length}{' '}
                                {ct.stages.length === 1 ? 'Stage' : 'Stages'})
                              </option>
                            );
                          })}
                        </optgroup>
                      )}
                      <optgroup label="Official Stage Race Presets">
                        {STAGE_RACE_PRESETS.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.badgeEmoji} {item.shortLabel}
                            {item.recommendedDivision === 'womens' ? " · Women's" : ''}
                          </option>
                        ))}
                      </optgroup>
                    </select>

                    {/* Clean Tour Summary Badge */}
                    {(() => {
                      const activeUciMeta = getUciCategoryMeta(
                        resolveUciRaceCategory({
                          uciCategory: tour.uciCategory,
                          id: tour.id,
                          name: tour.name,
                          stageCount: tour.stages.length,
                        }),
                        { isStageRace: true, division: tourDivision }
                      );
                      return (
                        <span
                          className={`border px-2 py-1 font-mono text-xs font-bold whitespace-nowrap ${activeUciMeta.badgeClass}`}
                        >
                          {activeUciMeta.uciCode}
                        </span>
                      );
                    })()}
                    <span className="bg-[#121824] border border-[#2C3B59] px-2.5 py-1 font-mono text-xs text-slate-200 tabular-nums whitespace-nowrap">
                      {tour.stages.length} {tour.stages.length === 1 ? 'Stage' : 'Stages'} · {totalTourKm} km · +{totalTourAscent}m D+
                    </span>
                  </div>

                  {/* Subtle Edit Tour & Banners Toggle */}
                  <button
                    type="button"
                    data-testid="stage-race-edit-mode-toggle"
                    aria-pressed={isEditMode}
                    onClick={() => {
                      soundManager.playClick();
                      setIsEditMode((prev) => !prev);
                    }}
                    className={`border px-2.5 py-1 font-mono text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      isEditMode
                        ? 'border-[#00E5FF] bg-[#00E5FF]/15 text-[#00E5FF] hover:bg-[#00E5FF]/25'
                        : 'border-[#2C3B59] bg-[#121824] text-slate-300 hover:text-white hover:border-slate-400'
                    }`}
                  >
                    {isEditMode ? 'Edit Tour & Banners · ON' : 'Edit Tour & Banners'}
                  </button>
                </div>

                {/* Dedicated Edit Mode Toolbar */}
                {isEditMode && (
                  <div
                    data-testid="stage-race-edit-toolbar"
                    className="mb-2.5 p-2 bg-[#121824] border-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-2 flex-shrink-0"
                  >
                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                      {/* Flag / Badge Picker */}
                      <div className="relative" ref={flagPickerRef}>
                        <button
                          type="button"
                          data-testid="stage-race-flag-picker-btn"
                          onClick={() => {
                            soundManager.playClick();
                            setFlagSearch('');
                            setCustomEmojiInput('');
                            setShowFlagPicker((prev) => !prev);
                          }}
                          title="Choose a country flag or icon badge for this Stage Race"
                          aria-label="Choose Stage Race Flag"
                          aria-expanded={showFlagPicker}
                          className="h-[30px] px-2 bg-[#0B0F1A] hover:bg-[#161E2E] border border-[#2C3B59] hover:border-[#00E5FF] text-sm flex items-center gap-1 cursor-pointer focus:outline-none focus:border-[#00E5FF]"
                        >
                          <span className="leading-none">{getTourBadgeEmoji(tour)}</span>
                          <span className="text-[10px] font-mono text-slate-400">▾</span>
                        </button>

                        {showFlagPicker && (
                          <div
                            data-testid="stage-race-flag-picker-popover"
                            className="absolute left-0 top-full mt-1.5 z-50 w-[300px] sm:w-[340px] bg-[#121824] border-2 border-[#00E5FF] shadow-[5px_5px_0px_#070B14] p-2.5 flex flex-col gap-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-pixel text-[10px] text-[#00E5FF] uppercase tracking-wider">
                                TOUR FLAG / BADGE
                              </span>
                              <button
                                type="button"
                                onClick={() => setShowFlagPicker(false)}
                                className="text-xs font-mono text-slate-400 hover:text-white px-1 cursor-pointer"
                                aria-label="Close flag picker"
                              >
                                ×
                              </button>
                            </div>

                            <input
                              type="text"
                              data-testid="stage-race-flag-search-input"
                              value={flagSearch}
                              onChange={(e) => setFlagSearch(e.target.value)}
                              placeholder="Search country (e.g. France, AUS, USA)..."
                              autoFocus
                              className="w-full px-2 py-1 bg-[#0B0F1A] border border-[#2C3B59] focus:border-[#00E5FF] focus:outline-none font-mono text-xs text-slate-100"
                            />

                            <div className="grid grid-cols-4 gap-1 max-h-48 overflow-y-auto cp-scrollbar pr-0.5">
                              {filteredBadgeOptions.map((opt) => {
                                const isSelected = getTourBadgeEmoji(tour) === opt.emoji;
                                return (
                                  <button
                                    key={`${opt.code}-${opt.emoji}`}
                                    type="button"
                                    data-testid={`stage-race-flag-opt-${opt.code.toLowerCase()}`}
                                    title={opt.label}
                                    onClick={() => {
                                      soundManager.playClick();
                                      commitTour({ ...tour, badgeEmoji: opt.emoji });
                                      setShowFlagPicker(false);
                                    }}
                                    className={`px-1.5 py-1 border font-mono text-xs flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                                      isSelected
                                        ? 'bg-[#00E5FF]/20 border-[#00E5FF] text-white font-bold'
                                        : 'bg-[#1A2234] hover:bg-[#243049] border-[#2C3B59] text-slate-200'
                                    }`}
                                  >
                                    <span className="text-sm leading-none">{opt.emoji}</span>
                                    <span className="text-[10px] text-slate-300">{opt.code}</span>
                                  </button>
                                );
                              })}
                              {filteredBadgeOptions.length === 0 && (
                                <div className="col-span-4 py-3 text-center font-mono text-xs text-slate-400">
                                  No matching country — paste any flag below.
                                </div>
                              )}
                            </div>

                            <div className="pt-1.5 border-t border-[#2C3B59] flex items-center gap-1.5">
                              <input
                                type="text"
                                data-testid="stage-race-custom-emoji-input"
                                value={customEmojiInput}
                                onChange={(e) => setCustomEmojiInput(e.target.value)}
                                placeholder="Or paste any flag/emoji..."
                                maxLength={8}
                                className="flex-1 min-w-0 px-2 py-1 bg-[#0B0F1A] border border-[#2C3B59] focus:border-[#00E5FF] focus:outline-none font-mono text-xs text-slate-100"
                              />
                              <button
                                type="button"
                                disabled={!customEmojiInput.trim()}
                                onClick={() => {
                                  const val = customEmojiInput.trim();
                                  if (!val) return;
                                  soundManager.playClick();
                                  commitTour({ ...tour, badgeEmoji: val });
                                  setShowFlagPicker(false);
                                }}
                                className="px-2 py-1 bg-[#00E5FF] hover:bg-[#33ECFF] disabled:opacity-40 text-[#121824] font-pixel text-[10px] font-bold cursor-pointer whitespace-nowrap"
                              >
                                SET
                              </button>
                              {tour.badgeEmoji && tour.badgeEmoji !== DEFAULT_TOUR_BADGE && (
                                <button
                                  type="button"
                                  title="Reset to default badge"
                                  onClick={() => {
                                    soundManager.playClick();
                                    commitTour({ ...tour, badgeEmoji: DEFAULT_TOUR_BADGE });
                                    setShowFlagPicker(false);
                                  }}
                                  className="px-1.5 py-1 bg-[#243049] hover:bg-[#2F3E5E] text-slate-200 border border-[#3A4D73] font-mono text-xs cursor-pointer"
                                >
                                  Reset
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </div>

                      <input
                        ref={tourNameInputRef}
                        type="text"
                        data-testid="stage-race-tour-name-input"
                        value={tour.name}
                        placeholder="Enter Stage Race Name..."
                        onChange={(e) => commitTour({ ...tour, name: e.target.value })}
                        className="font-pixel text-[13px] text-[#FFD700] bg-[#0B0F1A] border border-[#2C3B59] px-2 py-1 min-w-[200px] sm:min-w-[260px] focus:outline-none focus:border-[#00E5FF]"
                      />
                      <div
                        role="group"
                        aria-label="Tour UCI Race Category"
                        className="inline-flex flex-wrap items-center gap-1"
                      >
                        {UCI_RACE_CATEGORY_OPTIONS.map((cat) => {
                          const resolvedCurrent = resolveUciRaceCategory({
                            uciCategory: tour.uciCategory,
                            id: tour.id,
                            name: tour.name,
                            stageCount: tour.stages.length,
                          });
                          const meta = getUciCategoryMeta(cat, {
                            isStageRace: true,
                            division: tourDivision,
                          });
                          const isActive = resolvedCurrent === cat;
                          return (
                            <button
                              key={cat}
                              type="button"
                              data-testid={`stage-race-editor-uci-${cat}`}
                              aria-pressed={isActive}
                              onClick={() => {
                                soundManager.playClick();
                                commitTour({ ...tour, uciCategory: cat });
                              }}
                              className={`px-2 py-1 text-[11px] font-mono font-bold border cursor-pointer whitespace-nowrap transition-colors ${
                                isActive
                                  ? `${meta.badgeClass} ring-1 ring-current`
                                  : 'bg-[#0B0F1A] text-slate-400 border-[#2C3B59] hover:text-slate-100 hover:border-[#49618C]'
                              }`}
                            >
                              {meta.label} · {meta.uciCode}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        data-testid="stage-race-new-tour-btn"
                        onClick={handleCreateNewTour}
                        title="Create a brand-new empty custom stage race from scratch"
                        className="pixel-btn text-xs py-1 px-2.5 bg-[#00E5FF] hover:bg-[#33ECFF] text-[#121824] font-bold cursor-pointer whitespace-nowrap"
                      >
                        + New Tour
                      </button>
                      {activePresetEntry && (
                        <button
                          type="button"
                          data-testid="stage-race-reload-preset-btn"
                          onClick={() => handleSelectPreset(activePresetEntry.preset)}
                          title={`Reload default GPX stages for ${activePresetEntry.shortLabel}`}
                          className="pixel-btn text-xs py-1 px-2.5 bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] border border-[#3A4D73] font-bold cursor-pointer whitespace-nowrap"
                        >
                          Reload
                        </button>
                      )}
                      {activeCustomEntry && (
                        confirmDeleteTourId === tour.id ? (
                          <span className="inline-flex items-center gap-1 bg-[#E52521]/20 border border-[#E52521] px-2 py-0.5 text-xs font-mono">
                            <span className="text-rose-200 whitespace-nowrap">Delete tour?</span>
                            <button
                              type="button"
                              data-testid="stage-race-confirm-delete-tour-btn"
                              onClick={() => handleConfirmDeleteCustomTour(tour.id)}
                              className="px-1.5 py-0.5 bg-[#E52521] hover:bg-[#F43F3B] text-white font-bold cursor-pointer whitespace-nowrap"
                            >
                              Yes
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                soundManager.playClick();
                                setConfirmDeleteTourId(null);
                              }}
                              className="px-1.5 py-0.5 bg-[#243049] hover:bg-[#2F3E5E] text-slate-200 border border-[#3A4D73] cursor-pointer whitespace-nowrap"
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            data-testid="stage-race-delete-tour-btn"
                            onClick={() => {
                              soundManager.playClick();
                              setConfirmDeleteTourId(tour.id);
                            }}
                            title={`Delete saved custom tour "${activeCustomEntry.name}"`}
                            className="pixel-btn text-xs py-1 px-2.5 bg-[#E52521]/20 hover:bg-[#E52521]/35 text-rose-300 border border-[#E52521]/70 font-bold cursor-pointer whitespace-nowrap"
                          >
                            Delete
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        data-testid="stage-race-import-json-btn"
                        onClick={() => tourJsonInputRef.current?.click()}
                        title="Import a previously exported Stage Race or Course Route (.json)"
                        className="pixel-btn text-xs py-1 px-2.5 bg-[#243049] hover:bg-[#2F3E5E] text-emerald-300 border border-emerald-500/60 font-bold cursor-pointer whitespace-nowrap"
                      >
                        Import .JSON
                      </button>
                      <button
                        type="button"
                        data-testid="stage-race-export-json-btn"
                        disabled={!allStagesReady || anyStageLoading}
                        onClick={handleExportTourJson}
                        title="Download this entire Stage Race (all stages, surfaces, laps, KOM/Sprint banners, feed zones, and full GPS coordinates) as a single .json file"
                        className="pixel-btn text-xs py-1 px-2.5 bg-[#243049] hover:bg-[#2F3E5E] disabled:opacity-45 text-emerald-300 border border-emerald-500/70 font-bold cursor-pointer whitespace-nowrap"
                      >
                        Export Tour .JSON
                      </button>
                    </div>
                  </div>
                )}
              </>
            );
          })()}

          {jsonNotice && (
            <div
              className={`mb-2 px-3 py-1.5 border text-xs font-mono flex items-center justify-between gap-2 flex-shrink-0 ${
                jsonNotice.type === 'error'
                  ? 'bg-[#E52521]/20 border-[#E52521] text-rose-200'
                  : 'bg-emerald-950/80 border-emerald-500/70 text-emerald-200'
              }`}
            >
              <span>{jsonNotice.text}</span>
              <button
                type="button"
                onClick={() => setJsonNotice(null)}
                className="text-slate-300 hover:text-white px-1 cursor-pointer"
              >
                ×
              </button>
            </div>
          )}

          {/* Main 2-Pane Body */}
          <div className="flex-1 min-h-0 flex flex-col gap-2.5 overflow-hidden">
            {tour.id === 'tour-de-france-femmes-2026' && (
              <div
                data-testid="tdff-2026-banner"
                className="relative border-2 border-[#2C3B59] overflow-hidden shadow-sm flex-shrink-0 bg-gradient-to-b from-[#1e4e8c] via-[#4a90c8] to-[#2f6707] h-20 sm:h-24"
              >
                <div
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-6 h-12 bg-gradient-to-t from-[#365f3b]/80 via-[#4e7a56]/55 to-transparent"
                  style={{ clipPath: 'polygon(0 100%, 0 58%, 16% 32%, 34% 55%, 54% 18%, 74% 48%, 90% 28%, 100% 45%, 100% 100%)' }}
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[#1f4d18] to-[#3f7c4c]"
                  style={{ clipPath: 'polygon(0 100%, 0 42%, 22% 24%, 46% 48%, 68% 22%, 88% 40%, 100% 28%, 100% 100%)' }}
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#070B14]/90 via-black/25 to-transparent flex flex-col justify-end p-2 text-white">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-pixel text-[10px] bg-[#FFD700] text-[#121824] border border-[#070B14] px-1.5 py-0.5 font-bold">
                      TDFF 2026
                    </span>
                    <span className="font-pixel text-[10px] text-[#FFD700]">
                      9 STAGES · LAUSANNE, BURGUNDY, MONT VENTOUX HC &amp; NICE
                    </span>
                  </div>
                  <div className="font-mono text-[12px] font-bold truncate drop-shadow mt-0.5 text-slate-100">
                    Lausanne · Genève · Poligny · Dijon · Beaujolais · Tournon · Mont Ventoux · Nice
                  </div>
                </div>
              </div>
            )}
            <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-3 overflow-y-auto cp-scrollbar lg:overflow-hidden">
            {/* Left Rail: Stages Roster */}
            <div className="w-full lg:w-72 flex-shrink-0 flex flex-col gap-2 overflow-y-auto cp-scrollbar pr-1">
              <div className="flex items-center justify-between">
                <span className="font-pixel text-[11px] text-[#00E5FF] uppercase">
                  STAGES ({tour.stages.length})
                </span>
                {isEditMode && (
                  <button
                    type="button"
                    onClick={() => {
                      soundManager.playClick();
                      setShowAddStagePicker((p) => !p);
                    }}
                    className="pixel-btn text-[11px] py-1 px-2 bg-[#00E5FF] hover:bg-[#33ECFF] text-[#121824] font-bold cursor-pointer whitespace-nowrap"
                  >
                    + ADD STAGE
                  </button>
                )}
              </div>

              {isEditMode && showAddStagePicker && (
                <div
                  data-testid="stage-race-add-stage-picker"
                  className="p-2 bg-[#0B0F1A] border-2 border-[#00E5FF]/70 flex flex-col gap-1.5"
                >
                  <div className="font-pixel text-[10px] text-[#00E5FF]">
                    PICK ROUTE FOR STAGE {tour.stages.length + 1}:
                  </div>
                  <button
                    type="button"
                    data-testid="stage-race-picker-upload-gpx-btn"
                    onClick={() => {
                      soundManager.playClick();
                      gpxStageInputRef.current?.click();
                    }}
                    className="w-full pixel-btn px-2 py-1.5 text-xs font-bold bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] cursor-pointer whitespace-nowrap"
                  >
                    ↑ Upload .GPX File(s) as Stage
                  </button>
                  {availableAddRoutes.length > 6 && (
                    <input
                      type="text"
                      value={stageRouteFilter}
                      onChange={(e) => setStageRouteFilter(e.target.value)}
                      placeholder="Filter routes..."
                      className="w-full bg-[#121824] border border-[#2C3B59] px-2 py-1 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#00E5FF]"
                    />
                  )}
                  <div className="max-h-52 overflow-y-auto cp-scrollbar space-y-1 pr-0.5">
                    {filteredAddRoutes.length === 0 ? (
                      <div className="text-xs font-mono text-slate-400 py-2 text-center">
                        No matching courses found.
                      </div>
                    ) : (
                      filteredAddRoutes.map((r) => {
                        const sf = formatStartFinishSummary(r);
                        return (
                          <button
                            key={r.id}
                            type="button"
                            onClick={() => handleAddStageFromRoute(r)}
                            className="w-full text-left px-2 py-1 text-xs font-mono bg-[#121824] hover:bg-[#243049] border border-[#2C3B59] hover:border-[#FFD700] flex items-center justify-between gap-1 cursor-pointer text-slate-100"
                          >
                            <span className="min-w-0">
                              <span className="truncate font-bold block">{r.name}</span>
                              {sf && (
                                <span className="truncate text-[11px] text-[#FFD700] block">
                                  {sf}{r.isSummitFinish ? ' · ▲ Summit' : ''}
                                </span>
                              )}
                            </span>
                            <span className="text-slate-400 shrink-0 tabular-nums">
                              {r.totalDistanceKm}km
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              <div className="space-y-2">
                {tour.stages.length === 0 && (
                  <div className="p-3 bg-[#121824] border-2 border-dashed border-[#2C3B59] text-center font-mono text-xs text-slate-400">
                    No stages added yet. Choose a course above or upload a .GPX file to add Stage 1.
                  </div>
                )}
                {tour.stages.map((st, idx) => {
                  const isSelected = st.id === selectedStage?.id;
                  const isLoading = Boolean(stageLoading[st.id]);
                  const errorMsg = stageErrors[st.id];
                  const banners = st.route ? resolveRouteBanners(st.route) : [];
                  const komCnt = banners.filter((b) => b.type === 'kom').length;
                  const sprCnt = banners.filter((b) => b.type === 'sprint').length;
                  const fzCnt = st.route ? resolveCourseFeedStations(st.route).length : 0;
                  const finInfo = st.route ? resolveStageFinishPoints(st.route) : null;
                  const displayTitle = getStageDisplayTitle(st, tour.name);
                  const startFinish = formatStartFinishSummary(st.route || st);
                  const showSeparateStartFinish = Boolean(
                    startFinish &&
                    normalizeRouteToken(startFinish) !== normalizeRouteToken(displayTitle)
                  );
                  const summitHighlight = formatSummitFinishHighlight(st.route || st);

                  return (
                    <div
                      key={st.id}
                      onClick={() => {
                        soundManager.playClick();
                        setSelectedStageId(st.id);
                      }}
                      className={`p-2.5 cursor-pointer transition-all ${
                        isSelected
                          ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[2px_2px_0px_#070B14]'
                          : 'bg-[#121824] hover:bg-[#1C263B] border-2 border-[#2C3B59] hover:border-[#00E5FF]/60'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <div className="min-w-0 flex-1">
                          <div className="font-mono text-[13px] font-bold text-slate-100 truncate">
                            <span className="text-[#00E5FF]">Stage {st.stageNumber}</span>
                            <span className="text-slate-500 mx-1">·</span>
                            <span className={isSelected ? 'text-[#FFD700]' : 'text-slate-100'}>
                              {displayTitle}
                            </span>
                          </div>
                          {(showSeparateStartFinish || summitHighlight) && (
                            <div className="font-mono text-[11px] mt-0.5 flex flex-wrap items-center gap-x-1.5 leading-snug">
                              {showSeparateStartFinish && (
                                <span className="font-semibold text-[#FFD700]">
                                  {startFinish}
                                </span>
                              )}
                              {summitHighlight && (
                                <span className="font-bold text-rose-400">
                                  {summitHighlight}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        {isEditMode && (
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleMoveStage(idx, -1);
                              }}
                              className="px-1.5 py-0.5 text-[11px] bg-[#1A2234] hover:bg-[#2F3E5E] text-slate-200 disabled:opacity-30 border border-[#3A4D73] cursor-pointer"
                              title="Move stage earlier"
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              disabled={idx === tour.stages.length - 1}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleMoveStage(idx, 1);
                              }}
                              className="px-1.5 py-0.5 text-[11px] bg-[#1A2234] hover:bg-[#2F3E5E] text-slate-200 disabled:opacity-30 border border-[#3A4D73] cursor-pointer"
                              title="Move stage later"
                            >
                              ↓
                            </button>
                            {(tour.stages.length > 1 || isCurrentTourCustom) && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleRemoveStage(st.id);
                                }}
                                className="px-1.5 py-0.5 text-[11px] bg-[#E52521]/20 hover:bg-[#E52521]/40 text-rose-300 border border-[#E52521]/70 cursor-pointer"
                                title="Remove stage"
                              >
                                ×
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {isLoading && (
                        <div className="mt-1.5 text-xs font-mono text-[#00E5FF] animate-pulse">
                          Downloading GPX telemetry from GitHub...
                        </div>
                      )}

                      {errorMsg && (
                        <div className="mt-1.5 text-xs font-mono text-rose-400 space-y-1">
                          <div>{errorMsg}</div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void loadStageFromGpxUrl(st);
                            }}
                            className="px-2 py-0.5 bg-[#E52521] text-white text-[11px] font-bold cursor-pointer whitespace-nowrap"
                          >
                            Retry Download
                          </button>
                        </div>
                      )}

                      {st.route && (
                        <div className="mt-1.5 font-mono text-xs text-slate-300 tabular-nums">
                          <span className="font-bold text-slate-100">
                            {st.route.totalDistanceKm} km
                          </span>{' '}
                          · +{st.route.totalAscentMeters}m D+
                          <div className="text-[11px] text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                            <span>{komCnt} KOM</span>
                            <span>· {sprCnt} Spr</span>
                            {fzCnt > 0 && <span>· {fzCnt} Feed</span>}
                            {finInfo && (
                              <span
                                className={`font-bold px-1 border whitespace-nowrap ${
                                  finInfo.finishPointsType === 'kom'
                                    ? 'bg-[#E52521]/20 text-rose-300 border-[#E52521]/60'
                                    : finInfo.finishPointsType === 'sprint'
                                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/60'
                                    : 'bg-[#1A2234] text-slate-300 border-[#2C3B59]'
                                }`}
                              >
                                {finInfo.finishPointsType === 'kom'
                                  ? `KOM ${KOM_CATEGORY_LABELS[finInfo.finishKomCategory || 'cat3']}`
                                  : finInfo.finishPointsType === 'sprint'
                                  ? 'Sprint Pts'
                                  : 'GC Only'}
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right Workspace: Stage Preview (Play Mode) or Stage Profile + Banner Editor (Edit Mode) */}
            <div className="flex-1 min-w-0 flex flex-col gap-2.5 overflow-y-auto cp-scrollbar pr-1">
              {!selectedStage ? (
                <div
                  data-testid="stage-race-empty-workspace"
                  className="p-6 sm:p-8 bg-[#121824] border-2 border-[#2C3B59] flex flex-col items-center justify-center text-center gap-4 my-auto"
                >
                  <div className="font-pixel text-sm sm:text-base text-[#FFD700] tracking-wider">
                    NEW CUSTOM STAGE RACE READY
                  </div>
                  <p className="font-mono text-[13px] text-slate-300 max-w-lg leading-relaxed">
                    Name your tour in the top bar, then build your stage lineup. Every edit is saved
                    automatically to your local Tour dropdown.
                  </p>
                  <div className="w-full max-w-md bg-[#0B0F1A] border border-[#2C3B59] p-3 text-left font-mono text-xs text-slate-300 space-y-1.5">
                    <div>
                      <span className="text-[#00E5FF] font-bold">1.</span> Pick any saved, built-in,
                      or preset course from the <b className="text-slate-100">Stage Picker</b> on the left
                    </div>
                    <div>
                      <span className="text-[#00E5FF] font-bold">2.</span> Or upload one or more local{' '}
                      <b className="text-[#FFD700]">.GPX</b> files directly as stages
                    </div>
                    <div>
                      <span className="text-[#00E5FF] font-bold">3.</span> Reorder stages and place
                      KOM summits, Intermediate Sprints &amp; Feed Zones
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    {(!isEditMode || !showAddStagePicker) && (
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          setIsEditMode(true);
                          setShowAddStagePicker(true);
                        }}
                        className="pixel-btn text-xs py-2 px-3.5 bg-[#00E5FF] hover:bg-[#33ECFF] text-[#121824] font-bold cursor-pointer whitespace-nowrap"
                      >
                        + Open Route Picker
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="stage-race-upload-gpx-stage-btn"
                      onClick={() => {
                        soundManager.playClick();
                        gpxStageInputRef.current?.click();
                      }}
                      className="pixel-btn text-xs py-2 px-3.5 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold cursor-pointer whitespace-nowrap"
                    >
                      ↑ Upload .GPX Stage(s)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        soundManager.playClick();
                        tourJsonInputRef.current?.click();
                      }}
                      className="pixel-btn text-xs py-2 px-3.5 bg-[#243049] hover:bg-[#2F3E5E] text-emerald-300 border border-emerald-500/60 font-bold cursor-pointer whitespace-nowrap"
                    >
                      ↑ Import Tour .JSON
                    </button>
                  </div>
                </div>
              ) : stageLoading[selectedStage.id] ? (
                <div className="p-10 bg-[#121824] border-2 border-[#2C3B59] text-center font-mono text-[13px] text-[#00E5FF]">
                  Loading GPX profile for <b>{selectedStage.name}</b>...
                </div>
              ) : !stageRoute ? (
                <div className="p-8 bg-[#121824] border-2 border-[#E52521] text-center font-mono text-[13px] text-rose-300 space-y-3">
                  <div>
                    {stageErrors[selectedStage.id] ||
                      'This stage does not have loaded GPX data yet.'}
                  </div>
                  {selectedStage.gpxUrl && (
                    <button
                      type="button"
                      onClick={() => void loadStageFromGpxUrl(selectedStage)}
                      className="pixel-btn px-3 py-1.5 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824] font-bold cursor-pointer whitespace-nowrap"
                    >
                      Retry Fetching Official GPX
                    </button>
                  )}
                </div>
              ) : (
                <>
                  {(() => {
                    const selectedDisplayTitle = getStageDisplayTitle(selectedStage, tour.name);
                    const selectedStartFinish = formatStartFinishSummary(
                      stageRoute.startLocation ? stageRoute : selectedStage
                    );
                    const showSeparateSelectedSF = Boolean(
                      selectedStartFinish &&
                        normalizeRouteToken(selectedStartFinish) !==
                          normalizeRouteToken(selectedDisplayTitle)
                    );
                    const selectedSummitHighlight = formatSummitFinishHighlight(
                      stageRoute.isSummitFinish ? stageRoute : selectedStage
                    );
                    const komCount = stageBanners.filter((b) => b.type === 'kom').length;
                    const sprintCount = stageBanners.filter((b) => b.type === 'sprint').length;

                    return isEditMode ? (
                      /* Edit Mode: Editable Stage Header + Quick Actions */
                      <div className="p-2.5 bg-[#121824] border-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-pixel text-[13px] text-[#00E5FF] whitespace-nowrap">
                              STAGE {selectedStage.stageNumber}:
                            </span>
                            <input
                              type="text"
                              aria-label="Stage Name"
                              value={selectedStage.name}
                              onChange={(e) => {
                                const nextName = e.target.value;
                                commitTour({
                                  ...tour,
                                  stages: tour.stages.map((s) =>
                                    s.id === selectedStage.id ? { ...s, name: nextName } : s
                                  ),
                                });
                              }}
                              className="font-pixel text-[13px] text-[#FFD700] bg-[#0B0F1A] border border-[#2C3B59] px-1.5 py-0.5 min-w-[200px] flex-1 max-w-md focus:outline-none focus:border-[#00E5FF]"
                            />
                          </div>
                          {(showSeparateSelectedSF || selectedSummitHighlight) && (
                            <div className="font-mono text-xs font-bold flex flex-wrap items-center gap-x-2 mt-0.5 tabular-nums">
                              {showSeparateSelectedSF && (
                                <span className="text-[#00E5FF]">{selectedStartFinish}</span>
                              )}
                              {selectedSummitHighlight && (
                                <span className="text-rose-400">{selectedSummitHighlight}</span>
                              )}
                            </div>
                          )}
                          <div className="font-mono text-xs text-slate-400 tabular-nums mt-0.5">
                            {stageRoute.totalDistanceKm} km · +{stageRoute.totalAscentMeters}m D+ · Est.{' '}
                            {nutritionAnalysis
                              ? formatDurationMinutes(nutritionAnalysis.expectedMinutes)
                              : '—'}{' '}
                            · {komCount} KOM · {sprintCount} Sprint · {stageFeedStations.length} Feed Zone
                            {stageFeedStations.length === 1 ? '' : 's'}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={handleAutoDetectBanners}
                            className="pixel-btn text-[11px] py-1 px-2 bg-[#E52521] hover:bg-[#F43F3B] text-white font-bold cursor-pointer whitespace-nowrap"
                          >
                            Auto-Detect KOM &amp; Sprints
                          </button>
                          <button
                            type="button"
                            onClick={handleAutoFeedStations}
                            className="pixel-btn text-[11px] py-1 px-2 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold cursor-pointer whitespace-nowrap"
                          >
                            Auto Feed Zones
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              soundManager.playClick();
                              onOpenStageRouteEditor(selectedStage.id, stageRoute);
                            }}
                            className="pixel-btn text-[11px] py-1 px-2 bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] border border-[#3A4D73] font-bold cursor-pointer whitespace-nowrap"
                          >
                            Edit Surfaces &amp; Scenery
                          </button>
                          <button
                            type="button"
                            data-testid="stage-race-export-stage-json-btn"
                            onClick={handleExportSelectedStageJson}
                            title="Export this individual stage route (including surfaces, banners, feed zones, and GPS coordinates) as a standalone .route.json file"
                            className="pixel-btn text-[11px] py-1 px-2 bg-[#243049] hover:bg-[#2F3E5E] text-emerald-300 border border-emerald-500/70 font-bold cursor-pointer whitespace-nowrap"
                          >
                            Stage .JSON
                          </button>
                        </div>
                      </div>
                    ) : (
                      /* Play Mode: Clean Stage Preview Header */
                      <div
                        data-testid="stage-race-play-preview-header"
                        className="p-3 bg-[#121824] border-2 border-[#2C3B59] flex flex-col gap-1.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <h2 className="font-pixel text-[15px] sm:text-[17px] text-[#FFD700] truncate">
                              Stage {selectedStage.stageNumber}: {selectedDisplayTitle}
                            </h2>
                            {showSeparateSelectedSF && (
                              <div className="font-mono text-xs font-semibold text-[#00E5FF] mt-0.5">
                                {selectedStartFinish}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                            {selectedSummitHighlight && (
                              <span className="px-2 py-0.5 border border-rose-500/60 bg-rose-950/50 text-rose-300 font-mono text-[11px] font-bold whitespace-nowrap">
                                {selectedSummitHighlight}
                              </span>
                            )}
                            {resolvedStageFinish && (
                              <span
                                className={`px-2 py-0.5 border font-mono text-[11px] font-bold whitespace-nowrap ${
                                  resolvedStageFinish.finishPointsType === 'kom'
                                    ? 'bg-[#E52521]/20 text-rose-300 border-[#E52521]/60'
                                    : resolvedStageFinish.finishPointsType === 'sprint'
                                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/60'
                                    : 'bg-[#1A2234] text-slate-300 border-[#2C3B59]'
                                }`}
                              >
                                {resolvedStageFinish.finishPointsType === 'kom'
                                  ? `Finish: KOM ${KOM_CATEGORY_LABELS[resolvedStageFinish.finishKomCategory || 'cat3']}`
                                  : resolvedStageFinish.finishPointsType === 'sprint'
                                  ? 'Finish: Sprint Pts'
                                  : 'Finish: GC Only'}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="font-mono text-xs sm:text-[13px] text-slate-300 tabular-nums">
                          {stageRoute.totalDistanceKm} km · +{stageRoute.totalAscentMeters}m D+ · Est.{' '}
                          {nutritionAnalysis
                            ? formatDurationMinutes(nutritionAnalysis.expectedMinutes)
                            : '—'}{' '}
                          · {komCount} KOM · {sprintCount} Sprint
                          {stageFeedStations.length > 0 ? ` · ${stageFeedStations.length} Feed` : ''}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Edit Mode: Placement Mode Controls */}
                  {isEditMode && (
                    <div className="p-2.5 bg-[#0B0F1A] border-2 border-[#2C3B59] flex flex-wrap items-center gap-2 text-[13px] font-mono">
                      <span className="font-pixel text-[11px] text-[#FFD700]">
                        CLICK PROFILE TO PLACE:
                      </span>
                      <button
                        type="button"
                        onClick={() => setClickMode('kom')}
                        className={`px-2.5 py-1 text-xs font-bold border cursor-pointer whitespace-nowrap flex items-center gap-1.5 ${
                          clickMode === 'kom'
                            ? 'bg-[#E52521] text-white border-[#070B14] shadow-xs'
                            : 'bg-[#1A2234] text-slate-200 border-[#2C3B59] hover:border-[#00E5FF]'
                        }`}
                      >
                        <span className="w-2 h-2 rounded-full bg-rose-400 inline-block" />
                        <span>KOM Banner</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setClickMode('sprint')}
                        className={`px-2.5 py-1 text-xs font-bold border cursor-pointer whitespace-nowrap flex items-center gap-1.5 ${
                          clickMode === 'sprint'
                            ? 'bg-emerald-600 text-white border-[#070B14] shadow-xs'
                            : 'bg-[#1A2234] text-slate-200 border-[#2C3B59] hover:border-[#00E5FF]'
                        }`}
                      >
                        <span className="w-2 h-2 rounded-full bg-emerald-400 inline-block" />
                        <span>Sprint Banner</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setClickMode('feed')}
                        className={`px-2.5 py-1 text-xs font-bold border cursor-pointer whitespace-nowrap flex items-center gap-1.5 ${
                          clickMode === 'feed'
                            ? 'bg-[#FFD700] text-[#121824] border-[#070B14] shadow-xs'
                            : 'bg-[#1A2234] text-slate-200 border-[#2C3B59] hover:border-[#00E5FF]'
                        }`}
                      >
                        <span className="w-2 h-2 rounded-full bg-amber-400 inline-block" />
                        <span>Feed Station</span>
                      </button>

                      {clickMode === 'kom' && (
                        <select
                          value={komCategory}
                          onChange={(e) => setKomCategory(e.target.value as KomCategory)}
                          className="bg-[#121824] border border-[#E52521] px-2 py-1 text-xs font-bold text-rose-300"
                        >
                          {(['hc', 'cat1', 'cat2', 'cat3', 'cat4'] as KomCategory[]).map((cat) => (
                            <option key={cat} value={cat}>
                              {KOM_CATEGORY_LABELS[cat]} (Top{' '}
                              {KOM_POINTS_BY_CATEGORY[cat].length}:{' '}
                              {KOM_POINTS_BY_CATEGORY[cat].join('-')} pts)
                            </option>
                          ))}
                        </select>
                      )}

                      {clickMode !== 'feed' && (
                        <input
                          type="text"
                          value={bannerNameInput}
                          onChange={(e) => setBannerNameInput(e.target.value)}
                          placeholder={
                            clickMode === 'kom'
                              ? 'Optional KOM summit name...'
                              : 'Optional Sprint name...'
                          }
                          className="flex-1 min-w-[160px] bg-[#121824] border border-[#2C3B59] text-slate-100 placeholder:text-slate-500 px-2 py-1 text-xs focus:outline-none focus:border-[#00E5FF]"
                        />
                      )}
                    </div>
                  )}

                  {/* SVG Elevation Profile (Unobstructed Preview in Play Mode; Interactive Placer in Edit Mode) */}
                  <div
                    className={`relative bg-[#0B0F1A] border-2 border-[#2C3B59] p-1.5 ${
                      !isEditMode ? 'flex-1 min-h-[240px] flex flex-col justify-center' : ''
                    }`}
                  >
                    <svg
                      viewBox={`0 0 ${svgW} ${svgH}`}
                      className={`w-full select-none ${
                        isEditMode
                          ? 'h-44 sm:h-48 cursor-crosshair'
                          : 'h-60 sm:h-72 lg:h-full max-h-[360px] cursor-default'
                      }`}
                      onMouseMove={
                        isEditMode
                          ? (e) => {
                              const rect = e.currentTarget.getBoundingClientRect();
                              const clickX = e.clientX - rect.left;
                              const startPx = (padX / svgW) * rect.width;
                              const spanPx = ((svgW - padX * 2) / svgW) * rect.width;
                              const frac = Math.max(0, Math.min(1, (clickX - startPx) / spanPx));
                              setHoveredKm(Math.round(frac * totalKm * 10) / 10);
                            }
                          : undefined
                      }
                      onMouseLeave={isEditMode ? () => setHoveredKm(null) : undefined}
                      onClick={
                        isEditMode
                          ? () => {
                              if (hoveredKm !== null) {
                                handlePlaceAtKm(hoveredKm);
                              }
                            }
                          : undefined
                      }
                    >
                      <defs>
                        <linearGradient
                          id="stageEditFillSpectrum"
                          gradientUnits="userSpaceOnUse"
                          x1={padX}
                          y1="0"
                          x2={svgW - padX}
                          y2="0"
                        >
                          {profileGradientStops.map((stop, idx) => (
                            <stop
                              key={`sf-${idx}`}
                              offset={`${stop.offsetPercent}%`}
                              stopColor={stop.color}
                              stopOpacity="0.40"
                            />
                          ))}
                        </linearGradient>
                        <linearGradient id="stageEditFade" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#0f172a" stopOpacity="0" />
                          <stop offset="100%" stopColor="#0f172a" stopOpacity="0.55" />
                        </linearGradient>
                        <linearGradient
                          id="stageEditStrokeSpectrum"
                          gradientUnits="userSpaceOnUse"
                          x1={padX}
                          y1="0"
                          x2={svgW - padX}
                          y2="0"
                        >
                          {profileGradientStops.map((stop, idx) => (
                            <stop
                              key={`ss-${idx}`}
                              offset={`${stop.offsetPercent}%`}
                              stopColor={stop.color}
                            />
                          ))}
                        </linearGradient>
                      </defs>

                      {/* Climb sector background bands */}
                      {stageRoute.sectors.map((sec) => {
                        const x1 = getSvgX(sec.startKm);
                        const x2 = getSvgX(sec.endKm);
                        const isClimb = sec.avgGradient >= 0.03;
                        return (
                          <rect
                            key={sec.id}
                            x={x1}
                            y={padTop}
                            width={Math.max(1, x2 - x1)}
                            height={svgH - padTop - padBottom}
                            fill={isClimb ? 'rgba(239, 68, 68, 0.14)' : 'transparent'}
                            stroke="#334155"
                            strokeWidth="0.6"
                          />
                        );
                      })}

                      <path d={fillPath} fill="url(#stageEditFillSpectrum)" />
                      <path d={fillPath} fill="url(#stageEditFade)" />
                      <path
                        d={linePath}
                        fill="none"
                        stroke="url(#stageEditStrokeSpectrum)"
                        strokeWidth="2.4"
                        strokeLinejoin="round"
                      />

                      {/* Feed Zones */}
                      {stageFeedStations.map((fKm, idx) => {
                        const fx = getSvgX(fKm);
                        const fy = getSvgY(getElevationAtDistance(fKm * 1000, stageRoute));
                        return (
                          <g key={`ed-fz-${fKm}-${idx}`}>
                            <line
                              x1={fx}
                              y1={padTop}
                              x2={fx}
                              y2={svgH - padBottom}
                              stroke="#FFD700"
                              strokeWidth="1"
                              strokeDasharray="2 2"
                            />
                            <circle cx={fx} cy={fy} r="3.5" fill="#FFD700" stroke="#0B0F1A" strokeWidth="0.8" />
                            <text
                              x={fx}
                              y={svgH - 7}
                              fill="#FFD700"
                              fontSize="7.5"
                              fontWeight="bold"
                              textAnchor="middle"
                              fontFamily="monospace"
                            >
                              FEED
                            </text>
                          </g>
                        );
                      })}

                      {/* Placed KOM & Sprint Banners */}
                      {stageBanners.map((b) => {
                        const bx = getSvgX(b.distanceKm);
                        const by = getSvgY(getElevationAtDistance(b.distanceKm * 1000, stageRoute));
                        const isKom = b.type === 'kom';
                        const label = isKom
                          ? KOM_CATEGORY_LABELS[b.category || 'cat3'].toUpperCase()
                          : 'SPRINT';
                        return (
                          <g key={b.id}>
                            <line
                              x1={bx}
                              y1={padTop - 16}
                              x2={bx}
                              y2={svgH - padBottom}
                              stroke={isKom ? '#ef4444' : '#22c55e'}
                              strokeWidth="1.6"
                            />
                            <circle
                              cx={bx}
                              cy={by}
                              r="4.2"
                              fill={isKom ? '#dc2626' : '#16a34a'}
                              stroke="#ffffff"
                              strokeWidth="1.2"
                            />
                            <rect
                              x={bx - 21}
                              y={4}
                              width="42"
                              height="14"
                              rx="2"
                              fill={isKom ? '#dc2626' : '#16a34a'}
                              stroke="#ffffff"
                              strokeWidth="0.9"
                            />
                            <text
                              x={bx}
                              y={13.5}
                              fill="#ffffff"
                              fontSize="8"
                              fontWeight="bold"
                              textAnchor="middle"
                              fontFamily="monospace"
                            >
                              {label}
                            </text>
                          </g>
                        );
                      })}

                      {/* Hover crosshair */}
                      {isEditMode && hoveredKm !== null && (
                        <line
                          x1={getSvgX(hoveredKm)}
                          y1={padTop}
                          x2={getSvgX(hoveredKm)}
                          y2={svgH - padBottom}
                          stroke="#00E5FF"
                          strokeWidth="1"
                          strokeDasharray="3 2"
                        />
                      )}

                      {/* X-Axis */}
                      <text x={padX} y={svgH - 6} fill="#94a3b8" fontSize="8" fontFamily="monospace">
                        0 km
                      </text>
                      <text
                        x={getSvgX(totalKm * 0.5)}
                        y={svgH - 6}
                        fill="#94a3b8"
                        fontSize="8"
                        textAnchor="middle"
                        fontFamily="monospace"
                      >
                        {(totalKm * 0.5).toFixed(1)} km
                      </text>
                      <text
                        x={getSvgX(totalKm)}
                        y={svgH - 6}
                        fill="#FFD700"
                        fontSize="8"
                        textAnchor="end"
                        fontFamily="monospace"
                      >
                        {totalKm.toFixed(1)} km FINISH
                      </text>
                    </svg>

                    {isEditMode && hoveredKm !== null && (
                      <div className="absolute top-1.5 right-2 bg-[#070B14]/95 text-[#00E5FF] font-mono text-xs px-2 py-0.5 border border-[#00E5FF]/60 pointer-events-none tabular-nums">
                        Click to place{' '}
                        <b className="text-[#FFD700]">
                          {clickMode === 'kom'
                            ? `KOM (${KOM_CATEGORY_LABELS[komCategory]})`
                            : clickMode === 'sprint'
                            ? 'Sprint'
                            : 'Feed Zone'}
                        </b>{' '}
                        at <b className="text-slate-100">{hoveredKm.toFixed(1)} km</b> (
                        {Math.round(getElevationAtDistance(hoveredKm * 1000, stageRoute))}m ·{' '}
                        {(getGradientAtDistance(hoveredKm * 1000, stageRoute) * 100).toFixed(1)}%)
                      </div>
                    )}
                  </div>

                  {/* Edit Mode: Collapsible Banner & Finish Classification Panel */}
                  {isEditMode && (
                    <div
                      data-testid="stage-race-collapsible-banner-panel"
                      className="bg-[#121824] border-2 border-[#2C3B59]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          setIsBannerPanelOpen((prev) => !prev);
                        }}
                        aria-expanded={isBannerPanelOpen}
                        className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left bg-[#0B0F1A]/60 hover:bg-[#161E2E] cursor-pointer"
                      >
                        <span className="font-pixel text-[11px] text-[#FFD700]">
                          FINISH POINTS &amp; PLACED BANNERS ({stageBanners.length})
                        </span>
                        <span className="font-mono text-xs text-slate-400">
                          {isBannerPanelOpen ? 'Collapse ▴' : 'Expand ▾'}
                        </span>
                      </button>

                      {isBannerPanelOpen && (
                        <div className="p-2.5 border-t border-[#2C3B59] space-y-2.5">
                          {/* Finish Line Classification Selector */}
                          {resolvedStageFinish && inferredStageFinish && (
                            <div className="p-2 bg-[#0B0F1A] border border-[#2C3B59] flex flex-wrap items-center justify-between gap-2 text-[13px] font-mono">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-pixel text-[10.5px] text-[#00E5FF] mr-1">
                                  FINISH LINE POINTS:
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    soundManager.playClick();
                                    updateSelectedStageRoute((r) => ({
                                      ...r,
                                      finishPointsType: undefined,
                                      finishKomCategory: undefined,
                                    }));
                                  }}
                                  className={`px-2 py-1 text-xs font-bold border cursor-pointer whitespace-nowrap ${
                                    !stageRoute.finishPointsType
                                      ? 'bg-[#FFD700] text-[#121824] border-[#070B14]'
                                      : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF]'
                                  }`}
                                  title="Use terrain-inferred default"
                                >
                                  Auto (
                                  {inferredStageFinish.finishPointsType === 'kom'
                                    ? `KOM ${KOM_CATEGORY_LABELS[inferredStageFinish.finishKomCategory || 'cat3']}`
                                    : 'Sprint'}
                                  )
                                </button>
                                {(
                                  [
                                    { id: 'sprint' as FinishPointsType, label: 'Sprint Pts' },
                                    { id: 'kom' as FinishPointsType, label: 'KOM Pts' },
                                    { id: 'neither' as FinishPointsType, label: 'Neither (GC Only)' },
                                  ]
                                ).map((opt) => {
                                  const isExplicit = stageRoute.finishPointsType === opt.id;
                                  return (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() => {
                                        soundManager.playClick();
                                        updateSelectedStageRoute((r) => ({
                                          ...r,
                                          finishPointsType: opt.id,
                                          finishKomCategory:
                                            opt.id === 'kom'
                                              ? r.finishKomCategory ||
                                                inferredStageFinish.finishKomCategory ||
                                                'cat2'
                                              : undefined,
                                        }));
                                      }}
                                      className={`px-2 py-1 text-xs font-bold border cursor-pointer whitespace-nowrap ${
                                        isExplicit
                                          ? opt.id === 'kom'
                                            ? 'bg-[#E52521] text-white border-[#070B14]'
                                            : opt.id === 'sprint'
                                            ? 'bg-emerald-600 text-white border-[#070B14]'
                                            : 'bg-slate-600 text-white border-[#070B14]'
                                          : 'bg-[#1A2234] text-slate-200 border-[#2C3B59] hover:border-[#00E5FF]'
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}

                                {resolvedStageFinish.finishPointsType === 'kom' && (
                                  <select
                                    value={
                                      stageRoute.finishKomCategory ||
                                      resolvedStageFinish.finishKomCategory ||
                                      'cat2'
                                    }
                                    onChange={(e) => {
                                      const cat = e.target.value as KomCategory;
                                      soundManager.playClick();
                                      updateSelectedStageRoute((r) => ({
                                        ...r,
                                        finishPointsType: 'kom',
                                        finishKomCategory: cat,
                                      }));
                                    }}
                                    className="bg-[#121824] border border-[#E52521] px-1.5 py-1 text-xs font-bold text-rose-300"
                                  >
                                    {(['hc', 'cat1', 'cat2', 'cat3', 'cat4'] as KomCategory[]).map((cat) => (
                                      <option key={cat} value={cat}>
                                        {KOM_CATEGORY_LABELS[cat]} ({KOM_POINTS_BY_CATEGORY[cat].join('-')} pts)
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </div>

                              <span className="text-xs text-slate-400 tabular-nums">
                                {resolvedStageFinish.finishPointsType === 'sprint'
                                  ? `Awards ${FINISH_SPRINT_POINTS.slice(0, 3).join('/')}..1 Sprint pts + 10/6/4s`
                                  : resolvedStageFinish.finishPointsType === 'kom'
                                  ? `Awards ${KOM_POINTS_BY_CATEGORY[resolvedStageFinish.finishKomCategory || 'cat3'].join('/')} KOM pts + 10/6/4s`
                                  : 'Awards 0 Sprint/KOM pts · 10/6/4s finish bonus only'}
                              </span>
                            </div>
                          )}

                          {/* Placed Banners List & Editor */}
                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <span className="font-pixel text-[10.5px] text-[#FFD700]">
                                PLACED KOM &amp; SPRINT BANNERS ({stageBanners.length})
                              </span>
                              <span className="font-mono text-xs text-slate-400">
                                Inter. Sprints award 10..1 pts + 3/2/1s
                              </span>
                            </div>

                            {stageBanners.length === 0 ? (
                              <div className="text-[13px] font-mono text-slate-400 py-2 text-center">
                                No KOM or Sprint banners placed yet. Click on the elevation chart above or use Auto-Detect.
                              </div>
                            ) : (
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto cp-scrollbar pr-1">
                                {stageBanners.map((b) => (
                                  <div
                                    key={b.id}
                                    className={`p-1.5 border flex items-center gap-1.5 text-xs font-mono ${
                                      b.type === 'kom'
                                        ? 'bg-[#E52521]/15 border-[#E52521]/60'
                                        : 'bg-emerald-500/15 border-emerald-500/60'
                                    }`}
                                  >
                                    <span
                                      className={`w-2 h-2 rounded-full shrink-0 ${
                                        b.type === 'kom' ? 'bg-[#E52521]' : 'bg-emerald-400'
                                      }`}
                                    />
                                    <input
                                      type="text"
                                      value={b.name}
                                      onChange={(e) =>
                                        handleUpdateBanner(b.id, { name: e.target.value })
                                      }
                                      className="flex-1 min-w-0 bg-[#0B0F1A] border border-[#2C3B59] text-slate-100 px-1.5 py-0.5 text-xs font-bold focus:outline-none focus:border-[#00E5FF]"
                                    />
                                    {b.type === 'kom' && (
                                      <select
                                        value={b.category || 'cat3'}
                                        onChange={(e) =>
                                          handleUpdateBanner(b.id, {
                                            category: e.target.value as KomCategory,
                                          })
                                        }
                                        className="bg-[#0B0F1A] border border-[#E52521]/70 px-1 py-0.5 text-xs font-bold text-rose-300 shrink-0"
                                      >
                                        {(['hc', 'cat1', 'cat2', 'cat3', 'cat4'] as KomCategory[]).map(
                                          (cat) => (
                                            <option key={cat} value={cat}>
                                              {KOM_CATEGORY_LABELS[cat]}
                                            </option>
                                          )
                                        )}
                                      </select>
                                    )}
                                    <div className="flex items-center gap-0.5 shrink-0 tabular-nums">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleUpdateBanner(b.id, {
                                            distanceKm: Math.round((b.distanceKm - 0.5) * 10) / 10,
                                          })
                                        }
                                        className="px-1.5 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] text-[11px] cursor-pointer"
                                      >
                                        -
                                      </button>
                                      <span className="w-12 text-center font-bold text-slate-100">
                                        {b.distanceKm.toFixed(1)}k
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleUpdateBanner(b.id, {
                                            distanceKm: Math.round((b.distanceKm + 0.5) * 10) / 10,
                                          })
                                        }
                                        className="px-1.5 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] text-[11px] cursor-pointer"
                                      >
                                        +
                                      </button>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteBanner(b.id)}
                                      className="px-1.5 py-0.5 bg-[#E52521]/20 hover:bg-[#E52521]/40 text-rose-300 border border-[#E52521]/70 text-[11px] cursor-pointer shrink-0"
                                      title="Delete banner"
                                    >
                                      ×
                                    </button>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
          </div>

          {/* Footer: Back & Next: Select Team */}
          <div className="mt-3 pt-3 border-t-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-3 flex-shrink-0">
            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onClose();
              }}
              className="pixel-btn text-sm py-2 px-4 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold cursor-pointer whitespace-nowrap"
            >
              {backLabel}
            </button>

            <button
              type="button"
              data-testid="stage-race-to-team-btn"
              disabled={!allStagesReady || anyStageLoading}
              onClick={() => {
                soundManager.playClick();
                onNextToTeamSelect(tour);
              }}
              className="pixel-btn text-[13px] sm:text-[15px] py-2.5 px-5 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] disabled:opacity-45 disabled:cursor-not-allowed text-[#121824] font-bold flex items-center gap-2 cursor-pointer shadow-lg whitespace-nowrap"
            >
              <span>
                {anyStageLoading
                  ? 'LOADING STAGES...'
                  : tour.stages.length === 0
                  ? 'ADD AT LEAST 1 STAGE'
                  : !allStagesReady
                  ? 'FIX MISSING STAGES FIRST'
                  : 'NEXT: SELECT TEAM →'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
