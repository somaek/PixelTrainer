/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { IntervalsCurveWindow } from './types.ts';

export const INTERVALS_CURVE_WINDOWS: ReadonlyArray<{
  id: IntervalsCurveWindow;
  shortLabel: string;
  label: string;
  queryValue: string;
}> = [
  { id: '42d', shortLabel: '42d', label: 'Last 42 Days', queryValue: '42d' },
  { id: '84d', shortLabel: '84d', label: 'Last 84 Days', queryValue: '84d' },
  { id: 's0', shortLabel: 'Season', label: 'Current Season', queryValue: 's0' },
  { id: '1y', shortLabel: '1Y', label: 'Last 1 Year', queryValue: '1y' },
  { id: 'all', shortLabel: 'All', label: 'All-Time', queryValue: 'all' },
];

export const DEFAULT_INTERVALS_CURVE_WINDOW: IntervalsCurveWindow = '42d';

export function normalizeIntervalsCurveWindow(raw: unknown): IntervalsCurveWindow {
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    if (
      trimmed === '42d' ||
      trimmed === '84d' ||
      trimmed === 's0' ||
      trimmed === '1y' ||
      trimmed === 'all'
    ) {
      return trimmed;
    }
  }
  return DEFAULT_INTERVALS_CURVE_WINDOW;
}

export function getCurveWindowLabel(window: IntervalsCurveWindow): string {
  return INTERVALS_CURVE_WINDOWS.find((w) => w.id === window)?.label ?? 'Last 42 Days';
}

export interface IntervalsPowerEstimateResult {
  window: IntervalsCurveWindow;
  windowLabel: string;
  eFtpWatts: number | null;
  wPrimeJoules: number | null;
  pMaxWatts: number | null;
  modelType: string | null;
  curveLabel: string | null;
  hasEstimates: boolean;
  warnings: string[];
  syncedAt: number;
}

interface RawPowerModel {
  type?: unknown;
  criticalPower?: unknown;
  ftp?: unknown;
  eftp?: unknown;
  eFtp?: unknown;
  wPrime?: unknown;
  w_prime?: unknown;
  pMax?: unknown;
  p_max?: unknown;
  pmax?: unknown;
  r2?: unknown;
}

interface RawPowerCurve {
  id?: unknown;
  label?: unknown;
  secs?: unknown;
  values?: unknown;
  watts?: unknown;
  powerModels?: unknown;
  power_models?: unknown;
  mmp_model?: unknown;
  mmpModel?: unknown;
}

function toPositiveFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return val;
  }
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return null;
}

function normalizeWPrimeToJoules(rawVal: unknown): number | null {
  const num = toPositiveFiniteNumber(rawVal);
  if (num === null) return null;
  // Intervals.icu models usually return W' in Joules (e.g. 18500),
  // but normalize kJ values (< 200) cleanly to Joules just in case.
  const joules = num < 200 ? num * 1000 : num;
  return Math.round(Math.max(4000, Math.min(50000, joules)));
}

function normalizeWatts(rawVal: unknown, min: number, max: number): number | null {
  const num = toPositiveFiniteNumber(rawVal);
  if (num === null) return null;
  return Math.round(Math.max(min, Math.min(max, num)));
}

function readModelFtp(model: RawPowerModel | null | undefined): number | null {
  if (!model || typeof model !== 'object') return null;
  return normalizeWatts(
    model.ftp ?? model.criticalPower ?? model.eFtp ?? model.eftp,
    60,
    700
  );
}

function readModelWPrime(model: RawPowerModel | null | undefined): number | null {
  if (!model || typeof model !== 'object') return null;
  return normalizeWPrimeToJoules(model.wPrime ?? model.w_prime);
}

function readModelPMax(model: RawPowerModel | null | undefined): number | null {
  if (!model || typeof model !== 'object') return null;
  return normalizeWatts(model.pMax ?? model.p_max ?? model.pmax, 150, 3000);
}

function formatModelTypeName(rawType: string | null | undefined): string | null {
  if (!rawType) return null;
  const upper = rawType.toUpperCase();
  if (upper.includes('MORTON')) return 'Morton 3P';
  if (upper.includes('FFT')) return 'FFT Curves';
  if (upper.includes('MS_2P') || upper.includes('MONOD')) return 'Monod-Scherrer 2P';
  if (upper.includes('ECP')) return 'eCP Model';
  if (upper.includes('MMP')) return 'MMP Model';
  return rawType;
}

function extract1sPeakFromCurve(curve: RawPowerCurve | null | undefined): number | null {
  if (!curve || typeof curve !== 'object') return null;
  const secs = Array.isArray(curve.secs) ? curve.secs : null;
  const vals = Array.isArray(curve.values)
    ? curve.values
    : Array.isArray(curve.watts)
    ? curve.watts
    : null;
  if (!vals || vals.length === 0) return null;

  if (secs && secs.length === vals.length) {
    const idx1s = secs.findIndex((s) => Number(s) === 1);
    if (idx1s >= 0) {
      return normalizeWatts(vals[idx1s], 150, 3000);
    }
    // Fall back to shortest duration <= 5s
    let bestIdx = -1;
    let bestSec = Infinity;
    for (let i = 0; i < secs.length; i++) {
      const s = Number(secs[i]);
      if (Number.isFinite(s) && s > 0 && s <= 5 && s < bestSec) {
        bestSec = s;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      return normalizeWatts(vals[bestIdx], 150, 3000);
    }
  }

  return normalizeWatts(vals[0], 150, 3000);
}

function findRideSportSettingsMmpModel(athletePayload: unknown): RawPowerModel | null {
  if (!athletePayload || typeof athletePayload !== 'object') return null;
  const obj = athletePayload as Record<string, unknown>;
  const settingsList = Array.isArray(obj.sportSettings)
    ? obj.sportSettings
    : Array.isArray(obj.sport_settings)
    ? obj.sport_settings
    : [];

  let fallbackModel: RawPowerModel | null = null;
  for (const item of settingsList) {
    if (!item || typeof item !== 'object') continue;
    const setting = item as Record<string, unknown>;
    const types = Array.isArray(setting.types)
      ? setting.types.map((t) => String(t).toLowerCase())
      : [];
    const model = (setting.mmp_model ?? setting.mmpModel) as RawPowerModel | undefined;
    if (!model || typeof model !== 'object') continue;
    if (types.includes('ride') || types.includes('virtualride')) {
      return model;
    }
    if (!fallbackModel) {
      fallbackModel = model;
    }
  }
  return fallbackModel;
}

/**
 * Extracts performance-derived estimated FTP (eFTP), estimated W' (Joules), and estimated Pmax (W)
 * from Intervals.icu `/power-curves` and `/mmp-model` / athlete `sportSettings.mmp_model` responses.
 *
 * Intentionally prioritizes modeled performance curves (`MORTON_3P`, `FFT_CURVES`, `MS_2P`, `mmp_model`)
 * rather than static manually-entered profile FTP settings.
 */
export function extractIntervalsPerformanceEstimates(params: {
  window: IntervalsCurveWindow;
  powerCurvesPayload?: unknown;
  mmpModelPayload?: unknown;
  athletePayload?: unknown;
  nowMs?: number;
}): IntervalsPowerEstimateResult {
  const { window, powerCurvesPayload, mmpModelPayload, athletePayload } = params;
  const syncedAt = params.nowMs ?? Date.now();
  const windowLabel = getCurveWindowLabel(window);
  const warnings: string[] = [];

  // Locate primary curve entry from `/power-curves` response (`{ list: [...] }` or `[...]`)
  let primaryCurve: RawPowerCurve | null = null;
  if (Array.isArray(powerCurvesPayload) && powerCurvesPayload.length > 0) {
    primaryCurve = powerCurvesPayload[0] as RawPowerCurve;
  } else if (powerCurvesPayload && typeof powerCurvesPayload === 'object') {
    const obj = powerCurvesPayload as Record<string, unknown>;
    if (Array.isArray(obj.list) && obj.list.length > 0) {
      primaryCurve = obj.list[0] as RawPowerCurve;
    } else if (Array.isArray(obj.powerModels) || Array.isArray(obj.values)) {
      primaryCurve = obj as RawPowerCurve;
    }
  }

  const rawModels = primaryCurve
    ? Array.isArray(primaryCurve.powerModels)
      ? (primaryCurve.powerModels as RawPowerModel[])
      : Array.isArray(primaryCurve.power_models)
      ? (primaryCurve.power_models as RawPowerModel[])
      : []
    : [];

  const findModelByType = (needle: string): RawPowerModel | undefined =>
    rawModels.find(
      (m) =>
        m &&
        typeof m === 'object' &&
        typeof m.type === 'string' &&
        m.type.toUpperCase().includes(needle)
    );

  const morton3p = findModelByType('MORTON_3P') ?? findModelByType('MORTON');
  const fftCurves = findModelByType('FFT');
  const ms2p = findModelByType('MS_2P') ?? findModelByType('MONOD');
  const ecpModel = findModelByType('ECP');
  const firstModel = rawModels.find((m) => m && typeof m === 'object');

  const curveEmbeddedMmp = (primaryCurve?.mmp_model ?? primaryCurve?.mmpModel) as
    | RawPowerModel
    | undefined;
  const endpointMmp =
    mmpModelPayload && typeof mmpModelPayload === 'object'
      ? (mmpModelPayload as RawPowerModel)
      : null;
  const settingsMmp = findRideSportSettingsMmpModel(athletePayload);

  // Ordered candidate chains for each performance-estimated metric
  let eFtpWatts: number | null = null;
  let ftpSource: string | null = null;

  const ftpCandidates: Array<{ model: RawPowerModel | null | undefined; label: string }> = [
    { model: fftCurves, label: 'FFT Curves' },
    { model: morton3p, label: 'Morton 3P' },
    { model: ecpModel, label: 'eCP Model' },
    { model: ms2p, label: 'Monod-Scherrer 2P' },
    { model: firstModel, label: formatModelTypeName(String(firstModel?.type || '')) || 'Power Model' },
    { model: curveEmbeddedMmp, label: 'MMP Model' },
    { model: endpointMmp, label: formatModelTypeName(String(endpointMmp?.type || '')) || 'MMP Model' },
    { model: settingsMmp, label: formatModelTypeName(String(settingsMmp?.type || '')) || 'MMP Model' },
  ];

  for (const cand of ftpCandidates) {
    const val = readModelFtp(cand.model);
    if (val !== null) {
      eFtpWatts = val;
      ftpSource = cand.label;
      break;
    }
  }

  let wPrimeJoules: number | null = null;
  let wPrimeSource: string | null = null;
  const wPrimeCandidates: Array<{ model: RawPowerModel | null | undefined; label: string }> = [
    { model: morton3p, label: 'Morton 3P' },
    { model: fftCurves, label: 'FFT Curves' },
    { model: ms2p, label: 'Monod-Scherrer 2P' },
    { model: ecpModel, label: 'eCP Model' },
    { model: firstModel, label: formatModelTypeName(String(firstModel?.type || '')) || 'Power Model' },
    { model: curveEmbeddedMmp, label: 'MMP Model' },
    { model: endpointMmp, label: formatModelTypeName(String(endpointMmp?.type || '')) || 'MMP Model' },
    { model: settingsMmp, label: formatModelTypeName(String(settingsMmp?.type || '')) || 'MMP Model' },
  ];

  for (const cand of wPrimeCandidates) {
    const val = readModelWPrime(cand.model);
    if (val !== null) {
      wPrimeJoules = val;
      wPrimeSource = cand.label;
      break;
    }
  }

  let pMaxWatts: number | null = null;
  const pMaxCandidates: Array<RawPowerModel | null | undefined> = [
    morton3p,
    fftCurves,
    ecpModel,
    firstModel,
    curveEmbeddedMmp,
    endpointMmp,
    settingsMmp,
  ];
  for (const model of pMaxCandidates) {
    const val = readModelPMax(model);
    if (val !== null) {
      pMaxWatts = val;
      break;
    }
  }

  // Fallback for Pmax: use actual 1-second peak from the performance power curve
  if (pMaxWatts === null) {
    const peak1s = extract1sPeakFromCurve(primaryCurve);
    if (peak1s !== null) {
      pMaxWatts = peak1s;
    }
  }

  // Sanity: Pmax should always exceed eFTP by at least 50W if both exist
  if (eFtpWatts !== null && pMaxWatts !== null && pMaxWatts < eFtpWatts + 50) {
    pMaxWatts = eFtpWatts + 50;
  }

  let modelType: string | null = null;
  if (ftpSource && wPrimeSource && ftpSource !== wPrimeSource) {
    modelType = `${ftpSource} + ${wPrimeSource}`;
  } else {
    modelType = ftpSource ?? wPrimeSource ?? null;
  }

  const curveLabel =
    primaryCurve && typeof primaryCurve.label === 'string' && primaryCurve.label.trim()
      ? primaryCurve.label.trim()
      : null;

  const hasEstimates = eFtpWatts !== null || wPrimeJoules !== null || pMaxWatts !== null;
  if (!hasEstimates) {
    warnings.push(
      `No modeled performance data found in the ${windowLabel} window. Try switching to 84d, 1 Year, or All-Time.`
    );
  } else {
    if (eFtpWatts === null) {
      warnings.push(`eFTP was not modeled in the ${windowLabel} window; keeping your current CP.`);
    }
    if (wPrimeJoules === null) {
      warnings.push(`Estimated W' was not modeled in the ${windowLabel} window; keeping your current W'.`);
    }
    if (pMaxWatts === null) {
      warnings.push(`Estimated Pmax was not available in the ${windowLabel} window; keeping your current Max Sprint.`);
    }
  }

  return {
    window,
    windowLabel,
    eFtpWatts,
    wPrimeJoules,
    pMaxWatts,
    modelType,
    curveLabel,
    hasEstimates,
    warnings,
    syncedAt,
  };
}
