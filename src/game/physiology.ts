/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { DifficultyLevel } from './types.ts';

/**
 * Resolves the physiological drain multiplier for AI riders based on difficulty level:
 * - Easy: 1.10 (+10% faster AI drain)
 * - Normal: 1.00 (equal drain for AI and player)
 * - Hard: 0.90 (-10% slower AI drain)
 * - Expert: 0.80 (-20% slower AI drain)
 */
export function getDifficultyAiDrainMultiplier(difficulty?: DifficultyLevel): number {
  if (difficulty === 'easy') return 1.10;
  if (difficulty === 'hard') return 0.90;
  if (difficulty === 'expert') return 0.80;
  return 1.0;
}

/**
 * Calculates recovery time constant tau (in seconds) for Skiba's W' reconstitution model.
 * The further below CP the rider is pedaling, the smaller tau is (faster recovery).
 */
/**
 * Calculates recovery time constant tau (in seconds) for Skiba's W' reconstitution model.
 * Reconstitutes significantly faster at lower watt usage (e.g. Zone 1 recovery or coasting in draft).
 */
export function calculateWPrimeTau(criticalPower: number, currentPower: number): number {
  const dcp = Math.max(0, criticalPower - currentPower);
  const recoveryRatio = Math.min(1.0, dcp / criticalPower); // 0 at CP, ~1 at 0W
  // Base exponential recovery curve modulated by recovery depth for rapid draft/coasting recharge
  const baseTau = 546 * Math.exp(-0.012 * dcp) + 200;
  const tau = baseTau * (1.0 - recoveryRatio * 0.55);
  return Math.max(75, Math.min(800, tau));
}

/**
 * Updates W' balance based on instantaneous power vs Critical Power.
 * - Depletes above CP (scaled by difficulty drainMultiplier for AI riders).
 * - Flat plateau (zero recharge) between 97% and 100% of CP.
 * - Reconstitutes below 97% of CP, scaled linearly by glycogen percentage.
 * Returns new W' balance in Joules, clamped between 0 and wPrimeMax.
 */
export function updateWPrimeBalance(params: {
  currentWPrime: number;
  wPrimeMax: number;
  criticalPower: number;
  powerWatts: number;
  dtSeconds: number;
  glycogenPercent?: number; // 0 - 100%
  drainMultiplier?: number; // 1.0 for standard, 0.75 for 25% slower, 0.50 for 50% slower
}): { newWPrime: number; deltaJoules: number; isDepleted: boolean } {
  const {
    currentWPrime,
    wPrimeMax,
    criticalPower,
    powerWatts,
    dtSeconds,
    glycogenPercent = 100,
    drainMultiplier = 1.0,
  } = params;

  let nextWPrime = currentWPrime;
  let delta = 0;

  if (powerWatts > criticalPower) {
    // Depletion: Joules burned above CP scaled by difficulty drain multiplier
    const excessWatts = (powerWatts - criticalPower) * Math.max(0.05, drainMultiplier);
    delta = -excessWatts * dtSeconds;
    nextWPrime = Math.max(0, currentWPrime + delta);
  } else if (powerWatts < criticalPower * 0.97) {
    // Reconstitution: recovery towards wPrimeMax only below 97% of CP
    const tau = calculateWPrimeTau(criticalPower, powerWatts);
    const deficit = wPrimeMax - currentWPrime;
    if (deficit > 0) {
      // Linear scaling matching glycogen percent (full recharge at 100%, slower as glycogen drains)
      const glycogenFactor = Math.max(0.05, Math.min(1.0, glycogenPercent / 100.0));
      delta = (deficit / tau) * dtSeconds * glycogenFactor;
      nextWPrime = Math.min(wPrimeMax, currentWPrime + delta);
    }
  } else {
    // Between 97% of CP and 100% of CP: sweetspot threshold plateau with zero reconstitution
    delta = 0;
  }

  return {
    newWPrime: nextWPrime,
    deltaJoules: delta,
    isDepleted: nextWPrime <= 0,
  };
}

export const BOT_ERG_AI_PACER_W_PRIME_FLOOR_RATIO = 0.35;

export function isBotErgAiPacer(rider: {
  isPlayer?: boolean;
  botErgRacePackMode?: boolean;
}): boolean {
  return Boolean(!rider.isPlayer && rider.botErgRacePackMode);
}

/**
 * Applies the Bot ERG "Training Pacer" safety floor strictly to AI teammates:
 * clamps W' >= 35% of wPrimeMax and suppresses bonk depletion so pacers never blow up
 * during threshold/over-under/VO2 intervals. Player physiology is passed through untouched.
 */
export function resolveBotErgAiPacerWPrime(params: {
  isPlayer: boolean;
  botErgRacePackMode?: boolean;
  wPrimeMax: number;
  nextWPrime: number;
  isDepleted: boolean;
}): { wPrimeBal: number; isDepleted: boolean; suppressBonk: boolean } {
  const suppressBonk = isBotErgAiPacer(params);
  if (!suppressBonk) {
    return {
      wPrimeBal: params.nextWPrime,
      isDepleted: params.isDepleted,
      suppressBonk: false,
    };
  }
  const minWPrime = Math.max(0, params.wPrimeMax) * BOT_ERG_AI_PACER_W_PRIME_FLOOR_RATIO;
  return {
    wPrimeBal: Math.max(minWPrime, params.nextWPrime),
    isDepleted: false,
    suppressBonk: true,
  };
}

/**
 * Gross metabolic human efficiency (typically 21-24% for trained cyclists)
 */
export const GROSS_METABOLIC_EFFICIENCY = 0.22;

/**
 * Calculates energetic expenditure in kilojoules and updates glycogen reserves.
 * Each rider starts with ~350g-400g glycogen (~1400-1600 kcal).
 */
export function updateMetabolism(params: {
  powerWatts: number;
  dtSeconds: number;
  currentGlycogenPercent: number; // 0 - 100
  weightKg: number;
  glycogenMultiplier?: number;    // Phenotype bonus modifier (e.g. 1.25 for +25%, 0.85 for -15%)
  drainMultiplier?: number;       // Difficulty drain modifier (e.g. 0.75 for normal, 0.50 for hard)
}): { nextGlycogenPercent: number; caloriesBurnedKcal: number } {
  const {
    powerWatts,
    dtSeconds,
    currentGlycogenPercent,
    weightKg,
    glycogenMultiplier = 1.0,
    drainMultiplier = 1.0,
  } = params;

  // Mechanical work in kJ: Work = (Watts * dt) / 1000
  const mechanicalKj = (powerWatts * dtSeconds) / 1000;
  // Total metabolic energy burned: Mechanical kJ / efficiency
  const metabolicKj = mechanicalKj / GROSS_METABOLIC_EFFICIENCY;
  // 1 kcal = 4.184 kJ
  const kcalBurned = metabolicKj / 4.184;

  // Total glycogen pool ~ 22 kcal per kg body mass, scaled by phenotype bonus
  const totalGlycogenKcal = weightKg * 22 * Math.max(0.4, glycogenMultiplier);
  // Higher intensity burns a higher fraction of carbohydrates vs fats
  // At > 80% CP, almost 90-100% of fuel is carbohydrate
  const carbRatio = Math.min(1.0, 0.45 + (powerWatts / 300) * 0.45);
  const glycogenKcalBurned = kcalBurned * carbRatio;

  // Depletion rate scaled by difficulty drain multiplier (AI burns slower on Normal/Hard)
  const percentDrop = ((glycogenKcalBurned / totalGlycogenKcal) * 100) * Math.max(0.05, drainMultiplier);
  const nextGlycogen = Math.max(0, currentGlycogenPercent - percentDrop);

  return {
    nextGlycogenPercent: nextGlycogen,
    caloriesBurnedKcal: kcalBurned,
  };
}

/**
 * Estimated heart rate based on power output, Critical Power, and W' depletion
 */
export function estimateHeartRate(params: {
  powerWatts: number;
  criticalPower: number;
  wPrimePercent: number; // 0 - 100
  currentHr: number;
  dtSeconds: number;
}): number {
  const { powerWatts, criticalPower, wPrimePercent, currentHr, dtSeconds } = params;

  // Resting HR ~50, Threshold HR ~170, Max HR ~195
  const restHr = 55;
  const thresholdHr = 172;
  const maxHr = 196;

  // Target steady-state HR
  let targetHr = restHr;
  if (powerWatts <= 0) {
    targetHr = restHr + 15;
  } else if (powerWatts <= criticalPower) {
    // Linear scale from rest to threshold
    const fraction = powerWatts / criticalPower;
    targetHr = restHr + fraction * (thresholdHr - restHr);
  } else {
    // Above CP: rapid rise toward max HR + cardiac drift
    const overFraction = (powerWatts - criticalPower) / (criticalPower * 0.5);
    targetHr = thresholdHr + Math.min(1.0, overFraction) * (maxHr - thresholdHr);
  }

  // Cardiac drift / stress from depleted W'
  if (wPrimePercent < 50) {
    targetHr += ((50 - wPrimePercent) / 50) * 10;
  }
  targetHr = Math.min(maxHr, targetHr);

  // Heart rate lags behind power changes (lag response constant ~12 seconds)
  const lagTau = 12.0;
  const hrDelta = ((targetHr - currentHr) / lagTau) * dtSeconds;
  return Math.round(currentHr + hrDelta);
}
