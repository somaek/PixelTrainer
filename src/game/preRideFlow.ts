/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  BluetoothTelemetryState,
  CourseRoute,
  DifficultyLevel,
  GroupRideSelection,
  StageJob,
  StageRaceSaveData,
  StageRaceTeamSelection,
  TourDivision,
} from './types.ts';
import { SavedSingleRideData } from './savedEvents.ts';
import {
  getResolvedPlayerRiderIdInSelection,
  PelotonMakeup,
} from './roster.ts';
import type { TrainingSessionType } from '../career/careerProgression.ts';
import type { CareerScheduleItem } from '../career/careerState.ts';
import type { CareerSlotIndex } from '../career/careerStorage.ts';
import type { ParsedStructuredWorkout } from '../career/intervalsWorkoutParser.ts';
import type { ShootoutPredictionEntry } from '../career/teamShootout.ts';
import type { CourseArchetype } from './types.ts';
import {
  formatStandaloneTrainingSummary,
  type StandaloneTrainingConfig,
} from '../career/trainingOptions.ts';

export type PendingLaunchReturnTarget =
  | 'single-rider'
  | 'briefing'
  | 'saved-rides'
  | 'season-hub'
  | 'career-hub'
  | 'title';

export type PendingRideLaunch =
  | {
      kind: 'single-individual';
      playerRiderId: string;
      route: CourseRoute;
      pelotonSize: number;
      makeup: Exclude<PelotonMakeup, 'team' | 'world-championships' | 'group-ride'>;
      difficulty: DifficultyLevel;
      division: TourDivision;
      returnTo: 'single-rider';
    }
  | {
      kind: 'single-team';
      playerRiderId: string;
      route: CourseRoute;
      pelotonSize: number;
      difficulty: DifficultyLevel;
      division: TourDivision;
      customTeamSelection: StageRaceTeamSelection;
      stageJobs: Record<string, StageJob>;
      returnTo: 'briefing';
    }
  | {
      kind: 'world-championships';
      playerRiderId: string;
      route: CourseRoute;
      pelotonSize: number;
      difficulty: DifficultyLevel;
      division: TourDivision;
      customTeamSelection: StageRaceTeamSelection;
      stageJobs: Record<string, StageJob>;
      returnTo: 'briefing';
    }
  | {
      kind: 'group-ride';
      playerRiderId: string;
      route: CourseRoute;
      pelotonSize: number;
      difficulty: DifficultyLevel;
      division: TourDivision;
      groupRideSelection: GroupRideSelection;
      trainingConfig?: StandaloneTrainingConfig;
      returnTo: 'briefing';
    }
  | {
      kind: 'stage-race-stage';
      saveData: StageRaceSaveData;
      route: CourseRoute;
      division: TourDivision;
      stageJobs: Record<string, StageJob>;
      source: 'new-tour' | 'next-stage' | 'resume-between' | 'restart-stage';
      returnTo: 'briefing';
    }
  | {
      kind: 'resume-stage-race-mid';
      saveData: StageRaceSaveData;
      route: CourseRoute;
      division: TourDivision;
      returnTo: 'saved-rides' | 'season-hub' | 'career-hub';
    }
  | {
      kind: 'resume-single-ride';
      ride: SavedSingleRideData;
      route: CourseRoute;
      division: TourDivision;
      returnTo: 'saved-rides' | 'season-hub' | 'career-hub';
    }
  | {
      kind: 'career-training';
      slotIndex: CareerSlotIndex;
      playerRiderId: string;
      riderCriticalPower: number;
      route: CourseRoute;
      pelotonSize: number;
      difficulty: DifficultyLevel;
      division: TourDivision;
      groupRideSelection: GroupRideSelection;
      trainingType: TrainingSessionType;
      durationMinutes: number;
      rodeWithTeamLeader: boolean;
      targetEventId: string;
      structuredWorkout?: ParsedStructuredWorkout;
      grantReconBuff?: boolean;
      botErgEnabled?: boolean;
      returnTo: 'career-hub';
    }
  | {
      kind: 'career-single-day-race';
      slotIndex: CareerSlotIndex;
      scheduleItem: CareerScheduleItem;
      playerRiderId: string;
      route: CourseRoute;
      pelotonSize: number;
      makeup: 'team' | 'national-championships' | 'world-championships';
      difficulty: DifficultyLevel;
      division: TourDivision;
      customTeamSelection?: StageRaceTeamSelection;
      stageJobs?: Record<string, StageJob>;
      competitionMultiplier: 1 | 1.5 | 2 | 4;
      preRaceRatingRank: number;
      fieldSize: number;
      expectedRank: number;
      stageJob: StageJob;
      protectedLeaderId?: string;
      referenceCpWatts: number;
      referenceMaxSprintWatts: number;
      reconBuffActive: boolean;
      returnTo: 'briefing' | 'career-hub';
    }
  | {
      kind: 'career-team-shootout';
      slotIndex: CareerSlotIndex;
      playerRiderId: string;
      route: CourseRoute;
      difficulty: DifficultyLevel;
      division: TourDivision;
      targetEventId: string;
      archetype: CourseArchetype;
      archetypeLabel: string;
      distanceKm: number;
      ascentMeters: number;
      baseXp: number;
      targetStat: 'criticalPower' | 'wPrimeJoules' | 'maxSprintPower' | 'personalCda' | 'weightKg';
      predictions: ShootoutPredictionEntry[];
      squadRiderIds: string[];
      returnTo: 'career-hub';
    };

export interface PendingLaunchSummary {
  stepBadgeLabel: string;
  modeLabel: string;
  isResume: boolean;
  playerRiderId: string;
  division: TourDivision;
  route: CourseRoute;
  fieldSummary: string;
  stageLabel?: string;
  resumeProgressLabel?: string;
}

/**
 * Auto-skip rule: open the Start-Line Bluetooth Pairing screen ONLY when
 * no smart trainer is currently connected. Whenever a trainer is already
 * connected, skip directly into the ride across new races, next stages,
 * and resumed saves.
 */
export function shouldOpenStartLinePairing(
  bleState: Pick<BluetoothTelemetryState, 'trainerStatus'>
): boolean {
  return bleState.trainerStatus !== 'connected';
}

/**
 * After selecting Course (Step 1) and Race Type & Difficulty (Step 2) in
 * Single Race, Team Race and World Championships jump straight to the
 * Squad & Tactics Briefing (which already selects team, squad, and rider),
 * while solo modes go to Rider Select (Step 3).
 */
export function getSingleRaceNextStepAfterConditions(
  makeup: PelotonMakeup
): 'rider' | 'briefing' {
  if (makeup === 'team' || makeup === 'world-championships') {
    return 'briefing';
  }
  return 'rider';
}

function getIndividualMakeupLabel(
  makeup: Exclude<PelotonMakeup, 'team' | 'world-championships' | 'group-ride'>
): string {
  switch (makeup) {
    case 'grand-tour':
      return 'Single Race · Elite';
    case 'rivals':
      return 'Single Race · Phenotype Rivals';
    case 'national-championships':
      return 'National Championships';
    case 'random':
    default:
      return 'Single Race · Random Mix';
  }
}

function getCareerTrainingTypeLabel(trainingType: TrainingSessionType): string {
  switch (trainingType) {
    case 'z2_group':
      return 'Z2 Group Ride';
    case 'recon':
      return 'Course Recon';
    case 'team_shootout':
      return 'Team Shootout';
    case 'chaingang':
      return 'Chaingang';
    case 'intervals_threshold':
      return 'Threshold Intervals';
    case 'intervals_vo2':
      return 'VO2 Max Intervals';
    case 'intervals_sprint':
      return 'Sprint Intervals';
    default:
      return 'Training Ride';
  }
}

export function resolvePendingLaunchSummary(
  launch: PendingRideLaunch
): PendingLaunchSummary {
  switch (launch.kind) {
    case 'single-individual':
      return {
        stepBadgeLabel: '★ FINAL STEP · START LINE & BLUETOOTH PAIRING ★',
        modeLabel: getIndividualMakeupLabel(launch.makeup),
        isResume: false,
        playerRiderId: launch.playerRiderId,
        division: launch.division,
        route: launch.route,
        fieldSummary: `${launch.pelotonSize} riders · ${launch.difficulty.toUpperCase()}`,
      };

    case 'single-team':
      return {
        stepBadgeLabel: '★ FINAL STEP · START LINE & BLUETOOTH PAIRING ★',
        modeLabel: `Team Race · ${launch.customTeamSelection.teamName}`,
        isResume: false,
        playerRiderId: launch.playerRiderId,
        division: launch.division,
        route: launch.route,
        fieldSummary: `${launch.pelotonSize} riders (${Math.round(launch.pelotonSize / 5)} teams) · ${launch.difficulty.toUpperCase()}`,
      };

    case 'world-championships':
      return {
        stepBadgeLabel: '★ FINAL STEP · START LINE & BLUETOOTH PAIRING ★',
        modeLabel: `World Championships · ${launch.customTeamSelection.teamName}`,
        isResume: false,
        playerRiderId: launch.playerRiderId,
        division: launch.division,
        route: launch.route,
        fieldSummary: `${launch.pelotonSize} riders · ${launch.difficulty.toUpperCase()}`,
      };

    case 'group-ride': {
      const trainingCfg = launch.trainingConfig;
      const modeLabel = trainingCfg
        ? `Training Ride · ${formatStandaloneTrainingSummary(trainingCfg)}`
        : `Training Ride · ${launch.groupRideSelection.teamName}`;
      const fieldSummary = trainingCfg
        ? `${launch.pelotonSize} ${launch.pelotonSize === 1 ? 'rider' : 'riders'} · ${launch.groupRideSelection.trainingStyle === 'chaingang' ? 'Chaingang' : 'Paceline'}`
        : `${launch.pelotonSize} ${launch.pelotonSize === 1 ? 'rider' : 'riders'} · Paceline`;
      return {
        stepBadgeLabel: '★ FINAL STEP · START LINE & BLUETOOTH PAIRING ★',
        modeLabel,
        isResume: false,
        playerRiderId: launch.playerRiderId,
        division: launch.division,
        route: launch.route,
        fieldSummary,
      };
    }

    case 'stage-race-stage': {
      const stageNum = Math.min(
        launch.saveData.currentStageIndex + 1,
        Math.max(1, launch.saveData.tour.stages.length)
      );
      const totalStages = Math.max(1, launch.saveData.tour.stages.length);
      const riderId =
        (launch.saveData.teamSelection
          ? getResolvedPlayerRiderIdInSelection(launch.saveData.teamSelection)
          : '') ||
        launch.saveData.focusedRiderId ||
        launch.saveData.playerRiderId;
      return {
        stepBadgeLabel: `★ FINAL STEP · STAGE ${stageNum}/${totalStages} START LINE & PAIRING ★`,
        modeLabel: `Stage Race · ${launch.saveData.tour.name}`,
        isResume: launch.source === 'resume-between',
        playerRiderId: riderId,
        division: launch.division,
        route: launch.route,
        stageLabel: `Stage ${stageNum} of ${totalStages}`,
        fieldSummary: `${launch.saveData.lockedRoster.length} riders · ${launch.saveData.difficulty.toUpperCase()}`,
      };
    }

    case 'resume-stage-race-mid': {
      const stageNum = Math.min(
        launch.saveData.currentStageIndex + 1,
        Math.max(1, launch.saveData.tour.stages.length)
      );
      const totalStages = Math.max(1, launch.saveData.tour.stages.length);
      const riderId =
        launch.saveData.focusedRiderId ||
        launch.saveData.playerRiderId ||
        launch.saveData.lockedRoster[0]?.id ||
        '';
      const playerSnap =
        launch.saveData.midStageSnapshot?.riders.find((r) => r.id === riderId) ||
        launch.saveData.midStageSnapshot?.riders[0];
      const kmDone = playerSnap ? (playerSnap.distance / 1000).toFixed(1) : '0.0';
      return {
        stepBadgeLabel: `★ RESUME STAGE ${stageNum}/${totalStages} · PAIR BLUETOOTH ★`,
        modeLabel: `Stage Race · ${launch.saveData.tour.name}`,
        isResume: true,
        playerRiderId: riderId,
        division: launch.division,
        route: launch.route,
        stageLabel: `Stage ${stageNum} of ${totalStages}`,
        resumeProgressLabel: `Resuming at ${kmDone} / ${launch.route.totalDistanceKm} km`,
        fieldSummary: `${launch.saveData.lockedRoster.length} riders · ${launch.saveData.difficulty.toUpperCase()}`,
      };
    }

    case 'resume-single-ride': {
      const playerDef =
        launch.ride.lockedRoster.find((r) => r.isPlayer) || launch.ride.lockedRoster[0];
      const resolvedRiderId = playerDef?.id || launch.ride.playerRiderId;
      const playerSnap =
        launch.ride.snapshot.riders.find((r) => r.id === resolvedRiderId) ||
        launch.ride.snapshot.riders[0];
      const kmDone = playerSnap ? (playerSnap.distance / 1000).toFixed(1) : '0.0';
      const isTraining =
        launch.ride.kind === 'training-ride' || launch.ride.makeup === 'group-ride';
      const isCareerRace = launch.returnTo === 'career-hub';
      const isSeasonRace = launch.ride.seasonSlotIndex !== undefined;
      return {
        stepBadgeLabel: isCareerRace
          ? '★ RESUME CAREER RACE · PAIR BLUETOOTH ★'
          : isSeasonRace
            ? '★ RESUME SEASON RACE · PAIR BLUETOOTH ★'
            : '★ RESUME SAVED RIDE · PAIR BLUETOOTH ★',
        modeLabel: isCareerRace
          ? 'Career Race'
          : isSeasonRace
            ? 'Season Race'
            : isTraining
              ? 'Saved Training Ride'
              : 'Saved Single Race',
        isResume: true,
        playerRiderId: resolvedRiderId,
        division: launch.division,
        route: launch.route,
        resumeProgressLabel: `Resuming at ${kmDone} / ${launch.route.totalDistanceKm} km`,
        fieldSummary: `${launch.ride.lockedRoster.length} riders · ${launch.ride.difficulty.toUpperCase()}`,
      };
    }

    case 'career-training': {
      const workoutTitle = launch.structuredWorkout?.name?.trim();
      const baseLabel = workoutTitle
        ? `Career Workout · ${workoutTitle}`
        : `Career Training · ${getCareerTrainingTypeLabel(launch.trainingType)}`;
      return {
        stepBadgeLabel: '★ FINAL STEP · CAREER TRAINING & PAIRING ★',
        modeLabel: `${baseLabel} · ${launch.groupRideSelection.teamName}`,
        isResume: false,
        playerRiderId: launch.playerRiderId,
        division: launch.division,
        route: launch.route,
        fieldSummary: `${Math.round(launch.durationMinutes)} min · ${launch.pelotonSize} ${launch.pelotonSize === 1 ? 'rider' : 'riders'}`,
      };
    }

    case 'career-single-day-race': {
      const item = launch.scheduleItem;
      const modeLabel =
        item.kind === 'nationals'
          ? 'Career National Championships'
          : item.kind === 'worlds'
            ? 'Career World Championships'
            : `Career Race · ${item.eventName}`;
      return {
        stepBadgeLabel: '★ FINAL STEP · CAREER RACE START LINE & PAIRING ★',
        modeLabel,
        isResume: false,
        playerRiderId: launch.playerRiderId,
        division: launch.division,
        route: launch.route,
        fieldSummary: `${launch.pelotonSize} riders · ${launch.difficulty.toUpperCase()}`,
      };
    }

    case 'career-team-shootout': {
      const playerPred = launch.predictions.find((p) => p.isPlayer);
      const bibLabel = playerPred?.bibLabel ?? '01';
      return {
        stepBadgeLabel: '★ FINAL STEP · TEAM SHOOTOUT START LINE ★',
        modeLabel: `Team Shootout · ${launch.archetypeLabel} · Bib ${bibLabel}`,
        isResume: false,
        playerRiderId: launch.playerRiderId,
        division: launch.division,
        route: launch.route,
        fieldSummary: `${launch.predictions.length} teammates · ${launch.distanceKm.toFixed(1)} km · Target #${playerPred?.predictedRank ?? 1}`,
      };
    }
  }
}
