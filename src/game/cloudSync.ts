/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  CourseRoute,
  GroupRideSelection,
  SeasonSaveData,
  SeasonSaveSlots,
  SeasonSlotIndex,
  StageRaceDefinition,
  StageRaceSaveData,
  StageRaceSaveSlots,
  StageRaceSlotIndex,
  StageRaceTeamSelection,
  TourDivision,
  TrainerRaceRecord,
  UserPowerProfile,
} from './types.ts';
import {
  countActiveSeasonSlots,
  createEmptySeasonSlots,
  isValidSeasonSaveData,
  SEASON_SLOT_COUNT,
  SEASON_SLOTS_STORAGE_KEY,
} from './season.ts';
import {
  countActiveStageRaceSlots,
  createEmptyStageRaceSlots,
  deriveLegacyStageRaceSavesFromSlots,
  inferTourDivision,
  isValidStageRaceSlotIndex,
  loadStageRaceSlots,
  saveStageRaceSlots,
  STAGE_RACE_SLOT_COUNT,
  validateStageRaceSaveData,
} from './stageRace.ts';
import {
  loadSavedSingleRides,
  SavedSingleRideData,
  SAVED_RIDES_STORAGE_KEY,
  MAX_SAVED_RIDES,
} from './savedEvents.ts';
import {
  loadTrainerRaceHistory,
  saveTrainerRaceHistory,
} from './trainerRaceHistory.ts';
import {
  ACTIVE_ROUTE_STORAGE_KEY,
  compactRouteForStorage,
  invalidateSavedRoutesCache,
  loadSavedRoutes,
  SAVED_ROUTES_STORAGE_KEY,
  StorageLike,
} from './savedRoutes.ts';
import {
  compactStageRaceForStorage,
  loadSavedStageRaces,
  SAVED_STAGE_RACES_STORAGE_KEY,
} from './savedStageRaces.ts';
import {
  DEFAULT_USER_POWER_PROFILE,
  loadUserPowerProfile,
  sanitizeUserPowerProfile,
  saveUserPowerProfile,
  USER_POWER_PROFILE_STORAGE_KEY,
} from './powerScaling.ts';
import {
  getCustomTeamPalettesForDivision,
  getRosterForDivision,
  isCustomRosterActiveForDivision,
  setCustomRosterForDivision,
  TeamKitPalette,
} from './roster.ts';
import { ProRiderDefinition } from './rosterData.ts';
import { appHybridStorage, flushAppStorageWrites } from './appStorage.ts';
import {
  CAREER_SLOT_COUNT,
  CAREER_SLOTS_STORAGE_KEY,
  countActiveCareerSlots,
  createEmptyCareerSlots,
  isValidCareerSaveState,
  normalizeCareerSaveState,
  type CareerSaveSlots,
} from '../career/careerStorage.ts';
import {
  CUSTOM_RIDER_VAULT_STORAGE_KEY,
  CUSTOM_RIDER_VAULT_TOMBSTONES_STORAGE_KEY,
  isValidCustomRiderProfile,
  loadCustomRiderProfiles,
  loadDeletedCustomRiderIds,
  mergeCustomRiderProfilesAndTombstones,
  normalizeCustomRiderProfile,
  saveCustomRiderProfiles,
  saveDeletedCustomRiderIds,
  type CustomRiderProfile,
} from '../career/customRiderVault.ts';

export const SCOPES = ['https://www.googleapis.com/auth/drive.appdata'];

export const CLOUD_SAVE_FILENAME = 'chasse-patate-cloud-save.json';
export const CLOUD_SYNC_META_STORAGE_KEY = 'velopixel_cloud_sync_meta_v1';

const TOUR_DIVISION_KEY = 'velopixel_tour_division_v1';
const PLAYER_RIDER_KEYS: Record<TourDivision, string> = {
  mens: 'velopixel_player_rider_v1',
  womens: 'velopixel_womens_player_rider_v1',
};
const STAGE_TEAM_KEYS: Record<TourDivision, string> = {
  mens: 'velopixel_stage_team_v1',
  womens: 'velopixel_womens_stage_team_v1',
};
const GROUP_RIDE_KEYS: Record<TourDivision, string> = {
  mens: 'velopixel_group_ride_v1',
  womens: 'velopixel_womens_group_ride_v1',
};

export interface CloudSavePreferences {
  tourDivision: TourDivision;
  playerRiderIds: Partial<Record<TourDivision, string>>;
  stageTeams: Partial<Record<TourDivision, StageRaceTeamSelection>>;
  groupRideSelections: Partial<Record<TourDivision, GroupRideSelection>>;
  activeCustomRoute: CourseRoute | null;
  customRosters?: Partial<Record<TourDivision, ProRiderDefinition[] | null>>;
  customTeamPalettes?: Partial<Record<TourDivision, Record<string, TeamKitPalette>>>;
  updatedAt: number;
}

export interface CloudSaveBundle {
  appId: 'chasse-patate';
  schemaVersion: 1;
  updatedAt: number;
  deviceLabel: string;
  revisionHash: string;
  stageRaceSaves: Record<TourDivision, StageRaceSaveData | null>;
  stageRaceSlots?: StageRaceSaveSlots;
  seasonSlots?: SeasonSaveSlots;
  careerSlots?: CareerSaveSlots;
  customRiderProfiles?: CustomRiderProfile[];
  deletedCustomRiderProfileIds?: Record<string, number>;
  savedSingleRides: SavedSingleRideData[];
  trainerRaceHistory: TrainerRaceRecord[];
  customRoutes: CourseRoute[];
  customStageRaces: StageRaceDefinition[];
  powerProfile: UserPowerProfile;
  preferences: CloudSavePreferences;
}

export interface CloudSaveSummary {
  updatedAt: number;
  deviceLabel: string;
  revisionHash: string;
  activeStageRacesCount: number;
  activeSeasonsCount?: number;
  activeCareersCount?: number;
  customRiderProfilesCount?: number;
  savedSingleRidesCount: number;
  raceHistoryCount: number;
  customRoutesCount: number;
  customStageRacesCount: number;
  cpWatts: number;
  maxSprintWatts: number;
  isEmpty: boolean;
}

export interface CloudSyncLocalMeta {
  lastSyncedHash: string;
  lastSyncedAt: number;
  driveFileId?: string;
}

export interface DriveCloudSaveLookupResult {
  fileId: string | null;
  modifiedTimeMs: number | null;
  bundle: CloudSaveBundle | null;
}

// Initialize Firebase App & Auth safely (once)
const firebaseApp =
  getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);

const provider = new GoogleAuthProvider();
for (const scope of SCOPES) {
  provider.addScope(scope);
}

// Strictly in-memory OAuth access token cache (never stored in localStorage/sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedAccessTokenExpiresAt = 0;

export function isOfflineFileProtocol(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.protocol === 'file:';
}

function isCachedTokenFresh(nowMs: number = Date.now()): boolean {
  if (!cachedAccessToken) return false;
  if (cachedAccessTokenExpiresAt > 0 && nowMs >= cachedAccessTokenExpiresAt) {
    return false;
  }
  return true;
}

function setCachedAccessToken(token: string, expiresInSec?: number): void {
  cachedAccessToken = token;
  const ttlSec =
    typeof expiresInSec === 'number' && Number.isFinite(expiresInSec) && expiresInSec > 120
      ? expiresInSec - 90
      : 50 * 60;
  cachedAccessTokenExpiresAt = Date.now() + ttlSec * 1000;
}

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: (user: User | null) => void
) => {
  return onAuthStateChanged(auth, async (user: User | null) => {
    if (user) {
      if (isCachedTokenFresh()) {
        if (onAuthSuccess && cachedAccessToken) {
          onAuthSuccess(user, cachedAccessToken);
        }
      } else if (!isSigningIn) {
        clearCachedAccessToken();
        if (onAuthFailure) onAuthFailure(user);
      }
    } else {
      clearCachedAccessToken();
      if (onAuthFailure) onAuthFailure(null);
    }
  });
};

export const googleSignIn = async (
  loginHint?: string | null
): Promise<{
  user: User;
  accessToken: string;
} | null> => {
  try {
    isSigningIn = true;
    let activeProvider = provider;
    const trimmedHint =
      typeof loginHint === 'string' && loginHint.trim().length > 0
        ? loginHint.trim()
        : null;
    if (trimmedHint) {
      activeProvider = new GoogleAuthProvider();
      for (const scope of SCOPES) {
        activeProvider.addScope(scope);
      }
      activeProvider.setCustomParameters({ login_hint: trimmedHint });
    }
    const result = await signInWithPopup(auth, activeProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Failed to get Google Drive access token from sign-in.');
    }
    setCachedAccessToken(credential.accessToken);
    return { user: result.user, accessToken: credential.accessToken };
  } catch (error: unknown) {
    console.error('Sign in error:', error);
    throw error;
  } finally {
    isSigningIn = false;
  }
};

// Minimal Google Identity Services (GIS) token client types (loaded lazily from accounts.google.com/gsi/client)
interface GisTokenResponse {
  access_token?: string;
  expires_in?: number | string;
  error?: string;
  error_description?: string;
}

interface GisErrorCallbackResponse {
  type?: string;
  message?: string;
}

interface GisTokenClient {
  requestAccessToken(overrideConfig?: {
    prompt?: string;
    hint?: string;
  }): void;
}

interface GoogleIdentityGlobal {
  accounts?: {
    oauth2?: {
      initTokenClient(config: {
        client_id: string;
        scope: string;
        hint?: string;
        callback: (response: GisTokenResponse) => void;
        error_callback?: (error: GisErrorCallbackResponse) => void;
      }): GisTokenClient;
    };
  };
}

const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';
const GIS_RECONNECT_TIMEOUT_MS = 15000;
let gisLoadPromise: Promise<boolean> | null = null;

function getGisGlobal(): GoogleIdentityGlobal | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { google?: GoogleIdentityGlobal }).google ?? null;
}

function getConfiguredOAuthClientId(): string | null {
  const raw = (firebaseConfig as { oAuthClientId?: unknown }).oAuthClientId;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

/**
 * Preloads the Google Identity Services script without opening any popup so that
 * a returning user's click on "Reconnect Drive" can call requestAccessToken synchronously.
 */
export function preloadGoogleIdentityServices(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined' || isOfflineFileProtocol()) {
    return Promise.resolve(false);
  }
  if (!getConfiguredOAuthClientId()) {
    return Promise.resolve(false);
  }
  if (getGisGlobal()?.accounts?.oauth2?.initTokenClient) {
    return Promise.resolve(true);
  }
  if (gisLoadPromise) return gisLoadPromise;

  gisLoadPromise = new Promise<boolean>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${GIS_SCRIPT_SRC}"]`
    );
    if (existing) {
      if (getGisGlobal()?.accounts?.oauth2?.initTokenClient) {
        resolve(true);
        return;
      }
      const timer = window.setTimeout(() => resolve(false), 5000);
      existing.addEventListener(
        'load',
        () => {
          window.clearTimeout(timer);
          resolve(Boolean(getGisGlobal()?.accounts?.oauth2?.initTokenClient));
        },
        { once: true }
      );
      existing.addEventListener(
        'error',
        () => {
          window.clearTimeout(timer);
          gisLoadPromise = null;
          resolve(false);
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = GIS_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    const timer = window.setTimeout(() => resolve(false), 5000);
    script.onload = () => {
      window.clearTimeout(timer);
      resolve(Boolean(getGisGlobal()?.accounts?.oauth2?.initTokenClient));
    };
    script.onerror = () => {
      window.clearTimeout(timer);
      gisLoadPromise = null;
      resolve(false);
    };
    document.head.appendChild(script);
  });

  return gisLoadPromise;
}

export interface GisReconnectResult {
  accessToken: string | null;
  cancelled: boolean;
}

/**
 * Attempts a fast GIS Drive token reconnect for an already-signed-in Firebase user
 * using prompt: '' (skips account chooser / consent dialog when session is valid).
 * Must be called synchronously inside a user click gesture so browsers allow the handshake.
 * Falls back to caller's signInWithPopup when GIS isn't ready or fails, unless the user explicitly closed the popup.
 */
export function reconnectDriveWithGis(loginHint?: string | null): Promise<GisReconnectResult> {
  const clientId = getConfiguredOAuthClientId();
  const initTokenClient = getGisGlobal()?.accounts?.oauth2?.initTokenClient;
  if (!clientId || !initTokenClient || isOfflineFileProtocol()) {
    return Promise.resolve({ accessToken: null, cancelled: false });
  }

  return new Promise<GisReconnectResult>((resolve) => {
    let settled = false;
    const finish = (accessToken: string | null, cancelled = false) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve({ accessToken, cancelled });
    };

    const timer = window.setTimeout(() => finish(null, false), GIS_RECONNECT_TIMEOUT_MS);

    try {
      const hint =
        typeof loginHint === 'string' && loginHint.trim().length > 0
          ? loginHint.trim()
          : undefined;
      const client = initTokenClient({
        client_id: clientId,
        scope: SCOPES.join(' '),
        ...(hint ? { hint } : {}),
        callback: (resp: GisTokenResponse) => {
          if (resp.error || !resp.access_token) {
            finish(null, false);
            return;
          }
          const expiresIn =
            typeof resp.expires_in === 'number'
              ? resp.expires_in
              : typeof resp.expires_in === 'string'
                ? Number(resp.expires_in)
                : undefined;
          setCachedAccessToken(resp.access_token, expiresIn);
          finish(resp.access_token, false);
        },
        error_callback: (err: GisErrorCallbackResponse) => {
          finish(null, err?.type === 'popup_closed');
        },
      });
      client.requestAccessToken({
        prompt: '',
        ...(hint ? { hint } : {}),
      });
    } catch {
      finish(null, false);
    }
  });
}

export const getAccessToken = async (): Promise<string | null> => {
  if (!isCachedTokenFresh()) {
    clearCachedAccessToken();
    return null;
  }
  return cachedAccessToken;
};

export const clearCachedAccessToken = (): void => {
  cachedAccessToken = null;
  cachedAccessTokenExpiresAt = 0;
};

export const logout = async (): Promise<void> => {
  await auth.signOut();
  clearCachedAccessToken();
};


function getDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web Browser';
  const ua = navigator.userAgent || '';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'Windows PC';
  if (/iPad|iPhone|iPod/i.test(ua)) return 'iOS Device';
  if (/Android/i.test(ua)) return 'Android Device';
  if (/Linux/i.test(ua)) return 'Linux PC';
  return 'Web Browser';
}

export function extractStageRaceSlotsFromBundle(
  bundle: Pick<CloudSaveBundle, 'stageRaceSaves' | 'stageRaceSlots'> | null | undefined
): StageRaceSaveSlots {
  const result = createEmptyStageRaceSlots();
  if (!bundle) return result;

  if (Array.isArray(bundle.stageRaceSlots)) {
    for (let i = 0; i < STAGE_RACE_SLOT_COUNT; i++) {
      const valid = validateStageRaceSaveData(bundle.stageRaceSlots[i]);
      if (valid) {
        result[i] = {
          ...valid,
          slotIndex: i as StageRaceSlotIndex,
        };
      }
    }
    return result;
  }

  // Legacy cloud bundle fallback: map mens/womens into slot 0 / slot 1
  let nextIdx = 0;
  for (const div of ['mens', 'womens'] as TourDivision[]) {
    const valid = validateStageRaceSaveData(bundle.stageRaceSaves?.[div]);
    if (valid && nextIdx < STAGE_RACE_SLOT_COUNT) {
      result[nextIdx] = {
        ...valid,
        division: valid.division ?? div,
        slotIndex: nextIdx as StageRaceSlotIndex,
      };
      nextIdx += 1;
    }
  }
  return result;
}

export function extractSeasonSlotsFromBundle(
  bundle: Pick<CloudSaveBundle, 'seasonSlots'> | null | undefined
): SeasonSaveSlots {
  const result = createEmptySeasonSlots();
  if (!bundle || !Array.isArray(bundle.seasonSlots)) return result;
  for (let i = 0; i < SEASON_SLOT_COUNT; i++) {
    const item = bundle.seasonSlots[i];
    if (isValidSeasonSaveData(item)) {
      result[i] = {
        ...item,
        slotIndex: i as SeasonSlotIndex,
      };
    }
  }
  return result;
}

export function extractCareerSlotsFromBundle(
  bundle: Pick<CloudSaveBundle, 'careerSlots'> | null | undefined
): CareerSaveSlots {
  const result = createEmptyCareerSlots();
  if (!bundle || !Array.isArray(bundle.careerSlots)) return result;
  for (let i = 0; i < CAREER_SLOT_COUNT; i++) {
    const item = bundle.careerSlots[i];
    if (isValidCareerSaveState(item)) {
      result[i] = normalizeCareerSaveState(item);
    }
  }
  return result;
}

export function extractCustomRiderProfilesFromBundle(
  bundle: Pick<CloudSaveBundle, 'customRiderProfiles'> | null | undefined
): CustomRiderProfile[] {
  if (!bundle || !Array.isArray(bundle.customRiderProfiles)) return [];
  const byId = new Map<string, CustomRiderProfile>();
  for (const item of bundle.customRiderProfiles) {
    if (!isValidCustomRiderProfile(item)) continue;
    const normalized = normalizeCustomRiderProfile(item);
    const prev = byId.get(normalized.id);
    if (!prev || normalized.updatedAt > prev.updatedAt) {
      byId.set(normalized.id, normalized);
    }
  }
  return Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function extractDeletedCustomRiderIdsFromBundle(
  bundle: Pick<CloudSaveBundle, 'deletedCustomRiderProfileIds'> | null | undefined
): Record<string, number> {
  if (
    !bundle ||
    !bundle.deletedCustomRiderProfileIds ||
    typeof bundle.deletedCustomRiderProfileIds !== 'object' ||
    Array.isArray(bundle.deletedCustomRiderProfileIds)
  ) {
    return {};
  }
  const result: Record<string, number> = {};
  for (const [id, ts] of Object.entries(bundle.deletedCustomRiderProfileIds)) {
    if (id.trim().length > 0 && typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
      result[id] = ts;
    }
  }
  return result;
}

/**
 * Computes a deterministic fingerprint hash of the meaningful save content
 * (ignoring outer envelope timestamps) so we can reliably detect whether
 * local storage and Google Drive hold identical data or have diverged.
 */
export function computeCloudBundleRevisionHash(
  bundle: Omit<CloudSaveBundle, 'revisionHash' | 'updatedAt' | 'deviceLabel'>
): string {
  const slots = extractStageRaceSlotsFromBundle(bundle);
  const seasonSlots = extractSeasonSlotsFromBundle(bundle);
  const careerSlots = extractCareerSlotsFromBundle(bundle);
  const hasAnyCareer = careerSlots.some((c) => c !== null);
  const customRiderProfiles = extractCustomRiderProfilesFromBundle(bundle);
  const deletedCustomRiderIds = extractDeletedCustomRiderIdsFromBundle(bundle);
  const hasCustomRiderData =
    customRiderProfiles.length > 0 || Object.keys(deletedCustomRiderIds).length > 0;
  const hashPayload: Record<string, unknown> = {
    stageRaceSlots: slots.map((slot) =>
      slot
        ? {
            div: inferTourDivision(slot),
            runId: slot.tourRunId ?? null,
            id: slot.tour.id,
            stageIdx: slot.currentStageIndex,
            phase: slot.phase,
            completed: slot.completedStages.length,
            midStageDist: slot.midStageSnapshot?.riders?.[0]?.distance ?? 0,
          }
        : null
    ),
    seasonSlots: seasonSlots.map((s) =>
      s
        ? {
            div: s.division,
            team: s.userTeamName,
            evtIdx: s.currentEventIndex,
            status: s.status,
            logs: s.eventResultsLog.length,
            activeTourStageIdx: s.activeStageRaceSave?.currentStageIndex ?? -1,
            activeTourPhase: s.activeStageRaceSave?.phase ?? null,
            activeTourMidDist:
              s.activeStageRaceSave?.midStageSnapshot?.riders?.[0]?.distance ?? 0,
            activeClassicMidRideId: s.activeClassicMidRideId ?? null,
          }
        : null
    ),
    singleRides: bundle.savedSingleRides.map((r) => ({
      id: r.id,
      updatedAt: r.updatedAt,
      dist: r.snapshot?.riders?.[0]?.distance ?? 0,
    })),
    historyIds: bundle.trainerRaceHistory.map((h) => `${h.id}:${h.notes || ''}`),
    routeIds: bundle.customRoutes.map((r) => `${r.id}:${r.name}:${r.totalDistanceKm}`),
    tourIds: bundle.customStageRaces.map(
      (t) => `${t.id}:${t.name}:${t.badgeEmoji || ''}:${t.stages.length}`
    ),
    power: {
      enabled: bundle.powerProfile.enabled,
      cp: bundle.powerProfile.userCpWatts,
      sprint: bundle.powerProfile.userMaxSprintWatts,
      wPrime: bundle.powerProfile.userWPrimeJoules ?? 0,
      diff: bundle.powerProfile.trainerDifficultyPercent,
      smooth: bundle.powerProfile.powerSmoothingSeconds,
      ring: bundle.powerProfile.maxChainringTeeth,
      cog: bundle.powerProfile.minCogTeeth,
    },
    prefs: {
      div: bundle.preferences.tourDivision,
      riders: bundle.preferences.playerRiderIds,
      activeRouteId: bundle.preferences.activeCustomRoute?.id ?? null,
      customRosterCounts: {
        mens: bundle.preferences.customRosters?.mens?.length ?? 0,
        womens: bundle.preferences.customRosters?.womens?.length ?? 0,
      },
    },
  };
  if (hasAnyCareer) {
    hashPayload.careerSlots = careerSlots.map((c) =>
      c
        ? {
            id: c.slotId,
            div: c.division,
            year: c.seasonYear,
            team: c.currentTeam,
            cp: c.playerStats.criticalPower,
            wp: c.playerStats.wPrimeJoules,
            xp: c.xpBank,
            trust: c.dsTrust,
            rep: c.reputation,
            retired: c.retired,
            updatedAt: c.updatedAt ?? 0,
            activeStageIdx: c.activeCareerStageRace?.stageIndex ?? null,
            activeStageEventId: c.activeCareerStageRace?.eventId ?? null,
            activeStagePhase: c.activeCareerStageRace?.stageRaceSave?.phase ?? null,
            activeStageMidDist:
              c.activeCareerStageRace?.stageRaceSave?.midStageSnapshot?.riders?.[0]?.distance ?? 0,
            activeMidRaceEventId: c.activeCareerMidRace?.eventId ?? null,
            activeMidRaceSavedAt: c.activeCareerMidRace?.savedAt ?? null,
            ...(c.skinTone ? { skinTone: c.skinTone } : {}),
          }
        : null
    );
  }
  if (hasCustomRiderData) {
    hashPayload.customRiderProfiles = customRiderProfiles.map((p) => ({
      id: p.id,
      name: p.name,
      div: p.division,
      age: p.age,
      cp: p.playerStats.criticalPower,
      wp: p.playerStats.wPrimeJoules,
      spr: p.playerStats.maxSprintPower,
      wt: p.playerStats.weightKg,
      cda: p.playerStats.personalCda,
      updatedAt: p.updatedAt,
    }));
    const deletedEntries = Object.entries(deletedCustomRiderIds).sort(([a], [b]) =>
      a.localeCompare(b)
    );
    if (deletedEntries.length > 0) {
      hashPayload.deletedCustomRiderProfileIds = deletedEntries;
    }
  }
  const canonical = JSON.stringify(hashPayload);

  // FNV-1a 32-bit hash formatted as hex
  let hash = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `rev-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function summarizeCloudSaveBundle(
  bundle: CloudSaveBundle | null | undefined
): CloudSaveSummary {
  if (!bundle) {
    return {
      updatedAt: 0,
      deviceLabel: 'None',
      revisionHash: 'empty',
      activeStageRacesCount: 0,
      activeCareersCount: 0,
      savedSingleRidesCount: 0,
      raceHistoryCount: 0,
      customRoutesCount: 0,
      customStageRacesCount: 0,
      cpWatts: DEFAULT_USER_POWER_PROFILE.userCpWatts,
      maxSprintWatts: DEFAULT_USER_POWER_PROFILE.userMaxSprintWatts,
      isEmpty: true,
    };
  }

  const stageRaceSlots = extractStageRaceSlotsFromBundle(bundle);
  const activeStageRacesCount = countActiveStageRaceSlots(stageRaceSlots);
  const seasonSlots = extractSeasonSlotsFromBundle(bundle);
  const activeSeasonsCount = countActiveSeasonSlots(seasonSlots);
  const careerSlots = extractCareerSlotsFromBundle(bundle);
  const activeCareersCount = countActiveCareerSlots(careerSlots);
  const customRiderProfiles = extractCustomRiderProfilesFromBundle(bundle);
  const customRiderProfilesCount = customRiderProfiles.length;

  const savedSingleRidesCount = Array.isArray(bundle.savedSingleRides)
    ? bundle.savedSingleRides.length
    : 0;
  const raceHistoryCount = Array.isArray(bundle.trainerRaceHistory)
    ? bundle.trainerRaceHistory.length
    : 0;
  const customRoutesCount = Array.isArray(bundle.customRoutes)
    ? bundle.customRoutes.length
    : 0;
  const customStageRacesCount = Array.isArray(bundle.customStageRaces)
    ? bundle.customStageRaces.length
    : 0;
  const cpWatts =
    bundle.powerProfile?.userCpWatts ?? DEFAULT_USER_POWER_PROFILE.userCpWatts;
  const maxSprintWatts =
    bundle.powerProfile?.userMaxSprintWatts ??
    DEFAULT_USER_POWER_PROFILE.userMaxSprintWatts;

  const isCustomPower =
    cpWatts !== DEFAULT_USER_POWER_PROFILE.userCpWatts ||
    maxSprintWatts !== DEFAULT_USER_POWER_PROFILE.userMaxSprintWatts;

  const hasCustomRoster =
    Boolean(bundle.preferences?.customRosters?.mens?.length) ||
    Boolean(bundle.preferences?.customRosters?.womens?.length);

  const isEmpty =
    activeStageRacesCount === 0 &&
    activeSeasonsCount === 0 &&
    activeCareersCount === 0 &&
    customRiderProfilesCount === 0 &&
    savedSingleRidesCount === 0 &&
    raceHistoryCount === 0 &&
    customRoutesCount === 0 &&
    customStageRacesCount === 0 &&
    !isCustomPower &&
    !hasCustomRoster;

  return {
    updatedAt: bundle.updatedAt || 0,
    deviceLabel: bundle.deviceLabel || 'Web Browser',
    revisionHash: bundle.revisionHash || 'empty',
    activeStageRacesCount,
    activeSeasonsCount,
    activeCareersCount,
    customRiderProfilesCount,
    savedSingleRidesCount,
    raceHistoryCount,
    customRoutesCount,
    customStageRacesCount,
    cpWatts,
    maxSprintWatts,
    isEmpty,
  };
}

export function collectLocalCloudSaveBundle(
  storageArg?: StorageLike | null
): CloudSaveBundle {
  const storage = storageArg ?? appHybridStorage;

  const stageRaceSlots = loadStageRaceSlots(storage);
  const legacyStageRaceSaves = deriveLegacyStageRaceSavesFromSlots(stageRaceSlots);
  const seasonSlots = createEmptySeasonSlots();
  const careerSlots = createEmptyCareerSlots();
  if (storage) {
    try {
      const rawSeasons = storage.getItem(SEASON_SLOTS_STORAGE_KEY);
      if (rawSeasons) {
        const parsedSeasons = JSON.parse(rawSeasons);
        if (Array.isArray(parsedSeasons)) {
          for (let i = 0; i < SEASON_SLOT_COUNT; i++) {
            if (isValidSeasonSaveData(parsedSeasons[i])) {
              seasonSlots[i] = { ...parsedSeasons[i], slotIndex: i as SeasonSlotIndex };
            }
          }
        }
      }
    } catch {}
    try {
      const rawCareers = storage.getItem(CAREER_SLOTS_STORAGE_KEY);
      if (rawCareers) {
        const parsedCareers = JSON.parse(rawCareers);
        if (Array.isArray(parsedCareers)) {
          for (let i = 0; i < CAREER_SLOT_COUNT; i++) {
            if (isValidCareerSaveState(parsedCareers[i])) {
              careerSlots[i] = normalizeCareerSaveState(parsedCareers[i]);
            }
          }
        }
      }
    } catch {}
  }
  const savedSingleRides = loadSavedSingleRides(storage);
  const trainerRaceHistory = loadTrainerRaceHistory(storage);
  const customRoutes = loadSavedRoutes(storage);
  const customStageRaces = loadSavedStageRaces(storage);

  let powerProfile = DEFAULT_USER_POWER_PROFILE;
  if (storage) {
    try {
      const rawPower = storage.getItem(USER_POWER_PROFILE_STORAGE_KEY);
      if (rawPower) {
        powerProfile = sanitizeUserPowerProfile(JSON.parse(rawPower));
      } else {
        powerProfile = loadUserPowerProfile();
      }
    } catch {
      powerProfile = loadUserPowerProfile();
    }
  }

  let tourDivision: TourDivision = 'mens';
  const playerRiderIds: Partial<Record<TourDivision, string>> = {};
  const stageTeams: Partial<Record<TourDivision, StageRaceTeamSelection>> = {};
  const groupRideSelections: Partial<Record<TourDivision, GroupRideSelection>> = {};
  let activeCustomRoute: CourseRoute | null = null;
  const customRosters: Partial<Record<TourDivision, ProRiderDefinition[] | null>> = {};
  const customTeamPalettes: Partial<
    Record<TourDivision, Record<string, TeamKitPalette>>
  > = {};

  if (storage) {
    try {
      if (storage.getItem(TOUR_DIVISION_KEY) === 'womens') {
        tourDivision = 'womens';
      }
    } catch {}

    for (const div of ['mens', 'womens'] as TourDivision[]) {
      try {
        const riderId = storage.getItem(PLAYER_RIDER_KEYS[div]);
        if (riderId) playerRiderIds[div] = riderId;
      } catch {}

      try {
        const rawTeam = storage.getItem(STAGE_TEAM_KEYS[div]);
        if (rawTeam) stageTeams[div] = JSON.parse(rawTeam);
      } catch {}

      try {
        const rawGroup = storage.getItem(GROUP_RIDE_KEYS[div]);
        if (rawGroup) groupRideSelections[div] = JSON.parse(rawGroup);
      } catch {}

      if (isCustomRosterActiveForDivision(div)) {
        customRosters[div] = getRosterForDivision(div);
      }
      const palettes = getCustomTeamPalettesForDivision(div);
      if (Object.keys(palettes).length > 0) {
        customTeamPalettes[div] = palettes;
      }
    }

    try {
      const rawActiveRoute = storage.getItem(ACTIVE_ROUTE_STORAGE_KEY);
      if (rawActiveRoute) {
        const parsedRoute = JSON.parse(rawActiveRoute) as CourseRoute;
        if (parsedRoute && typeof parsedRoute.id === 'string') {
          activeCustomRoute = compactRouteForStorage(parsedRoute);
        }
      }
    } catch {}
  }

  // Derive a realistic latest modification timestamp from stored items
  const timestamps: number[] = [];
  for (const slot of stageRaceSlots) {
    if (slot?.updatedAt) timestamps.push(slot.updatedAt);
  }
  for (const sSlot of seasonSlots) {
    if (sSlot?.updatedAt) timestamps.push(sSlot.updatedAt);
  }
  for (const cSlot of careerSlots) {
    if (cSlot?.updatedAt) timestamps.push(cSlot.updatedAt);
  }
  for (const r of savedSingleRides) {
    if (r.updatedAt) timestamps.push(r.updatedAt);
  }
  for (const h of trainerRaceHistory) {
    if (h.completedAt) timestamps.push(h.completedAt);
  }
  for (const c of customRoutes) {
    if (c.updatedAt) timestamps.push(c.updatedAt);
  }
  for (const t of customStageRaces) {
    if (t.updatedAt) timestamps.push(t.updatedAt);
  }

  const customRiderProfiles = loadCustomRiderProfiles(storage);
  const deletedCustomRiderProfileIds = loadDeletedCustomRiderIds(storage);
  for (const p of customRiderProfiles) {
    if (p.updatedAt) timestamps.push(p.updatedAt);
  }
  for (const ts of Object.values(deletedCustomRiderProfileIds)) {
    if (ts) timestamps.push(ts);
  }

  const latestTimestamp =
    timestamps.length > 0 ? Math.max(...timestamps) : Date.now();

  const baseBundle: Omit<
    CloudSaveBundle,
    'revisionHash' | 'updatedAt' | 'deviceLabel'
  > = {
    appId: 'chasse-patate',
    schemaVersion: 1,
    stageRaceSaves: legacyStageRaceSaves,
    stageRaceSlots,
    seasonSlots,
    careerSlots,
    customRiderProfiles,
    ...(Object.keys(deletedCustomRiderProfileIds).length > 0
      ? { deletedCustomRiderProfileIds }
      : {}),
    savedSingleRides,
    trainerRaceHistory,
    customRoutes,
    customStageRaces,
    powerProfile,
    preferences: {
      tourDivision,
      playerRiderIds,
      stageTeams,
      groupRideSelections,
      activeCustomRoute,
      customRosters,
      customTeamPalettes,
      updatedAt: latestTimestamp,
    },
  };

  return {
    ...baseBundle,
    updatedAt: latestTimestamp,
    deviceLabel: getDeviceLabel(),
    revisionHash: computeCloudBundleRevisionHash(baseBundle),
  };
}

export function applyCloudSaveBundleToLocalStorage(
  bundle: CloudSaveBundle,
  storageArg?: StorageLike | null
): void {
  const storage = storageArg ?? appHybridStorage;
  if (!storage) return;

  // 1. Stage Race Save Slots (all 3 shared slots + legacy mirror)
  const slotsToApply = extractStageRaceSlotsFromBundle(bundle);
  saveStageRaceSlots(slotsToApply, storage, { preserveUpdatedAt: true });

  // 1b. Season Save Slots
  try {
    const seasonsToApply = extractSeasonSlotsFromBundle(bundle);
    storage.setItem(SEASON_SLOTS_STORAGE_KEY, JSON.stringify(seasonsToApply));
  } catch {}

  // 1c. Career Save Slots (backward-compatible with legacy cloud bundles lacking careerSlots)
  try {
    const careersToApply = extractCareerSlotsFromBundle(bundle);
    if (bundle.careerSlots !== undefined) {
      storage.setItem(CAREER_SLOTS_STORAGE_KEY, JSON.stringify(careersToApply));
    } else if (!storage.getItem(CAREER_SLOTS_STORAGE_KEY)) {
      storage.setItem(CAREER_SLOTS_STORAGE_KEY, JSON.stringify(careersToApply));
    }
  } catch {}

  // 1d. Standalone Custom Rider Vault (backward-compatible with legacy bundles)
  try {
    if (bundle.customRiderProfiles !== undefined) {
      const profilesToApply = extractCustomRiderProfilesFromBundle(bundle);
      saveCustomRiderProfiles(profilesToApply, storage);
    } else if (!storage.getItem(CUSTOM_RIDER_VAULT_STORAGE_KEY)) {
      saveCustomRiderProfiles([], storage);
    }
    if (bundle.deletedCustomRiderProfileIds !== undefined) {
      const deletedToApply = extractDeletedCustomRiderIdsFromBundle(bundle);
      saveDeletedCustomRiderIds(deletedToApply, storage);
    } else if (!storage.getItem(CUSTOM_RIDER_VAULT_TOMBSTONES_STORAGE_KEY)) {
      saveDeletedCustomRiderIds({}, storage);
    }
  } catch {}

  // 2. Saved Single & Training Rides
  try {
    const rides = Array.isArray(bundle.savedSingleRides)
      ? bundle.savedSingleRides.slice(0, MAX_SAVED_RIDES)
      : [];
    if (rides.length > 0) {
      storage.setItem(SAVED_RIDES_STORAGE_KEY, JSON.stringify(rides));
    } else if (typeof storage.removeItem === 'function') {
      storage.removeItem(SAVED_RIDES_STORAGE_KEY);
    }
  } catch {}

  // 3. Trainer Race History
  saveTrainerRaceHistory(
    Array.isArray(bundle.trainerRaceHistory) ? bundle.trainerRaceHistory : [],
    storage
  );

  // 4. Custom Routes
  try {
    const routes = Array.isArray(bundle.customRoutes)
      ? bundle.customRoutes.map(compactRouteForStorage)
      : [];
    storage.setItem(SAVED_ROUTES_STORAGE_KEY, JSON.stringify(routes));
    invalidateSavedRoutesCache(storage);
  } catch {}

  // 5. Custom Stage Races
  try {
    const tours = Array.isArray(bundle.customStageRaces)
      ? bundle.customStageRaces.map(compactStageRaceForStorage)
      : [];
    storage.setItem(SAVED_STAGE_RACES_STORAGE_KEY, JSON.stringify(tours));
  } catch {}

  // 6. Power Profile
  if (bundle.powerProfile) {
    const sanitized = sanitizeUserPowerProfile(bundle.powerProfile);
    try {
      storage.setItem(USER_POWER_PROFILE_STORAGE_KEY, JSON.stringify(sanitized));
    } catch {}
    if (!storageArg) {
      saveUserPowerProfile(sanitized);
    }
  }

  // 7. Preferences & Custom Rosters
  if (bundle.preferences) {
    const prefs = bundle.preferences;
    try {
      if (prefs.tourDivision === 'mens' || prefs.tourDivision === 'womens') {
        storage.setItem(TOUR_DIVISION_KEY, prefs.tourDivision);
      }
      for (const div of ['mens', 'womens'] as TourDivision[]) {
        if (prefs.playerRiderIds?.[div]) {
          storage.setItem(PLAYER_RIDER_KEYS[div], prefs.playerRiderIds[div]!);
        }
        if (prefs.stageTeams?.[div]) {
          storage.setItem(
            STAGE_TEAM_KEYS[div],
            JSON.stringify(prefs.stageTeams[div])
          );
        }
        if (prefs.groupRideSelections?.[div]) {
          storage.setItem(
            GROUP_RIDE_KEYS[div],
            JSON.stringify(prefs.groupRideSelections[div])
          );
        }
        if (!storageArg && (prefs.customRosters || prefs.customTeamPalettes)) {
          const customRoster = prefs.customRosters?.[div] ?? null;
          const customPalettes = prefs.customTeamPalettes?.[div];
          if (customRoster || customPalettes) {
            setCustomRosterForDivision(div, customRoster, customPalettes);
          }
        }
      }
      if (prefs.activeCustomRoute) {
        storage.setItem(
          ACTIVE_ROUTE_STORAGE_KEY,
          JSON.stringify(compactRouteForStorage(prefs.activeCustomRoute))
        );
      }
    } catch {}
  }

  if (!storageArg) {
    void flushAppStorageWrites();
  }
}

/**
 * Merges a Local and Remote CloudSaveBundle non-destructively:
 * - Unions Trainer Race History records by ID (keeping user notes if present)
 * - Unions Custom Routes by ID (preferring newer updatedAt on collision)
 * - Unions Custom Stage Races by ID (preferring newer updatedAt on collision)
 * - Unions Saved Single/Training Rides by ID (sorted newest first, up to MAX_SAVED_RIDES)
 * - Picks the newer StageRaceSaveData per division (Mens & Womens independently)
 * - Picks the newer Power Profile & Preferences between the two bundles
 */
export function mergeCloudSaveBundles(
  local: CloudSaveBundle,
  remote: CloudSaveBundle
): CloudSaveBundle {
  const localNewer = (local.updatedAt || 0) >= (remote.updatedAt || 0);
  const primary = localNewer ? local : remote;
  const secondary = localNewer ? remote : local;

  // 1. Stage Race Save Slots (dedupe by tourRunId or division+tourId, prioritize active & newer, keep up to 3)
  const localSlots = extractStageRaceSlotsFromBundle(local);
  const remoteSlots = extractStageRaceSlotsFromBundle(remote);
  const dedupedTours = new Map<
    string,
    { save: StageRaceSaveData; preferredSlot: StageRaceSlotIndex | null }
  >();

  const registerSlotCandidate = (
    entry: StageRaceSaveData | null,
    slotIdx: StageRaceSlotIndex
  ) => {
    if (!entry) return;
    const div = inferTourDivision(entry);
    const key = entry.tourRunId
      ? `run:${entry.tourRunId}`
      : `legacy:${div}:${entry.tour.id}`;
    const existing = dedupedTours.get(key);
    const preferredSlot = isValidStageRaceSlotIndex(entry.slotIndex)
      ? entry.slotIndex
      : slotIdx;
    if (!existing || (entry.updatedAt || 0) >= (existing.save.updatedAt || 0)) {
      dedupedTours.set(key, { save: entry, preferredSlot });
    }
  };

  for (let i = 0; i < STAGE_RACE_SLOT_COUNT; i++) {
    registerSlotCandidate(remoteSlots[i], i as StageRaceSlotIndex);
  }
  for (let i = 0; i < STAGE_RACE_SLOT_COUNT; i++) {
    registerSlotCandidate(localSlots[i], i as StageRaceSlotIndex);
  }

  const prioritizedCandidates = Array.from(dedupedTours.values())
    .sort((a, b) => {
      const aActive = a.save.phase !== 'completed' ? 1 : 0;
      const bActive = b.save.phase !== 'completed' ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return (b.save.updatedAt || 0) - (a.save.updatedAt || 0);
    })
    .slice(0, STAGE_RACE_SLOT_COUNT);

  const mergedStageRaceSlots = createEmptyStageRaceSlots();
  const deferredCandidates: Array<{
    save: StageRaceSaveData;
    preferredSlot: StageRaceSlotIndex | null;
  }> = [];

  for (const candidate of prioritizedCandidates) {
    if (
      candidate.preferredSlot !== null &&
      mergedStageRaceSlots[candidate.preferredSlot] === null
    ) {
      mergedStageRaceSlots[candidate.preferredSlot] = {
        ...candidate.save,
        slotIndex: candidate.preferredSlot,
      };
    } else {
      deferredCandidates.push(candidate);
    }
  }
  for (const candidate of deferredCandidates) {
    for (let i = 0; i < STAGE_RACE_SLOT_COUNT; i++) {
      if (mergedStageRaceSlots[i] === null) {
        mergedStageRaceSlots[i] = {
          ...candidate.save,
          slotIndex: i as StageRaceSlotIndex,
        };
        break;
      }
    }
  }
  const mergedLegacyStageRaceSaves =
    deriveLegacyStageRaceSavesFromSlots(mergedStageRaceSlots);

  // 2. Saved Single Rides (union by ID, keep newer updatedAt)
  const ridesMap = new Map<string, SavedSingleRideData>();
  for (const ride of [
    ...(remote.savedSingleRides || []),
    ...(local.savedSingleRides || []),
  ]) {
    if (!ride || !ride.id) continue;
    const existing = ridesMap.get(ride.id);
    if (!existing || (ride.updatedAt || 0) >= (existing.updatedAt || 0)) {
      ridesMap.set(ride.id, ride);
    }
  }
  const mergedSingleRides = Array.from(ridesMap.values())
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, MAX_SAVED_RIDES);

  // 3. Trainer Race History (union by ID, preserve notes)
  const historyMap = new Map<string, TrainerRaceRecord>();
  for (const rec of [
    ...(remote.trainerRaceHistory || []),
    ...(local.trainerRaceHistory || []),
  ]) {
    if (!rec || !rec.id) continue;
    const existing = historyMap.get(rec.id);
    if (!existing) {
      historyMap.set(rec.id, rec);
    } else {
      historyMap.set(rec.id, {
        ...existing,
        ...rec,
        notes: rec.notes || existing.notes,
      });
    }
  }
  const mergedHistory = Array.from(historyMap.values()).sort(
    (a, b) => (b.completedAt || 0) - (a.completedAt || 0)
  );

  // 4. Custom Routes (union by ID, keep newer updatedAt)
  const routesMap = new Map<string, CourseRoute>();
  for (const route of [
    ...(remote.customRoutes || []),
    ...(local.customRoutes || []),
  ]) {
    if (!route || !route.id) continue;
    const existing = routesMap.get(route.id);
    if (!existing || (route.updatedAt || 0) >= (existing.updatedAt || 0)) {
      routesMap.set(route.id, compactRouteForStorage(route));
    }
  }
  const mergedRoutes = Array.from(routesMap.values());

  // 5. Custom Stage Races (union by ID, keep newer updatedAt)
  const toursMap = new Map<string, StageRaceDefinition>();
  for (const tour of [
    ...(remote.customStageRaces || []),
    ...(local.customStageRaces || []),
  ]) {
    if (!tour || !tour.id) continue;
    const existing = toursMap.get(tour.id);
    if (!existing || (tour.updatedAt || 0) >= (existing.updatedAt || 0)) {
      toursMap.set(tour.id, compactStageRaceForStorage(tour));
    }
  }
  const mergedTours = Array.from(toursMap.values());

  // 6. Power profile: prefer custom non-default profile or newer bundle
  const localPowerIsDefault =
    local.powerProfile.userCpWatts === DEFAULT_USER_POWER_PROFILE.userCpWatts &&
    local.powerProfile.userMaxSprintWatts ===
      DEFAULT_USER_POWER_PROFILE.userMaxSprintWatts;
  const remotePowerIsDefault =
    remote.powerProfile.userCpWatts === DEFAULT_USER_POWER_PROFILE.userCpWatts &&
    remote.powerProfile.userMaxSprintWatts ===
      DEFAULT_USER_POWER_PROFILE.userMaxSprintWatts;

  const mergedPowerProfile =
    !localPowerIsDefault && remotePowerIsDefault
      ? local.powerProfile
      : !remotePowerIsDefault && localPowerIsDefault
      ? remote.powerProfile
      : primary.powerProfile;

  // 7. Season Slots (pick newer per slot index)
  const localSeasons = extractSeasonSlotsFromBundle(local);
  const remoteSeasons = extractSeasonSlotsFromBundle(remote);
  const mergedSeasonSlots: SeasonSaveSlots = [null, null, null];
  for (let i = 0; i < SEASON_SLOT_COUNT; i++) {
    const lS = localSeasons[i];
    const rS = remoteSeasons[i];
    if (lS && rS) {
      mergedSeasonSlots[i] = (lS.updatedAt || 0) >= (rS.updatedAt || 0) ? lS : rS;
    } else {
      mergedSeasonSlots[i] = (lS || rS) as SeasonSaveData | null;
    }
  }

  // 8. Career Slots (pick newer per slot index, safe when omitted in legacy bundles)
  const localCareers = extractCareerSlotsFromBundle(local);
  const remoteCareers = extractCareerSlotsFromBundle(remote);
  const mergedCareerSlots: CareerSaveSlots = [null, null, null];
  for (let i = 0; i < CAREER_SLOT_COUNT; i++) {
    const lC = localCareers[i];
    const rC = remoteCareers[i];
    if (lC && rC) {
      mergedCareerSlots[i] = (lC.updatedAt || 0) >= (rC.updatedAt || 0) ? lC : rC;
    } else {
      mergedCareerSlots[i] = lC || rC;
    }
  }

  // 9. Standalone Custom Rider Vault (conflict-safe per-ID merge with deletion tombstones)
  const mergedCustomRiders = mergeCustomRiderProfilesAndTombstones(
    extractCustomRiderProfilesFromBundle(local),
    extractCustomRiderProfilesFromBundle(remote),
    extractDeletedCustomRiderIdsFromBundle(local),
    extractDeletedCustomRiderIdsFromBundle(remote)
  );

  const now = Date.now();
  const baseMerged: Omit<
    CloudSaveBundle,
    'revisionHash' | 'updatedAt' | 'deviceLabel'
  > = {
    appId: 'chasse-patate',
    schemaVersion: 1,
    stageRaceSaves: mergedLegacyStageRaceSaves,
    stageRaceSlots: mergedStageRaceSlots,
    seasonSlots: mergedSeasonSlots,
    careerSlots: mergedCareerSlots,
    customRiderProfiles: mergedCustomRiders.profiles,
    ...(Object.keys(mergedCustomRiders.deletedIds).length > 0
      ? { deletedCustomRiderProfileIds: mergedCustomRiders.deletedIds }
      : {}),
    savedSingleRides: mergedSingleRides,
    trainerRaceHistory: mergedHistory,
    customRoutes: mergedRoutes,
    customStageRaces: mergedTours,
    powerProfile: sanitizeUserPowerProfile(mergedPowerProfile),
    preferences: {
      ...secondary.preferences,
      ...primary.preferences,
      playerRiderIds: {
        ...secondary.preferences?.playerRiderIds,
        ...primary.preferences?.playerRiderIds,
      },
      stageTeams: {
        ...secondary.preferences?.stageTeams,
        ...primary.preferences?.stageTeams,
      },
      groupRideSelections: {
        ...secondary.preferences?.groupRideSelections,
        ...primary.preferences?.groupRideSelections,
      },
      customRosters: {
        ...secondary.preferences?.customRosters,
        ...primary.preferences?.customRosters,
      },
      customTeamPalettes: {
        ...secondary.preferences?.customTeamPalettes,
        ...primary.preferences?.customTeamPalettes,
      },
      updatedAt: now,
    },
  };

  return {
    ...baseMerged,
    updatedAt: now,
    deviceLabel: getDeviceLabel(),
    revisionHash: computeCloudBundleRevisionHash(baseMerged),
  };
}

export function isValidCloudSaveBundle(raw: unknown): raw is CloudSaveBundle {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Partial<CloudSaveBundle>;
  return (
    candidate.appId === 'chasse-patate' &&
    candidate.schemaVersion === 1 &&
    typeof candidate.revisionHash === 'string' &&
    Boolean(candidate.stageRaceSaves) &&
    Array.isArray(candidate.savedSingleRides) &&
    Array.isArray(candidate.trainerRaceHistory) &&
    Array.isArray(candidate.customRoutes) &&
    Array.isArray(candidate.customStageRaces) &&
    Boolean(candidate.powerProfile)
  );
}

export function loadCloudSyncLocalMeta(
  storageArg?: StorageLike | null
): CloudSyncLocalMeta | null {
  const storage = storageArg ?? appHybridStorage;
  if (!storage) return null;
  try {
    const raw = storage.getItem(CLOUD_SYNC_META_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CloudSyncLocalMeta;
    if (parsed && typeof parsed.lastSyncedHash === 'string') {
      return parsed;
    }
  } catch {}
  return null;
}

export function saveCloudSyncLocalMeta(
  meta: CloudSyncLocalMeta,
  storageArg?: StorageLike | null
): void {
  const storage = storageArg ?? appHybridStorage;
  if (!storage) return;
  try {
    storage.setItem(CLOUD_SYNC_META_STORAGE_KEY, JSON.stringify(meta));
  } catch {}
}

/**
 * Searches Google Drive's private `appDataFolder` for `chasse-patate-cloud-save.json`
 * and downloads its contents if found.
 */
export async function fetchCloudSaveFromDrive(
  accessToken: string
): Promise<DriveCloudSaveLookupResult> {
  const query = encodeURIComponent(
    `name = '${CLOUD_SAVE_FILENAME}' and trashed = false`
  );
  const listUrl = `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${query}&fields=files(id,name,modifiedTime)&pageSize=5`;

  const listRes = await fetch(listUrl, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (listRes.status === 401 || listRes.status === 403) {
    clearCachedAccessToken();
    throw new Error('AUTH_EXPIRED');
  }

  if (!listRes.ok) {
    throw new Error(
      `Google Drive list failed (${listRes.status} ${listRes.statusText})`
    );
  }

  const listData = (await listRes.json()) as {
    files?: Array<{ id: string; name: string; modifiedTime?: string }>;
  };
  const fileEntry = listData.files?.[0];
  if (!fileEntry) {
    return {
      fileId: null,
      modifiedTimeMs: null,
      bundle: null,
    };
  }

  const downloadUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
    fileEntry.id
  )}?alt=media`;
  const downloadRes = await fetch(downloadUrl, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (downloadRes.status === 401 || downloadRes.status === 403) {
    clearCachedAccessToken();
    throw new Error('AUTH_EXPIRED');
  }

  if (!downloadRes.ok) {
    throw new Error(
      `Google Drive download failed (${downloadRes.status} ${downloadRes.statusText})`
    );
  }

  const parsed = (await downloadRes.json()) as unknown;
  if (!isValidCloudSaveBundle(parsed)) {
    return {
      fileId: fileEntry.id,
      modifiedTimeMs: fileEntry.modifiedTime
        ? Date.parse(fileEntry.modifiedTime)
        : null,
      bundle: null,
    };
  }

  return {
    fileId: fileEntry.id,
    modifiedTimeMs: fileEntry.modifiedTime
      ? Date.parse(fileEntry.modifiedTime)
      : parsed.updatedAt,
    bundle: parsed,
  };
}

/**
 * Creates or updates `chasse-patate-cloud-save.json` inside the user's private
 * Google Drive `appDataFolder`.
 */
export async function uploadCloudSaveToDrive(params: {
  accessToken: string;
  bundle: CloudSaveBundle;
  existingFileId?: string | null;
  keepalive?: boolean;
}): Promise<{ fileId: string; updatedAt: number; bundle: CloudSaveBundle }> {
  const { accessToken, existingFileId, keepalive = false } = params;
  const now = Date.now();
  const stampedBundle: CloudSaveBundle = {
    ...params.bundle,
    updatedAt: now,
    deviceLabel: getDeviceLabel(),
    revisionHash: computeCloudBundleRevisionHash(params.bundle),
  };

  const jsonContent = JSON.stringify(stampedBundle);
  const canUseKeepalive = (bodyStr: string) =>
    Boolean(keepalive && bodyStr.length < 55_000);

  // If we already know the fileId, update via PATCH; otherwise check Drive first
  let targetFileId = existingFileId ?? null;
  if (!targetFileId) {
    const query = encodeURIComponent(
      `name = '${CLOUD_SAVE_FILENAME}' and trashed = false`
    );
    const listUrl = `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${query}&fields=files(id)&pageSize=1`;
    const listRes = await fetch(listUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (listRes.status === 401 || listRes.status === 403) {
      clearCachedAccessToken();
      throw new Error('AUTH_EXPIRED');
    }
    if (listRes.ok) {
      const listJson = (await listRes.json()) as {
        files?: Array<{ id: string }>;
      };
      targetFileId = listJson.files?.[0]?.id ?? null;
    }
  }

  if (targetFileId) {
    const patchUrl = `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
      targetFileId
    )}?uploadType=media`;
    const patchRes = await fetch(patchUrl, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: jsonContent,
      ...(canUseKeepalive(jsonContent) ? { keepalive: true } : {}),
    });

    if (patchRes.status === 401 || patchRes.status === 403) {
      clearCachedAccessToken();
      throw new Error('AUTH_EXPIRED');
    }

    if (!patchRes.ok) {
      throw new Error(
        `Google Drive update failed (${patchRes.status} ${patchRes.statusText})`
      );
    }

    saveCloudSyncLocalMeta({
      lastSyncedHash: stampedBundle.revisionHash,
      lastSyncedAt: now,
      driveFileId: targetFileId,
    });

    return {
      fileId: targetFileId,
      updatedAt: now,
      bundle: stampedBundle,
    };
  }

  // Create new file in appDataFolder using multipart upload
  const boundary = `chasse_patate_${Date.now()}`;
  const metadata = {
    name: CLOUD_SAVE_FILENAME,
    parents: ['appDataFolder'],
    mimeType: 'application/json',
  };

  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${jsonContent}\r\n` +
    `--${boundary}--`;

  const createUrl =
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id';
  const createRes = await fetch(createUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: multipartBody,
    ...(canUseKeepalive(multipartBody) ? { keepalive: true } : {}),
  });

  if (createRes.status === 401 || createRes.status === 403) {
    clearCachedAccessToken();
    throw new Error('AUTH_EXPIRED');
  }

  if (!createRes.ok) {
    throw new Error(
      `Google Drive create failed (${createRes.status} ${createRes.statusText})`
    );
  }

  const createdData = (await createRes.json()) as { id: string };
  saveCloudSyncLocalMeta({
    lastSyncedHash: stampedBundle.revisionHash,
    lastSyncedAt: now,
    driveFileId: createdData.id,
  });

  return {
    fileId: createdData.id,
    updatedAt: now,
    bundle: stampedBundle,
  };
}

/**
 * Deletes `chasse-patate-cloud-save.json` from the user's Google Drive `appDataFolder`.
 */
export async function deleteCloudSaveFromDrive(params: {
  accessToken: string;
  fileId: string;
}): Promise<void> {
  const { accessToken, fileId } = params;
  const delUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
    fileId
  )}`;
  const delRes = await fetch(delUrl, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (delRes.status === 401 || delRes.status === 403) {
    clearCachedAccessToken();
    throw new Error('AUTH_EXPIRED');
  }

  if (!delRes.ok && delRes.status !== 404) {
    throw new Error(
      `Google Drive delete failed (${delRes.status} ${delRes.statusText})`
    );
  }
}

export function triggerCloudSaveJsonDownload(bundle: CloudSaveBundle): string | null {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return null;
  const datePart = new Date(bundle.updatedAt || Date.now())
    .toISOString()
    .slice(0, 10);
  const filename = `chasse-patate-cloud-save-${datePart}.json`;
  const blob = new Blob([JSON.stringify(bundle, null, 2)], {
    type: 'application/json',
  });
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
