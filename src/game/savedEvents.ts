/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CourseRoute,
  DifficultyLevel,
  GroupRideSelection,
  RiderState,
  SeasonSlotIndex,
  StageRaceMidStageSnapshot,
  StageRaceTeamSelection,
  TourDivision,
  TourLockedRiderDef,
} from './types.ts';
import type { PelotonMakeup } from './roster.ts';
import { compactRouteForStorage } from './savedRoutes.ts';
import { restoreMidStageRiders } from './stageRace.ts';
import { applyPreRaceSprintTrainSelectionToSquad } from './sprintTrain.ts';
import { appHeavyStorage, type StorageLike } from './appStorage.ts';

export const SAVED_RIDES_STORAGE_KEY = 'velopixel_saved_rides_v1';
export const MAX_SAVED_RIDES = 8;

export interface SavedSingleRideData {
  version: 1;
  id: string;
  kind: 'single-race' | 'training-ride';
  division: TourDivision;
  makeup: PelotonMakeup;
  difficulty: DifficultyLevel;
  playerRiderId: string;
  playerName: string;
  teamName?: string;
  route: CourseRoute;
  lockedRoster: TourLockedRiderDef[];
  snapshot: StageRaceMidStageSnapshot;
  customTeamSelection?: StageRaceTeamSelection;
  groupRideSelection?: GroupRideSelection;
  groupRidePullDurationSec?: number;
  seasonSlotIndex?: SeasonSlotIndex;
  seasonEventIndex?: number;
  updatedAt: number;
}


export function buildLockedRosterFromRiders(riders: RiderState[]): TourLockedRiderDef[] {
  return riders.map((r, idx) => ({
    id: r.id,
    proId: r.id,
    name: r.name,
    bib: r.bib || idx + 1,
    isPlayer: Boolean(r.isPlayer),
    archetype: r.archetype,
    phenotype: r.phenotype,
    team: r.team,
    nationality: r.nationality,
    jerseyColor: r.jerseyColor,
    accentColor: r.accentColor,
    helmetColor: r.helmetColor,
    skinTone: r.skinTone,
    weightKg: r.weightKg,
    bikeWeightKg: r.bikeWeightKg,
    criticalPower: r.criticalPower,
    wPrimeMax: r.wPrimeMax,
    baseCriticalPower: r.baseCriticalPower ?? r.criticalPower,
    baseWPrimeMax: r.baseWPrimeMax ?? r.wPrimeMax,
    baseMaxSprintPower: r.baseMaxSprintPower ?? r.maxSprintPower,
    seasonFatigue: r.seasonFatigue ?? 0,
    startingGlycogenPct: r.startingGlycogenPct ?? 1.0,
    cdaBase: r.cdaBase,
    maxSprintPower: r.maxSprintPower,
    glycogenMultiplier: r.glycogenMultiplier,
    rating: r.rating,
    compoundScore: r.compoundScore,
    fiveMinutePower: r.fiveMinutePower,
    cdaReductionPercent: r.cdaReductionPercent,
    ratingBonus: r.ratingBonus,
    isRival: r.isRival,
    isUserTeam: r.isUserTeam,
    teamRole: r.teamRole,
    teamTarget: r.teamTarget,
    isTeamAttacker: r.isTeamAttacker,
    teamAttacksRemaining: r.teamAttacksRemaining,
  }));
}

export function restoreSavedRideRiders(saved: SavedSingleRideData): RiderState[] {
  const playerDef = saved.lockedRoster.find((d) => d.isPlayer);
  const restored = restoreMidStageRiders(
    saved.lockedRoster,
    saved.snapshot.riders,
    playerDef?.id
  );
  const resolvedRaceMode: RiderState['raceMode'] =
    saved.kind === 'training-ride' || saved.makeup === 'group-ride'
      ? 'group-ride'
      : saved.makeup === 'world-championships'
      ? 'team'
      : saved.makeup;

  const result = restored.map((r) => ({
    ...r,
    raceMode: resolvedRaceMode,
    harmony: resolvedRaceMode === 'group-ride' ? 100 : r.harmony,
  }));
  const hasSnapshotSprintFlags = result.some(
    (r) =>
      r.isUserTeam &&
      (r.includeInSprintTrain !== undefined ||
        r.isProtectedSprinter !== undefined ||
        r.leadOutOrder !== undefined)
  );
  if (!hasSnapshotSprintFlags && saved.customTeamSelection) {
    applyPreRaceSprintTrainSelectionToSquad(
      result,
      saved.customTeamSelection.protectedSprinterId,
      saved.customTeamSelection.leadOutOrderIds,
      saved.customTeamSelection.sprintTrainIncludedIds
    );
  }
  return result;
}

function compactSavedSingleRide(entry: SavedSingleRideData): SavedSingleRideData {
  return {
    ...entry,
    version: 1,
    route: compactRouteForStorage(entry.route),
    snapshot: {
      ...entry.snapshot,
      commentary: entry.snapshot.commentary.slice(-30),
    },
    updatedAt: entry.updatedAt || Date.now(),
  };
}

export function loadSavedSingleRides(storageArg?: StorageLike | null): SavedSingleRideData[] {
  const storage = storageArg ?? appHeavyStorage;
  if (!storage) return [];
  try {
    const raw = storage.getItem(SAVED_RIDES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is SavedSingleRideData =>
          Boolean(
            item &&
              item.version === 1 &&
              typeof item.id === 'string' &&
              item.route &&
              Array.isArray(item.route.sectors) &&
              item.route.sectors.length > 0 &&
              typeof item.route.totalDistanceKm === 'number' &&
              Number.isFinite(item.route.totalDistanceKm) &&
              item.route.totalDistanceKm > 0 &&
              Array.isArray(item.lockedRoster) &&
              item.lockedRoster.length > 0 &&
              item.snapshot &&
              Array.isArray(item.snapshot.riders)
          )
      )
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch {
    return [];
  }
}

export function saveSingleRideEvent(
  entry: SavedSingleRideData,
  storageArg?: StorageLike | null
): { ok: boolean; rides: SavedSingleRideData[]; saved: SavedSingleRideData } {
  const storage = storageArg ?? appHeavyStorage;
  const compacted = compactSavedSingleRide(entry);
  const existing = loadSavedSingleRides(storage).filter((r) => r.id !== compacted.id);
  const combined = [compacted, ...existing];
  let nextList = combined;
  if (combined.length > MAX_SAVED_RIDES) {
    const seasonRides = combined.filter((r) => r.seasonSlotIndex !== undefined);
    const nonSeasonRides = combined.filter((r) => r.seasonSlotIndex === undefined);
    nextList = [...seasonRides, ...nonSeasonRides]
      .slice(0, MAX_SAVED_RIDES)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  if (!storage) {
    return { ok: false, rides: nextList, saved: compacted };
  }

  try {
    storage.setItem(SAVED_RIDES_STORAGE_KEY, JSON.stringify(nextList));
    return { ok: true, rides: nextList, saved: compacted };
  } catch {
    // Fallback: keep fewer entries and trim commentary if quota is tight
    const trimmed = nextList.slice(0, 3).map((item) => ({
      ...item,
      snapshot: { ...item.snapshot, commentary: [] },
    }));
    try {
      storage.setItem(SAVED_RIDES_STORAGE_KEY, JSON.stringify(trimmed));
      return { ok: true, rides: trimmed, saved: trimmed[0] };
    } catch {
      return { ok: false, rides: nextList, saved: compacted };
    }
  }
}

export function deleteSavedSingleRide(
  rideId: string,
  storageArg?: StorageLike | null
): SavedSingleRideData[] {
  const storage = storageArg ?? appHeavyStorage;
  const nextList = loadSavedSingleRides(storage).filter((r) => r.id !== rideId);
  if (storage) {
    try {
      if (nextList.length === 0 && typeof storage.removeItem === 'function') {
        storage.removeItem(SAVED_RIDES_STORAGE_KEY);
      } else {
        storage.setItem(SAVED_RIDES_STORAGE_KEY, JSON.stringify(nextList));
      }
    } catch {}
  }
  return nextList;
}
