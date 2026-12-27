/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { StageRaceDefinition, StageRaceStage } from './types.ts';
import { compactRouteForStorage, StorageLike } from './savedRoutes.ts';
import { STAGE_RACE_PRESETS } from './stageRace.ts';
import { appHeavyStorage } from './appStorage.ts';
import { isUciRaceCategory } from './uciCategories.ts';

export const SAVED_STAGE_RACES_STORAGE_KEY = 'velopixel_saved_stage_races_v1';


export function isOfficialStageRacePresetId(tourId: string): boolean {
  return STAGE_RACE_PRESETS.some((entry) => entry.id === tourId);
}

/**
 * Generates an empty custom StageRaceDefinition with a unique ID and
 * non-colliding default name (e.g. "Custom Stage Race", "Custom Stage Race 2").
 */
export function createEmptyCustomStageRace(
  existingTours: ReadonlyArray<Pick<StageRaceDefinition, 'name'>> = []
): StageRaceDefinition {
  const existingNames = new Set(
    existingTours.map((t) => (t.name || '').trim().toLowerCase())
  );
  let candidateName = 'Custom Stage Race';
  if (existingNames.has(candidateName.toLowerCase())) {
    let suffix = 2;
    while (existingNames.has(`custom stage race ${suffix}`)) {
      suffix += 1;
    }
    candidateName = `Custom Stage Race ${suffix}`;
  }

  return {
    id: `custom-tour-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    name: candidateName,
    description: 'Custom multi-stage tour built from scratch in the Stage Race Editor.',
    uciCategory: 'exhibition',
    stages: [],
    isCustom: true,
    updatedAt: Date.now(),
  };
}

/**
 * Compacts a StageRaceDefinition for reliable localStorage persistence by
 * renumbering stages and compacting each stage's CourseRoute profile.
 */
export function compactStageRaceForStorage(tour: StageRaceDefinition): StageRaceDefinition {
  const cleanedName = (tour.name || '').trim() || 'Custom Stage Race';
  const cleanedDesc = (tour.description || '').trim();
  const compactedStages: StageRaceStage[] = (Array.isArray(tour.stages) ? tour.stages : []).map(
    (stage, idx) => ({
      ...stage,
      stageNumber: idx + 1,
      name: (stage.name || `Stage ${idx + 1}`).trim() || `Stage ${idx + 1}`,
      route: stage.route ? compactRouteForStorage(stage.route) : null,
    })
  );

  const cleanedBadge =
    typeof tour.badgeEmoji === 'string' && tour.badgeEmoji.trim().length > 0
      ? tour.badgeEmoji.trim()
      : undefined;

  return {
    ...tour,
    name: cleanedName,
    description: cleanedDesc,
    badgeEmoji: cleanedBadge,
    ...(isUciRaceCategory(tour.uciCategory) ? { uciCategory: tour.uciCategory } : {}),
    stages: compactedStages,
    isCustom: true,
    updatedAt: tour.updatedAt ?? Date.now(),
  };
}

function isValidStoredTour(raw: unknown): raw is StageRaceDefinition {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Partial<StageRaceDefinition>;
  return (
    typeof candidate.id === 'string' &&
    candidate.id.trim().length > 0 &&
    typeof candidate.name === 'string' &&
    Array.isArray(candidate.stages)
  );
}

export function loadSavedStageRaces(storageArg?: StorageLike | null): StageRaceDefinition[] {
  const storage = storageArg ?? appHeavyStorage;
  if (!storage) return [];

  try {
    const raw = storage.getItem(SAVED_STAGE_RACES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isValidStoredTour)
      .filter((t) => !isOfficialStageRacePresetId(t.id))
      .map((t) => ({
        ...t,
        description: typeof t.description === 'string' ? t.description : '',
        stages: t.stages.map((s, idx) => ({
          ...s,
          stageNumber: idx + 1,
        })),
        isCustom: true,
      }));
  } catch {
    return [];
  }
}

export function upsertSavedStageRace(
  tour: StageRaceDefinition,
  storageArg?: StorageLike | null
): { tours: StageRaceDefinition[]; savedTour: StageRaceDefinition; error?: string } {
  const storage = storageArg ?? appHeavyStorage;
  const existing = loadSavedStageRaces(storage);

  const safeId =
    tour.id && !isOfficialStageRacePresetId(tour.id)
      ? tour.id
      : `custom-tour-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

  const prepared = compactStageRaceForStorage({
    ...tour,
    id: safeId,
    isCustom: true,
    updatedAt: Date.now(),
  });

  const existingIdx = existing.findIndex((t) => t.id === prepared.id);
  const nextTours =
    existingIdx >= 0
      ? existing.map((t, idx) => (idx === existingIdx ? prepared : t))
      : [prepared, ...existing];

  if (storage) {
    try {
      storage.setItem(SAVED_STAGE_RACES_STORAGE_KEY, JSON.stringify(nextTours));
    } catch {
      return {
        tours: existing,
        savedTour: prepared,
        error:
          'Browser storage quota reached. Export or delete older custom tours to free space.',
      };
    }
  }

  return { tours: nextTours, savedTour: prepared };
}

export function deleteSavedStageRace(
  tourId: string,
  storageArg?: StorageLike | null
): StageRaceDefinition[] {
  const storage = storageArg ?? appHeavyStorage;
  const existing = loadSavedStageRaces(storage);
  const nextTours = existing.filter((t) => t.id !== tourId);

  if (storage) {
    try {
      storage.setItem(SAVED_STAGE_RACES_STORAGE_KEY, JSON.stringify(nextTours));
    } catch {
      // Ignore write failure on deletion
    }
  }

  return nextTours;
}
