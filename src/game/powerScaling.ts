/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { UserPowerProfile } from './types.ts';
import {
  DEFAULT_MAX_CHAINRING_TEETH,
  DEFAULT_MIN_COG_TEETH,
  clampMaxChainringTeeth,
  clampMinCogTeeth,
} from './drivetrain.ts';
import {
  DEFAULT_PLAYER_HEIGHT_CM,
  clampPlayerHeightCm,
} from './riderPhysique.ts';

export const USER_POWER_PROFILE_STORAGE_KEY = 'velopixel_trainer_profile_v1';

export const DEFAULT_USER_POWER_PROFILE: UserPowerProfile = {
  enabled: true,
  userCpWatts: 280,
  userMaxSprintWatts: 950,
  trainerDifficultyPercent: 100,
  powerSmoothingSeconds: 1,
  maxChainringTeeth: DEFAULT_MAX_CHAINRING_TEETH,
  minCogTeeth: DEFAULT_MIN_COG_TEETH,
  heightCm: DEFAULT_PLAYER_HEIGHT_CM,
  weightKg: 70,
};

export const BASE_PRO_W_PRIME_JOULES = 20000;

export interface ProCurveTarget {
  criticalPower: number;
  maxSprintPower: number;
  wPrimeMax?: number; // Pro's anaerobic work capacity (J); defaults to 20,000 J
}

export interface PowerCurveAnchor {
  id: string;
  label: string;
  zoneHint: string;
  realWatts: number;
  proWatts: number;
  scaleFactor: number;
  durationSec?: number;
}

/**
 * Estimates a realistic default anaerobic W' (Joules) for a user's Critical Power
 * (~62.5s * CP -> 20,000 J at 320W CP, ~120% CP for a 5-min maximal VO2 effort).
 */
export function estimateDefaultUserWPrimeJoules(userCpWatts: number): number {
  const safeCp = Math.max(50, userCpWatts);
  return Math.round(Math.max(8000, Math.min(35000, safeCp * 62.5)));
}

export function resolveUserWPrimeJoules(
  profile: Pick<UserPowerProfile, 'userCpWatts' | 'userWPrimeJoules'>
): number {
  if (
    typeof profile.userWPrimeJoules === 'number' &&
    Number.isFinite(profile.userWPrimeJoules) &&
    profile.userWPrimeJoules > 0
  ) {
    return Math.round(Math.max(6000, Math.min(45000, profile.userWPrimeJoules)));
  }
  return estimateDefaultUserWPrimeJoules(profile.userCpWatts);
}

export function sanitizeUserPowerProfile(
  raw: Partial<UserPowerProfile> | null | undefined
): UserPowerProfile {
  const cpRaw = Number(raw?.userCpWatts);
  const cp = Number.isFinite(cpRaw)
    ? Math.max(80, Math.min(600, Math.round(cpRaw)))
    : DEFAULT_USER_POWER_PROFILE.userCpWatts;

  const sprintRaw = Number(raw?.userMaxSprintWatts);
  const minSprint = cp + 50;
  const maxSprint = Number.isFinite(sprintRaw)
    ? Math.max(minSprint, Math.min(2500, Math.round(sprintRaw)))
    : Math.max(minSprint, DEFAULT_USER_POWER_PROFILE.userMaxSprintWatts);

  const wPrimeRaw = Number(raw?.userWPrimeJoules);
  const userWPrimeJoules =
    raw?.userWPrimeJoules !== undefined && Number.isFinite(wPrimeRaw) && wPrimeRaw > 0
      ? Math.max(6000, Math.min(45000, Math.round(wPrimeRaw)))
      : undefined;

  const diffRaw = Number(raw?.trainerDifficultyPercent);
  const trainerDifficultyPercent = Number.isFinite(diffRaw)
    ? Math.max(0, Math.min(100, Math.round(diffRaw)))
    : DEFAULT_USER_POWER_PROFILE.trainerDifficultyPercent;

  // Trainer input always feeds physics instantaneously (HUD applies its own 3s display smoothing)
  const powerSmoothingSeconds: 1 | 3 = 1;
  const maxChainringTeeth = clampMaxChainringTeeth(raw?.maxChainringTeeth);
  const minCogTeeth = clampMinCogTeeth(raw?.minCogTeeth);
  const heightCm = clampPlayerHeightCm(raw?.heightCm, DEFAULT_PLAYER_HEIGHT_CM);
  const weightRaw = Number(raw?.weightKg);
  const weightKg = Number.isFinite(weightRaw)
    ? Math.max(35, Math.min(140, Math.round(weightRaw * 10) / 10))
    : (DEFAULT_USER_POWER_PROFILE.weightKg ?? 70);

  const rawEst = raw?.intervalsEstimate;
  const validWindows = new Set(['42d', '84d', 's0', '1y', 'all']);
  const intervalsEstimate =
    rawEst &&
    typeof rawEst === 'object' &&
    typeof rawEst.window === 'string' &&
    validWindows.has(rawEst.window) &&
    typeof rawEst.syncedAt === 'number' &&
    Number.isFinite(rawEst.syncedAt)
      ? {
          window: rawEst.window,
          eFtpWatts:
            typeof rawEst.eFtpWatts === 'number' && Number.isFinite(rawEst.eFtpWatts)
              ? Math.round(rawEst.eFtpWatts)
              : null,
          wPrimeJoules:
            typeof rawEst.wPrimeJoules === 'number' && Number.isFinite(rawEst.wPrimeJoules)
              ? Math.round(rawEst.wPrimeJoules)
              : null,
          pMaxWatts:
            typeof rawEst.pMaxWatts === 'number' && Number.isFinite(rawEst.pMaxWatts)
              ? Math.round(rawEst.pMaxWatts)
              : null,
          ...(typeof rawEst.modelType === 'string' && rawEst.modelType.trim()
            ? { modelType: rawEst.modelType.trim().slice(0, 64) }
            : {}),
          syncedAt: rawEst.syncedAt,
          ...(typeof rawEst.athleteName === 'string' && rawEst.athleteName.trim()
            ? { athleteName: rawEst.athleteName.trim().slice(0, 80) }
            : {}),
        }
      : undefined;

  return {
    enabled: raw?.enabled === undefined ? true : Boolean(raw.enabled),
    userCpWatts: cp,
    userMaxSprintWatts: maxSprint,
    ...(userWPrimeJoules !== undefined ? { userWPrimeJoules } : {}),
    trainerDifficultyPercent,
    powerSmoothingSeconds,
    maxChainringTeeth,
    minCogTeeth,
    heightCm,
    weightKg,
    ...(intervalsEstimate ? { intervalsEstimate } : {}),
  };
}

export function loadUserPowerProfile(): UserPowerProfile {
  try {
    const saved = localStorage.getItem(USER_POWER_PROFILE_STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved) as Partial<UserPowerProfile>;
      return sanitizeUserPowerProfile(parsed);
    }
  } catch {}
  return { ...DEFAULT_USER_POWER_PROFILE };
}

export function saveUserPowerProfile(profile: UserPowerProfile): UserPowerProfile {
  const sanitized = sanitizeUserPowerProfile(profile);
  try {
    localStorage.setItem(USER_POWER_PROFILE_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {}
  return sanitized;
}

/**
 * Morton 3-parameter Critical Power duration helper:
 *   P(t) = CP + W' / (t + k), where k = W' / (P_max - CP)
 * Evaluates sustainable power at duration `t >= 0` (t = 0 -> P_max; t -> inf -> CP).
 */
export function evaluateMortonPowerAtDuration(
  cpWatts: number,
  wPrimeJoules: number,
  maxSprintWatts: number,
  durationSeconds: number
): number {
  const cp = Math.max(50, cpWatts);
  const pMax = Math.max(cp + 50, maxSprintWatts);
  const wPrime = Math.max(4000, wPrimeJoules);
  const k = wPrime / (pMax - cp);
  const t = Math.max(0, durationSeconds);
  return cp + wPrime / (t + k);
}

/**
 * Maps a rider's real smart-trainer wattage onto the selected WorldTour pro's power-duration curve:
 * - 0 W -> 0 W (coasting)
 * - 0 .. userCpWatts -> linear proportional scaling to 0 .. pro.criticalPower
 *   (so riding at your CP produces the pro's exact CP, and all %CP aerobic zones Z1-Z4 align 1:1)
 * - userCpWatts .. userMaxSprintWatts -> non-linear Morton 3-parameter W' duration matching:
 *     1) Find physiological time-to-exhaustion `t` on the user's (uCP, uW', uMax) curve:
 *          t = uW' / (realWatts - uCP) - k_u, where k_u = uW' / (uMax - uCP)
 *     2) Evaluate the pro's (pCP, pW', pMax) curve at that exact exhaustion duration `t`:
 *          proWatts = pCP + pW' / (t + k_p), where k_p = pW' / (pMax - pCP)
 *   This guarantees sub-maximal VO2/anaerobic efforts (5m, 3m, 1m, 30s) match the pro's real W'
 *   depletion rate rather than exploding linearly toward a sprinter's 1700W peak sprint.
 * - > userMaxSprintWatts -> gentle sprint-ratio extrapolation capped at 1.20x pro.maxSprintPower
 *   (rewards real-life sprint PRs while guarding against BLE sensor spike glitches)
 */
export function scaleRealWattsToPro(
  realWatts: number,
  profile: Pick<UserPowerProfile, 'userCpWatts' | 'userMaxSprintWatts' | 'userWPrimeJoules'>,
  pro: ProCurveTarget
): number {
  if (!Number.isFinite(realWatts) || realWatts <= 0) return 0;

  const uCp = Math.max(50, profile.userCpWatts);
  const uMax = Math.max(uCp + 50, profile.userMaxSprintWatts);
  const uWPrime = resolveUserWPrimeJoules(profile);

  const pCp = Math.max(50, pro.criticalPower);
  const pMax = Math.max(pCp + 50, pro.maxSprintPower);
  const pWPrime =
    typeof pro.wPrimeMax === 'number' && Number.isFinite(pro.wPrimeMax) && pro.wPrimeMax > 0
      ? pro.wPrimeMax
      : BASE_PRO_W_PRIME_JOULES;

  if (realWatts <= uCp) {
    return Math.round((realWatts / uCp) * pCp);
  }

  if (realWatts <= uMax) {
    const kUser = uWPrime / (uMax - uCp);
    const kPro = pWPrime / (pMax - pCp);
    const excessUser = realWatts - uCp;
    const exhaustionSec = Math.max(0, uWPrime / excessUser - kUser);
    return Math.round(pCp + pWPrime / (exhaustionSec + kPro));
  }

  const sprintRatio = pMax / uMax;
  const extrapolated = pMax + (realWatts - uMax) * sprintRatio;
  return Math.round(Math.min(pMax * 1.2, extrapolated));
}

/**
 * Inverse mapping: given an in-game pro wattage, returns the equivalent real trainer wattage
 * on the user's (uCP, uW', uMax) curve.
 */
export function unscaleProWattsToReal(
  proWatts: number,
  profile: Pick<UserPowerProfile, 'userCpWatts' | 'userMaxSprintWatts' | 'userWPrimeJoules'>,
  pro: ProCurveTarget
): number {
  if (!Number.isFinite(proWatts) || proWatts <= 0) return 0;

  const uCp = Math.max(50, profile.userCpWatts);
  const uMax = Math.max(uCp + 50, profile.userMaxSprintWatts);
  const uWPrime = resolveUserWPrimeJoules(profile);

  const pCp = Math.max(50, pro.criticalPower);
  const pMax = Math.max(pCp + 50, pro.maxSprintPower);
  const pWPrime =
    typeof pro.wPrimeMax === 'number' && Number.isFinite(pro.wPrimeMax) && pro.wPrimeMax > 0
      ? pro.wPrimeMax
      : BASE_PRO_W_PRIME_JOULES;

  if (proWatts <= pCp) {
    return Math.round((proWatts / pCp) * uCp);
  }

  if (proWatts <= pMax) {
    const kUser = uWPrime / (uMax - uCp);
    const kPro = pWPrime / (pMax - pCp);
    const excessPro = proWatts - pCp;
    const exhaustionSec = Math.max(0, pWPrime / excessPro - kPro);
    return Math.round(uCp + uWPrime / (exhaustionSec + kUser));
  }

  const sprintRatio = pMax / uMax;
  return Math.round(uMax + (proWatts - pMax) / sprintRatio);
}

/**
 * Samples smooth points along 0 .. userMaxSprintWatts for SVG visualization of the W'-matched curve.
 */
export function samplePowerCurvePoints(
  profile: Pick<UserPowerProfile, 'userCpWatts' | 'userMaxSprintWatts' | 'userWPrimeJoules'>,
  pro: ProCurveTarget,
  aboveCpSteps = 24
): Array<{ realWatts: number; proWatts: number }> {
  const uCp = Math.max(50, profile.userCpWatts);
  const uMax = Math.max(uCp + 50, profile.userMaxSprintWatts);
  const pts: Array<{ realWatts: number; proWatts: number }> = [
    { realWatts: 0, proWatts: 0 },
    {
      realWatts: uCp,
      proWatts: scaleRealWattsToPro(uCp, profile, pro),
    },
  ];
  const steps = Math.max(8, aboveCpSteps);
  for (let i = 1; i <= steps; i++) {
    const realW = uCp + ((uMax - uCp) * i) / steps;
    pts.push({
      realWatts: realW,
      proWatts: scaleRealWattsToPro(realW, profile, pro),
    });
  }
  return pts;
}

/**
 * Builds key physiological anchor points across the user's aerobic and W'-matched anaerobic/sprint curve
 * for clear UI comparison against the selected pro rider.
 */
export function buildPowerCurveComparison(
  profile: Pick<UserPowerProfile, 'userCpWatts' | 'userMaxSprintWatts' | 'userWPrimeJoules'>,
  pro: ProCurveTarget
): PowerCurveAnchor[] {
  const uCp = Math.max(50, profile.userCpWatts);
  const uMax = Math.max(uCp + 50, profile.userMaxSprintWatts);
  const uWPrime = resolveUserWPrimeJoules(profile);

  const durationAnchor = (durationSec: number) =>
    Math.min(
      uMax,
      Math.max(uCp + 1, Math.round(evaluateMortonPowerAtDuration(uCp, uWPrime, uMax, durationSec)))
    );

  const points: Array<{
    id: string;
    label: string;
    zoneHint: string;
    realWatts: number;
    durationSec?: number;
  }> = [
    { id: 'z1', label: 'Z1 Recovery', zoneHint: '55% CP', realWatts: Math.round(uCp * 0.55) },
    { id: 'z2', label: 'Z2 Endurance', zoneHint: '75% CP', realWatts: Math.round(uCp * 0.75) },
    { id: 'z3', label: 'Z3 Tempo', zoneHint: '90% CP', realWatts: Math.round(uCp * 0.90) },
    { id: 'cp', label: 'Critical Power', zoneHint: '100% CP', realWatts: Math.round(uCp) },
    {
      id: 'vo2_5m',
      label: '5m VO2max',
      zoneHint: "5:00 W'",
      realWatts: durationAnchor(300),
      durationSec: 300,
    },
    {
      id: 'anaerobic_2m',
      label: '2m Climb/Atk',
      zoneHint: "2:00 W'",
      realWatts: durationAnchor(120),
      durationSec: 120,
    },
    {
      id: 'anaerobic_1m',
      label: '1m Surge',
      zoneHint: "1:00 W'",
      realWatts: durationAnchor(60),
      durationSec: 60,
    },
    {
      id: 'sprint_15s',
      label: '15s Lead-Out',
      zoneHint: "15s W'",
      realWatts: durationAnchor(15),
      durationSec: 15,
    },
    { id: 'sprint', label: 'Max Sprint', zoneHint: 'Peak 0s', realWatts: Math.round(uMax), durationSec: 0 },
  ];

  return points.map((pt) => {
    const proWatts = scaleRealWattsToPro(pt.realWatts, profile, pro);
    const scaleFactor = pt.realWatts > 0 ? Math.round((proWatts / pt.realWatts) * 100) / 100 : 1;
    return {
      ...pt,
      proWatts,
      scaleFactor,
    };
  });
}

export interface PowerSample {
  timestampMs: number;
  watts: number;
}

/**
 * Computes rolling-window smoothed power over the trailing `windowSeconds` window.
 */
export function computeSmoothedPower(
  samples: PowerSample[],
  nowMs: number,
  windowSeconds: number
): number {
  if (samples.length === 0) return 0;
  const windowMs = Math.max(250, windowSeconds * 1000);
  const cutoff = nowMs - windowMs;
  let sum = 0;
  let count = 0;
  for (let i = samples.length - 1; i >= 0; i--) {
    const s = samples[i];
    if (s.timestampMs < cutoff) break;
    sum += Math.max(0, s.watts);
    count++;
  }
  if (count === 0) {
    // Fallback to most recent sample if within 4s
    const latest = samples[samples.length - 1];
    if (nowMs - latest.timestampMs <= 4000) {
      return Math.max(0, Math.round(latest.watts));
    }
    return 0;
  }
  return Math.round(sum / count);
}
