/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  CourseRoute,
  StageRaceDefinition,
  TrainerRaceRecord,
} from '../game/types.ts';
import { normalizeCourseKey } from '../game/trainerRaceHistory.ts';
import type {
  CareerCompletedRaceSummary,
  CareerSaveState,
  CareerScheduleItem,
} from './careerState.ts';

function normalizeLabel(value?: string | null): string {
  if (!value) return '';
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function addNormalizedKey(set: Set<string>, raw?: string | null): void {
  const norm = normalizeLabel(raw);
  if (norm) set.add(norm);
}

/**
 * Resolves the matching TrainerRaceRecord for a completed (or past) CareerScheduleItem.
 *
 * Works seamlessly for BOTH new saves and legacy save files that predate `historyRecordId`:
 * 1. Exact `item.historyRecordId` match (when present and still in history).
 * 2. Fallback matching against `records` using routeId/tourId/courseKey/eventName
 *    plus player riderId/riderName disambiguation and closest timestamp / most recent record.
 */
export function resolveCareerScheduleHistoryRecord(params: {
  item: CareerScheduleItem;
  career: Pick<CareerSaveState, 'playerRiderId' | 'playerName' | 'currentTeam'>;
  records: ReadonlyArray<TrainerRaceRecord>;
  savedRoutes?: ReadonlyArray<CourseRoute>;
  savedCustomTours?: ReadonlyArray<StageRaceDefinition>;
}): TrainerRaceRecord | null {
  const { item, career, records, savedRoutes = [], savedCustomTours = [] } = params;
  if (!records.length || item.status === 'upcoming') return null;

  // 1. Direct link (new saves)
  if (item.historyRecordId) {
    const direct = records.find((r) => r.id === item.historyRecordId);
    if (direct) return direct;
  }

  // Fast-simmed events are never logged as ridden trainer races
  if (item.status === 'fast-simmed') return null;

  const isStageRace = item.stageCount >= 2;
  const targetCourseKeys = new Set<string>();
  const targetNames = new Set<string>();

  addNormalizedKey(targetNames, item.eventName);
  if (item.routeId) {
    targetCourseKeys.add(normalizeCourseKey(item.routeId, item.eventName));
    const route = savedRoutes.find((r) => r.id === item.routeId);
    if (route) {
      targetCourseKeys.add(normalizeCourseKey(route.id, route.name));
      addNormalizedKey(targetNames, route.name);
    }
  }
  if (item.tourId) {
    targetCourseKeys.add(normalizeCourseKey(item.tourId, item.eventName));
    const tour = savedCustomTours.find((t) => t.id === item.tourId);
    if (tour) {
      targetCourseKeys.add(normalizeCourseKey(tour.id, tour.name));
      addNormalizedKey(targetNames, tour.name);
    }
  }

  const playerRiderId = career.playerRiderId;
  const playerNameNorm = normalizeLabel(career.playerName);
  const completedAtHint = item.completedSummary?.completedAt;

  let bestRecord: TrainerRaceRecord | null = null;
  let bestScore = -Infinity;
  let bestTimeDiff = Infinity;

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (isStageRace) {
      if (rec.eventKind !== 'tour-overall' && rec.eventKind !== 'tour-stage') continue;
    } else if (rec.eventKind !== 'single-race') {
      continue;
    }

    const recCourseKey = rec.courseKey || normalizeCourseKey(undefined, rec.courseName);
    const recCourseNameNorm = normalizeLabel(rec.courseName);
    const recTourNameNorm = normalizeLabel(rec.tourName);

    const keyMatch = targetCourseKeys.has(recCourseKey);
    const nameMatch =
      (recCourseNameNorm.length > 0 && targetNames.has(recCourseNameNorm)) ||
      (recTourNameNorm.length > 0 && targetNames.has(recTourNameNorm));

    if (!keyMatch && !nameMatch) continue;

    let score = 0;
    if (isStageRace) {
      score += rec.eventKind === 'tour-overall' ? 200 : 80;
    }
    if (keyMatch) score += 100;
    if (nameMatch) score += 60;

    if (playerRiderId && rec.riderId === playerRiderId) {
      score += 40;
    } else if (playerNameNorm && normalizeLabel(rec.riderName) === playerNameNorm) {
      score += 30;
    }

    const timeDiff =
      typeof completedAtHint === 'number' && Number.isFinite(completedAtHint)
        ? Math.abs(rec.completedAt - completedAtHint)
        : Number.POSITIVE_INFINITY;

    const isBetter =
      score > bestScore ||
      (score === bestScore &&
        (Number.isFinite(timeDiff) && Number.isFinite(bestTimeDiff)
          ? timeDiff < bestTimeDiff
          : bestRecord === null || rec.completedAt > bestRecord.completedAt));

    if (isBetter) {
      bestScore = score;
      bestTimeDiff = timeDiff;
      bestRecord = rec;
    }
  }

  return bestRecord;
}

/**
 * Returns the best available summary object for displaying a past CareerScheduleItem
 * when no full TrainerRaceRecord is available (e.g., fast-simmed, non-trainer ride,
 * or legacy save without a logged history entry).
 */
export function getCareerScheduleFallbackSummary(
  item: CareerScheduleItem
): CareerCompletedRaceSummary {
  if (item.completedSummary) {
    return item.completedSummary;
  }
  return {
    completedAt: 0,
    isFastSimmed: item.status === 'fast-simmed',
    isStageRace: item.stageCount >= 2,
    stagesCompleted: item.status === 'completed' ? item.stageCount : undefined,
  };
}
