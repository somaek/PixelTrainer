/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { StatKey, TrainingSessionType } from './careerProgression.ts';

export const MAX_FLATTENED_WORKOUT_STEPS = 500;
export const MIN_INTENSITY_BIAS_PCT = 80;
export const MAX_INTENSITY_BIAS_PCT = 120;

export interface ParsedWorkoutStep {
  id: string;
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  startPctCp: number;
  endPctCp: number;
  isRamp: boolean;
  isWarmupOrCooldown: boolean;
  cadenceTarget?: number;
  text?: string;
}

export interface ParsedStructuredWorkout {
  source: 'intervals_calendar' | 'intervals_library' | 'file_import';
  externalId?: string;
  name: string;
  description?: string;
  scheduledDate?: string;
  folderName?: string;
  totalDurationSec: number;
  estimatedIf: number;
  steps: ParsedWorkoutStep[];
  classifiedType: TrainingSessionType;
  specificStatSplit: Partial<Record<StatKey, number>>;
}

export interface StructuredWorkoutSample {
  activeStep: ParsedWorkoutStep | null;
  nextStep: ParsedWorkoutStep | null;
  stepRemainingSec: number;
  workoutRemainingSec: number;
  targetPctCp: number;
  targetWatts: number;
  bandMinPctCp: number;
  bandMaxPctCp: number;
  isWarmupOrCooldown: boolean;
  isComplete: boolean;
  progressRatio: number;
}

export interface IntervalsPowerSpec {
  units?: string;
  value?: number;
  start?: number;
  end?: number;
  target?: string;
}

export interface IntervalsWorkoutStepRaw {
  duration?: number;
  reps?: number;
  steps?: IntervalsWorkoutStepRaw[];
  power?: IntervalsPowerSpec | number;
  cadence?: { value?: number; start?: number; end?: number; units?: string } | number;
  ramp?: boolean;
  warmup?: boolean;
  cooldown?: boolean;
  freeride?: boolean;
  text?: string;
  _power?: IntervalsPowerSpec | number;
}

export interface IntervalsWorkoutDocLike {
  ftp?: number;
  duration?: number;
  steps?: IntervalsWorkoutStepRaw[];
  description?: string;
}

export interface ParseIntervalsWorkoutInput {
  source: 'intervals_calendar' | 'intervals_library';
  externalId?: string;
  name: string;
  description?: string;
  scheduledDate?: string;
  folderName?: string;
  workoutDoc?: IntervalsWorkoutDocLike | Record<string, unknown> | null;
  athleteFtpWatts?: number;
  referenceCpWatts?: number;
}

export interface WorkoutClassificationResult {
  estimatedIf: number;
  classifiedType: TrainingSessionType;
  specificStatSplit: Partial<Record<StatKey, number>>;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

const ZONE_PCT_MAP: Record<string, number> = {
  z1: 0.50,
  z2: 0.65,
  z3: 0.83,
  z4: 0.96,
  z5: 1.12,
  z6: 1.32,
  z7: 1.65,
};

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function normalizeSinglePowerValue(
  rawValue: number,
  units: string,
  normFtpWatts: number
): number {
  if (!Number.isFinite(rawValue) || rawValue <= 0) return 0.65;
  const u = units.trim().toLowerCase();
  if (u === 'w' || u === 'watt' || u === 'watts') {
    return clamp(rawValue / Math.max(80, normFtpWatts), 0.25, 3.0);
  }
  if (u === '%ftp' || u === '%_ftp' || u === '%' || u === 'pct') {
    return clamp(rawValue / 100, 0.25, 3.0);
  }
  // Ambiguous numeric without unit: treat <= 3.0 as decimal ratio, <= 300 as %ftp, > 300 as watts
  if (rawValue <= 3.0) return clamp(rawValue, 0.25, 3.0);
  if (rawValue <= 300) return clamp(rawValue / 100, 0.25, 3.0);
  return clamp(rawValue / Math.max(80, normFtpWatts), 0.25, 3.0);
}

function resolveRawPowerRange(
  step: IntervalsWorkoutStepRaw,
  normFtpWatts: number
): { startPctCp: number; endPctCp: number; isRamp: boolean } {
  if (step.freeride) {
    return { startPctCp: 0.65, endPctCp: 0.65, isRamp: false };
  }

  const power = step.power ?? step._power;
  if (typeof power === 'number') {
    const p = normalizeSinglePowerValue(power, '%ftp', normFtpWatts);
    return { startPctCp: p, endPctCp: p, isRamp: Boolean(step.ramp) };
  }

  if (power && typeof power === 'object') {
    const units = String(power.units || '').trim().toLowerCase();
    if (units === 'power_zone' || typeof power.target === 'string') {
      const key = String(power.target || '').trim().toLowerCase();
      const zonePct =
        ZONE_PCT_MAP[key] ??
        (typeof power.value === 'number' ? ZONE_PCT_MAP[`z${Math.round(power.value)}`] : undefined) ??
        0.70;
      return { startPctCp: zonePct, endPctCp: zonePct, isRamp: false };
    }

    if (typeof power.start === 'number' && typeof power.end === 'number') {
      const startPctCp = normalizeSinglePowerValue(power.start, units, normFtpWatts);
      const endPctCp = normalizeSinglePowerValue(power.end, units, normFtpWatts);
      const isRamp = Boolean(step.ramp) || Math.abs(startPctCp - endPctCp) > 0.005;
      return { startPctCp, endPctCp, isRamp };
    }

    if (typeof power.value === 'number') {
      const p = normalizeSinglePowerValue(power.value, units, normFtpWatts);
      return { startPctCp: p, endPctCp: p, isRamp: Boolean(step.ramp) };
    }
  }

  return { startPctCp: 0.65, endPctCp: 0.65, isRamp: false };
}

function resolveCadenceTarget(cadence: IntervalsWorkoutStepRaw['cadence']): number | undefined {
  if (typeof cadence === 'number' && Number.isFinite(cadence) && cadence > 0) {
    return Math.round(cadence);
  }
  if (cadence && typeof cadence === 'object') {
    if (typeof cadence.value === 'number' && Number.isFinite(cadence.value) && cadence.value > 0) {
      return Math.round(cadence.value);
    }
    if (
      typeof cadence.start === 'number' &&
      typeof cadence.end === 'number' &&
      Number.isFinite(cadence.start) &&
      Number.isFinite(cadence.end)
    ) {
      return Math.round((cadence.start + cadence.end) / 2);
    }
  }
  return undefined;
}

interface RawFlatStepDraft {
  durationSec: number;
  startPctCp: number;
  endPctCp: number;
  isRamp: boolean;
  explicitWarmup: boolean;
  explicitCooldown: boolean;
  cadenceTarget?: number;
  text?: string;
}

function finalizeDraftSteps(drafts: RawFlatStepDraft[]): ParsedWorkoutStep[] {
  const valid = drafts
    .filter((d) => Number.isFinite(d.durationSec) && d.durationSec > 0)
    .slice(0, MAX_FLATTENED_WORKOUT_STEPS);

  let cursor = 0;
  return valid.map((d, idx) => {
    const startPctCp = round4(clamp(d.startPctCp, 0.25, 3.0));
    const endPctCp = round4(clamp(d.endPctCp, 0.25, 3.0));
    const isRamp = d.isRamp || Math.abs(startPctCp - endPctCp) > 0.005;

    const isOpeningWarmupRamp =
      idx === 0 && isRamp && startPctCp <= 0.65 && endPctCp <= 0.85 && endPctCp > startPctCp;
    const isClosingCooldownRamp =
      idx === valid.length - 1 && isRamp && endPctCp <= 0.65 && startPctCp > endPctCp;
    const isWarmupOrCooldown = Boolean(
      d.explicitWarmup || d.explicitCooldown || isOpeningWarmupRamp || isClosingCooldownRamp
    );

    const durationSec = Math.max(1, Math.round(d.durationSec));
    const step: ParsedWorkoutStep = {
      id: `step-${idx + 1}`,
      index: idx,
      startSec: cursor,
      endSec: cursor + durationSec,
      durationSec,
      startPctCp,
      endPctCp,
      isRamp,
      isWarmupOrCooldown,
      ...(d.cadenceTarget !== undefined ? { cadenceTarget: d.cadenceTarget } : {}),
      ...(d.text ? { text: d.text } : {}),
    };
    cursor += durationSec;
    return step;
  });
}

function flattenIntervalsSteps(
  rawSteps: ReadonlyArray<IntervalsWorkoutStepRaw>,
  normFtpWatts: number,
  inheritedWarmup: boolean,
  inheritedCooldown: boolean,
  out: RawFlatStepDraft[]
): void {
  for (const step of rawSteps) {
    if (out.length >= MAX_FLATTENED_WORKOUT_STEPS) return;
    if (!step || typeof step !== 'object') continue;

    const stepWarmup = inheritedWarmup || Boolean(step.warmup);
    const stepCooldown = inheritedCooldown || Boolean(step.cooldown);

    if (Array.isArray(step.steps) && step.steps.length > 0) {
      const reps = Math.max(1, Math.min(100, Math.round(Number(step.reps) || 1)));
      for (let r = 0; r < reps; r++) {
        if (out.length >= MAX_FLATTENED_WORKOUT_STEPS) return;
        flattenIntervalsSteps(step.steps, normFtpWatts, stepWarmup, stepCooldown, out);
      }
      continue;
    }

    const durationSec = Number(step.duration);
    if (!Number.isFinite(durationSec) || durationSec <= 0) continue;

    const { startPctCp, endPctCp, isRamp } = resolveRawPowerRange(step, normFtpWatts);
    const cadenceTarget = resolveCadenceTarget(step.cadence);
    const text =
      typeof step.text === 'string' && step.text.trim().length > 0
        ? step.text.trim()
        : undefined;

    out.push({
      durationSec,
      startPctCp,
      endPctCp,
      isRamp,
      explicitWarmup: stepWarmup,
      explicitCooldown: stepCooldown,
      cadenceTarget,
      text,
    });
  }
}

function parseDurationTokenSec(token: string): number {
  const lower = token.trim().toLowerCase();
  const minSec = lower.match(/^(\d+(?:\.\d+)?)m(\d+)s$/);
  if (minSec) return Number(minSec[1]) * 60 + Number(minSec[2]);
  const mins = lower.match(/^(\d+(?:\.\d+)?)m$/);
  if (mins) return Number(mins[1]) * 60;
  const secs = lower.match(/^(\d+(?:\.\d+)?)s$/);
  if (secs) return Number(secs[1]);
  const hrs = lower.match(/^(\d+(?:\.\d+)?)h$/);
  if (hrs) return Number(hrs[1]) * 3600;
  return 0;
}

function parseIntervalsDescriptionFallback(
  description: string,
  normFtpWatts: number
): RawFlatStepDraft[] {
  const lines = description.split(/\r?\n/);
  const out: RawFlatStepDraft[] = [];
  let inWarmup = false;
  let inCooldown = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const lower = line.toLowerCase();
    if (lower === 'warmup' || lower.startsWith('warmup')) {
      inWarmup = true;
      inCooldown = false;
      continue;
    }
    if (lower === 'cooldown' || lower.startsWith('cooldown')) {
      inWarmup = false;
      inCooldown = true;
      continue;
    }
    if (lower.startsWith('main set') || lower === 'work') {
      inWarmup = false;
      inCooldown = false;
      continue;
    }
    if (!line.startsWith('-')) continue;
    const body = line.slice(1).trim();

    // e.g. "- 10m 50-75% ramp" or "- 4x 3m 110%" or "- 5m 250w"
    const repMatch = body.match(/^(\d+)x\s+(.+)$/i);
    const reps = repMatch ? Math.max(1, Math.min(50, Number(repMatch[1]))) : 1;
    const expr = repMatch ? repMatch[2] : body;

    const durMatch = expr.match(/\b(\d+(?:\.\d+)?(?:h|m\d+s|m|s))\b/i);
    if (!durMatch) continue;
    const durationSec = parseDurationTokenSec(durMatch[1]);
    if (durationSec <= 0) continue;

    const rampPct = expr.match(/\b(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)\s*%/);
    const singlePct = expr.match(/\b(\d+(?:\.\d+)?)\s*%/);
    const singleWatts = expr.match(/\b(\d+(?:\.\d+)?)\s*w\b/i);

    let startPctCp = 0.65;
    let endPctCp = 0.65;
    let isRamp = false;
    if (rampPct) {
      startPctCp = clamp(Number(rampPct[1]) / 100, 0.25, 3.0);
      endPctCp = clamp(Number(rampPct[2]) / 100, 0.25, 3.0);
      isRamp = true;
    } else if (singlePct) {
      startPctCp = clamp(Number(singlePct[1]) / 100, 0.25, 3.0);
      endPctCp = startPctCp;
    } else if (singleWatts) {
      startPctCp = clamp(Number(singleWatts[1]) / Math.max(80, normFtpWatts), 0.25, 3.0);
      endPctCp = startPctCp;
    }

    for (let i = 0; i < reps; i++) {
      if (out.length >= MAX_FLATTENED_WORKOUT_STEPS) break;
      out.push({
        durationSec,
        startPctCp,
        endPctCp,
        isRamp,
        explicitWarmup: inWarmup,
        explicitCooldown: inCooldown,
      });
    }
  }
  return out;
}

/**
 * Classifies a structured workout into a Career TrainingSessionType, estimates Intensity Factor (IF),
 * and computes a proportional specificStatSplit summing strictly to 1.0.
 */
export function classifyStructuredWorkout(
  steps: ReadonlyArray<ParsedWorkoutStep>
): WorkoutClassificationResult {
  if (steps.length === 0) {
    return {
      estimatedIf: 0.65,
      classifiedType: 'z2_group',
      specificStatSplit: { criticalPower: 1 },
    };
  }

  let totalDur = 0;
  let fourthSum = 0;
  for (const s of steps) {
    const avgPct = (s.startPctCp + s.endPctCp) / 2;
    totalDur += s.durationSec;
    fourthSum += s.durationSec * Math.pow(avgPct, 4);
  }
  const estimatedIf =
    totalDur > 0 ? Math.round(Math.pow(fourthSum / totalDur, 0.25) * 100) / 100 : 0.65;

  const nonWarmup = steps.filter((s) => !s.isWarmupOrCooldown);
  const workSteps = nonWarmup.length > 0 ? nonWarmup : steps;

  let workDur = 0;
  let z2OrBelowSec = 0;
  let above90Sec = 0;
  let above105Sec = 0;
  let above135Sec = 0;
  let sprintEfforts = 0;

  let cpEnergy = 0;
  let wPrimeEnergy = 0;
  let sprintEnergy = 0;

  for (const s of workSteps) {
    const avgPct = (s.startPctCp + s.endPctCp) / 2;
    const peakPct = Math.max(s.startPctCp, s.endPctCp);
    const energy = s.durationSec * avgPct;

    workDur += s.durationSec;
    if (avgPct <= 0.78) z2OrBelowSec += s.durationSec;
    if (avgPct > 0.90) above90Sec += s.durationSec;
    if (avgPct > 1.05) above105Sec += s.durationSec;
    if (avgPct > 1.35 || peakPct > 1.35) {
      above135Sec += s.durationSec;
      sprintEfforts += 1;
    }

    if (avgPct > 1.30) {
      sprintEnergy += energy * 0.80;
      wPrimeEnergy += energy * 0.20;
    } else if (avgPct > 1.05) {
      wPrimeEnergy += energy * 0.70;
      cpEnergy += energy * 0.25;
      sprintEnergy += energy * 0.05;
    } else if (avgPct > 0.90) {
      cpEnergy += energy * 0.85;
      wPrimeEnergy += energy * 0.15;
    } else {
      cpEnergy += energy;
    }
  }

  let classifiedType: TrainingSessionType;
  const safeWorkDur = Math.max(1, workDur);
  const z2Share = z2OrBelowSec / safeWorkDur;
  const above90Share = above90Sec / safeWorkDur;
  const above105Share = above105Sec / safeWorkDur;
  const above135Share = above135Sec / safeWorkDur;

  if (sprintEfforts >= 3 || above135Share >= 0.04) {
    classifiedType = 'intervals_sprint';
  } else if (above105Share >= 0.12) {
    classifiedType = 'intervals_vo2';
  } else if (z2Share >= 0.75 && above90Share < 0.10 && sprintEfforts < 2) {
    classifiedType = 'z2_group';
  } else {
    classifiedType = 'intervals_threshold';
  }

  const totalEnergy = cpEnergy + wPrimeEnergy + sprintEnergy;
  let specificStatSplit: Partial<Record<StatKey, number>>;
  if (totalEnergy <= 0) {
    specificStatSplit = { criticalPower: 1 };
  } else {
    const entries: Array<[StatKey, number]> = [
      ['criticalPower', cpEnergy / totalEnergy],
      ['wPrimeJoules', wPrimeEnergy / totalEnergy],
      ['maxSprintPower', sprintEnergy / totalEnergy],
    ];
    const rounded: Array<[StatKey, number]> = entries
      .filter(([, frac]) => frac >= 0.02)
      .map(([k, frac]) => [k, Math.round(frac * 1000) / 1000]);

    if (rounded.length === 0) {
      specificStatSplit = { criticalPower: 1 };
    } else {
      const sum = rounded.reduce((acc, [, v]) => acc + v, 0);
      const diff = Math.round((1 - sum) * 1000) / 1000;
      // Add any tiny rounding remainder to the largest share so sum === 1.0 exactly
      let maxIdx = 0;
      for (let i = 1; i < rounded.length; i++) {
        if (rounded[i][1] > rounded[maxIdx][1]) maxIdx = i;
      }
      rounded[maxIdx] = [rounded[maxIdx][0], Math.round((rounded[maxIdx][1] + diff) * 1000) / 1000];
      specificStatSplit = {};
      for (const [k, v] of rounded) {
        specificStatSplit[k] = v;
      }
    }
  }

  return {
    estimatedIf,
    classifiedType,
    specificStatSplit,
  };
}

/**
 * Converts an Intervals.icu workout_doc JSON object (with optional text fallback)
 * into a flat, deterministic ParsedStructuredWorkout.
 */
export function parseIntervalsWorkoutDoc(
  input: ParseIntervalsWorkoutInput
): ParsedStructuredWorkout {
  const doc = (input.workoutDoc ?? null) as IntervalsWorkoutDocLike | null;
  const normFtpWatts =
    (typeof input.athleteFtpWatts === 'number' && input.athleteFtpWatts > 0
      ? input.athleteFtpWatts
      : undefined) ??
    (doc && typeof doc.ftp === 'number' && doc.ftp > 0 ? doc.ftp : undefined) ??
    (typeof input.referenceCpWatts === 'number' && input.referenceCpWatts > 0
      ? input.referenceCpWatts
      : 250);

  const drafts: RawFlatStepDraft[] = [];
  if (doc && Array.isArray(doc.steps) && doc.steps.length > 0) {
    flattenIntervalsSteps(doc.steps, normFtpWatts, false, false, drafts);
  } else if (input.description && input.description.trim().length > 0) {
    drafts.push(...parseIntervalsDescriptionFallback(input.description, normFtpWatts));
  } else if (doc && typeof doc.description === 'string' && doc.description.trim().length > 0) {
    drafts.push(...parseIntervalsDescriptionFallback(doc.description, normFtpWatts));
  }

  const steps = finalizeDraftSteps(drafts);
  const totalDurationSec = steps.reduce((sum, s) => sum + s.durationSec, 0);
  const classification = classifyStructuredWorkout(steps);

  return {
    source: input.source,
    ...(input.externalId ? { externalId: input.externalId } : {}),
    name: input.name.trim() || 'Intervals.icu Workout',
    ...(input.description ? { description: input.description } : {}),
    ...(input.scheduledDate ? { scheduledDate: input.scheduledDate } : {}),
    ...(input.folderName ? { folderName: input.folderName } : {}),
    totalDurationSec,
    estimatedIf: classification.estimatedIf,
    steps,
    classifiedType: classification.classifiedType,
    specificStatSplit: classification.specificStatSplit,
  };
}

function getXmlAttr(attrText: string, name: string): string | undefined {
  const regex = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = attrText.match(regex);
  return match ? (match[1] ?? match[2]) : undefined;
}

function getXmlTagText(xml: string, tagName: string): string | undefined {
  const regex = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)</${tagName}>`, 'i');
  const match = xml.match(regex);
  if (!match) return undefined;
  return match[1]
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .trim();
}

function parseZwoText(filename: string, rawText: string): ParsedStructuredWorkout {
  const fallbackName = filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Imported Workout';
  const name = getXmlTagText(rawText, 'name') || fallbackName;
  const description = getXmlTagText(rawText, 'description');

  const workoutBodyMatch = rawText.match(/<workout\b[^>]*>([\s\S]*?)<\/workout>/i);
  const body = workoutBodyMatch ? workoutBodyMatch[1] : rawText;

  const stepRegex =
    /<(Warmup|Cooldown|SteadyState|Ramp|FreeRide|IntervalsT)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/gi;

  const drafts: RawFlatStepDraft[] = [];
  let match: RegExpExecArray | null;
  while ((match = stepRegex.exec(body)) !== null) {
    if (drafts.length >= MAX_FLATTENED_WORKOUT_STEPS) break;
    const tag = match[1].toLowerCase();
    const attrs = match[2] || '';
    const inner = match[3] || '';
    const textEventMatch = inner.match(/<textevent\b([^>]*?)\/?>/i);
    const cueText = textEventMatch ? getXmlAttr(textEventMatch[1], 'message') : undefined;

    if (tag === 'intervalst') {
      const repeat = Math.max(1, Math.min(100, Math.round(Number(getXmlAttr(attrs, 'Repeat')) || 1)));
      const onDur = Number(getXmlAttr(attrs, 'OnDuration')) || 0;
      const offDur = Number(getXmlAttr(attrs, 'OffDuration')) || 0;
      const onPower = Number(getXmlAttr(attrs, 'OnPower')) || 1.0;
      const offPower = Number(getXmlAttr(attrs, 'OffPower')) || 0.55;
      const cadOn = Number(getXmlAttr(attrs, 'Cadence'));
      const cadOff = Number(getXmlAttr(attrs, 'CadenceResting'));

      for (let i = 0; i < repeat; i++) {
        if (onDur > 0 && drafts.length < MAX_FLATTENED_WORKOUT_STEPS) {
          drafts.push({
            durationSec: onDur,
            startPctCp: onPower,
            endPctCp: onPower,
            isRamp: false,
            explicitWarmup: false,
            explicitCooldown: false,
            cadenceTarget: Number.isFinite(cadOn) && cadOn > 0 ? Math.round(cadOn) : undefined,
            text: i === 0 ? cueText : undefined,
          });
        }
        if (offDur > 0 && drafts.length < MAX_FLATTENED_WORKOUT_STEPS) {
          drafts.push({
            durationSec: offDur,
            startPctCp: offPower,
            endPctCp: offPower,
            isRamp: false,
            explicitWarmup: false,
            explicitCooldown: false,
            cadenceTarget: Number.isFinite(cadOff) && cadOff > 0 ? Math.round(cadOff) : undefined,
          });
        }
      }
      continue;
    }

    const durationSec = Number(getXmlAttr(attrs, 'Duration')) || 0;
    if (durationSec <= 0) continue;
    const cadence = Number(getXmlAttr(attrs, 'Cadence'));
    const cadenceTarget = Number.isFinite(cadence) && cadence > 0 ? Math.round(cadence) : undefined;

    if (tag === 'warmup' || tag === 'cooldown' || tag === 'ramp') {
      const pLow = Number(getXmlAttr(attrs, 'PowerLow'));
      const pHigh = Number(getXmlAttr(attrs, 'PowerHigh'));
      const fallback = Number(getXmlAttr(attrs, 'Power')) || (tag === 'warmup' ? 0.55 : 0.50);
      const startPctCp = Number.isFinite(pLow) && pLow > 0 ? pLow : fallback;
      const endPctCp = Number.isFinite(pHigh) && pHigh > 0 ? pHigh : fallback;
      drafts.push({
        durationSec,
        startPctCp,
        endPctCp,
        isRamp: Math.abs(startPctCp - endPctCp) > 0.005 || tag === 'ramp',
        explicitWarmup: tag === 'warmup',
        explicitCooldown: tag === 'cooldown',
        cadenceTarget,
        text: cueText,
      });
    } else if (tag === 'freeride') {
      drafts.push({
        durationSec,
        startPctCp: 0.65,
        endPctCp: 0.65,
        isRamp: false,
        explicitWarmup: false,
        explicitCooldown: false,
        cadenceTarget,
        text: cueText || 'Free ride',
      });
    } else {
      const power = Number(getXmlAttr(attrs, 'Power')) || 0.70;
      drafts.push({
        durationSec,
        startPctCp: power,
        endPctCp: power,
        isRamp: false,
        explicitWarmup: false,
        explicitCooldown: false,
        cadenceTarget,
        text: cueText,
      });
    }
  }

  const steps = finalizeDraftSteps(drafts);
  const totalDurationSec = steps.reduce((sum, s) => sum + s.durationSec, 0);
  const classification = classifyStructuredWorkout(steps);

  return {
    source: 'file_import',
    name,
    ...(description ? { description } : {}),
    totalDurationSec,
    estimatedIf: classification.estimatedIf,
    steps,
    classifiedType: classification.classifiedType,
    specificStatSplit: classification.specificStatSplit,
  };
}

function parseMrcOrErgText(
  filename: string,
  rawText: string,
  referenceCpWatts: number
): ParsedStructuredWorkout {
  const lines = rawText.split(/\r?\n/);
  let section: 'none' | 'header' | 'data' = 'none';
  let fileMode: 'percent' | 'watts' = filename.toLowerCase().endsWith('.erg') ? 'watts' : 'percent';
  let ftp = Math.max(80, referenceCpWatts || 250);
  let name = filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Imported Workout';
  let description = '';
  const points: Array<{ timeMin: number; value: number }> = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const upper = line.toUpperCase();
    if (upper === '[COURSE HEADER]') {
      section = 'header';
      continue;
    }
    if (upper === '[END COURSE HEADER]') {
      section = 'none';
      continue;
    }
    if (upper === '[COURSE DATA]') {
      section = 'data';
      continue;
    }
    if (upper === '[END COURSE DATA]') {
      section = 'none';
      continue;
    }

    if (section === 'header') {
      if (upper.includes('MINUTES WATTS')) fileMode = 'watts';
      else if (upper.includes('MINUTES PERCENT')) fileMode = 'percent';
      else if (upper.startsWith('FTP')) {
        const m = line.match(/=\s*(\d+(?:\.\d+)?)/);
        if (m && Number(m[1]) > 0) ftp = Number(m[1]);
      } else if (upper.startsWith('FILE NAME')) {
        const m = line.match(/=\s*(.+)$/);
        if (m && m[1].trim()) name = m[1].trim();
      } else if (upper.startsWith('DESCRIPTION')) {
        const m = line.match(/=\s*(.+)$/);
        if (m && m[1].trim()) description = m[1].trim();
      }
      continue;
    }

    if (section === 'data') {
      const parts = line.split(/\s+/);
      if (parts.length >= 2) {
        const timeMin = Number(parts[0]);
        const value = Number(parts[1]);
        if (Number.isFinite(timeMin) && Number.isFinite(value)) {
          points.push({ timeMin, value });
        }
      }
    }
  }

  const drafts: RawFlatStepDraft[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const durationSec = Math.round((b.timeMin - a.timeMin) * 60);
    if (durationSec <= 0) continue;
    const startPctCp =
      fileMode === 'watts' ? clamp(a.value / ftp, 0.25, 3.0) : clamp(a.value / 100, 0.25, 3.0);
    const endPctCp =
      fileMode === 'watts' ? clamp(b.value / ftp, 0.25, 3.0) : clamp(b.value / 100, 0.25, 3.0);
    drafts.push({
      durationSec,
      startPctCp,
      endPctCp,
      isRamp: Math.abs(startPctCp - endPctCp) > 0.005,
      explicitWarmup: false,
      explicitCooldown: false,
    });
  }

  const steps = finalizeDraftSteps(drafts);
  const totalDurationSec = steps.reduce((sum, s) => sum + s.durationSec, 0);
  const classification = classifyStructuredWorkout(steps);

  return {
    source: 'file_import',
    name,
    ...(description ? { description } : {}),
    totalDurationSec,
    estimatedIf: classification.estimatedIf,
    steps,
    classifiedType: classification.classifiedType,
    specificStatSplit: classification.specificStatSplit,
  };
}

/**
 * Parses local exported workout files (.zwo, .mrc, .erg) without DOM dependencies.
 */
export function parseLocalWorkoutFile(
  filename: string,
  rawText: string,
  options?: { referenceCpWatts?: number }
): ParsedStructuredWorkout {
  const lower = filename.trim().toLowerCase();
  const refCp = options?.referenceCpWatts ?? 250;
  if (lower.endsWith('.zwo') || rawText.includes('<workout_file')) {
    return parseZwoText(filename, rawText);
  }
  return parseMrcOrErgText(filename, rawText, refCp);
}

/**
 * Deterministic sampler returning the active workout step, target watts, tolerance band,
 * next-step preview, and progress ratio at a given elapsed time.
 */
export function sampleStructuredWorkoutAtTime(
  workout: ParsedStructuredWorkout,
  elapsedSec: number,
  referenceCpWatts: number,
  intensityBiasPct: number = 100
): StructuredWorkoutSample {
  const safeCp = Math.max(80, Number.isFinite(referenceCpWatts) ? referenceCpWatts : 250);
  const clampedBias = clamp(
    Number.isFinite(intensityBiasPct) ? intensityBiasPct : 100,
    MIN_INTENSITY_BIAS_PCT,
    MAX_INTENSITY_BIAS_PCT
  );
  const biasScale = clampedBias / 100;
  const safeElapsed = Math.max(0, Number.isFinite(elapsedSec) ? elapsedSec : 0);

  if (workout.steps.length === 0 || workout.totalDurationSec <= 0) {
    const targetPctCp = round4(0.65 * biasScale);
    return {
      activeStep: null,
      nextStep: null,
      stepRemainingSec: 0,
      workoutRemainingSec: 0,
      targetPctCp,
      targetWatts: Math.round(safeCp * targetPctCp),
      bandMinPctCp: round4(Math.max(0.2, targetPctCp - 0.06)),
      bandMaxPctCp: round4(targetPctCp + 0.06),
      isWarmupOrCooldown: false,
      isComplete: true,
      progressRatio: 1,
    };
  }

  const isComplete = safeElapsed >= workout.totalDurationSec;
  if (isComplete) {
    const last = workout.steps[workout.steps.length - 1];
    const targetPctCp = round4(last.endPctCp * biasScale);
    const halfBand = Math.max(0.04, last.isRamp || targetPctCp > 1.3 ? 0.08 : 0.06);
    return {
      activeStep: last,
      nextStep: null,
      stepRemainingSec: 0,
      workoutRemainingSec: 0,
      targetPctCp,
      targetWatts: Math.round(safeCp * targetPctCp),
      bandMinPctCp: round4(Math.max(0.2, targetPctCp - halfBand)),
      bandMaxPctCp: round4(targetPctCp + halfBand),
      isWarmupOrCooldown: last.isWarmupOrCooldown,
      isComplete: true,
      progressRatio: 1,
    };
  }

  let activeIdx = 0;
  for (let i = 0; i < workout.steps.length; i++) {
    const s = workout.steps[i];
    if (safeElapsed >= s.startSec && safeElapsed < s.endSec) {
      activeIdx = i;
      break;
    }
  }

  const activeStep = workout.steps[activeIdx];
  const nextStep = activeIdx + 1 < workout.steps.length ? workout.steps[activeIdx + 1] : null;
  const stepElapsed = clamp(safeElapsed - activeStep.startSec, 0, activeStep.durationSec);
  const stepFrac = activeStep.durationSec > 0 ? stepElapsed / activeStep.durationSec : 0;

  const basePctCp = activeStep.isRamp
    ? activeStep.startPctCp + (activeStep.endPctCp - activeStep.startPctCp) * stepFrac
    : activeStep.startPctCp;

  const targetPctCp = round4(clamp(basePctCp * biasScale, 0.25, 3.0));
  const halfBand = Math.max(0.04, activeStep.isRamp || targetPctCp > 1.3 ? 0.08 : 0.06);

  return {
    activeStep,
    nextStep,
    stepRemainingSec: Math.max(0, activeStep.endSec - safeElapsed),
    workoutRemainingSec: Math.max(0, workout.totalDurationSec - safeElapsed),
    targetPctCp,
    targetWatts: Math.round(safeCp * targetPctCp),
    bandMinPctCp: round4(Math.max(0.2, targetPctCp - halfBand)),
    bandMaxPctCp: round4(targetPctCp + halfBand),
    isWarmupOrCooldown: activeStep.isWarmupOrCooldown,
    isComplete: false,
    progressRatio: clamp(safeElapsed / workout.totalDurationSec, 0, 1),
  };
}

/**
 * Distributes the 40% Specific XP pool across trained stats using specificStatSplit,
 * preserving the exact integer XP sum without rounding drift.
 */
export function distributeSpecificXpBySplit(
  specificXp: number,
  split: Partial<Record<StatKey, number>> | undefined,
  fallbackStat: StatKey
): Partial<Record<StatKey, number>> {
  const total = Math.max(0, Math.round(specificXp));
  if (total === 0) return {};

  const entries = Object.entries(split || {}).filter(
    ([, frac]) => typeof frac === 'number' && Number.isFinite(frac) && frac > 0
  ) as Array<[StatKey, number]>;

  if (entries.length === 0) {
    return { [fallbackStat]: total };
  }

  const fracSum = entries.reduce((sum, [, f]) => sum + f, 0);
  if (fracSum <= 0) {
    return { [fallbackStat]: total };
  }

  const out: Partial<Record<StatKey, number>> = {};
  let assigned = 0;
  let largestStat: StatKey = entries[0][0];
  let largestShare = -1;

  for (const [stat, rawFrac] of entries) {
    const share = rawFrac / fracSum;
    const pts = Math.floor(total * share);
    if (pts > 0) {
      out[stat] = pts;
      assigned += pts;
    }
    if (share > largestShare) {
      largestShare = share;
      largestStat = stat;
    }
  }

  const remainder = total - assigned;
  if (remainder > 0) {
    out[largestStat] = (out[largestStat] ?? 0) + remainder;
  }

  return out;
}
