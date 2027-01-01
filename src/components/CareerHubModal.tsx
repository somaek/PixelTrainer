/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  ArrowRight,
  Award,
  Binoculars,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Crown,
  Database,
  Dumbbell,
  Flag,
  Info,
  MoreHorizontal,
  Pencil,
  Play,
  RefreshCw,
  Shield,
  SkipForward,
  Trophy,
  Users,
  X,
  Zap,
} from 'lucide-react';
import {
  applyBulkUp,
  applyStatUpgrade,
  BULK_UP_XP_COST,
  computeCareerRiderRating,
  getEffectiveCda,
  getMaxWeightKg,
  getMinHealthyWeightKg,
  getStatUpgradeCost,
  toTourDivision,
  type StatKey,
  type TrainingSessionType,
} from '../career/careerProgression.ts';
import {
  materializeWorldRoster,
  RIDER_SKIN_TONE_PRESETS,
  type CareerSaveState,
  type CareerScheduleItem,
  type CareerSeasonSummary,
  type ContractOffer,
} from '../career/careerState.ts';
import {
  getCareerScheduleFallbackSummary,
  resolveCareerScheduleHistoryRecord,
} from '../career/careerScheduleResults.ts';
import { formatDurationClock, formatOrdinalRank } from '../game/trainerRaceHistory.ts';
import type { TrainerRaceRecord } from '../game/types.ts';
import { resolveRiderSkinToneForRender } from '../game/riderSkinTones.ts';
import {
  applyCareerSlotSwap,
  applyCareerTrackSwitch,
  buildCareerSeasonSchedule,
  deduplicateCareerSchedule,
  evaluateScheduleAction,
  fastSimEvent,
  getCareerSlotSwapOptions,
  previewFutureCalendarUpdate,
  refreshWorldsEligibility,
  settleCareerBlockSiblings,
  type CareerSlotSwapOption,
  type FutureCalendarUpdateResult,
} from '../career/careerCalendarAndFastSim.ts';
import {
  acceptContractOffer,
  buildContractWindowSummary,
  generateOffSeasonOffers,
} from '../career/contractEngine.ts';
import {
  getCountryFlag,
  getDefaultRosterForDivision,
  getTeamPalette,
} from '../game/roster.ts';
import {
  buildDefaultSeasonCalendar,
  createNewSeasonSaveData,
  getSortedSeasonRiderStandings,
  getSortedSeasonTeamStandings,
  SEASON_RECOVERY_SKIP_CLASSIC,
} from '../game/season.ts';
import {
  getSortedGcStandings,
  getSortedKomStandings,
  getSortedSprintStandings,
} from '../game/stageRace.ts';
import type { CourseRoute, SeasonCalendarEvent, StageRaceDefinition } from '../game/types.ts';
import {
  getUciCategoryMeta,
  resolveUciRaceCategory,
  uciCategoryToTier,
} from '../game/uciCategories.ts';
import type { IntervalsStatus } from '../game/intervalsClient.ts';
import type { ParsedStructuredWorkout } from '../career/intervalsWorkoutParser.ts';
import { CareerIntervalsWorkoutsPanel } from './CareerIntervalsWorkoutsPanel.tsx';
import { CareerTeamTab } from './CareerTeamTab.tsx';
import { CareerTeamScoutModal } from './CareerTeamScoutModal.tsx';
import {
  buildDivisionTeamDirectory,
  buildPlayerComparisonRow,
  buildTeamRosterRows,
} from '../career/careerTeamAnalytics.ts';
import {
  buildRiderRadarAxes,
  formatRaceDisplayName,
  formatShortRiderName,
  MiniTeamJerseySvg,
  ReconZoneProfileBar,
  RiderProfileRadarChart,
} from './CareerVisuals.tsx';
import { soundManager } from '../game/audio.ts';
import { SHIPPED_COURSE_ROUTES, SHIPPED_STAGE_RACE_PRESETS } from '../game/shippedCourses.ts';
import {
  evaluateShootoutPredictions,
  getShootoutBlockMultiplier,
} from '../career/teamShootout.ts';

export interface CareerTrainingLaunchRequest {
  type: TrainingSessionType;
  durationMinutes: number;
  rodeWithTeamLeader: boolean;
  targetEventId: string;
  reconRoute?: CourseRoute;
  structuredWorkout?: ParsedStructuredWorkout;
  grantReconBuff?: boolean;
  botErgEnabled?: boolean;
}

interface CareerHubModalProps {
  isOpen: boolean;
  career: CareerSaveState | null;
  savedRoutes?: ReadonlyArray<CourseRoute>;
  savedCustomTours?: ReadonlyArray<StageRaceDefinition>;
  intervalsStatus?: IntervalsStatus;
  onConnectIntervals?: () => Promise<boolean>;
  referenceCpWatts?: number;
  onUpdateCareer: (next: CareerSaveState) => void;
  onLaunchCareerRace: (item: CareerScheduleItem) => void;
  onLaunchCareerTraining: (req: CareerTrainingLaunchRequest) => void;
  onResumeCareerMidRace?: () => void;
  onDiscardCareerMidRace?: () => void;
  onResumeCareerStageRace?: () => void;
  onRestartCareerMidStage?: () => void;
  onAbandonCareerStageRace?: () => void;
  trainerRaceHistory?: ReadonlyArray<TrainerRaceRecord>;
  onOpenRaceHistoryRecord?: (recordId: string) => void;
  z2CourseOverride?: { eventId: string; route: CourseRoute } | null;
  onOpenZ2CoursePicker?: (currentRoute: CourseRoute | null, targetEventId: string) => void;
  onResetZ2CourseOverride?: () => void;
  shootoutCourseOverride?: CourseRoute | null;
  onOpenShootoutCoursePicker?: (currentRoute: CourseRoute | null) => void;
  onOpenRiderVault?: () => void;
  riderVaultCount?: number;
  onReturnToTitle: () => void;
}

type HubTab = 'rider' | 'team' | 'calendar' | 'training' | 'standings';

const STAT_META: Array<{ key: StatKey; label: string; unit: string }> = [
  { key: 'criticalPower', label: 'Critical Power (CP)', unit: 'W' },
  { key: 'wPrimeJoules', label: "W' Capacity", unit: 'J' },
  { key: 'maxSprintPower', label: 'Max Sprint Power', unit: 'W' },
  { key: 'personalCda', label: 'Personal Aero (CdA)', unit: 'm²' },
  { key: 'weightKg', label: 'Race Weight', unit: 'kg' },
];

export const CareerHubModal: React.FC<CareerHubModalProps> = ({
  isOpen,
  career,
  savedRoutes = [],
  savedCustomTours = [],
  intervalsStatus,
  onConnectIntervals,
  referenceCpWatts,
  onUpdateCareer,
  onLaunchCareerRace,
  onLaunchCareerTraining,
  onResumeCareerMidRace,
  onDiscardCareerMidRace,
  onResumeCareerStageRace,
  onRestartCareerMidStage,
  onAbandonCareerStageRace,
  trainerRaceHistory = [],
  onOpenRaceHistoryRecord,
  z2CourseOverride = null,
  onOpenZ2CoursePicker,
  onResetZ2CourseOverride,
  shootoutCourseOverride = null,
  onOpenShootoutCoursePicker,
  onOpenRiderVault,
  riderVaultCount,
  onReturnToTitle,
}) => {
  const [activeTab, setActiveTab] = useState<HubTab>('rider');
  const [skipPreviewId, setSkipPreviewId] = useState<string | null>(null);
  const [vaultSyncNote, setVaultSyncNote] = useState<string | null>(null);
  const [lobbyMessage, setLobbyMessage] = useState<{ eventId: string; text: string; approved: boolean } | null>(null);
  const [openSwapTarget, setOpenSwapTarget] = useState<{ itemEventId: string; parallelEventId?: string } | null>(null);
  const [trainingDurationMin, setTrainingDurationMin] = useState<number>(45);
  const [rideWithLeader, setRideWithLeader] = useState<boolean>(true);
  const [botErgEnabled, setBotErgEnabled] = useState<boolean>(true);
  const [workoutType, setWorkoutType] = useState<
    'intervals_threshold' | 'intervals_vo2' | 'intervals_sprint'
  >('intervals_threshold');
  const [showHofConfirm, setShowHofConfirm] = useState<boolean>(false);
  const [confirmAbandonTour, setConfirmAbandonTour] = useState<boolean>(false);
  const [confirmDiscardMidRace, setConfirmDiscardMidRace] = useState<boolean>(false);
  const [confirmRestartMidStage, setConfirmRestartMidStage] = useState<boolean>(false);
  const [fallbackSummaryItem, setFallbackSummaryItem] = useState<CareerScheduleItem | null>(null);
  const [showShootoutPredictions, setShowShootoutPredictions] = useState<boolean>(false);
  const [calendarUpdatePreview, setCalendarUpdatePreview] =
    useState<FutureCalendarUpdateResult | null>(null);
  const [calendarUpdateNotice, setCalendarUpdateNotice] = useState<string | null>(null);
  const [showSkinPopover, setShowSkinPopover] = useState<boolean>(false);
  const [showCompactTourMenu, setShowCompactTourMenu] = useState<boolean>(false);
  const [showCompactMidRaceMenu, setShowCompactMidRaceMenu] = useState<boolean>(false);
  const [calendarFilter, setCalendarFilter] = useState<'upcoming' | 'completed' | 'all'>('upcoming');
  const [showBlockLockInfo, setShowBlockLockInfo] = useState<boolean>(false);
  const [showShootoutExpanded, setShowShootoutExpanded] = useState<boolean>(false);
  const [showIntervalsExpanded, setShowIntervalsExpanded] = useState<boolean>(false);
  const [standingsSubTab, setStandingsSubTab] = useState<'standings' | 'contracts'>('standings');
  const [contractScoutTeamName, setContractScoutTeamName] = useState<string | null>(null);
  const skinPopoverRef = useRef<HTMLDivElement | null>(null);
  const compactTourMenuRef = useRef<HTMLDivElement | null>(null);
  const compactMidRaceMenuRef = useRef<HTMLDivElement | null>(null);

  const hasPendingOffers = Boolean(
    career &&
      !career.retired &&
      career.pendingContractOffers &&
      career.pendingContractOffers.length > 0
  );

  // Smart default for Standings & Contracts sub-tab when opening the tab
  useEffect(() => {
    if (activeTab === 'standings') {
      setStandingsSubTab(hasPendingOffers ? 'contracts' : 'standings');
    }
  }, [activeTab, hasPendingOffers]);

  // Close transient popovers on tab switch or Escape key / outside click
  useEffect(() => {
    setShowSkinPopover(false);
    setShowCompactTourMenu(false);
    setOpenSwapTarget(null);
    setShowCompactMidRaceMenu(false);
    setShowBlockLockInfo(false);
    setContractScoutTeamName(null);
  }, [activeTab]);

  useEffect(() => {
    if (!showSkinPopover && !showCompactTourMenu && !showCompactMidRaceMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowSkinPopover(false);
        setShowCompactTourMenu(false);
        setShowCompactMidRaceMenu(false);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (showSkinPopover && skinPopoverRef.current && !skinPopoverRef.current.contains(target)) {
        setShowSkinPopover(false);
      }
      if (
        showCompactTourMenu &&
        compactTourMenuRef.current &&
        !compactTourMenuRef.current.contains(target)
      ) {
        setShowCompactTourMenu(false);
      }
      if (
        showCompactMidRaceMenu &&
        compactMidRaceMenuRef.current &&
        !compactMidRaceMenuRef.current.contains(target)
      ) {
        setShowCompactMidRaceMenu(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [showSkinPopover, showCompactTourMenu, showCompactMidRaceMenu]);

  const tourDiv = career ? toTourDivision(career.division) : 'mens';
  const baseRoster = useMemo(
    () => getDefaultRosterForDivision(tourDiv),
    [tourDiv]
  );

  const liveRoster = useMemo(() => {
    if (!career) return [];
    return materializeWorldRoster(baseRoster, career.worldRosterOverlay, career);
  }, [baseRoster, career]);

  useEffect(() => {
    if (!isOpen || !career || career.retired) return;
    const repaired = deduplicateCareerSchedule({
      career,
      liveRoster,
      savedRoutes,
      savedCustomTours,
    });
    if (repaired.changed) {
      onUpdateCareer({
        ...repaired.career,
        updatedAt: Date.now(),
      });
    }
  }, [isOpen, career, liveRoster, savedRoutes, savedCustomTours, onUpdateCareer]);

  const radarAxes = useMemo(() => {
    if (!career) return [];
    return buildRiderRadarAxes({
      player: {
        criticalPower: career.playerStats.criticalPower,
        wPrimeJoules: career.playerStats.wPrimeJoules,
        maxSprintPower: career.playerStats.maxSprintPower,
        effectiveCda: getEffectiveCda(career.playerStats),
        weightKg: career.playerStats.weightKg,
      },
      liveRoster,
      currentTeam: career.currentTeam,
    });
  }, [career, liveRoster]);

  const seasonCalendar = useMemo(
    () =>
      buildDefaultSeasonCalendar(
        tourDiv,
        Array.from(savedRoutes),
        Array.from(savedCustomTours)
      ),
    [tourDiv, savedRoutes, savedCustomTours]
  );

  if (!isOpen || !career) return null;

  const derived = computeCareerRiderRating(career.playerStats);
  const effectiveCda = getEffectiveCda(career.playerStats);
  const minHealthyKg = getMinHealthyWeightKg(career.playerStats);
  const maxWeightKg = getMaxWeightKg(career.playerStats);
  const palette = getTeamPalette(career.currentTeam, tourDiv);

  const activeMidRace = career.activeCareerMidRace ?? null;
  const activeTour = career.activeCareerStageRace ?? null;
  const hasInProgressLock = Boolean(activeTour || activeMidRace);

  const midRaceTotalKm = activeMidRace?.raceSnapshot.route.totalDistanceKm ?? 0;
  const midRacePlayerSnap = activeMidRace
    ? activeMidRace.raceSnapshot.snapshot.riders.find(
        (r) => r.id === activeMidRace.raceSnapshot.playerRiderId
      ) ?? activeMidRace.raceSnapshot.snapshot.riders[0]
    : undefined;
  const midRaceDoneKm = midRacePlayerSnap ? midRacePlayerSnap.distance / 1000 : 0;
  const midRaceRemainingKm = Math.max(0, midRaceTotalKm - midRaceDoneKm).toFixed(1);

  const isTourMidStage = Boolean(
    activeTour &&
      activeTour.stageRaceSave.phase === 'mid-stage' &&
      activeTour.stageRaceSave.midStageSnapshot
  );
  const tourCurrentStageIdx = activeTour
    ? Math.min(
        Math.max(0, activeTour.stageRaceSave.currentStageIndex),
        Math.max(0, activeTour.stageRaceSave.tour.stages.length - 1)
      )
    : 0;
  const tourCurrentStageTotalKm =
    activeTour?.stageRaceSave.tour.stages[tourCurrentStageIdx]?.route?.totalDistanceKm ?? 0;
  const tourPlayerSnap =
    isTourMidStage && activeTour?.stageRaceSave.midStageSnapshot
      ? activeTour.stageRaceSave.midStageSnapshot.riders.find(
          (r) => r.id === activeTour.stageRaceSave.focusedRiderId
        ) ?? activeTour.stageRaceSave.midStageSnapshot.riders[0]
      : undefined;
  const tourMidStageDoneKm = tourPlayerSnap ? tourPlayerSnap.distance / 1000 : 0;
  const tourMidStageRemainingKm = Math.max(
    0,
    tourCurrentStageTotalKm - tourMidStageDoneKm
  ).toFixed(1);

  const activeTourStats = activeTour
    ? Object.values(activeTour.stageRaceSave.riderStats)
    : [];
  const activeTourGcStandings = activeTour ? getSortedGcStandings(activeTourStats) : [];
  const activeTourGcIdx = activeTourGcStandings.findIndex(
    (s) => s.isPlayer || s.riderId === career.playerRiderId || s.proId === career.playerRiderId
  );
  const activeTourGcRank = activeTourGcIdx >= 0 ? activeTourGcIdx + 1 : null;
  const activeTourSprintLeader =
    activeTour && activeTour.stageRaceSave.completedStages.length > 0
      ? getSortedSprintStandings(activeTourStats).filter((s) => s.sprintPoints > 0)[0]
      : undefined;
  const activeTourKomLeader =
    activeTour && activeTour.stageRaceSave.completedStages.length > 0
      ? getSortedKomStandings(activeTourStats).filter((s) => s.komPoints > 0)[0]
      : undefined;
  const playerHasYellow =
    Boolean(activeTour && activeTour.stageRaceSave.completedStages.length > 0 && activeTourGcRank === 1);
  const playerHasGreen = Boolean(
    activeTourSprintLeader &&
      (activeTourSprintLeader.isPlayer ||
        activeTourSprintLeader.riderId === career.playerRiderId ||
        activeTourSprintLeader.proId === career.playerRiderId)
  );
  const playerHasKom = Boolean(
    activeTourKomLeader &&
      (activeTourKomLeader.isPlayer ||
        activeTourKomLeader.riderId === career.playerRiderId ||
        activeTourKomLeader.proId === career.playerRiderId)
  );

  const nextUpcomingEvent = career.schedule.find((s) => s.status === 'upcoming') ?? null;
  const allEventsFinished =
    career.schedule.length > 0 && career.schedule.every((s) => s.status !== 'upcoming');
  const activeEventIds = [
    ...(activeMidRace?.eventId ? [activeMidRace.eventId] : []),
    ...(activeTour?.eventId ? [activeTour.eventId] : []),
  ];
  const activeEventIdSet = new Set(activeEventIds);
  const rebuildableFutureCount = career.schedule.filter(
    (s) =>
      s.status === 'upcoming' &&
      s.eventId !== nextUpcomingEvent?.eventId &&
      !activeEventIdSet.has(s.eventId)
  ).length;
  const canUpdateFutureCalendar =
    !career.retired && !allEventsFinished && rebuildableFutureCount > 0;

  const currentBlockUsed = nextUpcomingEvent?.trainingSessionsUsedInBlock ?? 0;
  const dimReturnLabel =
    currentBlockUsed < 2
      ? '100% XP & Trust'
      : currentBlockUsed < 4
        ? '50% XP · No Trust'
        : '20% XP · Recovery Capped';

  const roleStandingLabel =
    career.dsTrust >= 70
      ? 'TEAM CAPTAIN'
      : career.dsTrust >= 40
        ? 'CO-LEADER'
        : 'DOMESTIQUE';

  const teammates = liveRoster
    .filter((r) => r.team === career.currentTeam && r.id !== career.playerRiderId)
    .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
  const squadLeaderName = teammates[0]?.name ?? 'Squad Leader';

  const teamStandings = career.activeSeasonState
    ? getSortedSeasonTeamStandings(career.activeSeasonState)
    : [];
  const riderStandings = career.activeSeasonState
    ? getSortedSeasonRiderStandings(career.activeSeasonState)
    : [];

  const handleUpgrade = (stat: StatKey) => {
    const res = applyStatUpgrade(
      career.playerStats,
      career.xpBank,
      stat,
      career.specificXpPools[stat] ?? 0
    );
    if (!res.applied) return;
    soundManager.playClick();
    onUpdateCareer({
      ...career,
      playerStats: res.stats,
      xpBank: res.xpBank,
      specificXpPools: {
        ...career.specificXpPools,
        [stat]: res.specificXpPool,
      },
      updatedAt: Date.now(),
    });
    if (career.careerOriginMode !== 'existing-pro') {
      setVaultSyncNote('Backup updated in Rider Vault');
    }
  };

  const handleBulkUp = () => {
    const res = applyBulkUp(career.playerStats, career.xpBank);
    if (!res.applied) return;
    soundManager.playClick();
    onUpdateCareer({
      ...career,
      playerStats: res.stats,
      xpBank: res.xpBank,
      updatedAt: Date.now(),
    });
    if (career.careerOriginMode !== 'existing-pro') {
      setVaultSyncNote('Backup updated in Rider Vault');
    }
  };

  const findMatchingSeasonEvent = (item: CareerScheduleItem): SeasonCalendarEvent | undefined => {
    return seasonCalendar.find(
      (ev) => ev.title === item.eventName || item.eventId.startsWith(`season-${ev.eventIndex}-`)
    );
  };

  const resolveEventReconRoute = (item: CareerScheduleItem | null | undefined): CourseRoute | null => {
    if (!item) return null;
    const activeStageIdx =
      career.activeCareerStageRace?.eventId === item.eventId
        ? Math.max(0, career.activeCareerStageRace.stageRaceSave.currentStageIndex ?? 0)
        : 0;
    if (item.routeId) {
      const byId =
        savedRoutes.find((r) => r.id === item.routeId) ??
        SHIPPED_COURSE_ROUTES.find((r) => r.id === item.routeId);
      if (byId) return byId;
    }
    const cal = findMatchingSeasonEvent(item);
    if (cal?.route) return cal.route;
    if (cal?.tour?.stages && cal.tour.stages.length > 0) {
      const st = cal.tour.stages[Math.min(activeStageIdx, cal.tour.stages.length - 1)];
      if (st?.route) return st.route;
      const firstWithRoute = cal.tour.stages.find((s) => Boolean(s.route));
      if (firstWithRoute?.route) return firstWithRoute.route;
    }
    if (item.tourId) {
      const tourById =
        savedCustomTours.find((t) => t.id === item.tourId) ??
        SHIPPED_STAGE_RACE_PRESETS.find((p) => p.preset.id === item.tourId)?.preset;
      if (tourById?.stages && tourById.stages.length > 0) {
        const st = tourById.stages[Math.min(activeStageIdx, tourById.stages.length - 1)];
        if (st?.route) return st.route;
        const firstWithRoute = tourById.stages.find((s) => Boolean(s.route));
        if (firstWithRoute?.route) return firstWithRoute.route;
      }
    }
    return null;
  };

  const handleConfirmSkip = (item: CareerScheduleItem) => {
    soundManager.playClick();
    const evalRes = evaluateScheduleAction(career, item.eventId, 'skip', liveRoster, seasonCalendar);
    const matchingCal = findMatchingSeasonEvent(item);
    const resolvedItemCat = resolveUciRaceCategory({
      uciCategory: item.uciCategory,
      tier: item.tier,
      name: item.eventName,
      stageCount: item.stageCount,
    });
    const simResult = fastSimEvent(
      matchingCal ?? {
        eventId: item.eventId,
        eventName: item.eventName,
        slotType: item.stageCount >= 8 ? 'grand-tour' : item.stageCount >= 3 ? 'stage-race' : item.tier === 1 ? 'monument' : 'classic',
        stageCount: item.stageCount,
        division: tourDiv,
        uciCategory: resolvedItemCat,
      },
      liveRoster.filter((r) => r.id !== career.playerRiderId),
      career.activeSeasonState?.fatiguedRiderIds ?? {},
      career.seasonYear * 1009 + career.schedule.indexOf(item) * 37
    );

    // Apply fast-sim UCI points to activeSeasonState standings
    let nextSeasonState = career.activeSeasonState;
    const riderPtsLookup: Record<string, number> = {};
    if (nextSeasonState) {
      const nextRiderStandings = { ...nextSeasonState.riderStandings };
      const nextTeamStandings = { ...nextSeasonState.teamStandings };

      for (const [rid, pts] of Object.entries(simResult.riderPointsDelta)) {
        const riderDef = liveRoster.find((r) => r.id === rid);
        if (!riderDef) continue;
        const prev = nextRiderStandings[rid];
        nextRiderStandings[rid] = prev
          ? { ...prev, points: prev.points + pts, eventsEntered: prev.eventsEntered + 1 }
          : {
              riderId: rid,
              riderName: riderDef.name,
              teamName: riderDef.team,
              nationality: riderDef.nationality,
              jerseyColor: getTeamPalette(riderDef.team, tourDiv).jersey,
              rating: riderDef.rating ?? 70,
              phenotype: riderDef.phenotype,
              points: pts,
              stageWins: 0,
              classicWins: 0,
              monumentWins: 0,
              gcWins: 0,
              sprintJerseys: 0,
              komJerseys: 0,
              podiums: 0,
              eventsEntered: 1,
              isUserTeam: riderDef.team === career.currentTeam,
            };
      }
      for (const [team, pts] of Object.entries(simResult.teamPointsDelta)) {
        const prev = nextTeamStandings[team];
        const pal = getTeamPalette(team, tourDiv);
        nextTeamStandings[team] = prev
          ? { ...prev, points: prev.points + pts }
          : {
              teamName: team,
              jerseyColor: pal.jersey,
              accentColor: pal.accent,
              points: pts,
              stageWins: 0,
              classicWins: 0,
              monumentWins: 0,
              gcWins: 0,
              sprintJerseys: 0,
              komJerseys: 0,
              podiums: 0,
              isUserTeam: team === career.currentTeam,
            };
      }
      nextSeasonState = {
        ...nextSeasonState,
        riderStandings: nextRiderStandings,
        teamStandings: nextTeamStandings,
        updatedAt: Date.now(),
      };
    }

    const skipWinner = simResult.top10[0];
    const skipSummary = {
      completedAt: Date.now(),
      isFastSimmed: true,
      isStageRace: item.stageCount >= 2,
      stagesCompleted: item.stageCount,
      ...(skipWinner ? { winnerName: skipWinner.name, winnerTeam: skipWinner.team } : {}),
      topFinishers: simResult.top10.map((e, idx) => ({
        rank: e.rank ?? idx + 1,
        riderId: e.riderId,
        name: e.name,
        team: e.team,
        isPlayer: e.riderId === career.playerRiderId,
      })),
    };
    const skippedSchedule = career.schedule.map((s) =>
      s.eventId === item.eventId
        ? {
            ...s,
            playerDecision: 'skip' as const,
            status: 'fast-simmed' as const,
            completedSummary: skipSummary,
          }
        : s
    );
    const siblingSettlement = settleCareerBlockSiblings({
      career: {
        schedule: skippedSchedule,
        activeSeasonState: nextSeasonState,
        playerRiderId: career.playerRiderId,
        currentTeam: career.currentTeam,
        division: career.division,
        seasonYear: career.seasonYear,
      },
      blockEventId: item.eventId,
      liveRoster,
      excludedRiderIds: simResult.starterRiderIds ?? [],
    });
    nextSeasonState = siblingSettlement.activeSeasonState;
    if (nextSeasonState) {
      for (const [rid, st] of Object.entries(nextSeasonState.riderStandings)) {
        riderPtsLookup[rid] = st.points;
      }
    }

    const updatedSchedule = refreshWorldsEligibility(
      siblingSettlement.schedule,
      career,
      liveRoster,
      riderPtsLookup
    );

    const nextFatigue = Math.max(
      0,
      Math.min(100, career.playerFatigue + (evalRes.fatigueDelta ?? -SEASON_RECOVERY_SKIP_CLASSIC))
    );
    const nextTrust = Math.max(0, Math.min(100, career.dsTrust + (evalRes.dsTrustDelta ?? 0)));

    setSkipPreviewId(null);
    onUpdateCareer({
      ...career,
      schedule: updatedSchedule,
      activeSeasonState: nextSeasonState,
      playerFatigue: nextFatigue,
      dsTrust: nextTrust,
      updatedAt: Date.now(),
    });
  };

  const handleSwitchTrack = (item: CareerScheduleItem, targetParallelEventId: string) => {
    soundManager.playClick();
    const res = evaluateScheduleAction(
      career,
      item.eventId,
      'switch-track',
      liveRoster,
      seasonCalendar,
      targetParallelEventId
    );
    if (!res.approved) {
      setLobbyMessage({ eventId: item.eventId, text: res.reason, approved: false });
      return;
    }

    const updatedSchedule = applyCareerTrackSwitch(
      career.schedule,
      item.eventId,
      targetParallelEventId,
      res.assignedRole
    );
    setLobbyMessage({
      eventId: targetParallelEventId,
      text: res.reason,
      approved: true,
    });
    onUpdateCareer({
      ...career,
      schedule: updatedSchedule,
      dsTrust: Math.max(0, Math.min(100, career.dsTrust + (res.dsTrustDelta ?? 0))),
      updatedAt: Date.now(),
    });
  };

  const handleApplySlotSwap = (
    item: CareerScheduleItem,
    option: CareerSlotSwapOption,
    targetParallelEventId?: string
  ) => {
    soundManager.playClick();
    const { nextSchedule, nextSeasonState, swappedName } = applyCareerSlotSwap({
      schedule: career.schedule,
      activeSeasonState: career.activeSeasonState,
      itemEventId: item.eventId,
      targetParallelEventId,
      option,
    });
    setOpenSwapTarget(null);
    setLobbyMessage({
      eventId: targetParallelEventId ?? item.eventId,
      text: `Swapped course to ${formatRaceDisplayName(swappedName)}.`,
      approved: true,
    });
    onUpdateCareer({
      ...career,
      schedule: nextSchedule,
      activeSeasonState: nextSeasonState,
      updatedAt: Date.now(),
    });
  };

  const handleLobbyEnter = (item: CareerScheduleItem) => {
    soundManager.playClick();
    const res = evaluateScheduleAction(career, item.eventId, 'lobby-enter', liveRoster, seasonCalendar);
    setLobbyMessage({ eventId: item.eventId, text: res.reason, approved: res.approved });
    if (!res.approved) return;

    const updatedSchedule = career.schedule.map((s) =>
      s.eventId === item.eventId
        ? {
            ...s,
            nominated: true,
            inviteEligible: true,
            playerDecision: 'pending' as const,
            assignedRole: res.assignedRole ?? s.assignedRole,
          }
        : s
    );
    onUpdateCareer({
      ...career,
      schedule: updatedSchedule,
      updatedAt: Date.now(),
    });
  };

  const handleTriggerOffSeason = () => {
    soundManager.playClick();
    const playerStanding = career.activeSeasonState?.riderStandings[career.playerRiderId];
    const summary: CareerSeasonSummary = {
      seasonYear: career.seasonYear,
      team: career.currentTeam,
      teamTier: career.currentTeamTier,
      endRating: derived.rating,
      uciPoints: playerStanding?.points ?? 0,
      wins:
        (playerStanding?.classicWins ?? 0) +
        (playerStanding?.monumentWins ?? 0) +
        (playerStanding?.gcWins ?? 0) +
        (playerStanding?.stageWins ?? 0),
      podiums: playerStanding?.podiums ?? 0,
      jerseyWins: career.activeJerseys
        .filter((j) => j.earnedSeasonYear === career.seasonYear)
        .map((j) => j.type),
      endDsTrust: career.dsTrust,
      endReputation: career.reputation,
    };

    const nextYear = career.seasonYear + 1;
    const syncedOverlay = {
      seasonYear: career.seasonYear,
      deltas: {},
      regens: [],
    };
    const nextRoster = materializeWorldRoster(baseRoster, syncedOverlay, career);
    const offers = generateOffSeasonOffers(career, nextRoster, summary, nextYear * 7919);

    onUpdateCareer({
      ...career,
      worldRosterOverlay: syncedOverlay,
      careerHistory: [...career.careerHistory, summary],
      pendingContractOffers: offers,
      lastOffSeasonNews: buildContractWindowSummary(nextYear, summary, offers),
      updatedAt: Date.now(),
    });
    setActiveTab('standings');
    setStandingsSubTab(offers.length > 0 ? 'contracts' : 'standings');
  };

  const handleAcceptOffer = (offer: ContractOffer) => {
    soundManager.playClick();
    setContractScoutTeamName(null);
    const nextYear = career.seasonYear + 1;
    const accepted = acceptContractOffer(career, offer, nextYear, {
      seasonYear: nextYear,
      deltas: {},
      regens: [],
    });
    const nextLiveRoster = materializeWorldRoster(baseRoster, accepted.worldRosterOverlay, accepted);
    const nextCalendar = buildDefaultSeasonCalendar(
      tourDiv,
      Array.from(savedRoutes),
      Array.from(savedCustomTours)
    );
    const nextSchedule = buildCareerSeasonSchedule(accepted, nextLiveRoster, nextCalendar, undefined, {
      savedRoutes,
      savedCustomTours,
      seasonYear: nextYear,
    });
    const nextSeasonState = createNewSeasonSaveData({
      slotIndex: 0,
      seasonName: `${nextYear} ${accepted.playerName} Career`,
      division: tourDiv,
      userTeamName: accepted.currentTeam,
      difficulty: 'normal',
      calendar: nextCalendar,
    });
    onUpdateCareer({
      ...accepted,
      schedule: nextSchedule,
      activeSeasonState: nextSeasonState,
      updatedAt: Date.now(),
    });
    setActiveTab('calendar');
  };

  const handlePreviewFutureCalendarUpdate = () => {
    soundManager.playClick();
    setCalendarUpdateNotice(null);
    const riderPtsLookup: Record<string, number> = {};
    if (career.activeSeasonState?.riderStandings) {
      for (const [rid, st] of Object.entries(career.activeSeasonState.riderStandings)) {
        riderPtsLookup[rid] = st.points;
      }
    }
    const preview = previewFutureCalendarUpdate({
      career,
      liveRoster,
      seasonCalendar,
      currentSeasonRiderPoints: riderPtsLookup,
      options: {
        savedRoutes,
        savedCustomTours,
        activeEventIds,
      },
    });
    setCalendarUpdatePreview(preview);
  };

  const handleConfirmFutureCalendarUpdate = () => {
    if (!calendarUpdatePreview) return;
    soundManager.playClick();
    const changeCount = calendarUpdatePreview.changes.length;
    const nextSeasonState = career.activeSeasonState
      ? {
          ...career.activeSeasonState,
          calendar: calendarUpdatePreview.nextSeasonCalendar,
        }
      : null;

    onUpdateCareer({
      ...career,
      schedule: calendarUpdatePreview.nextSchedule,
      activeSeasonState: nextSeasonState,
      updatedAt: Date.now(),
    });
    setCalendarUpdatePreview(null);
    setCalendarUpdateNotice(
      changeCount > 0
        ? `Updated ${changeCount} future calendar ${changeCount === 1 ? 'slot' : 'slots'} using the latest routes. Past events, next race, decisions, and training were preserved.`
        : 'Future calendar is already up to date with the latest routes.'
    );
  };

  const handleRetireToHallOfFame = () => {
    soundManager.playClick();
    setShowHofConfirm(false);
    onUpdateCareer({
      ...career,
      retired: true,
      pendingContractOffers: null,
      updatedAt: Date.now(),
    });
  };

  const totalCareerWins = career.careerHistory.reduce((s, h) => s + h.wins, 0);
  const totalCareerPodiums = career.careerHistory.reduce((s, h) => s + h.podiums, 0);
  const totalCareerUciPts = career.careerHistory.reduce((s, h) => s + h.uciPoints, 0);
  const peakRating = Math.max(
    derived.rating,
    ...career.careerHistory.map((h) => h.endRating)
  );

  return (
    <div
      data-testid="career-hub-modal"
      className="fixed inset-0 z-50 bg-[#070B14]/94 flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
    >
      <div className="max-w-6xl w-full bg-[#121824] border-3 border-[#A855F7] shadow-[6px_6px_0px_#070B14] my-auto overflow-hidden flex flex-col max-h-[95vh]">
        <div className="racing-stripe-bar" />

        {/* Header */}
        <div className="px-4 py-3 bg-[#1A2234] border-b-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <MiniTeamJerseySvg
              primaryColor={palette.jersey}
              accentColor={palette.accent}
              className="w-10 h-10"
              title={`${career.currentTeam} team jersey`}
            />
            <div className="min-w-0">
              <div className="font-mono text-[10px] text-[#D8B4FE] uppercase tracking-wider flex flex-wrap items-center gap-1.5 tabular-nums">
                <span>{career.seasonYear} SEASON</span>
                <span aria-hidden="true">·</span>
                <span>{career.division === 'women' ? "WOMEN'S WT" : "MEN'S WT"}</span>
                <span aria-hidden="true">·</span>
                <span>TIER {career.currentTeamTier}</span>
                <span
                  data-testid="career-origin-badge"
                  className={`px-1.5 py-0.5 border text-[9px] font-bold ${
                    career.careerOriginMode === 'existing-pro'
                      ? 'bg-[#00E5FF]/15 border-[#00E5FF]/70 text-[#00E5FF]'
                      : 'bg-[#A855F7]/15 border-[#A855F7]/70 text-[#D8B4FE]'
                  }`}
                >
                  {career.careerOriginMode === 'existing-pro' ? 'PRO' : 'CUSTOM'}
                </span>
                {career.activeJerseys.map((j, idx) => (
                  <span
                    key={idx}
                    className="px-1.5 py-0.5 bg-[#FFD700]/20 border border-[#FFD700] text-[#FFD700] text-[9px] font-bold"
                  >
                    {j.type === 'world' ? 'WORLD CHAMP' : `${getCountryFlag(j.nationality)} NAT CHAMP`}
                  </span>
                ))}
              </div>
              <h2 className="font-outfit text-lg sm:text-xl font-bold tracking-tight text-white truncate leading-tight mt-0.5">
                <span className="mr-1.5" aria-hidden="true">{getCountryFlag(career.nationality)}</span>
                <span className="text-[#FFD700]">{career.playerName}</span>
                <span className="mx-2 text-slate-500 font-normal" aria-hidden="true">·</span>
                <span className="text-slate-100 font-semibold">{career.currentTeam}</span>
              </h2>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono">
            <div className="px-2.5 py-1 bg-[#121824] border border-[#FFD700]/70 text-xs font-bold text-[#FFD700] tabular-nums">
              {derived.rating.toFixed(1)} ★
            </div>
            <div className="px-2.5 py-1 bg-[#121824] border border-[#00E5FF]/60 text-xs font-bold text-[#00E5FF] tabular-nums">
              {career.xpBank} <span className="text-[10px] font-normal text-cyan-200/80">FLEX XP</span>
            </div>
            {onOpenRiderVault && (
              <button
                type="button"
                data-testid="career-hub-rider-vault-btn"
                onClick={() => {
                  soundManager.playClick();
                  onOpenRiderVault();
                }}
                className="px-3 py-1.5 bg-[#121824] hover:bg-[#222D44] border-2 border-[#A855F7]/70 text-[#D8B4FE] hover:text-white text-xs font-outfit font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
              >
                <Database className="w-3.5 h-3.5" />
                Vault{typeof riderVaultCount === 'number' ? ` (${riderVaultCount})` : ''}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onReturnToTitle();
              }}
              className="px-3 py-1.5 bg-[#121824] hover:bg-[#222D44] border-2 border-[#2C3B59] text-slate-200 hover:text-white text-xs font-outfit font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              <X className="w-3.5 h-3.5" /> Title
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-4 py-2 bg-[#141C2B] border-b-2 border-[#2C3B59] flex flex-wrap gap-2 font-outfit text-xs font-semibold">
          {([
            { id: 'rider', label: 'Rider & Upgrade Lab', icon: Dumbbell },
            { id: 'team', label: 'Team', icon: Users },
            { id: 'calendar', label: 'Calendar & Next Event', icon: Calendar },
            { id: 'training', label: 'Team Training & Z2', icon: Activity },
            { id: 'standings', label: 'Standings & Contracts', icon: Trophy },
          ] as const).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              data-testid={`career-tab-${id}`}
              onClick={() => {
                soundManager.playClick();
                setActiveTab(id);
              }}
              className={`px-3 py-1.5 border-2 flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                activeTab === id
                  ? 'bg-[#A855F7]/25 border-[#D8B4FE] text-white'
                  : 'bg-[#1A2234] border-[#2C3B59] text-slate-400 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Main Content */}
        <div className="p-4 overflow-y-auto cp-scrollbar flex-1 font-outfit space-y-4">
          {activeMidRace && !career.retired && activeTab !== 'calendar' && (
            <div
              data-testid="career-active-midrace-banner"
              className="sticky -top-4 z-20 -mt-4 -mx-4 mb-2 px-4 py-2 bg-[#1B2438] border-b-2 border-[#00E5FF] shadow-[0_3px_0_#070B14]"
            >
              <div className="flex items-center justify-between gap-3 min-h-[28px]">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#00E5FF] shrink-0">
                    In Progress
                  </span>
                  <span className="font-outfit text-sm font-semibold text-white truncate">
                    {formatRaceDisplayName(activeMidRace.eventName)}
                  </span>
                  <span className="text-slate-500 hidden sm:inline" aria-hidden="true">·</span>
                  <span className="font-mono text-xs text-slate-200 tabular-nums whitespace-nowrap hidden sm:inline">
                    {midRaceRemainingKm} km left
                  </span>
                </div>

                <div ref={compactMidRaceMenuRef} className="flex items-center gap-2 shrink-0 relative">
                  <button
                    type="button"
                    data-testid="career-resume-midrace-btn"
                    onClick={() => {
                      soundManager.playClick();
                      onResumeCareerMidRace?.();
                    }}
                    className="px-3.5 py-1 bg-[#FFD700] hover:bg-[#ffe13d] border-2 border-[#FFF3A0] text-[#121824] font-outfit text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Resume
                  </button>
                  {onDiscardCareerMidRace && (
                    <button
                      type="button"
                      data-testid="career-midrace-options-btn"
                      aria-label="Race options"
                      aria-expanded={showCompactMidRaceMenu}
                      onClick={() => {
                        soundManager.playClick();
                        setShowCompactMidRaceMenu((prev) => !prev);
                      }}
                      className="p-1.5 bg-[#121824] hover:bg-[#222D44] border border-[#2C3B59] text-slate-200 hover:text-white cursor-pointer"
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </button>
                  )}

                  {showCompactMidRaceMenu && onDiscardCareerMidRace && (
                    <div className="absolute right-0 top-full mt-1.5 w-48 bg-[#121824] border-2 border-[#2C3B59] shadow-[4px_4px_0px_#070B14] py-1 z-30">
                      <button
                        type="button"
                        data-testid="career-discard-midrace-btn"
                        onClick={() => {
                          soundManager.playClick();
                          setShowCompactMidRaceMenu(false);
                          setConfirmDiscardMidRace(true);
                        }}
                        className="w-full px-3 py-1.5 text-left text-xs font-semibold text-red-300 hover:bg-red-950/60 cursor-pointer"
                      >
                        Restart / Abandon
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {confirmDiscardMidRace && (
                <div
                  data-testid="career-discard-midrace-confirm"
                  className="mt-2 p-2.5 bg-[#121824] border border-red-400 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <span className="text-red-200">
                    Discard your saved mid-race progress ({midRaceRemainingKm} km left)? You can re-enter from the start on the Calendar tab.
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      data-testid="career-confirm-discard-midrace-btn"
                      onClick={() => {
                        soundManager.playClick();
                        setConfirmDiscardMidRace(false);
                        onDiscardCareerMidRace?.();
                      }}
                      className="px-3 py-1 bg-red-600 hover:bg-red-500 text-white font-bold text-[11px] cursor-pointer"
                    >
                      Discard Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDiscardMidRace(false)}
                      className="px-3 py-1 bg-[#1A2234] border border-[#2C3B59] text-slate-300 text-[11px] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeMidRace && !career.retired && activeTab === 'calendar' && (
            <div
              data-testid="career-active-midrace-banner"
              className="p-3.5 bg-[#1B2438] border-2 border-[#00E5FF] shadow-[3px_3px_0px_#070B14] flex flex-col gap-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#00E5FF] flex flex-wrap items-center gap-1.5 tabular-nums">
                    <span>IN-PROGRESS RACE · {midRaceRemainingKm} KM TO GO</span>
                    {activeMidRace.reconBuffActive && (
                      <span className="px-1.5 py-0.5 bg-[#FFD700]/20 border border-[#FFD700] text-[#FFD700] text-[9px]">
                        -0.002 m² RECON
                      </span>
                    )}
                  </div>
                  <div className="font-outfit text-base font-bold text-white truncate">
                    {formatRaceDisplayName(activeMidRace.eventName)}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300 font-mono tabular-nums">
                    <span>
                      Progress:{' '}
                      <b className="text-[#FFD700]">
                        {midRaceDoneKm.toFixed(1)} / {midRaceTotalKm.toFixed(1)} km
                      </b>
                    </span>
                    <span>
                      Role: <b className="text-[#00E5FF] uppercase">{activeMidRace.assignedRole}</b>
                    </span>
                    <span>
                      Fatigue: <b className="text-white">{Math.round(career.playerFatigue)}/100</b>
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="career-resume-midrace-btn"
                    onClick={() => {
                      soundManager.playClick();
                      onResumeCareerMidRace?.();
                    }}
                    className="px-4 py-2 bg-[#FFD700] hover:bg-[#ffe13d] border-2 border-[#FFF3A0] text-[#121824] font-outfit text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Resume Race · {midRaceRemainingKm} km left
                  </button>
                  {onDiscardCareerMidRace && (
                    <button
                      type="button"
                      data-testid="career-discard-midrace-btn"
                      onClick={() => {
                        soundManager.playClick();
                        setConfirmDiscardMidRace((prev) => !prev);
                      }}
                      className="px-3 py-2 bg-[#121824] hover:bg-red-950/60 border-2 border-red-500/70 text-red-300 font-outfit text-xs font-semibold cursor-pointer"
                    >
                      Restart / Abandon
                    </button>
                  )}
                </div>
              </div>

              {confirmDiscardMidRace && (
                <div
                  data-testid="career-discard-midrace-confirm"
                  className="p-2.5 bg-[#121824] border border-red-400 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <span className="text-red-200">
                    Discard your saved mid-race progress ({midRaceRemainingKm} km left)? You can re-enter from the start on the Calendar tab.
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      data-testid="career-confirm-discard-midrace-btn"
                      onClick={() => {
                        soundManager.playClick();
                        setConfirmDiscardMidRace(false);
                        onDiscardCareerMidRace?.();
                      }}
                      className="px-3 py-1 bg-red-600 hover:bg-red-500 text-white font-bold text-[11px] cursor-pointer"
                    >
                      Discard Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDiscardMidRace(false)}
                      className="px-3 py-1 bg-[#1A2234] border border-[#2C3B59] text-slate-300 text-[11px] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              <div className="pt-2 border-t border-[#2C3B59]/70 text-[11px] text-amber-200/85 font-outfit">
                Resume or discard your saved {formatRaceDisplayName(activeMidRace.eventName)} race ({midRaceRemainingKm} km left) before entering, lobbying, skipping other events, or starting the off-season.
              </div>
            </div>
          )}

          {activeTour && !career.retired && activeTab !== 'calendar' && (
            <div
              data-testid="career-active-tour-banner"
              className="sticky -top-4 z-20 -mt-4 -mx-4 mb-2 px-4 py-2 bg-[#1B2438] border-b-2 border-[#FFD700] shadow-[0_3px_0_#070B14]"
            >
              <div className="flex items-center justify-between gap-3 min-h-[28px]">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#FFD700] shrink-0">
                    Live Tour
                  </span>
                  <span className="font-outfit text-sm font-semibold text-white truncate">
                    {formatRaceDisplayName(activeTour.eventName)}
                  </span>
                  <span className="text-slate-500 hidden sm:inline" aria-hidden="true">·</span>
                  <span className="font-mono text-xs text-slate-200 tabular-nums whitespace-nowrap hidden sm:inline">
                    Stage {Math.min(activeTour.stageIndex + 1, activeTour.totalStages)} of {activeTour.totalStages}
                    {isTourMidStage ? ` · ${tourMidStageRemainingKm} km left` : ''}
                  </span>
                  {playerHasYellow && (
                    <span className="hidden md:inline px-1.5 py-0.5 bg-[#FFD700] text-[#121824] font-mono text-[9px] font-bold shrink-0">
                      YLW
                    </span>
                  )}
                  {playerHasGreen && (
                    <span className="hidden md:inline px-1.5 py-0.5 bg-emerald-400 text-[#121824] font-mono text-[9px] font-bold shrink-0">
                      GRN
                    </span>
                  )}
                  {playerHasKom && (
                    <span className="hidden md:inline px-1.5 py-0.5 bg-red-500 text-white font-mono text-[9px] font-bold shrink-0">
                      KOM
                    </span>
                  )}
                </div>

                <div ref={compactTourMenuRef} className="flex items-center gap-2 shrink-0 relative">
                  <button
                    type="button"
                    data-testid="career-resume-stage-btn"
                    onClick={() => {
                      soundManager.playClick();
                      onResumeCareerStageRace?.();
                    }}
                    className="px-3.5 py-1 bg-[#FFD700] hover:bg-[#ffe13d] border-2 border-[#FFF3A0] text-[#121824] font-outfit text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Resume
                  </button>

                  {((isTourMidStage && onRestartCareerMidStage) || onAbandonCareerStageRace) && (
                    <button
                      type="button"
                      data-testid="career-tour-options-btn"
                      aria-label="Stage race options"
                      aria-expanded={showCompactTourMenu}
                      onClick={() => {
                        soundManager.playClick();
                        setShowCompactTourMenu((prev) => !prev);
                      }}
                      className="p-1.5 bg-[#121824] hover:bg-[#222D44] border border-[#2C3B59] text-slate-200 hover:text-white cursor-pointer"
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </button>
                  )}

                  {showCompactTourMenu && (
                    <div className="absolute right-0 top-full mt-1.5 w-44 bg-[#121824] border-2 border-[#2C3B59] shadow-[4px_4px_0px_#070B14] py-1 z-30">
                      {isTourMidStage && onRestartCareerMidStage && (
                        <button
                          type="button"
                          data-testid="career-restart-midstage-btn"
                          onClick={() => {
                            soundManager.playClick();
                            setShowCompactTourMenu(false);
                            setConfirmAbandonTour(false);
                            setConfirmRestartMidStage(true);
                          }}
                          className="w-full px-3 py-1.5 text-left text-xs font-semibold text-amber-300 hover:bg-amber-950/50 cursor-pointer"
                        >
                          Restart Stage
                        </button>
                      )}
                      {onAbandonCareerStageRace && (
                        <button
                          type="button"
                          data-testid="career-abandon-tour-btn"
                          onClick={() => {
                            soundManager.playClick();
                            setShowCompactTourMenu(false);
                            setConfirmRestartMidStage(false);
                            setConfirmAbandonTour(true);
                          }}
                          className="w-full px-3 py-1.5 text-left text-xs font-semibold text-red-300 hover:bg-red-950/50 cursor-pointer"
                        >
                          Abandon Tour
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {confirmRestartMidStage && (
                <div
                  data-testid="career-restart-midstage-confirm"
                  className="mt-2 p-2.5 bg-[#121824] border border-amber-400 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <span className="text-amber-200">
                    Discard mid-stage progress on Stage {Math.min(activeTour.stageIndex + 1, activeTour.totalStages)} and restart from 0 km?
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      data-testid="career-confirm-restart-midstage-btn"
                      onClick={() => {
                        soundManager.playClick();
                        setConfirmRestartMidStage(false);
                        onRestartCareerMidStage?.();
                      }}
                      className="px-3 py-1 bg-amber-500 hover:bg-amber-400 text-[#121824] font-bold text-[11px] cursor-pointer"
                    >
                      Restart Stage
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRestartMidStage(false)}
                      className="px-3 py-1 bg-[#1A2234] border border-[#2C3B59] text-slate-300 text-[11px] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {confirmAbandonTour && (
                <div
                  data-testid="career-abandon-tour-confirm"
                  className="mt-2 p-2.5 bg-[#121824] border border-red-400 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <span className="text-red-200">
                    Abandon this tour (DNF) and fast-sim final standings? Banked stage XP &amp; Trust are kept.
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      data-testid="career-confirm-abandon-btn"
                      onClick={() => {
                        soundManager.playClick();
                        setConfirmAbandonTour(false);
                        onAbandonCareerStageRace?.();
                      }}
                      className="px-3 py-1 bg-red-600 hover:bg-red-500 text-white font-bold text-[11px] cursor-pointer"
                    >
                      Confirm Abandon
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmAbandonTour(false)}
                      className="px-3 py-1 bg-[#1A2234] border border-[#2C3B59] text-slate-300 text-[11px] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTour && !career.retired && activeTab === 'calendar' && (
            <div
              data-testid="career-active-tour-banner"
              className="p-3.5 bg-[#1B2438] border-2 border-[#FFD700] shadow-[3px_3px_0px_#070B14] flex flex-col gap-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#FFD700] flex flex-wrap items-center gap-1.5 tabular-nums">
                    <span>
                      ACTIVE STAGE RACE · STAGE {Math.min(activeTour.stageIndex + 1, activeTour.totalStages)} OF {activeTour.totalStages}
                    </span>
                    {isTourMidStage && (
                      <span className="px-1.5 py-0.5 bg-[#00E5FF]/20 border border-[#00E5FF] text-[#00E5FF] text-[9px] font-bold">
                        MID-STAGE · {tourMidStageRemainingKm} KM TO GO
                      </span>
                    )}
                    {playerHasYellow && (
                      <span className="px-1.5 py-0.5 bg-[#FFD700] text-[#121824] text-[9px] font-bold">
                        YELLOW JERSEY
                      </span>
                    )}
                    {playerHasGreen && (
                      <span className="px-1.5 py-0.5 bg-emerald-400 text-[#121824] text-[9px] font-bold">
                        GREEN JERSEY
                      </span>
                    )}
                    {playerHasKom && (
                      <span className="px-1.5 py-0.5 bg-red-500 text-white text-[9px] font-bold">
                        KOM JERSEY
                      </span>
                    )}
                  </div>
                  <div className="font-outfit text-base font-bold text-white truncate">
                    {formatRaceDisplayName(activeTour.eventName)}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300 font-mono tabular-nums">
                    <span>
                      GC:{' '}
                      <b className="text-[#FFD700]">
                        {activeTour.stageRaceSave.completedStages.length > 0 && activeTourGcRank
                          ? `#${activeTourGcRank}`
                          : 'Pre-Stage 1'}
                      </b>
                    </span>
                    {isTourMidStage && (
                      <span>
                        Stage Progress:{' '}
                        <b className="text-[#00E5FF]">
                          {tourMidStageDoneKm.toFixed(1)} / {tourCurrentStageTotalKm.toFixed(1)} km
                        </b>
                      </span>
                    )}
                    <span>
                      Role: <b className="text-[#00E5FF] uppercase">{activeTour.assignedRole}</b>
                    </span>
                    <span>
                      Fatigue: <b className="text-white">{Math.round(career.playerFatigue)}/100</b>
                    </span>
                    <span>
                      Start Glycogen:{' '}
                      <b className={activeTour.overnightGlycogenPct < 100 ? 'text-amber-300' : 'text-emerald-300'}>
                        {Math.round(activeTour.overnightGlycogenPct)}%
                      </b>
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="career-resume-stage-btn"
                    onClick={() => {
                      soundManager.playClick();
                      onResumeCareerStageRace?.();
                    }}
                    className="px-4 py-2 bg-[#FFD700] hover:bg-[#ffe13d] border-2 border-[#FFF3A0] text-[#121824] font-outfit text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Resume Stage {Math.min(activeTour.stageIndex + 1, activeTour.totalStages)} of {activeTour.totalStages}
                    {isTourMidStage ? ` · ${tourMidStageRemainingKm} km` : ''}
                  </button>
                  {isTourMidStage && onRestartCareerMidStage && (
                    <button
                      type="button"
                      data-testid="career-restart-midstage-btn"
                      onClick={() => {
                        soundManager.playClick();
                        setConfirmAbandonTour(false);
                        setConfirmRestartMidStage((prev) => !prev);
                      }}
                      className="px-3 py-2 bg-[#121824] hover:bg-amber-950/60 border-2 border-amber-400/70 text-amber-300 font-outfit text-xs font-semibold cursor-pointer"
                    >
                      Restart Stage
                    </button>
                  )}
                  {onAbandonCareerStageRace && (
                    <button
                      type="button"
                      data-testid="career-abandon-tour-btn"
                      onClick={() => {
                        soundManager.playClick();
                        setConfirmRestartMidStage(false);
                        setConfirmAbandonTour((prev) => !prev);
                      }}
                      className="px-3 py-2 bg-[#121824] hover:bg-red-950/60 border-2 border-red-500/70 text-red-300 font-outfit text-xs font-semibold cursor-pointer"
                    >
                      Abandon Tour
                    </button>
                  )}
                </div>
              </div>

              {confirmRestartMidStage && (
                <div
                  data-testid="career-restart-midstage-confirm"
                  className="p-2.5 bg-[#121824] border border-amber-400 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <span className="text-amber-200">
                    Discard mid-stage progress on Stage {Math.min(activeTour.stageIndex + 1, activeTour.totalStages)} and restart from 0 km?
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      data-testid="career-confirm-restart-midstage-btn"
                      onClick={() => {
                        soundManager.playClick();
                        setConfirmRestartMidStage(false);
                        onRestartCareerMidStage?.();
                      }}
                      className="px-3 py-1 bg-amber-500 hover:bg-amber-400 text-[#121824] font-bold text-[11px] cursor-pointer"
                    >
                      Restart Stage
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRestartMidStage(false)}
                      className="px-3 py-1 bg-[#1A2234] border border-[#2C3B59] text-slate-300 text-[11px] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {confirmAbandonTour && (
                <div
                  data-testid="career-abandon-tour-confirm"
                  className="p-2.5 bg-[#121824] border border-red-400 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <span className="text-red-200">
                    Abandon this tour (DNF) and fast-sim final standings? Banked stage XP &amp; Trust are kept.
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      data-testid="career-confirm-abandon-btn"
                      onClick={() => {
                        soundManager.playClick();
                        setConfirmAbandonTour(false);
                        onAbandonCareerStageRace?.();
                      }}
                      className="px-3 py-1 bg-red-600 hover:bg-red-500 text-white font-bold text-[11px] cursor-pointer"
                    >
                      Confirm Abandon
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmAbandonTour(false)}
                      className="px-3 py-1 bg-[#1A2234] border border-[#2C3B59] text-slate-300 text-[11px] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              <div className="pt-2 border-t border-[#2C3B59]/70 text-[11px] text-amber-200/85 font-outfit">
                Complete or abandon your active stage race above before entering, lobbying, skipping other events, or starting the off-season.
              </div>
            </div>
          )}

          {career.retired && (
            <div className="p-4 bg-[#FFD700]/15 border-2 border-[#FFD700] text-center space-y-2">
              <div className="font-pixel text-base text-[#FFD700] flex items-center justify-center gap-2">
                <Crown className="w-5 h-5" /> HALL OF FAME CAREER COMPLETE
              </div>
              <div className="text-xs text-slate-200">
                {career.careerHistory.length} Seasons · Peak Rating {peakRating.toFixed(1)} · {totalCareerWins} Wins · {totalCareerPodiums} Podiums · {totalCareerUciPts} UCI Pts
              </div>
            </div>
          )}

          {/* TAB 1: RIDER & UPGRADE LAB */}
          {activeTab === 'rider' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              {/* Left Column: Rider Profile Anchor */}
              <div className="lg:col-span-4 bg-[#1A2234] border-2 border-[#2C3B59] p-4 space-y-4">
                {/* Rider identity + tucked skin-tone edit popover */}
                <div ref={skinPopoverRef} className="relative">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <h3 className="font-outfit text-base font-bold text-white truncate">
                          {career.playerName}
                        </h3>
                        {(() => {
                          const currentSkinTone = (
                            career.skinTone ??
                            resolveRiderSkinToneForRender({
                              id: career.playerRiderId,
                              name: career.playerName,
                              nationality: career.nationality,
                            })
                          ).toLowerCase();
                          return (
                            <button
                              type="button"
                              data-testid="career-hub-skin-popover-btn"
                              aria-label="Edit rider appearance"
                              aria-expanded={showSkinPopover}
                              title="Edit appearance / skin tone"
                              onClick={() => {
                                soundManager.playClick();
                                setShowSkinPopover((prev) => !prev);
                              }}
                              className="p-1 bg-[#121824] hover:bg-[#222D44] border border-[#2C3B59] text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
                            >
                              <span
                                className="w-2.5 h-2.5 rounded-full border border-white/40"
                                style={{ backgroundColor: currentSkinTone }}
                                aria-hidden="true"
                              />
                              <Pencil className="w-3 h-3" />
                            </button>
                          );
                        })()}
                      </div>
                      <div className="font-outfit text-xs text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                        <span className="text-slate-200 font-medium">{career.phenotype}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">Age {career.age}</span>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="font-mono text-xl font-bold text-[#FFD700] tabular-nums leading-none">
                        {derived.rating.toFixed(1)}
                      </div>
                      <div className="font-mono text-[10px] text-slate-400 uppercase mt-0.5">
                        OVR
                      </div>
                    </div>
                  </div>

                  {showSkinPopover && (() => {
                    const currentSkinTone = (
                      career.skinTone ??
                      resolveRiderSkinToneForRender({
                        id: career.playerRiderId,
                        name: career.playerName,
                        nationality: career.nationality,
                      })
                    ).toLowerCase();
                    const activePreset = RIDER_SKIN_TONE_PRESETS.find(
                      (p) => p.hex.toLowerCase() === currentSkinTone
                    );
                    return (
                      <div
                        data-testid="career-hub-skin-popover"
                        className="absolute left-0 top-full mt-2 z-30 w-full max-w-[260px] p-3 bg-[#121824] border-2 border-[#00E5FF] shadow-[4px_4px_0px_#070B14] space-y-2"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-outfit font-semibold text-white">
                            Skin Tone
                          </span>
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] text-slate-300">
                              {activePreset?.label ?? currentSkinTone}
                            </span>
                            <button
                              type="button"
                              aria-label="Close appearance editor"
                              onClick={() => setShowSkinPopover(false)}
                              className="text-slate-400 hover:text-white cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        <div
                          className="flex items-center gap-2 flex-wrap"
                          role="group"
                          aria-label="Skin tone selector"
                        >
                          {RIDER_SKIN_TONE_PRESETS.map((preset) => {
                            const selected = preset.hex.toLowerCase() === currentSkinTone;
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                data-testid={`career-hub-skin-${preset.id}`}
                                title={preset.label}
                                aria-label={`Skin tone: ${preset.label}`}
                                aria-pressed={selected}
                                onClick={() => {
                                  soundManager.playClick();
                                  onUpdateCareer({
                                    ...career,
                                    skinTone: preset.hex,
                                    updatedAt: Date.now(),
                                  });
                                }}
                                className={`w-6 h-6 rounded-full cursor-pointer transition-transform ${
                                  selected
                                    ? 'ring-2 ring-[#FFD700] ring-offset-2 ring-offset-[#121824] scale-110'
                                    : 'border border-white/25 hover:scale-105'
                                }`}
                                style={{ backgroundColor: preset.hex }}
                              />
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}
                </div>

                {/* 5-Axis Inline SVG Radar Chart (Division Range + Squad Avg Ghost) */}
                <div className="pt-2 pb-1 border-y border-[#2C3B59]/80 flex flex-col items-center">
                  <RiderProfileRadarChart axes={radarAxes} size={184} />
                </div>

                {/* Clickable DS Trust Status Pill (jumps to Team tab) */}
                <button
                  type="button"
                  data-testid="career-rider-ds-trust-pill"
                  onClick={() => {
                    soundManager.playClick();
                    setActiveTab('team');
                  }}
                  className="w-full px-3 py-2 bg-[#121824] hover:bg-[#1E293D] border border-[#2C3B59] hover:border-[#FFD700]/70 flex items-center justify-between gap-2 cursor-pointer transition-colors"
                >
                  <span className="flex items-center gap-2 text-xs font-outfit font-semibold text-[#FFD700] min-w-0">
                    <Shield className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">
                      {career.dsTrust >= 70
                        ? 'Team Captain'
                        : career.dsTrust >= 40
                          ? 'Co-Leader'
                          : 'Domestique'}
                    </span>
                  </span>
                  <span className="flex items-center gap-1.5 font-mono text-xs font-bold text-white tabular-nums shrink-0">
                    <span>{career.dsTrust}/100</span>
                    <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                  </span>
                </button>

                {/* Fatigue */}
                <div className="space-y-1">
                  <div className="flex justify-between items-baseline">
                    <span className="font-outfit text-xs font-semibold text-slate-300">
                      Fatigue
                    </span>
                    <span className="font-mono text-xs font-bold text-white tabular-nums">
                      {Math.round(career.playerFatigue)} / 100
                    </span>
                  </div>
                  <div className="h-2 bg-[#121824] border border-[#2C3B59] overflow-hidden">
                    <div
                      className={`h-full ${
                        career.playerFatigue >= 75
                          ? 'bg-red-400'
                          : career.playerFatigue >= 40
                            ? 'bg-amber-400'
                            : 'bg-emerald-400'
                      }`}
                      style={{ width: `${Math.min(100, career.playerFatigue)}%` }}
                    />
                  </div>
                </div>

                {/* Compact Core Vitals */}
                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#2C3B59]/80 text-center">
                  <div>
                    <div className="font-mono text-[10px] text-slate-400 uppercase">Eff. CdA</div>
                    <div className="font-mono text-sm font-bold text-emerald-300 tabular-nums mt-0.5">
                      {effectiveCda.toFixed(3)}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] text-slate-400 uppercase">Rep</div>
                    <div className="font-mono text-sm font-bold text-[#00E5FF] tabular-nums mt-0.5">
                      {career.reputation}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] text-slate-400 uppercase">Contract</div>
                    <div className="font-mono text-sm font-bold text-white tabular-nums mt-0.5">
                      {career.contractYearsRemaining} yr
                    </div>
                  </div>
                </div>

                {/* Training Focus */}
                <div className="pt-2 border-t border-[#2C3B59]/80">
                  <label className="block font-outfit text-xs font-semibold text-slate-300 mb-1.5">
                    Training Focus
                  </label>
                  <select
                    value={career.trainingFocus}
                    onChange={(e) => {
                      soundManager.playClick();
                      onUpdateCareer({
                        ...career,
                        trainingFocus: e.target.value as StatKey,
                        updatedAt: Date.now(),
                      });
                    }}
                    className="w-full px-2.5 py-1.5 bg-[#121824] border-2 border-[#2C3B59] focus:border-[#FFD700] text-white font-outfit text-xs outline-none cursor-pointer"
                  >
                    {STAT_META.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                  <p className="font-outfit text-[11px] text-slate-400 mt-1.5 leading-snug">
                    <span className="font-mono text-[#FFD700]">+15%</span> bonus Specific XP to your Focus stat after every race and 5m+ training ride.
                  </p>
                  {getStatUpgradeCost(career.playerStats, career.trainingFocus).maxed && (
                    <p
                      data-testid="career-focus-maxed-hint"
                      className="font-outfit text-[11px] text-amber-300 font-semibold mt-1 leading-snug"
                    >
                      Focus stat maxed — bonus XP spills to Flex XP until you switch Focus.
                    </p>
                  )}
                </div>

                {career.hallOfFameEligible && !career.retired && (
                  <button
                    type="button"
                    onClick={() => setShowHofConfirm(true)}
                    className="w-full py-2 bg-[#FFD700]/20 hover:bg-[#FFD700]/30 border-2 border-[#FFD700] text-[#FFD700] font-outfit text-xs font-bold cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <Crown className="w-4 h-4" /> Retire to Hall of Fame
                  </button>
                )}
              </div>

              {/* Right Column: Stat Upgrade Lab */}
              <div className="lg:col-span-8 bg-[#1A2234] border-2 border-[#2C3B59] p-4 space-y-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2 pb-2.5 border-b border-[#2C3B59]">
                  <div className="flex items-baseline gap-3 flex-wrap">
                    <h3 className="font-outfit text-base font-bold text-[#FFD700]">
                      Stat Upgrade Lab
                    </h3>
                    {vaultSyncNote && career.careerOriginMode !== 'existing-pro' && (
                      <span className="font-outfit text-xs text-emerald-300">{vaultSyncNote}</span>
                    )}
                  </div>
                  <div className="font-mono text-xs text-slate-400 tabular-nums">
                    Flex Bank:{' '}
                    <span className="text-sm font-bold text-[#00E5FF]">{career.xpBank} XP</span>
                  </div>
                </div>

                <div className="space-y-2.5">
                  {STAT_META.map(({ key, label, unit }) => {
                    const info = getStatUpgradeCost(career.playerStats, key);
                    const specific = career.specificXpPools[key] ?? 0;
                    const isFocusStat = career.trainingFocus === key;
                    const canAfford =
                      !info.maxed &&
                      Number.isFinite(info.cost) &&
                      specific + career.xpBank >= info.cost;
                    const curVal =
                      key === 'personalCda'
                        ? career.playerStats.personalCda.toFixed(3)
                        : key === 'weightKg'
                          ? career.playerStats.weightKg.toFixed(1)
                          : career.playerStats[key];
                    const stepLabel =
                      info.step > 0 ? `+${info.step} ${unit}` : `${info.step} ${unit}`;

                    const hasCost = !info.maxed && Number.isFinite(info.cost) && info.cost > 0;
                    const specificPct = info.maxed
                      ? 100
                      : hasCost
                        ? Math.min(100, (specific / info.cost) * 100)
                        : 0;
                    const flexReachPct = info.maxed
                      ? 0
                      : hasCost
                        ? Math.min(100 - specificPct, (career.xpBank / info.cost) * 100)
                        : 0;
                    const flexNeeded = hasCost ? Math.max(0, info.cost - specific) : 0;

                    return (
                      <div
                        key={key}
                        className={`relative overflow-hidden bg-[#121824] border transition-colors ${
                          isFocusStat
                            ? 'border-[#FFD700]/75'
                            : canAfford && !career.retired
                              ? 'border-[#00E5FF]/50'
                              : 'border-[#2C3B59]'
                        }`}
                      >
                        <div className="p-3.5 pb-4 flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-[180px] flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-outfit text-sm font-semibold text-white">
                                {label}
                              </span>
                              {isFocusStat && (
                                <span
                                  data-testid={`career-focus-pill-${key}`}
                                  className="px-1.5 py-0.5 font-mono text-[9px] font-bold bg-[#FFD700]/15 border border-[#FFD700]/80 text-[#FFD700]"
                                >
                                  FOCUS +15%
                                </span>
                              )}
                            </div>
                            <div className="font-mono text-[11px] text-slate-400 tabular-nums mt-0.5 flex flex-wrap items-center gap-x-2">
                              <span>
                                Specific:{' '}
                                <b className="text-[#00E5FF]">{specific}</b>
                                {hasCost && <span className="text-slate-500"> / {info.cost} XP</span>}
                                {!hasCost && <span className="text-slate-500"> XP</span>}
                              </span>
                              {hasCost && flexNeeded > 0 && canAfford && (
                                <span className="text-emerald-300/90">
                                  · uses {flexNeeded} Flex
                                </span>
                              )}
                              {key === 'weightKg' && (
                                <span className="text-slate-500">· Floor {minHealthyKg} kg</span>
                              )}
                            </div>
                          </div>

                          <div className="font-mono text-xl font-bold text-[#FFD700] tabular-nums whitespace-nowrap">
                            {curVal}{' '}
                            <span className="text-xs font-normal text-slate-400">{unit}</span>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {key === 'weightKg' && career.playerStats.weightKg < maxWeightKg && (
                              <button
                                type="button"
                                disabled={career.xpBank < BULK_UP_XP_COST || career.retired}
                                onClick={handleBulkUp}
                                className={`px-2.5 py-2 border font-mono text-[10px] font-bold whitespace-nowrap transition-colors ${
                                  career.xpBank >= BULK_UP_XP_COST && !career.retired
                                    ? 'bg-[#1A2234] border-[#00E5FF]/70 text-[#00E5FF] hover:bg-[#222D44] cursor-pointer'
                                    : 'bg-[#161D2C] border-[#2C3B59]/60 text-slate-600 cursor-not-allowed'
                                }`}
                              >
                                +{0.2} kg ({BULK_UP_XP_COST})
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={!canAfford || career.retired}
                              onClick={() => handleUpgrade(key)}
                              className={`px-3.5 py-2 border-2 font-mono text-xs font-bold min-w-[144px] whitespace-nowrap transition-colors ${
                                info.maxed
                                  ? 'bg-[#161D2C] border-[#2C3B59]/60 text-slate-500 cursor-not-allowed'
                                  : canAfford && !career.retired
                                    ? 'bg-[#00E5FF] border-[#8AF7FF] text-[#0B111D] hover:bg-[#3CEEFF] cursor-pointer shadow-[2px_2px_0px_#070B14]'
                                    : 'bg-[#161D2C] border-[#2C3B59]/60 text-slate-500 cursor-not-allowed'
                              }`}
                            >
                              {info.maxed || !Number.isFinite(info.cost)
                                ? 'MAXED'
                                : `${stepLabel} · ${info.cost} XP`}
                            </button>
                          </div>
                        </div>

                        {/* Subtle bottom-edge XP progress bar (Specific + Flex XP reach) */}
                        <div className="h-1.5 w-full bg-[#1A2234] flex" aria-hidden="true">
                          <div
                            className={`h-full ${info.maxed ? 'bg-[#FFD700]/70' : 'bg-[#00E5FF]'}`}
                            style={{ width: `${specificPct}%` }}
                          />
                          {flexReachPct > 0 && (
                            <div
                              className="h-full bg-[#00E5FF]/30"
                              style={{ width: `${flexReachPct}%` }}
                            />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: TEAM */}
          {activeTab === 'team' && (
            <CareerTeamTab
              career={career}
              tourDiv={tourDiv}
              liveRoster={liveRoster}
              riderStandings={riderStandings}
              teamStandings={teamStandings}
            />
          )}

          {/* TAB 3: CALENDAR & NEXT EVENT */}
          {activeTab === 'calendar' && (() => {
            const completedItems = career.schedule.filter((s) => s.status !== 'upcoming');
            const lastCompletedEventId =
              completedItems.length > 0 ? completedItems[completedItems.length - 1].eventId : null;
            const visibleSchedule =
              calendarFilter === 'completed'
                ? completedItems
                : calendarFilter === 'all'
                  ? career.schedule
                  : career.schedule.filter(
                      (s) =>
                        s.status === 'upcoming' ||
                        activeEventIdSet.has(s.eventId) ||
                        s.eventId === lastCompletedEventId
                    );
            const upcomingCount = career.schedule.filter(
              (s) => s.status === 'upcoming' || activeEventIdSet.has(s.eventId)
            ).length;

            return (
              <div className="space-y-2.5">
                {/* Compact single-row filter + refresh toolbar */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 bg-[#1A2234] border border-[#2C3B59]">
                  <div
                    role="tablist"
                    aria-label="Calendar event filter"
                    className="inline-flex items-center bg-[#121824] border border-[#2C3B59] p-0.5 gap-0.5"
                  >
                    {([
                      { id: 'upcoming', label: 'Upcoming & Active', count: upcomingCount },
                      { id: 'completed', label: 'Completed', count: completedItems.length },
                      { id: 'all', label: 'All', count: career.schedule.length },
                    ] as const).map((tab) => {
                      const active = calendarFilter === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          data-testid={`career-calendar-filter-${tab.id}`}
                          onClick={() => {
                            soundManager.playClick();
                            setCalendarFilter(tab.id);
                          }}
                          className={`px-2.5 py-1 text-[11px] font-outfit font-semibold flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
                            active
                              ? 'bg-[#A855F7]/25 text-white border border-[#D8B4FE]/80'
                              : 'text-slate-400 hover:text-slate-200 border border-transparent'
                          }`}
                        >
                          <span>{tab.label}</span>
                          <span
                            className={`font-mono text-[10px] tabular-nums ${
                              active ? 'text-[#E9D5FF]' : 'text-slate-500'
                            }`}
                          >
                            {tab.count}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {!career.retired && !allEventsFinished && (
                    <button
                      type="button"
                      data-testid="career-update-future-calendar-btn"
                      disabled={!canUpdateFutureCalendar}
                      title={
                        canUpdateFutureCalendar
                          ? `Rebuild ${rebuildableFutureCount} future ${rebuildableFutureCount === 1 ? 'slot' : 'slots'} after ${formatRaceDisplayName(nextUpcomingEvent?.eventName ?? 'next event')} using latest shipped and saved routes`
                          : 'No future events remaining after your next race'
                      }
                      onClick={handlePreviewFutureCalendarUpdate}
                      className={`px-2.5 py-1.5 text-[11px] font-outfit font-semibold border inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                        canUpdateFutureCalendar
                          ? 'bg-[#121824] border-[#00E5FF]/70 text-[#00E5FF] hover:bg-[#00E5FF] hover:text-[#121824] cursor-pointer'
                          : 'bg-[#121824]/60 border-[#2C3B59] text-slate-500 cursor-not-allowed'
                      }`}
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Update Future Calendar</span>
                      <span className="font-mono text-[10px] tabular-nums opacity-90">
                        ({rebuildableFutureCount} {rebuildableFutureCount === 1 ? 'slot' : 'slots'})
                      </span>
                    </button>
                  )}
                </div>

                {calendarUpdateNotice && !calendarUpdatePreview && (
                  <div
                    data-testid="career-update-future-calendar-notice"
                    className="px-3 py-2 bg-emerald-500/10 border border-emerald-400/60 text-emerald-200 text-xs flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
                      <span>{calendarUpdateNotice}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setCalendarUpdateNotice(null)}
                      className="text-emerald-300/80 hover:text-emerald-200 cursor-pointer shrink-0"
                      aria-label="Dismiss notice"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {calendarUpdatePreview && (
                  <div
                    data-testid="career-update-future-calendar-preview"
                    className="p-3 bg-[#1A2234] border-2 border-[#FFD700] space-y-2.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="font-mono text-[10px] text-[#FFD700] font-bold uppercase tracking-wide tabular-nums">
                          {calendarUpdatePreview.changes.length > 0
                            ? `Confirm Future Calendar Update (${calendarUpdatePreview.changes.length} ${calendarUpdatePreview.changes.length === 1 ? 'Change' : 'Changes'})`
                            : 'Future Calendar Already Up To Date'}
                        </div>
                        <div className="text-[11px] font-outfit text-slate-300 mt-0.5">
                          Keeping{' '}
                          <span className="font-mono font-bold text-slate-100 tabular-nums">
                            {calendarUpdatePreview.lockedCount}
                          </span>{' '}
                          locked {calendarUpdatePreview.lockedCount === 1 ? 'event' : 'events'} (past + next race).{' '}
                          {calendarUpdatePreview.changes.length > 0
                            ? 'Player decisions, roles, eligibility, and block training stay preserved.'
                            : 'Your remaining future slots already match the latest shipped and saved routes.'}
                        </div>
                      </div>
                    </div>

                    {calendarUpdatePreview.changes.length > 0 && (
                      <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1 cp-scrollbar">
                        {calendarUpdatePreview.changes.map((chg) => (
                          <div
                            key={`${chg.slotLabel}-${chg.eventId}`}
                            className="px-2.5 py-1.5 bg-[#121824] border border-[#2C3B59] text-[11px]"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                              <div className="flex flex-wrap items-baseline gap-1.5 min-w-0">
                                <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#00E5FF] shrink-0">
                                  {chg.slotLabel}
                                </span>
                                <span className="text-slate-400 line-through truncate max-w-[180px]">
                                  {formatRaceDisplayName(chg.oldEventName)}
                                </span>
                                <span className="text-slate-500">→</span>
                                <span className="text-slate-100 font-semibold">
                                  {formatRaceDisplayName(chg.newEventName)}
                                </span>
                                {chg.oldStageCount !== chg.newStageCount && (
                                  <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                                    ({chg.oldStageCount} → {chg.newStageCount} stg)
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {chg.preservedDecision && (
                                  <span className="font-mono text-[9.5px] font-bold uppercase tracking-wide text-emerald-300 border border-emerald-400/50 px-1.5 py-0.5 bg-emerald-500/10">
                                    Decision Kept
                                  </span>
                                )}
                                {chg.preservedTraining && (
                                  <span className="font-mono text-[9.5px] font-bold uppercase tracking-wide text-[#FFD700] border border-[#FFD700]/50 px-1.5 py-0.5 bg-[#FFD700]/10">
                                    Training Kept
                                  </span>
                                )}
                              </div>
                            </div>
                            {chg.siblingChange && (
                              <div className="text-[10px] text-slate-400 mt-0.5">
                                Parallel track:{' '}
                                <span className="line-through">
                                  {chg.siblingChange.oldName ? formatRaceDisplayName(chg.siblingChange.oldName) : 'None'}
                                </span>{' '}
                                →{' '}
                                <span className="text-slate-200 font-semibold">
                                  {chg.siblingChange.newName ? formatRaceDisplayName(chg.siblingChange.newName) : 'None'}
                                </span>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
                      <button
                        type="button"
                        data-testid="career-update-future-calendar-cancel"
                        onClick={() => {
                          soundManager.playClick();
                          setCalendarUpdatePreview(null);
                        }}
                        className="px-3 py-1.5 bg-[#121824] border border-[#2C3B59] text-slate-200 hover:border-slate-400 font-outfit text-xs font-semibold cursor-pointer"
                      >
                        {calendarUpdatePreview.changes.length > 0 ? 'Cancel' : 'Close'}
                      </button>
                      {calendarUpdatePreview.changes.length > 0 && (
                        <button
                          type="button"
                          data-testid="career-update-future-calendar-confirm"
                          onClick={handleConfirmFutureCalendarUpdate}
                          className="px-3.5 py-1.5 bg-[#FFD700] border-2 border-[#FFF3A0] text-[#121824] hover:bg-[#ffe13d] font-outfit text-xs font-bold cursor-pointer"
                        >
                          Confirm Update
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {allEventsFinished && !career.retired && !hasInProgressLock && (
                  <div className="p-3 bg-[#FFD700]/15 border-2 border-[#FFD700] flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-[#FFD700]">
                      All {career.seasonYear} events complete! Ready for Off-Season Contract Offers.
                    </div>
                    <button
                      type="button"
                      data-testid="career-start-offseason-btn"
                      onClick={handleTriggerOffSeason}
                      className="px-4 py-1.5 bg-[#FFD700] text-[#121824] font-outfit text-xs font-bold border-2 border-[#FFF3A0] cursor-pointer"
                    >
                      Enter Off-Season →
                    </button>
                  </div>
                )}

                {visibleSchedule.length === 0 ? (
                  <div className="px-4 py-6 bg-[#121824] border border-[#2C3B59] text-center text-xs text-slate-400 font-outfit">
                    {calendarFilter === 'completed'
                      ? 'No completed or fast-simmed events yet this season.'
                      : 'No upcoming events left on the calendar.'}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {visibleSchedule.map((item) => {
                      const isNext = nextUpcomingEvent?.eventId === item.eventId;
                      const isSavedMidRaceEvent = activeMidRace?.eventId === item.eventId;
                      const isActiveTourEvent = activeTour?.eventId === item.eventId;
                      const isResumableEvent = isSavedMidRaceEvent || isActiveTourEvent;
                      const tourStageNum = activeTour
                        ? Math.min(activeTour.stageIndex + 1, activeTour.totalStages)
                        : 1;
                      const skipPreview =
                        skipPreviewId === item.eventId
                          ? evaluateScheduleAction(career, item.eventId, 'skip', liveRoster, seasonCalendar)
                          : null;
                      const lobbyFeedback =
                        lobbyMessage?.eventId === item.eventId ? lobbyMessage : null;
                      const isPastEvent = item.status !== 'upcoming';
                      const matchedHistoryRecord = isPastEvent
                        ? resolveCareerScheduleHistoryRecord({
                            item,
                            career,
                            records: trainerRaceHistory,
                            savedRoutes,
                            savedCustomTours,
                          })
                        : null;
                      const openPastEventResults = () => {
                        soundManager.playClick();
                        if (matchedHistoryRecord && onOpenRaceHistoryRecord) {
                          onOpenRaceHistoryRecord(matchedHistoryRecord.id);
                        } else {
                          setFallbackSummaryItem(item);
                        }
                      };

                      const isChampionship = item.kind === 'nationals' || item.kind === 'worlds';
                      const uciMeta = isChampionship
                        ? null
                        : getUciCategoryMeta(
                            resolveUciRaceCategory({
                              uciCategory: item.uciCategory,
                              tier: item.tier,
                              name: item.eventName,
                              stageCount: item.stageCount,
                            }),
                            {
                              isStageRace: item.stageCount >= 2,
                              division: career.division,
                            }
                          );
                      const stripeColor = isChampionship
                        ? '#00E5FF'
                        : uciMeta?.category === 'worldtour'
                          ? '#FFD700'
                          : uciMeta?.category === 'proseries'
                            ? '#A78BFA'
                            : uciMeta?.category === 'class1'
                              ? '#34D399'
                              : '#64748B';
                      const tierCode = isChampionship
                        ? item.kind === 'nationals'
                          ? 'NAT'
                          : 'WLD'
                        : uciMeta?.uciCode ?? '1.1';
                      const tierTextClass = isChampionship
                        ? 'text-[#00E5FF]'
                        : uciMeta?.category === 'worldtour'
                          ? 'text-[#FFD700]'
                          : uciMeta?.category === 'proseries'
                            ? 'text-[#C4B5FD]'
                            : uciMeta?.category === 'class1'
                              ? 'text-emerald-300'
                              : 'text-slate-400';

                      const displayTitle = formatRaceDisplayName(item.eventName);
                      const rankValue = matchedHistoryRecord?.playerRank ?? item.completedSummary?.playerRank;
                      const playerDefForFit = liveRoster.find((r) => r.id === career.playerRiderId);
                      const activeSwapOptions =
                        !isPastEvent && !career.retired
                          ? getCareerSlotSwapOptions({
                              schedule: career.schedule,
                              itemEventId: item.eventId,
                              division: tourDiv,
                              playerDef: playerDefForFit,
                              savedRoutes,
                              savedCustomTours,
                            })
                          : [];
                      const isActiveSwapOpen =
                        openSwapTarget?.itemEventId === item.eventId &&
                        !openSwapTarget.parallelEventId;
                      const isSwapLocked =
                        isSavedMidRaceEvent || isActiveTourEvent || hasInProgressLock;

                      return (
                        <div
                          key={item.eventId}
                          data-testid={`career-schedule-item-${item.eventId}`}
                          onClick={isPastEvent ? openPastEventResults : undefined}
                          onKeyDown={
                            isPastEvent
                              ? (e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    openPastEventResults();
                                  }
                                }
                              : undefined
                          }
                          role={isPastEvent ? 'button' : undefined}
                          tabIndex={isPastEvent ? 0 : undefined}
                          title={
                            isPastEvent
                              ? matchedHistoryRecord
                                ? 'Click to view full race summary & results'
                                : 'Click to view race summary'
                              : undefined
                          }
                          className={`relative overflow-hidden border flex flex-col transition-colors ${
                            isPastEvent
                              ? 'pl-3.5 pr-3 py-2 bg-[#121824]/75 border-[#2C3B59]/65 hover:border-[#00E5FF]/60 hover:bg-[#162035]/90 cursor-pointer focus:outline-none focus:border-[#00E5FF] gap-1.5'
                              : isResumableEvent
                                ? 'pl-4 pr-3 py-3 bg-[#1B2A44] border-[#00E5FF] gap-2'
                                : isNext
                                  ? 'pl-4 pr-3 py-3 bg-[#1E2940] border-[#FFD700]/90 gap-2'
                                  : 'pl-4 pr-3 py-2.5 bg-[#1A2234] border-[#2C3B59] gap-2'
                          }`}
                        >
                          {/* Color-coded left tier accent stripe */}
                          <span
                            aria-hidden="true"
                            className={`absolute left-0 inset-y-0 ${isPastEvent ? 'w-[3px] opacity-60' : 'w-1'}`}
                            style={{ backgroundColor: stripeColor }}
                          />

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className={`min-w-0 flex ${isPastEvent ? 'items-center gap-2.5 flex-wrap' : 'flex-col gap-0.5'}`}>
                              {isPastEvent ? (
                                <>
                                  <span className={`font-mono text-[10px] font-bold uppercase tabular-nums shrink-0 ${tierTextClass} opacity-85`}>
                                    {tierCode}
                                  </span>
                                  <span className="font-outfit text-sm font-medium text-slate-300 truncate max-w-[340px] sm:max-w-[460px]">
                                    {displayTitle}
                                  </span>
                                  <span className="font-mono text-[10px] text-slate-500 tabular-nums shrink-0">
                                    {item.stageCount} {item.stageCount === 1 ? 'day' : 'stg'}
                                  </span>
                                  {item.eventId === lastCompletedEventId && calendarFilter === 'upcoming' && (
                                    <span className="font-mono text-[9.5px] uppercase tracking-wider text-slate-400 shrink-0">
                                      · Last race
                                    </span>
                                  )}
                                </>
                              ) : (
                                <>
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] tabular-nums">
                                    <span className={`font-bold uppercase ${tierTextClass}`}>
                                      {tierCode}
                                    </span>
                                    <span className="text-slate-600" aria-hidden="true">·</span>
                                    <span className="text-slate-300 uppercase">
                                      {item.stageCount} {item.stageCount === 1 ? 'Day' : 'Stages'}
                                    </span>
                                    <span className="text-slate-600" aria-hidden="true">·</span>
                                    {item.nominated ? (
                                      <span className="text-emerald-300 font-semibold uppercase">
                                        {item.mandatoryByDs ? 'Mandatory' : 'Nominated'} ({item.assignedRole})
                                      </span>
                                    ) : (
                                      <span className="text-slate-400 uppercase">
                                        {item.kind === 'worlds' && !item.inviteEligible ? 'Not Qualified' : 'Not Selected'}
                                      </span>
                                    )}
                                    {isSavedMidRaceEvent && (
                                      <span className="px-1.5 py-0.5 bg-[#00E5FF]/15 text-[#00E5FF] font-bold">
                                        Saved · {midRaceRemainingKm} km left
                                      </span>
                                    )}
                                    {isActiveTourEvent && isTourMidStage && (
                                      <span className="px-1.5 py-0.5 bg-[#00E5FF]/15 text-[#00E5FF] font-bold">
                                        Stage {tourStageNum} · {tourMidStageRemainingKm} km left
                                      </span>
                                    )}
                                    {item.reconBuffActive && (
                                      <span className="px-1.5 py-0.5 bg-[#FFD700]/15 text-[#FFD700] font-bold inline-flex items-center gap-0.5">
                                        <Award className="w-3 h-3" /> -0.002 m² Recon
                                      </span>
                                    )}
                                  </div>
                                  <div className="font-outfit font-bold text-[15px] text-white truncate">
                                    {displayTitle}
                                  </div>
                                </>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              {isPastEvent ? (
                                <div className="flex items-center gap-2 font-mono text-[10px] tabular-nums">
                                  {rankValue && (
                                    <span className="font-bold text-[#00E5FF]">
                                      {formatOrdinalRank(rankValue)}
                                    </span>
                                  )}
                                  <span className="text-slate-400 uppercase inline-flex items-center gap-1">
                                    <CheckCircle2 className="w-3 h-3 text-emerald-400/80" />
                                    {item.status === 'fast-simmed' ? 'Fast-Sim' : item.status}
                                  </span>
                                  <button
                                    type="button"
                                    data-testid={`career-schedule-results-btn-${item.eventId}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openPastEventResults();
                                    }}
                                    className="px-2 py-0.5 bg-[#1A2234] hover:bg-[#00E5FF]/20 border border-[#2C3B59] hover:border-[#00E5FF]/70 text-[#00E5FF] font-mono text-[10px] font-bold cursor-pointer uppercase whitespace-nowrap"
                                  >
                                    {matchedHistoryRecord ? 'Results' : 'Summary'}
                                  </button>
                                </div>
                              ) : isSavedMidRaceEvent && !career.retired ? (
                                <button
                                  type="button"
                                  data-testid={`career-calendar-resume-${item.eventId}`}
                                  onClick={() => {
                                    soundManager.playClick();
                                    onResumeCareerMidRace?.();
                                  }}
                                  className="px-3 py-1.5 border-2 text-xs font-outfit font-bold flex items-center gap-1.5 bg-[#FFD700] border-[#FFF3A0] text-[#121824] hover:bg-[#ffe13d] cursor-pointer"
                                >
                                  <Play className="w-3.5 h-3.5 fill-current" /> Resume ({midRaceRemainingKm} km)
                                </button>
                              ) : isActiveTourEvent && !career.retired ? (
                                <button
                                  type="button"
                                  data-testid={`career-calendar-resume-${item.eventId}`}
                                  onClick={() => {
                                    soundManager.playClick();
                                    onResumeCareerStageRace?.();
                                  }}
                                  className="px-3 py-1.5 border-2 text-xs font-outfit font-bold flex items-center gap-1.5 bg-[#FFD700] border-[#FFF3A0] text-[#121824] hover:bg-[#ffe13d] cursor-pointer"
                                >
                                  <Play className="w-3.5 h-3.5 fill-current" /> Resume Stage {tourStageNum}
                                  {isTourMidStage ? ` (${tourMidStageRemainingKm} km)` : ''}
                                </button>
                              ) : (
                                <>
                                  {item.nominated && item.inviteEligible && !career.retired && (
                                    <button
                                      type="button"
                                      disabled={!isNext || hasInProgressLock}
                                      onClick={() => {
                                        soundManager.playClick();
                                        onLaunchCareerRace(item);
                                      }}
                                      className={`px-3 py-1.5 border-2 text-xs font-outfit font-bold flex items-center gap-1.5 ${
                                        isNext && !hasInProgressLock
                                          ? 'bg-[#FFD700] border-[#FFF3A0] text-[#121824] hover:bg-[#ffe13d] cursor-pointer'
                                          : 'bg-[#121824] border-[#2C3B59] text-slate-500 cursor-not-allowed'
                                      }`}
                                    >
                                      <Play className="w-3.5 h-3.5 fill-current" /> Enter Race
                                    </button>
                                  )}
                                  {!item.nominated && item.status === 'upcoming' && !career.retired && (
                                    <button
                                      type="button"
                                      disabled={hasInProgressLock}
                                      onClick={() => handleLobbyEnter(item)}
                                      className="px-2.5 py-1.5 bg-[#00E5FF]/15 hover:bg-[#00E5FF]/30 border border-[#00E5FF]/80 text-[#00E5FF] font-outfit text-xs font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                                    >
                                      Lobby DS
                                    </button>
                                  )}
                                  {isNext && !career.retired && (
                                    <button
                                      type="button"
                                      disabled={hasInProgressLock}
                                      onClick={() => {
                                        soundManager.playClick();
                                        setSkipPreviewId(skipPreviewId === item.eventId ? null : item.eventId);
                                      }}
                                      className="px-2.5 py-1.5 bg-[#121824] hover:bg-[#243049] border border-[#2C3B59] text-slate-300 font-outfit text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                                    >
                                      <SkipForward className="w-3 h-3" /> Skip / Rest
                                    </button>
                                  )}
                                  {activeSwapOptions.length > 0 && !career.retired && (
                                    <button
                                      type="button"
                                      data-testid={`career-swap-btn-${item.eventId}`}
                                      disabled={isSwapLocked}
                                      title={
                                        isSwapLocked
                                          ? 'Disabled while a race is in progress'
                                          : `Swap with ${activeSwapOptions.length} compatible ${activeSwapOptions.length === 1 ? 'option' : 'options'}`
                                      }
                                      onClick={() => {
                                        soundManager.playClick();
                                        setOpenSwapTarget(
                                          isActiveSwapOpen ? null : { itemEventId: item.eventId }
                                        );
                                      }}
                                      className={`px-2 py-1.5 border font-outfit text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                                        isActiveSwapOpen
                                          ? 'bg-[#00E5FF]/20 border-[#00E5FF] text-[#00E5FF]'
                                          : 'bg-[#121824] hover:bg-[#243049] border-[#2C3B59] text-slate-300'
                                      }`}
                                    >
                                      <ArrowLeftRight className="w-3 h-3" /> Swap
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                          </div>

                          {isActiveSwapOpen && activeSwapOptions.length > 0 && (
                            <div
                              data-testid={`career-swap-drawer-${item.eventId}`}
                              className="p-2 bg-[#121824] border border-[#00E5FF]/70 space-y-1.5 text-xs"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-mono text-[10px] uppercase tracking-wider text-[#00E5FF]">
                                  Swap Course · {activeSwapOptions.length} Compatible {activeSwapOptions.length === 1 ? 'Option' : 'Options'}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setOpenSwapTarget(null)}
                                  className="text-slate-400 hover:text-white cursor-pointer"
                                  aria-label="Close swap picker"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                              <div className="space-y-1 max-h-48 overflow-y-auto">
                                {activeSwapOptions.map((opt) => {
                                  const optMeta = getUciCategoryMeta(opt.uciCategory, {
                                    isStageRace: opt.kind === 'tour',
                                    division: career.division,
                                  });
                                  return (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      data-testid={`career-swap-option-${opt.id}`}
                                      onClick={() => handleApplySlotSwap(item, opt)}
                                      className="w-full px-2.5 py-1.5 bg-[#1A2234] hover:bg-[#243049] border border-[#2C3B59] hover:border-[#00E5FF]/70 flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer transition-colors"
                                    >
                                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                        <span className="font-mono text-[9.5px] font-bold text-slate-300">
                                          {optMeta.uciCode}
                                        </span>
                                        <span className="font-outfit text-xs font-semibold text-white truncate">
                                          {formatRaceDisplayName(opt.name)}
                                        </span>
                                        {opt.isBestFit && (
                                          <span className="px-1 py-0.5 bg-[#FFD700]/15 border border-[#FFD700]/50 font-mono text-[9px] font-bold uppercase text-[#FFD700]">
                                            Best Fit
                                          </span>
                                        )}
                                      </div>
                                      <div className="flex items-center gap-2 font-mono text-[10px] text-slate-400 tabular-nums shrink-0">
                                        <span>{opt.terrainLabel}</span>
                                        <span>
                                          {opt.kind === 'tour'
                                            ? `${opt.stageCount} stg`
                                            : opt.distanceKm
                                              ? `${opt.distanceKm} km`
                                              : '1 d'}
                                        </span>
                                        <span className="text-[#00E5FF] font-bold">
                                          Fit {Math.round(opt.courseFit)}
                                        </span>
                                      </div>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {skipPreview && (
                            <div className="p-2 bg-[#121824] border border-amber-400/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="text-slate-200">
                                {skipPreview.reason} Fatigue{' '}
                                <b className="font-mono text-emerald-300 tabular-nums">{skipPreview.fatigueDelta}</b> · DS Trust{' '}
                                <b className={`font-mono tabular-nums ${(skipPreview.dsTrustDelta ?? 0) < 0 ? 'text-red-300' : 'text-emerald-300'}`}>
                                  {skipPreview.dsTrustDelta}
                                </b>
                              </span>
                              <div className="flex gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleConfirmSkip(item)}
                                  className="px-2.5 py-1 bg-amber-500 text-[#121824] font-outfit font-bold text-[11px] cursor-pointer"
                                >
                                  Confirm Skip &amp; Fast-Sim
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setSkipPreviewId(null)}
                                  className="px-2 py-1 bg-[#1A2234] border border-[#2C3B59] text-slate-300 font-outfit text-[11px] cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          )}

                          {lobbyFeedback && (
                            <div
                              className={`px-2 py-1 border text-[11px] ${
                                lobbyFeedback.approved
                                  ? 'bg-emerald-500/15 border-emerald-400/70 text-emerald-200'
                                  : 'bg-red-500/15 border-red-400/70 text-red-200'
                              }`}
                            >
                              {lobbyFeedback.text}
                            </div>
                          )}

                          {item.parallelEvents && item.parallelEvents.length > 0 && (
                            <div className="pt-1.5 border-t border-[#2C3B59]/55 space-y-1">
                              {item.parallelEvents.map((par) => {
                                const parMeta = getUciCategoryMeta(par.uciCategory, {
                                  isStageRace: par.stageCount >= 2,
                                  division: career.division,
                                });
                                const currentTier = uciCategoryToTier(
                                  resolveUciRaceCategory({
                                    uciCategory: item.uciCategory,
                                    tier: item.tier,
                                    name: item.eventName,
                                    stageCount: item.stageCount,
                                  })
                                );
                                const isMovingUp = par.tier < currentTier;
                                const parTierText =
                                  parMeta.category === 'worldtour'
                                    ? 'text-[#FFD700]'
                                    : parMeta.category === 'proseries'
                                      ? 'text-[#C4B5FD]'
                                      : parMeta.category === 'class1'
                                        ? 'text-emerald-300'
                                        : 'text-slate-400';
                                const parSwapOptions =
                                  item.status === 'upcoming' && par.status === 'upcoming' && !career.retired
                                    ? getCareerSlotSwapOptions({
                                        schedule: career.schedule,
                                        itemEventId: item.eventId,
                                        targetParallelEventId: par.eventId,
                                        division: tourDiv,
                                        playerDef: playerDefForFit,
                                        savedRoutes,
                                        savedCustomTours,
                                      })
                                    : [];
                                const isParSwapOpen =
                                  openSwapTarget?.itemEventId === item.eventId &&
                                  openSwapTarget.parallelEventId === par.eventId;
                                return (
                                  <div
                                    key={par.eventId}
                                    data-testid={`career-parallel-card-${par.eventId}`}
                                    className="space-y-1"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                        <span className="font-mono text-[9.5px] uppercase tracking-wider text-slate-500">
                                          Concurrent
                                        </span>
                                        <span className="text-slate-600" aria-hidden="true">·</span>
                                        <span className={`font-mono text-[10px] font-bold whitespace-nowrap ${parTierText}`}>
                                          {parMeta.uciCode}
                                        </span>
                                        <span className="font-outfit font-medium text-slate-300 truncate">
                                          {formatRaceDisplayName(par.eventName)}
                                        </span>
                                        <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                                          ({par.stageCount} {par.stageCount === 1 ? 'd' : 'stg'})
                                        </span>
                                      </div>
                                      {par.status === 'fast-simmed' ? (
                                        <span className="font-mono text-[10px] text-emerald-300/90 shrink-0">
                                          {par.winnerName
                                            ? `Won: ${formatShortRiderName(par.winnerName)}${par.winnerTeam ? ` · ${par.winnerTeam}` : ''}`
                                            : 'Fast-simmed'}
                                        </span>
                                      ) : item.status === 'upcoming' && !career.retired ? (
                                        <div className="flex items-center gap-2 shrink-0">
                                          {parSwapOptions.length > 0 && (
                                            <button
                                              type="button"
                                              data-testid={`career-swap-btn-${par.eventId}`}
                                              disabled={isSwapLocked}
                                              title={
                                                isSwapLocked
                                                  ? 'Disabled while a race is in progress'
                                                  : `Swap with ${parSwapOptions.length} compatible ${parSwapOptions.length === 1 ? 'option' : 'options'}`
                                              }
                                              onClick={() => {
                                                soundManager.playClick();
                                                setOpenSwapTarget(
                                                  isParSwapOpen
                                                    ? null
                                                    : { itemEventId: item.eventId, parallelEventId: par.eventId }
                                                );
                                              }}
                                              className={`px-1.5 py-0.5 text-[10px] font-outfit font-semibold inline-flex items-center gap-1 border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors ${
                                                isParSwapOpen
                                                  ? 'bg-[#00E5FF]/20 border-[#00E5FF] text-[#00E5FF]'
                                                  : 'bg-[#121824] border-[#2C3B59] text-slate-300 hover:border-[#00E5FF]/60'
                                              }`}
                                            >
                                              <ArrowLeftRight className="w-2.5 h-2.5" /> Swap
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            data-testid={`career-switch-track-${par.eventId}`}
                                            disabled={hasInProgressLock}
                                            onClick={() => handleSwitchTrack(item, par.eventId)}
                                            className={`px-2 py-0.5 text-[10px] font-outfit font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap transition-colors ${
                                              isMovingUp
                                                ? 'text-[#00E5FF] hover:text-white underline underline-offset-2'
                                                : 'text-emerald-300 hover:text-emerald-100 underline underline-offset-2'
                                            }`}
                                          >
                                            {isMovingUp ? 'Lobby Switch Track ↑' : 'Drop to Tune-Up ↓'}
                                          </button>
                                        </div>
                                      ) : null}
                                    </div>
                                    {isParSwapOpen && parSwapOptions.length > 0 && (
                                      <div
                                        data-testid={`career-swap-drawer-${par.eventId}`}
                                        className="p-2 bg-[#121824] border border-[#00E5FF]/60 space-y-1.5 text-xs"
                                      >
                                        <div className="flex items-center justify-between gap-2">
                                          <span className="font-mono text-[9.5px] uppercase tracking-wider text-[#00E5FF]">
                                            Swap Concurrent · {parSwapOptions.length} {parSwapOptions.length === 1 ? 'Option' : 'Options'}
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() => setOpenSwapTarget(null)}
                                            className="text-slate-400 hover:text-white cursor-pointer"
                                            aria-label="Close swap picker"
                                          >
                                            <X className="w-3.5 h-3.5" />
                                          </button>
                                        </div>
                                        <div className="space-y-1 max-h-40 overflow-y-auto">
                                          {parSwapOptions.map((opt) => {
                                            const optMeta = getUciCategoryMeta(opt.uciCategory, {
                                              isStageRace: opt.kind === 'tour',
                                              division: career.division,
                                            });
                                            return (
                                              <button
                                                key={opt.id}
                                                type="button"
                                                data-testid={`career-swap-option-${opt.id}`}
                                                onClick={() => handleApplySlotSwap(item, opt, par.eventId)}
                                                className="w-full px-2 py-1 bg-[#1A2234] hover:bg-[#243049] border border-[#2C3B59] hover:border-[#00E5FF]/70 flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer transition-colors"
                                              >
                                                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                                  <span className="font-mono text-[9.5px] font-bold text-slate-300">
                                                    {optMeta.uciCode}
                                                  </span>
                                                  <span className="font-outfit text-[11px] font-semibold text-white truncate">
                                                    {formatRaceDisplayName(opt.name)}
                                                  </span>
                                                  {opt.isBestFit && (
                                                    <span className="px-1 py-0.5 bg-[#FFD700]/15 border border-[#FFD700]/50 font-mono text-[9px] font-bold uppercase text-[#FFD700]">
                                                      Best Fit
                                                    </span>
                                                  )}
                                                </div>
                                                <div className="flex items-center gap-2 font-mono text-[10px] text-slate-400 tabular-nums shrink-0">
                                                  <span>{opt.terrainLabel}</span>
                                                  <span>
                                                    {opt.kind === 'tour'
                                                      ? `${opt.stageCount} stg`
                                                      : opt.distanceKm
                                                        ? `${opt.distanceKm} km`
                                                        : '1 d'}
                                                  </span>
                                                  <span className="text-[#00E5FF] font-bold">
                                                    Fit {Math.round(opt.courseFit)}
                                                  </span>
                                                </div>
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
                      );
                    })}
                  </div>
                )}

                {calendarFilter === 'upcoming' && completedItems.length > (lastCompletedEventId ? 1 : 0) && (
                  <button
                    type="button"
                    onClick={() => {
                      soundManager.playClick();
                      setCalendarFilter('completed');
                    }}
                    className="w-full py-1.5 text-[11px] font-outfit text-slate-400 hover:text-[#00E5FF] bg-[#121824]/50 border border-dashed border-[#2C3B59] hover:border-[#00E5FF]/50 cursor-pointer transition-colors"
                  >
                    View all {completedItems.length} completed &amp; fast-simmed events →
                  </button>
                )}
              </div>
            );
          })()}

          {/* TAB 3: TEAM TRAINING & Z2 LAB */}
          {activeTab === 'training' && (() => {
            const isTrustCapped = currentBlockUsed >= 2;
            const blockReturnShort =
              currentBlockUsed < 2
                ? '100% XP · +Trust'
                : currentBlockUsed < 4
                  ? '50% XP · Trust Capped'
                  : '20% XP · Trust Capped';
            const blockBadgeCls =
              currentBlockUsed < 2
                ? 'bg-emerald-500/15 border-emerald-400/60 text-emerald-300'
                : currentBlockUsed < 4
                  ? 'bg-amber-500/15 border-amber-400/60 text-amber-300'
                  : 'bg-rose-500/15 border-rose-400/60 text-rose-300';
            const pauseNoticeText = activeMidRace
              ? `Saved ${formatRaceDisplayName(activeMidRace.eventName)} (${midRaceRemainingKm} km left) is paused and frozen — training rides stay unlocked and cannot be saved mid-ride; XP, Trust & fatigue apply immediately.`
              : isTourMidStage && activeTour
                ? `Active stage race (${formatRaceDisplayName(activeTour.eventName)} · Stage ${tourCurrentStageIdx + 1}, ${tourMidStageRemainingKm} km left) is paused and frozen — training rides stay unlocked and cannot be saved mid-ride; XP, Trust & fatigue apply immediately.`
                : activeTour
                  ? `Active stage race (${formatRaceDisplayName(activeTour.eventName)}) is paused between stages — training rides stay unlocked and cannot be saved mid-ride; XP, Trust & fatigue apply immediately.`
                  : '';

            const defaultZ2Route = resolveEventReconRoute(nextUpcomingEvent);
            const isZ2Overridden = Boolean(
              z2CourseOverride &&
                nextUpcomingEvent &&
                z2CourseOverride.eventId === nextUpcomingEvent.eventId
            );
            const activeZ2Route = isZ2Overridden ? z2CourseOverride!.route : defaultZ2Route;
            const reconRouteDisplay = formatRaceDisplayName(
              nextUpcomingEvent?.eventName ?? 'Next Event'
            );

            const defaultShootoutRoute =
              resolveEventReconRoute(nextUpcomingEvent) ??
              SHIPPED_COURSE_ROUTES[0] ??
              savedRoutes[0] ??
              null;
            const activeShootoutRoute = shootoutCourseOverride ?? defaultShootoutRoute;
            const fullSquad = liveRoster.filter((r) => r.team === career.currentTeam);
            const shootoutEval = activeShootoutRoute
              ? evaluateShootoutPredictions({
                  squad: fullSquad,
                  playerRiderId: career.playerRiderId,
                  playerFatigue: career.playerFatigue,
                  route: activeShootoutRoute,
                  division: tourDiv,
                })
              : null;
            const playerPred =
              shootoutEval?.predictions.find((p) => p.isPlayer) ?? null;
            const shootoutBlockMult = getShootoutBlockMultiplier(currentBlockUsed);
            const projectedMeetXp = shootoutEval
              ? Math.round(shootoutEval.baseXp * shootoutBlockMult)
              : 0;
            const canLaunchShootout = Boolean(
              activeShootoutRoute && !career.retired && fullSquad.length >= 2
            );

            const intervalsStatusLabel = intervalsStatus?.connected
              ? 'Connected'
              : intervalsStatus?.available
                ? 'Not Connected · .ZWO/.MRC/.ERG Ready'
                : 'Local .ZWO/.MRC/.ERG';
            const intervalsDotCls = intervalsStatus?.connected
              ? 'bg-emerald-400'
              : intervalsStatus?.available
                ? 'bg-slate-400'
                : 'bg-amber-400';

            return (
              <div className="space-y-3">
                {/* Compact Current Block Control Strip */}
                <div className="px-3 py-2.5 bg-[#1A2234] border border-[#00E5FF]/55 flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                      <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#00E5FF]">
                        Current Block
                      </span>
                      {/* Diminishing-returns session pips (6 sessions view) */}
                      <div
                        className="flex items-center gap-1"
                        title={`${currentBlockUsed} session${currentBlockUsed === 1 ? '' : 's'} used in this block (resets after each race). ${dimReturnLabel}`}
                        aria-label={`${currentBlockUsed} sessions used in current block`}
                      >
                        {[0, 1, 2, 3, 4, 5].map((idx) => {
                          const filled = idx < currentBlockUsed;
                          const colorCls = !filled
                            ? 'bg-[#121824] border-[#2C3B59]'
                            : idx < 2
                              ? 'bg-emerald-400 border-emerald-200'
                              : idx < 4
                                ? 'bg-amber-400 border-amber-200'
                                : 'bg-rose-400 border-rose-200';
                          return (
                            <span
                              key={idx}
                              className={`w-2.5 h-2.5 border ${colorCls}`}
                              aria-hidden="true"
                            />
                          );
                        })}
                        <span className="font-mono text-[10px] text-slate-400 tabular-nums ml-1">
                          {currentBlockUsed}
                        </span>
                      </div>
                      <span
                        className={`px-1.5 py-0.5 border font-mono text-[10px] font-bold whitespace-nowrap ${blockBadgeCls}`}
                      >
                        {blockReturnShort}
                      </span>
                      {hasInProgressLock && !career.retired && (
                        <button
                          type="button"
                          onClick={() => {
                            soundManager.playClick();
                            setShowBlockLockInfo((v) => !v);
                          }}
                          title={pauseNoticeText}
                          aria-label="Paused race training note"
                          aria-expanded={showBlockLockInfo}
                          className="inline-flex items-center gap-1 text-[10px] font-mono text-amber-300/90 hover:text-amber-200 cursor-pointer"
                        >
                          <Info className="w-3.5 h-3.5" />
                          <span className="hidden xl:inline">Race paused</span>
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      {/* Segmented duration selector */}
                      <div
                        role="group"
                        aria-label="Training duration"
                        className="inline-flex items-center bg-[#121824] border border-[#2C3B59] p-0.5"
                      >
                        {[20, 30, 45, 60].map((min) => (
                          <button
                            key={min}
                            type="button"
                            onClick={() => {
                              soundManager.playClick();
                              setTrainingDurationMin(min);
                            }}
                            className={`px-2.5 py-1 font-mono text-[11px] font-bold cursor-pointer transition-colors ${
                              trainingDurationMin === min
                                ? 'bg-[#00E5FF] text-[#121824]'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            {min}m
                          </button>
                        ))}
                      </div>

                      {/* Companion toggle with muted +Trust when capped */}
                      <label
                        className="flex items-center gap-1.5 text-xs font-outfit text-slate-200 cursor-pointer select-none"
                        title={
                          isTrustCapped
                            ? 'Trust gains are capped for this race block (resets after next race). Companion ride still works.'
                            : `Ride with ${squadLeaderName} to earn bonus Team Chemistry Trust`
                        }
                      >
                        <input
                          type="checkbox"
                          checked={rideWithLeader}
                          onChange={(e) => setRideWithLeader(e.target.checked)}
                          className="accent-[#00E5FF]"
                        />
                        <Users className={`w-3.5 h-3.5 ${isTrustCapped ? 'text-slate-500' : 'text-[#FFD700]'}`} />
                        <span className="truncate max-w-[160px]">
                          Ride w/ <span className="font-semibold text-white">{formatShortRiderName(squadLeaderName)}</span>
                        </span>
                        <span
                          className={`font-mono text-[10px] font-bold px-1 py-0.5 border whitespace-nowrap ${
                            isTrustCapped
                              ? 'bg-[#121824] border-[#2C3B59] text-slate-500 line-through'
                              : 'bg-[#FFD700]/10 border-[#FFD700]/50 text-[#FFD700]'
                          }`}
                        >
                          +Trust
                        </span>
                      </label>
                    </div>
                  </div>

                  {hasInProgressLock && !career.retired && showBlockLockInfo && (
                    <div
                      data-testid="career-training-saved-race-notice"
                      className="pt-1.5 border-t border-[#2C3B59]/70 text-[11px] font-outfit text-amber-200/90"
                    >
                      {pauseNoticeText}
                    </div>
                  )}
                </div>

                {/* Balanced 2x2 Primary Workout Grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-stretch">
                  {/* Card 1: Z2 Base */}
                  <div className="h-full p-3.5 bg-[#1A2234] border-2 border-emerald-400/65 flex flex-col justify-between gap-2.5">
                    <div className="space-y-2">
                      <div>
                        <div className="font-outfit text-sm font-bold text-emerald-300">
                          Team Z2 Base / Coffee Ride
                        </div>
                        <div className="flex flex-wrap items-center gap-1 mt-1 font-mono text-[9.5px] font-bold">
                          <span className="px-1.5 py-0.5 bg-emerald-500/15 border border-emerald-400/50 text-emerald-200">
                            +CP XP
                          </span>
                          <span className="px-1.5 py-0.5 bg-cyan-500/15 border border-cyan-400/40 text-cyan-200">
                            Fatigue Recovery
                          </span>
                          <span
                            className={`px-1.5 py-0.5 border ${
                              isTrustCapped
                                ? 'bg-[#121824] border-[#2C3B59] text-slate-500 line-through'
                                : 'bg-[#FFD700]/15 border-[#FFD700]/50 text-[#FFD700]'
                            }`}
                          >
                            +Trust
                          </span>
                        </div>
                        <p className="text-xs font-outfit text-slate-300 mt-1.5 truncate">
                          Steady 55–75% CP endurance ride that recovers fatigue when disciplined.
                        </p>
                      </div>

                      <div
                        data-testid="career-z2-course-row"
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 bg-[#121824] border border-emerald-400/35"
                      >
                        <div className="min-w-0 leading-tight">
                          <span className="text-slate-400 block text-[9.5px] uppercase font-mono">
                            {isZ2Overridden ? 'Custom Course' : 'Next Race Course'}
                          </span>
                          <span className="font-outfit text-xs font-semibold text-slate-100 truncate block">
                            {activeZ2Route?.name
                              ? formatRaceDisplayName(activeZ2Route.name)
                              : nextUpcomingEvent
                                ? formatRaceDisplayName(nextUpcomingEvent.eventName)
                                : 'No upcoming event'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {isZ2Overridden && onResetZ2CourseOverride && (
                            <button
                              type="button"
                              data-testid="career-z2-reset-course-btn"
                              onClick={() => {
                                soundManager.playClick();
                                onResetZ2CourseOverride();
                              }}
                              className="px-1.5 py-1 text-[10px] font-mono font-bold bg-[#1A2234] hover:bg-[#243049] border border-[#2C3B59] text-slate-300 cursor-pointer whitespace-nowrap"
                              title="Reset back to next scheduled race course"
                            >
                              Reset
                            </button>
                          )}
                          {onOpenZ2CoursePicker && (
                            <button
                              type="button"
                              data-testid="career-z2-change-course-btn"
                              disabled={!nextUpcomingEvent || career.retired}
                              onClick={() => {
                                soundManager.playClick();
                                if (nextUpcomingEvent) {
                                  onOpenZ2CoursePicker(activeZ2Route, nextUpcomingEvent.eventId);
                                }
                              }}
                              className="px-2 py-1 text-[10px] font-mono font-bold bg-[#243049] hover:bg-[#2F3E5E] border border-[#3A4D73] text-[#00E5FF] cursor-pointer whitespace-nowrap disabled:opacity-50"
                            >
                              Change Course
                            </button>
                          )}
                        </div>
                      </div>

                      <label
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 bg-[#121824] border border-emerald-400/35 cursor-pointer"
                        title="Free-flowing race pack — no locked lanes; bots modulate speed to your 5s power to keep you in Z2"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            data-testid="career-z2-bot-erg-toggle"
                            checked={botErgEnabled}
                            onChange={(e) => {
                              soundManager.playClick();
                              setBotErgEnabled(e.target.checked);
                            }}
                            className="accent-emerald-400"
                          />
                          <span className="font-outfit text-xs font-semibold text-emerald-200 truncate">
                            Bot ERG Pacing
                          </span>
                        </span>
                        <span className="font-mono text-[9.5px] text-slate-400 shrink-0">
                          5s power pack sync
                        </span>
                      </label>
                    </div>

                    <button
                      type="button"
                      disabled={!nextUpcomingEvent || career.retired}
                      onClick={() => {
                        soundManager.playClick();
                        onLaunchCareerTraining({
                          type: 'z2_group',
                          durationMinutes: trainingDurationMin,
                          rodeWithTeamLeader: rideWithLeader,
                          targetEventId: nextUpcomingEvent?.eventId ?? '',
                          reconRoute: activeZ2Route ?? undefined,
                          botErgEnabled,
                        });
                      }}
                      className="w-full py-2 bg-emerald-400 hover:bg-emerald-300 text-[#121824] font-outfit text-xs font-bold cursor-pointer disabled:opacity-50 transition-colors"
                    >
                      Launch Z2 Ride ({trainingDurationMin}m) →
                    </button>
                  </div>

                  {/* Card 2: Team Chaingang */}
                  <div className="h-full p-3.5 bg-[#1A2234] border-2 border-[#00E5FF]/65 flex flex-col justify-between gap-2.5">
                    <div className="space-y-2">
                      <div>
                        <div className="font-outfit text-sm font-bold text-[#00E5FF]">
                          Team Chaingang
                        </div>
                        <div className="flex flex-wrap items-center gap-1 mt-1 font-mono text-[9.5px] font-bold">
                          <span className="px-1.5 py-0.5 bg-[#00E5FF]/15 border border-[#00E5FF]/50 text-[#7DF9FF]">
                            +W&apos; &amp; Flex XP
                          </span>
                          <span className="px-1.5 py-0.5 bg-[#A855F7]/15 border border-[#D8B4FE]/40 text-[#E9D5FF]">
                            Rotation Objectives
                          </span>
                        </div>
                        <p className="text-xs font-outfit text-slate-300 mt-1.5 truncate">
                          High-tempo rotating paceline with Through-and-Off teamwork drills.
                        </p>
                      </div>

                      <div className="px-2.5 py-2 bg-[#121824] border border-[#00E5FF]/30 grid grid-cols-2 gap-2 text-[11px]">
                        <div>
                          <span className="font-mono text-[9.5px] uppercase text-slate-400 block">
                            Format
                          </span>
                          <span className="font-outfit font-semibold text-slate-100">
                            Rotating Double-File
                          </span>
                        </div>
                        <div>
                          <span className="font-mono text-[9.5px] uppercase text-slate-400 block">
                            Focus
                          </span>
                          <span className="font-outfit font-semibold text-slate-100">
                            Smooth Pulls &amp; Draft
                          </span>
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={!nextUpcomingEvent || career.retired}
                      onClick={() => {
                        soundManager.playClick();
                        onLaunchCareerTraining({
                          type: 'chaingang',
                          durationMinutes: trainingDurationMin,
                          rodeWithTeamLeader: rideWithLeader,
                          targetEventId: nextUpcomingEvent?.eventId ?? '',
                        });
                      }}
                      className="w-full py-2 bg-[#00E5FF] hover:bg-[#33ecff] text-[#121824] font-outfit text-xs font-bold cursor-pointer disabled:opacity-50 transition-colors"
                    >
                      Launch Chaingang ({trainingDurationMin}m) →
                    </button>
                  </div>

                  {/* Card 3: Structured Workout */}
                  <div className="h-full p-3.5 bg-[#1A2234] border-2 border-orange-400/65 flex flex-col justify-between gap-2.5">
                    <div className="space-y-2">
                      <div>
                        <div className="font-outfit text-sm font-bold text-orange-300">
                          Structured Workout
                        </div>
                        <div className="flex flex-wrap items-center gap-1 mt-1 font-mono text-[9.5px] font-bold">
                          <span className="px-1.5 py-0.5 bg-orange-500/15 border border-orange-400/50 text-orange-200">
                            {workoutType === 'intervals_threshold'
                              ? '+High CP XP'
                              : workoutType === 'intervals_vo2'
                                ? "+High W' XP"
                                : '+Sprint XP'}
                          </span>
                          <span className="px-1.5 py-0.5 bg-[#00E5FF]/15 border border-[#00E5FF]/40 text-[#7DF9FF]">
                            Companion Escort
                          </span>
                        </div>
                        <p className="text-xs font-outfit text-slate-300 mt-1.5 truncate">
                          Targeted ERG intervals pushing deep specific XP into one energy system.
                        </p>
                      </div>

                      <div
                        role="group"
                        aria-label="Workout focus"
                        className="grid grid-cols-3 gap-1 bg-[#121824] border border-orange-400/35 p-1"
                      >
                        {([
                          { id: 'intervals_threshold', label: 'Threshold (CP)' },
                          { id: 'intervals_vo2', label: "VO2 (W')" },
                          { id: 'intervals_sprint', label: 'Sprint' },
                        ] as const).map((w) => (
                          <button
                            key={w.id}
                            type="button"
                            onClick={() => {
                              soundManager.playClick();
                              setWorkoutType(w.id);
                            }}
                            className={`py-1.5 px-1 font-mono text-[10px] font-bold cursor-pointer transition-colors whitespace-nowrap ${
                              workoutType === w.id
                                ? 'bg-orange-400 text-[#121824]'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            {w.label}
                          </button>
                        ))}
                      </div>

                      <div className="px-2.5 py-1.5 bg-[#121824] border border-[#00E5FF]/30 text-[11px] font-outfit text-slate-300">
                        <span className="text-[#7DF9FF] font-semibold">Escort active:</span> teammates match your ERG pace without forcing pulls.
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={!nextUpcomingEvent || career.retired}
                      onClick={() => {
                        soundManager.playClick();
                        onLaunchCareerTraining({
                          type: workoutType,
                          durationMinutes: trainingDurationMin,
                          rodeWithTeamLeader: false,
                          targetEventId: nextUpcomingEvent?.eventId ?? '',
                        });
                      }}
                      className="w-full py-2 bg-orange-400 hover:bg-orange-300 text-[#121824] font-outfit text-xs font-bold cursor-pointer disabled:opacity-50 transition-colors"
                    >
                      Launch Workout ({trainingDurationMin}m) →
                    </button>
                  </div>

                  {/* Card 4: Course Recon Ride */}
                  <div className="h-full p-3.5 bg-[#1A2234] border-2 border-[#FFD700]/70 flex flex-col justify-between gap-2.5">
                    <div className="space-y-2">
                      <div>
                        <div className="font-outfit text-sm font-bold text-[#FFD700]">
                          Course Recon Ride
                        </div>
                        <div className="flex flex-wrap items-center gap-1 mt-1 font-mono text-[9.5px] font-bold">
                          <span className="px-1.5 py-0.5 bg-[#FFD700]/15 border border-[#FFD700]/55 text-[#FFD700]">
                            -0.002 m² CdA
                          </span>
                          <span className="px-1.5 py-0.5 bg-emerald-500/15 border border-emerald-400/50 text-emerald-200">
                            0 Fatigue
                          </span>
                          <span className="px-1.5 py-0.5 bg-[#121824] border border-[#2C3B59] text-slate-300">
                            Bot ERG Only
                          </span>
                        </div>
                        <p className="text-xs font-outfit text-slate-300 mt-1.5 truncate">
                          Preview <span className="font-semibold text-white">{reconRouteDisplay}</span> with your full race squad.
                        </p>
                      </div>

                      <div className="px-2.5 py-2 bg-[#121824] border border-[#FFD700]/35 space-y-1.5">
                        <ReconZoneProfileBar />
                        <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#2C3B59]/70 font-mono text-[10px] tabular-nums">
                          <span className="text-[#FFD700] font-bold">
                            15m ≥75% in-zone → -0.002 m² CdA
                          </span>
                          <span className="text-slate-400 shrink-0">Full course</span>
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={!nextUpcomingEvent || career.retired}
                      onClick={() => {
                        soundManager.playClick();
                        const resolvedRecon = resolveEventReconRoute(nextUpcomingEvent);
                        onLaunchCareerTraining({
                          type: 'recon',
                          durationMinutes: 0,
                          rodeWithTeamLeader: rideWithLeader,
                          targetEventId: nextUpcomingEvent?.eventId ?? '',
                          reconRoute: resolvedRecon ?? undefined,
                          grantReconBuff: Boolean(resolvedRecon),
                          botErgEnabled: true,
                        });
                      }}
                      className="w-full py-2 bg-[#FFD700] hover:bg-[#ffe13d] text-[#121824] font-outfit text-xs font-bold cursor-pointer disabled:opacity-50 transition-colors"
                    >
                      Launch Recon →
                    </button>
                  </div>
                </div>

                {/* Slim Expandable Extra: Team Shootout */}
                <div
                  data-testid="career-team-shootout-card"
                  className="bg-[#1A2234] border border-rose-400/60"
                >
                  <button
                    type="button"
                    data-testid="career-shootout-expand-btn"
                    aria-expanded={showShootoutExpanded}
                    onClick={() => {
                      soundManager.playClick();
                      setShowShootoutExpanded((v) => !v);
                    }}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left cursor-pointer hover:bg-[#202A40] transition-colors"
                  >
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 min-w-0">
                      <span className="font-outfit text-xs font-bold text-rose-300 flex items-center gap-1.5 shrink-0">
                        <Flag className="w-3.5 h-3.5" />
                        Team Shootout
                      </span>
                      <span className="text-slate-600 hidden sm:inline" aria-hidden="true">·</span>
                      <span className="font-outfit text-xs text-slate-300 truncate max-w-[220px]">
                        {activeShootoutRoute?.name ? formatRaceDisplayName(activeShootoutRoute.name) : 'Select a course'}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400 tabular-nums whitespace-nowrap hidden md:inline">
                        {fullSquad.length} riders · Bib <b className="text-rose-200">{playerPred?.bibLabel ?? '01'}</b> · Target #{playerPred?.predictedRank ?? 1} · {projectedMeetXp} XP
                      </span>
                    </div>
                    <span className="flex items-center gap-1.5 font-mono text-[10px] text-rose-200 shrink-0">
                      <span className="hidden sm:inline">{showShootoutExpanded ? 'Hide' : 'Expand'}</span>
                      {showShootoutExpanded ? (
                        <ChevronUp className="w-4 h-4" />
                      ) : (
                        <ChevronDown className="w-4 h-4" />
                      )}
                    </span>
                  </button>

                  {showShootoutExpanded && (
                    <div className="px-3.5 pb-3.5 pt-2.5 border-t border-rose-400/25 flex flex-col gap-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
                        <span>
                          Every-man-for-himself scratch race against all {teammates.length} teammates. No tactics, no saving, zero fatigue.
                        </span>
                        <span className="font-mono text-[10px] text-slate-300 tabular-nums whitespace-nowrap">
                          {fullSquad.length} riders · Bib <b className="text-rose-200">{playerPred?.bibLabel ?? '01'}</b> · Base <b className="text-white">{projectedMeetXp} XP</b>
                          {shootoutBlockMult < 1 && (
                            <span className="text-amber-300 ml-1">({shootoutBlockMult}× block)</span>
                          )}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 p-2 bg-[#121824] border border-rose-400/40">
                        <div className="min-w-0 text-[11px] leading-tight">
                          <span className="text-slate-400 block text-[10px] font-mono">
                            {shootoutCourseOverride ? 'Selected Course' : 'Course'} · {shootoutEval?.archetypeLabel ?? 'All-Round'}
                          </span>
                          <span className="font-outfit font-bold text-slate-100 truncate block">
                            {activeShootoutRoute?.name ? formatRaceDisplayName(activeShootoutRoute.name) : 'Select a course'}
                          </span>
                          {shootoutEval && (
                            <span className="text-[10px] text-slate-400 font-mono tabular-nums">
                              {shootoutEval.distanceKm.toFixed(1)} km · +{shootoutEval.ascentMeters} m · Target #{playerPred?.predictedRank ?? 1} / {shootoutEval.teamSize}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {shootoutEval && (
                            <button
                              type="button"
                              data-testid="career-shootout-toggle-predictions-btn"
                              onClick={() => {
                                soundManager.playClick();
                                setShowShootoutPredictions((v) => !v);
                              }}
                              className="px-2.5 py-1.5 text-[10px] font-mono font-bold bg-[#1A2234] hover:bg-[#243049] border border-[#2C3B59] text-slate-200 cursor-pointer flex items-center gap-1 whitespace-nowrap"
                            >
                              DS Order (01–{String(shootoutEval.teamSize).padStart(2, '0')})
                              {showShootoutPredictions ? (
                                <ChevronUp className="w-3 h-3" />
                              ) : (
                                <ChevronDown className="w-3 h-3" />
                              )}
                            </button>
                          )}
                          {onOpenShootoutCoursePicker && (
                            <button
                              type="button"
                              data-testid="career-shootout-choose-course-btn"
                              disabled={career.retired}
                              onClick={() => {
                                soundManager.playClick();
                                onOpenShootoutCoursePicker(activeShootoutRoute);
                              }}
                              className="px-2.5 py-1.5 text-[10px] font-mono font-bold bg-[#243049] hover:bg-[#2F3E5E] border border-[#3A4D73] text-rose-200 cursor-pointer whitespace-nowrap disabled:opacity-50"
                            >
                              Choose Course
                            </button>
                          )}
                        </div>
                      </div>

                      {showShootoutPredictions && shootoutEval && (
                        <div
                          data-testid="career-shootout-predictions-table"
                          className="max-h-52 overflow-y-auto border border-[#2C3B59] bg-[#121824] cp-scrollbar"
                        >
                          <table className="w-full text-[11px] font-mono">
                            <thead>
                              <tr className="text-slate-400 text-[10px] border-b border-[#2C3B59] text-left">
                                <th className="py-1.5 px-2.5">BIB</th>
                                <th className="py-1.5 px-2.5">RIDER</th>
                                <th className="py-1.5 px-2.5">TYPE</th>
                                <th className="py-1.5 px-2.5 text-right">FIT</th>
                              </tr>
                            </thead>
                            <tbody>
                              {shootoutEval.predictions.map((p) => (
                                <tr
                                  key={p.riderId}
                                  className={`border-b border-[#1E293B] last:border-b-0 ${
                                    p.isPlayer ? 'bg-rose-500/15 text-white font-bold' : 'text-slate-300'
                                  }`}
                                >
                                  <td className="py-1 px-2.5 tabular-nums text-rose-200 font-bold">
                                    {p.bibLabel}
                                  </td>
                                  <td className="py-1 px-2.5 font-outfit">
                                    {p.riderName}
                                    {p.isPlayer ? ' (You)' : ''}
                                  </td>
                                  <td className="py-1 px-2.5 text-[10px] text-slate-400">
                                    {p.phenotype}
                                  </td>
                                  <td className="py-1 px-2.5 text-right tabular-nums text-slate-200">
                                    {p.courseFitScore.toFixed(1)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
                        <span>
                          XP Range: <b className="text-rose-300">75%</b> last · <b className="text-white">100%</b> target · <b className="text-emerald-300">125%</b> win · DS Trust bonus for beating target
                        </span>
                        <button
                          type="button"
                          data-testid="career-shootout-launch-btn"
                          disabled={!canLaunchShootout}
                          onClick={() => {
                            if (!activeShootoutRoute) return;
                            soundManager.playClick();
                            onLaunchCareerTraining({
                              type: 'team_shootout',
                              durationMinutes: 0,
                              rodeWithTeamLeader: false,
                              targetEventId: nextUpcomingEvent?.eventId ?? '',
                              reconRoute: activeShootoutRoute,
                            });
                          }}
                          className="px-4 py-2 bg-rose-400 hover:bg-rose-300 text-[#121824] font-outfit text-xs font-bold cursor-pointer disabled:opacity-50 whitespace-nowrap"
                        >
                          Launch Shootout →
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Slim Expandable Extra: Intervals.icu Workouts & ERG Sync */}
                <div className="bg-[#1A2234] border border-[#00E5FF]/45">
                  <button
                    type="button"
                    data-testid="career-intervals-expand-btn"
                    aria-expanded={showIntervalsExpanded}
                    onClick={() => {
                      soundManager.playClick();
                      setShowIntervalsExpanded((v) => !v);
                    }}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left cursor-pointer hover:bg-[#202A40] transition-colors"
                  >
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 min-w-0">
                      <span className="font-outfit text-xs font-bold text-[#00E5FF] shrink-0">
                        Intervals.icu Workouts &amp; Local Import
                      </span>
                      <span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-slate-300">
                        <span className={`w-1.5 h-1.5 rounded-full ${intervalsDotCls}`} aria-hidden="true" />
                        {intervalsStatusLabel}
                      </span>
                    </div>
                    <span className="flex items-center gap-1.5 font-mono text-[10px] text-[#7DF9FF] shrink-0">
                      <span className="hidden sm:inline">{showIntervalsExpanded ? 'Hide' : 'Expand'}</span>
                      {showIntervalsExpanded ? (
                        <ChevronUp className="w-4 h-4" />
                      ) : (
                        <ChevronDown className="w-4 h-4" />
                      )}
                    </span>
                  </button>

                  {showIntervalsExpanded && (
                    <div className="border-t border-[#2C3B59]/70">
                      <CareerIntervalsWorkoutsPanel
                        intervalsStatus={intervalsStatus}
                        onConnectIntervals={onConnectIntervals}
                        referenceCpWatts={referenceCpWatts ?? career.playerStats.criticalPower}
                        nextEventName={nextUpcomingEvent?.eventName ?? 'Next Event'}
                        nextEventReconRoute={resolveEventReconRoute(nextUpcomingEvent) ?? undefined}
                        squadLeaderName={squadLeaderName}
                        disabled={!nextUpcomingEvent || career.retired}
                        onLaunchStructuredWorkout={({ workout, rideAsRecon, rodeWithTeamLeader }) => {
                          const resolvedRecon = rideAsRecon
                            ? resolveEventReconRoute(nextUpcomingEvent)
                            : null;
                          onLaunchCareerTraining({
                            type: workout.classifiedType,
                            durationMinutes: Math.max(5, Math.round(workout.totalDurationSec / 60)),
                            rodeWithTeamLeader,
                            targetEventId: nextUpcomingEvent?.eventId ?? '',
                            reconRoute: resolvedRecon ?? undefined,
                            structuredWorkout: workout,
                            grantReconBuff: Boolean(rideAsRecon && resolvedRecon),
                          });
                        }}
                      />
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* TAB 4: STANDINGS, WORLD NEWS & OFF-SEASON CONTRACTS */}
          {activeTab === 'standings' && (() => {
            const topRiderPts = Math.max(1, riderStandings[0]?.points ?? 0);
            const topTeamPts = Math.max(1, teamStandings[0]?.points ?? 0);
            const playerRiderIdx = riderStandings.findIndex((r) => r.riderId === career.playerRiderId);
            const playerRiderStanding = playerRiderIdx >= 0 ? riderStandings[playerRiderIdx] : null;
            const showPinnedPlayer = playerRiderIdx >= 15 && Boolean(playerRiderStanding);

            const playerTeamIdx = teamStandings.findIndex((t) => t.teamName === career.currentTeam);
            const playerTeamStanding = playerTeamIdx >= 0 ? teamStandings[playerTeamIdx] : null;
            const showPinnedTeam = playerTeamIdx >= 12 && Boolean(playerTeamStanding);

            const offerCount = hasPendingOffers ? career.pendingContractOffers!.length : 0;
            const currentTeamPalette = getTeamPalette(career.currentTeam, tourDiv);
            const currentTeamAeroBonus = Math.max(
              0,
              career.playerStats.personalCda - getEffectiveCda(career.playerStats)
            );

            const renderPodiumRankBadge = (rank: number) => {
              if (rank === 1) {
                return (
                  <span className="inline-flex items-center justify-center w-6 h-5 bg-[#FFD700] text-[#121824] font-mono text-[10px] font-bold tabular-nums shrink-0">
                    #1
                  </span>
                );
              }
              if (rank === 2) {
                return (
                  <span className="inline-flex items-center justify-center w-6 h-5 bg-slate-200 text-[#121824] font-mono text-[10px] font-bold tabular-nums shrink-0">
                    #2
                  </span>
                );
              }
              if (rank === 3) {
                return (
                  <span className="inline-flex items-center justify-center w-6 h-5 bg-amber-600 text-white font-mono text-[10px] font-bold tabular-nums shrink-0">
                    #3
                  </span>
                );
              }
              return (
                <span className="inline-flex items-center justify-center w-6 font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                  #{rank}
                </span>
              );
            };

            return (
              <div className="space-y-3">
                {/* Sub-tab bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-[#2C3B59]/80">
                  <div
                    role="tablist"
                    aria-label="Standings and contracts view"
                    className="inline-flex items-center bg-[#121824] border border-[#2C3B59] p-0.5 gap-0.5"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={standingsSubTab === 'standings'}
                      data-testid="career-standings-subtab-uci"
                      onClick={() => {
                        soundManager.playClick();
                        setStandingsSubTab('standings');
                      }}
                      className={`px-3 py-1.5 text-xs font-outfit font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
                        standingsSubTab === 'standings'
                          ? 'bg-[#A855F7]/25 text-white border border-[#D8B4FE]/80'
                          : 'text-slate-400 hover:text-slate-200 border border-transparent'
                      }`}
                    >
                      <Trophy className="w-3.5 h-3.5" />
                      <span>UCI Standings</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={standingsSubTab === 'contracts'}
                      data-testid="career-standings-subtab-contracts"
                      onClick={() => {
                        soundManager.playClick();
                        setStandingsSubTab('contracts');
                      }}
                      className={`px-3 py-1.5 text-xs font-outfit font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
                        standingsSubTab === 'contracts'
                          ? 'bg-[#A855F7]/25 text-white border border-[#D8B4FE]/80'
                          : 'text-slate-400 hover:text-slate-200 border border-transparent'
                      }`}
                    >
                      <Shield className="w-3.5 h-3.5" />
                      <span>Contracts &amp; Offers</span>
                      {offerCount > 0 && (
                        <span className="px-1.5 py-0.5 bg-[#FFD700] text-[#121824] font-mono text-[9.5px] font-bold tabular-nums leading-none">
                          {offerCount}
                        </span>
                      )}
                    </button>
                  </div>

                  <div className="font-mono text-[10px] text-slate-400 tabular-nums">
                    {career.seasonYear} Season
                    {playerRiderStanding && (
                      <>
                        <span className="mx-1.5 text-slate-600">·</span>
                        <span>
                          You: <b className="text-[#00E5FF]">#{playerRiderIdx + 1}</b> ({playerRiderStanding.points} pts)
                        </span>
                      </>
                    )}
                    {playerTeamStanding && (
                      <>
                        <span className="mx-1.5 text-slate-600">·</span>
                        <span>
                          Team: <b className="text-[#FFD700]">#{playerTeamIdx + 1}</b> ({playerTeamStanding.points} pts)
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {/* Sub-tab 1: Broadcast UCI Standings */}
                {standingsSubTab === 'standings' && (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                    {/* Individual UCI Standings */}
                    <div className="bg-[#1A2234] border-2 border-[#2C3B59] flex flex-col">
                      <div className="px-3 py-2 border-b border-[#2C3B59] flex items-center justify-between gap-2">
                        <span className="font-outfit text-xs font-bold text-[#FFD700]">
                          Individual UCI Standings
                        </span>
                        <span className="font-mono text-[10px] uppercase text-slate-400">
                          Top 15
                        </span>
                      </div>

                      <div className="p-2 space-y-1 max-h-[340px] overflow-y-auto cp-scrollbar flex-1">
                        {riderStandings.slice(0, 15).map((r, i) => {
                          const isPlayer = r.riderId === career.playerRiderId;
                          const pct = Math.max(2, Math.min(100, (r.points / topRiderPts) * 100));
                          return (
                            <div
                              key={r.riderId}
                              className={`relative overflow-hidden px-2 py-1.5 flex items-center justify-between gap-2 ${
                                isPlayer
                                  ? 'bg-[#A855F7]/20 border border-[#D8B4FE]/80'
                                  : 'bg-[#121824] border border-transparent'
                              }`}
                            >
                              <div
                                aria-hidden="true"
                                className={`absolute inset-y-0 left-0 pointer-events-none ${
                                  i === 0
                                    ? 'bg-[#FFD700]/12'
                                    : isPlayer
                                      ? 'bg-[#D8B4FE]/12'
                                      : 'bg-[#00E5FF]/8'
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                              <div className="relative z-10 flex items-center gap-2 min-w-0">
                                {renderPodiumRankBadge(i + 1)}
                                <span className="text-xs leading-none shrink-0">
                                  {getCountryFlag(r.nationality)}
                                </span>
                                <span
                                  className={`font-outfit text-xs truncate ${
                                    isPlayer || i < 3 ? 'font-bold text-white' : 'font-medium text-slate-200'
                                  }`}
                                >
                                  {r.riderName}
                                </span>
                              </div>
                              <span className="relative z-10 font-mono text-xs text-[#00E5FF] font-bold tabular-nums shrink-0">
                                {r.points} <span className="text-[10px] font-normal text-slate-400">pts</span>
                              </span>
                            </div>
                          );
                        })}

                        {riderStandings.length === 0 && (
                          <div className="text-slate-400 font-outfit text-xs py-8 text-center">
                            Complete or skip your first race to populate UCI standings.
                          </div>
                        )}
                      </div>

                      {showPinnedPlayer && playerRiderStanding && (
                        <div className="sticky bottom-0 px-3 py-2 bg-[#161E31] border-t-2 border-[#D8B4FE]/70 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono text-[11px] font-bold text-[#E9D5FF] tabular-nums shrink-0">
                              #{playerRiderIdx + 1}
                            </span>
                            <span className="text-xs leading-none shrink-0">
                              {getCountryFlag(playerRiderStanding.nationality)}
                            </span>
                            <span className="font-outfit text-xs font-bold text-white truncate">
                              {playerRiderStanding.riderName}
                            </span>
                            <span className="font-mono text-[9.5px] uppercase text-[#E9D5FF]/80 shrink-0">
                              You
                            </span>
                          </div>
                          <span className="font-mono text-xs text-[#00E5FF] font-bold tabular-nums shrink-0">
                            {playerRiderStanding.points} <span className="text-[10px] font-normal text-slate-400">pts</span>
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Team UCI Standings */}
                    <div className="bg-[#1A2234] border-2 border-[#2C3B59] flex flex-col">
                      <div className="px-3 py-2 border-b border-[#2C3B59] flex items-center justify-between gap-2">
                        <span className="font-outfit text-xs font-bold text-[#00E5FF]">
                          Team UCI Standings
                        </span>
                        <span className="font-mono text-[10px] uppercase text-slate-400">
                          Top 12
                        </span>
                      </div>

                      <div className="p-2 space-y-1 max-h-[340px] overflow-y-auto cp-scrollbar flex-1">
                        {teamStandings.slice(0, 12).map((t, i) => {
                          const isPlayerTeam = t.teamName === career.currentTeam;
                          const palette = getTeamPalette(t.teamName, tourDiv);
                          const pct = Math.max(2, Math.min(100, (t.points / topTeamPts) * 100));
                          return (
                            <div
                              key={t.teamName}
                              className={`relative overflow-hidden px-2 py-1.5 flex items-center justify-between gap-2 ${
                                isPlayerTeam
                                  ? 'bg-[#FFD700]/15 border border-[#FFD700]/80'
                                  : 'bg-[#121824] border border-transparent'
                              }`}
                            >
                              <div
                                aria-hidden="true"
                                className={`absolute inset-y-0 left-0 pointer-events-none ${
                                  i === 0 || isPlayerTeam ? 'bg-[#FFD700]/12' : 'bg-[#00E5FF]/8'
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                              <div className="relative z-10 flex items-center gap-2 min-w-0">
                                {renderPodiumRankBadge(i + 1)}
                                <MiniTeamJerseySvg
                                  primaryColor={palette.jersey}
                                  accentColor={palette.accent}
                                  className="w-5 h-5"
                                />
                                <span
                                  className={`font-outfit text-xs truncate ${
                                    isPlayerTeam || i < 3 ? 'font-bold text-white' : 'font-medium text-slate-200'
                                  }`}
                                >
                                  {t.teamName}
                                </span>
                              </div>
                              <span className="relative z-10 font-mono text-xs text-[#FFD700] font-bold tabular-nums shrink-0">
                                {t.points} <span className="text-[10px] font-normal text-slate-400">pts</span>
                              </span>
                            </div>
                          );
                        })}

                        {teamStandings.length === 0 && (
                          <div className="text-slate-400 font-outfit text-xs py-8 text-center">
                            No team points recorded yet this season.
                          </div>
                        )}
                      </div>

                      {showPinnedTeam && playerTeamStanding && (
                        <div className="sticky bottom-0 px-3 py-2 bg-[#161E31] border-t-2 border-[#FFD700]/70 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono text-[11px] font-bold text-[#FFD700] tabular-nums shrink-0">
                              #{playerTeamIdx + 1}
                            </span>
                            <MiniTeamJerseySvg
                              primaryColor={currentTeamPalette.jersey}
                              accentColor={currentTeamPalette.accent}
                              className="w-5 h-5"
                            />
                            <span className="font-outfit text-xs font-bold text-white truncate">
                              {playerTeamStanding.teamName}
                            </span>
                            <span className="font-mono text-[9.5px] uppercase text-[#FFD700]/80 shrink-0">
                              Your Team
                            </span>
                          </div>
                          <span className="font-mono text-xs text-[#FFD700] font-bold tabular-nums shrink-0">
                            {playerTeamStanding.points} <span className="text-[10px] font-normal text-slate-400">pts</span>
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Sub-tab 2: Contracts, Offers, World News & History */}
                {standingsSubTab === 'contracts' && (
                  <div className="space-y-3.5">
                    {hasPendingOffers ? (
                      <div className="p-3.5 bg-[#1A2234] border-2 border-[#FFD700] space-y-2.5">
                        <div className="font-outfit text-sm font-bold text-[#FFD700] flex items-center gap-1.5">
                          <Zap className="w-4 h-4" />
                          <span>{career.seasonYear + 1} Off-Season Contract Offers</span>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                          {career.pendingContractOffers!.map((offer) => {
                            const offerPalette = getTeamPalette(offer.team, tourDiv);
                            return (
                              <div
                                key={offer.id}
                                className="p-3 bg-[#121824] border border-[#2C3B59] hover:border-[#00E5FF] flex flex-col justify-between gap-2.5 transition-colors"
                              >
                                <div className="space-y-1.5">
                                  <div className="flex items-center justify-between gap-2 font-mono text-[10px] font-bold">
                                    <span className="px-1.5 py-0.5 bg-[#A855F7]/20 border border-[#D8B4FE]/60 text-[#E9D5FF] uppercase">
                                      {offer.offerType}
                                    </span>
                                    <span className="text-[#00E5FF] tabular-nums">
                                      Tier {offer.teamTier} · -{offer.aeroBonus.toFixed(3)} m²
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-2.5">
                                    <MiniTeamJerseySvg
                                      primaryColor={offerPalette.jersey}
                                      accentColor={offerPalette.accent}
                                      className="w-8 h-8"
                                    />
                                    <div className="min-w-0">
                                      <div className="font-outfit font-bold text-sm text-white truncate">
                                        {offer.team}
                                      </div>
                                      <div className="font-mono text-[10.5px] text-[#FFD700] tabular-nums">
                                        {offer.promisedRole.toUpperCase()} · Trust {offer.startingDsTrust} · {offer.years} yr
                                      </div>
                                    </div>
                                  </div>
                                  <p className="font-outfit text-xs text-slate-300 leading-snug">
                                    {offer.pitch}
                                  </p>
                                </div>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    data-testid={`contract-scout-team-btn-${offer.team}`}
                                    onClick={() => {
                                      soundManager.playClick();
                                      setContractScoutTeamName(offer.team);
                                    }}
                                    className="px-3 py-2 bg-[#1A2234] hover:bg-[#222D44] border border-[#00E5FF]/65 hover:border-[#00E5FF] text-[#00E5FF] font-outfit text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                                    title={`Scout ${offer.team} roster & archetype depth`}
                                  >
                                    <Binoculars className="w-3.5 h-3.5 shrink-0" />
                                    <span>Scout</span>
                                  </button>
                                  <button
                                    type="button"
                                    data-testid={`contract-sign-offer-btn-${offer.team}`}
                                    onClick={() => handleAcceptOffer(offer)}
                                    className="flex-1 py-2 px-3 bg-[#FFD700] hover:bg-[#ffe13d] text-[#121824] font-outfit text-xs font-bold cursor-pointer transition-colors truncate"
                                  >
                                    Sign with {offer.team}
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className="p-3.5 bg-[#1A2234] border border-[#2C3B59] flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <MiniTeamJerseySvg
                            primaryColor={currentTeamPalette.jersey}
                            accentColor={currentTeamPalette.accent}
                            className="w-10 h-10"
                          />
                          <div className="min-w-0">
                            <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                              Active Contract · {career.seasonYear} Season
                            </div>
                            <div className="font-outfit text-base font-bold text-white truncate">
                              {career.currentTeam}
                            </div>
                            <div className="font-mono text-[11px] text-slate-300 tabular-nums">
                              Tier {career.currentTeamTier}
                              <span className="mx-1.5 text-slate-600">·</span>
                              <span className="text-[#00E5FF]">-{currentTeamAeroBonus.toFixed(3)} m² aero</span>
                              <span className="mx-1.5 text-slate-600">·</span>
                              <span className="text-[#FFD700]">{roleStandingLabel}</span> ({Math.round(career.dsTrust)}/100)
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2.5">
                          <div className="font-outfit text-xs text-slate-400">
                            {career.retired
                              ? 'Retired to the Hall of Fame.'
                              : 'Off-season contract offers unlock after completing the season calendar.'}
                          </div>
                          <button
                            type="button"
                            data-testid="contract-scout-current-btn"
                            onClick={() => {
                              soundManager.playClick();
                              setContractScoutTeamName(career.currentTeam);
                            }}
                            className="px-3 py-1.5 bg-[#121824] hover:bg-[#222D44] border border-[#00E5FF]/65 hover:border-[#00E5FF] text-[#00E5FF] font-outfit text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                          >
                            <Binoculars className="w-3.5 h-3.5 shrink-0" />
                            <span>Scout Teams</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Contract Window Summary & History */}
                    {(career.lastOffSeasonNews || career.careerHistory.length > 0) && (
                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                        {career.lastOffSeasonNews && (() => {
                          const summaryNews = career.lastOffSeasonNews;
                          const isContractsOnly = summaryNews.mode === 'contracts-only';
                          const offerCount =
                            summaryNews.offerCount ??
                            (career.pendingContractOffers?.length ?? 0);
                          return (
                            <div className="bg-[#1A2234] border border-[#2C3B59] p-3.5 space-y-2">
                              <div className="font-outfit text-xs font-bold text-[#00E5FF]">
                                {summaryNews.seasonYear} Contract Window
                              </div>
                              <div className="font-mono text-[10.5px] text-slate-300 tabular-nums">
                                {offerCount > 0
                                  ? `${offerCount} contract ${offerCount === 1 ? 'offer' : 'offers'} ready`
                                  : 'Off-season contract window complete'}{' '}
                                · Live pro database synced
                              </div>
                              <ul className="list-disc list-inside font-outfit text-xs text-slate-300 space-y-1">
                                {isContractsOnly ? (
                                  summaryNews.headlines.map((h, i) => (
                                    <li key={i}>{h}</li>
                                  ))
                                ) : (
                                  <>
                                    <li>
                                      Pro teams and riders remain synced directly to the live base database.
                                    </li>
                                    <li>
                                      Only your rider ages, develops, and moves teams through contract offers.
                                    </li>
                                  </>
                                )}
                              </ul>
                            </div>
                          );
                        })()}

                        {career.careerHistory.length > 0 && (
                          <div className="bg-[#1A2234] border border-[#2C3B59] p-3.5 space-y-1.5">
                            <div className="font-outfit text-xs font-bold text-[#FFD700]">
                              Career History
                            </div>
                            {career.careerHistory.map((h) => (
                              <div
                                key={h.seasonYear}
                                className="px-2.5 py-1.5 bg-[#121824] flex flex-wrap justify-between gap-2 text-xs"
                              >
                                <span className="font-outfit text-slate-200">
                                  <b className="font-mono text-white tabular-nums">{h.seasonYear}</b> · {h.team}{' '}
                                  <span className="font-mono text-[10px] text-slate-400">(T{h.teamTier})</span>
                                </span>
                                <span className="font-mono text-[#FFD700] tabular-nums font-bold">
                                  {h.endRating.toFixed(1)}★ · {h.wins}W · {h.uciPoints} pts
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      </div>

      {/* Hall of Fame confirmation overlay */}
      {showHofConfirm && (
        <div className="fixed inset-0 z-60 bg-[#070B14]/85 flex items-center justify-center p-4 font-mono">
          <div className="max-w-md w-full bg-[#121824] border-3 border-[#FFD700] p-5 space-y-3 text-center shadow-[6px_6px_0px_#070B14]">
            <Crown className="w-8 h-8 text-[#FFD700] mx-auto" />
            <h3 className="font-pixel text-sm text-[#FFD700]">RETIRE TO HALL OF FAME?</h3>
            <p className="text-xs text-slate-300">
              Lock in your legacy: {career.careerHistory.length} Seasons, Peak Rating {peakRating.toFixed(1)}, {totalCareerWins} Wins, {totalCareerPodiums} Podiums, {totalCareerUciPts} UCI Pts.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleRetireToHallOfFame}
                className="flex-1 py-2 bg-[#FFD700] text-[#121824] font-pixel text-[10px] font-bold cursor-pointer"
              >
                CONFIRM RETIRE
              </button>
              <button
                type="button"
                onClick={() => setShowHofConfirm(false)}
                className="flex-1 py-2 bg-[#1A2234] border border-[#2C3B59] text-slate-200 font-pixel text-[10px] cursor-pointer"
              >
                CANCEL
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Fallback Race Summary modal for past races without a full TrainerRaceRecord */}
      {fallbackSummaryItem && (() => {
        const summary = getCareerScheduleFallbackSummary(fallbackSummaryItem);
        const topFinishers = summary.topFinishers ?? [];
        const hasDetailedFinishers = topFinishers.length > 0;
        const formatFinishClock = (sec?: number) =>
          typeof sec === 'number' && Number.isFinite(sec) && sec > 0
            ? formatDurationClock(sec)
            : '—';
        return (
          <div
            data-testid="career-fallback-race-summary-modal"
            className="fixed inset-0 z-[65] bg-[#070B14]/88 flex items-center justify-center p-4 font-mono"
            onClick={() => setFallbackSummaryItem(null)}
          >
            <div
              className="max-w-2xl w-full bg-[#121824] border-3 border-[#00E5FF] p-5 space-y-4 shadow-[6px_6px_0px_#070B14] max-h-[88vh] overflow-y-auto cp-scrollbar"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3 border-b border-[#2C3B59] pb-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold mb-1">
                    <span className="px-1.5 py-0.5 bg-[#1A2234] border border-[#2C3B59] text-[#00E5FF] uppercase">
                      {summary.isFastSimmed ? 'FAST-SIMMED' : 'COMPLETED'}
                    </span>
                    <span className="px-1.5 py-0.5 bg-[#1A2234] border border-[#2C3B59] text-slate-300">
                      {fallbackSummaryItem.stageCount}{' '}
                      {fallbackSummaryItem.stageCount === 1 ? 'DAY' : 'STAGES'}
                    </span>
                    {summary.completedAt > 0 && (
                      <span className="text-slate-400">
                        {new Date(summary.completedAt).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        })}
                      </span>
                    )}
                  </div>
                  <h3 className="font-pixel text-sm sm:text-base text-[#FFD700] truncate">
                    {fallbackSummaryItem.eventName}
                  </h3>
                </div>
                <button
                  type="button"
                  data-testid="career-fallback-summary-close-btn"
                  onClick={() => setFallbackSummaryItem(null)}
                  className="p-1 bg-[#1A2234] border border-[#2C3B59] text-slate-300 hover:text-white cursor-pointer shrink-0"
                  aria-label="Close race summary"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="p-2.5 bg-[#1A2234] border border-[#2C3B59]">
                  <div className="text-[10px] text-slate-400 uppercase">Result</div>
                  <div className="text-sm font-bold text-[#00E5FF] tabular-nums">
                    {summary.playerRank
                      ? `${formatOrdinalRank(summary.playerRank)}${summary.fieldSize ? ` / ${summary.fieldSize}` : ''}`
                      : summary.isFastSimmed
                        ? 'Skipped'
                        : 'Recorded'}
                  </div>
                </div>
                <div className="p-2.5 bg-[#1A2234] border border-[#2C3B59]">
                  <div className="text-[10px] text-slate-400 uppercase">Winner</div>
                  <div className="text-xs font-bold text-[#FFD700] truncate">
                    {summary.winnerName || '—'}
                  </div>
                  {summary.winnerTeam && (
                    <div className="text-[10px] text-slate-400 truncate">
                      {summary.winnerTeam}
                    </div>
                  )}
                </div>
                <div className="p-2.5 bg-[#1A2234] border border-[#2C3B59]">
                  <div className="text-[10px] text-slate-400 uppercase">
                    {summary.dsGrade ? 'DS Grade' : 'Role'}
                  </div>
                  <div className="text-sm font-bold text-white uppercase tabular-nums">
                    {summary.dsGrade
                      ? `${summary.dsGrade}${typeof summary.compliancePct === 'number' ? ` · ${Math.round(summary.compliancePct)}%` : ''}`
                      : fallbackSummaryItem.assignedRole}
                  </div>
                </div>
                <div className="p-2.5 bg-[#1A2234] border border-[#2C3B59]">
                  <div className="text-[10px] text-slate-400 uppercase">
                    {typeof summary.playerFinishTimeSec === 'number' ? 'Time' : 'Status'}
                  </div>
                  <div className="text-sm font-bold text-emerald-300 tabular-nums">
                    {typeof summary.playerFinishTimeSec === 'number'
                      ? formatFinishClock(summary.playerFinishTimeSec)
                      : typeof summary.xpEarned === 'number'
                        ? `+${summary.xpEarned} XP`
                        : fallbackSummaryItem.status.toUpperCase()}
                  </div>
                  {summary.playerDeltaText && summary.playerDeltaText !== '—' && (
                    <div className="text-[10px] text-slate-400 tabular-nums">
                      {summary.playerDeltaText}
                    </div>
                  )}
                </div>
              </div>

              {hasDetailedFinishers ? (
                <div className="border border-[#2C3B59] bg-[#0B101C]">
                  <div className="px-3 py-1.5 bg-[#1A2234] border-b border-[#2C3B59] text-[10px] font-bold uppercase text-slate-300 flex items-center gap-1.5">
                    <Trophy className="w-3.5 h-3.5 text-[#FFD700]" />
                    <span>{summary.isStageRace ? 'Top GC Standings' : 'Top Finishers'}</span>
                  </div>
                  <div className="divide-y divide-[#2C3B59]/50 text-xs">
                    {topFinishers.map((fin) => (
                      <div
                        key={`${fin.rank}-${fin.riderId}`}
                        className={`px-3 py-1.5 flex items-center justify-between gap-2 ${
                          fin.isPlayer ? 'bg-[#00E5FF]/12 text-[#00E5FF] font-bold' : 'text-slate-200'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-7 text-right tabular-nums text-slate-400 shrink-0">
                            #{fin.rank}
                          </span>
                          <span className="truncate">
                            {fin.nationality ? `${getCountryFlag(fin.nationality)} ` : ''}
                            {fin.name}
                          </span>
                          <span className="text-[10px] text-slate-400 truncate hidden sm:inline">
                            {fin.team}
                          </span>
                        </div>
                        <span className="text-[11px] tabular-nums text-slate-300 shrink-0">
                          {fin.deltaText && fin.deltaText !== '—'
                            ? fin.deltaText
                            : formatFinishClock(fin.finishTimeSec)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="p-3 bg-[#1A2234]/70 border border-[#2C3B59] text-xs text-slate-300">
                  {summary.isFastSimmed
                    ? 'This event was fast-simmed without a ridden trainer log. Detailed telemetry and podium results are saved for races you finish with a smart trainer.'
                    : 'No detailed race history record was found for this event. Older saves or rides completed without a connected smart trainer do not store full telemetry summaries.'}
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setFallbackSummaryItem(null)}
                  className="px-4 py-1.5 bg-[#FFD700] text-[#121824] font-pixel text-[10px] font-bold border-2 border-[#FFF3A0] cursor-pointer"
                >
                  CLOSE
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Contract Offer / Division Team Scouting Popup Modal */}
      {contractScoutTeamName && (() => {
        const offers = career.pendingContractOffers ?? [];
        const offerByTeam = new Map<string, ContractOffer>(offers.map((o) => [o.team, o]));
        const fullDirectory = buildDivisionTeamDirectory({
          liveRoster,
          teamStandings,
          tourDiv,
          currentTeam: career.currentTeam,
        });
        const scopedDirectory = hasPendingOffers
          ? fullDirectory.filter(
              (entry) => offerByTeam.has(entry.teamName) || entry.teamName === contractScoutTeamName
            )
          : fullDirectory;
        const activeOffer = offerByTeam.get(contractScoutTeamName) ?? null;
        const regenIds = new Set((career.worldRosterOverlay?.regens ?? []).map((r) => r.id));
        const ownPlayerRow =
          buildTeamRosterRows({
            liveRoster,
            teamName: career.currentTeam,
            tourDiv,
            playerRiderId: career.playerRiderId,
            regenIds,
            riderStandings,
          }).find((r) => r.isPlayer) ??
          buildPlayerComparisonRow({
            career,
            tourDiv,
            riderStandings,
          });

        return (
          <CareerTeamScoutModal
            isOpen={true}
            onClose={() => setContractScoutTeamName(null)}
            title={hasPendingOffers ? 'CONTRACT OFFER SCOUTING' : 'TEAM SCOUTING'}
            subtitle={
              hasPendingOffers
                ? `${career.seasonYear + 1} Off-Season Offers · ${offers.length} offering ${offers.length === 1 ? 'team' : 'teams'}`
                : `${career.seasonYear} Season · ${career.playerName}`
            }
            teamName={contractScoutTeamName}
            onSelectTeam={setContractScoutTeamName}
            directory={scopedDirectory}
            liveRoster={liveRoster}
            tourDiv={tourDiv}
            seasonYear={career.seasonYear}
            playerRiderId={career.playerRiderId}
            playerComparisonRow={ownPlayerRow}
            comparisonSubjectLabel="You"
            regenIds={regenIds}
            riderStandings={riderStandings}
            scoutingTagLabel={activeOffer ? `Contract Offer · ${activeOffer.offerType}` : 'Scouting Squad'}
            scoutingContextLine={
              activeOffer
                ? `Promised ${activeOffer.promisedRole.toUpperCase()} · Starting Trust ${activeOffer.startingDsTrust} · ${activeOffer.years} yr deal`
                : undefined
            }
            switcherOptionLabel={(entry) => {
              const matchedOffer = offerByTeam.get(entry.teamName);
              const ratingSummary = `Top ${entry.topSquadSize}: ${entry.avgRating.toFixed(1)} · Full ${entry.fullRosterAvgRating.toFixed(1)}`;
              if (matchedOffer) {
                return `[${entry.tierShortTag}] ${entry.teamName} · ${matchedOffer.promisedRole.toUpperCase()} (${ratingSummary})`;
              }
              return `${entry.isCurrentTeam ? '★ My Team — ' : `[${entry.tierShortTag}] `}${entry.teamName} (${ratingSummary})`;
            }}
            primaryActionLabel={activeOffer ? `Sign with ${activeOffer.team}` : undefined}
            onPrimaryAction={
              activeOffer
                ? () => {
                    handleAcceptOffer(activeOffer);
                  }
                : undefined
            }
          />
        );
      })()}
    </div>
  );
};
