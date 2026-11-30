/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { IntervalsCurveWindow } from './types.ts';
import {
  DEFAULT_INTERVALS_CURVE_WINDOW as DEFAULT_INTERVALS_CURVE_WINDOW_CORE,
  INTERVALS_CURVE_WINDOWS as INTERVALS_CURVE_WINDOWS_CORE,
  extractIntervalsPerformanceEstimates as extractIntervalsPerformanceEstimatesCore,
  getCurveWindowLabel as getCurveWindowLabelCore,
  normalizeIntervalsCurveWindow as normalizeIntervalsCurveWindowCore,
} from './intervalsParserCore.mjs';

export const INTERVALS_CURVE_WINDOWS: ReadonlyArray<{
  id: IntervalsCurveWindow;
  shortLabel: string;
  label: string;
  queryValue: string;
}> = INTERVALS_CURVE_WINDOWS_CORE as ReadonlyArray<{
  id: IntervalsCurveWindow;
  shortLabel: string;
  label: string;
  queryValue: string;
}>;

export const DEFAULT_INTERVALS_CURVE_WINDOW: IntervalsCurveWindow =
  DEFAULT_INTERVALS_CURVE_WINDOW_CORE as IntervalsCurveWindow;

export function normalizeIntervalsCurveWindow(raw: unknown): IntervalsCurveWindow {
  return normalizeIntervalsCurveWindowCore(raw) as IntervalsCurveWindow;
}

export function getCurveWindowLabel(window: IntervalsCurveWindow): string {
  return getCurveWindowLabelCore(window);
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

export function extractIntervalsPerformanceEstimates(params: {
  window: IntervalsCurveWindow;
  powerCurvesPayload?: unknown;
  mmpModelPayload?: unknown;
  athletePayload?: unknown;
  nowMs?: number;
}): IntervalsPowerEstimateResult {
  return extractIntervalsPerformanceEstimatesCore(params) as IntervalsPowerEstimateResult;
}
