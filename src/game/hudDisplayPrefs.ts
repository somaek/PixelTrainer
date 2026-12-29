/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { FitSummaryStats } from './fitRecorder.ts';
import { UserPowerProfile } from './types.ts';
import {
  ProCurveTarget,
  resolveUserWPrimeJoules,
  unscaleProWattsToReal,
} from './powerScaling.ts';

export const SMALL_SCREEN_HUD_STORAGE_KEY = 'cp_small_screen_hud_v1';
export const SOUND_MUTED_STORAGE_KEY = 'cp_sound_muted_v1';
export const SHOW_FPS_STORAGE_KEY = 'velopixel_show_fps_v1';
export const AUTO_BRAKE_FEATHERING_STORAGE_KEY = 'cp_auto_brake_feathering_v1';
export const MINI_MAP_VISIBLE_STORAGE_KEY = 'cp_minimap_visible_v1';
export const MINI_MAP_ORIENTATION_STORAGE_KEY = 'cp_minimap_orientation_v1';
export const MINI_MAP_ZOOM_STORAGE_KEY = 'cp_minimap_zoom_v1';

export type MiniMapOrientationMode = 'heading-up' | 'north-up';
export type MiniMapZoomMode = 'local' | 'wide';

export const SMALL_SCREEN_PROFILE_HEIGHT_PX = 84;

export function loadSmallScreenHudPref(): boolean {
  try {
    return localStorage.getItem(SMALL_SCREEN_HUD_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveSmallScreenHudPref(enabled: boolean): void {
  try {
    localStorage.setItem(SMALL_SCREEN_HUD_STORAGE_KEY, enabled ? '1' : '0');
  } catch {}
}

export function loadSoundMutedPref(): boolean {
  try {
    return localStorage.getItem(SOUND_MUTED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveSoundMutedPref(muted: boolean): void {
  try {
    localStorage.setItem(SOUND_MUTED_STORAGE_KEY, muted ? '1' : '0');
  } catch {}
}

export function loadShowFpsPref(): boolean {
  try {
    const saved = localStorage.getItem(SHOW_FPS_STORAGE_KEY);
    return saved === null ? true : saved === '1';
  } catch {
    return true;
  }
}

export function saveShowFpsPref(show: boolean): void {
  try {
    localStorage.setItem(SHOW_FPS_STORAGE_KEY, show ? '1' : '0');
  } catch {}
}

export function loadAutoBrakeFeatheringPref(): boolean {
  try {
    const saved = localStorage.getItem(AUTO_BRAKE_FEATHERING_STORAGE_KEY);
    return saved === null ? true : saved === '1';
  } catch {
    return true;
  }
}

export function saveAutoBrakeFeatheringPref(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_BRAKE_FEATHERING_STORAGE_KEY, enabled ? '1' : '0');
  } catch {}
}

export function loadMiniMapVisiblePref(): boolean {
  try {
    const saved = localStorage.getItem(MINI_MAP_VISIBLE_STORAGE_KEY);
    return saved === null ? true : saved === '1';
  } catch {
    return true;
  }
}

export function saveMiniMapVisiblePref(visible: boolean): void {
  try {
    localStorage.setItem(MINI_MAP_VISIBLE_STORAGE_KEY, visible ? '1' : '0');
  } catch {}
}

export function loadMiniMapOrientationPref(): MiniMapOrientationMode {
  try {
    const saved = localStorage.getItem(MINI_MAP_ORIENTATION_STORAGE_KEY);
    return saved === 'north-up' ? 'north-up' : 'heading-up';
  } catch {
    return 'heading-up';
  }
}

export function saveMiniMapOrientationPref(mode: MiniMapOrientationMode): void {
  try {
    localStorage.setItem(MINI_MAP_ORIENTATION_STORAGE_KEY, mode);
  } catch {}
}

export function loadMiniMapZoomPref(): MiniMapZoomMode {
  try {
    const saved = localStorage.getItem(MINI_MAP_ZOOM_STORAGE_KEY);
    return saved === 'wide' ? 'wide' : 'local';
  } catch {
    return 'local';
  }
}

export function saveMiniMapZoomPref(mode: MiniMapZoomMode): void {
  try {
    localStorage.setItem(MINI_MAP_ZOOM_STORAGE_KEY, mode);
  } catch {}
}

/**
 * Resolves the rider's real body mass in kg for HUD W/kg display when a smart trainer is connected.
 */
export function resolvePlayerDisplayWeightKg(
  profile?: Pick<UserPowerProfile, 'weightKg'> | null
): number {
  const raw = Number(profile?.weightKg);
  if (Number.isFinite(raw) && raw >= 35 && raw <= 140) {
    return raw;
  }
  return 70;
}

/**
 * Formats live W' remaining in kJ for HUD display.
 * When a smart trainer is connected, maps the live physiological W' fraction onto the player's
 * own W' profile (in Joules) so the HUD never displays the pro rider's kJ capacity.
 * Does NOT modify any simulation physics or scaling.
 */
export function formatHudWPrimeKj(params: {
  wPrimeBal: number;
  wPrimeMax: number;
  isBleTrainerConnected: boolean;
  trainerProfile?: Pick<UserPowerProfile, 'userCpWatts' | 'userWPrimeJoules'> | null;
}): string {
  const safeMax = Math.max(1000, params.wPrimeMax || 20000);
  const safeBal = Math.max(0, Math.min(safeMax, params.wPrimeBal));
  if (params.isBleTrainerConnected && params.trainerProfile) {
    const fraction = safeBal / safeMax;
    const userWPrimeMaxJ = resolveUserWPrimeJoules(params.trainerProfile);
    return ((userWPrimeMaxJ * fraction) / 1000).toFixed(1);
  }
  return (safeBal / 1000).toFixed(1);
}

export interface PlayerHudPowerMetrics {
  showPlayerOnly: boolean;
  displayWatts: number;
  displayWkg: string;
  boxedCapWatts: number;
}

/**
 * Computes HUD-only power display values.
 * When a Bluetooth trainer is live, all displayed power metrics reflect ONLY the player's real
 * watts, real W/kg, and inverse-mapped real wattage cap—never the scaled pro wattage.
 */
export function computePlayerHudPowerMetrics(params: {
  isBleTrainerLive: boolean;
  realWatts: number;
  proWatts: number;
  proWeightKg: number;
  boxedGovernedProWatts: number;
  userProfile: Pick<
    UserPowerProfile,
    'userCpWatts' | 'userMaxSprintWatts' | 'userWPrimeJoules' | 'weightKg'
  >;
  proTarget: ProCurveTarget;
}): PlayerHudPowerMetrics {
  if (params.isBleTrainerLive) {
    const safeReal = Math.max(0, Number.isFinite(params.realWatts) ? params.realWatts : 0);
    const playerWeightKg = resolvePlayerDisplayWeightKg(params.userProfile);
    const boxedCapWatts = unscaleProWattsToReal(
      params.boxedGovernedProWatts,
      params.userProfile,
      params.proTarget
    );
    return {
      showPlayerOnly: true,
      displayWatts: Math.round(safeReal),
      displayWkg: (safeReal / playerWeightKg).toFixed(1),
      boxedCapWatts,
    };
  }

  const safePro = Math.max(0, Number.isFinite(params.proWatts) ? params.proWatts : 0);
  const proWeight = Math.max(40, params.proWeightKg || 70);
  return {
    showPlayerOnly: false,
    displayWatts: Math.round(safePro),
    displayWkg: (safePro / proWeight).toFixed(1),
    boxedCapWatts: Math.round(Math.max(0, params.boxedGovernedProWatts)),
  };
}

/**
 * Returns true whenever the player's bike is actively being braked (manual feathered brake,
 * automatic corner braking, or in-draft auto brake feathering) so the center top HUD can
 * pulse gently red and show the "BRAKING" indicator.
 */
export function isPlayerActivelyBraking(params: {
  isBraking?: boolean;
  brakeIntensity?: number;
  isManualBraking?: boolean;
  packFeatherBrakeDecelMps2?: number;
  isTrainerControlled?: boolean;
  autoBrakeFeathering?: boolean;
  hasFinished?: boolean;
  isStartCountdownHolding?: boolean;
}): boolean {
  if (params.hasFinished || params.isStartCountdownHolding) return false;
  if (params.isManualBraking) return true;
  if (params.isBraking && (params.brakeIntensity === undefined || params.brakeIntensity > 0.05)) {
    return true;
  }
  const featherAllowed = !params.isTrainerControlled || Boolean(params.autoBrakeFeathering);
  if (featherAllowed && (params.packFeatherBrakeDecelMps2 ?? 0) >= 0.05) {
    return true;
  }
  return false;
}

export interface HumanTrainerSessionStatsDisplay {
  hasData: boolean;
  avgPowerLabel: string;
  normalizedPowerLabel: string;
  tssLabel: string;
  elapsedLabel: string;
  caloriesLabel: string;
  avgLapPowerLabel: string;
  currentLapNumber: number;
}

function formatCompactSessionElapsed(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Formats live 1Hz smart-trainer telemetry (Average Power, Normalized Power, TSS,
 * plus Elapsed Time, kcal, and Average Lap Power for workout mode) for the top-left HUD card.
 */
export function formatHumanTrainerSessionStats(
  summary: Pick<
    FitSummaryStats,
    | 'sampleCount'
    | 'avgPowerWatts'
    | 'normalizedPowerWatts'
    | 'trainingStressScore'
  > &
    Partial<
      Pick<
        FitSummaryStats,
        | 'durationSeconds'
        | 'totalCalories'
        | 'currentLapAvgPowerWatts'
        | 'currentLapDurationSeconds'
        | 'currentLapNumber'
      >
    >,
  fallbackElapsedSeconds?: number
): HumanTrainerSessionStatsDisplay {
  const hasData = (summary?.sampleCount ?? 0) > 0;
  const elapsedSec = hasData
    ? Math.max(summary.durationSeconds ?? 0, fallbackElapsedSeconds ?? 0)
    : Math.max(0, fallbackElapsedSeconds ?? 0);
  const elapsedLabel = elapsedSec > 0 || fallbackElapsedSeconds !== undefined
    ? formatCompactSessionElapsed(elapsedSec)
    : '--';
  const currentLapNumber = Math.max(1, summary?.currentLapNumber ?? 1);

  if (!hasData) {
    return {
      hasData: false,
      avgPowerLabel: '--',
      normalizedPowerLabel: '--',
      tssLabel: '--',
      elapsedLabel,
      caloriesLabel: '--',
      avgLapPowerLabel: '--',
      currentLapNumber,
    };
  }

  const avg = Math.max(0, Math.round(summary.avgPowerWatts || 0));
  const np = Math.max(0, Math.round(summary.normalizedPowerWatts || 0));
  const kcal = Math.max(0, Math.round(summary.totalCalories || 0));
  const hasLapData =
    typeof summary.currentLapDurationSeconds === 'number'
      ? summary.currentLapDurationSeconds > 0
      : hasData;
  const lapAvg = hasLapData
    ? Math.max(0, Math.round(summary.currentLapAvgPowerWatts ?? avg))
    : null;
  const tssRaw = summary.trainingStressScore;
  const tssLabel =
    typeof tssRaw === 'number' && Number.isFinite(tssRaw)
      ? tssRaw < 10
        ? tssRaw.toFixed(1)
        : Math.round(tssRaw).toString()
      : '--';

  return {
    hasData: true,
    avgPowerLabel: `${avg}W`,
    normalizedPowerLabel: `${np}W`,
    tssLabel,
    elapsedLabel,
    caloriesLabel: `${kcal}`,
    avgLapPowerLabel: lapAvg !== null ? `${lapAvg}W` : '--',
    currentLapNumber,
  };
}
