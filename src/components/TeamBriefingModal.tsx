/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  CompetitionTarget,
  CourseRoute,
  DomestiqueStageJob,
  GroupRideSelection,
  LeaderStageJob,
  RiderState,
  SeasonSaveData,
  StageJob,
  StageRaceOpponentMode,
  StageRaceSaveData,
  StageRaceTeamRole,
  StageRaceTeamSelection,
  TourDivision,
  TrainingStyle,
  ChaingangIntensity,
} from '../game/types.ts';
import {
  CHAINGANG_DEFAULT_INTENSITY,
  CHAINGANG_INTENSITY_PRESETS,
  CHAINGANG_MIN_RIDERS,
} from '../game/chaingang.ts';
import {
  buildWorldChampionshipsTeamSelectionForCountry,
  calculateRiderRating,
  clampTeamRaceCount,
  classifyDivisionTeamTiers,
  createCustomTeamPeloton,
  createWorldChampionshipsPeloton,
  getProRiderSprintPower,
  resolveRiderWPrimeJoules,
  clampWorldChampionshipsPelotonSize,
  CUSTOM_TEAM_SIZE_OPTIONS,
  demoteLeaderSlotInSelection,
  getCountryFlag,
  getDefaultTeamSizeForDivision,
  getEffectiveLeaderCount,
  getEffectiveSquadSizeForSelection,
  getMaxEligibleTeamCount,
  getNationalTeamSummaries,
  getResolvedPlayerRiderIdInSelection,
  getRosterForDivision,
  getSelectedPlayerRoleInSquad,
  getTeamCountPresets,
  getTeamPalette,
  getTeamRoleForSlot,
  getWorldChampionshipsPelotonPresets,
  getWorldTourTeamSummaries,
  inferCompetitionTargetFromPhenotype,
  inferDivisionFromRiderId,
  isLeaderTeamRole,
  promoteRiderSlotInSelection,
  resizeStageRaceTeamSelection,
  resolveCanonicalRiderId,
  resolveWorldChampionshipsQualifiedField,
  selectCourseFitSquad,
  setPlayerDomestiqueMode,
  setPlayerRiderInSelection,
} from '../game/roster.ts';
import { getTeamTierShortTag } from '../game/teamTiers.ts';
import { getUciCategoryMeta, resolveUciRaceCategory } from '../game/uciCategories.ts';
import {
  getMaxWorldChampionshipsPelotonSize,
  getNationalTeamDisplayName,
  getNationalTeamSpec,
  WORLD_CHAMPIONSHIPS_MAX_PER_COUNTRY,
} from '../game/nationalTeams.ts';
import { getRiderLastName } from '../game/riderNames.ts';
import {
  GROUP_RIDE_COMPANION_PRESETS,
  selectClosestRatingTeammates,
} from '../game/groupRide.ts';
import {
  analyzeStageProfile,
  assignDefaultJobsToSquad,
  getAvailableDomestiqueStageJobs,
  getAvailableLeaderStageJobs,
  getStageJobDescription,
} from '../game/stageTactics.ts';
import { resolveTeamStagePlan } from '../game/teamStagePlanner.ts';
import {
  KOM_CATEGORY_LABELS,
  formatTimeGap,
  getSortedGcStandings,
  getSortedKomStandings,
  getSortedSprintStandings,
  resolveRouteBanners,
  resolveStageFinishPoints,
} from '../game/stageRace.ts';
import {
  analyzeRouteNutrition,
  formatDurationMinutes,
  resolveCourseFeedStations,
} from '../game/nutrition.ts';
import { formatStartFinishSummary, formatSummitFinishHighlight } from '../game/gpxLocation.ts';
import {
  computeEffectivePhysiologyForFatigue,
  getEffectiveProRiderPhysiology,
  getFatigueVisualBand,
  getRiderSeasonFatigueState,
} from '../game/season.ts';
import { soundManager } from '../game/audio.ts';
import { BriefingCourseProfile } from './BriefingCourseProfile.tsx';
import { buildCareerDsRacePlan } from '../career/careerRaceBriefing.ts';
import { classifyCourseArchetype } from '../game/courseArchetype.ts';
import {
  resolveDomestiqueReleasePoint,
  resolveRealisticLeaderGoal,
  type ObjectiveRiderInput,
} from '../career/careerDsObjectives.ts';
import { computeExpectedRank } from '../career/dsExecutionGrader.ts';

interface TeamBriefingModalProps {
  isOpen: boolean;
  mode: 'stage-race' | 'single-team' | 'group-ride' | 'world-championships';
  tourDivision?: TourDivision;
  route: CourseRoute;
  stageNumber?: number;
  totalStages?: number;
  tourName?: string;
  tourSaveData?: StageRaceSaveData | null;
  seasonSaveData?: SeasonSaveData | null;
  teamSelection: StageRaceTeamSelection;
  onChangeTeamSelection: (next: StageRaceTeamSelection) => void;
  worldChampPelotonSize?: number;
  onChangeWorldChampPelotonSize?: (size: number) => void;
  groupRideSelection?: GroupRideSelection;
  onChangeGroupRideSelection?: (next: GroupRideSelection) => void;
  userCpWatts?: number;
  initialJobs?: Record<string, StageJob>;
  onBack: () => void;
  onLaunch: (
    finalSelection: StageRaceTeamSelection,
    assignedJobs: Record<string, StageJob>
  ) => void;
  onLaunchGroupRide?: (finalSelection: GroupRideSelection) => void;
  onChangeRoute?: () => void;
  stepBadgeLabel?: string;
  backLabel?: string;
  launchLabel?: string;
  careerAssignedRole?: StageRaceTeamRole | null;
  careerReadOnlyJobs?: boolean;
  careerLockedSquad?: boolean;
  careerEventName?: string;
  careerEventKind?: 'season' | 'classic' | 'monument' | 'nationals' | 'worlds';
  careerExpectedRank?: number;
  careerFieldSize?: number;
}

interface BriefingSlotRider {
  id: string;
  proId?: string;
  name: string;
  team: string;
  nationality: string;
  phenotype: string;
  jerseyColor: string;
  criticalPower: number;
  baseCriticalPower: number;
  wPrimeMax: number;
  baseWPrimeMax: number;
  weightKg: number;
  maxSprintPower: number;
  baseMaxSprintPower: number;
  fatigue: number;
  startingGlycogenPct: number;
  hasFatigueContext: boolean;
  rating: number;
  teamRole: StageRaceTeamRole;
  teamTarget?: CompetitionTarget;
  bib: number;
}

const TARGET_OPTIONS: { id: CompetitionTarget; label: string }[] = [
  { id: 'gc', label: 'GC' },
  { id: 'kom', label: 'KOM' },
  { id: 'sprint', label: 'SPR' },
];

function normalizeRouteToken(text: string): string {
  return text
    .toLowerCase()
    .replace(/[→\-–—·:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatBriefingStageTitle(
  route: CourseRoute,
  stageNumber?: number,
  tourName?: string
): string {
  const startFinish = formatStartFinishSummary(route);
  let cleaned = (route.name || '').trim();

  const seriesName = route.raceSeriesName?.trim();
  const tourTrim = (tourName || '').trim();
  const tourBase = tourTrim.replace(/\b20\d{2}\b/g, '').trim();
  const prefixes = [tourTrim, tourBase, seriesName].filter(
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
    return startFinish || (stageNumber ? `Stage ${stageNumber}` : route.name);
  }

  if (startFinish) {
    const cleanedNorm = normalizeRouteToken(cleaned);
    const sfNorm = normalizeRouteToken(startFinish);
    const startNorm = normalizeRouteToken(route.startLocation || '');
    const finishNorm = normalizeRouteToken(route.finishLocation || '');
    if (
      cleanedNorm === sfNorm ||
      (startNorm && finishNorm && startNorm === finishNorm && cleanedNorm === startNorm)
    ) {
      return startFinish;
    }
  }

  return cleaned;
}

function toPreviewRiderState(slot: BriefingSlotRider): RiderState {
  return {
    id: slot.id,
    name: slot.name,
    bib: slot.bib,
    isPlayer: slot.teamRole === 'leader',
    isUserTeam: true,
    team: slot.team,
    nationality: slot.nationality,
    phenotype: slot.phenotype,
    archetype: 'all-rounder',
    jerseyColor: slot.jerseyColor,
    accentColor: '#fbbf24',
    helmetColor: '#1e3a8a',
    skinTone: '#f1c27d',
    weightKg: slot.weightKg,
    bikeWeightKg: 8.0,
    criticalPower: slot.criticalPower,
    wPrimeMax: slot.wPrimeMax,
    cdaBase: 0.31,
    maxSprintPower: slot.maxSprintPower,
    rating: slot.rating,
    distance: 0,
    speed: 0,
    power: 0,
    cadence: 90,
    wPrimeBal: slot.wPrimeMax,
    glycogenPercent: Math.round(slot.startingGlycogenPct * 100),
    heartRate: 120,
    posture: 'hoods',
    controlMode: 'tactical',
    targetRole: 'draft',
    targetPower: slot.criticalPower,
    draftBenefit: 0,
    currentGradient: 0,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 0,
    gelsRemaining: 1,
    gelCooldown: 0,
    harmony: 100,
    pedalAngle: 0,
    lane3dM: 0,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    teamRole: slot.teamRole,
    teamTarget: slot.teamTarget,
  };
}

export const TeamBriefingModal: React.FC<TeamBriefingModalProps> = ({
  isOpen,
  mode,
  tourDivision,
  route,
  stageNumber,
  totalStages,
  tourName,
  tourSaveData,
  seasonSaveData = null,
  teamSelection,
  onChangeTeamSelection,
  worldChampPelotonSize,
  onChangeWorldChampPelotonSize,
  groupRideSelection,
  onChangeGroupRideSelection,
  userCpWatts,
  initialJobs,
  onBack,
  onLaunch,
  onLaunchGroupRide,
  onChangeRoute,
  stepBadgeLabel,
  backLabel,
  launchLabel,
  careerAssignedRole = null,
  careerReadOnlyJobs = false,
  careerLockedSquad = false,
  careerEventName,
  careerEventKind,
  careerExpectedRank,
  careerFieldSize,
}) => {
  const isGroupRide = mode === 'group-ride';
  const isWorldChamp = mode === 'world-championships';
  const activeDivision: TourDivision =
    tourDivision ||
    tourSaveData?.division ||
    (isGroupRide ? groupRideSelection?.division : undefined) ||
    teamSelection.division ||
    inferDivisionFromRiderId(
      (isGroupRide ? groupRideSelection?.playerRiderId : undefined) ||
        teamSelection.riderIds[0] ||
        tourSaveData?.playerRiderId
    );

  const divisionRoster = useMemo(
    () => getRosterForDivision(activeDivision),
    [activeDivision]
  );

  const [teamQuery, setTeamQuery] = useState<string>('');
  const [jobsByRiderId, setJobsByRiderId] = useState<Record<string, StageJob>>({});
  const [highlightedBannerId, setHighlightedBannerId] = useState<string | null>(null);
  const [showRoleControls, setShowRoleControls] = useState<boolean>(false);

  useEffect(() => {
    setHighlightedBannerId(null);
  }, [route.id]);

  const isSeasonMode = Boolean(teamSelection.seasonContext || seasonSaveData);
  const defaultTeamSize = getDefaultTeamSizeForDivision(activeDivision);
  const selectedSquadSize = getEffectiveSquadSizeForSelection(teamSelection, activeDivision);
  const allTeamSummaries = useMemo(
    () =>
      isWorldChamp
        ? []
        : getWorldTourTeamSummaries(isGroupRide ? 1 : selectedSquadSize, activeDivision),
    [activeDivision, selectedSquadSize, isGroupRide, isWorldChamp]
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

  const allNationalSummaries = useMemo(
    () => (isWorldChamp ? getNationalTeamSummaries(activeDivision) : []),
    [activeDivision, isWorldChamp]
  );
  const filteredNationalSummaries = useMemo(() => {
    const q = teamQuery.trim().toLowerCase();
    if (!q) return allNationalSummaries;
    return allNationalSummaries.filter(
      (n) =>
        n.teamName.toLowerCase().includes(q) ||
        n.countryCode.toLowerCase().includes(q) ||
        n.topRiderNames.some((name) => name.toLowerCase().includes(q))
    );
  }, [allNationalSummaries, teamQuery]);

  const activeCountryCode = useMemo(() => {
    if (!isWorldChamp) return '';
    if (teamSelection.countryCode) return teamSelection.countryCode.toUpperCase().trim();
    const firstPro = divisionRoster.find((r) => r.id === teamSelection.riderIds[0]);
    return (firstPro?.nationality || allNationalSummaries[0]?.countryCode || 'BEL')
      .toUpperCase()
      .trim();
  }, [isWorldChamp, teamSelection.countryCode, teamSelection.riderIds, divisionRoster, allNationalSummaries]);

  const activeTeamName = isGroupRide
    ? groupRideSelection?.teamName || teamSelection.teamName
    : isWorldChamp
    ? getNationalTeamDisplayName(activeCountryCode)
    : teamSelection.teamName;

  const activeTeamRoster = useMemo(() => {
    const filtered = isWorldChamp
      ? divisionRoster.filter(
          (r) => (r.nationality || '').toUpperCase().trim() === activeCountryCode
        )
      : divisionRoster.filter((r) => r.team === activeTeamName);
    return filtered
      .map((pro) => ({
        pro,
        rating: calculateRiderRating(pro, activeDivision).rating,
      }))
      .sort((a, b) => b.rating - a.rating);
  }, [divisionRoster, activeTeamName, isWorldChamp, activeCountryCode, activeDivision]);

  const maxSquadSize = isWorldChamp
    ? Math.max(1, Math.min(WORLD_CHAMPIONSHIPS_MAX_PER_COUNTRY, activeTeamRoster.length))
    : selectedSquadSize;

  const effectiveWorldChampPelotonSize = clampWorldChampionshipsPelotonSize(
    worldChampPelotonSize ?? teamSelection.worldChampPelotonSize,
    activeDivision
  );
  const maxWorldChampPelotonSize = getMaxWorldChampionshipsPelotonSize(activeDivision);
  const worldChampPelotonPresets = useMemo(
    () => getWorldChampionshipsPelotonPresets(activeDivision),
    [activeDivision]
  );

  const worldChampFieldPreview = useMemo(() => {
    if (!isWorldChamp) return null;
    return resolveWorldChampionshipsQualifiedField(
      {
        ...teamSelection,
        division: activeDivision,
        countryCode: activeCountryCode,
        teamName: getNationalTeamDisplayName(activeCountryCode),
        worldChampPelotonSize: effectiveWorldChampPelotonSize,
      },
      effectiveWorldChampPelotonSize,
      activeDivision
    );
  }, [isWorldChamp, teamSelection, activeDivision, activeCountryCode, effectiveWorldChampPelotonSize]);

  const chosenGroupRiders = useMemo(() => {
    if (!isGroupRide || !groupRideSelection) return [];
    const byId = new Map(activeTeamRoster.map((item) => [item.pro.id, item]));
    const resolved: typeof activeTeamRoster = [];
    for (const id of groupRideSelection.riderIds) {
      const item = byId.get(id);
      if (item && !resolved.some((r) => r.pro.id === item.pro.id)) {
        resolved.push(item);
      }
    }
    const playerIdx = resolved.findIndex((r) => r.pro.id === groupRideSelection.playerRiderId);
    if (playerIdx > 0) {
      const [pItem] = resolved.splice(playerIdx, 1);
      resolved.unshift(pItem);
    }
    return resolved;
  }, [isGroupRide, groupRideSelection, activeTeamRoster]);

  const rawLeaderCount = getEffectiveLeaderCount(teamSelection);
  const effectiveLeaderCount = (
    isWorldChamp
      ? Math.min(rawLeaderCount, Math.max(1, teamSelection.riderIds.length))
      : rawLeaderCount
  ) as 1 | 2 | 3;
  const maxTeamCount = Math.max(2, getMaxEligibleTeamCount(activeDivision, maxSquadSize));
  const effectiveTeamCount = clampTeamRaceCount(
    teamSelection.teamCount,
    activeDivision,
    maxSquadSize
  );
  const teamCountPresets = useMemo(
    () => getTeamCountPresets(activeDivision, maxSquadSize),
    [activeDivision, maxSquadSize]
  );

  // Build ordered 5-rider squad slots (using Tour lockedRoster in stage-race mode synced with teamSelection, or live selection in single-team mode)
  const squadSlots = useMemo<BriefingSlotRider[]>(() => {
    if (mode === 'stage-race' && tourSaveData?.lockedRoster) {
      const canonicalOrder = teamSelection.riderIds.map((id) => resolveCanonicalRiderId(id));
      const roleOrder: Record<string, number> = {
        leader: 0,
        'secondary-leader': 1,
        'third-leader': 2,
        domestique: 3,
      };
      const userLocked = tourSaveData.lockedRoster
        .filter((r) => r.isUserTeam)
        .sort((a, b) => {
          const ca = resolveCanonicalRiderId(a.proId || a.id);
          const cb = resolveCanonicalRiderId(b.proId || b.id);
          const ia = canonicalOrder.indexOf(ca);
          const ib = canonicalOrder.indexOf(cb);
          if (ia !== -1 && ib !== -1 && ia !== ib) return ia - ib;
          const ra = roleOrder[a.teamRole || 'domestique'] ?? 3;
          const rb = roleOrder[b.teamRole || 'domestique'] ?? 3;
          if (ra !== rb) return ra - rb;
          return a.bib - b.bib;
        });
      if (userLocked.length > 0) {
        return userLocked.map((r, idx) => {
          const teamRole: StageRaceTeamRole = getTeamRoleForSlot(idx, effectiveLeaderCount);
          const canonicalId = resolveCanonicalRiderId(r.proId || r.id);
          const proDef = divisionRoster.find((p) => p.id === canonicalId);
          const baseCP = r.baseCriticalPower ?? proDef?.criticalPower ?? r.criticalPower;
          const baseWPrimeMax = r.baseWPrimeMax ?? resolveRiderWPrimeJoules(proDef ?? r);
          const baseMaxSprintPower =
            r.baseMaxSprintPower ??
            (proDef ? getProRiderSprintPower(proDef) : r.maxSprintPower);

          const seasonState = seasonSaveData
            ? getRiderSeasonFatigueState(seasonSaveData.fatiguedRiderIds, canonicalId)
            : null;
          const tourStat = tourSaveData.riderStats?.[r.id];
          const fatigue =
            seasonState?.fatigue ??
            tourStat?.seasonFatigue ??
            r.seasonFatigue ??
            0;
          const isFollowUpStage = (tourSaveData.completedStages?.length ?? 0) > 0;
          const startingGlycogenPct =
            seasonState?.startingGlycogenPct ??
            (isFollowUpStage && typeof tourStat?.startingGlycogenPct === 'number'
              ? tourStat.startingGlycogenPct
              : isFollowUpStage && typeof tourStat?.currentGlycogenPercent === 'number'
              ? tourStat.currentGlycogenPercent / 100
              : r.startingGlycogenPct ?? 1.0);

          const eff = computeEffectivePhysiologyForFatigue({
            baseCP,
            baseWPrimeMax,
            baseSprintPower: baseMaxSprintPower,
            fatigue,
            startingGlycogenPct,
          });

          return {
            id: r.id,
            proId: canonicalId,
            name: r.name,
            team: r.team || teamSelection.teamName,
            nationality: r.nationality || '',
            phenotype: r.phenotype || 'All-Rounder',
            jerseyColor: r.jerseyColor,
            criticalPower: eff.effectiveCP,
            baseCriticalPower: baseCP,
            wPrimeMax: eff.effectiveWPrimeMax,
            baseWPrimeMax,
            weightKg: r.weightKg,
            maxSprintPower: eff.effectiveSprintPower,
            baseMaxSprintPower,
            fatigue: eff.fatigue,
            startingGlycogenPct: eff.startingGlycogenPct,
            hasFatigueContext: true,
            rating: r.rating ?? 70,
            teamRole,
            teamTarget:
              teamRole === 'leader'
                ? teamSelection.leaderTarget || r.teamTarget || 'gc'
                : teamRole === 'secondary-leader'
                ? teamSelection.secondaryLeaderTarget || r.teamTarget || 'kom'
                : teamRole === 'third-leader'
                ? teamSelection.thirdLeaderTarget || r.teamTarget || 'kom'
                : undefined,
            bib: r.bib,
          };
        });
      }
    }

    const palette = isWorldChamp
      ? worldChampFieldPreview?.userNation.palette ||
        getNationalTeamSpec(activeCountryCode).primary
      : getTeamPalette(teamSelection.teamName, activeDivision);

    const resolved: BriefingSlotRider[] = [];
    for (let idx = 0; idx < teamSelection.riderIds.length; idx++) {
      const id = teamSelection.riderIds[idx];
      const pro = divisionRoster.find((p) => p.id === id);
      if (!pro) continue;
      if (isWorldChamp && (pro.nationality || '').toUpperCase().trim() !== activeCountryCode) {
        continue;
      }
      const teamRole: StageRaceTeamRole = getTeamRoleForSlot(idx, effectiveLeaderCount);
      const eff = getEffectiveProRiderPhysiology(
        pro,
        seasonSaveData?.fatiguedRiderIds
      );
      resolved.push({
        id: pro.id,
        proId: pro.id,
        name: pro.name,
        team: isWorldChamp ? getNationalTeamDisplayName(activeCountryCode) : pro.team,
        nationality: pro.nationality,
        phenotype: pro.phenotype,
        jerseyColor: palette.jersey,
        criticalPower: eff.effectiveCP,
        baseCriticalPower: eff.baseCP,
        wPrimeMax: eff.effectiveWPrimeMax,
        baseWPrimeMax: eff.baseWPrimeMax,
        weightKg: pro.weightKg,
        maxSprintPower: eff.effectiveSprintPower,
        baseMaxSprintPower: eff.baseSprintPower,
        fatigue: eff.fatigue,
        startingGlycogenPct: eff.startingGlycogenPct,
        hasFatigueContext: Boolean(seasonSaveData || mode === 'stage-race'),
        rating: calculateRiderRating(pro, activeDivision).rating,
        teamRole,
        teamTarget:
          teamRole === 'leader'
            ? teamSelection.leaderTarget
            : teamRole === 'secondary-leader'
            ? teamSelection.secondaryLeaderTarget
            : teamRole === 'third-leader'
            ? teamSelection.thirdLeaderTarget || 'kom'
            : undefined,
        bib: 11 + idx,
      });
    }
    return resolved;
  }, [
    mode,
    isWorldChamp,
    activeCountryCode,
    worldChampFieldPreview,
    tourSaveData,
    seasonSaveData,
    teamSelection,
    effectiveLeaderCount,
    divisionRoster,
    activeDivision,
  ]);

  const previewSquadStates = useMemo(
    () => squadSlots.map(toPreviewRiderState),
    [squadSlots]
  );

  // Build Tour standings summaries when in Stage 2+ of a Stage Race (strictly NO AI jobs shown)
  const tourStandingsContext = useMemo(() => {
    if (mode !== 'stage-race' || !tourSaveData || tourSaveData.completedStages.length === 0) {
      return null;
    }
    const statsList = Object.values(tourSaveData.riderStats);
    const gcList = getSortedGcStandings(statsList);
    const komList = getSortedKomStandings(statsList);
    const sprList = getSortedSprintStandings(statsList);

    const gcRankMap = new Map<string, number>();
    const komRankMap = new Map<string, number>();
    const sprRankMap = new Map<string, number>();
    gcList.forEach((s, idx) => gcRankMap.set(s.riderId, idx + 1));
    komList.forEach((s, idx) => komRankMap.set(s.riderId, idx + 1));
    sprList.forEach((s, idx) => sprRankMap.set(s.riderId, idx + 1));

    const gcLeaderTime = gcList[0]?.netGcTimeSec ?? 0;

    return {
      gcLeader: gcList[0],
      komLeader: komList[0],
      sprintLeader: sprList[0],
      gcLeaderTime,
      gcRankMap,
      komRankMap,
      sprRankMap,
      statsById: tourSaveData.riderStats,
    };
  }, [mode, tourSaveData]);

  const tacticalProfile = useMemo(() => analyzeStageProfile(route), [route]);
  const routeBanners = useMemo(() => resolveRouteBanners(route), [route]);
  const resolvedFinishPoints = useMemo(() => resolveStageFinishPoints(route), [route]);
  const isFlatOrRollingStage =
    !tacticalProfile.isMountainStage &&
    !route.isSummitFinish &&
    resolvedFinishPoints.finishPointsType !== 'kom';
  const feedStations = useMemo(() => resolveCourseFeedStations(route), [route]);
  const nutritionAnalysis = useMemo(() => analyzeRouteNutrition(route), [route]);

  const isStageRaceMode = mode === 'stage-race';
  const resolvedBriefingUciCategory = useMemo(
    () =>
      isWorldChamp
        ? 'worldtour'
        : resolveUciRaceCategory({
            uciCategory: isStageRaceMode
              ? tourSaveData?.tour?.uciCategory ?? teamSelection.uciCategory
              : route.uciCategory ?? teamSelection.uciCategory,
            id: tourSaveData?.tour?.id ?? route.id,
            name: tourName ?? route.name,
            stageCount: isStageRaceMode ? Math.max(2, totalStages || 2) : 1,
          }),
    [isWorldChamp, isStageRaceMode, teamSelection.uciCategory, tourSaveData?.tour?.uciCategory, tourSaveData?.tour?.id, route.uciCategory, route.id, tourName, route.name, totalStages]
  );
  const briefingTeamTierMap = useMemo(
    () => classifyDivisionTeamTiers(activeDivision),
    [activeDivision]
  );
  const activeTeamTier = isWorldChamp
    ? (1 as const)
    : briefingTeamTierMap[activeTeamName]?.tier;

  const availableDomJobOptions = useMemo(
    () => getAvailableDomestiqueStageJobs(squadSlots, isStageRaceMode),
    [squadSlots, isStageRaceMode]
  );

  // Keep jobs synced whenever modal opens or squad composition/roles/targets change
  useEffect(() => {
    if (!isOpen || previewSquadStates.length === 0) return;

    const defaults = assignDefaultJobsToSquad(
      previewSquadStates,
      route,
      tourSaveData?.riderStats,
      undefined,
      isStageRaceMode
    );
    const validDomIds = new Set<string>(
      getAvailableDomestiqueStageJobs(previewSquadStates, isStageRaceMode).map((o) => o.id)
    );

    setJobsByRiderId((prev) => {
      const next: Record<string, StageJob> = {};
      for (const r of previewSquadStates) {
        const isLeader = isLeaderTeamRole(r.teamRole);
        const validSet = isLeader
          ? new Set<string>(getAvailableLeaderStageJobs(r.teamTarget, isStageRaceMode).map((o) => o.id))
          : validDomIds;
        const seedJob = prev[r.id] || initialJobs?.[r.id];
        if (seedJob && validSet.has(seedJob)) {
          next[r.id] = seedJob;
        } else {
          next[r.id] = defaults[r.id];
        }
      }
      return next;
    });
  }, [isOpen, previewSquadStates, route, tourSaveData?.riderStats, initialJobs, isStageRaceMode]);

  // Sprint Train Pre-Race Tactics: Designated Protected Sprinter only (teammates in the sprinter's group auto-order dynamically on Form Train)
  const squadCanonicalIds = useMemo(
    () => squadSlots.map((s) => resolveCanonicalRiderId(s.proId || s.id)),
    [squadSlots]
  );

  const recommendedProtectedSprinterId = useMemo(() => {
    if (!isFlatOrRollingStage || isGroupRide || previewSquadStates.length === 0) return undefined;
    const plan = resolveTeamStagePlan({
      squad: previewSquadStates,
      route,
      division: activeDivision,
      isStageRace: isStageRaceMode,
      uciCategory: resolvedBriefingUciCategory,
      teamTier: activeTeamTier,
    });
    if (!plan.protectedSprinterId) return undefined;
    const matchedSlot = squadSlots.find(
      (s) => s.id === plan.protectedSprinterId || s.proId === plan.protectedSprinterId
    );
    const canonical = resolveCanonicalRiderId(
      matchedSlot?.proId || matchedSlot?.id || plan.protectedSprinterId
    );
    return squadCanonicalIds.includes(canonical) ? canonical : undefined;
  }, [isFlatOrRollingStage, isGroupRide, previewSquadStates, route, activeDivision, isStageRaceMode, resolvedBriefingUciCategory, activeTeamTier, squadSlots, squadCanonicalIds]);

  const effectiveProtectedSprinterId = useMemo(() => {
    if (teamSelection.protectedSprinterId === '') return undefined;
    const raw = teamSelection.protectedSprinterId
      ? resolveCanonicalRiderId(teamSelection.protectedSprinterId)
      : undefined;
    if (raw && squadCanonicalIds.includes(raw)) return raw;
    if (teamSelection.protectedSprinterId === undefined && isFlatOrRollingStage) {
      return recommendedProtectedSprinterId;
    }
    return undefined;
  }, [teamSelection.protectedSprinterId, squadCanonicalIds, isFlatOrRollingStage, recommendedProtectedSprinterId]);

  const handleSelectProtectedSprinter = (nextCanonicalId: string) => {
    soundManager.playClick();
    const nextProtected = nextCanonicalId || '';
    if (nextProtected) {
      const matchedSlot = squadSlots.find(
        (s) => resolveCanonicalRiderId(s.proId || s.id) === nextProtected
      );
      if (matchedSlot && jobsByRiderId[matchedSlot.id] === 'lead-out') {
        setJobsByRiderId((prev) => ({ ...prev, [matchedSlot.id]: 'protect-leader' }));
      }
    }
    onChangeTeamSelection({
      ...teamSelection,
      protectedSprinterId: nextProtected,
      leadOutOrderIds: undefined,
      sprintTrainIncludedIds: undefined,
    });
  };

  const careerBriefingPlayerId = useMemo(
    () => getResolvedPlayerRiderIdInSelection(teamSelection),
    [teamSelection]
  );

  const careerDsRacePlan = useMemo(() => {
    if (!careerLockedSquad || !careerAssignedRole || squadSlots.length === 0) return null;
    const squadMembers = squadSlots.map((slot) => {
      const fallbackJob: StageJob = isLeaderTeamRole(slot.teamRole)
        ? 'win-stage'
        : 'protect-leader';
      const job = jobsByRiderId[slot.id] || initialJobs?.[slot.id] || fallbackJob;
      return {
        id: slot.id,
        proId: slot.proId,
        name: slot.name,
        teamRole: slot.teamRole,
        teamTarget: slot.teamTarget,
        job,
      };
    });
    const playerMember = squadMembers.find(
      (m) =>
        resolveCanonicalRiderId(m.proId || m.id) === careerBriefingPlayerId ||
        m.id === careerBriefingPlayerId
    );
    const effectivePlayerRole: StageRaceTeamRole =
      careerEventKind === 'nationals' || squadMembers.length <= 1
        ? careerAssignedRole
        : playerMember?.teamRole ?? careerAssignedRole;
    const effectivePlayerJob: StageJob =
      playerMember?.job ||
      (careerAssignedRole === 'domestique' ? 'protect-leader' : 'win-stage');

    const playerSlot = squadSlots.find(
      (s) =>
        resolveCanonicalRiderId(s.proId || s.id) === careerBriefingPlayerId ||
        s.id === careerBriefingPlayerId
    );

    const startlistObjectiveField: Array<ObjectiveRiderInput & { rating?: number }> = (() => {
      if (mode === 'stage-race' && tourSaveData?.lockedRoster && tourSaveData.lockedRoster.length > 0) {
        return tourSaveData.lockedRoster.map((r) => ({
          id: r.id,
          proId: resolveCanonicalRiderId(r.id),
          criticalPower: r.baseCriticalPower ?? r.criticalPower,
          wPrimeMax: r.baseWPrimeMax ?? r.wPrimeMax,
          weightKg: r.weightKg,
          maxSprintPower: r.baseMaxSprintPower ?? r.maxSprintPower,
          cdaBase: r.cdaBase,
          phenotype: r.phenotype,
          archetype: r.archetype,
          rating: r.rating,
        }));
      }
      if (isWorldChamp) {
        const pel = createWorldChampionshipsPeloton(
          {
            ...teamSelection,
            division: activeDivision,
            countryCode: activeCountryCode,
            worldChampPelotonSize: effectiveWorldChampPelotonSize,
          },
          effectiveWorldChampPelotonSize,
          activeDivision,
          route
        );
        return pel.map((r) => ({
          id: r.id,
          proId: resolveCanonicalRiderId(r.id),
          criticalPower: r.criticalPower,
          wPrimeMax: r.wPrimeMax,
          weightKg: r.weightKg,
          maxSprintPower: r.maxSprintPower,
          phenotype: r.phenotype,
          archetype: r.archetype,
          rating: r.rating,
        }));
      }
      if (careerEventKind === 'nationals' && playerSlot?.nationality) {
        const nat = playerSlot.nationality.toUpperCase();
        const compatriots = divisionRoster.filter(
          (r) => (r.nationality || '').toUpperCase() === nat
        );
        if (compatriots.length > 0) {
          return compatriots.map((r) => ({
            id: r.id,
            proId: resolveCanonicalRiderId(r.id),
            criticalPower: r.criticalPower,
            wPrimeMax: resolveRiderWPrimeJoules(r),
            weightKg: r.weightKg,
            maxSprintPower: getProRiderSprintPower(r),
            phenotype: r.phenotype,
            rating: calculateRiderRating(r, activeDivision).rating,
          }));
        }
      }
      if (squadSlots.length >= 2) {
        const pel = createCustomTeamPeloton(
          { ...teamSelection, division: activeDivision },
          activeDivision,
          {
            route,
            uciCategory: resolvedBriefingUciCategory,
            isStageRace: isStageRaceMode,
          }
        );
        return pel.map((r) => ({
          id: r.id,
          proId: resolveCanonicalRiderId(r.id),
          criticalPower: r.criticalPower,
          wPrimeMax: r.wPrimeMax,
          weightKg: r.weightKg,
          maxSprintPower: r.maxSprintPower,
          phenotype: r.phenotype,
          archetype: r.archetype,
          rating: r.rating,
        }));
      }
      return divisionRoster.map((r) => ({
        id: r.id,
        proId: resolveCanonicalRiderId(r.id),
        criticalPower: r.criticalPower,
        wPrimeMax: resolveRiderWPrimeJoules(r),
        weightKg: r.weightKg,
        maxSprintPower: getProRiderSprintPower(r),
        phenotype: r.phenotype,
        rating: calculateRiderRating(r, activeDivision).rating,
      }));
    })();

    const objectiveField: ObjectiveRiderInput[] = startlistObjectiveField;

    const targetLeaderRole: StageRaceTeamRole =
      effectivePlayerJob === 'protect-secondary'
        ? 'secondary-leader'
        : effectivePlayerJob === 'protect-third'
          ? 'third-leader'
          : 'leader';
    const primaryLeaderSlot =
      effectivePlayerRole !== 'domestique'
        ? playerSlot ?? squadSlots.find((s) => isLeaderTeamRole(s.teamRole)) ?? squadSlots[0]
        : squadSlots.find((s) => s.teamRole === targetLeaderRole && s.id !== playerSlot?.id) ??
          squadSlots.find((s) => isLeaderTeamRole(s.teamRole) && s.id !== playerSlot?.id) ??
          squadSlots.find((s) => isLeaderTeamRole(s.teamRole)) ??
          playerSlot;

    const leaderObjectiveInput: ObjectiveRiderInput | undefined = primaryLeaderSlot
      ? {
          id: primaryLeaderSlot.proId || primaryLeaderSlot.id,
          proId: resolveCanonicalRiderId(primaryLeaderSlot.proId || primaryLeaderSlot.id),
          criticalPower: primaryLeaderSlot.baseCriticalPower ?? primaryLeaderSlot.criticalPower,
          wPrimeMax: primaryLeaderSlot.baseWPrimeMax ?? primaryLeaderSlot.wPrimeMax,
          weightKg: primaryLeaderSlot.weightKg,
          maxSprintPower: primaryLeaderSlot.baseMaxSprintPower ?? primaryLeaderSlot.maxSprintPower,
          phenotype: primaryLeaderSlot.phenotype,
          isProtectedSprinter:
            resolveCanonicalRiderId(primaryLeaderSlot.proId || primaryLeaderSlot.id) ===
            effectiveProtectedSprinterId,
        }
      : undefined;

    const leaderGoal =
      leaderObjectiveInput && objectiveField.length > 0
        ? resolveRealisticLeaderGoal({
            route,
            leader: leaderObjectiveInput,
            field: objectiveField,
            division: activeDivision,
            teamStageGoal:
              primaryLeaderSlot?.teamTarget === 'sprint' ? 'sprint-stage' : undefined,
          })
        : null;

    const domestiqueReleasePlan =
      effectivePlayerRole === 'domestique' &&
      playerSlot &&
      objectiveField.length > 0 &&
      careerEventKind !== 'nationals'
        ? resolveDomestiqueReleasePoint({
            route,
            domestique: {
              id: playerSlot.proId || playerSlot.id,
              proId: resolveCanonicalRiderId(playerSlot.proId || playerSlot.id),
              criticalPower: playerSlot.baseCriticalPower ?? playerSlot.criticalPower,
              wPrimeMax: playerSlot.baseWPrimeMax ?? playerSlot.wPrimeMax,
              weightKg: playerSlot.weightKg,
              maxSprintPower: playerSlot.baseMaxSprintPower ?? playerSlot.maxSprintPower,
              phenotype: playerSlot.phenotype,
            },
            leader: leaderObjectiveInput,
            field: objectiveField,
            stageJob: effectivePlayerJob,
            division: activeDivision,
          })
        : null;

    let computedExpectedRank = careerExpectedRank;
    let computedFieldSize = careerFieldSize;
    if (startlistObjectiveField.length > 0 && playerSlot && careerEventKind !== 'nationals') {
      const playerCanon = resolveCanonicalRiderId(playerSlot.proId || playerSlot.id);
      const sortedByRating = [...startlistObjectiveField].sort(
        (a, b) => (b.rating ?? 0) - (a.rating ?? 0)
      );
      const pIdx = sortedByRating.findIndex(
        (r) =>
          resolveCanonicalRiderId(r.proId || r.id) === playerCanon ||
          r.id === playerSlot.id
      );
      if (pIdx >= 0) {
        computedFieldSize = sortedByRating.length;
        computedExpectedRank = computeExpectedRank({
          preRaceRatingRank: pIdx + 1,
          fieldSize: sortedByRating.length,
        });
      }
    }

    return buildCareerDsRacePlan({
      route,
      eventName: careerEventName || tourName,
      eventKind: careerEventKind,
      isStageRace: mode === 'stage-race',
      stageNumber,
      totalStages,
      playerId: playerMember?.id || careerBriefingPlayerId,
      playerRole: effectivePlayerRole,
      playerJob: effectivePlayerJob,
      squad: squadMembers,
      protectedSprinterId: effectiveProtectedSprinterId,
      leaderGoal,
      leaderGoalRiderName: primaryLeaderSlot?.name,
      domestiqueReleasePlan,
      expectedRank: computedExpectedRank,
      fieldSize: computedFieldSize,
    });
  }, [
    careerLockedSquad,
    careerAssignedRole,
    careerEventName,
    careerEventKind,
    careerExpectedRank,
    careerFieldSize,
    careerBriefingPlayerId,
    squadSlots,
    jobsByRiderId,
    initialJobs,
    route,
    tourName,
    mode,
    isWorldChamp,
    teamSelection,
    activeCountryCode,
    effectiveWorldChampPelotonSize,
    stageNumber,
    totalStages,
    effectiveProtectedSprinterId,
    tourSaveData,
    divisionRoster,
    activeDivision,
  ]);

  if (!isOpen) return null;

  const activeTeamPalette = isWorldChamp
    ? worldChampFieldPreview?.userNation.palette ||
      getNationalTeamSpec(activeCountryCode).primary
    : getTeamPalette(activeTeamName, activeDivision);

  const handleSelectCountry = (countryCode: string) => {
    soundManager.playClick();
    setJobsByRiderId({});
    const nextSel = buildWorldChampionshipsTeamSelectionForCountry(
      countryCode,
      activeDivision,
      undefined,
      effectiveWorldChampPelotonSize,
      route
    );
    onChangeTeamSelection(nextSel);
  };

  const handleSelectTeam = (teamName: string) => {
    soundManager.playClick();
    const teamPool = divisionRoster.filter((r) => r.team === teamName);
    const roster = teamPool
      .map((pro) => ({ pro, rating: calculateRiderRating(pro, activeDivision).rating }))
      .sort((a, b) => b.rating - a.rating);

    if (isGroupRide && onChangeGroupRideSelection) {
      const defaultIds = roster.slice(0, Math.min(3, roster.length)).map((item) => item.pro.id);
      onChangeGroupRideSelection({
        division: activeDivision,
        teamName,
        playerRiderId: defaultIds[0] || '',
        riderIds: defaultIds,
      });
      return;
    }

    const selectedTeamTier = briefingTeamTierMap[teamName]?.tier;
    const courseFitSquad = selectCourseFitSquad({
      pool: roster,
      squadSize: maxSquadSize,
      division: activeDivision,
      route,
      tour: tourSaveData?.tour ?? null,
      isStageRace: isStageRaceMode,
      uciCategory: resolvedBriefingUciCategory,
      teamTier: selectedTeamTier,
    }).map((item) => item.pro);
    const topSquad = courseFitSquad.length > 0
      ? courseFitSquad
      : roster.slice(0, maxSquadSize).map((item) => item.pro);
    const plan = resolveTeamStagePlan({
      squad: topSquad,
      route,
      division: activeDivision,
      isStageRace: isStageRaceMode,
      uciCategory: resolvedBriefingUciCategory,
      teamTier: selectedTeamTier,
    });
    const orderedIds = plan.orderedRiderIds.length > 0
      ? plan.orderedRiderIds
      : topSquad.map((p) => p.id);
    setJobsByRiderId({});
    onChangeTeamSelection({
      ...teamSelection,
      division: activeDivision,
      teamName,
      ridersPerTeam: maxSquadSize,
      riderIds: orderedIds,
      playerRiderId: orderedIds[0],
      leaderCount: plan.leaderCount,
      leaderTarget: plan.leaderTarget,
      secondaryLeaderTarget: plan.secondaryLeaderTarget,
      thirdLeaderTarget: plan.thirdLeaderTarget,
      protectedSprinterId: plan.protectedSprinterId,
      leadOutOrderIds: undefined,
      sprintTrainIncludedIds: undefined,
      uciCategory: resolvedBriefingUciCategory,
      isStageRace: isStageRaceMode,
      teamCount: clampTeamRaceCount(teamSelection.teamCount, activeDivision, maxSquadSize),
    });
  };

  const handleToggleRosterRider = (riderId: string) => {
    soundManager.playClick();
    if (isGroupRide && groupRideSelection && onChangeGroupRideSelection) {
      const current = [...groupRideSelection.riderIds];
      const existingIdx = current.indexOf(riderId);
      if (existingIdx !== -1) {
        current.splice(existingIdx, 1);
        const nextPlayerId =
          groupRideSelection.playerRiderId === riderId
            ? current[0] || ''
            : groupRideSelection.playerRiderId;
        onChangeGroupRideSelection({
          ...groupRideSelection,
          playerRiderId: nextPlayerId,
          riderIds: current,
        });
      } else {
        current.push(riderId);
        onChangeGroupRideSelection({
          ...groupRideSelection,
          playerRiderId: groupRideSelection.playerRiderId || riderId,
          riderIds: current,
        });
      }
      return;
    }

    const current = [...teamSelection.riderIds];
    const existingIdx = current.indexOf(riderId);
    if (existingIdx !== -1) {
      current.splice(existingIdx, 1);
      const nextPlayerId =
        teamSelection.playerRiderId === riderId
          ? current[0]
          : teamSelection.playerRiderId;
      onChangeTeamSelection({
        ...teamSelection,
        riderIds: current,
        playerRiderId: nextPlayerId,
      });
      return;
    }
    if (current.length < maxSquadSize) {
      current.push(riderId);
    } else {
      current[maxSquadSize - 1] = riderId;
    }
    onChangeTeamSelection({ ...teamSelection, riderIds: current });
  };

  const handlePromoteSlot = (fromIdx: number, toIdx: 0 | 1 | 2) => {
    soundManager.playClick();
    onChangeTeamSelection(promoteRiderSlotInSelection(teamSelection, fromIdx, toIdx));
  };

  const handleDemoteSlot = (slotIdx: 0 | 1 | 2) => {
    soundManager.playClick();
    onChangeTeamSelection(demoteLeaderSlotInSelection(teamSelection, slotIdx));
  };

  const resolvedPlayerId = getResolvedPlayerRiderIdInSelection(teamSelection);
  const playerRoleInSquad = getSelectedPlayerRoleInSquad(teamSelection);
  const isDomestiqueMode = playerRoleInSquad === 'domestique' && squadSlots.length >= 2;

  const handleToggleDomestiqueMode = () => {
    if (squadSlots.length < 2) return;
    soundManager.playClick();
    const enablingDomMode = !isDomestiqueMode;
    const nextSel = setPlayerDomestiqueMode(teamSelection, enablingDomMode);
    if (enablingDomMode) {
      const nextPlayerCanonical = getResolvedPlayerRiderIdInSelection(nextSel);
      const matchedSlot = squadSlots.find(
        (s) => resolveCanonicalRiderId(s.proId || s.id) === nextPlayerCanonical
      );
      if (matchedSlot) {
        setJobsByRiderId((prev) => ({
          ...prev,
          [matchedSlot.id]: 'protect-leader',
        }));
      }
    }
    onChangeTeamSelection(nextSel);
  };

  const handleSetPlayerRider = (riderId: string) => {
    soundManager.playClick();
    onChangeTeamSelection(setPlayerRiderInSelection(teamSelection, riderId));
  };

  const handleAutoAssignBestTactics = () => {
    soundManager.playClick();
    const defaults = assignDefaultJobsToSquad(
      previewSquadStates,
      route,
      tourSaveData?.riderStats,
      undefined,
      isStageRaceMode
    );
    setJobsByRiderId(defaults);
    if (Array.isArray(teamSelection.sprintTrainIncludedIds)) {
      onChangeTeamSelection({
        ...teamSelection,
        sprintTrainIncludedIds: undefined,
      });
    }
  };

  const trainingStyle: TrainingStyle = groupRideSelection?.trainingStyle || 'paceline';
  const chaingangIntensity: ChaingangIntensity =
    groupRideSelection?.chaingangIntensity || CHAINGANG_DEFAULT_INTENSITY;
  const isChaingangMode = isGroupRide && trainingStyle === 'chaingang';

  const isSquadReady = isGroupRide
    ? isChaingangMode
      ? chosenGroupRiders.length >= CHAINGANG_MIN_RIDERS
      : chosenGroupRiders.length >= 1
    : careerLockedSquad
    ? squadSlots.length >= 1
    : isWorldChamp
    ? squadSlots.length === maxSquadSize && squadSlots.length >= 1
    : squadSlots.length === maxSquadSize;
  const twoColumnPickerLayout =
    !careerLockedSquad && (mode === 'single-team' || isGroupRide || isWorldChamp);

  const stageDisplayTitle = formatBriefingStageTitle(route, stageNumber, tourName);
  const stageHeaderLabel =
    stageDisplayTitle === `Stage ${stageNumber || 1}`
      ? `Stage ${stageNumber || 1}`
      : `Stage ${stageNumber || 1}: ${stageDisplayTitle}`;
  const summitFinishText = formatSummitFinishHighlight(route);
  const stageArchetype = classifyCourseArchetype(route).archetype;
  const finishClassificationLabel = summitFinishText
    ? `▲ ${summitFinishText}`
    : resolvedFinishPoints.finishPointsType === 'kom'
    ? isStageRaceMode
      ? `Summit Finish (${resolvedFinishPoints.finishKomCategory ? KOM_CATEGORY_LABELS[resolvedFinishPoints.finishKomCategory] : 'KOM'})`
      : 'Summit Finish'
    : resolvedFinishPoints.finishPointsType === 'sprint'
    ? stageArchetype === 'pure-sprint'
      ? 'Sprint Finish'
      : stageArchetype === 'reduced-sprint'
      ? 'Reduced Sprint'
      : isStageRaceMode
      ? 'Flat Line · Sprint Pts'
      : 'Flat Finish'
    : 'Flat / Unclassified Finish';
  const uciMeta = getUciCategoryMeta(resolvedBriefingUciCategory, {
    isStageRace: isStageRaceMode,
    division: activeDivision,
  });
  const uciBadgeText = isWorldChamp ? 'WC' : uciMeta.uciCode;
  const activeTeamTierBadge = !isWorldChamp && activeTeamTier ? getTeamTierShortTag(activeTeamTier) : null;
  const finishBadgeTone =
    summitFinishText || resolvedFinishPoints.finishPointsType === 'kom'
      ? 'bg-[#E52521]/20 text-rose-300 border-[#E52521]/70'
      : resolvedFinishPoints.finishPointsType === 'sprint'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/60'
      : 'bg-[#1A2234] text-slate-300 border-[#2C3B59]';

  const stageBriefCard = (
    <div className="p-2.5 bg-[#0B0F1A] border-2 border-[#2C3B59] font-mono text-[13px] flex-shrink-0">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-[#2C3B59]">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="font-bold text-[#FFD700] truncate">
            {formatStartFinishSummary(route) || stageDisplayTitle}
          </span>
          {!isGroupRide && (
            <span
              data-testid="briefing-uci-badge"
              className={`text-[10px] font-bold border px-1.5 py-0.5 whitespace-nowrap ${uciMeta.badgeClass}`}
              title={`${uciMeta.label} (${uciBadgeText})`}
            >
              {uciBadgeText}
            </span>
          )}
          {!isGroupRide && activeTeamTierBadge && (
            <span
              className="text-[10px] font-bold border px-1.5 py-0.5 whitespace-nowrap bg-[#1A2234] text-slate-200 border-[#3A4D73]"
              title={`Squad division: ${activeTeamTierBadge}`}
            >
              {activeTeamTierBadge}
            </span>
          )}
          <span
            className={`text-[11px] font-bold border px-1.5 py-0.5 whitespace-nowrap ${finishBadgeTone}`}
          >
            {finishClassificationLabel}
          </span>
        </div>
        {onChangeRoute && (
          <button
            type="button"
            data-testid="briefing-change-route-btn"
            onClick={() => {
              soundManager.playClick();
              onChangeRoute();
            }}
            className="pixel-btn text-[11px] py-0.5 px-2 bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] border border-[#3A4D73] font-bold cursor-pointer whitespace-nowrap"
          >
            Change Course
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs tabular-nums mb-1.5">
        <span className="font-bold text-slate-100">{route.totalDistanceKm} km</span>
        <span className="text-slate-500">·</span>
        <span className="text-slate-300">+{route.totalAscentMeters}m D+</span>
        <span className="text-slate-500">·</span>
        <span className="text-slate-300">
          Est. {formatDurationMinutes(nutritionAnalysis.expectedMinutes)}
        </span>
        {!isGroupRide && isStageRaceMode && (
          <>
            <span className="text-slate-500">·</span>
            <span className="text-rose-400 font-bold">{tacticalProfile.komCount} KOM</span>
            <span className="text-slate-500">·</span>
            <span className="text-emerald-400 font-bold">
              {tacticalProfile.sprintCount} {tacticalProfile.sprintCount === 1 ? 'Sprint' : 'Sprints'}
            </span>
          </>
        )}
        {!isGroupRide && !isStageRaceMode && tacticalProfile.komCount > 0 && (
          <>
            <span className="text-slate-500">·</span>
            <span className="text-rose-400 font-bold">
              {tacticalProfile.komCount} {tacticalProfile.komCount === 1 ? 'Climb' : 'Climbs'}
            </span>
          </>
        )}
        <span className="text-slate-500">·</span>
        <span className="text-[#FFD700] font-bold">{feedStations.length} Feed</span>
      </div>

      <div className="mb-1.5">
        {tacticalProfile.biggestClimbName ? (
          <span className="inline-block text-xs font-bold bg-[#E52521]/15 text-rose-300 border border-[#E52521]/60 px-2 py-0.5">
            Key Climb: {tacticalProfile.biggestClimbName} (
            {tacticalProfile.biggestClimbStartKm.toFixed(1)}–
            {tacticalProfile.biggestClimbEndKm.toFixed(1)}km)
          </span>
        ) : (
          <span className="inline-block text-xs font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/50 px-2 py-0.5">
            Flat / Sprinter-Favored Profile
          </span>
        )}
      </div>

      <BriefingCourseProfile
        route={route}
        banners={routeBanners}
        feedStationsKm={feedStations}
        tacticalProfile={tacticalProfile}
        showRaceBanners={!isGroupRide}
        highlightedBannerId={highlightedBannerId}
        onHoverBanner={setHighlightedBannerId}
      />

      {!isGroupRide && routeBanners.length > 0 && (
        <div className="mt-1.5 pt-1.5 border-t border-[#2C3B59] flex flex-wrap gap-1.5 text-[11px]">
          {routeBanners.map((b) => {
            const isHighlighted = highlightedBannerId === b.id;
            return (
              <span
                key={b.id}
                onMouseEnter={() => setHighlightedBannerId(b.id)}
                onMouseLeave={() => setHighlightedBannerId(null)}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 border tabular-nums cursor-pointer transition-colors ${
                  b.type === 'kom'
                    ? isHighlighted
                      ? 'bg-[#E52521] text-white border-white font-bold'
                      : 'bg-[#E52521]/15 text-rose-300 border-[#E52521]/50 hover:border-rose-300'
                    : isHighlighted
                    ? 'bg-emerald-500 text-[#070B14] border-white font-bold'
                    : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/50 hover:border-emerald-300'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    b.type === 'kom' ? 'bg-rose-400' : 'bg-emerald-400'
                  }`}
                />
                {b.name}
                {b.type === 'kom' && b.category
                  ? ` (${KOM_CATEGORY_LABELS[b.category]})`
                  : ''}{' '}
                @ {b.distanceKm.toFixed(1)}km
              </span>
            );
          })}
        </div>
      )}
    </div>
  );

  const standingsSection = tourStandingsContext ? (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono text-xs flex-shrink-0">
      <div className="p-2 bg-[#FFD700]/12 border border-[#FFD700]/65">
        <div className="font-pixel text-[9px] text-[#FFD700]">YELLOW JERSEY</div>
        <div className="font-bold text-slate-100 truncate mt-0.5">
          {tourStandingsContext.gcLeader
            ? `${getCountryFlag(tourStandingsContext.gcLeader.nationality)} ${getRiderLastName(
                tourStandingsContext.gcLeader.riderName
              )}`
            : '—'}
        </div>
      </div>
      <div className="p-2 bg-[#E52521]/12 border border-[#E52521]/65">
        <div className="font-pixel text-[9px] text-rose-300">POLKA DOT (KOM)</div>
        <div className="font-bold text-slate-100 truncate mt-0.5">
          {tourStandingsContext.komLeader
            ? `${getCountryFlag(tourStandingsContext.komLeader.nationality)} ${getRiderLastName(
                tourStandingsContext.komLeader.riderName
              )} (${tourStandingsContext.komLeader.komPoints} pts)`
            : '—'}
        </div>
      </div>
      <div className="p-2 bg-emerald-500/12 border border-emerald-500/65">
        <div className="font-pixel text-[9px] text-emerald-300">GREEN JERSEY (SPR)</div>
        <div className="font-bold text-slate-100 truncate mt-0.5">
          {tourStandingsContext.sprintLeader
            ? `${getCountryFlag(tourStandingsContext.sprintLeader.nationality)} ${getRiderLastName(
                tourStandingsContext.sprintLeader.riderName
              )} (${tourStandingsContext.sprintLeader.sprintPoints} pts)`
            : '—'}
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div
      data-testid={
        isGroupRide
          ? 'group-ride-briefing-modal'
          : isWorldChamp
          ? 'world-championships-briefing-modal'
          : 'team-briefing-modal'
      }
      className="fixed inset-0 z-50 bg-[#070B14]/85 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto cp-scrollbar"
    >
      <div className="max-w-6xl w-full pixel-box-navy overflow-hidden relative z-10 shadow-2xl my-auto max-h-[95vh] flex flex-col text-slate-100">
        <div
          className={
            isWorldChamp
              ? 'h-1.5 w-full flex-shrink-0 bg-gradient-to-r from-[#0284C7] via-[#E52521] via-[#FFD700] to-[#16A34A]'
              : 'racing-stripe-bar flex-shrink-0'
          }
        />
        <div className="p-3.5 sm:p-4 flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Modal Header */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b-2 border-[#2C3B59] mb-2.5 flex-shrink-0">
            <div className="min-w-0">
              <div className="font-pixel text-[10px] text-[#00E5FF] uppercase tracking-widest">
                {stepBadgeLabel ||
                  (mode === 'stage-race'
                    ? `STAGE RACE · STAGE ${stageNumber || 1}/${totalStages || 1}`
                    : isGroupRide
                    ? 'TEAM GROUP RIDE · TEAM & TEAMMATE SELECTION'
                    : isWorldChamp
                    ? 'WORLD CHAMPIONSHIPS · NATIONAL SQUAD & TACTICS'
                    : 'TEAMS RACE · SQUAD SELECTION & PRE-RACE BRIEFING')}
              </div>
              <h2 className="font-pixel text-[16px] sm:text-[20px] text-[#FFD700] truncate">
                {mode === 'stage-race'
                  ? tourName
                    ? `${tourName} · ${stageHeaderLabel}`
                    : stageHeaderLabel
                  : careerLockedSquad && careerEventName
                  ? careerEventName
                  : isGroupRide
                  ? `GROUP RIDE · ${route.name}`
                  : isWorldChamp
                  ? `WORLD CHAMPIONSHIPS · ${route.name}`
                  : `TEAM BRIEFING · ${route.name}`}
              </h2>
            </div>
          </div>

          {/* Main Content Grid */}
          <div
            className={`flex-1 min-h-0 ${
              twoColumnPickerLayout
                ? 'flex flex-col lg:flex-row gap-3 overflow-y-auto lg:overflow-hidden cp-scrollbar'
                : 'grid grid-cols-1 lg:grid-cols-12 gap-3 overflow-y-auto lg:overflow-hidden cp-scrollbar'
            }`}
          >
            {/* Left Column (Single Teams Race & Group Ride): Pick WorldTour Team & Riders */}
            {twoColumnPickerLayout && (
              <div className="w-full lg:w-[440px] flex-shrink-0 flex flex-col gap-2.5 overflow-y-auto pr-1 cp-scrollbar">
                {/* Step 1: Team Picker (WorldTour Team OR National Team) + Search */}
                <div className="p-2.5 bg-[#121824] border-2 border-[#2C3B59] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-pixel text-[11px] text-[#00E5FF] uppercase">
                      {isWorldChamp
                        ? `1. NATIONAL TEAM (${allNationalSummaries.length})`
                        : `1. WORLDTOUR TEAM (${allTeamSummaries.length})`}
                    </span>
                    <span className="font-mono text-xs font-bold text-[#FFD700] truncate">
                      {isWorldChamp ? `${getCountryFlag(activeCountryCode)} ${activeTeamName}` : activeTeamName}
                    </span>
                  </div>

                  <input
                    type="text"
                    value={teamQuery}
                    onChange={(e) => setTeamQuery(e.target.value)}
                    placeholder={
                      isWorldChamp
                        ? 'Search country, code (NED, BEL), or star rider...'
                        : 'Search team or star rider...'
                    }
                    className="w-full bg-[#0B0F1A] border-2 border-[#2C3B59] text-slate-100 placeholder:text-slate-500 px-2 py-1 text-[13px] font-mono focus:outline-none focus:border-[#00E5FF]"
                  />

                  <div className="max-h-36 overflow-y-auto space-y-1 pr-1 cp-scrollbar">
                    {isWorldChamp
                      ? filteredNationalSummaries.map((nation) => {
                          const isSelected = nation.countryCode === activeCountryCode;
                          return (
                            <button
                              key={nation.countryCode}
                              type="button"
                              onClick={() => handleSelectCountry(nation.countryCode)}
                              className={`w-full text-left p-1.5 border transition-all cursor-pointer flex items-center gap-2 ${
                                isSelected
                                  ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[2px_2px_0px_#070B14]'
                                  : 'bg-[#161E2E] hover:bg-[#1E2940] border-[#2C3B59] hover:border-[#00E5FF]/60'
                              }`}
                            >
                              <span
                                className="w-3.5 h-5 border border-[#070B14] shrink-0"
                                style={{
                                  background: `linear-gradient(135deg, ${nation.palette.jersey} 65%, ${nation.palette.accent} 65%)`,
                                }}
                              />
                              <span className="shrink-0">{nation.flag}</span>
                              <div className="min-w-0 flex-1">
                                <div className="font-mono text-[13px] font-bold text-slate-100 truncate">
                                  {nation.teamName}{' '}
                                  <span className="text-[11px] font-normal text-slate-400">
                                    ({nation.maxSquadSize}/{nation.riderCount})
                                  </span>
                                </div>
                                <div className="font-mono text-[11px] text-slate-400 truncate">
                                  {nation.topRiderNames.map((n) => getRiderLastName(n)).join(', ')}
                                </div>
                              </div>
                              <span
                                className="font-mono text-xs font-bold text-[#FFD700] tabular-nums shrink-0"
                                title={`Top ${nation.maxSquadSize} Sum: ★${nation.top5SumRating.toFixed(1)} · Avg: ★${nation.top5AvgRating.toFixed(1)}`}
                              >
                                ★{nation.top5SumRating.toFixed(1)}
                              </span>
                            </button>
                          );
                        })
                      : filteredTeamSummaries.map((team) => {
                          const isSelected = team.teamName === activeTeamName;
                          return (
                            <button
                              key={team.teamName}
                              type="button"
                              onClick={() => handleSelectTeam(team.teamName)}
                              className={`w-full text-left p-1.5 border transition-all cursor-pointer flex items-center gap-2 ${
                                isSelected
                                  ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[2px_2px_0px_#070B14]'
                                  : 'bg-[#161E2E] hover:bg-[#1E2940] border-[#2C3B59] hover:border-[#00E5FF]/60'
                              }`}
                            >
                              <span
                                className="w-3.5 h-5 border border-[#070B14] shrink-0"
                                style={{
                                  background: `linear-gradient(135deg, ${team.palette.jersey} 65%, ${team.palette.accent} 65%)`,
                                }}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="font-mono text-[13px] font-bold text-slate-100 truncate">
                                  {team.teamName}
                                </div>
                                <div className="font-mono text-[11px] text-slate-400 truncate">
                                  {team.topRiderNames.map((n) => getRiderLastName(n)).join(', ')}
                                </div>
                              </div>
                              <span
                                className="font-mono text-xs font-bold text-[#FFD700] tabular-nums shrink-0"
                                title={`Team Rating (Top ${team.squadSize} Avg): ★${team.teamRating.toFixed(1)}`}
                              >
                                ★{team.teamRating.toFixed(1)}
                              </span>
                            </button>
                          );
                        })}
                  </div>
                </div>

                {/* Step 2: Pick Riders from Selected Team / Country */}
                <div className="p-2.5 bg-[#121824] border-2 border-[#2C3B59] space-y-2">
                  <div className={isGroupRide ? 'space-y-1.5' : 'flex items-center justify-between gap-2'}>
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="w-3 h-3 border border-[#070B14] shrink-0"
                          style={{ backgroundColor: activeTeamPalette.jersey }}
                        />
                        <span className="font-pixel text-[11px] text-[#00E5FF] uppercase">
                          {isGroupRide
                            ? `2. PICK TEAMMATES (${chosenGroupRiders.length}/${activeTeamRoster.length})`
                            : isWorldChamp
                            ? `2. PICK NATIONAL SQUAD (${squadSlots.length}/${maxSquadSize})`
                            : `2. PICK ${maxSquadSize} RIDERS (${squadSlots.length}/${maxSquadSize})`}
                        </span>
                      </div>
                      {!isGroupRide && (
                        <button
                          type="button"
                          onClick={() => {
                            soundManager.playClick();
                            onChangeTeamSelection({
                              ...teamSelection,
                              riderIds: activeTeamRoster
                                .slice(0, maxSquadSize)
                                .map((item) => item.pro.id),
                            });
                          }}
                          className="px-2 py-0.5 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] border border-[#070B14] text-[#121824] text-[11px] font-mono font-bold cursor-pointer whitespace-nowrap shrink-0"
                        >
                          ★ Auto Top {maxSquadSize}
                        </button>
                      )}
                    </div>
                    {isGroupRide && groupRideSelection && onChangeGroupRideSelection && (
                      <div className="flex items-center gap-1 flex-wrap">
                        <button
                          type="button"
                          data-testid="group-ride-select-solo"
                          onClick={() => {
                            soundManager.playClick();
                            const soloId =
                              groupRideSelection.playerRiderId &&
                              activeTeamRoster.some(
                                (item) => item.pro.id === groupRideSelection.playerRiderId
                              )
                                ? groupRideSelection.playerRiderId
                                : activeTeamRoster[0]?.pro.id || '';
                            onChangeGroupRideSelection({
                              ...groupRideSelection,
                              playerRiderId: soloId,
                              riderIds: soloId ? [soloId] : [],
                            });
                          }}
                          className={`px-2 py-0.5 border text-[11px] font-mono font-bold cursor-pointer whitespace-nowrap ${
                            chosenGroupRiders.length === 1
                              ? 'bg-[#FFD700] text-[#121824] border-[#070B14]'
                              : 'bg-[#1A2234] hover:bg-[#243049] border-[#2C3B59] text-slate-200'
                          }`}
                        >
                          Solo
                        </button>
                        {GROUP_RIDE_COMPANION_PRESETS.map((companionCount) => {
                          const isMatched =
                            chosenGroupRiders.length ===
                            Math.min(activeTeamRoster.length, companionCount + 1);
                          return (
                            <button
                              key={companionCount}
                              type="button"
                              data-testid={`group-ride-select-${companionCount}`}
                              title={`Select ${companionCount} closest-rated companions (+ you)`}
                              onClick={() => {
                                soundManager.playClick();
                                const resolvedPlayer =
                                  activeTeamRoster.find(
                                    (item) => item.pro.id === groupRideSelection.playerRiderId
                                  )?.pro ?? activeTeamRoster[0]?.pro;
                                if (!resolvedPlayer) return;
                                const mates = selectClosestRatingTeammates(
                                  resolvedPlayer,
                                  activeTeamRoster.map((item) => item.pro),
                                  (pro) => calculateRiderRating(pro, activeDivision).rating,
                                  companionCount
                                );
                                onChangeGroupRideSelection({
                                  ...groupRideSelection,
                                  playerRiderId: resolvedPlayer.id,
                                  riderIds: [resolvedPlayer.id, ...mates.map((m) => m.id)],
                                });
                              }}
                              className={`px-2 py-0.5 border text-[11px] font-mono font-bold cursor-pointer whitespace-nowrap ${
                                isMatched
                                  ? 'bg-[#00E5FF] text-[#121824] border-[#070B14]'
                                  : 'bg-[#1A2234] hover:bg-[#243049] border-[#2C3B59] text-slate-200'
                              }`}
                            >
                              {companionCount}
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          data-testid="group-ride-select-all"
                          onClick={() => {
                            soundManager.playClick();
                            const allIds = activeTeamRoster.map((item) => item.pro.id);
                            onChangeGroupRideSelection({
                              ...groupRideSelection,
                              playerRiderId:
                                groupRideSelection.playerRiderId || allIds[0] || '',
                              riderIds: allIds,
                            });
                          }}
                          className={`px-2 py-0.5 border text-[11px] font-mono font-bold cursor-pointer whitespace-nowrap ${
                            chosenGroupRiders.length === activeTeamRoster.length &&
                            activeTeamRoster.length > 0
                              ? 'bg-[#00E5FF] text-[#121824] border-[#070B14]'
                              : 'bg-[#1A2234] hover:bg-[#243049] border-[#2C3B59] text-slate-200'
                          }`}
                        >
                          All ({activeTeamRoster.length})
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="max-h-48 overflow-y-auto divide-y divide-[#2C3B59]/70 border border-[#2C3B59] pr-1 cp-scrollbar">
                    {activeTeamRoster.map((item) => {
                      const selectedIds = isGroupRide
                        ? groupRideSelection?.riderIds || []
                        : teamSelection.riderIds;
                      const slotIndex = selectedIds.indexOf(item.pro.id);
                      const isSelected = slotIndex !== -1;
                      const isPlayerPick =
                        isGroupRide && groupRideSelection?.playerRiderId === item.pro.id;
                      const slotRole =
                        !isGroupRide && isSelected
                          ? getTeamRoleForSlot(slotIndex, effectiveLeaderCount)
                          : undefined;
                      const slotLabel = isGroupRide
                        ? isSelected
                          ? isPlayerPick
                            ? 'YOU'
                            : 'MATE'
                          : ''
                        : slotRole === 'leader'
                        ? 'L1'
                        : slotRole === 'secondary-leader'
                        ? 'L2'
                        : slotRole === 'third-leader'
                        ? 'L3'
                        : isSelected
                        ? `DOM ${Math.max(1, slotIndex - effectiveLeaderCount + 1)}`
                        : '';

                      const rosterPhysiology = seasonSaveData
                        ? getEffectiveProRiderPhysiology(
                            item.pro,
                            seasonSaveData.fatiguedRiderIds
                          )
                        : null;
                      const rosterBand = rosterPhysiology
                        ? getFatigueVisualBand(rosterPhysiology.fatigue)
                        : null;

                      return (
                        <button
                          key={item.pro.id}
                          type="button"
                          data-testid={`briefing-roster-rider-${item.pro.id}`}
                          title={
                            rosterPhysiology
                              ? `${item.pro.name} — Fatigue ${Math.round(rosterPhysiology.fatigue)}/100 · CP ${rosterPhysiology.effectiveCP}W (${rosterPhysiology.cpPenaltyPercent > 0 ? `-${rosterPhysiology.cpPenaltyPercent}%` : '100%'}) · W' ${(rosterPhysiology.effectiveWPrimeMax / 1000).toFixed(1)}kJ (${rosterPhysiology.wPrimePenaltyPercent > 0 ? `-${rosterPhysiology.wPrimePenaltyPercent}%` : '100%'}) · Sprint ${rosterPhysiology.effectiveSprintPower}W (${rosterPhysiology.sprintPenaltyPercent > 0 ? `-${rosterPhysiology.sprintPenaltyPercent}%` : '100%'}) · Start Glycogen ${Math.round(rosterPhysiology.startingGlycogenPercent)}%`
                              : undefined
                          }
                          onClick={() => handleToggleRosterRider(item.pro.id)}
                          className={`w-full text-left px-2 py-1.5 flex items-center justify-between gap-1.5 font-mono text-[13px] cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-[#1B2B3A] hover:bg-[#223548]'
                              : 'bg-[#0B0F1A] hover:bg-[#161E2E]'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`w-4 h-4 flex items-center justify-center border font-bold text-[11px] shrink-0 ${
                                isSelected
                                  ? 'bg-[#00E5FF] text-[#121824] border-[#070B14]'
                                  : 'bg-[#1A2234] text-slate-400 border-[#2C3B59]'
                              }`}
                            >
                              {isSelected ? '✓' : '+'}
                            </span>
                            <span className="shrink-0">{getCountryFlag(item.pro.nationality)}</span>
                            <div className="min-w-0">
                              <div className="font-bold text-slate-100 truncate">
                                {item.pro.name}
                              </div>
                              <div className="text-[11px] text-slate-400 truncate">
                                {item.pro.phenotype} · CP{' '}
                                {rosterPhysiology ? rosterPhysiology.effectiveCP : item.pro.criticalPower}W
                                {rosterPhysiology && rosterPhysiology.cpPenaltyPercent > 0
                                  ? ` (-${rosterPhysiology.cpPenaltyPercent}%)`
                                  : ''}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                            {rosterPhysiology && rosterBand && (
                              <span
                                className={`px-1 py-0.5 border text-[10px] font-bold ${rosterBand.badgeBgClass} ${rosterBand.badgeBorderClass} ${rosterBand.textClass}`}
                              >
                                F:{Math.round(rosterPhysiology.fatigue)}
                              </span>
                            )}
                            {isSelected && (
                              <span
                                className={`text-[11px] font-pixel px-1 py-0.5 border whitespace-nowrap ${
                                  isGroupRide
                                    ? isPlayerPick
                                      ? 'bg-[#FFD700] text-[#121824] border-[#070B14] font-bold'
                                      : 'bg-[#00E5FF]/20 text-[#00E5FF] border-[#00E5FF]/60 font-bold'
                                    : slotRole === 'leader'
                                    ? 'bg-[#FFD700] text-[#121824] border-[#070B14] font-bold'
                                    : slotRole === 'secondary-leader'
                                    ? 'bg-[#00E5FF]/20 text-[#00E5FF] border-[#00E5FF]/60 font-bold'
                                    : slotRole === 'third-leader'
                                    ? 'bg-violet-500/25 text-violet-200 border-violet-400/70 font-bold'
                                    : 'bg-[#243049] text-slate-200 border-[#3A4D73]'
                                }`}
                              >
                                {slotLabel}
                              </span>
                            )}
                            <span className="font-bold text-[#FFD700] w-11 text-right">
                              ★{item.rating.toFixed(1)}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Step 3: Team Count & Opponent Mode OR World Champs Field Preview OR Training Paceline Info */}
                {isGroupRide ? (
                  <div className="p-2.5 bg-[#0B0F1A] border-2 border-[#00E5FF]/50 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-pixel text-[11px] text-[#00E5FF] uppercase">
                        3. TRAINING FORMAT &amp; INTENSITY
                      </div>
                      <div className="flex items-center gap-1 font-mono text-[11px]">
                        <button
                          type="button"
                          data-testid="training-style-paceline-btn"
                          aria-pressed={trainingStyle === 'paceline'}
                          onClick={() => {
                            if (!groupRideSelection || !onChangeGroupRideSelection) return;
                            soundManager.playClick();
                            onChangeGroupRideSelection({
                              ...groupRideSelection,
                              trainingStyle: 'paceline',
                            });
                          }}
                          className={`px-2 py-0.5 border font-bold cursor-pointer transition-colors ${
                            trainingStyle === 'paceline'
                              ? 'bg-[#FFD700] text-[#121824] border-[#FFE44D]'
                              : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF]'
                          }`}
                        >
                          Paceline
                        </button>
                        <button
                          type="button"
                          data-testid="training-style-chaingang-btn"
                          aria-pressed={trainingStyle === 'chaingang'}
                          onClick={() => {
                            if (!groupRideSelection || !onChangeGroupRideSelection) return;
                            soundManager.playClick();
                            onChangeGroupRideSelection({
                              ...groupRideSelection,
                              trainingStyle: 'chaingang',
                              chaingangIntensity:
                                groupRideSelection.chaingangIntensity || CHAINGANG_DEFAULT_INTENSITY,
                            });
                          }}
                          className={`px-2 py-0.5 border font-bold cursor-pointer transition-colors ${
                            trainingStyle === 'chaingang'
                              ? 'bg-[#00E5FF] text-[#121824] border-[#7DF2FF]'
                              : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF]'
                          }`}
                        >
                          Chaingang
                        </button>
                      </div>
                    </div>

                    {isChaingangMode ? (
                      <div className="space-y-1.5">
                        <p className="font-mono text-[11px] text-slate-300 leading-snug">
                          Continuous through-and-off double conveyor: advance right (+0.55m), peel left (-0.55m) at the nose with auto-steering &amp; trainer-lag forgiveness.
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 font-mono">
                          {CHAINGANG_INTENSITY_PRESETS.map((preset) => {
                            const selected = chaingangIntensity === preset.id;
                            const ftp =
                              typeof userCpWatts === 'number' && userCpWatts > 0 ? userCpWatts : 250;
                            const lowW = Math.round(ftp * preset.recoverCpRatio);
                            const highW = Math.round(ftp * preset.frontCpRatio);
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                data-testid={`chaingang-preset-${preset.id}-btn`}
                                aria-pressed={selected}
                                onClick={() => {
                                  if (!groupRideSelection || !onChangeGroupRideSelection) return;
                                  soundManager.playClick();
                                  onChangeGroupRideSelection({
                                    ...groupRideSelection,
                                    trainingStyle: 'chaingang',
                                    chaingangIntensity: preset.id,
                                  });
                                }}
                                className={`text-left p-2 border cursor-pointer transition-colors ${
                                  selected
                                    ? 'bg-[#1A2438] border-[#FFD700] text-white'
                                    : 'bg-[#121824] border-[#2C3B59] text-slate-300 hover:border-[#00E5FF]'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span className="font-bold text-[11px] text-[#FFD700]">
                                    [{preset.shortcut}] {preset.label}
                                  </span>
                                  <span className="text-[10px] text-[#00E5FF] font-bold tabular-nums">
                                    {lowW}–{highW}W
                                  </span>
                                </div>
                                <div className="text-[10px] text-slate-400 mt-0.5 leading-tight">
                                  {preset.detailText}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                        {chosenGroupRiders.length < CHAINGANG_MIN_RIDERS && (
                          <div className="text-[11px] font-mono text-amber-300 font-bold">
                            Chaingang requires at least {CHAINGANG_MIN_RIDERS} riders ({CHAINGANG_MIN_RIDERS - chosenGroupRiders.length} more needed).
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className="font-mono text-xs text-slate-300 leading-snug">
                        {chosenGroupRiders.length === 1
                          ? '1 solo rider selected (free training spin).'
                          : `${chosenGroupRiders.length} riders (${chosenGroupRiders.length - 1} teammates) rotating together.`}{' '}
                        Adjust pace zone [1]–[4] and pull duration (15s–2m) live in-game.
                      </p>
                    )}
                  </div>
                ) : isWorldChamp && worldChampFieldPreview ? (
                  <div className="p-2.5 bg-[#121824] border-2 border-[#FFD700]/50 space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-pixel text-[11px] text-[#FFD700] uppercase">
                        3. QUALIFIED NATIONS ({worldChampFieldPreview.allNations.length} · {effectiveWorldChampPelotonSize} RIDERS)
                      </span>
                      <div className="flex items-center gap-1 font-mono text-xs">
                        <button
                          type="button"
                          disabled={effectiveWorldChampPelotonSize <= 8}
                          onClick={() => {
                            soundManager.playClick();
                            const nextSize = Math.max(8, effectiveWorldChampPelotonSize - 5);
                            onChangeWorldChampPelotonSize?.(nextSize);
                            onChangeTeamSelection({
                              ...teamSelection,
                              worldChampPelotonSize: nextSize,
                            });
                          }}
                          className="w-6 h-6 font-bold bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 disabled:opacity-40 border border-[#3A4D73] cursor-pointer"
                        >
                          -
                        </button>
                        <span className="px-1.5 font-bold text-[#FFD700] tabular-nums">
                          {effectiveWorldChampPelotonSize}/{maxWorldChampPelotonSize}
                        </span>
                        <button
                          type="button"
                          disabled={effectiveWorldChampPelotonSize >= maxWorldChampPelotonSize}
                          onClick={() => {
                            soundManager.playClick();
                            const nextSize = Math.min(
                              maxWorldChampPelotonSize,
                              effectiveWorldChampPelotonSize + 5
                            );
                            onChangeWorldChampPelotonSize?.(nextSize);
                            onChangeTeamSelection({
                              ...teamSelection,
                              worldChampPelotonSize: nextSize,
                            });
                          }}
                          className="w-6 h-6 font-bold bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 disabled:opacity-40 border border-[#3A4D73] cursor-pointer"
                        >
                          +
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1 font-mono text-[11px]">
                      {worldChampPelotonPresets.map((cnt) => (
                        <button
                          key={cnt}
                          type="button"
                          onClick={() => {
                            soundManager.playClick();
                            onChangeWorldChampPelotonSize?.(cnt);
                            onChangeTeamSelection({
                              ...teamSelection,
                              worldChampPelotonSize: cnt,
                            });
                          }}
                          className={`px-1.5 py-0.5 border font-bold cursor-pointer whitespace-nowrap tabular-nums ${
                            effectiveWorldChampPelotonSize === cnt
                              ? 'bg-[#FFD700] text-[#121824] border-[#070B14]'
                              : 'bg-[#1A2234] hover:bg-[#243049] text-slate-200 border-[#2C3B59]'
                          }`}
                        >
                          {cnt}
                        </button>
                      ))}
                    </div>

                    <div className="max-h-36 overflow-y-auto divide-y divide-[#2C3B59]/70 border border-[#2C3B59] bg-[#0B0F1A] pr-1 font-mono text-xs cp-scrollbar">
                      {worldChampFieldPreview.rivalNations.map((nation) => (
                        <div
                          key={nation.countryCode}
                          className="px-2 py-1 flex items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className="w-3 h-4 border border-[#070B14] shrink-0"
                              style={{
                                background: `linear-gradient(135deg, ${nation.palette.jersey} 65%, ${nation.palette.accent} 65%)`,
                              }}
                              title={`${nation.teamName} clash-free jersey`}
                            />
                            <span className="shrink-0">{nation.flag}</span>
                            <span className="font-bold text-slate-100 truncate">
                              {nation.teamName}
                            </span>
                            <span className="text-[11px] text-slate-400 truncate">
                              ({getRiderLastName(nation.riders[0]?.pro.name || '')})
                            </span>
                          </div>
                          <span className="px-1.5 py-0.2 bg-[#1A2234] border border-[#2C3B59] text-[11px] font-bold text-[#00E5FF] shrink-0 tabular-nums">
                            {nation.riders.length} {nation.riders.length === 1 ? 'rider' : 'riders'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="p-2.5 bg-[#121824] border-2 border-[#2C3B59] space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-pixel text-[11px] text-[#00E5FF] uppercase">
                        3. FIELD &amp; OPPONENTS ({effectiveTeamCount} TEAMS · {effectiveTeamCount * maxSquadSize} RIDERS)
                      </span>
                      <div className="flex items-center gap-1 font-mono text-xs">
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
                          className="w-6 h-6 font-bold bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 disabled:opacity-40 border border-[#3A4D73] cursor-pointer"
                        >
                          -
                        </button>
                        <span className="px-1.5 font-bold text-[#FFD700] tabular-nums">
                          {effectiveTeamCount}/{maxTeamCount}
                        </span>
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
                          className="w-6 h-6 font-bold bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 disabled:opacity-40 border border-[#3A4D73] cursor-pointer"
                        >
                          +
                        </button>
                      </div>
                    </div>

                    {!isSeasonMode && (
                      <div className="flex items-center justify-between gap-2 flex-wrap pb-1.5 border-b border-[#2C3B59]/70 font-mono text-[11px]">
                        <span className="font-bold text-slate-300">Riders / Team:</span>
                        <div className="flex flex-wrap gap-1">
                          {CUSTOM_TEAM_SIZE_OPTIONS.map((sz) => (
                            <button
                              key={sz}
                              type="button"
                              data-testid={`briefing-squad-size-${sz}`}
                              onClick={() => {
                                soundManager.playClick();
                                setJobsByRiderId({});
                                onChangeTeamSelection(
                                  resizeStageRaceTeamSelection(teamSelection, sz, activeDivision)
                                );
                              }}
                              className={`px-1.5 py-0.5 border font-bold cursor-pointer whitespace-nowrap tabular-nums ${
                                maxSquadSize === sz
                                  ? 'bg-[#FFD700] text-[#121824] border-[#070B14]'
                                  : 'bg-[#1A2234] hover:bg-[#243049] text-slate-200 border-[#2C3B59]'
                              }`}
                              title={
                                sz === defaultTeamSize
                                  ? `${sz} riders/team (Default)`
                                  : `${sz} riders/team`
                              }
                            >
                              {sz}{sz === defaultTeamSize ? '★' : ''}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-1 font-mono text-[11px]">
                      {teamCountPresets.map((cnt) => (
                        <button
                          key={cnt}
                          type="button"
                          onClick={() => {
                            soundManager.playClick();
                            onChangeTeamSelection({ ...teamSelection, teamCount: cnt });
                          }}
                          className={`px-1.5 py-0.5 border font-bold cursor-pointer whitespace-nowrap ${
                            effectiveTeamCount === cnt
                              ? 'bg-[#00E5FF] text-[#121824] border-[#070B14]'
                              : 'bg-[#1A2234] hover:bg-[#243049] text-slate-200 border-[#2C3B59]'
                          }`}
                        >
                          {cnt}T ({cnt * maxSquadSize})
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 font-mono">
                      {(
                        [
                          {
                            id: 'rival-match' as StageRaceOpponentMode,
                            title: 'Compete Directly',
                            desc: `Mirror your 1–3 leaders vs ${effectiveTeamCount - 1} rival squads.`,
                          },
                          {
                            id: 'grand-tour-top5' as StageRaceOpponentMode,
                            title: `Grand Tour Top ${maxSquadSize}`,
                            desc: `Top ${effectiveTeamCount - 1} rival teams with roster-fit leaders.`,
                          },
                        ]
                      ).map((m) => {
                        const active = teamSelection.opponentMode === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => {
                              soundManager.playClick();
                              onChangeTeamSelection({ ...teamSelection, opponentMode: m.id });
                            }}
                            className={`p-1.5 text-left border cursor-pointer transition-all ${
                              active
                                ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[2px_2px_0px_#070B14]'
                                : 'bg-[#161E2E] hover:bg-[#1E2940] border-[#2C3B59]'
                            }`}
                          >
                            <div className="text-xs font-bold text-slate-100 truncate">
                              {m.title}
                            </div>
                            <div className="text-[11px] text-slate-400 leading-tight mt-0.5">
                              {m.desc}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Stage-Race Mode: Left Column (Stage Brief & Profile + Tour Standings) */}
            {!twoColumnPickerLayout && (
              <div className="lg:col-span-5 min-h-0 flex flex-col gap-2.5 lg:overflow-y-auto pr-0.5 cp-scrollbar">
                {stageBriefCard}
                {standingsSection}
              </div>
            )}

            {/* Right / Main Column: In Two-Column Picker modes stacks Brief+Standings+Squad; in Stage-Race is dedicated Squad Jobs panel */}
            <div
              className={
                twoColumnPickerLayout
                  ? 'flex-1 min-w-0 flex flex-col gap-2.5 lg:overflow-y-auto pr-1 cp-scrollbar'
                  : 'lg:col-span-7 min-h-0 flex flex-col lg:overflow-hidden cp-scrollbar'
              }
            >
              {twoColumnPickerLayout && stageBriefCard}
              {twoColumnPickerLayout && standingsSection}

              {/* Right Roster List: Chosen Training Squad (Group Ride) OR Compact Stage Jobs */}
              {isGroupRide ? (
                <div className="p-2.5 bg-[#121824] border-2 border-[#2C3B59] space-y-2 flex-1 flex flex-col min-h-0">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span
                      data-testid="group-ride-chosen-count"
                      className="font-pixel text-[11px] text-[#FFD700] uppercase"
                    >
                      CHOSEN TRAINING SQUAD ({Math.max(0, chosenGroupRiders.length - 1)}{' '}
                      {Math.max(0, chosenGroupRiders.length - 1) === 1 ? 'COMPANION' : 'COMPANIONS'} ·{' '}
                      {chosenGroupRiders.length} TOTAL)
                    </span>
                    <span className="font-mono text-xs text-slate-400">
                      Non-competitive · Zero attacks or rankings
                    </span>
                  </div>

                  {chosenGroupRiders.length === 0 ? (
                    <div className="py-8 text-center font-mono text-[13px] text-slate-400">
                      Select at least 1 rider from {activeTeamName} on the left to start your ride.
                    </div>
                  ) : (
                    <div className="space-y-1.5 overflow-y-auto pr-1 cp-scrollbar">
                      {chosenGroupRiders.map((item) => {
                        const isPlayer = groupRideSelection?.playerRiderId === item.pro.id;
                        const sprintWatts = getProRiderSprintPower(item.pro);
                        return (
                          <div
                            key={item.pro.id}
                            className={`p-2 border font-mono flex items-center justify-between gap-2 ${
                              isPlayer
                                ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[2px_2px_0px_#070B14]'
                                : 'bg-[#161E2E] border-[#2C3B59]'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span
                                  className="w-3 h-3 border border-[#070B14] shrink-0"
                                  style={{ backgroundColor: activeTeamPalette.jersey }}
                                />
                                <span
                                  className={`font-pixel text-[10px] px-1.5 py-0.5 border shrink-0 whitespace-nowrap ${
                                    isPlayer
                                      ? 'bg-[#FFD700] text-[#121824] border-[#070B14] font-bold'
                                      : 'bg-[#00E5FF]/20 text-[#00E5FF] border-[#00E5FF]/60'
                                  }`}
                                >
                                  {isPlayer ? 'YOU' : 'TEAMMATE'}
                                </span>
                                <span className="shrink-0">
                                  {getCountryFlag(item.pro.nationality)}
                                </span>
                                <span className="font-bold text-[13px] text-slate-100 truncate">
                                  {item.pro.name}
                                </span>
                                <span className="text-xs text-[#FFD700] font-bold tabular-nums shrink-0">
                                  ★{item.rating.toFixed(1)}
                                </span>
                              </div>
                              <div className="mt-0.5 text-xs text-slate-400 tabular-nums">
                                {item.pro.phenotype} · CP {item.pro.criticalPower}W · SP {sprintWatts}W
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {!isPlayer && groupRideSelection && onChangeGroupRideSelection && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    soundManager.playClick();
                                    onChangeGroupRideSelection({
                                      ...groupRideSelection,
                                      playerRiderId: item.pro.id,
                                    });
                                  }}
                                  className="px-2 py-1 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] border border-[#070B14] text-[#121824] text-[11px] font-bold cursor-pointer whitespace-nowrap"
                                >
                                  Make YOU
                                </button>
                              )}
                              <button
                                type="button"
                                aria-label={`Remove ${item.pro.name}`}
                                onClick={() => handleToggleRosterRider(item.pro.id)}
                                className="px-2 py-1 bg-[#243049] hover:bg-[#E52521]/40 border border-[#3A4D73] hover:border-[#E52521] text-slate-200 text-[11px] font-bold cursor-pointer"
                              >
                                ×
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-2.5 bg-[#121824] border-2 border-[#2C3B59] flex flex-col gap-2 flex-1 min-h-0">
                  {/* Right-Panel Header */}
                  <div className="flex items-center justify-between gap-2 flex-wrap flex-shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-pixel text-[11px] text-[#FFD700] uppercase">
                        {isWorldChamp && !careerLockedSquad
                          ? `RACE JOBS (${squadSlots.length}/${maxSquadSize} RIDERS)`
                          : !isStageRaceMode
                          ? `RACE JOBS (${squadSlots.length} ${squadSlots.length === 1 ? 'RIDER' : 'RIDERS'})`
                          : `STAGE JOBS (${squadSlots.length} RIDERS)`}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400 hidden sm:inline">
                        {careerEventKind === 'nationals' && careerLockedSquad
                          ? 'Solo Entry · Trade Kit'
                          : isWorldChamp
                          ? `${activeTeamName}`
                          : `${squadSlots.filter((s) => isLeaderTeamRole(s.teamRole)).length}L · ${Math.max(
                              0,
                              squadSlots.length -
                                squadSlots.filter((s) => isLeaderTeamRole(s.teamRole)).length
                            )} DOM`}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      {!careerReadOnlyJobs && !(careerLockedSquad && squadSlots.length <= 1) && (
                        <button
                          type="button"
                          onClick={handleAutoAssignBestTactics}
                          className="pixel-btn text-[11px] py-0.5 px-2.5 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold cursor-pointer whitespace-nowrap"
                          title="Automatically recommend stage jobs based on route profile & standings"
                        >
                          AUTO-ASSIGN
                        </button>
                      )}

                      {!careerLockedSquad && squadSlots.length >= 2 && (
                        <button
                          type="button"
                          data-testid="briefing-domestique-mode-btn"
                          onClick={handleToggleDomestiqueMode}
                          className={`px-2 py-0.5 border text-[11px] font-mono font-bold cursor-pointer transition-colors whitespace-nowrap ${
                            isDomestiqueMode
                              ? 'bg-[#00E5FF] text-[#121824] border-[#070B14] shadow-sm'
                              : 'bg-[#1A2234] hover:bg-[#243049] text-slate-200 border-[#2C3B59]'
                          }`}
                          title="Toggle riding as a Domestique (receive live Team DS radio orders right above your Squad HUD while still choosing stage tactics for your squad)"
                        >
                          {isDomestiqueMode ? 'Domestique Mode: ON' : 'Domestique Mode'}
                        </button>
                      )}

                      {!careerLockedSquad && squadSlots.length >= 2 && (
                        <button
                          type="button"
                          onClick={() => {
                            soundManager.playClick();
                            setShowRoleControls((prev) => !prev);
                          }}
                          className={`px-2 py-0.5 border text-[11px] font-mono font-bold cursor-pointer transition-colors whitespace-nowrap ${
                            showRoleControls
                              ? 'bg-[#243049] text-[#FFD700] border-[#FFD700]/70'
                              : 'bg-[#1A2234] hover:bg-[#243049] text-slate-300 border-[#2C3B59]'
                          }`}
                          title="Show or hide leader promotion/demotion and target controls"
                        >
                          {showRoleControls ? 'Hide Roles' : 'Edit Roles'}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Context-Gated Flat/Rolling Protected Sprinter Inline Selector */}
                  {isFlatOrRollingStage && squadSlots.length >= 2 && (
                    <div
                      data-testid="briefing-protected-sprinter-bar"
                      className="flex items-center justify-between gap-2 flex-wrap px-2 py-1 bg-[#172136] border border-[#2C3B59] font-mono text-xs flex-shrink-0"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <label
                          htmlFor="briefing-protected-sprinter-select"
                          className="text-emerald-300 font-bold whitespace-nowrap"
                        >
                          Protected Sprinter:
                        </label>
                        <select
                          id="briefing-protected-sprinter-select"
                          data-testid="briefing-protected-sprinter-select"
                          disabled={Boolean(careerReadOnlyJobs)}
                          value={effectiveProtectedSprinterId || ''}
                          onChange={(e) => handleSelectProtectedSprinter(e.target.value)}
                          className={`bg-[#0B0F1A] border border-[#3A4D73] px-2 py-0.5 text-xs font-bold text-slate-100 focus:outline-none focus:border-[#00E5FF] ${
                            careerReadOnlyJobs ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'
                          }`}
                        >
                          <option value="">Auto (Top Sprint)</option>
                          {squadSlots.map((slot) => {
                            const cid = resolveCanonicalRiderId(slot.proId || slot.id);
                            return (
                              <option key={slot.id} value={cid}>
                                {getRiderLastName(slot.name)} (SP {slot.maxSprintPower}W)
                              </option>
                            );
                          })}
                        </select>
                      </div>
                      <span className="text-[11px] text-slate-400">
                        Final 10km Sprint Train [5]
                      </span>
                    </div>
                  )}

                  {careerLockedSquad && careerDsRacePlan && (
                    <div
                      data-testid="briefing-career-role-banner"
                      className="px-3 py-2.5 bg-[#0D1422] border border-[#2C3B59] flex flex-col gap-1.5 flex-shrink-0"
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 font-mono text-[11px]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`font-bold uppercase tracking-wide ${
                              careerDsRacePlan.isSoloEntry
                                ? 'text-[#00E5FF]'
                                : careerDsRacePlan.isReadOnlyOrders
                                ? 'text-[#D8B4FE]'
                                : 'text-[#FFD700]'
                            }`}
                          >
                            Team Director Plan
                          </span>
                          <span className="text-slate-500">·</span>
                          <span className="text-slate-200 font-semibold">
                            {careerDsRacePlan.roleLabel}
                          </span>
                          <span className="text-slate-500">·</span>
                          <span className="text-slate-300">
                            {careerDsRacePlan.jobShortLabel}
                          </span>
                        </div>
                        <span className="text-slate-400 tabular-nums whitespace-nowrap">
                          {careerDsRacePlan.archetypeLabel} ·{' '}
                          {Math.round(careerDsRacePlan.distanceKm * 10) / 10} km · +
                          {Math.round(careerDsRacePlan.ascentMeters)} m
                        </span>
                      </div>
                      <p className="text-[13px] leading-relaxed text-slate-200">
                        {careerDsRacePlan.paragraph}
                      </p>
                      {(careerDsRacePlan.leaderGoalSummary ||
                        careerDsRacePlan.releaseCheckpointSummary ||
                        careerDsRacePlan.expectedRank !== undefined) && (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] pt-1 border-t border-white/10">
                          {careerDsRacePlan.expectedRank !== undefined && (
                            <span
                              data-testid="briefing-ds-expected-rank"
                              className="text-emerald-300 font-semibold tabular-nums"
                              title="Finish ahead of your expected position to earn scaled bonus XP based on spots gained."
                            >
                              EXPECTED FINISH: #{careerDsRacePlan.expectedRank}
                              {careerDsRacePlan.fieldSize
                                ? ` / ${careerDsRacePlan.fieldSize}`
                                : ''}
                              <span className="text-slate-400 font-normal">
                                {' '}
                                (beat for bonus XP)
                              </span>
                            </span>
                          )}
                          {careerDsRacePlan.leaderGoalSummary && (
                            <span
                              data-testid="briefing-ds-leader-goal"
                              className="text-amber-300 font-semibold"
                            >
                              TARGET: {careerDsRacePlan.leaderGoalSummary}
                            </span>
                          )}
                          {careerDsRacePlan.releaseCheckpointSummary && (
                            <span
                              data-testid="briefing-ds-release-checkpoint"
                              className="text-cyan-300 font-semibold"
                            >
                              RELEASE: {careerDsRacePlan.releaseCheckpointSummary}
                            </span>
                          )}
                        </div>
                      )}
                      <div className="font-mono text-[11px] text-slate-400">
                        {careerDsRacePlan.ordersNote}
                      </div>
                    </div>
                  )}

                  {!careerLockedSquad && isDomestiqueMode && (
                    <div
                      data-testid="briefing-domestique-mode-banner"
                      className="px-2 py-1 bg-[#00E5FF]/15 border border-[#00E5FF]/60 text-cyan-200 font-mono text-[11px] flex-shrink-0"
                    >
                      <strong className="text-[#00E5FF]">DOMESTIQUE MODE:</strong> Riding as a Domestique (
                      <strong>YOU</strong>). Team DS sends live orders above your Squad HUD.
                    </div>
                  )}

                  {squadSlots.length === 0 ? (
                    <div className="py-8 text-center font-mono text-[13px] text-slate-400">
                      {isWorldChamp
                        ? `Select ${maxSquadSize} ${maxSquadSize === 1 ? 'rider' : 'riders'} from ${activeTeamName} to assign race jobs.`
                        : `Select ${maxSquadSize} riders from your chosen team to assign stage jobs.`}
                    </div>
                  ) : (
                    <div className="space-y-1.5 flex-1 min-h-0 max-h-[55vh] lg:max-h-none overflow-y-auto pr-1 cp-scrollbar">
                      {squadSlots.map((slot, idx) => {
                        const activeLeaderCount = squadSlots.filter((s) =>
                          isLeaderTeamRole(s.teamRole)
                        ).length;
                        const isL1 = slot.teamRole === 'leader';
                        const isL2 = slot.teamRole === 'secondary-leader';
                        const isL3 = slot.teamRole === 'third-leader';
                        const isLeader = isLeaderTeamRole(slot.teamRole);
                        const slotCanonicalId = resolveCanonicalRiderId(slot.proId || slot.id);
                        const isYou = slotCanonicalId === resolvedPlayerId;
                        const domNumber = Math.max(1, idx - activeLeaderCount + 1);
                        const jobOptions = isLeader
                          ? getAvailableLeaderStageJobs(slot.teamTarget, isStageRaceMode)
                          : availableDomJobOptions;
                        const selectedJob =
                          jobsByRiderId[slot.id] || jobOptions[0].id;
                        const oneDayL1Suffix =
                          slotCanonicalId === effectiveProtectedSprinterId
                            ? 'SPR'
                            : selectedJob === 'breakaway'
                            ? 'BRK'
                            : 'WIN';
                        const oneDayCoLeaderSuffix =
                          selectedJob === 'breakaway'
                            ? 'BRK'
                            : slotCanonicalId === effectiveProtectedSprinterId
                            ? 'SPR'
                            : 'CO-LDR';

                        const tourRiderStats = tourStandingsContext?.statsById[slot.id];
                        const gcPos = tourStandingsContext?.gcRankMap.get(slot.id);
                        const komPos = tourStandingsContext?.komRankMap.get(slot.id);
                        const sprPos = tourStandingsContext?.sprRankMap.get(slot.id);
                        const gcGapSec =
                          tourRiderStats && tourStandingsContext
                            ? tourRiderStats.netGcTimeSec - tourStandingsContext.gcLeaderTime
                            : 0;

                        const slotPhysiology = computeEffectivePhysiologyForFatigue({
                          baseCP: slot.baseCriticalPower,
                          baseWPrimeMax: slot.baseWPrimeMax,
                          baseSprintPower: slot.baseMaxSprintPower,
                          fatigue: slot.fatigue,
                          startingGlycogenPct: slot.startingGlycogenPct,
                        });
                        const slotBand = getFatigueVisualBand(slotPhysiology.fatigue);
                        const fatigueRounded = Math.round(slotPhysiology.fatigue);
                        const glycogenRounded = Math.round(slotPhysiology.startingGlycogenPercent);
                        const showGlycogenTag = fatigueRounded > 0 || glycogenRounded < 100;
                        const slotTooltip = slot.hasFatigueContext
                          ? [
                              `${slot.name} — Fatigue: ${fatigueRounded}/100 (${slotBand.label})`,
                              `• Effective CP: ${slotPhysiology.effectiveCP}W / ${slotPhysiology.baseCP}W (${slotPhysiology.cpPenaltyPercent > 0 ? `-${slotPhysiology.cpPenaltyPercent}%` : 'No penalty'})`,
                              `• Effective W': ${(slotPhysiology.effectiveWPrimeMax / 1000).toFixed(1)}kJ / ${(slotPhysiology.baseWPrimeMax / 1000).toFixed(1)}kJ (${slotPhysiology.wPrimePenaltyPercent > 0 ? `-${slotPhysiology.wPrimePenaltyPercent}%` : 'No penalty'})`,
                              `• Effective Sprint: ${slotPhysiology.effectiveSprintPower}W / ${slotPhysiology.baseSprintPower}W (${slotPhysiology.sprintPenaltyPercent > 0 ? `-${slotPhysiology.sprintPenaltyPercent}%` : 'No penalty'})`,
                              `• Starting Glycogen: ${glycogenRounded}%`,
                            ].join('\n')
                          : undefined;

                        return (
                          <div
                            key={slot.id}
                            data-testid={`briefing-rider-card-slot-${idx}`}
                            title={slotTooltip}
                            className={`px-2.5 py-1.5 border font-mono ${
                              isYou
                                ? 'bg-[#1B2B3A] border-2 border-[#00E5FF] shadow-[2px_2px_0px_#070B14]'
                                : isL1
                                ? 'bg-[#243049] border-2 border-[#FFD700]'
                                : isL2
                                ? 'bg-[#18263D] border border-[#00E5FF]/60'
                                : isL3
                                ? 'bg-[#221D3A] border border-violet-400/60'
                                : 'bg-[#161E2E] border-[#2C3B59]'
                            }`}
                          >
                            {/* Line 1: Identity, Role, YOU/Ride pill, Fatigue, & Right-aligned Job Dropdown */}
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                                <span
                                  className="w-2.5 h-3.5 border border-[#070B14] shrink-0"
                                  style={{ backgroundColor: slot.jerseyColor }}
                                />
                                <span className="font-pixel text-[10px] px-1.5 py-0.5 border border-[#3A4D73] bg-[#0B0F1A] text-[#FFD700] shrink-0 whitespace-nowrap">
                                  {isL1
                                    ? isStageRaceMode
                                      ? `L1·${(slot.teamTarget || 'gc').toUpperCase()}`
                                      : `L1·${oneDayL1Suffix}`
                                    : isL2
                                    ? isStageRaceMode
                                      ? `L2·${(slot.teamTarget || 'gc').toUpperCase()}`
                                      : `L2·${oneDayCoLeaderSuffix}`
                                    : isL3
                                    ? isStageRaceMode
                                      ? `L3·${(slot.teamTarget || 'kom').toUpperCase()}`
                                      : `L3·${oneDayCoLeaderSuffix}`
                                    : `DOM ${domNumber}`}
                                </span>
                                {isYou ? (
                                  <span
                                    data-testid={`briefing-you-badge-slot-${idx}`}
                                    className="px-1.5 py-0.5 bg-[#00E5FF] text-[#121824] border border-[#070B14] text-[10px] font-bold uppercase shrink-0"
                                  >
                                    YOU
                                  </span>
                                ) : !careerLockedSquad ? (
                                  <button
                                    type="button"
                                    data-testid={`briefing-ride-as-you-slot-${idx}`}
                                    onClick={() => handleSetPlayerRider(slotCanonicalId)}
                                    className="px-1.5 py-0.5 bg-[#1A2234] hover:bg-[#00E5FF]/20 text-[#00E5FF] border border-[#00E5FF]/60 text-[10px] font-bold cursor-pointer shrink-0"
                                    title="Control this rider as YOU during the race"
                                  >
                                    Ride
                                  </button>
                                ) : null}
                                <span className="shrink-0">{getCountryFlag(slot.nationality)}</span>
                                <span className="font-bold text-[13px] text-slate-100 truncate">
                                  {slot.name}
                                </span>
                                <span className="text-xs text-[#FFD700] font-bold tabular-nums shrink-0">
                                  ★{slot.rating.toFixed(1)}
                                </span>
                                {slot.hasFatigueContext && (
                                  <span
                                    data-testid={`briefing-fatigue-badge-slot-${idx}`}
                                    className={`px-1.5 py-0.5 border text-[10px] font-bold tabular-nums shrink-0 whitespace-nowrap ${slotBand.badgeBgClass} ${slotBand.badgeBorderClass} ${slotBand.textClass}`}
                                  >
                                    {fatigueRounded === 0 ? 'Fresh' : `Fatigue ${fatigueRounded}`}
                                  </span>
                                )}
                                {slot.hasFatigueContext && showGlycogenTag && (
                                  <span className="px-1 py-0.5 border border-amber-500/50 bg-amber-500/10 text-amber-300 text-[10px] font-bold tabular-nums shrink-0 whitespace-nowrap">
                                    {glycogenRounded}%
                                  </span>
                                )}
                              </div>

                              <select
                                id={`job-select-${slot.id}`}
                                aria-label={`Stage job for ${slot.name}`}
                                disabled={Boolean(careerReadOnlyJobs)}
                                value={selectedJob}
                                onChange={(e) => {
                                  soundManager.playClick();
                                  const nextJob = e.target.value as LeaderStageJob | DomestiqueStageJob;
                                  setJobsByRiderId((prev) => ({
                                    ...prev,
                                    [slot.id]: nextJob,
                                  }));
                                }}
                                className={`w-40 sm:w-44 shrink-0 bg-[#0B0F1A] border border-[#3A4D73] px-2 py-0.5 text-xs font-bold text-slate-100 focus:outline-none focus:border-[#00E5FF] ${
                                  careerReadOnlyJobs ? 'opacity-75 cursor-not-allowed' : 'cursor-pointer'
                                }`}
                              >
                                {jobOptions.map((opt) => (
                                  <option key={opt.id} value={opt.id}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </div>

                            {/* Line 2: Compact Inline Stats + Standings Pill + Wrapped Job Instruction */}
                            <div className="mt-1 flex flex-col gap-0.5 text-[11px] leading-snug">
                              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-slate-400 tabular-nums">
                                <span>{slot.phenotype}</span>
                                <span
                                  className={
                                    slotPhysiology.cpPenaltyPercent > 0
                                      ? 'text-amber-300 font-semibold'
                                      : ''
                                  }
                                >
                                  · CP {slotPhysiology.effectiveCP}W
                                </span>
                                <span
                                  className={
                                    slotPhysiology.wPrimePenaltyPercent > 0
                                      ? 'text-amber-300 font-semibold'
                                      : ''
                                  }
                                >
                                  · W&apos; {(slotPhysiology.effectiveWPrimeMax / 1000).toFixed(1)}kJ
                                </span>
                                <span
                                  className={
                                    slotPhysiology.sprintPenaltyPercent > 0
                                      ? 'text-amber-300 font-semibold'
                                      : ''
                                  }
                                >
                                  · SP {slotPhysiology.effectiveSprintPower}W
                                </span>
                                {tourRiderStats && gcPos && (
                                  <span
                                    className="text-[#FFD700] font-bold bg-[#FFD700]/15 px-1 border border-[#FFD700]/50"
                                    title={`GC #${gcPos} (${gcPos === 1 ? 'Leader' : formatTimeGap(gcGapSec)}) · KOM #${komPos} (${tourRiderStats.komPoints}p) · SPR #${sprPos} (${tourRiderStats.sprintPoints}p)`}
                                  >
                                    GC #{gcPos}
                                  </span>
                                )}
                              </div>
                              <p
                                className="text-slate-300/90 whitespace-normal break-words"
                              >
                                {getStageJobDescription(selectedJob, isStageRaceMode)}
                              </p>
                            </div>

                            {/* Collapsed-by-default Role & Target Controls (Stages 2–5 / Single-Team tweaks) */}
                            {showRoleControls && (
                              <div className="mt-1.5 pt-1.5 border-t border-[#2C3B59]/70 flex flex-wrap items-center gap-1.5">
                                {isStageRaceMode && isLeader && (
                                  <div className="flex items-center gap-1">
                                    <span className="text-[11px] text-slate-300 font-bold">
                                      Target:
                                    </span>
                                    {TARGET_OPTIONS.map((opt) => {
                                      const active = slot.teamTarget === opt.id;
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
                                          className={`px-1.5 py-0.5 text-[10px] font-bold border cursor-pointer ${
                                            active
                                              ? opt.id === 'gc'
                                                ? 'bg-[#FFD700] text-[#121824] border-[#070B14]'
                                                : opt.id === 'kom'
                                                ? 'bg-[#E52521] text-white border-[#070B14]'
                                                : 'bg-emerald-600 text-white border-[#070B14]'
                                              : 'bg-[#0B0F1A] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF]'
                                          }`}
                                        >
                                          {opt.label}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}

                                {squadSlots.length >= 2 && (
                                  <div className="flex items-center gap-1 flex-wrap">
                                    {!isL1 && (
                                      <button
                                        type="button"
                                        onClick={() => handlePromoteSlot(idx, 0)}
                                        className="px-1.5 py-0.5 bg-[#FFD700]/20 hover:bg-[#FFD700]/35 border border-[#FFD700]/70 text-[#FFD700] text-[10px] font-bold cursor-pointer whitespace-nowrap"
                                      >
                                        ↑ Make L1
                                      </button>
                                    )}
                                    {!isL2 && squadSlots.length >= 2 && (
                                      <button
                                        type="button"
                                        onClick={() => handlePromoteSlot(idx, 1)}
                                        className="px-1.5 py-0.5 bg-[#00E5FF]/15 hover:bg-[#00E5FF]/30 border border-[#00E5FF]/60 text-[#00E5FF] text-[10px] font-bold cursor-pointer whitespace-nowrap"
                                      >
                                        ↑ Make L2
                                      </button>
                                    )}
                                    {effectiveLeaderCount >= 2 && !isL3 && squadSlots.length >= 3 && (
                                      <button
                                        type="button"
                                        onClick={() => handlePromoteSlot(idx, 2)}
                                        className="px-1.5 py-0.5 bg-violet-500/20 hover:bg-violet-500/35 border border-violet-400/60 text-violet-200 text-[10px] font-bold cursor-pointer whitespace-nowrap"
                                      >
                                        ↑ Make L3
                                      </button>
                                    )}
                                    {(isL1 || isL2 || isL3) && (
                                      <button
                                        type="button"
                                        data-testid={`briefing-demote-slot-${idx}-btn`}
                                        onClick={() => handleDemoteSlot(isL1 ? 0 : isL2 ? 1 : 2)}
                                        className="px-1.5 py-0.5 bg-[#243049] hover:bg-[#2F3E5E] border border-[#3A4D73] text-slate-200 text-[10px] font-bold cursor-pointer whitespace-nowrap"
                                        title="Demote Leader to Domestique"
                                      >
                                        ↓ DOM
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Bottom Footer Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 mt-2.5 border-t-2 border-[#2C3B59] flex-shrink-0">
            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onBack();
              }}
              className="pixel-btn text-[13px] py-2 px-4 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold cursor-pointer whitespace-nowrap"
            >
              {backLabel || '← BACK'}
            </button>

            <div className="flex items-center gap-3">
              {!isSquadReady && (
                <span className="font-mono text-[13px] text-rose-400 font-bold">
                  {isGroupRide
                    ? isChaingangMode
                      ? `Select at least ${CHAINGANG_MIN_RIDERS} riders for Chaingang mode`
                      : 'Select at least 1 rider to ride'
                    : `Select ${maxSquadSize - squadSlots.length} more rider${maxSquadSize - squadSlots.length === 1 ? '' : 's'}`}
                </span>
              )}
              <button
                type="button"
                data-testid={isGroupRide ? 'launch-group-ride-btn' : 'launch-team-briefing-btn'}
                disabled={!isSquadReady}
                onClick={() => {
                  soundManager.playClick();
                  if (isGroupRide && groupRideSelection && onLaunchGroupRide) {
                    onLaunchGroupRide(groupRideSelection);
                  } else if (isWorldChamp) {
                    onLaunch(
                      {
                        ...teamSelection,
                        division: activeDivision,
                        countryCode: activeCountryCode,
                        teamName: getNationalTeamDisplayName(activeCountryCode),
                        worldChampPelotonSize: effectiveWorldChampPelotonSize,
                        protectedSprinterId: effectiveProtectedSprinterId,
                        leadOutOrderIds: undefined,
                        sprintTrainIncludedIds: undefined,
                      },
                      jobsByRiderId
                    );
                  } else {
                    onLaunch(
                      {
                        ...teamSelection,
                        protectedSprinterId: effectiveProtectedSprinterId,
                        leadOutOrderIds: undefined,
                        sprintTrainIncludedIds: undefined,
                      },
                      jobsByRiderId
                    );
                  }
                }}
                className="pixel-btn text-[13px] sm:text-[15px] py-2 px-6 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] disabled:opacity-45 text-[#121824] font-bold cursor-pointer shadow-lg whitespace-nowrap"
              >
                {launchLabel ||
                  (mode === 'stage-race' || careerLockedSquad
                    ? 'NEXT: START LINE →'
                    : isGroupRide
                    ? 'START GROUP RIDE →'
                    : isWorldChamp
                    ? 'LAUNCH WORLD CHAMPIONSHIPS →'
                    : 'LAUNCH TEAMS RACE →')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
