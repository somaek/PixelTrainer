/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { TrainingSessionType } from './careerProgression.ts';
import type { ParsedStructuredWorkout } from './intervalsWorkoutParser.ts';

export const TRAINING_DURATION_OPTIONS = [20, 30, 45, 60] as const;

export type BuiltInWorkoutType =
  | 'intervals_threshold'
  | 'intervals_vo2'
  | 'intervals_sprint';

export const STRUCTURED_WORKOUT_OPTIONS: ReadonlyArray<{
  id: BuiltInWorkoutType;
  label: string;
}> = [
  { id: 'intervals_threshold', label: 'Threshold (CP)' },
  { id: 'intervals_vo2', label: "VO2 (W')" },
  { id: 'intervals_sprint', label: 'Sprint' },
];

export interface StandaloneTrainingConfig {
  trainingType: TrainingSessionType;
  durationMinutes: number;
  botErgEnabled: boolean;
  structuredWorkout?: ParsedStructuredWorkout;
}

export const DEFAULT_STANDALONE_TRAINING_CONFIG: StandaloneTrainingConfig = {
  trainingType: 'z2_group',
  durationMinutes: 45,
  botErgEnabled: true,
};

export function getDefaultTrainingStyleForType(
  type: TrainingSessionType
): 'chaingang' | 'paceline' {
  return type === 'chaingang' ? 'chaingang' : 'paceline';
}

export function getTrainingTypeDisplayLabel(
  trainingType: TrainingSessionType,
  structuredWorkout?: ParsedStructuredWorkout
): string {
  const workoutTitle = structuredWorkout?.name?.trim();
  if (workoutTitle) return workoutTitle;
  switch (trainingType) {
    case 'z2_group':
      return 'Team Z2 Base';
    case 'chaingang':
      return 'Team Chaingang';
    case 'recon':
      return 'Course Recon Preview';
    case 'team_shootout':
      return 'Team Shootout';
    case 'intervals_threshold':
      return 'Threshold Workout';
    case 'intervals_vo2':
      return 'VO2 Max Workout';
    case 'intervals_sprint':
      return 'Sprint Workout';
    default:
      return 'Training Ride';
  }
}

export function formatStandaloneTrainingSummary(
  config: StandaloneTrainingConfig
): string {
  const base = getTrainingTypeDisplayLabel(config.trainingType, config.structuredWorkout);
  const mins = Math.max(5, Math.round(config.durationMinutes));
  if (config.trainingType === 'z2_group' && !config.structuredWorkout) {
    return `${base} · ${config.botErgEnabled ? 'Bot ERG' : 'Fixed Pack'} · ${mins}m`;
  }
  return `${base} · ${mins}m`;
}
