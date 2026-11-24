import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateGearRatio,
  calculateGearScaleFactor,
  clampMaxChainringTeeth,
  clampMinCogTeeth,
  computeEffectiveGearCwMultiplier,
  resolveProVirtualGearing,
  buildDrivetrainScalingSummary,
} from './drivetrain.ts';
import { ALPINE_ROUTE, CLASSIC_ROUTE, ROUBAIX_ROUTE } from './track.ts';

test('Physical chainring (36-60T) and cog (9-14T) clamping and user ratio calculation', () => {
  assert.equal(clampMaxChainringTeeth(undefined), 50);
  assert.equal(clampMaxChainringTeeth(24), 36);
  assert.equal(clampMaxChainringTeeth(72), 60);
  assert.equal(clampMaxChainringTeeth(53), 53);

  assert.equal(clampMinCogTeeth(undefined), 11);
  assert.equal(clampMinCogTeeth(5), 9);
  assert.equal(clampMinCogTeeth(20), 14);
  assert.equal(clampMinCogTeeth(10), 10);

  const defaultRatio = calculateGearRatio(50, 11);
  assert.ok(Math.abs(defaultRatio - 50 / 11) < 1e-6);
});

test('Virtual Pro Gearing Matrix covers all rider archetype and course combinations', () => {
  // 1. Sprinter / Rouleur on Flat / Rolling / Cobbled Classics -> 56 / 10 (5.60)
  const sprinterRoubaix = resolveProVirtualGearing({ phenotype: 'Sprinter' }, ROUBAIX_ROUTE);
  assert.equal(sprinterRoubaix.chainring, 56);
  assert.equal(sprinterRoubaix.cog, 10);
  assert.ok(Math.abs(sprinterRoubaix.proMaxRatio - 5.6) < 1e-6);

  const rouleurRoubaix = resolveProVirtualGearing({ phenotype: 'Rouleur/Classics' }, ROUBAIX_ROUTE);
  assert.equal(rouleurRoubaix.chainring, 56);
  assert.equal(rouleurRoubaix.cog, 10);

  // 2. All-Rounder / Puncheur on Flat / Rolling / Classics -> 54 / 10 (5.40)
  const puncheurRoubaix = resolveProVirtualGearing({ phenotype: 'Puncheur/Classics' }, ROUBAIX_ROUTE);
  assert.equal(puncheurRoubaix.chainring, 54);
  assert.equal(puncheurRoubaix.cog, 10);
  assert.ok(Math.abs(puncheurRoubaix.proMaxRatio - 5.4) < 1e-6);

  // 3. All-Rounder / GC Contender on Hilly / Mountain -> 54 / 11 (4.91)
  const gcClassic = resolveProVirtualGearing({ phenotype: 'GC/Puncheur' }, CLASSIC_ROUTE);
  assert.equal(gcClassic.chainring, 54);
  assert.equal(gcClassic.cog, 11);
  assert.ok(Math.abs(gcClassic.proMaxRatio - 54 / 11) < 1e-6);

  const gcAlpine = resolveProVirtualGearing({ phenotype: 'GC/Climber' }, ALPINE_ROUTE);
  assert.equal(gcAlpine.chainring, 54);
  assert.equal(gcAlpine.cog, 11);

  // 4. Pure Climber on Mountain / Summit Finish -> 52 / 11 (4.73)
  const pureClimberAlpine = resolveProVirtualGearing({ phenotype: 'Climber' }, ALPINE_ROUTE);
  assert.equal(pureClimberAlpine.chainring, 52);
  assert.equal(pureClimberAlpine.cog, 11);
  assert.ok(Math.abs(pureClimberAlpine.proMaxRatio - 52 / 11) < 1e-6);

  // 5. Time Trialist / TT Bike (any course) -> 58 / 11 (5.27)
  const ttAlpine = resolveProVirtualGearing({ phenotype: 'Time Trialist' }, ALPINE_ROUTE);
  const ttRoubaix = resolveProVirtualGearing({ phenotype: 'Time Trialist/Rouleur' }, ROUBAIX_ROUTE);
  assert.equal(ttAlpine.chainring, 58);
  assert.equal(ttAlpine.cog, 11);
  assert.equal(ttRoubaix.chainring, 58);
  assert.equal(ttRoubaix.cog, 11);
});

test('gearScaleFactor matches prompt examples and clamps at >= 1.0', () => {
  // Default 50-11 riding as 54-11 pro -> 1.08 (+8%)
  const factor54_11 = calculateGearScaleFactor(54 / 11, 50, 11);
  assert.ok(Math.abs(factor54_11 - 1.08) < 1e-6);

  // Default 50-11 riding as 56-10 sprinter -> 1.232 (+23.2%)
  const factor56_10 = calculateGearScaleFactor(56 / 10, 50, 11);
  assert.ok(Math.abs(factor56_10 - 1.232) < 1e-6);

  // User already has bigger physical gear (56-10) than pro target (54-11) -> clamped to 1.0
  const clamped = calculateGearScaleFactor(54 / 11, 56, 10);
  assert.equal(clamped, 1.0);

  const summary = buildDrivetrainScalingSummary(
    { maxChainringTeeth: 50, minCogTeeth: 11 },
    { phenotype: 'GC/Puncheur' },
    CLASSIC_ROUTE
  );
  assert.equal(summary.proGearing.label, '54-11');
  assert.equal(summary.resistanceBonusPercent, 8);
  assert.equal(summary.hudText, 'Virtual Gearing: 54-11 (+8% trainer resistance)');
});

test('computeEffectiveGearCwMultiplier scales by gearScaleFactor^2 on flats/descents and blends out by 2% climb', () => {
  const scale = 1.232;
  const expectedFlatMult = Math.pow(scale, 2);

  // Flat (0%) and descent (-5%) receive full squared gearing aero scaling
  assert.ok(Math.abs(computeEffectiveGearCwMultiplier(scale, 0) - expectedFlatMult) < 1e-6);
  assert.ok(Math.abs(computeEffectiveGearCwMultiplier(scale, -0.05) - expectedFlatMult) < 1e-6);

  // +1% blends smoothly halfway
  const midBlend = computeEffectiveGearCwMultiplier(scale, 0.01);
  assert.ok(midBlend > 1.0 && midBlend < expectedFlatMult);
  assert.ok(Math.abs(midBlend - (1 + (expectedFlatMult - 1) * 0.5)) < 1e-6);

  // >= +2% positive climbs leave Cw untouched (1.0x)
  assert.equal(computeEffectiveGearCwMultiplier(scale, 0.02), 1.0);
  assert.equal(computeEffectiveGearCwMultiplier(scale, 0.09), 1.0);
});
