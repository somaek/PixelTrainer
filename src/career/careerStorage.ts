/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { computeCareerRiderRating, type Division } from './careerProgression.ts';
import {
  sanitizeCareerSkinTone,
  syncCareerTeamTierWithTopNRatings,
  type CareerOriginMode,
  type CareerSaveState,
  type TeamTier,
} from './careerState.ts';
import { sanitizeDsExecutionTrackerState } from './dsExecutionGrader.ts';
import { deduplicateCareerSchedule } from './careerCalendarAndFastSim.ts';
import { appHeavyStorage, type StorageLike } from '../game/appStorage.ts';
import { resolveUciRaceCategory } from '../game/uciCategories.ts';
import {
  resolveCustomRiderProfileId,
  upsertCustomRiderProfileFromCareer,
} from './customRiderVault.ts';

export const CAREER_SLOT_COUNT = 3;
export const CAREER_SLOTS_STORAGE_KEY = 'velopixel_career_slots_v1';

export type CareerSlotIndex = 0 | 1 | 2;

export type CareerSaveSlots = [
  CareerSaveState | null,
  CareerSaveState | null,
  CareerSaveState | null,
];

export interface CareerSlotSummary {
  slotIndex: CareerSlotIndex;
  slotId: string;
  playerName: string;
  division: Division;
  team: string;
  teamTier: TeamTier;
  seasonYear: number;
  rating: number;
  dsTrust: number;
  updatedAt: number;
  retired: boolean;
  careerOriginMode?: CareerOriginMode;
}

export function createEmptyCareerSlots(): CareerSaveSlots {
  return [null, null, null];
}

export function isValidCareerSaveState(value: unknown): value is CareerSaveState {
  if (!value || typeof value !== 'object') return false;
  const c = value as Partial<CareerSaveState>;
  return (
    c.version === 1 &&
    typeof c.slotId === 'string' &&
    (c.division === 'men' || c.division === 'women') &&
    typeof c.seasonYear === 'number' &&
    typeof c.playerRiderId === 'string' &&
    typeof c.playerName === 'string' &&
    typeof c.currentTeam === 'string' &&
    Boolean(c.playerStats && typeof c.playerStats.criticalPower === 'number') &&
    Boolean(c.worldRosterOverlay && typeof c.worldRosterOverlay.deltas === 'object') &&
    Array.isArray(c.schedule) &&
    Array.isArray(c.activeJerseys)
  );
}

export function resolveCareerSlotIndex(
  slotIdOrIndex: CareerSlotIndex | string
): CareerSlotIndex {
  if (slotIdOrIndex === 0 || slotIdOrIndex === 1 || slotIdOrIndex === 2) {
    return slotIdOrIndex;
  }
  const match = String(slotIdOrIndex).match(/([0-2])$/);
  if (match) {
    const parsed = Number(match[1]);
    if (parsed === 0 || parsed === 1 || parsed === 2) {
      return parsed;
    }
  }
  return 0;
}

function getStorage(storageArg?: StorageLike | null): StorageLike | null {
  return storageArg ?? appHeavyStorage;
}

export function normalizeCareerSaveState(raw: CareerSaveState): CareerSaveState {
  const sanitizedSkinTone = sanitizeCareerSkinTone(raw.skinTone);
  const { skinTone: _ignoredSkinTone, ...rest } = raw;
  const normalizedSchedule = Array.isArray(raw.schedule)
    ? raw.schedule.map((item) => ({
        ...item,
        uciCategory: resolveUciRaceCategory({
          uciCategory: item.uciCategory,
          tier: item.kind === 'worlds' ? 1 : item.kind === 'nationals' ? 2 : item.tier,
          stageCount: item.stageCount,
          name: item.eventName,
          isGrandTour: item.stageCount >= 8,
        }),
      }))
    : [];
  const baseNormalized: CareerSaveState = {
    ...rest,
    ...(sanitizedSkinTone ? { skinTone: sanitizedSkinTone } : {}),
    careerOriginMode: raw.careerOriginMode ?? 'custom',
    worldRosterOverlay: {
      seasonYear: raw.seasonYear,
      deltas: {},
      regens: [],
    },
    schedule: normalizedSchedule,
    activeCareerMidRace: raw.activeCareerMidRace
      ? {
          ...raw.activeCareerMidRace,
          dsTrackerState: sanitizeDsExecutionTrackerState(
            raw.activeCareerMidRace.dsTrackerState
          ),
        }
      : null,
    activeCareerStageRace: raw.activeCareerStageRace
      ? {
          ...raw.activeCareerStageRace,
          midStageDsTrackerState: sanitizeDsExecutionTrackerState(
            raw.activeCareerStageRace.midStageDsTrackerState
          ),
        }
      : null,
  };
  const deduplicated = deduplicateCareerSchedule({ career: baseNormalized }).career;
  return syncCareerTeamTierWithTopNRatings(deduplicated);
}

export function loadCareerSlots(
  storageArg?: StorageLike | null
): CareerSaveSlots {
  const storage = getStorage(storageArg);
  const result = createEmptyCareerSlots();
  if (!storage) return result;
  try {
    const raw = storage.getItem(CAREER_SLOTS_STORAGE_KEY);
    if (!raw) return result;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return result;
    for (let i = 0; i < CAREER_SLOT_COUNT; i++) {
      if (isValidCareerSaveState(parsed[i])) {
        result[i] = normalizeCareerSaveState(parsed[i]);
      }
    }
  } catch {
    return createEmptyCareerSlots();
  }
  return result;
}

export function saveCareerSlots(
  slots: CareerSaveSlots,
  storageArg?: StorageLike | null
): void {
  const storage = getStorage(storageArg);
  if (!storage) return;
  const normalized: CareerSaveSlots = [
    slots[0] ?? null,
    slots[1] ?? null,
    slots[2] ?? null,
  ];
  try {
    storage.setItem(CAREER_SLOTS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Storage quota errors handled gracefully by appStorage write error subscribers
  }
}

export function saveCareerSlot(
  slotIdOrIndex: CareerSlotIndex | string,
  state: CareerSaveState,
  storageArg?: StorageLike | null
): CareerSaveSlots {
  const slots = loadCareerSlots(storageArg);
  const idx =
    typeof slotIdOrIndex === 'number'
      ? resolveCareerSlotIndex(slotIdOrIndex)
      : (() => {
          const existingIdx = slots.findIndex((s) => s?.slotId === slotIdOrIndex);
          return existingIdx >= 0
            ? (existingIdx as CareerSlotIndex)
            : resolveCareerSlotIndex(slotIdOrIndex);
        })();
  const isCustom = state.careerOriginMode !== 'existing-pro';
  const stamped: CareerSaveState = {
    ...state,
    ...(isCustom
      ? { customRiderProfileId: resolveCustomRiderProfileId(state) }
      : {}),
    updatedAt: Date.now(),
  };
  slots[idx] = stamped;
  saveCareerSlots(slots, storageArg);
  if (isCustom) {
    upsertCustomRiderProfileFromCareer(stamped, storageArg);
  }
  return slots;
}

export function deleteCareerSlot(
  slotIdOrIndex: CareerSlotIndex | string,
  storageArg?: StorageLike | null
): CareerSaveSlots {
  const slots = loadCareerSlots(storageArg);
  if (typeof slotIdOrIndex === 'number') {
    const idx = resolveCareerSlotIndex(slotIdOrIndex);
    slots[idx] = null;
  } else {
    const existingIdx = slots.findIndex((s) => s?.slotId === slotIdOrIndex);
    if (existingIdx >= 0) {
      slots[existingIdx] = null;
    } else {
      slots[resolveCareerSlotIndex(slotIdOrIndex)] = null;
    }
  }
  saveCareerSlots(slots, storageArg);
  return slots;
}

export function countActiveCareerSlots(slots: CareerSaveSlots): number {
  return slots.filter((s) => s !== null && !s.retired).length;
}

export function countOccupiedCareerSlots(slots: CareerSaveSlots): number {
  return slots.filter((s) => s !== null).length;
}

export function getCareerSlotSummary(
  state: CareerSaveState,
  slotIndex: CareerSlotIndex = resolveCareerSlotIndex(state.slotId)
): CareerSlotSummary {
  const derived = computeCareerRiderRating(state.playerStats);
  return {
    slotIndex,
    slotId: state.slotId,
    playerName: state.playerName,
    division: state.division,
    team: state.currentTeam,
    teamTier: state.currentTeamTier,
    seasonYear: state.seasonYear,
    rating: derived.rating,
    dsTrust: state.dsTrust,
    updatedAt: state.updatedAt ?? 0,
    retired: state.retired,
    careerOriginMode: state.careerOriginMode ?? 'custom',
  };
}
