/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Live-overrideable simulation & pack-dynamics tuning parameters.
 *
 * Defaults match production constants 1:1 so gameplay behavior is completely
 * unchanged unless overridden at runtime (e.g., from the dev-only /pack.html
 * pack-dynamics testbench).
 */
export interface PackTuningConfig {
  // Cornering
  cornerGripDryTarmac: number;
  cornerTrafficCautionPenalty: number;
  cornerTrafficScanDistM: number;
  cornerComfortDecelMps2: number;
  cornerFollowDecelMps2: number;
  cornerMaxBrakeDryMps2: number;
  cornerCorridorLateralM: number;
  cornerApexLeadBaseSec: number;
  cornerLookaheadMidM: number;
  bendCompressionStrength: number;
  racingLineAdherence: number;
  cornerExitSepLatM: number;

  // Spacing & Passing
  minLongM: number;
  hardCoreLatM: number;
  softBufferLatM: number;
  passingClearanceLatM: number;
  wheelClaimContentionPenalty: number;
  roadEdgeMarginM: number;
  maxLaneVelMps: number;
  maxLatAccelMps2: number;
  calmLaneVelMps: number;
  calmSteerGain: number;
  blockedConeAheadM: number;
  surgeSlipMaxBiasM: number;

  // Drafting & Files
  wakePeak: number;
  maxDraft: number;
  wakeBaseHalfWidthM: number;
  wakeSpreadPerM: number;
  wakeStackWeight: number;
  wheelLockLateralM: number;
  wheelLockHoldGapM: number;
  elongationRampStartMps: number;
  elongationRampFullMps: number;
  earlyEnvelopeRatio: number;

  // Road scale (used by Pack Lab Road panel; 1.0 = exact production width)
  roadWidthScale: number;
}

export const DEFAULT_PACK_TUNING: Readonly<PackTuningConfig> = Object.freeze({
  // Cornering
  cornerGripDryTarmac: 0.78,
  cornerTrafficCautionPenalty: 0.075,
  cornerTrafficScanDistM: 4.5,
  cornerComfortDecelMps2: 2.5,
  cornerFollowDecelMps2: 3.2,
  cornerMaxBrakeDryMps2: 5.5,
  cornerCorridorLateralM: 0.65,
  cornerApexLeadBaseSec: 0.65,
  cornerLookaheadMidM: 40.0,
  bendCompressionStrength: 0.55,
  racingLineAdherence: 0.52,
  cornerExitSepLatM: 0.85,

  // Spacing & Passing
  minLongM: 2.0,
  hardCoreLatM: 0.48,
  softBufferLatM: 0.7,
  passingClearanceLatM: 0.88,
  wheelClaimContentionPenalty: 0.12,
  roadEdgeMarginM: 0.6,
  maxLaneVelMps: 1.35,
  maxLatAccelMps2: 2.2,
  calmLaneVelMps: 0.34,
  calmSteerGain: 0.95,
  blockedConeAheadM: 1.8,
  surgeSlipMaxBiasM: 1.15,

  // Drafting & Files
  wakePeak: 0.422,
  maxDraft: 0.78,
  wakeBaseHalfWidthM: 0.38,
  wakeSpreadPerM: 0.036,
  wakeStackWeight: 0.58,
  wheelLockLateralM: 0.5,
  wheelLockHoldGapM: 0.34,
  elongationRampStartMps: 11.6,
  elongationRampFullMps: 14.4,
  earlyEnvelopeRatio: 0.54,

  // Road scale
  roadWidthScale: 1.0,
});

/**
 * Active runtime tuning object read directly by corneringPhysics, drafting,
 * pelotonPositioningConfig helpers, roadMeshBuilder, and PackPositioning3D.
 */
export const PACK_TUNING: PackTuningConfig = { ...DEFAULT_PACK_TUNING };

export function applyPackTuningOverrides(partial: Partial<PackTuningConfig>): void {
  for (const key of Object.keys(partial) as Array<keyof PackTuningConfig>) {
    const val = partial[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      PACK_TUNING[key] = val;
    }
  }
}

export function resetPackTuning(): void {
  Object.assign(PACK_TUNING, DEFAULT_PACK_TUNING);
}

export function getPackTuningSnapshot(): PackTuningConfig {
  return { ...PACK_TUNING };
}

export function getModifiedPackTuning(
  current: PackTuningConfig = PACK_TUNING
): Partial<PackTuningConfig> {
  const diff: Partial<PackTuningConfig> = {};
  for (const key of Object.keys(DEFAULT_PACK_TUNING) as Array<keyof PackTuningConfig>) {
    if (Math.abs(current[key] - DEFAULT_PACK_TUNING[key]) > 1e-6) {
      diff[key] = current[key];
    }
  }
  return diff;
}

/**
 * Returns a fresh PackTuningConfig merging any valid finite overrides onto defaults
 * (or onto an optional base config) without mutating module-level globals.
 */
export function resolvePackTuningConfig(
  override?: Partial<PackTuningConfig> | null,
  base: Readonly<PackTuningConfig> = DEFAULT_PACK_TUNING
): PackTuningConfig {
  const resolved: PackTuningConfig = { ...base };
  if (!override) return resolved;
  for (const key of Object.keys(DEFAULT_PACK_TUNING) as Array<keyof PackTuningConfig>) {
    const val = override[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      resolved[key] = val;
    }
  }
  return resolved;
}

/**
 * Returns true if the partial override specifies at least one valid finite numeric key.
 */
export function hasPackTuningOverrides(
  override?: Partial<PackTuningConfig> | null
): boolean {
  if (!override) return false;
  for (const key of Object.keys(DEFAULT_PACK_TUNING) as Array<keyof PackTuningConfig>) {
    const val = override[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return true;
    }
  }
  return false;
}

/**
 * Executes `fn` with `override` applied onto defaults for the duration of the call,
 * restoring the previous `PACK_TUNING` snapshot unconditionally in `finally`.
 * When `override` is omitted/empty, calls `fn` directly with zero global writes.
 */
export function withPackTuningOverride<T>(
  override: Partial<PackTuningConfig> | undefined | null,
  fn: () => T,
  base: Readonly<PackTuningConfig> = DEFAULT_PACK_TUNING
): T {
  if (!hasPackTuningOverrides(override)) {
    return fn();
  }
  const saved: PackTuningConfig = { ...PACK_TUNING };
  const merged = resolvePackTuningConfig(override, base);
  Object.assign(PACK_TUNING, merged);
  try {
    return fn();
  } finally {
    Object.assign(PACK_TUNING, saved);
  }
}

