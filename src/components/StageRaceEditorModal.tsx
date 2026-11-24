/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  CompetitionTarget,
  CourseBanner,
  CourseRoute,
  DifficultyLevel,
  FinishPointsType,
  KomCategory,
  StageRaceDefinition,
  StageRaceOpponentMode,
  StageRaceStage,
  StageRaceTeamSelection,
  TourDivision,
} from '../game/types.ts';
import {
  STAGE_RACE_PRESETS,
  KOM_CATEGORY_LABELS,
  KOM_POINTS_BY_CATEGORY,
  FINISH_SPRINT_POINTS,
  autoDetectRouteBanners,
  fetchGpxStageRoute,
  inferDefaultFinishPoints,
  normalizeRouteBanners,
  resolveRouteBanners,
  resolveStageFinishPoints,
} from '../game/stageRace.ts';
import {
  analyzeRouteNutrition,
  formatDurationMinutes,
  normalizeFeedStationsKm,
  resolveCourseFeedStations,
} from '../game/nutrition.ts';
import { generateElevationProfile, getElevationAtDistance, getGradientAtDistance, PRESET_ROUTES } from '../game/track.ts';
import { DEFAULT_GPX_ROUTES } from '../game/defaultGpxRoutes.ts';
import { formatStartFinishSummary, formatSummitFinishHighlight } from '../game/gpxLocation.ts';
import {
  calculateRiderRating,
  calculateSprintPower,
  clampTeamRaceCount,
  createCustomTeamPeloton,
  demoteLeaderSlotInSelection,
  getCountryFlag,
  getEffectiveLeaderCount,
  getMaxEligibleTeamCount,
  getRosterForDivision,
  getTeamCountPresets,
  getTeamPalette,
  getTeamRoleForSlot,
  getWorldTourTeamSummaries,
  inferCompetitionTargetFromPhenotype,
  isLeaderTeamRole,
  promoteRiderSlotInSelection,
} from '../game/roster.ts';
import { buildProfileGradientStops } from '../game/gradientColors.ts';
import { getRiderLastName } from '../game/pixelRenderer.ts';
import { soundManager } from '../game/audio.ts';

interface StageRaceEditorModalProps {
  isOpen: boolean;
  tourDivision?: TourDivision;
  initialTour: StageRaceDefinition;
  savedRoutes: CourseRoute[];
  teamSelection: StageRaceTeamSelection;
  onChangeTeamSelection: (selection: StageRaceTeamSelection) => void;
  difficulty: DifficultyLevel;
  onChangeDifficulty: (d: DifficultyLevel) => void;
  onOpenStageRouteEditor: (stageId: string, route: CourseRoute) => void;
  onUpdateTour: (tour: StageRaceDefinition) => void;
  onLaunchTour: (tour: StageRaceDefinition, teamSelection: StageRaceTeamSelection) => void;
  onClose: () => void;
}

type ProfileClickMode = 'kom' | 'sprint' | 'feed';
type EditorMainTab = 'stages' | 'team';

const TARGET_OPTIONS: Array<{ id: CompetitionTarget; label: string; short: string }> = [
  { id: 'gc', label: 'GC', short: 'Yellow' },
  { id: 'kom', label: 'KOM', short: 'Polka' },
  { id: 'sprint', label: 'Sprint', short: 'Green' },
];

export const StageRaceEditorModal: React.FC<StageRaceEditorModalProps> = ({
  isOpen,
  tourDivision = 'mens',
  initialTour,
  savedRoutes,
  teamSelection,
  onChangeTeamSelection,
  difficulty,
  onChangeDifficulty,
  onOpenStageRouteEditor,
  onUpdateTour,
  onLaunchTour,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<EditorMainTab>('stages');
  const [teamQuery, setTeamQuery] = useState<string>('');
  const [tour, setTour] = useState<StageRaceDefinition>(initialTour);
  const [selectedStageId, setSelectedStageId] = useState<string>(
    initialTour.stages[0]?.id || ''
  );
  const [clickMode, setClickMode] = useState<ProfileClickMode>('kom');
  const [komCategory, setKomCategory] = useState<KomCategory>('cat2');
  const [bannerNameInput, setBannerNameInput] = useState<string>('');
  const [hoveredKm, setHoveredKm] = useState<number | null>(null);
  const [stageLoading, setStageLoading] = useState<Record<string, boolean>>({});
  const [stageErrors, setStageErrors] = useState<Record<string, string>>({});
  const [showAddStagePicker, setShowAddStagePicker] = useState<boolean>(false);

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

  const commitTour = (next: StageRaceDefinition) => {
    const renumbered: StageRaceDefinition = {
      ...next,
      stages: next.stages.map((s, idx) => ({ ...s, stageNumber: idx + 1 })),
    };
    tourRef.current = renumbered;
    setTour(renumbered);
    onUpdateTour(renumbered);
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

  // Team selection memos
  const divisionRoster = useMemo(() => getRosterForDivision(tourDivision), [tourDivision]);
  const allTeamSummaries = useMemo(
    () => getWorldTourTeamSummaries(5, tourDivision),
    [tourDivision]
  );
  const filteredTeamSummaries = useMemo(() => {
    const q = teamQuery.trim().toLowerCase();
    if (!q) return allTeamSummaries;
    return allTeamSummaries.filter(
      (t) =>
        t.teamName.toLowerCase().includes(q) ||
        t.topRiderNames.some((n) => n.toLowerCase().includes(q))
    );
  }, [allTeamSummaries, teamQuery]);

  const activeTeamRoster = useMemo(() => {
    return divisionRoster
      .filter((r) => r.team === teamSelection.teamName)
      .map((pro) => ({
        pro,
        rating: calculateRiderRating(pro).rating,
        sprintWatts: calculateSprintPower(pro.criticalPower, pro.phenotype),
      }))
      .sort((a, b) => b.rating - a.rating);
  }, [divisionRoster, teamSelection.teamName]);

  const selectedSquadRiders = useMemo(() => {
    return teamSelection.riderIds
      .map((id) => activeTeamRoster.find((item) => item.pro.id === id))
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [teamSelection.riderIds, activeTeamRoster]);

  const opponentPreviewSquads = useMemo(() => {
    if (selectedSquadRiders.length < 5) return [];
    const peloton = createCustomTeamPeloton(teamSelection, tourDivision);
    const byTeam = new Map<
      string,
      {
        teamName: string;
        jerseyColor: string;
        leader?: { name: string; target?: CompetitionTarget; rating?: number };
        secondary?: { name: string; target?: CompetitionTarget; rating?: number };
        third?: { name: string; target?: CompetitionTarget; rating?: number };
        domestiqueCount: number;
      }
    >();
    for (const r of peloton) {
      if (r.isUserTeam) continue;
      const tName = r.team || 'Opponent';
      const entry = byTeam.get(tName) || {
        teamName: tName,
        jerseyColor: r.jerseyColor,
        domestiqueCount: 0,
      };
      if (r.teamRole === 'leader') {
        entry.leader = { name: r.name, target: r.teamTarget, rating: r.rating };
      } else if (r.teamRole === 'secondary-leader') {
        entry.secondary = { name: r.name, target: r.teamTarget, rating: r.rating };
      } else if (r.teamRole === 'third-leader') {
        entry.third = { name: r.name, target: r.teamTarget, rating: r.rating };
      } else {
        entry.domestiqueCount += 1;
      }
      byTeam.set(tName, entry);
    }
    return Array.from(byTeam.values());
  }, [teamSelection, selectedSquadRiders.length, tourDivision]);

  const totalKm = stageRoute?.totalDistanceKm || 10;
  const profileGradientStops = useMemo(
    () => buildProfileGradientStops(profilePoints, totalKm),
    [profilePoints, totalKm]
  );
  const teamCountPresets = useMemo(
    () => getTeamCountPresets(tourDivision),
    [tourDivision]
  );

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

  const handleRemoveStage = (stageId: string) => {
    if (tour.stages.length <= 1) return;
    soundManager.playClick();
    const remaining = tour.stages.filter((s) => s.id !== stageId);
    commitTour({ ...tour, stages: remaining });
    if (selectedStageId === stageId && remaining[0]) {
      setSelectedStageId(remaining[0].id);
    }
  };

  const handleSelectPreset = (preset: StageRaceDefinition) => {
    soundManager.playClick();
    const isSamePreset = tour.id === preset.id;
    setStageErrors((prev) => {
      const copy = { ...prev };
      for (const s of preset.stages) delete copy[s.id];
      return copy;
    });
    if (isSamePreset) {
      for (const s of preset.stages) {
        delete loadedStageRoutesRef.current[s.id];
      }
    }
    const fresh: StageRaceDefinition = {
      ...preset,
      stages: preset.stages.map((s) => ({
        ...s,
        route: !isSamePreset && loadedStageRoutesRef.current[s.id] ? loadedStageRoutesRef.current[s.id] : null,
      })),
    };
    commitTour(fresh);
    setSelectedStageId(fresh.stages[0].id);
    fresh.stages.forEach((st) => {
      if (!st.route) {
        void loadStageFromGpxUrl(st);
      }
    });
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

  const activeTeamPalette = getTeamPalette(teamSelection.teamName, tourDivision);

  const effectiveLeaderCount = getEffectiveLeaderCount(teamSelection);
  const maxTeamCount = Math.max(2, getMaxEligibleTeamCount(tourDivision));
  const effectiveTeamCount = clampTeamRaceCount(teamSelection.teamCount, tourDivision);

  const handleSelectTeam = (teamName: string) => {
    soundManager.playClick();
    const roster = divisionRoster
      .filter((r) => r.team === teamName)
      .map((pro) => ({ pro, rating: calculateRiderRating(pro).rating }))
      .sort((a, b) => b.rating - a.rating);
    const top5 = roster.slice(0, 5).map((item) => item.pro);
    const t0 = inferCompetitionTargetFromPhenotype(top5[0]?.phenotype);
    let t1 = inferCompetitionTargetFromPhenotype(top5[1]?.phenotype);
    if (t0 === 'gc' && t1 === 'gc' && top5[1]) {
      const lower = top5[1].phenotype.toLowerCase();
      if (lower.includes('sprinter') || lower.includes('lead-out') || lower.includes('classics')) {
        t1 = 'sprint';
      } else if (lower.includes('climber') || lower.includes('breakaway')) {
        t1 = 'kom';
      }
    }
    let t2 = inferCompetitionTargetFromPhenotype(top5[2]?.phenotype);
    const used = new Set([t0, t1]);
    if (used.has(t2)) {
      t2 = (['kom', 'sprint', 'gc'] as CompetitionTarget[]).find((t) => !used.has(t)) || t2;
    }
    onChangeTeamSelection({
      ...teamSelection,
      division: tourDivision,
      teamName,
      riderIds: top5.map((p) => p.id),
      leaderCount: effectiveLeaderCount,
      leaderTarget: t0,
      secondaryLeaderTarget: t1,
      thirdLeaderTarget: t2,
    });
  };

  const handleToggleRosterRider = (riderId: string) => {
    soundManager.playClick();
    const current = [...teamSelection.riderIds];
    const existingIdx = current.indexOf(riderId);
    if (existingIdx !== -1) {
      current.splice(existingIdx, 1);
      onChangeTeamSelection({ ...teamSelection, riderIds: current });
      return;
    }
    if (current.length < 5) {
      current.push(riderId);
    } else {
      current[4] = riderId;
    }
    onChangeTeamSelection({ ...teamSelection, riderIds: current });
  };

  const handleAutoBestFive = () => {
    soundManager.playClick();
    const top5Ids = activeTeamRoster.slice(0, 5).map((item) => item.pro.id);
    onChangeTeamSelection({ ...teamSelection, riderIds: top5Ids });
  };

  const handlePromoteSlot = (fromIdx: number, toIdx: 0 | 1 | 2) => {
    soundManager.playClick();
    onChangeTeamSelection(promoteRiderSlotInSelection(teamSelection, fromIdx, toIdx));
  };

  const handleDemoteSlot = (slotIdx: 1 | 2) => {
    soundManager.playClick();
    onChangeTeamSelection(demoteLeaderSlotInSelection(teamSelection, slotIdx));
  };

  const isTeamComplete = selectedSquadRiders.length === 5;
  const availableAddRoutes = [
    ...savedRoutes,
    ...DEFAULT_GPX_ROUTES,
    ...PRESET_ROUTES,
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
      <div className="max-w-6xl w-full pixel-box p-4 sm:p-5 bg-[#fff8e7] relative z-10 shadow-2xl my-auto max-h-[95vh] flex flex-col">
        {/* Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b-2 border-amber-950/30 mb-2.5 flex-shrink-0">
          <div className="min-w-0">
            <div className="font-pixel text-[11px] text-amber-800 uppercase tracking-widest">
              ★ STAGE RACE STUDIO · {tourDivision === 'womens' ? "WOMEN'S WORLDTOUR" : "MEN'S WORLDTOUR"} · STAGES, SQUAD &amp; RIVALS ★
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="text"
                value={tour.name}
                onChange={(e) => commitTour({ ...tour, name: e.target.value })}
                className="font-pixel text-[17px] sm:text-[19px] text-amber-950 bg-amber-100/60 border border-amber-900/30 px-2 py-0.5 min-w-[260px] sm:min-w-[340px] focus:outline-none focus:border-amber-700"
              />
              <span className="font-mono text-[13px] text-stone-700 tabular-nums">
                {tour.stages.length} Stages · {totalTourKm} km · +{totalTourAscent}m D+
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Primary Modal View Tabs */}
            <div className="flex items-center border-2 border-amber-950 bg-amber-100">
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  setActiveTab('stages');
                }}
                className={`px-3 py-1.5 font-pixel text-[11px] cursor-pointer transition-colors whitespace-nowrap ${
                  activeTab === 'stages'
                    ? 'bg-amber-950 text-amber-200 font-bold'
                    : 'text-amber-950 hover:bg-amber-200'
                }`}
              >
                🗺️ STAGES &amp; BANNERS
              </button>
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  setActiveTab('team');
                }}
                className={`px-3 py-1.5 font-pixel text-[11px] cursor-pointer transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                  activeTab === 'team'
                    ? 'bg-amber-950 text-amber-200 font-bold'
                    : 'text-amber-950 hover:bg-amber-200'
                }`}
              >
                <span>🛡️ MY TEAM ({selectedSquadRiders.length}/5)</span>
                {!isTeamComplete && (
                  <span className="text-rose-500 font-bold">!</span>
                )}
              </button>
            </div>

            {activeTab === 'stages' && (
              <div className="flex items-center gap-1 flex-wrap">
                {STAGE_RACE_PRESETS.map((item) => {
                  const isActivePreset = tour.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectPreset(item.preset)}
                      className={`pixel-btn text-xs py-1.5 px-2.5 font-bold cursor-pointer transition-colors whitespace-nowrap ${
                        isActivePreset
                          ? 'bg-amber-950 text-amber-200 border-amber-950'
                          : 'bg-amber-300 hover:bg-amber-200 text-stone-950'
                      }`}
                      title={
                        isActivePreset
                          ? `${item.description} (click to reload default GPX)`
                          : item.description
                      }
                    >
                      {item.badgeEmoji} {item.shortLabel}
                    </button>
                  );
                })}
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onClose();
              }}
              className="pixel-btn text-xs py-1.5 px-3 bg-stone-200 hover:bg-stone-300 text-stone-900 font-bold cursor-pointer whitespace-nowrap"
            >
              ✕ CLOSE
            </button>
          </div>
        </div>

        {/* Main 2-Pane Editor Body */}
        {activeTab === 'stages' ? (
        <div className="flex-1 min-h-0 flex flex-col gap-2.5 overflow-hidden">
          {tour.id === 'tour-de-gyeongnam-2026' && (
            <div className="relative border-2 border-amber-950 overflow-hidden shadow-sm flex-shrink-0">
              <img
                src="/assets/aistudio/geoje_2_20b86021.jpeg"
                alt="Tour de Gyeongnam 2026 - South Sea Coast"
                className="w-full h-24 sm:h-28 object-cover object-[center_60%]"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/35 to-transparent flex flex-col justify-end p-2 text-white">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-pixel text-[10px] bg-sky-700 text-sky-100 border border-sky-400 px-1.5 py-0.5">
                    🇰🇷 OFFICIAL 2026 TOUR
                  </span>
                  <span className="font-pixel text-[10px] text-amber-300">
                    5 STAGES · SOUTH SEA COASTAL TOUR
                  </span>
                </div>
                <div className="font-mono text-[13px] font-bold truncate drop-shadow mt-0.5 text-stone-100">
                  Geoje Island · Tongyeong · Sacheon · Namhae · Changwon
                </div>
              </div>
            </div>
          )}
          {tour.id === 'cro-race-2026' && (
            <div className="relative border-2 border-amber-950 overflow-hidden shadow-sm flex-shrink-0 bg-gradient-to-b from-sky-500 via-sky-300 to-[#a49540] h-24 sm:h-28">
              <img
                src="/assets/backgrounds/croatia/far.png"
                alt=""
                className="absolute inset-x-0 bottom-4 w-full h-20 object-cover [image-rendering:pixelated]"
              />
              <img
                src="/assets/backgrounds/croatia/mid.png"
                alt="CRO Race 2026 - Croatian Coast & Inland Hills"
                className="absolute inset-x-0 bottom-0 w-full h-16 object-cover [image-rendering:pixelated]"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-transparent flex flex-col justify-end p-2 text-white">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-pixel text-[10px] bg-red-700 text-white border border-sky-300 px-1.5 py-0.5">
                    🇭🇷 CRO RACE 2026
                  </span>
                  <span className="font-pixel text-[10px] text-amber-300">
                    6 STAGES · ADRIATIC COAST &amp; MT. UČKA TO ZAGREB
                  </span>
                </div>
                <div className="font-mono text-[13px] font-bold truncate drop-shadow mt-0.5 text-stone-100">
                  Trogir · Pag – Novalja · Labin · Kršan – Rijeka · Ozalj – Sveta Nedelja · Zagreb
                </div>
              </div>
            </div>
          )}
          <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-3 overflow-y-auto lg:overflow-hidden">
          {/* Left Rail: Stages Roster */}
          <div className="w-full lg:w-72 flex-shrink-0 flex flex-col gap-2 overflow-y-auto pr-1">
            <div className="flex items-center justify-between">
              <span className="font-pixel text-[11px] text-amber-950 uppercase">
                TOUR STAGES ({tour.stages.length})
              </span>
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  setShowAddStagePicker((p) => !p);
                }}
                className="pixel-btn text-[11px] py-1 px-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer whitespace-nowrap"
              >
                + ADD STAGE
              </button>
            </div>

            {showAddStagePicker && (
              <div className="pixel-box-sm p-2 bg-white border-2 border-emerald-700 max-h-52 overflow-y-auto space-y-1">
                <div className="font-pixel text-[10px] text-emerald-900 mb-1">
                  PICK ROUTE TO APPEND AS STAGE {tour.stages.length + 1}:
                </div>
                {availableAddRoutes.map((r) => {
                  const sf = formatStartFinishSummary(r);
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => handleAddStageFromRoute(r)}
                      className="w-full text-left px-2 py-1 text-xs font-mono bg-amber-50 hover:bg-amber-200 border border-amber-900/30 flex items-center justify-between gap-1 cursor-pointer"
                    >
                      <span className="min-w-0">
                        <span className="truncate font-bold block">{r.name}</span>
                        {sf && (
                          <span className="truncate text-[11px] text-amber-900 block">
                            {sf}{r.isSummitFinish ? ' · ▲ Summit' : ''}
                          </span>
                        )}
                      </span>
                      <span className="text-stone-600 shrink-0 tabular-nums">
                        {r.totalDistanceKm}km
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="space-y-2">
              {tour.stages.map((st, idx) => {
                const isSelected = st.id === selectedStage?.id;
                const isLoading = Boolean(stageLoading[st.id]);
                const errorMsg = stageErrors[st.id];
                const banners = st.route ? resolveRouteBanners(st.route) : [];
                const komCnt = banners.filter((b) => b.type === 'kom').length;
                const sprCnt = banners.filter((b) => b.type === 'sprint').length;
                const fzCnt = st.route ? resolveCourseFeedStations(st.route).length : 0;
                const finInfo = st.route ? resolveStageFinishPoints(st.route) : null;

                return (
                  <div
                    key={st.id}
                    onClick={() => {
                      soundManager.playClick();
                      setSelectedStageId(st.id);
                    }}
                    className={`pixel-box-sm p-2.5 cursor-pointer transition-all ${
                      isSelected
                        ? 'bg-amber-200 border-2 border-amber-950 shadow-[2px_2px_0px_#451a03]'
                        : 'bg-white hover:bg-amber-50 border border-stone-400'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1">
                      <div className="min-w-0">
                        <div className="font-pixel text-[11px] text-amber-900">
                          STAGE {st.stageNumber}
                        </div>
                        <div className="font-mono text-[13px] font-bold text-stone-950 truncate">
                          {st.name}
                        </div>
                        {(formatStartFinishSummary(st.route || st) || formatSummitFinishHighlight(st.route || st)) && (
                          <div className="font-mono text-[11px] mt-0.5 flex flex-wrap items-center gap-x-1.5 leading-snug">
                            {formatStartFinishSummary(st.route || st) && (
                              <span className="font-semibold text-amber-950">
                                {formatStartFinishSummary(st.route || st)}
                              </span>
                            )}
                            {formatSummitFinishHighlight(st.route || st) && (
                              <span className="font-bold text-rose-800">
                                ▲ {formatSummitFinishHighlight(st.route || st)}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleMoveStage(idx, -1);
                          }}
                          className="px-1.5 py-0.5 text-[11px] bg-stone-200 hover:bg-stone-300 disabled:opacity-30 border border-stone-500 cursor-pointer"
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
                          className="px-1.5 py-0.5 text-[11px] bg-stone-200 hover:bg-stone-300 disabled:opacity-30 border border-stone-500 cursor-pointer"
                          title="Move stage later"
                        >
                          ↓
                        </button>
                        {tour.stages.length > 1 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRemoveStage(st.id);
                            }}
                            className="px-1.5 py-0.5 text-[11px] bg-red-100 hover:bg-red-200 text-red-800 border border-red-400 cursor-pointer"
                            title="Remove stage"
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    </div>

                    {isLoading && (
                      <div className="mt-1.5 text-xs font-mono text-amber-800 animate-pulse">
                        Downloading GPX telemetry from GitHub...
                      </div>
                    )}

                    {errorMsg && (
                      <div className="mt-1.5 text-xs font-mono text-red-700 space-y-1">
                        <div>{errorMsg}</div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void loadStageFromGpxUrl(st);
                          }}
                          className="px-2 py-0.5 bg-red-600 text-white text-[11px] font-bold cursor-pointer whitespace-nowrap"
                        >
                          Retry Download
                        </button>
                      </div>
                    )}

                    {st.route && (
                      <div className="mt-1.5 font-mono text-xs text-stone-700 tabular-nums">
                        <span className="font-bold text-stone-950">
                          {st.route.totalDistanceKm} km
                        </span>{' '}
                        · +{st.route.totalAscentMeters}m D+
                        <div className="text-[11px] text-stone-600 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span>🔴 {komCnt} KOM</span>
                          <span>· 🟢 {sprCnt} Spr</span>
                          <span>· 🍌 {fzCnt} Feed</span>
                          {finInfo && (
                            <span
                              className={`font-bold px-1 border whitespace-nowrap ${
                                finInfo.finishPointsType === 'kom'
                                  ? 'bg-red-50 text-red-700 border-red-300'
                                  : finInfo.finishPointsType === 'sprint'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                                  : 'bg-stone-100 text-stone-600 border-stone-300'
                              }`}
                            >
                              🏁{' '}
                              {finInfo.finishPointsType === 'kom'
                                ? `KOM ${KOM_CATEGORY_LABELS[finInfo.finishKomCategory || 'cat3']}`
                                : finInfo.finishPointsType === 'sprint'
                                ? 'Sprint Pts'
                                : 'No Pts'}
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

          {/* Right Workspace: Selected Stage Profile + Banner Placer */}
          <div className="flex-1 min-w-0 flex flex-col gap-2.5 overflow-y-auto pr-1">
            {!selectedStage ? (
              <div className="p-8 bg-white border border-stone-300 text-center font-mono text-[13px] text-stone-600">
                Select or add a stage to edit its KOM and Sprint banners.
              </div>
            ) : stageLoading[selectedStage.id] ? (
              <div className="p-10 bg-white border-2 border-amber-900/30 text-center font-mono text-[13px] text-amber-900">
                Loading GPX profile for <b>{selectedStage.name}</b>...
              </div>
            ) : !stageRoute ? (
              <div className="p-8 bg-white border-2 border-red-400 text-center font-mono text-[13px] text-red-800 space-y-3">
                <div>
                  {stageErrors[selectedStage.id] ||
                    'This stage does not have loaded GPX data yet.'}
                </div>
                {selectedStage.gpxUrl && (
                  <button
                    type="button"
                    onClick={() => void loadStageFromGpxUrl(selectedStage)}
                    className="pixel-btn px-3 py-1.5 bg-amber-500 text-stone-950 font-bold cursor-pointer whitespace-nowrap"
                  >
                    Retry Fetching Official GPX
                  </button>
                )}
              </div>
            ) : (
              <>
                {/* Stage Title + Quick Action Toolbar */}
                <div className="pixel-box-sm p-2.5 bg-white border border-amber-900/40 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-pixel text-[13px] text-amber-950">
                      STAGE {selectedStage.stageNumber}: {stageRoute.name}
                    </div>
                    {(formatStartFinishSummary(stageRoute.startLocation ? stageRoute : selectedStage) ||
                      formatSummitFinishHighlight(stageRoute.isSummitFinish ? stageRoute : selectedStage)) && (
                      <div className="font-mono text-xs font-bold flex flex-wrap items-center gap-x-2 mt-0.5 tabular-nums">
                        {formatStartFinishSummary(stageRoute.startLocation ? stageRoute : selectedStage) && (
                          <span className="text-amber-950">
                            {formatStartFinishSummary(stageRoute.startLocation ? stageRoute : selectedStage)}
                          </span>
                        )}
                        {formatSummitFinishHighlight(stageRoute.isSummitFinish ? stageRoute : selectedStage) && (
                          <span className="text-rose-800">
                            ▲ {formatSummitFinishHighlight(stageRoute.isSummitFinish ? stageRoute : selectedStage)}
                          </span>
                        )}
                      </div>
                    )}
                    <div className="font-mono text-xs text-stone-600 tabular-nums">
                      {stageRoute.totalDistanceKm} km · +{stageRoute.totalAscentMeters}m D+ · Est.{' '}
                      {nutritionAnalysis
                        ? formatDurationMinutes(nutritionAnalysis.expectedMinutes)
                        : '—'}{' '}
                      · {stageBanners.filter((b) => b.type === 'kom').length} KOM ·{' '}
                      {stageBanners.filter((b) => b.type === 'sprint').length} Sprint ·{' '}
                      {stageFeedStations.length} Feed Zone
                      {stageFeedStations.length === 1 ? '' : 's'}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleAutoDetectBanners}
                      className="pixel-btn text-[11px] py-1 px-2 bg-rose-600 hover:bg-rose-500 text-white font-bold cursor-pointer whitespace-nowrap"
                    >
                      ✨ Auto-Detect KOM &amp; Sprints
                    </button>
                    <button
                      type="button"
                      onClick={handleAutoFeedStations}
                      className="pixel-btn text-[11px] py-1 px-2 bg-yellow-400 hover:bg-yellow-300 text-stone-950 font-bold cursor-pointer whitespace-nowrap"
                    >
                      🍌 Auto Feed Zones
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        soundManager.playClick();
                        onOpenStageRouteEditor(selectedStage.id, stageRoute);
                      }}
                      className="pixel-btn text-[11px] py-1 px-2 bg-amber-300 hover:bg-amber-200 text-stone-950 font-bold cursor-pointer whitespace-nowrap"
                    >
                      🎨 Edit Surfaces &amp; Scenery
                    </button>
                  </div>
                </div>

                {/* Finish Line Classification Selector */}
                {resolvedStageFinish && inferredStageFinish && (
                  <div className="pixel-box-sm p-2.5 bg-white border border-amber-900/40 flex flex-wrap items-center justify-between gap-2 text-[13px] font-mono">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-pixel text-[11px] text-amber-950 mr-1">
                        🏁 FINISH LINE POINTS:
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
                            ? 'bg-amber-950 text-amber-200 border-amber-950'
                            : 'bg-stone-100 text-stone-700 border-stone-400 hover:bg-stone-200'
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
                          { id: 'sprint' as FinishPointsType, label: '🟢 Sprint Pts' },
                          { id: 'kom' as FinishPointsType, label: '🔴 KOM Pts' },
                          { id: 'neither' as FinishPointsType, label: '⚪ Neither (GC Only)' },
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
                                  ? 'bg-red-600 text-white border-red-900'
                                  : opt.id === 'sprint'
                                  ? 'bg-emerald-600 text-white border-emerald-900'
                                  : 'bg-stone-700 text-white border-stone-900'
                                : 'bg-white text-stone-800 border-stone-400 hover:bg-amber-50'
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
                          className="bg-white border border-red-700 px-1.5 py-1 text-xs font-bold text-red-800"
                        >
                          {(['hc', 'cat1', 'cat2', 'cat3', 'cat4'] as KomCategory[]).map((cat) => (
                            <option key={cat} value={cat}>
                              {KOM_CATEGORY_LABELS[cat]} ({KOM_POINTS_BY_CATEGORY[cat].join('-')} pts)
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <span className="text-xs text-stone-600 tabular-nums">
                      {resolvedStageFinish.finishPointsType === 'sprint'
                        ? `Awards ${FINISH_SPRINT_POINTS.slice(0, 3).join('/')}..1 Sprint pts + 10/6/4s`
                        : resolvedStageFinish.finishPointsType === 'kom'
                        ? `Awards ${KOM_POINTS_BY_CATEGORY[resolvedStageFinish.finishKomCategory || 'cat3'].join('/')} KOM pts + 10/6/4s`
                        : 'Awards 0 Sprint/KOM pts · 10/6/4s finish bonus only'}
                    </span>
                  </div>
                )}

                {/* Placement Mode Controls */}
                <div className="pixel-box-sm p-2.5 bg-amber-100/80 border border-amber-900/40 flex flex-wrap items-center gap-2 text-[13px] font-mono">
                  <span className="font-pixel text-[11px] text-amber-950">
                    CLICK PROFILE TO PLACE:
                  </span>
                  <button
                    type="button"
                    onClick={() => setClickMode('kom')}
                    className={`px-2.5 py-1 text-xs font-bold border cursor-pointer whitespace-nowrap ${
                      clickMode === 'kom'
                        ? 'bg-red-600 text-white border-red-900 shadow-xs'
                        : 'bg-white text-stone-800 border-stone-400'
                    }`}
                  >
                    🔴 KOM Banner
                  </button>
                  <button
                    type="button"
                    onClick={() => setClickMode('sprint')}
                    className={`px-2.5 py-1 text-xs font-bold border cursor-pointer whitespace-nowrap ${
                      clickMode === 'sprint'
                        ? 'bg-emerald-600 text-white border-emerald-900 shadow-xs'
                        : 'bg-white text-stone-800 border-stone-400'
                    }`}
                  >
                    🟢 Sprint Banner
                  </button>
                  <button
                    type="button"
                    onClick={() => setClickMode('feed')}
                    className={`px-2.5 py-1 text-xs font-bold border cursor-pointer whitespace-nowrap ${
                      clickMode === 'feed'
                        ? 'bg-amber-600 text-white border-amber-950 shadow-xs'
                        : 'bg-white text-stone-800 border-stone-400'
                    }`}
                  >
                    🍌 Feed Station
                  </button>

                  {clickMode === 'kom' && (
                    <select
                      value={komCategory}
                      onChange={(e) => setKomCategory(e.target.value as KomCategory)}
                      className="bg-white border border-amber-900 px-2 py-1 text-xs font-bold text-red-800"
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
                      className="flex-1 min-w-[160px] bg-white border border-stone-400 px-2 py-1 text-xs"
                    />
                  )}
                </div>

                {/* Interactive SVG Elevation Canvas */}
                <div className="relative bg-stone-900 border-2 border-amber-950 p-1">
                  <svg
                    viewBox={`0 0 ${svgW} ${svgH}`}
                    className="w-full h-44 sm:h-48 select-none cursor-crosshair"
                    onMouseMove={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const clickX = e.clientX - rect.left;
                      const startPx = (padX / svgW) * rect.width;
                      const spanPx = ((svgW - padX * 2) / svgW) * rect.width;
                      const frac = Math.max(0, Math.min(1, (clickX - startPx) / spanPx));
                      setHoveredKm(Math.round(frac * totalKm * 10) / 10);
                    }}
                    onMouseLeave={() => setHoveredKm(null)}
                    onClick={() => {
                      if (hoveredKm !== null) {
                        handlePlaceAtKm(hoveredKm);
                      }
                    }}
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
                            stroke="#facc15"
                            strokeWidth="1"
                            strokeDasharray="2 2"
                          />
                          <circle cx={fx} cy={fy} r="3.5" fill="#facc15" stroke="#0f172a" strokeWidth="0.8" />
                          <text
                            x={fx}
                            y={svgH - 7}
                            fill="#fde047"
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
                    {hoveredKm !== null && (
                      <line
                        x1={getSvgX(hoveredKm)}
                        y1={padTop}
                        x2={getSvgX(hoveredKm)}
                        y2={svgH - padBottom}
                        stroke="#fde047"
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
                      fill="#fde047"
                      fontSize="8"
                      textAnchor="end"
                      fontFamily="monospace"
                    >
                      {totalKm.toFixed(1)} km 🏁
                    </text>
                  </svg>

                  {hoveredKm !== null && (
                    <div className="absolute top-1.5 right-2 bg-stone-950/90 text-amber-200 font-mono text-xs px-2 py-0.5 border border-amber-700 pointer-events-none tabular-nums">
                      Click to place{' '}
                      <b>
                        {clickMode === 'kom'
                          ? `KOM (${KOM_CATEGORY_LABELS[komCategory]})`
                          : clickMode === 'sprint'
                          ? 'Sprint'
                          : 'Feed Zone'}
                      </b>{' '}
                      at <b>{hoveredKm.toFixed(1)} km</b> (
                      {Math.round(getElevationAtDistance(hoveredKm * 1000, stageRoute))}m ·{' '}
                      {(getGradientAtDistance(hoveredKm * 1000, stageRoute) * 100).toFixed(1)}%)
                    </div>
                  )}
                </div>

                {/* Placed Banners List & Editor */}
                <div className="pixel-box-sm p-2.5 bg-white border border-amber-900/40 space-y-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="font-pixel text-[11px] text-amber-950">
                      PLACED KOM &amp; SPRINT BANNERS ({stageBanners.length})
                    </span>
                    <span className="font-mono text-xs text-stone-500">
                      {resolvedStageFinish?.finishPointsType === 'kom'
                        ? `Finish: ${KOM_CATEGORY_LABELS[resolvedStageFinish.finishKomCategory || 'cat3']} KOM (${KOM_POINTS_BY_CATEGORY[resolvedStageFinish.finishKomCategory || 'cat3'].join('-')} pts) + 10/6/4s bonus`
                        : resolvedStageFinish?.finishPointsType === 'neither'
                        ? 'Finish: GC Only (0 pts, 10/6/4s bonus)'
                        : `Finish: ${FINISH_SPRINT_POINTS[0]}..1 Sprint pts + 10/6/4s bonus`}{' '}
                      · Inter. Sprints award 10..1 pts + 3/2/1s
                    </span>
                  </div>

                  {stageBanners.length === 0 ? (
                    <div className="text-[13px] font-mono text-stone-500 py-2 text-center">
                      No KOM or Sprint banners placed yet. Click on the elevation chart above or use Auto-Detect.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto pr-1">
                      {stageBanners.map((b) => (
                        <div
                          key={b.id}
                          className={`p-1.5 border flex items-center gap-1.5 text-xs font-mono ${
                            b.type === 'kom'
                              ? 'bg-red-50/70 border-red-300'
                              : 'bg-emerald-50/70 border-emerald-300'
                          }`}
                        >
                          <span className="text-[13px] shrink-0">
                            {b.type === 'kom' ? '🔴' : '🟢'}
                          </span>
                          <input
                            type="text"
                            value={b.name}
                            onChange={(e) =>
                              handleUpdateBanner(b.id, { name: e.target.value })
                            }
                            className="flex-1 min-w-0 bg-white border border-stone-300 px-1.5 py-0.5 text-xs font-bold"
                          />
                          {b.type === 'kom' && (
                            <select
                              value={b.category || 'cat3'}
                              onChange={(e) =>
                                handleUpdateBanner(b.id, {
                                  category: e.target.value as KomCategory,
                                })
                              }
                              className="bg-white border border-red-400 px-1 py-0.5 text-xs font-bold text-red-800 shrink-0"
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
                              className="px-1.5 bg-stone-200 hover:bg-stone-300 border border-stone-400 text-[11px] cursor-pointer"
                            >
                              -
                            </button>
                            <span className="w-12 text-center font-bold">
                              {b.distanceKm.toFixed(1)}k
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateBanner(b.id, {
                                  distanceKm: Math.round((b.distanceKm + 0.5) * 10) / 10,
                                })
                              }
                              className="px-1.5 bg-stone-200 hover:bg-stone-300 border border-stone-400 text-[11px] cursor-pointer"
                            >
                              +
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDeleteBanner(b.id)}
                            className="px-1.5 py-0.5 bg-white hover:bg-red-100 text-red-700 border border-red-300 text-[11px] cursor-pointer shrink-0"
                            title="Delete banner"
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
        </div>
        ) : (
        /* TAB 2: MY TEAM & OPPONENTS SELECTION */
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-3 overflow-y-auto lg:overflow-hidden">
          {/* Left Column: Step 1 - Pick WorldTour Team */}
          <div className="w-full lg:w-72 flex-shrink-0 flex flex-col gap-2 overflow-hidden">
            <div className="flex items-center justify-between gap-2">
              <span className="font-pixel text-[11px] text-amber-950 uppercase">
                1. CHOOSE {tourDivision === 'womens' ? "WOMEN'S" : "MEN'S"} SQUAD ({allTeamSummaries.length})
              </span>
              <span className="font-mono text-[11px] text-stone-500">
                Top 5 Sum
              </span>
            </div>
            <input
              type="text"
              value={teamQuery}
              onChange={(e) => setTeamQuery(e.target.value)}
              placeholder="Search team or star rider..."
              className="w-full bg-white border border-amber-900/40 px-2 py-1 text-[13px] font-mono focus:outline-none focus:border-amber-700"
            />
            <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
              {filteredTeamSummaries.map((team) => {
                const isSelected = team.teamName === teamSelection.teamName;
                return (
                  <button
                    key={team.teamName}
                    type="button"
                    onClick={() => handleSelectTeam(team.teamName)}
                    className={`w-full text-left p-2 border transition-all cursor-pointer flex items-center gap-2 ${
                      isSelected
                        ? 'bg-amber-200 border-2 border-amber-950 shadow-[2px_2px_0px_#451a03]'
                        : 'bg-white hover:bg-amber-50 border-stone-300'
                    }`}
                  >
                    <span
                      className="w-4 h-7 border border-black shrink-0"
                      style={{
                        background: `linear-gradient(135deg, ${team.palette.jersey} 65%, ${team.palette.accent} 65%)`,
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-[13px] font-bold text-stone-950 truncate">
                        {team.teamName}
                      </div>
                      <div className="font-mono text-xs text-stone-600 truncate">
                        {team.topRiderNames.map((n) => getRiderLastName(n)).join(', ')}
                      </div>
                    </div>
                    <div
                      className="text-right shrink-0 font-mono tabular-nums"
                      title={`Team Rating (Top 5 Sum): ★${team.top5SumRating.toFixed(1)} · Top 5 Avg: ★${team.top5AvgRating.toFixed(1)}`}
                    >
                      <div className="text-[13px] font-bold text-amber-900">
                        ★{team.top5SumRating.toFixed(1)}
                      </div>
                      <div className="text-[11px] text-stone-500">
                        {team.riderCount} riders
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Center Column: Step 2 - Select 5 Riders from Team Roster */}
          <div className="flex-1 min-w-0 flex flex-col gap-2 overflow-hidden">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="w-3.5 h-3.5 border border-black shrink-0"
                  style={{ backgroundColor: activeTeamPalette.jersey }}
                />
                <span className="font-pixel text-[11px] text-amber-950 uppercase truncate">
                  2. SELECT 5 RIDERS · {teamSelection.teamName} ({selectedSquadRiders.length}/5)
                </span>
              </div>
              <button
                type="button"
                onClick={handleAutoBestFive}
                className="pixel-btn text-[11px] py-1 px-2 bg-amber-300 hover:bg-amber-200 text-stone-950 font-bold cursor-pointer whitespace-nowrap"
              >
                ★ Auto Best 5
              </button>
            </div>

            <div className="flex-1 overflow-y-auto bg-white border border-amber-900/40 divide-y divide-amber-100 pr-1">
              {activeTeamRoster.map((item) => {
                const slotIndex = teamSelection.riderIds.indexOf(item.pro.id);
                const isSelected = slotIndex !== -1;
                const slotRole = isSelected
                  ? getTeamRoleForSlot(slotIndex, effectiveLeaderCount)
                  : undefined;
                const slotLabel =
                  slotRole === 'leader'
                    ? 'L1 LEADER'
                    : slotRole === 'secondary-leader'
                    ? 'L2 CO-LDR'
                    : slotRole === 'third-leader'
                    ? 'L3 LEADER'
                    : isSelected
                    ? `DOM ${Math.max(1, slotIndex - effectiveLeaderCount + 1)}`
                    : '';

                return (
                  <button
                    key={item.pro.id}
                    type="button"
                    onClick={() => handleToggleRosterRider(item.pro.id)}
                    className={`w-full text-left px-2.5 py-2 flex items-center justify-between gap-2 font-mono text-[13px] transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-emerald-50 hover:bg-emerald-100/80'
                        : 'bg-white hover:bg-amber-50'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-5 h-5 flex items-center justify-center border font-bold text-xs shrink-0 ${
                          isSelected
                            ? 'bg-emerald-600 text-white border-emerald-900'
                            : 'bg-stone-100 text-stone-400 border-stone-400'
                        }`}
                      >
                        {isSelected ? '✓' : '+'}
                      </span>
                      <span className="shrink-0">{getCountryFlag(item.pro.nationality)}</span>
                      <div className="min-w-0">
                        <div className="font-bold text-stone-950 truncate">
                          {item.pro.name}
                        </div>
                        <div className="text-xs text-stone-600 truncate">
                          {item.pro.phenotype} · {item.pro.weightKg}kg · CP {item.pro.criticalPower}W · SP {item.sprintWatts}W
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 tabular-nums">
                      {isSelected && (
                        <span
                          className={`text-[11px] font-pixel px-1.5 py-0.5 border whitespace-nowrap ${
                            slotRole === 'leader'
                              ? 'bg-amber-400 text-stone-950 border-amber-950 font-bold'
                              : slotRole === 'secondary-leader'
                              ? 'bg-sky-200 text-sky-950 border-sky-700 font-bold'
                              : slotRole === 'third-leader'
                              ? 'bg-violet-200 text-violet-950 border-violet-800 font-bold'
                              : 'bg-stone-200 text-stone-800 border-stone-500'
                          }`}
                        >
                          {slotLabel}
                        </span>
                      )}
                      <span className="font-bold text-amber-900 text-[13px] w-12 text-right">
                        ★{item.rating.toFixed(1)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Column: Step 3 (Roles & Targets) + Step 4 (Opponent Selection Mode) */}
          <div className="w-full lg:w-[410px] flex-shrink-0 flex flex-col gap-2.5 overflow-y-auto pr-1">
            {/* Step 3: Hierarchy & Targets */}
            <div className="pixel-box-sm p-2.5 bg-white border border-amber-900/40 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-pixel text-[11px] text-amber-950 uppercase">
                  3. ROLES &amp; TARGETS ({effectiveLeaderCount}/3 LDR)
                </span>
                {selectedSquadRiders.length >= 2 && effectiveLeaderCount >= 2 && (
                  <button
                    type="button"
                    onClick={() => handlePromoteSlot(1, 0)}
                    className="px-2 py-0.5 bg-amber-100 hover:bg-amber-200 border border-amber-800 text-xs font-mono font-bold cursor-pointer whitespace-nowrap"
                    title="Swap Primary and Secondary Leaders"
                  >
                    ⇄ Swap L1 / L2
                  </button>
                )}
              </div>

              {selectedSquadRiders.length === 0 ? (
                <div className="text-[13px] font-mono text-stone-500 py-3 text-center">
                  Pick 5 riders from the team roster to assign 1–3 Leaders &amp; Domestique roles.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {selectedSquadRiders.map((item, idx) => {
                    const slotRole = getTeamRoleForSlot(idx, effectiveLeaderCount);
                    const isL1 = slotRole === 'leader';
                    const isL2 = slotRole === 'secondary-leader';
                    const isL3 = slotRole === 'third-leader';
                    const isLeader = isLeaderTeamRole(slotRole);
                    const domNumber = Math.max(1, idx - effectiveLeaderCount + 1);
                    const currentTarget = isL1
                      ? teamSelection.leaderTarget
                      : isL2
                      ? teamSelection.secondaryLeaderTarget
                      : isL3
                      ? teamSelection.thirdLeaderTarget || 'kom'
                      : null;

                    return (
                      <div
                        key={item.pro.id}
                        className={`p-2 border font-mono text-[13px] ${
                          isL1
                            ? 'bg-amber-100/90 border-2 border-amber-900'
                            : isL2
                            ? 'bg-sky-50 border border-sky-700'
                            : isL3
                            ? 'bg-violet-50 border border-violet-700'
                            : 'bg-stone-50 border-stone-300'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-pixel text-[10px] text-amber-950 shrink-0">
                                {isL1 ? '👑 L1' : isL2 ? '⭐ L2' : isL3 ? '🎖️ L3' : `🛡️ DOM ${domNumber}`}
                              </span>
                              <span className="font-bold text-stone-950 truncate">
                                {item.pro.name}
                              </span>
                            </div>
                            <div className="text-xs text-stone-600 truncate">
                              {item.pro.phenotype} · ★{item.rating.toFixed(1)}
                            </div>
                          </div>

                          {!isL1 && (
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => handlePromoteSlot(idx, 0)}
                                className="px-1.5 py-0.5 bg-amber-300 hover:bg-amber-400 border border-amber-950 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                                title="Promote to Primary Leader"
                              >
                                ↑ L1
                              </button>
                              {!isL2 && (
                                <button
                                  type="button"
                                  onClick={() => handlePromoteSlot(idx, 1)}
                                  className="px-1.5 py-0.5 bg-sky-200 hover:bg-sky-300 border border-sky-800 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                                  title={
                                    effectiveLeaderCount < 2
                                      ? 'Promote to Secondary Leader (2 Leaders)'
                                      : 'Promote to Secondary Leader'
                                  }
                                >
                                  ↑ L2
                                </button>
                              )}
                              {effectiveLeaderCount >= 2 && !isL3 && (
                                <button
                                  type="button"
                                  onClick={() => handlePromoteSlot(idx, 2)}
                                  className="px-1.5 py-0.5 bg-violet-200 hover:bg-violet-300 border border-violet-800 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                                  title="Promote to 3rd Leader (3 Leaders)"
                                >
                                  ↑ L3
                                </button>
                              )}
                              {(isL2 || isL3) && (
                                <button
                                  type="button"
                                  onClick={() => handleDemoteSlot(isL2 ? 1 : 2)}
                                  className="px-1.5 py-0.5 bg-stone-200 hover:bg-stone-300 border border-stone-600 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                                  title="Demote Leader back to Domestique"
                                >
                                  ↓ DOM
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Target Selector for active Leaders (L1, L2, L3) */}
                        {isLeader && currentTarget && (
                          <div className="mt-1.5 flex items-center gap-1.5">
                            <span className="text-xs text-stone-700 font-bold shrink-0">
                              Target:
                            </span>
                            <div className="flex-1 grid grid-cols-3 gap-1">
                              {TARGET_OPTIONS.map((opt) => {
                                const active = currentTarget === opt.id;
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => {
                                      soundManager.playClick();
                                      if (isL1) {
                                        onChangeTeamSelection({
                                          ...teamSelection,
                                          leaderTarget: opt.id,
                                        });
                                      } else if (isL2) {
                                        onChangeTeamSelection({
                                          ...teamSelection,
                                          secondaryLeaderTarget: opt.id,
                                        });
                                      } else {
                                        onChangeTeamSelection({
                                          ...teamSelection,
                                          thirdLeaderTarget: opt.id,
                                        });
                                      }
                                    }}
                                    className={`py-1 px-1.5 text-xs font-bold border cursor-pointer transition-colors whitespace-nowrap ${
                                      active
                                        ? opt.id === 'gc'
                                          ? 'bg-amber-400 text-stone-950 border-amber-950'
                                          : opt.id === 'kom'
                                          ? 'bg-rose-600 text-white border-rose-950'
                                          : 'bg-emerald-600 text-white border-emerald-950'
                                        : 'bg-white text-stone-700 border-stone-300 hover:bg-amber-50'
                                    }`}
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Step 4: Peloton Team Count & Opponent Selection Mode */}
            <div className="pixel-box-sm p-2.5 bg-white border border-amber-900/40 space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-pixel text-[11px] text-amber-950 uppercase">
                  4. FIELD SIZE &amp; OPPONENTS ({effectiveTeamCount - 1} RIVAL SQUADS)
                </span>
                <span className="font-mono text-xs font-bold text-indigo-900 tabular-nums">
                  {effectiveTeamCount} × 5 = {effectiveTeamCount * 5} Riders
                </span>
              </div>

              {/* Number of Teams Selector (5 riders per team) */}
              <div className="p-2 bg-amber-50/70 border border-amber-900/20 space-y-1.5 font-mono">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-stone-900">
                    Teams in Stage Race (5 riders/team):
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={effectiveTeamCount <= 2}
                      onClick={() => {
                        soundManager.playClick();
                        onChangeTeamSelection({
                          ...teamSelection,
                          teamCount: Math.max(2, effectiveTeamCount - 1),
                        });
                      }}
                      className="w-6 h-6 font-pixel text-xs bg-white hover:bg-amber-100 disabled:opacity-40 border border-amber-950 cursor-pointer"
                    >
                      -
                    </button>
                    <input
                      type="number"
                      min={2}
                      max={maxTeamCount}
                      value={effectiveTeamCount}
                      onChange={(e) => {
                        const parsed = parseInt(e.target.value, 10);
                        if (!isNaN(parsed)) {
                          onChangeTeamSelection({
                            ...teamSelection,
                            teamCount: clampTeamRaceCount(parsed, tourDivision),
                          });
                        }
                      }}
                      className="w-12 py-0.5 text-center text-[13px] font-bold bg-white border border-amber-950 tabular-nums focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={effectiveTeamCount >= maxTeamCount}
                      onClick={() => {
                        soundManager.playClick();
                        onChangeTeamSelection({
                          ...teamSelection,
                          teamCount: Math.min(maxTeamCount, effectiveTeamCount + 1),
                        });
                      }}
                      className="w-6 h-6 font-pixel text-xs bg-white hover:bg-amber-100 disabled:opacity-40 border border-amber-950 cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1 text-xs">
                  {teamCountPresets.map((cnt) => (
                    <button
                      key={cnt}
                      type="button"
                      onClick={() => {
                        soundManager.playClick();
                        onChangeTeamSelection({ ...teamSelection, teamCount: cnt });
                      }}
                      className={`px-2 py-0.5 border font-bold cursor-pointer whitespace-nowrap ${
                        effectiveTeamCount === cnt
                          ? 'bg-indigo-700 text-white border-indigo-950'
                          : 'bg-white hover:bg-amber-100 text-stone-800 border-amber-900/30'
                      }`}
                    >
                      {cnt} Teams ({cnt * 5})
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-1.5">
                {(
                  [
                    {
                      id: 'rival-match' as StageRaceOpponentMode,
                      title: '⚔️ Compete Directly (Rival Match)',
                      desc: `Matches ${effectiveTeamCount - 1} rival squads by rating & specialty against your 1–3 leaders & domestiques.`,
                    },
                    {
                      id: 'grand-tour-top5' as StageRaceOpponentMode,
                      title: '🏆 Grand Tour Top 5',
                      desc: `Top ${effectiveTeamCount - 1} rival teams field their strongest 5 riders with 1–3 leaders fitting each roster.`,
                    },
                  ]
                ).map((mode) => {
                  const active = teamSelection.opponentMode === mode.id;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => {
                        soundManager.playClick();
                        onChangeTeamSelection({ ...teamSelection, opponentMode: mode.id });
                      }}
                      className={`w-full text-left p-2 border cursor-pointer transition-all font-mono ${
                        active
                          ? 'bg-amber-200 border-2 border-amber-950 shadow-[2px_2px_0px_#451a03]'
                          : 'bg-stone-50 hover:bg-amber-50 border-stone-300'
                      }`}
                    >
                      <div className="text-[13px] font-bold text-stone-950">{mode.title}</div>
                      <div className="text-xs text-stone-700 mt-0.5 leading-snug">
                        {mode.desc}
                      </div>
                    </button>
                  );
                })}
              </div>

              {opponentPreviewSquads.length > 0 && (
                <div className="pt-1.5 border-t border-amber-200 space-y-1 font-mono text-xs">
                  <div className="text-[11px] font-bold text-amber-900 uppercase">
                    Projected Opponent Leaders ({opponentPreviewSquads.length} Squads):
                  </div>
                  <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                    {opponentPreviewSquads.map((sq) => (
                      <div
                        key={sq.teamName}
                        className="flex items-center justify-between gap-1.5 bg-amber-50/70 px-1.5 py-0.5 border border-amber-200"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="w-2.5 h-2.5 border border-black shrink-0"
                            style={{ backgroundColor: sq.jerseyColor }}
                          />
                          <span className="font-bold text-stone-900 truncate max-w-[115px]">
                            {sq.teamName}
                          </span>
                        </div>
                        <span className="text-stone-700 truncate tabular-nums">
                          {sq.leader ? `${getRiderLastName(sq.leader.name)} (${(sq.leader.target || 'gc').toUpperCase()})` : ''}
                          {sq.secondary ? ` · ${getRiderLastName(sq.secondary.name)} (${(sq.secondary.target || 'gc').toUpperCase()})` : ''}
                          {sq.third ? ` · ${getRiderLastName(sq.third.name)} (${(sq.third.target || 'kom').toUpperCase()})` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
        )}

        {/* Footer: Team Race Setup & Launch Tour */}
        <div className="mt-3 pt-3 border-t-2 border-amber-950/30 flex flex-wrap items-center justify-between gap-3 flex-shrink-0">
          <div className="flex flex-wrap items-center gap-2.5 text-[13px] font-mono">
            {/* Active Squad Summary */}
            <div className="flex items-center gap-2 bg-amber-100 px-2.5 py-1.5 border border-amber-900/40">
              <span
                className="w-3 h-3 border border-black shrink-0"
                style={{ backgroundColor: activeTeamPalette.jersey }}
              />
              <span className="font-bold text-stone-950 max-w-[170px] truncate">
                {teamSelection.teamName}
              </span>
              {selectedSquadRiders.length >= 1 && (
                <span className="text-stone-700 hidden sm:inline">
                  · L1 {getRiderLastName(selectedSquadRiders[0].pro.name)} ({teamSelection.leaderTarget.toUpperCase()})
                  {effectiveLeaderCount >= 2 && selectedSquadRiders[1]
                    ? ` · L2 ${getRiderLastName(selectedSquadRiders[1].pro.name)} (${teamSelection.secondaryLeaderTarget.toUpperCase()})`
                    : ''}
                  {effectiveLeaderCount >= 3 && selectedSquadRiders[2]
                    ? ` · L3 ${getRiderLastName(selectedSquadRiders[2].pro.name)} (${(teamSelection.thirdLeaderTarget || 'kom').toUpperCase()})`
                    : ''}
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  setActiveTab(activeTab === 'stages' ? 'team' : 'stages');
                }}
                className="px-1.5 py-0.5 bg-amber-300 hover:bg-amber-400 text-stone-950 text-xs font-bold border border-amber-950 cursor-pointer whitespace-nowrap"
              >
                {activeTab === 'stages' ? 'Edit Squad' : 'Edit Stages'}
              </button>
            </div>

            {/* Opponent Mode & Format Summary */}
            <div className="bg-indigo-100 border border-indigo-400 text-indigo-950 px-2.5 py-1.5 text-xs font-bold">
              {teamSelection.opponentMode === 'rival-match'
                ? `⚔️ Compete Directly (${effectiveTeamCount}T · ${effectiveTeamCount * 5} Riders · 75% Daily Recov)`
                : `🏆 Grand Tour Top 5 (${effectiveTeamCount}T · ${effectiveTeamCount * 5} Riders · 75% Daily Recov)`}
            </div>

            {/* Difficulty Selector */}
            <div className="flex items-center gap-1">
              {(['easy', 'normal', 'hard', 'expert'] as DifficultyLevel[]).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => {
                    soundManager.playClick();
                    onChangeDifficulty(lvl);
                  }}
                  className={`px-2 py-1 text-xs font-pixel border cursor-pointer whitespace-nowrap ${
                    difficulty === lvl
                      ? 'bg-amber-950 text-amber-200 border-amber-950'
                      : 'bg-white text-stone-700 border-stone-400 hover:bg-amber-50'
                  }`}
                >
                  {lvl.toUpperCase()}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            disabled={!allStagesReady || anyStageLoading || !isTeamComplete}
            onClick={() => {
              soundManager.playClick();
              onLaunchTour(tour, teamSelection);
            }}
            className="pixel-btn text-[13px] sm:text-[15px] py-2.5 px-5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-stone-400 disabled:cursor-not-allowed text-white font-bold flex items-center gap-2 cursor-pointer shadow-lg whitespace-nowrap"
          >
            <span>🏆</span>
            <span>
              {anyStageLoading
                ? 'LOADING STAGES...'
                : !allStagesReady
                ? 'FIX MISSING STAGES FIRST'
                : !isTeamComplete
                ? `SELECT 5 RIDERS (${selectedSquadRiders.length}/5)`
                : `START STAGE RACE (${tour.stages.length} STAGES)`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
