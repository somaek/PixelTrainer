/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CoursePrDelta,
  CourseRoute,
  DifficultyLevel,
  RaceFinisher,
  RiderState,
  StageRaceSaveData,
  TourDivision,
  TourStageResult,
  TrainerRaceEventKind,
  TrainerRaceFinisherSnapshot,
  TrainerRaceMakeup,
  TrainerRaceRecord,
  TrainerRaceTelemetrySummary,
  TrainerRaceTourSummary,
} from './types.ts';
import type { FitSummaryStats } from './fitRecorder.ts';
import {
  formatTimeGap,
  getSortedGcStandings,
  getSortedKomStandings,
  getSortedSprintStandings,
  getSortedTeamStandings,
} from './stageRace.ts';
import { getRiderLastName } from './pixelRenderer.ts';

export const TRAINER_RACE_HISTORY_STORAGE_KEY = 'velopixel_trainer_race_history_v1';
export const MAX_TRAINER_HISTORY_RECORDS = 500;
export const HISTORY_BACKUP_APP_ID = 'chasse-patate';
export const HISTORY_BACKUP_SCHEMA_VERSION = 1;

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

export interface CareerPalmaresSummary {
  totalRaces: number; // Single races + individual trainer stages (excludes tour-overall to avoid double-counting)
  singleRaceCount: number;
  tourStageCount: number;
  completedToursCount: number;
  wins: number; // Single race wins + stage wins
  podiums: number; // Top-3 single races + stages
  topTens: number;
  tourGcWins: number;
  tourPodiums: number;
  totalDistanceKm: number;
  totalAscentMeters: number;
  totalDurationSec: number;
  totalWorkKj: number;
  bestNormalizedPowerWatts: number;
  bestPeakPowerWatts: number;
  avgNormalizedPowerWatts: number;
  averageRank: number | null;
  winRatePercent: number;
}

export interface CoursePersonalRecord {
  courseKey: string;
  courseName: string;
  distanceKm: number;
  ascentMeters: number;
  attempts: number;
  wins: number;
  podiums: number;
  bestRank: number;
  bestRankRecordId: string;
  fastestTimeSec: number;
  fastestTimeRecordId: string;
  bestAvgPowerWatts: number;
  bestNormalizedPowerWatts: number;
  bestPowerRecordId: string;
  bestAvgSpeedKph: number;
  latestCompletedAt: number;
  latestRecordId: string;
}

export interface TrophyMilestone {
  id: string;
  title: string;
  description: string;
  unlocked: boolean;
  progressLabel: string;
  earnedAt?: number;
}

export interface TrophyCabinetSummary {
  tourGcTitles: TrainerRaceRecord[];
  tourKomTitles: TrainerRaceRecord[];
  tourSprintTitles: TrainerRaceRecord[];
  worldChampWins: TrainerRaceRecord[];
  nationalChampWins: TrainerRaceRecord[];
  classicWins: TrainerRaceRecord[];
  stageWins: TrainerRaceRecord[];
  milestones: TrophyMilestone[];
  totalHonoursCount: number;
}

export interface TrainerHistoryBackupEnvelope {
  app: typeof HISTORY_BACKUP_APP_ID;
  schemaVersion: typeof HISTORY_BACKUP_SCHEMA_VERSION;
  exportedAt: string;
  recordCount: number;
  records: TrainerRaceRecord[];
}

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Produces a stable course identifier for grouping Course Personal Records across
 * single races, custom GPX uploads, and multi-stage tour stages.
 */
export function normalizeCourseKey(routeId?: string, courseName?: string): string {
  const cleanName = (courseName || '')
    .trim()
    .toLowerCase()
    .replace(/\.gpx$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (cleanName.length >= 2) {
    return cleanName;
  }
  const cleanId = (routeId || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleanId || 'unnamed-course';
}

/**
 * Enforces the user's strict trainer-only & completed-race-only rule:
 * - Must have been ridden with a connected Bluetooth trainer
 * - Must NOT be a non-competitive Training Ride (group-ride)
 * - Player must have crossed the finish line
 */
export function shouldLogTrainerRace(params: {
  usedTrainer: boolean;
  isGroupRide: boolean;
  playerHasFinished: boolean;
}): boolean {
  return Boolean(params.usedTrainer && !params.isGroupRide && params.playerHasFinished);
}

/**
 * Compacts the finishers list down to top 10 + player's row (if outside top 10)
 * to keep localStorage footprint lightweight across hundreds of races.
 */
export function buildTopFinishersSnapshot(
  finishers: RaceFinisher[],
  allRiders: RiderState[]
): TrainerRaceFinisherSnapshot[] {
  const source: TrainerRaceFinisherSnapshot[] = [];

  if (finishers.length > 0) {
    const finishedIds = new Set<string>();
    for (const f of finishers) {
      finishedIds.add(f.riderId);
      source.push({
        rank: f.rank,
        riderId: f.riderId,
        name: f.name,
        lastName: f.lastName || getRiderLastName(f.name),
        team: f.team || 'WorldTour',
        nationality: f.nationality || 'FRA',
        jerseyColor: f.jerseyColor || '#FFD700',
        deltaText: f.deltaText || (f.rank === 1 ? 'Winner' : 'ST'),
        finishTimeSec: Math.round(f.finishTimeSec * 10) / 10,
        isPlayer: Boolean(f.isPlayer),
      });
    }

    // Append any unfinished riders ordered by distance if user clicked Podium early
    const remaining = allRiders
      .filter((r) => !finishedIds.has(r.id))
      .sort((a, b) => b.distance - a.distance);
    const leaderTime = finishers[0]?.finishTimeSec ?? 0;
    for (const r of remaining) {
      const rank = source.length + 1;
      source.push({
        rank,
        riderId: r.id,
        name: r.name,
        lastName: getRiderLastName(r.name),
        team: r.team || 'WorldTour',
        nationality: r.nationality || 'FRA',
        jerseyColor: r.jerseyColor || '#64748b',
        deltaText: 'On Course',
        finishTimeSec: Math.round(leaderTime * 10) / 10,
        isPlayer: Boolean(r.isPlayer),
      });
    }
  } else {
    const sorted = [...allRiders].sort((a, b) => b.distance - a.distance);
    sorted.forEach((r, idx) => {
      source.push({
        rank: idx + 1,
        riderId: r.id,
        name: r.name,
        lastName: getRiderLastName(r.name),
        team: r.team || 'WorldTour',
        nationality: r.nationality || 'FRA',
        jerseyColor: r.jerseyColor || '#64748b',
        deltaText: idx === 0 ? 'Winner' : `+${idx * 3}s`,
        finishTimeSec: Math.round((r.finishTime ?? 0) * 10) / 10,
        isPlayer: Boolean(r.isPlayer),
      });
    });
  }

  const topTen = source.slice(0, 10);
  const playerRow = source.find((s) => s.isPlayer);
  if (playerRow && !topTen.some((s) => s.riderId === playerRow.riderId)) {
    topTen.push(playerRow);
  }
  return topTen;
}

export function buildTelemetrySummary(params: {
  fitSummary?: FitSummaryStats | null;
  player: RiderState;
  distanceKm: number;
  elapsedSec: number;
  ascentMeters: number;
  trainerName?: string | null;
  userCpWatts: number;
}): TrainerRaceTelemetrySummary {
  const fit = params.fitSummary;
  const hasFitSamples = Boolean(fit && fit.sampleCount > 0);
  const safeDurationSec = Math.max(1, params.elapsedSec || fit?.durationSeconds || 1);
  const avgSpeedKph =
    hasFitSamples && fit!.avgSpeedMps > 0
      ? Math.round(fit!.avgSpeedMps * 3.6 * 10) / 10
      : Math.round((params.distanceKm / (safeDurationSec / 3600)) * 10) / 10;

  const avgPowerWatts = hasFitSamples
    ? Math.max(0, Math.round(fit!.avgPowerWatts))
    : Math.max(0, Math.round(params.player.realTrainerWatts ?? params.player.power ?? 0));

  const normalizedPowerWatts = hasFitSamples
    ? Math.max(avgPowerWatts, Math.round(fit!.normalizedPowerWatts))
    : avgPowerWatts;

  const maxPowerWatts = hasFitSamples
    ? Math.max(avgPowerWatts, Math.round(fit!.maxPowerWatts))
    : avgPowerWatts;

  const totalWorkKj = hasFitSamples
    ? Math.round((fit!.totalWorkJoules / 1000) * 10) / 10
    : Math.round(((avgPowerWatts * safeDurationSec) / 1000) * 10) / 10;

  return {
    avgPowerWatts,
    normalizedPowerWatts,
    maxPowerWatts,
    avgCadenceRpm: hasFitSamples ? Math.round(fit!.avgCadenceRpm) : Math.round(params.player.cadence || 0),
    maxCadenceRpm: hasFitSamples ? Math.round(fit!.maxCadenceRpm) : Math.round(params.player.cadence || 0),
    ...(hasFitSamples && fit!.avgHeartRateBpm !== undefined
      ? { avgHeartRateBpm: Math.round(fit!.avgHeartRateBpm) }
      : {}),
    ...(hasFitSamples && fit!.maxHeartRateBpm !== undefined
      ? { maxHeartRateBpm: Math.round(fit!.maxHeartRateBpm) }
      : {}),
    totalWorkKj,
    aboveCpKj: Math.round((params.player.aboveCpKjBurned ?? 0) * 10) / 10,
    ...(hasFitSamples && fit!.intensityFactor !== undefined
      ? { intensityFactor: Math.round(fit!.intensityFactor * 100) / 100 }
      : {}),
    ...(hasFitSamples && fit!.trainingStressScore !== undefined
      ? { trainingStressScore: Math.round(fit!.trainingStressScore * 10) / 10 }
      : {}),
    avgSpeedKph: Number.isFinite(avgSpeedKph) ? avgSpeedKph : 0,
    totalAscentMeters:
      hasFitSamples && fit!.totalAscentMeters > 0
        ? Math.round(fit!.totalAscentMeters)
        : Math.round(params.ascentMeters),
    ...(params.trainerName ? { trainerName: params.trainerName } : {}),
    userCpWattsAtRace: Math.max(50, Math.round(params.userCpWatts)),
    sampleCount: hasFitSamples ? fit!.sampleCount : Math.round(safeDurationSec),
  };
}

export function buildSingleRaceHistoryRecord(params: {
  sessionId: string;
  completedAt?: number;
  division: TourDivision;
  raceMakeup: TrainerRaceMakeup;
  difficulty: DifficultyLevel;
  route: CourseRoute;
  player: RiderState;
  allRiders: RiderState[];
  finishers: RaceFinisher[];
  elapsedSeconds: number;
  fitSummary?: FitSummaryStats | null;
  trainerName?: string | null;
  userCpWatts: number;
}): TrainerRaceRecord {
  const topFinishers = buildTopFinishersSnapshot(params.finishers, params.allRiders);
  const playerFinisher =
    params.finishers.find((f) => f.isPlayer) ||
    topFinishers.find((f) => f.isPlayer);
  const winner = params.finishers[0] || topFinishers[0];

  const finishTimeSec = Math.round(
    (playerFinisher?.finishTimeSec ?? params.player.finishTime ?? params.elapsedSeconds) * 10
  ) / 10;

  return {
    version: 1,
    id: params.sessionId,
    completedAt: params.completedAt ?? Date.now(),
    eventKind: 'single-race',
    division: params.division,
    raceMakeup: params.raceMakeup,
    difficulty: params.difficulty,
    courseKey: normalizeCourseKey(params.route.id, params.route.name),
    courseName: params.route.name,
    distanceKm: Math.round(params.route.totalDistanceKm * 10) / 10,
    ascentMeters: Math.round(params.route.totalAscentMeters),
    riderId: params.player.id,
    riderName: params.player.name,
    riderTeam: params.player.team || 'WorldTour',
    riderNationality: params.player.nationality || 'FRA',
    riderJerseyColor: params.player.jerseyColor || '#FFD700',
    fieldSize: params.allRiders.length,
    playerRank: playerFinisher?.rank ?? params.player.finishRank ?? 1,
    playerFinishTimeSec: finishTimeSec,
    playerDeltaText:
      playerFinisher?.deltaText ??
      params.player.finishDeltaText ??
      ((playerFinisher?.rank ?? 1) === 1 ? 'Winner' : 'ST'),
    winnerName: winner?.name || params.player.name,
    winnerTeam: winner?.team || params.player.team || 'WorldTour',
    topFinishers,
    telemetry: buildTelemetrySummary({
      fitSummary: params.fitSummary,
      player: params.player,
      distanceKm: params.route.totalDistanceKm,
      elapsedSec: finishTimeSec,
      ascentMeters: params.route.totalAscentMeters,
      trainerName: params.trainerName,
      userCpWatts: params.userCpWatts,
    }),
  };
}

export function buildTourStageHistoryRecord(params: {
  sessionId: string;
  completedAt?: number;
  tourRunId: string;
  saveData: StageRaceSaveData;
  stageResult: TourStageResult;
  stageRoute: CourseRoute;
  player: RiderState;
  allRiders: RiderState[];
  fitSummary?: FitSummaryStats | null;
  trainerName?: string | null;
  userCpWatts: number;
}): TrainerRaceRecord {
  const topFinishers = buildTopFinishersSnapshot(params.stageResult.finishers, params.allRiders);
  const finishTimeSec = Math.round(
    (params.stageResult.playerTimeSec || params.player.finishTime || 0) * 10
  ) / 10;

  return {
    version: 1,
    id: params.sessionId,
    completedAt: params.completedAt ?? Date.now(),
    eventKind: 'tour-stage',
    division: params.saveData.division || 'mens',
    raceMakeup: 'stage-race',
    difficulty: params.saveData.difficulty,
    courseKey: normalizeCourseKey(params.stageRoute.id, params.stageResult.stageName || params.stageRoute.name),
    courseName: params.stageResult.stageName || params.stageRoute.name,
    distanceKm: Math.round(params.stageResult.stageDistanceKm * 10) / 10,
    ascentMeters: Math.round(params.stageRoute.totalAscentMeters),
    tourRunId: params.tourRunId,
    tourName: params.saveData.tour.name,
    stageNumber: params.stageResult.stageNumber,
    totalStages: params.saveData.tour.stages.length,
    riderId: params.player.id,
    riderName: params.player.name,
    riderTeam: params.player.team || 'WorldTour',
    riderNationality: params.player.nationality || 'FRA',
    riderJerseyColor: params.player.jerseyColor || '#FFD700',
    fieldSize: params.allRiders.length,
    playerRank: params.stageResult.playerRank,
    playerFinishTimeSec: finishTimeSec,
    playerDeltaText: params.stageResult.playerDeltaText,
    winnerName: params.stageResult.winnerName,
    winnerTeam: params.stageResult.winnerTeam,
    topFinishers,
    telemetry: buildTelemetrySummary({
      fitSummary: params.fitSummary,
      player: params.player,
      distanceKm: params.stageResult.stageDistanceKm,
      elapsedSec: finishTimeSec,
      ascentMeters: params.stageRoute.totalAscentMeters,
      trainerName: params.trainerName,
      userCpWatts: params.userCpWatts,
    }),
  };
}

export function buildTourOverallHistoryRecord(params: {
  tourRunId: string;
  completedAt?: number;
  saveData: StageRaceSaveData;
  linkedStageRecords: TrainerRaceRecord[];
  trainerName?: string | null;
  userCpWatts: number;
}): TrainerRaceRecord {
  const statsArray = Object.values(params.saveData.riderStats);
  const gcStandings = getSortedGcStandings(statsArray);
  const komStandings = getSortedKomStandings(statsArray);
  const sprintStandings = getSortedSprintStandings(statsArray);
  const teamStandings = getSortedTeamStandings(statsArray);

  const playerGcIdx = gcStandings.findIndex((r) => r.isPlayer);
  const bestSquadGcIdx = gcStandings.findIndex((r) => r.isUserTeam || r.isPlayer);
  const resolvedGcIdx = playerGcIdx >= 0 ? playerGcIdx : Math.max(0, bestSquadGcIdx);
  const playerStat = gcStandings[resolvedGcIdx] || statsArray.find((r) => r.isPlayer) || gcStandings[0];

  const gcRank = resolvedGcIdx + 1;
  const komRankIdx = komStandings.findIndex((r) => r.riderId === playerStat?.riderId);
  const sprintRankIdx = sprintStandings.findIndex((r) => r.riderId === playerStat?.riderId);
  const teamRankIdx = teamStandings.findIndex((t) => t.hasPlayerTeam);

  const komRank = komRankIdx >= 0 ? komRankIdx + 1 : gcStandings.length;
  const sprintRank = sprintRankIdx >= 0 ? sprintRankIdx + 1 : gcStandings.length;
  const teamRank = teamRankIdx >= 0 ? teamRankIdx + 1 : undefined;

  const leaderGcTime = gcStandings[0]?.netGcTimeSec ?? 0;
  const playerGcTime = playerStat?.netGcTimeSec ?? leaderGcTime;
  const gcGapSec = Math.max(0, playerGcTime - leaderGcTime);
  const gcGapText = gcRank === 1 ? 'Winner' : formatTimeGap(gcGapSec);

  const jerseysWon: Array<'gc' | 'kom' | 'sprint'> = [];
  if (gcRank === 1) jerseysWon.push('gc');
  if (komRank === 1 && (playerStat?.komPoints ?? 0) > 0) jerseysWon.push('kom');
  if (sprintRank === 1 && (playerStat?.sprintPoints ?? 0) > 0) jerseysWon.push('sprint');

  const stageWinCount = params.saveData.completedStages.filter((s) => s.playerRank === 1).length;
  const totalDistKm =
    Math.round(
      params.saveData.completedStages.reduce((sum, s) => sum + (s.stageDistanceKm || 0), 0) * 10
    ) / 10;
  const totalAscentM = Math.round(
    params.saveData.tour.stages.reduce(
      (sum, s) => sum + (s.route?.totalAscentMeters ?? 0),
      0
    )
  );

  // Aggregate trainer telemetry across all trainer stages logged for this tour
  const stageCount = params.linkedStageRecords.length;
  const totalWorkKj =
    Math.round(
      params.linkedStageRecords.reduce((sum, r) => sum + r.telemetry.totalWorkKj, 0) * 10
    ) / 10;
  const aboveCpKj =
    Math.round(
      params.linkedStageRecords.reduce((sum, r) => sum + r.telemetry.aboveCpKj, 0) * 10
    ) / 10;
  const totalSampleCount = params.linkedStageRecords.reduce(
    (sum, r) => sum + Math.max(1, r.telemetry.sampleCount),
    0
  );
  const weightedAvgPower =
    stageCount > 0 && totalSampleCount > 0
      ? Math.round(
          params.linkedStageRecords.reduce(
            (sum, r) => sum + r.telemetry.avgPowerWatts * Math.max(1, r.telemetry.sampleCount),
            0
          ) / totalSampleCount
        )
      : 0;
  const weightedNp =
    stageCount > 0 && totalSampleCount > 0
      ? Math.round(
          params.linkedStageRecords.reduce(
            (sum, r) =>
              sum + r.telemetry.normalizedPowerWatts * Math.max(1, r.telemetry.sampleCount),
            0
          ) / totalSampleCount
        )
      : 0;
  const maxPower = params.linkedStageRecords.reduce(
    (mx, r) => Math.max(mx, r.telemetry.maxPowerWatts),
    0
  );
  const hrStages = params.linkedStageRecords.filter(
    (r) => r.telemetry.avgHeartRateBpm !== undefined
  );
  const avgHr =
    hrStages.length > 0
      ? Math.round(
          hrStages.reduce((sum, r) => sum + (r.telemetry.avgHeartRateBpm || 0), 0) /
            hrStages.length
        )
      : undefined;
  const maxHr =
    hrStages.length > 0
      ? Math.max(...hrStages.map((r) => r.telemetry.maxHeartRateBpm || 0))
      : undefined;
  const totalTss =
    params.linkedStageRecords.some((r) => r.telemetry.trainingStressScore !== undefined)
      ? Math.round(
          params.linkedStageRecords.reduce(
            (sum, r) => sum + (r.telemetry.trainingStressScore ?? 0),
            0
          ) * 10
        ) / 10
      : undefined;
  const avgCadence =
    stageCount > 0
      ? Math.round(
          params.linkedStageRecords.reduce((sum, r) => sum + r.telemetry.avgCadenceRpm, 0) /
            stageCount
        )
      : 0;
  const maxCadence = params.linkedStageRecords.reduce(
    (mx, r) => Math.max(mx, r.telemetry.maxCadenceRpm),
    0
  );
  const avgSpeedKph =
    playerGcTime > 0 ? Math.round((totalDistKm / (playerGcTime / 3600)) * 10) / 10 : 0;

  const topGcFinishers: TrainerRaceFinisherSnapshot[] = gcStandings.slice(0, 10).map((s, idx) => ({
    rank: idx + 1,
    riderId: s.riderId,
    name: s.riderName,
    lastName: getRiderLastName(s.riderName),
    team: s.team,
    nationality: s.nationality,
    jerseyColor: s.jerseyColor,
    deltaText: idx === 0 ? 'GC Winner' : formatTimeGap(Math.max(0, s.netGcTimeSec - leaderGcTime)),
    finishTimeSec: Math.round(s.netGcTimeSec * 10) / 10,
    isPlayer: Boolean(s.isPlayer),
  }));
  if (playerStat && !topGcFinishers.some((f) => f.riderId === playerStat.riderId)) {
    topGcFinishers.push({
      rank: gcRank,
      riderId: playerStat.riderId,
      name: playerStat.riderName,
      lastName: getRiderLastName(playerStat.riderName),
      team: playerStat.team,
      nationality: playerStat.nationality,
      jerseyColor: playerStat.jerseyColor,
      deltaText: gcGapText,
      finishTimeSec: Math.round(playerGcTime * 10) / 10,
      isPlayer: true,
    });
  }

  const tourSummary: TrainerRaceTourSummary = {
    gcRank,
    komRank,
    sprintRank,
    ...(teamRank !== undefined ? { teamRank } : {}),
    gcTimeSec: Math.round(playerGcTime * 10) / 10,
    gcGapText,
    komPoints: playerStat?.komPoints ?? 0,
    sprintPoints: playerStat?.sprintPoints ?? 0,
    jerseysWon,
    stageWinCount,
    stagesCompleted: params.saveData.completedStages.length,
    trainerStagesCompleted: Math.max(
      stageCount,
      params.saveData.trainerStagesCompleted ?? stageCount
    ),
  };

  return {
    version: 1,
    id: `tour-overall-${params.tourRunId}`,
    completedAt: params.completedAt ?? Date.now(),
    eventKind: 'tour-overall',
    division: params.saveData.division || 'mens',
    raceMakeup: 'stage-race',
    difficulty: params.saveData.difficulty,
    courseKey: normalizeCourseKey(params.saveData.tour.id, params.saveData.tour.name),
    courseName: params.saveData.tour.name,
    distanceKm: totalDistKm,
    ascentMeters: totalAscentM,
    tourRunId: params.tourRunId,
    tourName: params.saveData.tour.name,
    totalStages: params.saveData.tour.stages.length,
    riderId: playerStat?.riderId || params.saveData.playerRiderId,
    riderName: playerStat?.riderName || 'Player',
    riderTeam: playerStat?.team || params.saveData.teamSelection?.teamName || 'WorldTour',
    riderNationality: playerStat?.nationality || 'FRA',
    riderJerseyColor: playerStat?.jerseyColor || '#FFD700',
    fieldSize: gcStandings.length,
    playerRank: gcRank,
    playerFinishTimeSec: Math.round(playerGcTime * 10) / 10,
    playerDeltaText: gcGapText,
    winnerName: gcStandings[0]?.riderName || playerStat?.riderName || 'Winner',
    winnerTeam: gcStandings[0]?.team || 'WorldTour',
    topFinishers: topGcFinishers,
    tourSummary,
    telemetry: {
      avgPowerWatts: weightedAvgPower,
      normalizedPowerWatts: weightedNp,
      maxPowerWatts: maxPower,
      avgCadenceRpm: avgCadence,
      maxCadenceRpm: maxCadence,
      ...(avgHr !== undefined ? { avgHeartRateBpm: avgHr } : {}),
      ...(maxHr !== undefined && maxHr > 0 ? { maxHeartRateBpm: maxHr } : {}),
      totalWorkKj,
      aboveCpKj,
      ...(totalTss !== undefined ? { trainingStressScore: totalTss } : {}),
      avgSpeedKph,
      totalAscentMeters: totalAscentM,
      ...(params.trainerName ? { trainerName: params.trainerName } : {}),
      userCpWattsAtRace: Math.max(50, Math.round(params.userCpWatts)),
      sampleCount: totalSampleCount,
    },
  };
}

/**
 * Compares a newly completed race/stage against prior entries on the same course
 * to flag new Personal Records (Time, Finish Rank, or Normalized Power).
 */
export function detectCoursePr(
  newRecord: TrainerRaceRecord,
  existingRecords: TrainerRaceRecord[]
): CoursePrDelta {
  if (newRecord.eventKind === 'tour-overall') {
    return {
      isFirstAttempt: false,
      isNewTimePr: false,
      isNewRankPr: false,
      isNewPowerPr: false,
    };
  }

  const priorSameCourse = existingRecords.filter(
    (r) =>
      r.id !== newRecord.id &&
      r.eventKind !== 'tour-overall' &&
      r.courseKey === newRecord.courseKey
  );

  if (priorSameCourse.length === 0) {
    return {
      isFirstAttempt: true,
      isNewTimePr: false,
      isNewRankPr: false,
      isNewPowerPr: false,
    };
  }

  const prevBestTimeSec = Math.min(
    ...priorSameCourse.map((r) => (r.playerFinishTimeSec > 0 ? r.playerFinishTimeSec : Infinity))
  );
  const prevBestRank = Math.min(...priorSameCourse.map((r) => r.playerRank));
  const prevBestNpWatts = Math.max(
    ...priorSameCourse.map((r) => r.telemetry.normalizedPowerWatts || 0)
  );

  const isNewTimePr =
    Number.isFinite(prevBestTimeSec) &&
    newRecord.playerFinishTimeSec > 0 &&
    newRecord.playerFinishTimeSec < prevBestTimeSec;
  const isNewRankPr = newRecord.playerRank < prevBestRank;
  const isNewPowerPr =
    newRecord.telemetry.normalizedPowerWatts > 0 &&
    newRecord.telemetry.normalizedPowerWatts > prevBestNpWatts;

  return {
    isFirstAttempt: false,
    isNewTimePr,
    isNewRankPr,
    isNewPowerPr,
    ...(Number.isFinite(prevBestTimeSec) ? { prevBestTimeSec } : {}),
    prevBestRank,
    prevBestNpWatts,
  };
}

function isValidTrainerRaceRecord(item: unknown): item is TrainerRaceRecord {
  if (!item || typeof item !== 'object') return false;
  const r = item as Partial<TrainerRaceRecord>;
  return (
    r.version === 1 &&
    typeof r.id === 'string' &&
    r.id.length > 0 &&
    typeof r.completedAt === 'number' &&
    Number.isFinite(r.completedAt) &&
    (r.eventKind === 'single-race' ||
      r.eventKind === 'tour-stage' ||
      r.eventKind === 'tour-overall') &&
    (r.division === 'mens' || r.division === 'womens') &&
    typeof r.courseName === 'string' &&
    typeof r.courseKey === 'string' &&
    typeof r.distanceKm === 'number' &&
    Number.isFinite(r.distanceKm) &&
    typeof r.playerRank === 'number' &&
    Number.isFinite(r.playerRank) &&
    r.playerRank >= 1 &&
    typeof r.riderName === 'string' &&
    Boolean(r.telemetry && typeof r.telemetry.avgPowerWatts === 'number')
  );
}

export function loadTrainerRaceHistory(storageArg?: StorageLike | null): TrainerRaceRecord[] {
  const storage = storageArg ?? getDefaultStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(TRAINER_RACE_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isValidTrainerRaceRecord)
      .sort((a, b) => b.completedAt - a.completedAt);
  } catch {
    return [];
  }
}

export function saveTrainerRaceHistory(
  records: TrainerRaceRecord[],
  storageArg?: StorageLike | null
): { ok: boolean; records: TrainerRaceRecord[] } {
  const storage = storageArg ?? getDefaultStorage();
  const normalized = [...records]
    .filter(isValidTrainerRaceRecord)
    .sort((a, b) => b.completedAt - a.completedAt)
    .slice(0, MAX_TRAINER_HISTORY_RECORDS);

  if (!storage) {
    return { ok: false, records: normalized };
  }

  try {
    storage.setItem(TRAINER_RACE_HISTORY_STORAGE_KEY, JSON.stringify(normalized));
    return { ok: true, records: normalized };
  } catch {
    // Quota fallback: compact topFinishers to top 3 + player and retry
    const compacted = normalized.map((rec) => {
      const podium = rec.topFinishers.slice(0, 3);
      const playerRow = rec.topFinishers.find((f) => f.isPlayer);
      if (playerRow && !podium.some((f) => f.riderId === playerRow.riderId)) {
        podium.push(playerRow);
      }
      return { ...rec, topFinishers: podium };
    });
    try {
      storage.setItem(TRAINER_RACE_HISTORY_STORAGE_KEY, JSON.stringify(compacted));
      return { ok: true, records: compacted };
    } catch {
      return { ok: false, records: normalized };
    }
  }
}

export function appendTrainerRaceRecord(
  record: TrainerRaceRecord,
  storageArg?: StorageLike | null
): {
  ok: boolean;
  added: boolean;
  records: TrainerRaceRecord[];
  prDelta: CoursePrDelta;
} {
  const existing = loadTrainerRaceHistory(storageArg);
  const prDelta = detectCoursePr(record, existing);

  // Deduplicate strictly by id so re-opening modals never double-logs
  if (existing.some((r) => r.id === record.id)) {
    return {
      ok: true,
      added: false,
      records: existing,
      prDelta,
    };
  }

  const next = [record, ...existing];
  const saved = saveTrainerRaceHistory(next, storageArg);
  return {
    ok: saved.ok,
    added: true,
    records: saved.records,
    prDelta,
  };
}

export function updateTrainerRaceNote(
  recordId: string,
  notes: string,
  storageArg?: StorageLike | null
): TrainerRaceRecord[] {
  const existing = loadTrainerRaceHistory(storageArg);
  const trimmed = notes.trim();
  const next = existing.map((r) =>
    r.id === recordId
      ? {
          ...r,
          ...(trimmed ? { notes: trimmed } : { notes: undefined }),
        }
      : r
  );
  return saveTrainerRaceHistory(next, storageArg).records;
}

export function deleteTrainerRaceRecord(
  recordId: string,
  storageArg?: StorageLike | null
): TrainerRaceRecord[] {
  const existing = loadTrainerRaceHistory(storageArg);
  const next = existing.filter((r) => r.id !== recordId);
  return saveTrainerRaceHistory(next, storageArg).records;
}

/**
 * Computes lifetime career palmares totals.
 * Distance, ascent, duration, work, and race wins aggregate across `'single-race'` and
 * `'tour-stage'` records so `'tour-overall'` summaries NEVER double-count stage distance/work.
 */
export function computeCareerPalmares(records: TrainerRaceRecord[]): CareerPalmaresSummary {
  const raceEntries = records.filter((r) => r.eventKind !== 'tour-overall');
  const tourOverallEntries = records.filter((r) => r.eventKind === 'tour-overall');

  const singleRaceCount = raceEntries.filter((r) => r.eventKind === 'single-race').length;
  const tourStageCount = raceEntries.filter((r) => r.eventKind === 'tour-stage').length;
  const totalRaces = raceEntries.length;

  const wins = raceEntries.filter((r) => r.playerRank === 1).length;
  const podiums = raceEntries.filter((r) => r.playerRank <= 3).length;
  const topTens = raceEntries.filter((r) => r.playerRank <= 10).length;

  const tourGcWins = tourOverallEntries.filter(
    (r) => (r.tourSummary?.gcRank ?? r.playerRank) === 1
  ).length;
  const tourPodiums = tourOverallEntries.filter(
    (r) => (r.tourSummary?.gcRank ?? r.playerRank) <= 3
  ).length;

  const totalDistanceKm =
    Math.round(raceEntries.reduce((sum, r) => sum + (r.distanceKm || 0), 0) * 10) / 10;
  const totalAscentMeters = Math.round(
    raceEntries.reduce((sum, r) => sum + (r.telemetry.totalAscentMeters || r.ascentMeters || 0), 0)
  );
  const totalDurationSec = Math.round(
    raceEntries.reduce((sum, r) => sum + Math.max(0, r.playerFinishTimeSec || 0), 0)
  );
  const totalWorkKj = Math.round(
    raceEntries.reduce((sum, r) => sum + Math.max(0, r.telemetry.totalWorkKj || 0), 0)
  );

  const bestNormalizedPowerWatts = raceEntries.reduce(
    (mx, r) => Math.max(mx, r.telemetry.normalizedPowerWatts || 0),
    0
  );
  const bestPeakPowerWatts = raceEntries.reduce(
    (mx, r) => Math.max(mx, r.telemetry.maxPowerWatts || 0),
    0
  );

  const npEntries = raceEntries.filter((r) => (r.telemetry.normalizedPowerWatts || 0) > 0);
  const avgNormalizedPowerWatts =
    npEntries.length > 0
      ? Math.round(
          npEntries.reduce((sum, r) => sum + r.telemetry.normalizedPowerWatts, 0) /
            npEntries.length
        )
      : 0;

  const averageRank =
    totalRaces > 0
      ? Math.round(
          (raceEntries.reduce((sum, r) => sum + r.playerRank, 0) / totalRaces) * 10
        ) / 10
      : null;

  const winRatePercent = totalRaces > 0 ? Math.round((wins / totalRaces) * 100) : 0;

  return {
    totalRaces,
    singleRaceCount,
    tourStageCount,
    completedToursCount: tourOverallEntries.length,
    wins,
    podiums,
    topTens,
    tourGcWins,
    tourPodiums,
    totalDistanceKm,
    totalAscentMeters,
    totalDurationSec,
    totalWorkKj,
    bestNormalizedPowerWatts,
    bestPeakPowerWatts,
    avgNormalizedPowerWatts,
    averageRank,
    winRatePercent,
  };
}

/**
 * Groups completed single races and tour stages by normalized course key to derive
 * per-course personal records (fastest time, best rank, highest power, attempts).
 */
export function computeCoursePRs(records: TrainerRaceRecord[]): CoursePersonalRecord[] {
  const byCourse = new Map<string, TrainerRaceRecord[]>();

  for (const r of records) {
    if (r.eventKind === 'tour-overall') continue;
    const key = r.courseKey || normalizeCourseKey(undefined, r.courseName);
    const list = byCourse.get(key) || [];
    list.push(r);
    byCourse.set(key, list);
  }

  const prs: CoursePersonalRecord[] = [];
  for (const [courseKey, group] of byCourse.entries()) {
    const sortedByDate = [...group].sort((a, b) => b.completedAt - a.completedAt);
    const latest = sortedByDate[0];

    let bestRankRec = latest;
    let fastestRec = latest;
    let bestPowerRec = latest;
    let bestAvgPowerWatts = 0;
    let bestAvgSpeedKph = 0;

    for (const r of group) {
      if (
        r.playerRank < bestRankRec.playerRank ||
        (r.playerRank === bestRankRec.playerRank && r.playerFinishTimeSec < bestRankRec.playerFinishTimeSec)
      ) {
        bestRankRec = r;
      }
      if (
        r.playerFinishTimeSec > 0 &&
        (fastestRec.playerFinishTimeSec <= 0 || r.playerFinishTimeSec < fastestRec.playerFinishTimeSec)
      ) {
        fastestRec = r;
      }
      if (
        (r.telemetry.normalizedPowerWatts || 0) > (bestPowerRec.telemetry.normalizedPowerWatts || 0)
      ) {
        bestPowerRec = r;
      }
      if ((r.telemetry.avgPowerWatts || 0) > bestAvgPowerWatts) {
        bestAvgPowerWatts = r.telemetry.avgPowerWatts;
      }
      if ((r.telemetry.avgSpeedKph || 0) > bestAvgSpeedKph) {
        bestAvgSpeedKph = r.telemetry.avgSpeedKph;
      }
    }

    prs.push({
      courseKey,
      courseName: latest.courseName,
      distanceKm: latest.distanceKm,
      ascentMeters: latest.ascentMeters,
      attempts: group.length,
      wins: group.filter((r) => r.playerRank === 1).length,
      podiums: group.filter((r) => r.playerRank <= 3).length,
      bestRank: bestRankRec.playerRank,
      bestRankRecordId: bestRankRec.id,
      fastestTimeSec: fastestRec.playerFinishTimeSec,
      fastestTimeRecordId: fastestRec.id,
      bestAvgPowerWatts,
      bestNormalizedPowerWatts: bestPowerRec.telemetry.normalizedPowerWatts || 0,
      bestPowerRecordId: bestPowerRec.id,
      bestAvgSpeedKph,
      latestCompletedAt: latest.completedAt,
      latestRecordId: latest.id,
    });
  }

  return prs.sort((a, b) => b.attempts - a.attempts || b.latestCompletedAt - a.latestCompletedAt);
}

/**
 * Computes earned cycling jerseys, championship wins, classic wins, stage wins,
 * and structured career milestone unlocks from stored trainer race history.
 */
export function computeTrophyCabinet(records: TrainerRaceRecord[]): TrophyCabinetSummary {
  const tourGcTitles = records.filter(
    (r) =>
      r.eventKind === 'tour-overall' &&
      ((r.tourSummary?.jerseysWon.includes('gc') ?? false) || r.playerRank === 1)
  );
  const tourKomTitles = records.filter(
    (r) => r.eventKind === 'tour-overall' && (r.tourSummary?.jerseysWon.includes('kom') ?? false)
  );
  const tourSprintTitles = records.filter(
    (r) => r.eventKind === 'tour-overall' && (r.tourSummary?.jerseysWon.includes('sprint') ?? false)
  );
  const worldChampWins = records.filter(
    (r) =>
      r.eventKind === 'single-race' &&
      r.raceMakeup === 'world-championships' &&
      r.playerRank === 1
  );
  const nationalChampWins = records.filter(
    (r) =>
      r.eventKind === 'single-race' &&
      r.raceMakeup === 'national-championships' &&
      r.playerRank === 1
  );
  const classicWins = records.filter(
    (r) =>
      r.eventKind === 'single-race' &&
      r.raceMakeup !== 'world-championships' &&
      r.raceMakeup !== 'national-championships' &&
      r.playerRank === 1
  );
  const stageWins = records.filter(
    (r) => r.eventKind === 'tour-stage' && r.playerRank === 1
  );

  const palmares = computeCareerPalmares(records);
  const raceEntriesAsc = records
    .filter((r) => r.eventKind !== 'tour-overall')
    .sort((a, b) => a.completedAt - b.completedAt);

  const firstWin = raceEntriesAsc.find((r) => r.playerRank === 1);
  const expertWin = raceEntriesAsc.find(
    (r) => r.playerRank === 1 && (r.difficulty === 'hard' || r.difficulty === 'expert')
  );
  const bigClimbRace = raceEntriesAsc.find((r) => r.ascentMeters >= 1500);
  const firstTourDone = records
    .filter((r) => r.eventKind === 'tour-overall')
    .sort((a, b) => a.completedAt - b.completedAt)[0];

  const milestones: TrophyMilestone[] = [
    {
      id: 'first-trainer-finish',
      title: 'First Trainer Finish',
      description: 'Complete your first competitive race on a Bluetooth smart trainer.',
      unlocked: palmares.totalRaces >= 1,
      progressLabel: `${Math.min(1, palmares.totalRaces)}/1 race`,
      earnedAt: raceEntriesAsc[0]?.completedAt,
    },
    {
      id: 'maiden-victory',
      title: 'Maiden Victory',
      description: 'Raise your arms across the finish line in 1st place.',
      unlocked: Boolean(firstWin),
      progressLabel: `${Math.min(1, palmares.wins)}/1 win`,
      earnedAt: firstWin?.completedAt,
    },
    {
      id: 'five-podiums',
      title: 'Podium Regular',
      description: 'Finish in the top 3 across 5 trainer races or stages.',
      unlocked: palmares.podiums >= 5,
      progressLabel: `${Math.min(5, palmares.podiums)}/5 podiums`,
    },
    {
      id: 'century-distance',
      title: 'Century Racer',
      description: 'Accumulate 100 km of competitive trainer racing distance.',
      unlocked: palmares.totalDistanceKm >= 100,
      progressLabel: `${Math.min(100, Math.round(palmares.totalDistanceKm))}/100 km`,
    },
    {
      id: 'everest-climber',
      title: 'Everest Club',
      description: 'Climb 8,848 m of cumulative elevation across trainer races.',
      unlocked: palmares.totalAscentMeters >= 8848,
      progressLabel: `${Math.min(8848, palmares.totalAscentMeters).toLocaleString()}/8,848 m`,
    },
    {
      id: 'queen-stage-survivor',
      title: 'Queen Stage Finisher',
      description: 'Complete a single race or stage with at least 1,500 m of climbing.',
      unlocked: Boolean(bigClimbRace),
      progressLabel: bigClimbRace ? `${bigClimbRace.ascentMeters} m climbed` : '0/1,500 m stage',
      earnedAt: bigClimbRace?.completedAt,
    },
    {
      id: 'tour-finisher',
      title: 'Stage Race Finisher',
      description: 'Complete an entire multi-stage Tour on your trainer.',
      unlocked: Boolean(firstTourDone),
      progressLabel: `${palmares.completedToursCount}/1 tour`,
      earnedAt: firstTourDone?.completedAt,
    },
    {
      id: 'contender-victory',
      title: 'Contender Slayer',
      description: 'Win a trainer race on Hard or Expert difficulty.',
      unlocked: Boolean(expertWin),
      progressLabel: expertWin ? `Won on ${expertWin.difficulty}` : '0/1 win',
      earnedAt: expertWin?.completedAt,
    },
  ];

  const totalHonoursCount =
    tourGcTitles.length +
    tourKomTitles.length +
    tourSprintTitles.length +
    worldChampWins.length +
    nationalChampWins.length +
    classicWins.length +
    stageWins.length;

  return {
    tourGcTitles,
    tourKomTitles,
    tourSprintTitles,
    worldChampWins,
    nationalChampWins,
    classicWins,
    stageWins,
    milestones,
    totalHonoursCount,
  };
}

export function exportTrainerHistoryJson(
  records: TrainerRaceRecord[],
  nowMs = Date.now()
): { json: string; filename: string } {
  const d = new Date(nowMs);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const envelope: TrainerHistoryBackupEnvelope = {
    app: HISTORY_BACKUP_APP_ID,
    schemaVersion: HISTORY_BACKUP_SCHEMA_VERSION,
    exportedAt: d.toISOString(),
    recordCount: records.length,
    records,
  };
  return {
    json: JSON.stringify(envelope, null, 2),
    filename: `chasse-patate-race-history-${dateStr}.json`,
  };
}

export function triggerTrainerHistoryJsonDownload(records: TrainerRaceRecord[]): string | null {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return null;
  const { json, filename } = exportTrainerHistoryJson(records);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => {
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  }, 1500);
  return filename;
}

export function importTrainerHistoryJson(
  rawText: string,
  storageArg?: StorageLike | null
): {
  ok: boolean;
  added: number;
  skipped: number;
  records: TrainerRaceRecord[];
  error?: string;
} {
  const existing = loadTrainerRaceHistory(storageArg);

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      added: 0,
      skipped: 0,
      records: existing,
      error: 'Invalid JSON file. Please select a valid Chasse Patate race history export.',
    };
  }

  let candidateArray: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    candidateArray = parsed;
  } else if (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as { records?: unknown }).records)
  ) {
    candidateArray = (parsed as { records: unknown[] }).records;
  }

  if (!candidateArray) {
    return {
      ok: false,
      added: 0,
      skipped: 0,
      records: existing,
      error: 'Backup file does not contain a valid race history records list.',
    };
  }

  const validIncoming = candidateArray.filter(isValidTrainerRaceRecord);
  if (candidateArray.length > 0 && validIncoming.length === 0) {
    return {
      ok: false,
      added: 0,
      skipped: 0,
      records: existing,
      error: 'No valid Chasse Patate trainer race records were found in this file.',
    };
  }

  const existingIds = new Set(existing.map((r) => r.id));
  const newOnes: TrainerRaceRecord[] = [];
  let skipped = 0;

  for (const rec of validIncoming) {
    if (existingIds.has(rec.id)) {
      skipped++;
    } else {
      existingIds.add(rec.id);
      newOnes.push(rec);
    }
  }

  if (newOnes.length === 0) {
    return {
      ok: true,
      added: 0,
      skipped,
      records: existing,
    };
  }

  const merged = [...newOnes, ...existing];
  const saved = saveTrainerRaceHistory(merged, storageArg);
  return {
    ok: saved.ok,
    added: newOnes.length,
    skipped,
    records: saved.records,
    ...(saved.ok ? {} : { error: 'Browser storage quota exceeded while saving imported history.' }),
  };
}

export function formatOrdinalRank(rank: number): string {
  const mod100 = rank % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${rank}th`;
  switch (rank % 10) {
    case 1:
      return `${rank}st`;
    case 2:
      return `${rank}nd`;
    case 3:
      return `${rank}rd`;
    default:
      return `${rank}th`;
  }
}

export function formatRaceMakeupLabel(makeup: TrainerRaceMakeup, eventKind: TrainerRaceEventKind): string {
  if (eventKind === 'tour-overall') return 'Completed Tour';
  if (eventKind === 'tour-stage') return 'Tour Stage';
  switch (makeup) {
    case 'world-championships':
      return 'World Championships';
    case 'national-championships':
      return 'National Championships';
    case 'team':
      return 'Team Race';
    case 'grand-tour':
      return 'Grand Tour Field';
    case 'rivals':
      return 'Rivals Match';
    case 'random':
      return 'Open Classic';
    case 'stage-race':
      return 'Stage Race';
    default:
      return 'Single Race';
  }
}

export function formatDurationClock(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}
