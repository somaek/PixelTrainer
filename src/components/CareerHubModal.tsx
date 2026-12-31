/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  Activity,
  Award,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Crown,
  Database,
  Dumbbell,
  Flag,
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
  applyCareerTrackSwitch,
  buildCareerSeasonSchedule,
  evaluateScheduleAction,
  fastSimEvent,
  previewFutureCalendarUpdate,
  refreshWorldsEligibility,
  settleCareerBlockSiblings,
  type FutureCalendarUpdateResult,
} from '../career/careerCalendarAndFastSim.ts';
import { runOffSeasonWorldTick } from '../career/worldEvolution.ts';
import {
  acceptContractOffer,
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

  const tourDiv = career ? toTourDivision(career.division) : 'mens';
  const baseRoster = useMemo(
    () => getDefaultRosterForDivision(tourDiv),
    [tourDiv]
  );

  const liveRoster = useMemo(() => {
    if (!career) return [];
    return materializeWorldRoster(baseRoster, career.worldRosterOverlay, career);
  }, [baseRoster, career]);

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
    const tick = runOffSeasonWorldTick(
      baseRoster,
      career.worldRosterOverlay,
      career.playerRiderId,
      nextYear,
      nextYear * 4099 + career.slotId.length * 17
    );
    const nextRoster = materializeWorldRoster(baseRoster, tick.nextOverlay, career);
    const offers = generateOffSeasonOffers(career, nextRoster, summary, nextYear * 7919);

    const headlines: string[] = [
      ...tick.news.retired.slice(0, 3).map((r) => `${r.name} (${r.team}, age ${r.age}) retired.`),
      ...tick.news.transfers
        .slice(0, 4)
        .map((t) => `${t.name}: ${t.fromTeam} → ${t.toTeam}`),
    ];

    onUpdateCareer({
      ...career,
      worldRosterOverlay: tick.nextOverlay,
      careerHistory: [...career.careerHistory, summary],
      pendingContractOffers: offers,
      lastOffSeasonNews: {
        seasonYear: nextYear,
        retiredCount: tick.news.retired.length,
        regensCount: tick.news.regens.length,
        transfersCount: tick.news.transfers.length,
        headlines,
      },
      updatedAt: Date.now(),
    });
    setActiveTab('standings');
  };

  const handleAcceptOffer = (offer: ContractOffer) => {
    soundManager.playClick();
    const nextYear = career.seasonYear + 1;
    const accepted = acceptContractOffer(career, offer, nextYear, career.worldRosterOverlay);
    const nextLiveRoster = materializeWorldRoster(baseRoster, accepted.worldRosterOverlay, accepted);
    const nextCalendar = buildDefaultSeasonCalendar(
      tourDiv,
      Array.from(savedRoutes),
      Array.from(savedCustomTours)
    );
    const nextSchedule = buildCareerSeasonSchedule(accepted, nextLiveRoster, nextCalendar, undefined, {
      savedRoutes,
      savedCustomTours,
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
        <div className="px-4 py-3 bg-[#1A2234] border-b-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-3 font-mono">
          <div className="flex items-center gap-3 min-w-0">
            <span
              className="w-6 h-6 border-2 border-white shrink-0"
              style={{ backgroundColor: palette.jersey }}
            />
            <div className="min-w-0">
              <div className="font-pixel text-[10px] text-[#D8B4FE] uppercase tracking-wider flex flex-wrap items-center gap-1.5">
                <span>{career.seasonYear} SEASON</span>
                <span>·</span>
                <span>{career.division === 'women' ? "WOMEN'S WT" : "MEN'S WT"}</span>
                <span>·</span>
                <span>TIER {career.currentTeamTier}</span>
                <span
                  data-testid="career-origin-badge"
                  className={`px-1.5 py-0.5 border text-[9px] ${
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
                    className="px-1.5 py-0.5 bg-[#FFD700]/20 border border-[#FFD700] text-[#FFD700] text-[9px]"
                  >
                    {j.type === 'world' ? '🌈 WORLD CHAMP' : `${getCountryFlag(j.nationality)} NAT CHAMP`}
                  </span>
                ))}
              </div>
              <h2 className="font-pixel text-base sm:text-lg text-[#FFD700] truncate">
                {getCountryFlag(career.nationality)} {career.playerName} · {career.currentTeam}
              </h2>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="px-2.5 py-1 bg-[#121824] border border-[#FFD700]/70 font-pixel text-xs text-[#FFD700]">
              {derived.rating.toFixed(1)} ★
            </div>
            <div className="px-2.5 py-1 bg-[#121824] border border-[#00E5FF]/60 text-xs font-bold text-[#00E5FF] tabular-nums">
              {career.xpBank} FLEX XP
            </div>
            {onOpenRiderVault && (
              <button
                type="button"
                data-testid="career-hub-rider-vault-btn"
                onClick={() => {
                  soundManager.playClick();
                  onOpenRiderVault();
                }}
                className="px-3 py-1.5 bg-[#121824] hover:bg-[#222D44] border-2 border-[#A855F7]/70 text-[#D8B4FE] hover:text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Database className="w-3.5 h-3.5" />
                VAULT{typeof riderVaultCount === 'number' ? ` (${riderVaultCount})` : ''}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onReturnToTitle();
              }}
              className="px-3 py-1.5 bg-[#121824] hover:bg-[#222D44] border-2 border-[#2C3B59] text-slate-200 hover:text-white text-xs font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <X className="w-3.5 h-3.5" /> TITLE
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-4 py-2 bg-[#141C2B] border-b-2 border-[#2C3B59] flex flex-wrap gap-2 font-pixel text-[10px]">
          {([
            { id: 'rider', label: 'RIDER & UPGRADE LAB', icon: Dumbbell },
            { id: 'team', label: 'TEAM', icon: Users },
            { id: 'calendar', label: 'CALENDAR & NEXT EVENT', icon: Calendar },
            { id: 'training', label: 'TEAM TRAINING & Z2', icon: Activity },
            { id: 'standings', label: 'STANDINGS & CONTRACTS', icon: Trophy },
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
        <div className="p-4 overflow-y-auto cp-scrollbar flex-1 font-mono space-y-4">
          {activeMidRace && !career.retired && (
            <div
              data-testid="career-active-midrace-banner"
              className="p-3.5 bg-[#1B2438] border-2 border-[#00E5FF] shadow-[3px_3px_0px_#070B14] flex flex-col gap-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="font-pixel text-[10px] text-[#00E5FF] flex flex-wrap items-center gap-1.5">
                    <span>IN-PROGRESS RACE · {midRaceRemainingKm} KM TO GO</span>
                    {activeMidRace.reconBuffActive && (
                      <span className="px-1.5 py-0.5 bg-[#FFD700]/20 border border-[#FFD700] text-[#FFD700] text-[9px]">
                        -0.002 m² RECON
                      </span>
                    )}
                  </div>
                  <div className="text-sm font-bold text-white truncate">
                    {activeMidRace.eventName}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300 tabular-nums">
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
                    className="px-4 py-2 bg-[#FFD700] hover:bg-[#ffe13d] border-2 border-[#FFF3A0] text-[#121824] font-pixel text-[10px] font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    RESUME RACE · {midRaceRemainingKm} KM LEFT
                  </button>
                  {onDiscardCareerMidRace && (
                    <button
                      type="button"
                      data-testid="career-discard-midrace-btn"
                      onClick={() => {
                        soundManager.playClick();
                        setConfirmDiscardMidRace((prev) => !prev);
                      }}
                      className="px-3 py-2 bg-[#121824] hover:bg-red-950/60 border-2 border-red-500/70 text-red-300 font-pixel text-[9px] font-bold cursor-pointer"
                    >
                      RESTART / ABANDON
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
                      className="px-3 py-1 bg-red-600 hover:bg-red-500 text-white font-bold text-[10px] cursor-pointer"
                    >
                      DISCARD SAVE
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDiscardMidRace(false)}
                      className="px-3 py-1 bg-[#1A2234] border border-[#2C3B59] text-slate-300 text-[10px] cursor-pointer"
                    >
                      CANCEL
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTour && !career.retired && (
            <div
              data-testid="career-active-tour-banner"
              className="p-3.5 bg-[#1B2438] border-2 border-[#FFD700] shadow-[3px_3px_0px_#070B14] flex flex-col gap-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="font-pixel text-[10px] text-[#FFD700] flex flex-wrap items-center gap-1.5">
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
                  <div className="text-sm font-bold text-white truncate">
                    {activeTour.eventName}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300 tabular-nums">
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
                    className="px-4 py-2 bg-[#FFD700] hover:bg-[#ffe13d] border-2 border-[#FFF3A0] text-[#121824] font-pixel text-[10px] font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    RESUME STAGE {Math.min(activeTour.stageIndex + 1, activeTour.totalStages)} OF {activeTour.totalStages}
                    {isTourMidStage ? ` · ${tourMidStageRemainingKm} KM` : ''}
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
                      className="px-3 py-2 bg-[#121824] hover:bg-amber-950/60 border-2 border-amber-400/70 text-amber-300 font-pixel text-[9px] font-bold cursor-pointer"
                    >
                      RESTART STAGE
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
                      className="px-3 py-2 bg-[#121824] hover:bg-red-950/60 border-2 border-red-500/70 text-red-300 font-pixel text-[9px] font-bold cursor-pointer"
                    >
                      ABANDON TOUR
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
                      className="px-3 py-1 bg-amber-500 hover:bg-amber-400 text-[#121824] font-bold text-[10px] cursor-pointer"
                    >
                      RESTART STAGE
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRestartMidStage(false)}
                      className="px-3 py-1 bg-[#1A2234] border border-[#2C3B59] text-slate-300 text-[10px] cursor-pointer"
                    >
                      CANCEL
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
                      className="px-3 py-1 bg-red-600 hover:bg-red-500 text-white font-bold text-[10px] cursor-pointer"
                    >
                      CONFIRM ABANDON
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmAbandonTour(false)}
                      className="px-3 py-1 bg-[#1A2234] border border-[#2C3B59] text-slate-300 text-[10px] cursor-pointer"
                    >
                      CANCEL
                    </button>
                  </div>
                </div>
              )}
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
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Rider Bio, Fatigue & DS Trust */}
              <div className="bg-[#1A2234] border-2 border-[#2C3B59] p-4 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">AGE / PHENOTYPE</span>
                  <span className="text-white font-bold">
                    {career.age} · {career.phenotype}
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">EFFECTIVE CdA</span>
                  <span className="text-emerald-300 font-bold tabular-nums">
                    {effectiveCda.toFixed(3)} m² ({career.playerStats.personalCda.toFixed(3)} − {career.playerStats.teamAeroBonus.toFixed(3)})
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">REPUTATION</span>
                  <span className="text-[#00E5FF] font-bold tabular-nums">{career.reputation}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">CONTRACT LEFT</span>
                  <span className="text-white font-bold">{career.contractYearsRemaining} yr</span>
                </div>

                {/* Appearance / Skin Tone */}
                <div className="pt-1 border-t border-[#2C3B59]/70">
                  {(() => {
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
                      <>
                        <div className="flex items-center justify-between text-[11px] mb-1.5">
                          <span className="text-slate-400 font-bold">APPEARANCE · SKIN TONE</span>
                          <span className="text-slate-200 font-bold text-[10px]">
                            {activePreset?.label ?? currentSkinTone}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Skin tone selector">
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
                                    ? 'ring-2 ring-[#FFD700] ring-offset-2 ring-offset-[#1A2234] scale-110'
                                    : 'border border-white/25 hover:scale-105'
                                }`}
                                style={{ backgroundColor: preset.hex }}
                              />
                            );
                          })}
                        </div>
                      </>
                    );
                  })()}
                </div>

                {/* Fatigue */}
                <div>
                  <div className="flex justify-between text-[11px] mb-1">
                    <span className="text-slate-400 font-bold">FATIGUE</span>
                    <span className="text-white font-bold tabular-nums">
                      {Math.round(career.playerFatigue)} / 100
                    </span>
                  </div>
                  <div className="h-2.5 bg-[#121824] border border-[#2C3B59] overflow-hidden">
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

                {/* DS Trust Meter */}
                <div className="pt-2 border-t border-[#2C3B59]">
                  <div className="flex justify-between text-[11px] mb-1">
                    <span className="text-[#FFD700] font-bold flex items-center gap-1">
                      <Shield className="w-3.5 h-3.5" /> DS TRUST
                    </span>
                    <span className="text-white font-bold tabular-nums">
                      {career.dsTrust} / 100 · {roleStandingLabel}
                    </span>
                  </div>
                  <div className="relative h-3 bg-[#121824] border border-[#2C3B59] overflow-hidden flex">
                    <div className="w-[40%] h-full border-r border-slate-500/70 bg-slate-700/20" />
                    <div className="w-[30%] h-full border-r border-slate-500/70 bg-cyan-700/15" />
                    <div className="w-[30%] h-full bg-amber-500/15" />
                    <div
                      className="absolute inset-y-0 left-0 bg-[#FFD700]/80"
                      style={{ width: `${Math.min(100, Math.max(0, career.dsTrust))}%` }}
                    />
                  </div>
                  <div className="flex justify-between text-[9px] text-slate-400 mt-1">
                    <span>0–39 Dom</span>
                    <span>40–69 Co-Ldr</span>
                    <span>70–100 Capt</span>
                  </div>
                </div>

                {/* Training Focus */}
                <div className="pt-2 border-t border-[#2C3B59]">
                  <label className="block text-[10px] text-slate-400 uppercase font-bold mb-1">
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
                    className="w-full px-2.5 py-1.5 bg-[#121824] border-2 border-[#2C3B59] text-white text-xs outline-none"
                  >
                    {STAT_META.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                  <p className="text-[10px] text-slate-400 mt-1 leading-snug">
                    +15% Bonus Specific XP to your Focus stat after every race &amp; 5m+ training ride
                  </p>
                  {getStatUpgradeCost(career.playerStats, career.trainingFocus).maxed && (
                    <p
                      data-testid="career-focus-maxed-hint"
                      className="text-[10px] text-amber-300 font-bold mt-1 leading-snug"
                    >
                      Focus stat maxed — bonus XP spills to Flex XP until you switch Focus
                    </p>
                  )}
                </div>

                {career.hallOfFameEligible && !career.retired && (
                  <button
                    type="button"
                    onClick={() => setShowHofConfirm(true)}
                    className="w-full py-2 bg-[#FFD700]/20 hover:bg-[#FFD700]/30 border-2 border-[#FFD700] text-[#FFD700] text-xs font-bold cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <Crown className="w-4 h-4" /> RETIRE TO HALL OF FAME
                  </button>
                )}
              </div>

              {/* Upgrade Lab (2 cols) */}
              <div className="lg:col-span-2 bg-[#1A2234] border-2 border-[#2C3B59] p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#2C3B59]">
                  <div className="flex items-center gap-3 flex-wrap">
                    <div className="font-pixel text-xs text-[#FFD700]">STAT UPGRADE LAB</div>
                    {vaultSyncNote && career.careerOriginMode !== 'existing-pro' && (
                      <span className="text-[11px] text-emerald-300">{vaultSyncNote}</span>
                    )}
                  </div>
                  <div className="text-xs text-[#00E5FF] font-bold">
                    Flex Bank: {career.xpBank} XP
                  </div>
                </div>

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

                  return (
                    <div
                      key={key}
                      className={`p-2.5 bg-[#121824] border flex flex-wrap items-center justify-between gap-3 ${
                        isFocusStat ? 'border-[#FFD700]/75' : 'border-[#2C3B59]'
                      }`}
                    >
                      <div className="min-w-[170px]">
                        <div className="text-xs font-bold text-white flex items-center gap-1.5 flex-wrap">
                          <span>{label}</span>
                          {isFocusStat && (
                            <span
                              data-testid={`career-focus-pill-${key}`}
                              className="px-1.5 py-0.5 text-[9px] font-bold bg-[#FFD700]/20 border border-[#FFD700] text-[#FFD700]"
                            >
                              FOCUS +15%
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          Specific Pool: <b className="text-[#00E5FF]">{specific} XP</b>
                          {key === 'weightKg' && ` · Floor ${minHealthyKg} kg`}
                        </div>
                      </div>
                      <div className="font-bold text-sm text-[#FFD700] tabular-nums">
                        {curVal} {unit}
                      </div>
                      <div className="flex items-center gap-2">
                        {key === 'weightKg' && career.playerStats.weightKg < maxWeightKg && (
                          <button
                            type="button"
                            disabled={career.xpBank < BULK_UP_XP_COST || career.retired}
                            onClick={handleBulkUp}
                            className={`px-2 py-1.5 border text-[10px] font-bold cursor-pointer ${
                              career.xpBank >= BULK_UP_XP_COST && !career.retired
                                ? 'bg-[#1A2234] border-[#00E5FF]/70 text-[#00E5FF] hover:bg-[#222D44]'
                                : 'bg-[#1A2234]/50 border-[#2C3B59] text-slate-500 cursor-not-allowed'
                            }`}
                          >
                            Bulk +0.2kg ({BULK_UP_XP_COST})
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!canAfford || career.retired}
                          onClick={() => handleUpgrade(key)}
                          className={`px-3 py-1.5 border-2 text-[11px] font-bold min-w-[130px] cursor-pointer ${
                            info.maxed
                              ? 'bg-[#1A2234] border-[#2C3B59] text-slate-500 cursor-not-allowed'
                              : canAfford && !career.retired
                                ? 'bg-[#00E5FF] border-[#7DF9FF] text-[#121824] hover:bg-[#33ecff]'
                                : 'bg-[#1A2234] border-[#2C3B59] text-slate-400 cursor-not-allowed'
                          }`}
                        >
                          {info.maxed || !Number.isFinite(info.cost)
                            ? 'MAX'
                            : `${stepLabel} · ${info.cost} XP`}
                        </button>
                      </div>
                    </div>
                  );
                })}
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
          {activeTab === 'calendar' && (
            <div className="space-y-2.5">
              {hasInProgressLock && !career.retired && (
                <div className="px-3 py-2 bg-[#1A2234] border border-amber-400/70 text-amber-200 text-xs font-bold">
                  {activeMidRace
                    ? `Resume or discard your saved ${activeMidRace.eventName} race (${midRaceRemainingKm} km left) before entering, lobbying, skipping other events, or entering the off-season.`
                    : 'Complete or abandon your active stage race above before entering, lobbying, skipping other events, or entering the off-season.'}
                </div>
              )}

              {!career.retired && !allEventsFinished && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#1A2234] border border-[#2C3B59]">
                  <div className="text-[11px] text-slate-300 leading-snug">
                    <span className="font-bold text-slate-100 tabular-nums">
                      {rebuildableFutureCount}
                    </span>{' '}
                    future {rebuildableFutureCount === 1 ? 'slot' : 'slots'} after{' '}
                    <span className="text-[#00E5FF] font-semibold">
                      {nextUpcomingEvent?.eventName ?? 'next event'}
                    </span>{' '}
                    can be refreshed with newly shipped or saved routes.
                  </div>
                  <button
                    type="button"
                    data-testid="career-update-future-calendar-btn"
                    disabled={!canUpdateFutureCalendar}
                    title={
                      canUpdateFutureCalendar
                        ? 'Rebuild remaining future calendar slots from the latest shipped and saved routes (keeps past events, next race, decisions, and training)'
                        : 'No future events remaining after your next race'
                    }
                    onClick={handlePreviewFutureCalendarUpdate}
                    className={`px-3 py-1.5 font-pixel text-[9px] font-bold border-2 inline-flex items-center gap-1.5 transition-colors ${
                      canUpdateFutureCalendar
                        ? 'bg-[#121824] border-[#00E5FF]/80 text-[#00E5FF] hover:bg-[#00E5FF] hover:text-[#121824] cursor-pointer'
                        : 'bg-[#121824]/60 border-[#2C3B59] text-slate-500 cursor-not-allowed'
                    }`}
                  >
                    <RefreshCw className="w-3 h-3" />
                    UPDATE FUTURE CALENDAR
                  </button>
                </div>
              )}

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
                      <div className="font-pixel text-[10px] text-[#FFD700] font-bold uppercase tracking-wide">
                        {calendarUpdatePreview.changes.length > 0
                          ? `Confirm Future Calendar Update (${calendarUpdatePreview.changes.length} ${calendarUpdatePreview.changes.length === 1 ? 'Change' : 'Changes'})`
                          : 'Future Calendar Already Up To Date'}
                      </div>
                      <div className="text-[11px] text-slate-300 mt-0.5">
                        Keeping{' '}
                        <span className="font-bold text-slate-100 tabular-nums">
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
                    <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                      {calendarUpdatePreview.changes.map((chg) => (
                        <div
                          key={`${chg.slotLabel}-${chg.eventId}`}
                          className="px-2.5 py-1.5 bg-[#121824] border border-[#2C3B59] text-[11px]"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                            <div className="flex flex-wrap items-baseline gap-1.5 min-w-0">
                              <span className="text-[10px] font-bold uppercase tracking-wider text-[#00E5FF] shrink-0">
                                {chg.slotLabel}
                              </span>
                              <span className="text-slate-400 line-through truncate max-w-[180px]">
                                {chg.oldEventName}
                              </span>
                              <span className="text-slate-500">→</span>
                              <span className="text-slate-100 font-bold">
                                {chg.newEventName}
                              </span>
                              {chg.oldStageCount !== chg.newStageCount && (
                                <span className="text-[10px] text-slate-400 tabular-nums">
                                  ({chg.oldStageCount} → {chg.newStageCount} stg)
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {chg.preservedDecision && (
                                <span className="text-[9.5px] font-bold uppercase tracking-wide text-emerald-300 border border-emerald-400/50 px-1.5 py-0.5 bg-emerald-500/10">
                                  Decision Kept
                                </span>
                              )}
                              {chg.preservedTraining && (
                                <span className="text-[9.5px] font-bold uppercase tracking-wide text-[#FFD700] border border-[#FFD700]/50 px-1.5 py-0.5 bg-[#FFD700]/10">
                                  Training Kept
                                </span>
                              )}
                            </div>
                          </div>
                          {chg.siblingChange && (
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              Parallel track:{' '}
                              <span className="line-through">
                                {chg.siblingChange.oldName ?? 'None'}
                              </span>{' '}
                              →{' '}
                              <span className="text-slate-200 font-semibold">
                                {chg.siblingChange.newName ?? 'None'}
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
                      className="px-3 py-1.5 bg-[#121824] border border-[#2C3B59] text-slate-200 hover:border-slate-400 font-pixel text-[9px] font-bold cursor-pointer"
                    >
                      {calendarUpdatePreview.changes.length > 0 ? 'CANCEL' : 'CLOSE'}
                    </button>
                    {calendarUpdatePreview.changes.length > 0 && (
                      <button
                        type="button"
                        data-testid="career-update-future-calendar-confirm"
                        onClick={handleConfirmFutureCalendarUpdate}
                        className="px-3.5 py-1.5 bg-[#FFD700] border-2 border-[#FFF3A0] text-[#121824] hover:bg-[#ffe13d] font-pixel text-[9px] font-bold cursor-pointer"
                      >
                        CONFIRM UPDATE
                      </button>
                    )}
                  </div>
                </div>
              )}

              {allEventsFinished && !career.retired && !hasInProgressLock && (
                <div className="p-3 bg-[#FFD700]/15 border-2 border-[#FFD700] flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-[#FFD700]">
                    All {career.seasonYear} events complete! Ready for Off-Season Aging, Transfers &amp; Contract Offers.
                  </div>
                  <button
                    type="button"
                    data-testid="career-start-offseason-btn"
                    onClick={handleTriggerOffSeason}
                    className="px-4 py-1.5 bg-[#FFD700] text-[#121824] font-pixel text-[10px] font-bold border-2 border-[#FFF3A0] cursor-pointer"
                  >
                    ENTER OFF-SEASON →
                  </button>
                </div>
              )}

              {career.schedule.map((item) => {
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
                    className={`p-3 border-2 flex flex-col gap-2 transition-colors ${
                      isResumableEvent
                        ? 'bg-[#1B2A44] border-[#00E5FF]'
                        : isNext
                          ? 'bg-[#1E2940] border-[#FFD700]'
                          : isPastEvent
                            ? 'bg-[#121824]/80 border-[#2C3B59]/80 hover:border-[#00E5FF]/80 hover:bg-[#162035] cursor-pointer focus:outline-none focus:border-[#00E5FF]'
                            : 'bg-[#1A2234] border-[#2C3B59]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 mb-0.5 text-[10px] font-bold">
                          {(() => {
                            if (item.kind === 'nationals' || item.kind === 'worlds') {
                              return (
                                <span className="px-1.5 py-0.5 bg-[#121824] border border-[#2C3B59] text-[#00E5FF]">
                                  {item.kind === 'nationals' ? 'NATIONALS' : 'WORLDS'}
                                </span>
                              );
                            }
                            const uciMeta = getUciCategoryMeta(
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
                            return (
                              <span
                                className={`px-1.5 py-0.5 border font-mono whitespace-nowrap ${uciMeta.badgeClass}`}
                              >
                                {uciMeta.label} · {uciMeta.uciCode}
                              </span>
                            );
                          })()}
                          <span className="px-1.5 py-0.5 bg-[#121824] border border-[#2C3B59] text-slate-300">
                            {item.stageCount} {item.stageCount === 1 ? 'DAY' : 'STAGES'}
                          </span>
                          {item.nominated ? (
                            <span className="px-1.5 py-0.5 bg-emerald-500/20 border border-emerald-400/70 text-emerald-200">
                              {item.mandatoryByDs ? 'DS MANDATORY' : 'NOMINATED'} · {item.assignedRole.toUpperCase()}
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 bg-slate-700/40 border border-slate-500 text-slate-300">
                              {item.kind === 'worlds' && !item.inviteEligible ? 'NOT QUALIFIED' : 'NOT SELECTED'}
                            </span>
                          )}
                          {isSavedMidRaceEvent && (
                            <span className="px-1.5 py-0.5 bg-[#00E5FF]/20 border border-[#00E5FF] text-[#00E5FF]">
                              SAVED · {midRaceRemainingKm} KM TO GO
                            </span>
                          )}
                          {isActiveTourEvent && isTourMidStage && (
                            <span className="px-1.5 py-0.5 bg-[#00E5FF]/20 border border-[#00E5FF] text-[#00E5FF]">
                              STAGE {tourStageNum} · {tourMidStageRemainingKm} KM TO GO
                            </span>
                          )}
                          {item.reconBuffActive && (
                            <span className="px-1.5 py-0.5 bg-[#FFD700]/20 border border-[#FFD700] text-[#FFD700]">
                              <Award className="w-3 h-3 inline mr-0.5" /> -0.002 m² RECON
                            </span>
                          )}
                        </div>
                        <div className="font-bold text-sm text-white truncate">
                          {item.eventName}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {item.status !== 'upcoming' ? (
                          <div className="flex items-center gap-1.5">
                            {matchedHistoryRecord && (
                              <span className="px-2 py-1 bg-[#121824] border border-[#00E5FF]/60 text-[#00E5FF] text-[10px] font-bold tabular-nums">
                                {formatOrdinalRank(matchedHistoryRecord.playerRank)}
                              </span>
                            )}
                            {!matchedHistoryRecord && item.completedSummary?.playerRank && (
                              <span className="px-2 py-1 bg-[#121824] border border-[#00E5FF]/60 text-[#00E5FF] text-[10px] font-bold tabular-nums">
                                {formatOrdinalRank(item.completedSummary.playerRank)}
                              </span>
                            )}
                            <span className="px-2 py-1 bg-[#121824] border border-emerald-400/60 text-emerald-300 text-[10px] font-bold flex items-center gap-1 uppercase">
                              <CheckCircle2 className="w-3 h-3" /> {item.status}
                            </span>
                            <button
                              type="button"
                              data-testid={`career-schedule-results-btn-${item.eventId}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                openPastEventResults();
                              }}
                              className="px-2.5 py-1 bg-[#00E5FF]/15 hover:bg-[#00E5FF]/30 border border-[#00E5FF]/70 text-[#00E5FF] text-[10px] font-bold cursor-pointer uppercase whitespace-nowrap"
                            >
                              {matchedHistoryRecord ? 'VIEW RESULTS' : 'SUMMARY'}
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
                            className="px-3 py-1.5 border-2 text-[11px] font-bold flex items-center gap-1 bg-[#FFD700] border-[#FFF3A0] text-[#121824] hover:bg-[#ffe13d] cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5" /> RESUME RACE ({midRaceRemainingKm} km)
                          </button>
                        ) : isActiveTourEvent && !career.retired ? (
                          <button
                            type="button"
                            data-testid={`career-calendar-resume-${item.eventId}`}
                            onClick={() => {
                              soundManager.playClick();
                              onResumeCareerStageRace?.();
                            }}
                            className="px-3 py-1.5 border-2 text-[11px] font-bold flex items-center gap-1 bg-[#FFD700] border-[#FFF3A0] text-[#121824] hover:bg-[#ffe13d] cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5" /> RESUME STAGE {tourStageNum}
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
                                className={`px-3 py-1.5 border-2 text-[11px] font-bold flex items-center gap-1 ${
                                  isNext && !hasInProgressLock
                                    ? 'bg-[#FFD700] border-[#FFF3A0] text-[#121824] hover:bg-[#ffe13d] cursor-pointer'
                                    : 'bg-[#121824] border-[#2C3B59] text-slate-500 cursor-not-allowed'
                                }`}
                              >
                                <Play className="w-3.5 h-3.5" /> ENTER RACE
                              </button>
                            )}
                            {!item.nominated && item.status === 'upcoming' && !career.retired && (
                              <button
                                type="button"
                                disabled={hasInProgressLock}
                                onClick={() => handleLobbyEnter(item)}
                                className="px-2.5 py-1.5 bg-[#00E5FF]/20 hover:bg-[#00E5FF]/35 border border-[#00E5FF] text-[#00E5FF] text-[10px] font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                LOBBY DS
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
                                className="px-2.5 py-1.5 bg-[#121824] hover:bg-[#243049] border border-[#2C3B59] text-slate-300 text-[10px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                <SkipForward className="w-3 h-3" /> SKIP / REST
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {skipPreview && (
                      <div className="p-2 bg-[#121824] border border-amber-400/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="text-slate-200">
                          {skipPreview.reason} Fatigue <b className="text-emerald-300">{skipPreview.fatigueDelta}</b> · DS Trust{' '}
                          <b className={(skipPreview.dsTrustDelta ?? 0) < 0 ? 'text-red-300' : 'text-emerald-300'}>
                            {skipPreview.dsTrustDelta}
                          </b>
                        </span>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleConfirmSkip(item)}
                            className="px-2.5 py-1 bg-amber-500 text-[#121824] font-bold text-[10px] cursor-pointer"
                          >
                            CONFIRM SKIP &amp; FAST-SIM
                          </button>
                          <button
                            type="button"
                            onClick={() => setSkipPreviewId(null)}
                            className="px-2 py-1 bg-[#1A2234] border border-[#2C3B59] text-slate-300 text-[10px] cursor-pointer"
                          >
                            CANCEL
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
                      <div className="mt-1 pt-2 border-t border-[#2C3B59]/70 space-y-1.5">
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
                          return (
                            <div
                              key={par.eventId}
                              data-testid={`career-parallel-card-${par.eventId}`}
                              className="px-2.5 py-1.5 bg-[#121824]/90 border border-[#2C3B59] flex flex-wrap items-center justify-between gap-2 text-[11px]"
                            >
                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                  Concurrent
                                </span>
                                <span
                                  className={`text-[10px] font-mono font-bold px-1.5 py-0.5 border whitespace-nowrap ${parMeta.badgeClass}`}
                                >
                                  {parMeta.uciCode}
                                </span>
                                <span className="font-semibold text-slate-200 truncate">
                                  {par.eventName}
                                </span>
                                <span className="text-[10px] text-slate-400">
                                  ({par.stageCount} {par.stageCount === 1 ? 'day' : 'st'})
                                </span>
                              </div>
                              {par.status === 'fast-simmed' ? (
                                <span className="text-[10px] text-emerald-300 font-mono">
                                  {par.winnerName
                                    ? `Won by ${par.winnerName}${par.winnerTeam ? ` (${par.winnerTeam})` : ''}`
                                    : 'Fast-simmed'}
                                </span>
                              ) : item.status === 'upcoming' && !career.retired ? (
                                <button
                                  type="button"
                                  data-testid={`career-switch-track-${par.eventId}`}
                                  disabled={hasInProgressLock}
                                  onClick={() => handleSwitchTrack(item, par.eventId)}
                                  className={`px-2 py-0.5 border text-[10px] font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap ${
                                    isMovingUp
                                      ? 'bg-[#00E5FF]/15 hover:bg-[#00E5FF]/30 border-[#00E5FF] text-[#00E5FF]'
                                      : 'bg-emerald-500/15 hover:bg-emerald-500/30 border-emerald-400/70 text-emerald-200'
                                  }`}
                                >
                                  {isMovingUp ? 'Lobby to Switch Track ↑' : 'Drop to Tune-Up ↓'}
                                </button>
                              ) : null}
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

          {/* TAB 3: TEAM TRAINING & Z2 LAB */}
          {activeTab === 'training' && (
            <div className="space-y-4">
              {hasInProgressLock && !career.retired && (
                <div
                  data-testid="career-training-saved-race-notice"
                  className="px-3 py-2 bg-[#1A2234] border border-amber-400/70 text-amber-200 text-xs font-bold"
                >
                  {activeMidRace
                    ? `Saved ${activeMidRace.eventName} (${midRaceRemainingKm} km left) is paused and frozen — all training rides stay unlocked (training rides cannot be saved mid-ride; XP, Trust & fatigue apply immediately).`
                    : isTourMidStage
                      ? `Active stage race (${activeTour!.eventName} · Stage ${tourCurrentStageIdx + 1}, ${tourMidStageRemainingKm} km left) is paused and frozen — all training rides stay unlocked (training rides cannot be saved mid-ride; XP, Trust & fatigue apply immediately).`
                      : `Active stage race (${activeTour!.eventName}) is paused between stages — all training rides stay unlocked (training rides cannot be saved mid-ride; XP, Trust & fatigue apply immediately).`}
                </div>
              )}

              <div className="p-3 bg-[#1A2234] border-2 border-[#00E5FF]/60 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-pixel text-[10px] text-[#00E5FF]">
                    CURRENT BLOCK · {currentBlockUsed} SESSION{currentBlockUsed === 1 ? '' : 'S'} USED
                  </div>
                  <div className="text-slate-200 mt-0.5">
                    Return Tier: <b className="text-[#FFD700]">{dimReturnLabel}</b> (resets after each race)
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-1">
                    {[20, 30, 45, 60].map((min) => (
                      <button
                        key={min}
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          setTrainingDurationMin(min);
                        }}
                        className={`px-2 py-1 border text-[11px] font-bold cursor-pointer ${
                          trainingDurationMin === min
                            ? 'bg-[#00E5FF] border-[#7DF9FF] text-[#121824]'
                            : 'bg-[#121824] border-[#2C3B59] text-slate-300'
                        }`}
                      >
                        {min}m
                      </button>
                    ))}
                  </div>
                  <label className="flex items-center gap-1.5 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rideWithLeader}
                      onChange={(e) => setRideWithLeader(e.target.checked)}
                    />
                    <Users className="w-3.5 h-3.5 text-[#FFD700]" />
                    <span>Ride w/ {squadLeaderName} (+Trust)</span>
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* Z2 Base */}
                {(() => {
                  const defaultZ2Route = resolveEventReconRoute(nextUpcomingEvent);
                  const isZ2Overridden = Boolean(
                    z2CourseOverride &&
                      nextUpcomingEvent &&
                      z2CourseOverride.eventId === nextUpcomingEvent.eventId
                  );
                  const activeZ2Route = isZ2Overridden ? z2CourseOverride!.route : defaultZ2Route;
                  return (
                    <div className="p-4 bg-[#1A2234] border-2 border-emerald-400/70 flex flex-col justify-between gap-3">
                      <div>
                        <div className="font-pixel text-xs text-emerald-300 mb-1">
                          TEAM Z2 BASE / COFFEE RIDE
                        </div>
                        <p className="text-xs text-slate-300">
                          Steady 55–75% CP endurance ride. Recovers fatigue when disciplined, awards CP XP + Team Chemistry Trust.
                        </p>
                        <div
                          data-testid="career-z2-course-row"
                          className="mt-2.5 flex items-center justify-between gap-2 p-2 bg-[#121824] border border-emerald-400/40"
                        >
                          <div className="min-w-0 text-[11px] leading-tight">
                            <span className="text-slate-400 block text-[10px] uppercase font-mono">
                              Course · {isZ2Overridden ? 'Custom' : 'Next Race'}
                            </span>
                            <span className="font-bold text-slate-100 truncate block">
                              {activeZ2Route?.name ?? nextUpcomingEvent?.eventName ?? 'No upcoming event'}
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
                          className="mt-2 flex items-start gap-2 p-2 bg-[#121824] border border-emerald-400/40 cursor-pointer"
                          title="Free-flowing race pack — no locked lanes; bots modulate speed to your 5s power to keep you in Z2"
                        >
                          <input
                            type="checkbox"
                            data-testid="career-z2-bot-erg-toggle"
                            checked={botErgEnabled}
                            onChange={(e) => {
                              soundManager.playClick();
                              setBotErgEnabled(e.target.checked);
                            }}
                            className="mt-0.5 accent-emerald-400"
                          />
                          <span className="text-[11px] leading-tight">
                            <span className="font-bold text-emerald-200 block">
                              Bot ERG Pacing
                            </span>
                            <span className="text-slate-400 text-[10px]">
                              Free-flowing race pack — no locked lanes; bots modulate speed to your 5s power to keep you in Z2.
                            </span>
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
                        className="w-full py-2 bg-emerald-400 hover:bg-emerald-300 text-[#121824] font-pixel text-[10px] font-bold cursor-pointer disabled:opacity-50"
                      >
                        LAUNCH Z2 RIDE ({trainingDurationMin}m) →
                      </button>
                    </div>
                  );
                })()}

                {/* Chaingang */}
                <div className="p-4 bg-[#1A2234] border-2 border-[#00E5FF]/70 flex flex-col justify-between gap-3">
                  <div>
                    <div className="font-pixel text-xs text-[#00E5FF] mb-1">
                      TEAM CHAINGANG
                    </div>
                    <p className="text-xs text-slate-300">
                      High-tempo rotating paceline. Earn W&apos; &amp; Flex XP plus Through-and-Off rotation micro-objectives.
                    </p>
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
                    className="w-full py-2 bg-[#00E5FF] hover:bg-[#33ecff] text-[#121824] font-pixel text-[10px] font-bold cursor-pointer disabled:opacity-50"
                  >
                    LAUNCH CHAINGANG ({trainingDurationMin}m) →
                  </button>
                </div>

                {/* Structured Workout */}
                <div className="p-4 bg-[#1A2234] border-2 border-orange-400/70 flex flex-col justify-between gap-3">
                  <div>
                    <div className="font-pixel text-xs text-orange-300 mb-1.5">
                      STRUCTURED WORKOUT
                    </div>
                    <div className="flex flex-wrap gap-1.5 mb-2">
                      {([
                        { id: 'intervals_threshold', label: 'Threshold (CP)' },
                        { id: 'intervals_vo2', label: "VO2 (W')" },
                        { id: 'intervals_sprint', label: 'Sprint' },
                      ] as const).map((w) => (
                        <button
                          key={w.id}
                          type="button"
                          onClick={() => setWorkoutType(w.id)}
                          className={`px-2 py-1 border text-[10px] font-bold cursor-pointer ${
                            workoutType === w.id
                              ? 'bg-orange-400 text-[#121824] border-orange-200'
                              : 'bg-[#121824] text-slate-300 border-[#2C3B59]'
                          }`}
                        >
                          {w.label}
                        </button>
                      ))}
                    </div>
                    <p className="text-xs text-slate-300">
                      Focused interval target earning high specific XP into your selected energy system.
                    </p>
                    <div className="mt-2 px-2 py-1 bg-[#121824] border border-[#00E5FF]/40 text-[10px] text-[#7DF9FF]">
                      <b>Team Companion Escort:</b> teammates match your ERG/workout pace without forcing paceline pulls.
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
                    className="w-full py-2 bg-orange-400 hover:bg-orange-300 text-[#121824] font-pixel text-[10px] font-bold cursor-pointer disabled:opacity-50"
                  >
                    LAUNCH WORKOUT ({trainingDurationMin}m) →
                  </button>
                </div>

                {/* Course Recon */}
                <div className="p-4 bg-[#1A2234] border-2 border-[#FFD700]/75 flex flex-col justify-between gap-3">
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <div className="font-pixel text-xs text-[#FFD700]">
                        COURSE RECON RIDE
                      </div>
                    </div>
                    <div className="inline-block px-1.5 py-0.5 mb-2 bg-[#121824] border border-emerald-400/60 text-[10px] font-bold text-emerald-200">
                      Bot ERG Only · Full Course · Race Squad
                    </div>
                    <p className="text-xs text-slate-300 leading-relaxed">
                      Preview <b>{nextUpcomingEvent?.eventName ?? 'Next Event'}</b> with your race squad.
                      5m ramp 50%→70% CP, then repeating 3m @ 88% / 3m @ 70% until you finish the course.
                      Bank a <b className="text-[#FFD700]">-0.002 m² CdA Buff</b> at 15m (≥75% in-zone).
                      Longer rides earn more XP with zero fatigue.
                    </p>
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
                    className="w-full py-2 bg-[#FFD700] hover:bg-[#ffe13d] text-[#121824] font-pixel text-[10px] font-bold cursor-pointer disabled:opacity-50"
                  >
                    LAUNCH RECON →
                  </button>
                </div>

                {/* Team Shootout (Career-Only) */}
                {(() => {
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

                  return (
                    <div
                      data-testid="career-team-shootout-card"
                      className="p-4 bg-[#1A2234] border-2 border-rose-400/80 md:col-span-2 flex flex-col gap-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="font-pixel text-xs text-rose-300 flex items-center gap-1.5 mb-1">
                            <Flag className="w-3.5 h-3.5" />
                            TEAM SHOOTOUT
                          </div>
                          <p className="text-xs text-slate-300">
                            Every-man-for-himself scratch race against all {teammates.length} current teammates over the full course. No team controls, no tactics, no saving, zero fatigue.
                          </p>
                        </div>
                        <div className="text-[10px] font-mono text-slate-300 whitespace-nowrap tabular-nums">
                          {fullSquad.length} riders
                          <span className="mx-1.5 text-slate-600">·</span>
                          Bib <b className="text-rose-200">{playerPred?.bibLabel ?? '01'}</b>
                          <span className="mx-1.5 text-slate-600">·</span>
                          Base <b className="text-white">{projectedMeetXp} XP</b>
                          {shootoutBlockMult < 1 && (
                            <span className="text-amber-300 ml-1">({shootoutBlockMult}× block)</span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 p-2 bg-[#121824] border border-rose-400/40">
                        <div className="min-w-0 text-[11px] leading-tight">
                          <span className="text-slate-400 block text-[10px] font-mono">
                            {shootoutCourseOverride ? 'Selected Course' : 'Course'} · {shootoutEval?.archetypeLabel ?? 'All-Round'}
                          </span>
                          <span className="font-bold text-slate-100 truncate block">
                            {activeShootoutRoute?.name ?? 'Select a course'}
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
                          className="max-h-52 overflow-y-auto border border-[#2C3B59] bg-[#121824]"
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
                                  <td className="py-1 px-2.5">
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
                          className="px-4 py-2 bg-rose-400 hover:bg-rose-300 text-[#121824] font-pixel text-[10px] font-bold cursor-pointer disabled:opacity-50 whitespace-nowrap"
                        >
                          LAUNCH SHOOTOUT →
                        </button>
                      </div>
                    </div>
                  );
                })()}
              </div>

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

          {/* TAB 4: STANDINGS, WORLD NEWS & OFF-SEASON CONTRACTS */}
          {activeTab === 'standings' && (
            <div className="space-y-4">
              {/* Off-Season Contracts */}
              {career.pendingContractOffers && career.pendingContractOffers.length > 0 && !career.retired && (
                <div className="p-3 bg-[#1A2234] border-2 border-[#FFD700] space-y-2.5">
                  <div className="font-pixel text-xs text-[#FFD700] flex items-center gap-1.5">
                    <Zap className="w-4 h-4" />
                    {career.seasonYear + 1} OFF-SEASON CONTRACT OFFERS
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {career.pendingContractOffers.map((offer) => (
                      <div
                        key={offer.id}
                        className="p-3 bg-[#121824] border-2 border-[#2C3B59] hover:border-[#00E5FF] flex flex-col justify-between gap-2"
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2 text-[10px] font-bold mb-1">
                            <span className="px-1.5 py-0.5 bg-[#A855F7]/20 border border-[#D8B4FE]/60 text-[#E9D5FF] uppercase">
                              {offer.offerType}
                            </span>
                            <span className="text-[#00E5FF]">
                              Tier {offer.teamTier} · -{offer.aeroBonus.toFixed(3)} m²
                            </span>
                          </div>
                          <div className="font-bold text-sm text-white">{offer.team}</div>
                          <div className="text-[11px] text-[#FFD700] mt-0.5">
                            {offer.promisedRole.toUpperCase()} · Start Trust {offer.startingDsTrust} · {offer.years} yr
                          </div>
                          <p className="text-[11px] text-slate-300 mt-1">{offer.pitch}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleAcceptOffer(offer)}
                          className="w-full py-1.5 bg-[#FFD700] hover:bg-[#ffe13d] text-[#121824] font-pixel text-[10px] font-bold cursor-pointer"
                        >
                          SIGN WITH {offer.team.toUpperCase()}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Standings */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="bg-[#1A2234] border-2 border-[#2C3B59] p-3">
                  <div className="font-pixel text-[10px] text-[#FFD700] mb-2">
                    INDIVIDUAL UCI STANDINGS (TOP 15)
                  </div>
                  <div className="space-y-1 text-xs max-h-[260px] overflow-y-auto cp-scrollbar">
                    {riderStandings.slice(0, 15).map((r, i) => (
                      <div
                        key={r.riderId}
                        className={`px-2 py-1 flex items-center justify-between gap-2 ${
                          r.riderId === career.playerRiderId
                            ? 'bg-[#A855F7]/25 border border-[#D8B4FE]'
                            : 'bg-[#121824]'
                        }`}
                      >
                        <span className="truncate">
                          <b className="text-slate-400 mr-1.5">#{i + 1}</b>
                          {getCountryFlag(r.nationality)} {r.riderName}
                        </span>
                        <span className="text-[#00E5FF] font-bold tabular-nums shrink-0">
                          {r.points} pts
                        </span>
                      </div>
                    ))}
                    {riderStandings.length === 0 && (
                      <div className="text-slate-400 text-xs py-4 text-center">
                        Complete or skip your first race to populate UCI standings.
                      </div>
                    )}
                  </div>
                </div>

                <div className="bg-[#1A2234] border-2 border-[#2C3B59] p-3">
                  <div className="font-pixel text-[10px] text-[#00E5FF] mb-2">
                    TEAM UCI STANDINGS (TOP 12)
                  </div>
                  <div className="space-y-1 text-xs max-h-[260px] overflow-y-auto cp-scrollbar">
                    {teamStandings.slice(0, 12).map((t, i) => (
                      <div
                        key={t.teamName}
                        className={`px-2 py-1 flex items-center justify-between gap-2 ${
                          t.teamName === career.currentTeam
                            ? 'bg-[#FFD700]/15 border border-[#FFD700]'
                            : 'bg-[#121824]'
                        }`}
                      >
                        <span className="truncate">
                          <b className="text-slate-400 mr-1.5">#{i + 1}</b>
                          {t.teamName}
                        </span>
                        <span className="text-[#FFD700] font-bold tabular-nums shrink-0">
                          {t.points} pts
                        </span>
                      </div>
                    ))}
                    {teamStandings.length === 0 && (
                      <div className="text-slate-400 text-xs py-4 text-center">
                        No team points recorded yet this season.
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* World News & History */}
              {(career.lastOffSeasonNews || career.careerHistory.length > 0) && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {career.lastOffSeasonNews && (
                    <div className="bg-[#1A2234] border-2 border-[#2C3B59] p-3 text-xs space-y-1.5">
                      <div className="font-pixel text-[10px] text-[#D8B4FE]">
                        {career.lastOffSeasonNews.seasonYear} WORLD NEWS
                      </div>
                      <div className="text-slate-300">
                        {career.lastOffSeasonNews.retiredCount} Retirements · {career.lastOffSeasonNews.regensCount} Neo-Pro Regens · {career.lastOffSeasonNews.transfersCount} Transfers
                      </div>
                      <ul className="list-disc list-inside text-[11px] text-slate-300 space-y-0.5">
                        {career.lastOffSeasonNews.headlines.map((h, i) => (
                          <li key={i}>{h}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {career.careerHistory.length > 0 && (
                    <div className="bg-[#1A2234] border-2 border-[#2C3B59] p-3 text-xs space-y-1.5">
                      <div className="font-pixel text-[10px] text-[#FFD700]">
                        CAREER HISTORY
                      </div>
                      {career.careerHistory.map((h) => (
                        <div
                          key={h.seasonYear}
                          className="px-2 py-1 bg-[#121824] flex flex-wrap justify-between gap-2"
                        >
                          <span>
                            <b>{h.seasonYear}</b> · {h.team} (T{h.teamTier})
                          </span>
                          <span className="text-[#FFD700] tabular-nums">
                            {h.endRating.toFixed(1)}★ · {h.wins}W · {h.uciPoints}pts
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
    </div>
  );
};
