/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  computeCareerRiderRating,
  PERSONAL_CDA_FLOOR,
  type Division,
  type RiderProgressionStats,
} from './careerProgression.ts';
import {
  sanitizeCareerSkinTone,
  type CareerOriginTier,
  type CareerSaveState,
} from './careerState.ts';
import type { ProRiderDefinition } from '../game/rosterData.ts';
import { appHeavyStorage, type StorageLike } from '../game/appStorage.ts';

export const CUSTOM_RIDER_VAULT_STORAGE_KEY = 'velopixel_custom_rider_vault_v1';
export const CUSTOM_RIDER_VAULT_TOMBSTONES_STORAGE_KEY =
  'velopixel_custom_rider_vault_deleted_v1';

export interface CustomRiderProfile {
  id: string;
  name: string;
  nationality: string;
  division: Division;
  phenotype: ProRiderDefinition['phenotype'];
  age: number;
  skinTone?: string;
  originTier: CareerOriginTier;
  playerStats: RiderProgressionStats;
  rating: number;
  lastTeam: string;
  lastSeasonYear: number;
  sourceSlotId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface CustomRiderVaultExportBundle {
  format: 'velopixel-custom-riders';
  version: 1;
  exportedAt: number;
  riders: CustomRiderProfile[];
}

export type ParseCustomRiderImportResult =
  | { ok: true; riders: CustomRiderProfile[] }
  | { ok: false; error: string };

const VALID_ORIGIN_TIERS = new Set<CareerOriginTier>([
  'continental_neopro',
  'worldtour_prospect',
  'established_pro',
]);

const VALID_PHENOTYPES = new Set<ProRiderDefinition['phenotype']>([
  'All-Rounder',
  'Climber',
  'Sprinter',
  'Puncheur',
  'Rouleur',
  'Domestique',
]);

const clamp = (v: number, min: number, max: number) =>
  Math.min(max, Math.max(min, v));

function getStorage(storageArg?: StorageLike | null): StorageLike | null {
  return storageArg ?? appHeavyStorage;
}

function slugifyIdPart(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

/**
 * Generates a permanent, slot-independent identifier for a newly created custom rider.
 */
export function generateCustomRiderProfileId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `custom-rider-${ts}-${rand}`;
}

/**
 * Resolves a stable profile ID for a custom Career Mode save.
 * Saves that predate the vault get a deterministic ID so repeated backfills update in place.
 */
export function resolveCustomRiderProfileId(
  state: Pick<CareerSaveState, 'customRiderProfileId' | 'slotId' | 'division' | 'playerName'>
): string {
  if (
    typeof state.customRiderProfileId === 'string' &&
    state.customRiderProfileId.trim().length > 0
  ) {
    return state.customRiderProfileId.trim();
  }
  const slotPart = slugifyIdPart(state.slotId || 'slot') || 'slot';
  const namePart = slugifyIdPart(state.playerName || 'rider') || 'rider';
  return `legacy-${slotPart}-${state.division}-${namePart}`;
}

function isValidStatsObject(value: unknown): value is RiderProgressionStats {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<RiderProgressionStats>;
  return (
    (s.division === 'men' || s.division === 'women') &&
    typeof s.criticalPower === 'number' &&
    Number.isFinite(s.criticalPower) &&
    typeof s.wPrimeJoules === 'number' &&
    Number.isFinite(s.wPrimeJoules) &&
    typeof s.maxSprintPower === 'number' &&
    Number.isFinite(s.maxSprintPower) &&
    typeof s.weightKg === 'number' &&
    Number.isFinite(s.weightKg) &&
    typeof s.personalCda === 'number' &&
    Number.isFinite(s.personalCda)
  );
}

export function isValidCustomRiderProfile(
  value: unknown
): value is CustomRiderProfile {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<CustomRiderProfile>;
  return (
    typeof p.id === 'string' &&
    p.id.trim().length > 0 &&
    typeof p.name === 'string' &&
    p.name.trim().length > 0 &&
    typeof p.nationality === 'string' &&
    (p.division === 'men' || p.division === 'women') &&
    typeof p.phenotype === 'string' &&
    typeof p.age === 'number' &&
    Number.isFinite(p.age) &&
    isValidStatsObject(p.playerStats)
  );
}

export function normalizeCustomRiderProfile(
  raw: CustomRiderProfile
): CustomRiderProfile {
  const division: Division = raw.division === 'women' ? 'women' : 'men';
  const rawStats = raw.playerStats;
  const weightKg = Number(clamp(rawStats.weightKg, 42, 105).toFixed(1));
  const startingWeightKg = Number(
    clamp(
      typeof rawStats.startingWeightKg === 'number' &&
        Number.isFinite(rawStats.startingWeightKg)
        ? rawStats.startingWeightKg
        : weightKg,
      42,
      105
    ).toFixed(1)
  );
  const heightCm = Math.round(
    clamp(
      typeof rawStats.heightCm === 'number' && Number.isFinite(rawStats.heightCm)
        ? rawStats.heightCm
        : division === 'women'
          ? 168
          : 178,
      148,
      210
    )
  );
  const personalCda = Number(
    clamp(rawStats.personalCda, PERSONAL_CDA_FLOOR, 0.34).toFixed(4)
  );
  const teamAeroBonus = Number(
    clamp(
      typeof rawStats.teamAeroBonus === 'number' &&
        Number.isFinite(rawStats.teamAeroBonus)
        ? rawStats.teamAeroBonus
        : 0,
      0,
      0.025
    ).toFixed(4)
  );
  const playerStats: RiderProgressionStats = {
    division,
    criticalPower: Math.round(clamp(rawStats.criticalPower, 120, 650)),
    wPrimeJoules: Math.round(clamp(rawStats.wPrimeJoules, 6000, 45000)),
    maxSprintPower: Math.round(clamp(rawStats.maxSprintPower, 400, 2200)),
    weightKg,
    startingWeightKg,
    heightCm,
    personalCda,
    teamAeroBonus,
  };
  const derived = computeCareerRiderRating(playerStats);
  const sanitizedSkin = sanitizeCareerSkinTone(raw.skinTone);
  const phenotype = VALID_PHENOTYPES.has(raw.phenotype)
    ? raw.phenotype
    : 'All-Rounder';
  const originTier = VALID_ORIGIN_TIERS.has(raw.originTier)
    ? raw.originTier
    : 'continental_neopro';
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
      ? raw.updatedAt
      : Date.now();
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
      ? Math.min(raw.createdAt, updatedAt)
      : updatedAt;

  return {
    id: raw.id.trim(),
    name: raw.name.trim().slice(0, 48) || 'Custom Rider',
    nationality: (raw.nationality || 'USA').toUpperCase().trim().slice(0, 4) || 'USA',
    division,
    phenotype,
    age: Math.round(clamp(raw.age, 17, 50)),
    ...(sanitizedSkin ? { skinTone: sanitizedSkin } : {}),
    originTier,
    playerStats,
    rating: derived.rating,
    lastTeam:
      typeof raw.lastTeam === 'string' && raw.lastTeam.trim().length > 0
        ? raw.lastTeam.trim()
        : 'Free Agent',
    lastSeasonYear:
      typeof raw.lastSeasonYear === 'number' && Number.isFinite(raw.lastSeasonYear)
        ? Math.round(raw.lastSeasonYear)
        : 2026,
    ...(typeof raw.sourceSlotId === 'string' && raw.sourceSlotId.trim().length > 0
      ? { sourceSlotId: raw.sourceSlotId.trim() }
      : {}),
    createdAt,
    updatedAt,
  };
}

function sortProfiles(profiles: CustomRiderProfile[]): CustomRiderProfile[] {
  return [...profiles].sort((a, b) => {
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    if (b.rating !== a.rating) return b.rating - a.rating;
    return a.name.localeCompare(b.name);
  });
}

export function loadCustomRiderProfiles(
  storageArg?: StorageLike | null
): CustomRiderProfile[] {
  const storage = getStorage(storageArg);
  if (!storage) return [];
  try {
    const raw = storage.getItem(CUSTOM_RIDER_VAULT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const byId = new Map<string, CustomRiderProfile>();
    for (const item of parsed) {
      if (!isValidCustomRiderProfile(item)) continue;
      const normalized = normalizeCustomRiderProfile(item);
      const prev = byId.get(normalized.id);
      if (!prev || normalized.updatedAt >= prev.updatedAt) {
        byId.set(normalized.id, normalized);
      }
    }
    return sortProfiles(Array.from(byId.values()));
  } catch {
    return [];
  }
}

export function saveCustomRiderProfiles(
  profiles: ReadonlyArray<CustomRiderProfile>,
  storageArg?: StorageLike | null
): void {
  const storage = getStorage(storageArg);
  if (!storage) return;
  try {
    const normalized = sortProfiles(profiles.map(normalizeCustomRiderProfile));
    storage.setItem(CUSTOM_RIDER_VAULT_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Storage quota errors handled gracefully by appStorage write error subscribers
  }
}

export function loadDeletedCustomRiderIds(
  storageArg?: StorageLike | null
): Record<string, number> {
  const storage = getStorage(storageArg);
  if (!storage) return {};
  try {
    const raw = storage.getItem(CUSTOM_RIDER_VAULT_TOMBSTONES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, number> = {};
    for (const [id, ts] of Object.entries(parsed)) {
      if (id.trim().length > 0 && typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
        result[id] = ts;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function saveDeletedCustomRiderIds(
  tombstones: Record<string, number>,
  storageArg?: StorageLike | null
): void {
  const storage = getStorage(storageArg);
  if (!storage) return;
  try {
    // Cap tombstones at 200 most recent entries so storage stays lightweight
    const entries = Object.entries(tombstones)
      .filter(([id, ts]) => id.trim().length > 0 && typeof ts === 'number' && Number.isFinite(ts))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 200);
    const trimmed = Object.fromEntries(entries);
    storage.setItem(
      CUSTOM_RIDER_VAULT_TOMBSTONES_STORAGE_KEY,
      JSON.stringify(trimmed)
    );
  } catch {
    // Ignore quota errors gracefully
  }
}

/**
 * Extracts a standalone CustomRiderProfile snapshot from a CareerSaveState.
 * Returns null for Existing Pro takeover saves so only custom riders enter the vault.
 */
export function extractCustomRiderProfileFromCareer(
  state: CareerSaveState,
  existing?: CustomRiderProfile | null,
  timestamp?: number
): CustomRiderProfile | null {
  if (state.careerOriginMode === 'existing-pro') return null;
  const now = timestamp ?? state.updatedAt ?? Date.now();
  const id = resolveCustomRiderProfileId(state);
  const derived = computeCareerRiderRating(state.playerStats);
  return normalizeCustomRiderProfile({
    id,
    name: state.playerName,
    nationality: state.nationality,
    division: state.division,
    phenotype: state.phenotype,
    age: state.age,
    ...(state.skinTone ? { skinTone: state.skinTone } : {}),
    originTier: state.originTier,
    playerStats: { ...state.playerStats },
    rating: derived.rating,
    lastTeam: state.currentTeam,
    lastSeasonYear: state.seasonYear,
    sourceSlotId: state.slotId,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  });
}

/**
 * Automatically creates or updates a custom rider's backup entry in place.
 * Existing Pro saves are skipped.
 */
export function upsertCustomRiderProfileFromCareer(
  state: CareerSaveState,
  storageArg?: StorageLike | null,
  options?: { respectNewerTombstone?: boolean }
): { profile: CustomRiderProfile | null; profiles: CustomRiderProfile[] } {
  const existingProfiles = loadCustomRiderProfiles(storageArg);
  if (state.careerOriginMode === 'existing-pro') {
    return { profile: null, profiles: existingProfiles };
  }

  const profileId = resolveCustomRiderProfileId(state);
  const tombstones = loadDeletedCustomRiderIds(storageArg);
  const deletedAt = tombstones[profileId] ?? 0;
  const saveTs =
    typeof state.updatedAt === 'number' && Number.isFinite(state.updatedAt)
      ? state.updatedAt
      : Date.now();

  if (options?.respectNewerTombstone && deletedAt >= saveTs) {
    return { profile: null, profiles: existingProfiles };
  }

  const existing = existingProfiles.find((p) => p.id === profileId) ?? null;
  const nextProfile = extractCustomRiderProfileFromCareer(state, existing, saveTs);
  if (!nextProfile) {
    return { profile: null, profiles: existingProfiles };
  }

  const nextProfiles = sortProfiles([
    nextProfile,
    ...existingProfiles.filter((p) => p.id !== profileId),
  ]);
  saveCustomRiderProfiles(nextProfiles, storageArg);

  // If the user explicitly continued upgrading/saving this rider after deleting an old backup,
  // clear the stale tombstone so the fresh snapshot syncs across devices.
  if (deletedAt > 0 && saveTs > deletedAt) {
    const nextTombstones = { ...tombstones };
    delete nextTombstones[profileId];
    saveDeletedCustomRiderIds(nextTombstones, storageArg);
  }

  return { profile: nextProfile, profiles: nextProfiles };
}

/**
 * Ensures any custom riders already present in the 3 career save slots are backed up
 * into the standalone vault (for upgrades from older app versions).
 */
export function backfillCustomRiderVaultFromCareerSlots(
  slots: ReadonlyArray<CareerSaveState | null>,
  storageArg?: StorageLike | null
): CustomRiderProfile[] {
  const existing = loadCustomRiderProfiles(storageArg);
  const byId = new Map(existing.map((p) => [p.id, p]));
  const tombstones = loadDeletedCustomRiderIds(storageArg);
  let changed = false;

  for (const slot of slots) {
    if (!slot || slot.careerOriginMode === 'existing-pro') continue;
    const profileId = resolveCustomRiderProfileId(slot);
    const slotTs =
      typeof slot.updatedAt === 'number' && Number.isFinite(slot.updatedAt) && slot.updatedAt > 0
        ? slot.updatedAt
        : Date.now();
    const deletedAt = tombstones[profileId] ?? 0;
    if (deletedAt >= slotTs) continue;

    const prev = byId.get(profileId);
    if (!prev || slotTs > prev.updatedAt) {
      const next = extractCustomRiderProfileFromCareer(slot, prev ?? null, slotTs);
      if (next) {
        byId.set(next.id, next);
        changed = true;
      }
    }
  }

  const sorted = sortProfiles(Array.from(byId.values()));
  if (changed) {
    saveCustomRiderProfiles(sorted, storageArg);
  }
  return sorted;
}

export function renameCustomRiderProfile(
  profileId: string,
  nextName: string,
  storageArg?: StorageLike | null
): CustomRiderProfile[] {
  const cleaned = nextName.trim().slice(0, 48);
  const profiles = loadCustomRiderProfiles(storageArg);
  if (!cleaned) return profiles;
  const now = Date.now();
  const nextProfiles = sortProfiles(
    profiles.map((p) =>
      p.id === profileId
        ? normalizeCustomRiderProfile({
            ...p,
            name: cleaned,
            updatedAt: Math.max(now, p.updatedAt + 1),
          })
        : p
    )
  );
  saveCustomRiderProfiles(nextProfiles, storageArg);
  return nextProfiles;
}

export function deleteCustomRiderProfile(
  profileId: string,
  storageArg?: StorageLike | null
): CustomRiderProfile[] {
  const profiles = loadCustomRiderProfiles(storageArg);
  const target = profiles.find((p) => p.id === profileId);
  const nextProfiles = profiles.filter((p) => p.id !== profileId);
  saveCustomRiderProfiles(nextProfiles, storageArg);

  const tombstones = loadDeletedCustomRiderIds(storageArg);
  const now = Date.now();
  tombstones[profileId] = Math.max(now, (target?.updatedAt ?? 0) + 1);
  saveDeletedCustomRiderIds(tombstones, storageArg);

  return nextProfiles;
}

export function serializeCustomRiderProfilesExport(
  profiles: ReadonlyArray<CustomRiderProfile>
): string {
  const bundle: CustomRiderVaultExportBundle = {
    format: 'velopixel-custom-riders',
    version: 1,
    exportedAt: Date.now(),
    riders: sortProfiles(profiles.map(normalizeCustomRiderProfile)),
  };
  return JSON.stringify(bundle, null, 2);
}

export function parseCustomRiderProfilesImport(
  jsonText: string
): ParseCustomRiderImportResult {
  if (!jsonText || !jsonText.trim()) {
    return { ok: false, error: 'File is empty.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'Could not read JSON. Check that the file is valid.' };
  }

  let rawCandidates: unknown[] = [];
  if (Array.isArray(parsed)) {
    rawCandidates = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.riders)) {
      rawCandidates = obj.riders;
    } else if (isValidCustomRiderProfile(obj)) {
      rawCandidates = [obj];
    } else {
      return {
        ok: false,
        error: 'Unrecognized backup format. Export a rider JSON from the Rider Vault first.',
      };
    }
  } else {
    return { ok: false, error: 'Invalid backup file contents.' };
  }

  const valid = rawCandidates
    .filter(isValidCustomRiderProfile)
    .map(normalizeCustomRiderProfile);

  if (valid.length === 0) {
    return { ok: false, error: 'No valid custom rider profiles were found in this file.' };
  }

  return { ok: true, riders: sortProfiles(valid) };
}

export function importCustomRiderProfiles(
  incoming: ReadonlyArray<CustomRiderProfile>,
  storageArg?: StorageLike | null
): {
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  profiles: CustomRiderProfile[];
} {
  const existing = loadCustomRiderProfiles(storageArg);
  const byId = new Map(existing.map((p) => [p.id, p]));
  const tombstones = loadDeletedCustomRiderIds(storageArg);
  const nextTombstones = { ...tombstones };
  let tombstonesChanged = false;
  let importedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;

  for (const raw of incoming) {
    if (!isValidCustomRiderProfile(raw)) {
      skippedCount++;
      continue;
    }
    const normalized = normalizeCustomRiderProfile(raw);
    const prev = byId.get(normalized.id);
    if (!prev) {
      byId.set(normalized.id, normalized);
      importedCount++;
      if (nextTombstones[normalized.id]) {
        delete nextTombstones[normalized.id];
        tombstonesChanged = true;
      }
    } else if (normalized.updatedAt > prev.updatedAt) {
      byId.set(normalized.id, {
        ...normalized,
        createdAt: Math.min(prev.createdAt, normalized.createdAt),
      });
      updatedCount++;
      if (nextTombstones[normalized.id]) {
        delete nextTombstones[normalized.id];
        tombstonesChanged = true;
      }
    } else {
      skippedCount++;
    }
  }

  const nextProfiles = sortProfiles(Array.from(byId.values()));
  saveCustomRiderProfiles(nextProfiles, storageArg);
  if (tombstonesChanged) {
    saveDeletedCustomRiderIds(nextTombstones, storageArg);
  }
  return { importedCount, updatedCount, skippedCount, profiles: nextProfiles };
}

/**
 * Conflict-safe per-ID merge for cloud sync, keeping the newer snapshot on edits
 * and honoring tombstones whose deletion timestamp is >= the profile's updatedAt.
 */
export function mergeCustomRiderProfilesAndTombstones(
  localProfiles: ReadonlyArray<CustomRiderProfile>,
  remoteProfiles: ReadonlyArray<CustomRiderProfile>,
  localDeleted: Record<string, number> = {},
  remoteDeleted: Record<string, number> = {}
): {
  profiles: CustomRiderProfile[];
  deletedIds: Record<string, number>;
} {
  const deletedIds: Record<string, number> = {};
  const allDeletedKeys = new Set([
    ...Object.keys(localDeleted),
    ...Object.keys(remoteDeleted),
  ]);
  for (const id of allDeletedKeys) {
    const ts = Math.max(localDeleted[id] ?? 0, remoteDeleted[id] ?? 0);
    if (ts > 0) deletedIds[id] = ts;
  }

  const byId = new Map<string, CustomRiderProfile>();
  for (const candidate of [...localProfiles, ...remoteProfiles]) {
    if (!isValidCustomRiderProfile(candidate)) continue;
    const normalized = normalizeCustomRiderProfile(candidate);
    const prev = byId.get(normalized.id);
    if (!prev || normalized.updatedAt > prev.updatedAt) {
      byId.set(normalized.id, normalized);
    }
  }

  const profiles: CustomRiderProfile[] = [];
  for (const [id, profile] of byId.entries()) {
    const deletedAt = deletedIds[id] ?? 0;
    if (deletedAt >= profile.updatedAt) {
      continue;
    }
    if (deletedAt > 0 && profile.updatedAt > deletedAt) {
      delete deletedIds[id];
    }
    profiles.push(profile);
  }

  return {
    profiles: sortProfiles(profiles),
    deletedIds,
  };
}
