export const DEFAULT_PLAYER_HEIGHT_CM = 178;
export const MIN_PLAYER_HEIGHT_CM = 145;
export const MAX_PLAYER_HEIGHT_CM = 210;

export const MIN_ESTIMATED_RIDER_HEIGHT_CM = 160;
export const MAX_ESTIMATED_RIDER_HEIGHT_CM = 200;

export const MIN_VALID_RIDER_HEIGHT_CM = 140;
export const MAX_VALID_RIDER_HEIGHT_CM = 220;

export function clampPlayerHeightCm(
  value: unknown,
  fallback: number = DEFAULT_PLAYER_HEIGHT_CM,
): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(
    MIN_PLAYER_HEIGHT_CM,
    Math.min(MAX_PLAYER_HEIGHT_CM, Math.round(num)),
  );
}

/**
 * Computes a realistic pro-cyclist fallback height (in cm) from weight (kg)
 * and rider specialty/archetype:
 * - climber / kom -> target BMI 19.6
 * - sprinter / classics / tt -> target BMI 22.6
 * - gc / puncheur / allrounder (and default) -> target BMI 20.9
 * Clamped to [160, 200] cm.
 */
export function estimateRiderHeightCm(
  weightKg: number,
  archetypeOrRole?: string,
): number {
  const safeWeightKg =
    typeof weightKg === 'number' && Number.isFinite(weightKg) && weightKg > 0
      ? weightKg
      : 68;

  const rawRole = (archetypeOrRole ?? '').trim().toLowerCase();
  const primaryRole = rawRole.split(/[\/,|]+/)[0]?.trim() ?? rawRole;

  let targetBmi = 20.9;
  if (
    primaryRole.includes('climber') ||
    primaryRole === 'kom' ||
    rawRole === 'climber' ||
    rawRole === 'kom'
  ) {
    targetBmi = 19.6;
  } else if (
    primaryRole.includes('sprinter') ||
    primaryRole.includes('classics') ||
    primaryRole === 'tt' ||
    primaryRole.includes('time-trial') ||
    primaryRole.includes('time trial') ||
    primaryRole.includes('rouleur')
  ) {
    targetBmi = 22.6;
  } else if (
    primaryRole.includes('gc') ||
    primaryRole.includes('puncheur') ||
    primaryRole.includes('allrounder') ||
    primaryRole.includes('all-rounder')
  ) {
    targetBmi = 20.9;
  } else if (rawRole.includes('climber') || rawRole.includes('kom')) {
    targetBmi = 19.6;
  } else if (
    rawRole.includes('sprinter') ||
    rawRole.includes('classics') ||
    rawRole.includes('time-trial') ||
    rawRole.includes('rouleur')
  ) {
    targetBmi = 22.6;
  }

  const estimatedCm = Math.round(Math.sqrt(safeWeightKg / targetBmi) * 100);
  return Math.max(
    MIN_ESTIMATED_RIDER_HEIGHT_CM,
    Math.min(MAX_ESTIMATED_RIDER_HEIGHT_CM, estimatedCm),
  );
}

export interface RiderHeightSource {
  heightCm?: number | null;
  weightKg?: number | null;
  weight?: number | null;
  phenotype?: string | null;
  archetype?: string | null;
  role?: string | null;
}

/**
 * Returns `rider.heightCm` if valid (140..220 cm), otherwise falls back
 * to `estimateRiderHeightCm(...)` using the rider's weight and specialty.
 */
export function getRiderHeightCm(
  rider: RiderHeightSource | null | undefined,
): number {
  const h = rider?.heightCm;
  if (
    typeof h === 'number' &&
    Number.isFinite(h) &&
    h >= MIN_VALID_RIDER_HEIGHT_CM &&
    h <= MAX_VALID_RIDER_HEIGHT_CM
  ) {
    return Math.round(h);
  }

  const weightKg =
    typeof rider?.weightKg === 'number' && Number.isFinite(rider.weightKg)
      ? rider.weightKg
      : typeof rider?.weight === 'number' && Number.isFinite(rider.weight)
        ? rider.weight
        : 68;

  const specialty =
    rider?.phenotype ?? rider?.archetype ?? rider?.role ?? undefined;

  return estimateRiderHeightCm(weightKg, specialty);
}

export const BASE_HEIGHT_CM = 178;
export const BASE_WEIGHT_KG = 67;
export const BASE_BMI = 21.15;

export interface RiderPhysiqueScales {
  heightCm: number;
  weightKg: number;
  bmi: number;
  heightScale: number;
  girthScale: number;
  headScale: number;
  frameHeightScale: number;
  frameReachScale: number;
  thighGirthScale: number;
  armGirthScale: number;
  shoeLengthScale: number;
}

function clampRange(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Precomputes per-rider 3D physique and road bike frame scaling multipliers
 * from `heightCm` and `weightKg` relative to the 178 cm / 67 kg baseline rider.
 * Supports zero-allocation in-place updates when `out` is provided.
 */
export function computeRiderPhysiqueScales(
  rider: RiderHeightSource | null | undefined,
  out?: RiderPhysiqueScales,
): RiderPhysiqueScales {
  const heightCm = getRiderHeightCm(rider);
  const rawWeightKg =
    typeof rider?.weightKg === 'number' && Number.isFinite(rider.weightKg) && rider.weightKg > 0
      ? rider.weightKg
      : typeof rider?.weight === 'number' && Number.isFinite(rider.weight) && rider.weight > 0
        ? rider.weight
        : BASE_WEIGHT_KG;
  const weightKg = clampRange(rawWeightKg, 40, 125);

  const heightM = heightCm / 100;
  const bmi = weightKg / (heightM * heightM);

  const heightScale = clampRange(heightCm / BASE_HEIGHT_CM, 0.88, 1.14);
  const girthScale = clampRange(Math.pow(bmi / BASE_BMI, 0.65), 0.84, 1.24);
  const headScale = 1 + (heightScale - 1) * 0.30;
  const frameHeightScale = 1 + (heightScale - 1) * 0.75;
  const frameReachScale = 1 + (heightScale - 1) * 0.55;
  const thighGirthScale = girthScale * 1.03;
  const armGirthScale = 1 + (girthScale - 1) * 0.75;
  const shoeLengthScale = 1 + (heightScale - 1) * 0.55;

  if (out) {
    out.heightCm = heightCm;
    out.weightKg = weightKg;
    out.bmi = bmi;
    out.heightScale = heightScale;
    out.girthScale = girthScale;
    out.headScale = headScale;
    out.frameHeightScale = frameHeightScale;
    out.frameReachScale = frameReachScale;
    out.thighGirthScale = thighGirthScale;
    out.armGirthScale = armGirthScale;
    out.shoeLengthScale = shoeLengthScale;
    return out;
  }

  return {
    heightCm,
    weightKg,
    bmi,
    heightScale,
    girthScale,
    headScale,
    frameHeightScale,
    frameReachScale,
    thighGirthScale,
    armGirthScale,
    shoeLengthScale,
  };
}

