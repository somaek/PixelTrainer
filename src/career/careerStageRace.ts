/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  applyCareerXpPayout,
  computeCareerRiderRating,
  EFFECTIVE_CDA_FLOOR,
  getEffectiveCda,
  toTourDivision,
  type CareerXpPayoutResult,
  type StatKey,
} from './careerProgression.ts';
import {
  materializeWorldRoster,
  type CareerActiveStageRaceState,
  type CareerSaveState,
  type CareerSeasonSummary,
  type CareerStageDebriefEntry,
} from './careerState.ts';
import {
  fastSimEvent,
  refreshWorldsEligibility,
  settleCareerBlockSiblings,
} from './careerCalendarAndFastSim.ts';
import {
  gradeRaceExecution,
  type DsExecutionTrackerState,
  type RaceExecutionGradeResult,
  type RaceExecutionOutcome,
} from './dsExecutionGrader.ts';
import { runOffSeasonWorldTick } from './worldEvolution.ts';
import { generateOffSeasonOffers } from './contractEngine.ts';
import {
  BASE_W_PRIME_JOULES,
  getTeamPalette,
  resolveCanonicalRiderId,
} from '../game/roster.ts';
import type { ProRiderDefinition } from '../game/rosterData.ts';
import {
  SEASON_POINTS_TOP_10,
  SEASON_POINTS_TOP_30,
  SEASON_POINTS_TOP_40,
  SEASON_RECOVERY_REST_DAY,
  SEASON_RECOVERY_STAGE_OVERNIGHT,
  computeEffectivePhysiologyForFatigue,
  computeScaledSeasonPoints,
  computeStageLoad,
} from '../game/season.ts';
import {
  computeOvernightStartingGlycogenPct,
  getSortedGcStandings,
  getSortedKomStandings,
  getSortedSprintStandings,
} from '../game/stageRace.ts';
import type {
  RiderState,
  SeasonCalendarEvent,
  SeasonRiderStanding,
  SeasonSaveData,
  SeasonTeamStanding,
  StageRaceSaveData,
  StageRaceTeamRole,
  TourStageResult,
} from '../game/types.ts';

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export interface CareerStageOvernightRecoveryResult {
  nextFatigue: number;
  fatigueDelta: number; // -5 regular stage, -15 Grand Tour rest day
  overnightGlycogenPct: number; // 80..100
  startingGlycogenFraction: number; // 0.80..1.00
  isRestDay: boolean;
}

export interface CreateCareerActiveStageRaceParams {
  eventId: string;
  eventName: string;
  totalStages: number;
  assignedRole: StageRaceTeamRole;
  reconBuffActive: boolean;
  competitionMultiplier: 1 | 1.5 | 2 | 4;
  preRaceRatingRank: number;
  fieldSize: number;
  expectedRank: number;
  stageRaceSave: StageRaceSaveData;
}

export interface SettleCareerStageParams {
  career: CareerSaveState;
  activeStageRace: CareerActiveStageRaceState;
  trackerState: DsExecutionTrackerState;
  outcome: RaceExecutionOutcome;
  updatedStageRaceSave: StageRaceSaveData;
  stageResult: TourStageResult;
  playerEndingGlycogenPct: number; // 0..100
  playerTotalWPrimeBurned?: number;
  playerBaseWPrimeMax?: number;
  endingGlycogenByRiderId?: Record<string, number>; // 0..100
  trainingFocus?: StatKey;
  liveRoster: ReadonlyArray<ProRiderDefinition>;
  baseRoster?: ReadonlyArray<ProRiderDefinition>;
}

export interface CareerTourFinaleResult {
  updatedCareer: CareerSaveState;
  playerGcRank: number;
  playerGcPoints: number;
  wonGc: boolean;
  wonSprintJersey: boolean;
  wonKomJersey: boolean;
  finaleRepBonus: number;
  finaleBonusXp: number;
  offSeasonReady: boolean;
  classificationSummary: string;
}

export interface SettleCareerStageResult {
  updatedCareer: CareerSaveState;
  activeStageRace: CareerActiveStageRaceState | null;
  updatedStageRaceSave: StageRaceSaveData;
  stageDebrief: CareerStageDebriefEntry;
  graded: RaceExecutionGradeResult;
  payout: CareerXpPayoutResult;
  recovery: CareerStageOvernightRecoveryResult;
  isFinalStage: boolean;
  finaleResult: CareerTourFinaleResult | null;
}

/**
 * Grand Tour Rest Day occurs strictly after Stage 5 of an 8+ stage race (10-stage Grand Tour).
 */
export function isGrandTourRestDayAfterStage(
  completedStageNumber: number,
  totalStages: number
): boolean {
  return totalStages >= 8 && completedStageNumber === 5 && completedStageNumber < totalStages;
}

/**
 * Applies Season Mode overnight recovery rules for Career Stage Races:
 * - Regular stage-to-stage overnight: -5 fatigue, <25% ending glycogen triggers 80%..100% carry-over.
 * - Grand Tour Rest Day (after Stage 5 of 10-stage tour): -15 fatigue, 100% glycogen reset.
 */
export function applyCareerStageOvernightRecovery(
  currentFatigue: number,
  endingGlycogenPct: number,
  isRestDayAfterStage: boolean
): CareerStageOvernightRecoveryResult {
  const safeFatigue = Number.isFinite(currentFatigue) ? currentFatigue : 0;
  const clampedEndingGlycogen = clamp(
    Number.isFinite(endingGlycogenPct) ? endingGlycogenPct : 100,
    0,
    100
  );
  const recoveryAmount = isRestDayAfterStage
    ? SEASON_RECOVERY_REST_DAY
    : SEASON_RECOVERY_STAGE_OVERNIGHT;
  const nextFatigue = clamp(
    Math.round((safeFatigue - recoveryAmount) * 100) / 100,
    0,
    100
  );
  const startingGlycogenFraction = isRestDayAfterStage
    ? 1.0
    : computeOvernightStartingGlycogenPct(clampedEndingGlycogen / 100);
  const overnightGlycogenPct = Math.round(startingGlycogenFraction * 1000) / 10;

  return {
    nextFatigue,
    fatigueDelta: -recoveryAmount,
    overnightGlycogenPct,
    startingGlycogenFraction,
    isRestDay: isRestDayAfterStage,
  };
}

export function createCareerActiveStageRace(
  params: CreateCareerActiveStageRaceParams
): CareerActiveStageRaceState {
  return {
    eventId: params.eventId,
    eventName: params.eventName,
    stageIndex: 0,
    totalStages: Math.max(1, params.totalStages),
    assignedRole: params.assignedRole,
    reconBuffActive: params.reconBuffActive,
    competitionMultiplier: params.competitionMultiplier,
    preRaceRatingRank: params.preRaceRatingRank,
    fieldSize: params.fieldSize,
    expectedRank: params.expectedRank,
    stageRaceSave: params.stageRaceSave,
    midStageDsTrackerState: null,
    accumulatedXp: 0,
    accumulatedTrustDelta: 0,
    accumulatedRepDelta: 0,
    stageDebriefs: [],
    overnightGlycogenPct: 100,
  };
}

function buildRiderStandingEntry(params: {
  riderId: string;
  riderName: string;
  teamName: string;
  nationality: string;
  jerseyColor: string;
  rating: number;
  phenotype: string;
  isUserTeam: boolean;
}): SeasonRiderStanding {
  return {
    riderId: params.riderId,
    riderName: params.riderName,
    teamName: params.teamName,
    nationality: params.nationality || 'USA',
    jerseyColor: params.jerseyColor,
    rating: params.rating,
    phenotype: params.phenotype,
    points: 0,
    stageWins: 0,
    classicWins: 0,
    monumentWins: 0,
    gcWins: 0,
    sprintJerseys: 0,
    komJerseys: 0,
    podiums: 0,
    eventsEntered: 0,
    isUserTeam: params.isUserTeam,
  };
}

function buildTeamStandingEntry(params: {
  teamName: string;
  jerseyColor: string;
  accentColor: string;
  isUserTeam: boolean;
}): SeasonTeamStanding {
  return {
    teamName: params.teamName,
    jerseyColor: params.jerseyColor,
    accentColor: params.accentColor,
    points: 0,
    stageWins: 0,
    classicWins: 0,
    monumentWins: 0,
    gcWins: 0,
    sprintJerseys: 0,
    komJerseys: 0,
    podiums: 0,
    isUserTeam: params.isUserTeam,
  };
}

function resolveCanonicalOrId(id: string, playerRiderId: string): string {
  if (id === playerRiderId) return playerRiderId;
  return resolveCanonicalRiderId(id);
}

function applyStagePointsToSeasonState(
  seasonState: SeasonSaveData | null,
  stageResult: TourStageResult,
  multiplier: 1 | 1.5 | 2 | 4,
  userTeam: string,
  playerRiderId: string,
  tourDiv: 'mens' | 'womens'
): SeasonSaveData | null {
  if (!seasonState) return null;
  const nextRiderStandings: Record<string, SeasonRiderStanding> = {
    ...seasonState.riderStandings,
  };
  const nextTeamStandings: Record<string, SeasonTeamStanding> = {
    ...seasonState.teamStandings,
  };

  for (let i = 0; i < Math.min(stageResult.finishers.length, SEASON_POINTS_TOP_10.length); i++) {
    const fin = stageResult.finishers[i];
    const basePts = SEASON_POINTS_TOP_10[i];
    if (!basePts || basePts <= 0) continue;
    const pts = computeScaledSeasonPoints(basePts, multiplier);
    const rid = fin.isPlayer ? playerRiderId : resolveCanonicalOrId(fin.riderId, playerRiderId);
    const isWin = i === 0;
    const isPod = i < 3;
    const prevR =
      nextRiderStandings[rid] ??
      buildRiderStandingEntry({
        riderId: rid,
        riderName: fin.name,
        teamName: fin.team,
        nationality: fin.nationality || 'USA',
        jerseyColor: fin.jerseyColor,
        rating: 75,
        phenotype: 'All-Rounder',
        isUserTeam: fin.team === userTeam,
      });

    nextRiderStandings[rid] = {
      ...prevR,
      points: prevR.points + pts,
      stageWins: prevR.stageWins + (isWin ? 1 : 0),
      podiums: prevR.podiums + (isPod ? 1 : 0),
      eventsEntered: prevR.eventsEntered + (stageResult.stageNumber === 1 ? 1 : 0),
    };

    const pal = getTeamPalette(fin.team, tourDiv);
    const prevT =
      nextTeamStandings[fin.team] ??
      buildTeamStandingEntry({
        teamName: fin.team,
        jerseyColor: fin.jerseyColor || pal.jersey,
        accentColor: pal.accent,
        isUserTeam: fin.team === userTeam,
      });
    nextTeamStandings[fin.team] = {
      ...prevT,
      points: prevT.points + pts,
      stageWins: prevT.stageWins + (isWin ? 1 : 0),
      podiums: prevT.podiums + (isPod ? 1 : 0),
    };
  }

  return {
    ...seasonState,
    riderStandings: nextRiderStandings,
    teamStandings: nextTeamStandings,
    updatedAt: Date.now(),
  };
}

function awardClassificationPoints(params: {
  nextRiderStandings: Record<string, SeasonRiderStanding>;
  nextTeamStandings: Record<string, SeasonTeamStanding>;
  standings: ReturnType<typeof getSortedGcStandings>;
  curve: readonly number[];
  category: 'gc' | 'sprint' | 'kom';
  multiplier: 1 | 1.5 | 2 | 4;
  userTeam: string;
  playerRiderId: string;
  tourDiv: 'mens' | 'womens';
}): void {
  const {
    nextRiderStandings,
    nextTeamStandings,
    standings,
    curve,
    category,
    multiplier,
    userTeam,
    playerRiderId,
    tourDiv,
  } = params;

  for (let i = 0; i < Math.min(standings.length, curve.length); i++) {
    const st = standings[i];
    const basePts = curve[i];
    if (!basePts || basePts <= 0) continue;
    const pts = computeScaledSeasonPoints(basePts, multiplier);
    const rid = st.isPlayer
      ? playerRiderId
      : resolveCanonicalOrId(st.proId || st.riderId, playerRiderId);
    const teamName = st.team || 'WorldTour';
    const pal = getTeamPalette(teamName, tourDiv);
    const isWin = i === 0;
    const isPod = i < 3;

    const prevR =
      nextRiderStandings[rid] ??
      buildRiderStandingEntry({
        riderId: rid,
        riderName: st.riderName,
        teamName,
        nationality: st.nationality || 'USA',
        jerseyColor: st.jerseyColor || pal.jersey,
        rating: st.rating ?? 75,
        phenotype: st.phenotype || 'All-Rounder',
        isUserTeam: teamName === userTeam,
      });

    nextRiderStandings[rid] = {
      ...prevR,
      points: prevR.points + pts,
      gcWins: prevR.gcWins + (category === 'gc' && isWin ? 1 : 0),
      sprintJerseys: prevR.sprintJerseys + (category === 'sprint' && isWin ? 1 : 0),
      komJerseys: prevR.komJerseys + (category === 'kom' && isWin ? 1 : 0),
      podiums: prevR.podiums + (category === 'gc' && isPod ? 1 : 0),
    };

    const prevT =
      nextTeamStandings[teamName] ??
      buildTeamStandingEntry({
        teamName,
        jerseyColor: st.jerseyColor || pal.jersey,
        accentColor: pal.accent,
        isUserTeam: teamName === userTeam,
      });
    nextTeamStandings[teamName] = {
      ...prevT,
      points: prevT.points + pts,
      gcWins: prevT.gcWins + (category === 'gc' && isWin ? 1 : 0),
      sprintJerseys: prevT.sprintJerseys + (category === 'sprint' && isWin ? 1 : 0),
      komJerseys: prevT.komJerseys + (category === 'kom' && isWin ? 1 : 0),
      podiums: prevT.podiums + (category === 'gc' && isPod ? 1 : 0),
    };
  }
}

function buildRiderPointsLookup(seasonState: SeasonSaveData | null): Record<string, number> {
  const lookup: Record<string, number> = {};
  if (!seasonState) return lookup;
  for (const [rid, st] of Object.entries(seasonState.riderStandings)) {
    lookup[rid] = st.points;
  }
  return lookup;
}

/**
 * Settles the final classifications (GC, Sprint, KOM) of a Career Stage Race or Grand Tour,
 * consumes the Recon buff, clears activeCareerStageRace, refreshes Worlds eligibility,
 * and auto-generates Off-Season aging/transfers/contracts if it was the final calendar event.
 */
export function settleCareerTourFinale(params: {
  career: CareerSaveState;
  completedStageRace: CareerActiveStageRaceState;
  liveRoster: ReadonlyArray<ProRiderDefinition>;
  baseRoster?: ReadonlyArray<ProRiderDefinition>;
}): CareerTourFinaleResult {
  const { career, completedStageRace, liveRoster, baseRoster } = params;
  const tourDiv = toTourDivision(career.division);
  const statsList = Object.values(completedStageRace.stageRaceSave.riderStats);
  const gcStandings = getSortedGcStandings(statsList);
  const sprintStandings = getSortedSprintStandings(statsList).filter(
    (s) => s.sprintPoints > 0
  );
  const komStandings = getSortedKomStandings(statsList).filter(
    (s) => s.komPoints > 0
  );

  const isGrandTour = completedStageRace.totalStages >= 8;
  const gcCurve = isGrandTour ? SEASON_POINTS_TOP_40 : SEASON_POINTS_TOP_30;
  const mult = completedStageRace.competitionMultiplier;

  let nextSeasonState = career.activeSeasonState;
  if (nextSeasonState) {
    const nextRiderStandings: Record<string, SeasonRiderStanding> = {
      ...nextSeasonState.riderStandings,
    };
    const nextTeamStandings: Record<string, SeasonTeamStanding> = {
      ...nextSeasonState.teamStandings,
    };

    awardClassificationPoints({
      nextRiderStandings,
      nextTeamStandings,
      standings: gcStandings,
      curve: gcCurve,
      category: 'gc',
      multiplier: mult,
      userTeam: career.currentTeam,
      playerRiderId: career.playerRiderId,
      tourDiv,
    });
    awardClassificationPoints({
      nextRiderStandings,
      nextTeamStandings,
      standings: sprintStandings,
      curve: SEASON_POINTS_TOP_10,
      category: 'sprint',
      multiplier: mult,
      userTeam: career.currentTeam,
      playerRiderId: career.playerRiderId,
      tourDiv,
    });
    awardClassificationPoints({
      nextRiderStandings,
      nextTeamStandings,
      standings: komStandings,
      curve: SEASON_POINTS_TOP_10,
      category: 'kom',
      multiplier: mult,
      userTeam: career.currentTeam,
      playerRiderId: career.playerRiderId,
      tourDiv,
    });

    nextSeasonState = {
      ...nextSeasonState,
      riderStandings: nextRiderStandings,
      teamStandings: nextTeamStandings,
      updatedAt: Date.now(),
    };
  }

  const isPlayerEntry = (s: { isPlayer?: boolean; riderId: string; proId?: string }) =>
    Boolean(s.isPlayer || s.riderId === career.playerRiderId || s.proId === career.playerRiderId);

  const playerGcIdx = gcStandings.findIndex(isPlayerEntry);
  const playerGcRank = playerGcIdx >= 0 ? playerGcIdx + 1 : Math.max(1, gcStandings.length);
  const wonGc = playerGcRank === 1;
  const wonSprintJersey = sprintStandings.length > 0 && isPlayerEntry(sprintStandings[0]);
  const wonKomJersey = komStandings.length > 0 && isPlayerEntry(komStandings[0]);

  const baseGcPts = playerGcIdx >= 0 && playerGcIdx < gcCurve.length ? gcCurve[playerGcIdx] : 0;
  const playerGcPoints = baseGcPts > 0 ? computeScaledSeasonPoints(baseGcPts, mult) : 0;

  let finaleRepBonus = 0;
  let finaleBonusXp = 0;
  if (wonGc) {
    finaleRepBonus += Math.round((18 * mult) / 1.5);
    finaleBonusXp += 140;
  } else if (playerGcRank <= 3) {
    finaleRepBonus += 10;
    finaleBonusXp += 80;
  } else if (playerGcRank <= 10) {
    finaleRepBonus += 5;
    finaleBonusXp += 40;
  }
  if (wonSprintJersey) {
    finaleRepBonus += 6;
    finaleBonusXp += 50;
  }
  if (wonKomJersey) {
    finaleRepBonus += 6;
    finaleBonusXp += 50;
  }
  finaleRepBonus = clamp(finaleRepBonus, 0, 40);

  const bonusStat: StatKey = career.trainingFocus || 'criticalPower';
  const bonusSpecificXp = Math.round(finaleBonusXp * 0.4);
  const bonusFlexXp = finaleBonusXp - bonusSpecificXp;

  const racedIds = completedStageRace.stageRaceSave.lockedRoster.flatMap((r) =>
    r.proId && r.proId !== r.id ? [r.id, r.proId] : [r.id]
  );
  const formatGap = (sec: number): string => {
    const safe = Math.max(0, Math.round(sec));
    if (safe <= 0) return '—';
    const hrs = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const remSec = safe % 60;
    if (hrs > 0) return `+${hrs}:${String(mins).padStart(2, '0')}:${String(remSec).padStart(2, '0')}`;
    return `+${mins}:${String(remSec).padStart(2, '0')}`;
  };
  const leaderGcNetSec =
    gcStandings.length > 0
      ? gcStandings[0].stageTimeSumSec - gcStandings[0].bonusSeconds
      : 0;
  const playerGcEntry = playerGcIdx >= 0 ? gcStandings[playerGcIdx] : undefined;
  const playerGcNetSec = playerGcEntry
    ? playerGcEntry.stageTimeSumSec - playerGcEntry.bonusSeconds
    : undefined;
  const completedStageSummary = {
    completedAt: Date.now(),
    isFastSimmed: false,
    isStageRace: true,
    stagesCompleted: completedStageRace.totalStages,
    fieldSize: gcStandings.length,
    playerRank: playerGcRank,
    ...(typeof playerGcNetSec === 'number'
      ? {
          playerFinishTimeSec: Math.max(0, playerGcNetSec),
          playerDeltaText:
            playerGcRank === 1 ? '—' : formatGap(playerGcNetSec - leaderGcNetSec),
        }
      : {}),
    ...(gcStandings[0]
      ? {
          winnerName: gcStandings[0].riderName,
          winnerTeam: gcStandings[0].team,
        }
      : {}),
    topFinishers: gcStandings.slice(0, 10).map((s, idx) => {
      const netSec = Math.max(0, s.stageTimeSumSec - s.bonusSeconds);
      return {
        rank: idx + 1,
        riderId: s.riderId,
        name: s.riderName,
        team: s.team,
        nationality: s.nationality,
        jerseyColor: s.jerseyColor,
        finishTimeSec: netSec,
        deltaText: idx === 0 ? '—' : formatGap(netSec - leaderGcNetSec),
        isPlayer: isPlayerEntry(s),
      };
    }),
  };

  const siblingSettlement = settleCareerBlockSiblings({
    career: {
      schedule: career.schedule.map((s) =>
        s.eventId === completedStageRace.eventId
          ? {
              ...s,
              status: 'completed' as const,
              playerDecision: 'enter' as const,
              reconBuffActive: false,
              completedSummary: completedStageSummary,
            }
          : s
      ),
      activeSeasonState: nextSeasonState,
      playerRiderId: career.playerRiderId,
      currentTeam: career.currentTeam,
      division: career.division,
      seasonYear: career.seasonYear,
    },
    blockEventId: completedStageRace.eventId,
    liveRoster,
    excludedRiderIds: racedIds,
  });
  nextSeasonState = siblingSettlement.activeSeasonState;

  const riderPtsLookup = buildRiderPointsLookup(nextSeasonState);
  const updatedSchedule = refreshWorldsEligibility(
    siblingSettlement.schedule,
    career,
    liveRoster,
    riderPtsLookup
  );

  const offSeasonReady =
    updatedSchedule.length > 0 && updatedSchedule.every((s) => s.status !== 'upcoming');

  let updatedCareer: CareerSaveState = {
    ...career,
    reputation: Math.max(0, career.reputation + finaleRepBonus),
    xpBank: career.xpBank + bonusFlexXp,
    specificXpPools: {
      ...career.specificXpPools,
      [bonusStat]: (career.specificXpPools[bonusStat] ?? 0) + bonusSpecificXp,
    },
    schedule: updatedSchedule,
    activeSeasonState: nextSeasonState,
    activeCareerStageRace: null,
    updatedAt: Date.now(),
  };

  if (
    offSeasonReady &&
    !updatedCareer.retired &&
    baseRoster &&
    baseRoster.length > 0 &&
    !updatedCareer.pendingContractOffers
  ) {
    const derived = computeCareerRiderRating(updatedCareer.playerStats);
    const pStanding = updatedCareer.activeSeasonState?.riderStandings[updatedCareer.playerRiderId];
    const summary: CareerSeasonSummary = {
      seasonYear: updatedCareer.seasonYear,
      team: updatedCareer.currentTeam,
      teamTier: updatedCareer.currentTeamTier,
      endRating: derived.rating,
      uciPoints: pStanding?.points ?? 0,
      wins:
        (pStanding?.classicWins ?? 0) +
        (pStanding?.monumentWins ?? 0) +
        (pStanding?.gcWins ?? 0) +
        (pStanding?.stageWins ?? 0),
      podiums: pStanding?.podiums ?? 0,
      jerseyWins: updatedCareer.activeJerseys
        .filter((j) => j.earnedSeasonYear === updatedCareer.seasonYear)
        .map((j) => j.type),
      endDsTrust: updatedCareer.dsTrust,
      endReputation: updatedCareer.reputation,
    };

    const nextYear = updatedCareer.seasonYear + 1;
    const tick = runOffSeasonWorldTick(
      baseRoster,
      updatedCareer.worldRosterOverlay,
      updatedCareer.playerRiderId,
      nextYear,
      nextYear * 4099 + updatedCareer.slotId.length * 17
    );
    const nextRoster = materializeWorldRoster(baseRoster, tick.nextOverlay, updatedCareer);
    const offers = generateOffSeasonOffers(
      updatedCareer,
      nextRoster,
      summary,
      nextYear * 7919
    );

    const headlines: string[] = [
      ...tick.news.retired
        .slice(0, 3)
        .map((r) => `${r.name} (${r.team}, age ${r.age}) retired.`),
      ...tick.news.transfers
        .slice(0, 4)
        .map((t) => `${t.name}: ${t.fromTeam} → ${t.toTeam}`),
    ];

    updatedCareer = {
      ...updatedCareer,
      worldRosterOverlay: tick.nextOverlay,
      careerHistory: [...updatedCareer.careerHistory, summary],
      pendingContractOffers: offers,
      lastOffSeasonNews: {
        seasonYear: nextYear,
        retiredCount: tick.news.retired.length,
        regensCount: tick.news.regens.length,
        transfersCount: tick.news.transfers.length,
        headlines,
      },
      updatedAt: Date.now(),
    };
  }

  const jerseyTags: string[] = [];
  if (wonGc) jerseyTags.push('GC WINNER (YELLOW)');
  if (wonSprintJersey) jerseyTags.push('SPRINT JERSEY (GREEN)');
  if (wonKomJersey) jerseyTags.push('KOM JERSEY (POLKA-DOT)');
  const summaryParts = [
    `GC #${playerGcRank}`,
    playerGcPoints > 0 ? `+${playerGcPoints} UCI pts` : null,
    ...jerseyTags,
    finaleBonusXp > 0 ? `+${finaleBonusXp} bonus XP` : null,
  ].filter(Boolean);

  return {
    updatedCareer,
    playerGcRank,
    playerGcPoints,
    wonGc,
    wonSprintJersey,
    wonKomJersey,
    finaleRepBonus,
    finaleBonusXp,
    offSeasonReady,
    classificationSummary: summaryParts.join(' · '),
  };
}

/**
 * Settles a single completed stage inside an active Career Stage Race or Grand Tour.
 * Immediately banks stage XP, DS Trust, Reputation, and UCI stage points so quitting
 * mid-tour never double-pays or loses banked stages.
 */
export function settleCareerStageResult(
  params: SettleCareerStageParams
): SettleCareerStageResult {
  const {
    career,
    activeStageRace,
    trackerState,
    outcome,
    updatedStageRaceSave,
    stageResult,
    playerEndingGlycogenPct,
    playerTotalWPrimeBurned = 0,
    playerBaseWPrimeMax,
    endingGlycogenByRiderId,
    liveRoster,
    baseRoster,
  } = params;

  const tourDiv = toTourDivision(career.division);
  const resolvedFocus = params.trainingFocus ?? outcome.trainingFocus ?? career.trainingFocus;
  const graded = gradeRaceExecution(trackerState, {
    ...outcome,
    ...(resolvedFocus ? { trainingFocus: resolvedFocus } : {}),
  });
  const completedStageNumber = stageResult.stageNumber || activeStageRace.stageIndex + 1;
  const nextStageIndex = activeStageRace.stageIndex + 1;
  const isFinalStage = nextStageIndex >= activeStageRace.totalStages;
  const isRestDay =
    !isFinalStage &&
    isGrandTourRestDayAfterStage(completedStageNumber, activeStageRace.totalStages);

  const clampedEndingGlycogen = clamp(
    Number.isFinite(playerEndingGlycogenPct) ? playerEndingGlycogenPct : 100,
    0,
    100
  );
  const stageLoad = computeStageLoad({
    endGlycogenPct: clampedEndingGlycogen / 100,
    totalWPrimeBurned: Math.max(0, playerTotalWPrimeBurned),
    baseWPrimeMax:
      playerBaseWPrimeMax && playerBaseWPrimeMax > 0
        ? playerBaseWPrimeMax
        : career.playerStats.wPrimeJoules || BASE_W_PRIME_JOULES,
  });
  const fatigueAfterLoad = clamp(
    Math.round((career.playerFatigue + stageLoad) * 100) / 100,
    0,
    100
  );

  const recovery: CareerStageOvernightRecoveryResult = isFinalStage
    ? {
        nextFatigue: fatigueAfterLoad,
        fatigueDelta: 0,
        overnightGlycogenPct: 100,
        startingGlycogenFraction: 1.0,
        isRestDay: false,
      }
    : applyCareerStageOvernightRecovery(
        fatigueAfterLoad,
        clampedEndingGlycogen,
        isRestDay
      );

  // Sync updated player & AI physiology for tomorrow's stage inside lockedRoster & riderStats
  const nextRiderStats = { ...updatedStageRaceSave.riderStats };
  const nextLockedRoster = updatedStageRaceSave.lockedRoster.map((def) => {
    const isPlayerRider =
      def.isPlayer ||
      def.id === career.playerRiderId ||
      def.proId === career.playerRiderId;

    if (isPlayerRider) {
      const baseCP = def.baseCriticalPower ?? def.criticalPower;
      const baseWP = def.baseWPrimeMax ?? def.wPrimeMax;
      const baseSP = def.baseMaxSprintPower ?? def.maxSprintPower;
      const eff = computeEffectivePhysiologyForFatigue({
        baseCP,
        baseWPrimeMax: baseWP,
        baseSprintPower: baseSP,
        fatigue: recovery.nextFatigue,
        startingGlycogenPct: recovery.startingGlycogenFraction,
      });

      if (nextRiderStats[def.id]) {
        nextRiderStats[def.id] = {
          ...nextRiderStats[def.id],
          seasonFatigue: recovery.nextFatigue,
          startingGlycogenPct: recovery.startingGlycogenFraction,
          lastGlycogenPercent: clampedEndingGlycogen,
        };
      }

      return {
        ...def,
        baseCriticalPower: baseCP,
        baseWPrimeMax: baseWP,
        baseMaxSprintPower: baseSP,
        criticalPower: eff.effectiveCP,
        wPrimeMax: eff.effectiveWPrimeMax,
        maxSprintPower: eff.effectiveSprintPower,
        seasonFatigue: recovery.nextFatigue,
        startingGlycogenPct: recovery.startingGlycogenFraction,
        isSeasonFatigued: recovery.nextFatigue > 0,
      };
    }

    if (isFinalStage) {
      if (nextRiderStats[def.id]) {
        nextRiderStats[def.id] = {
          ...nextRiderStats[def.id],
          startingGlycogenPct: 1.0,
        };
      }
      return {
        ...def,
        startingGlycogenPct: 1.0,
      };
    }

    const aiEndPct =
      endingGlycogenByRiderId?.[def.id] ??
      nextRiderStats[def.id]?.lastGlycogenPercent ??
      100;
    const aiStartFraction = isRestDay
      ? 1.0
      : computeOvernightStartingGlycogenPct(clamp(aiEndPct, 0, 100) / 100);

    if (nextRiderStats[def.id]) {
      nextRiderStats[def.id] = {
        ...nextRiderStats[def.id],
        startingGlycogenPct: aiStartFraction,
      };
    }

    return {
      ...def,
      startingGlycogenPct: aiStartFraction,
    };
  });

  const nextStageRaceSave: StageRaceSaveData = {
    ...updatedStageRaceSave,
    currentStageIndex: nextStageIndex,
    phase: isFinalStage ? 'completed' : 'between-stages',
    lockedRoster: nextLockedRoster,
    riderStats: nextRiderStats,
    midStageSnapshot: undefined,
    updatedAt: Date.now(),
  };

  const nextSeasonState = applyStagePointsToSeasonState(
    career.activeSeasonState,
    stageResult,
    activeStageRace.competitionMultiplier,
    career.currentTeam,
    career.playerRiderId,
    tourDiv
  );

  const targetStat = graded.raceReward.targetStat;
  const payout = applyCareerXpPayout({
    stats: career.playerStats,
    xpBank: career.xpBank,
    specificXpPools: career.specificXpPools,
    flexXp: graded.raceReward.flexXp,
    specificXp: graded.raceReward.specificXp,
    targetStat,
    focusStat: graded.raceReward.focusStat,
    focusBonusXp: graded.raceReward.focusBonusXp,
  });
  const stageDebrief: CareerStageDebriefEntry = {
    stageNumber: completedStageNumber,
    stageName: stageResult.stageName || `Stage ${completedStageNumber}`,
    finishRank: outcome.finishRank,
    dsGrade: graded.dsGrade,
    compliancePct: graded.compliancePct,
    xpEarned: graded.raceReward.grandTotalXp,
    specificXp: graded.raceReward.specificXp,
    flexXp: graded.raceReward.flexXp,
    targetStat,
    dsTrustDelta: graded.dsTrustDelta,
    reputationDelta: graded.reputationDelta,
    fatigueAfterStage: recovery.nextFatigue,
    overnightFatigueRecovery: recovery.fatigueDelta,
    isRestDay: recovery.isRestDay,
    overnightGlycogenPct: recovery.overnightGlycogenPct,
    debriefNotes: graded.debriefNotes,
    focusBonusXp: payout.creditedFocusXp,
    focusStat: graded.raceReward.focusStat,
    focusSpilledToFlex: payout.focusSpilledToFlex,
  };

  const nextActiveStageRace: CareerActiveStageRaceState = {
    ...activeStageRace,
    stageIndex: nextStageIndex,
    stageRaceSave: nextStageRaceSave,
    midStageDsTrackerState: null,
    accumulatedXp: activeStageRace.accumulatedXp + graded.raceReward.grandTotalXp,
    accumulatedTrustDelta: activeStageRace.accumulatedTrustDelta + graded.dsTrustDelta,
    accumulatedRepDelta: activeStageRace.accumulatedRepDelta + graded.reputationDelta,
    stageDebriefs: [...activeStageRace.stageDebriefs, stageDebrief],
    overnightGlycogenPct: recovery.overnightGlycogenPct,
  };

  const careerAfterStage: CareerSaveState = {
    ...career,
    dsTrust: clamp(career.dsTrust + graded.dsTrustDelta, 0, 100),
    reputation: Math.max(0, career.reputation + graded.reputationDelta),
    xpBank: payout.xpBank,
    specificXpPools: payout.specificXpPools,
    playerFatigue: recovery.nextFatigue,
    activeSeasonState: nextSeasonState,
    activeCareerStageRace: nextActiveStageRace,
    updatedAt: Date.now(),
  };

  if (isFinalStage) {
    const finaleResult = settleCareerTourFinale({
      career: careerAfterStage,
      completedStageRace: nextActiveStageRace,
      liveRoster,
      baseRoster,
    });
    return {
      updatedCareer: finaleResult.updatedCareer,
      activeStageRace: null,
      updatedStageRaceSave: nextStageRaceSave,
      stageDebrief,
      graded,
      payout,
      recovery,
      isFinalStage: true,
      finaleResult,
    };
  }

  return {
    updatedCareer: careerAfterStage,
    activeStageRace: nextActiveStageRace,
    updatedStageRaceSave: nextStageRaceSave,
    stageDebrief,
    graded,
    payout,
    recovery,
    isFinalStage: false,
    finaleResult: null,
  };
}

/**
 * Abandons an in-progress Career Stage Race (player DNF), fast-sims final standings
 * without the player, preserves already banked stage XP/Trust, consumes recon buff,
 * and clears activeCareerStageRace.
 */
export function abandonCareerStageRace(params: {
  career: CareerSaveState;
  liveRoster: ReadonlyArray<ProRiderDefinition>;
  seasonCalendar: ReadonlyArray<SeasonCalendarEvent>;
}): CareerSaveState {
  const { career, liveRoster, seasonCalendar } = params;
  const active = career.activeCareerStageRace;
  if (!active) return career;

  const tourDiv = toTourDivision(career.division);
  const matchingCal = seasonCalendar.find(
    (ev) => ev.title === active.eventName || active.eventId.startsWith(`season-${ev.eventIndex}-`)
  );
  const simResult = fastSimEvent(
    matchingCal ?? {
      eventId: active.eventId,
      eventName: active.eventName,
      slotType: active.totalStages >= 8 ? 'grand-tour' : 'stage-race',
      stageCount: active.totalStages,
      division: tourDiv,
    },
    liveRoster.filter((r) => r.id !== career.playerRiderId),
    career.activeSeasonState?.fatiguedRiderIds ?? {},
    career.seasonYear * 1009 + active.eventId.length * 41
  );

  let nextSeasonState = career.activeSeasonState;
  if (nextSeasonState) {
    const nextRiderStandings: Record<string, SeasonRiderStanding> = {
      ...nextSeasonState.riderStandings,
    };
    const nextTeamStandings: Record<string, SeasonTeamStanding> = {
      ...nextSeasonState.teamStandings,
    };

    for (const [rid, pts] of Object.entries(simResult.riderPointsDelta)) {
      const riderDef = liveRoster.find((r) => r.id === rid);
      if (!riderDef) continue;
      const prev = nextRiderStandings[rid];
      nextRiderStandings[rid] = prev
        ? { ...prev, points: prev.points + pts, eventsEntered: prev.eventsEntered + 1 }
        : buildRiderStandingEntry({
            riderId: rid,
            riderName: riderDef.name,
            teamName: riderDef.team,
            nationality: riderDef.nationality,
            jerseyColor: getTeamPalette(riderDef.team, tourDiv).jersey,
            rating: riderDef.rating ?? 70,
            phenotype: riderDef.phenotype,
            isUserTeam: riderDef.team === career.currentTeam,
          });
      if (!prev) {
        nextRiderStandings[rid].points = pts;
        nextRiderStandings[rid].eventsEntered = 1;
      }
    }

    for (const [team, pts] of Object.entries(simResult.teamPointsDelta)) {
      const pal = getTeamPalette(team, tourDiv);
      const prev = nextTeamStandings[team];
      nextTeamStandings[team] = prev
        ? { ...prev, points: prev.points + pts }
        : {
            ...buildTeamStandingEntry({
              teamName: team,
              jerseyColor: pal.jersey,
              accentColor: pal.accent,
              isUserTeam: team === career.currentTeam,
            }),
            points: pts,
          };
    }

    nextSeasonState = {
      ...nextSeasonState,
      riderStandings: nextRiderStandings,
      teamStandings: nextTeamStandings,
      updatedAt: Date.now(),
    };
  }

  const riderPtsLookup = buildRiderPointsLookup(nextSeasonState);
  const updatedSchedule = refreshWorldsEligibility(
    career.schedule.map((s) =>
      s.eventId === active.eventId
        ? {
            ...s,
            status: 'fast-simmed' as const,
            playerDecision: 'skip' as const,
            reconBuffActive: false,
          }
        : s
    ),
    career,
    liveRoster,
    riderPtsLookup
  );

  return {
    ...career,
    schedule: updatedSchedule,
    activeSeasonState: nextSeasonState,
    activeCareerStageRace: null,
    updatedAt: Date.now(),
  };
}

function resolveCareerStagePlayerPhysiology(
  career: CareerSaveState,
  activeStageRace: CareerActiveStageRaceState
) {
  const effectiveBaseCda = Math.max(
    EFFECTIVE_CDA_FLOOR,
    Number(
      (
        getEffectiveCda(career.playerStats) -
        (activeStageRace.reconBuffActive ? 0.002 : 0)
      ).toFixed(4)
    )
  );
  const startGlycogenPct = clamp(
    Number.isFinite(activeStageRace.overnightGlycogenPct)
      ? activeStageRace.overnightGlycogenPct
      : 100,
    80,
    100
  );
  const startGlycogenFraction = Math.round((startGlycogenPct / 100) * 10000) / 10000;
  const eff = computeEffectivePhysiologyForFatigue({
    baseCP: career.playerStats.criticalPower,
    baseWPrimeMax: career.playerStats.wPrimeJoules,
    baseSprintPower: career.playerStats.maxSprintPower,
    fatigue: career.playerFatigue,
    startingGlycogenPct: startGlycogenFraction,
  });
  const jerseyAccent = career.activeJerseys.some((j) => j.type === 'world')
    ? '#FFD700'
    : career.activeJerseys.some((j) => j.type === 'national')
      ? '#FFFFFF'
      : undefined;

  return {
    effectiveBaseCda,
    startGlycogenPct,
    startGlycogenFraction,
    eff,
    jerseyAccent,
  };
}

/**
 * Re-syncs the player entry inside StageRaceSaveData.lockedRoster and riderStats with
 * current Career stats (e.g. mid-tour XP upgrades), active championship jersey accent,
 * active recon CdA buff (-0.002 m^2), playerFatigue, and overnightGlycogenPct.
 */
export function syncCareerStageRaceSaveWithCareer(
  career: CareerSaveState,
  activeStageRace: CareerActiveStageRaceState
): StageRaceSaveData {
  const {
    effectiveBaseCda,
    startGlycogenPct,
    startGlycogenFraction,
    eff,
    jerseyAccent,
  } = resolveCareerStagePlayerPhysiology(career, activeStageRace);

  const nextRiderStats = { ...activeStageRace.stageRaceSave.riderStats };
  const nextLockedRoster = activeStageRace.stageRaceSave.lockedRoster.map((def) => {
    const isPlayerRider =
      def.isPlayer ||
      def.id === career.playerRiderId ||
      def.proId === career.playerRiderId;
    if (!isPlayerRider) return def;

    if (nextRiderStats[def.id]) {
      nextRiderStats[def.id] = {
        ...nextRiderStats[def.id],
        seasonFatigue: career.playerFatigue,
        startingGlycogenPct: startGlycogenFraction,
        currentGlycogenPercent: startGlycogenPct,
      };
    }

    return {
      ...def,
      baseCriticalPower: career.playerStats.criticalPower,
      criticalPower: eff.effectiveCP,
      baseWPrimeMax: career.playerStats.wPrimeJoules,
      wPrimeMax: eff.effectiveWPrimeMax,
      baseMaxSprintPower: career.playerStats.maxSprintPower,
      maxSprintPower: eff.effectiveSprintPower,
      weightKg: career.playerStats.weightKg,
      cdaBase: effectiveBaseCda,
      ...(jerseyAccent ? { accentColor: jerseyAccent } : {}),
      seasonFatigue: career.playerFatigue,
      isSeasonFatigued: career.playerFatigue > 0,
      startingGlycogenPct: startGlycogenFraction,
    };
  });

  return {
    ...activeStageRace.stageRaceSave,
    lockedRoster: nextLockedRoster,
    riderStats: nextRiderStats,
  };
}

/**
 * Enforces current Career stats, active championship jersey accent, active recon CdA buff,
 * playerFatigue, and overnightGlycogenPct directly onto the live starting RiderState
 * before committing a Stage N+1 race session.
 */
export function applyCareerStagePhysiologyToRider(
  rider: RiderState,
  career: CareerSaveState,
  activeStageRace: CareerActiveStageRaceState
): void {
  const {
    effectiveBaseCda,
    startGlycogenPct,
    startGlycogenFraction,
    eff,
    jerseyAccent,
  } = resolveCareerStagePlayerPhysiology(career, activeStageRace);

  rider.baseCriticalPower = career.playerStats.criticalPower;
  rider.criticalPower = eff.effectiveCP;
  rider.baseWPrimeMax = career.playerStats.wPrimeJoules;
  rider.wPrimeMax = eff.effectiveWPrimeMax;
  rider.wPrimeBal = eff.effectiveWPrimeMax;
  rider.baseMaxSprintPower = career.playerStats.maxSprintPower;
  rider.maxSprintPower = eff.effectiveSprintPower;
  rider.weightKg = career.playerStats.weightKg;
  rider.cdaBase = effectiveBaseCda;
  rider.seasonFatigue = career.playerFatigue;
  rider.isSeasonFatigued = career.playerFatigue > 0;
  rider.startingGlycogenPct = startGlycogenFraction;
  rider.glycogenPercent = startGlycogenPct;
  if (jerseyAccent) {
    rider.accentColor = jerseyAccent;
  }
}

