import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BASE_BMI,
  BASE_HEIGHT_CM,
  BASE_WEIGHT_KG,
  DEFAULT_PLAYER_HEIGHT_CM,
  MAX_PLAYER_HEIGHT_CM,
  MIN_PLAYER_HEIGHT_CM,
  clampPlayerHeightCm,
  computeRiderPhysiqueScales,
  estimateRiderHeightCm,
  getRiderHeightCm,
} from './riderPhysique.ts';
import {
  DEFAULT_USER_POWER_PROFILE,
  sanitizeUserPowerProfile,
} from './powerScaling.ts';
import { PRO_ROSTER } from './rosterData.ts';
import { WOMENS_PRO_ROSTER } from './womensRosterData.ts';
import { createRiderStateFromPro } from './roster.ts';

test('estimateRiderHeightCm computes specialty-aware BMI heights clamped to [160, 200]', () => {
  // Climber / KOM target BMI 19.6: 58 kg -> sqrt(58 / 19.6) * 100 = 172 cm
  assert.equal(estimateRiderHeightCm(58, 'Climber'), 172);
  assert.equal(estimateRiderHeightCm(58, 'GC/Climber'), 167); // GC primary -> 20.9 BMI
  assert.equal(estimateRiderHeightCm(58, 'kom'), 172);

  // Sprinter / Classics / TT target BMI 22.6: 75 kg -> sqrt(75 / 22.6) * 100 = 182 cm
  assert.equal(estimateRiderHeightCm(75, 'Sprinter'), 182);
  assert.equal(estimateRiderHeightCm(78, 'Classics/Sprinter'), 186);
  assert.equal(estimateRiderHeightCm(78, 'Time Trialist'), 186);

  // GC / Puncheur / All-Rounder target BMI 20.9: 66 kg -> sqrt(66 / 20.9) * 100 = 178 cm
  assert.equal(estimateRiderHeightCm(66, 'GC/Puncheur'), 178);
  assert.equal(estimateRiderHeightCm(66, 'All-Rounder'), 178);

  // Clamping to [160, 200]
  assert.equal(estimateRiderHeightCm(42, 'Climber'), 160);
  assert.equal(estimateRiderHeightCm(105, 'Climber'), 200);
});

test('getRiderHeightCm returns explicit valid heightCm (140..220) or falls back to estimateRiderHeightCm', () => {
  assert.equal(
    getRiderHeightCm({ heightCm: 176, weightKg: 66, phenotype: 'GC/Climber' }),
    176,
  );
  assert.equal(
    getRiderHeightCm({ weightKg: 66, phenotype: 'GC/Puncheur' }),
    estimateRiderHeightCm(66, 'GC/Puncheur'),
  );
  assert.equal(
    getRiderHeightCm({ heightCm: 99, weightKg: 66, phenotype: 'GC/Puncheur' }),
    estimateRiderHeightCm(66, 'GC/Puncheur'),
  );
  assert.equal(
    getRiderHeightCm({ heightCm: 260, weightKg: 75, phenotype: 'Sprinter' }),
    estimateRiderHeightCm(75, 'Sprinter'),
  );
});

test('Player profile heightCm defaults to 178 cm and clamps to [145, 210] cm', () => {
  assert.equal(DEFAULT_USER_POWER_PROFILE.heightCm, DEFAULT_PLAYER_HEIGHT_CM);
  assert.equal(DEFAULT_PLAYER_HEIGHT_CM, 178);

  const defaultProfile = sanitizeUserPowerProfile({});
  assert.equal(defaultProfile.heightCm, 178);

  const clampedLow = sanitizeUserPowerProfile({ heightCm: 120 });
  assert.equal(clampedLow.heightCm, MIN_PLAYER_HEIGHT_CM);
  assert.equal(clampedLow.heightCm, 145);

  const clampedHigh = sanitizeUserPowerProfile({ heightCm: 245 });
  assert.equal(clampedHigh.heightCm, MAX_PLAYER_HEIGHT_CM);
  assert.equal(clampedHigh.heightCm, 210);

  const customValid = sanitizeUserPowerProfile({ heightCm: 184 });
  assert.equal(customValid.heightCm, 184);
  assert.equal(clampPlayerHeightCm('172'), 172);
});

test('PRO_ROSTER and WOMENS_PRO_ROSTER have valid heightCm populated on every rider', () => {
  assert.ok(PRO_ROSTER.length > 100);
  for (const r of PRO_ROSTER) {
    assert.equal(typeof r.heightCm, 'number', `Missing heightCm on ${r.name}`);
    assert.ok(
      r.heightCm! >= 150 && r.heightCm! <= 215,
      `Out-of-range heightCm (${r.heightCm}) on ${r.name}`,
    );
  }

  assert.ok(WOMENS_PRO_ROSTER.length > 50);
  for (const r of WOMENS_PRO_ROSTER) {
    assert.equal(typeof r.heightCm, 'number', `Missing heightCm on ${r.name}`);
    assert.ok(
      r.heightCm! >= 150 && r.heightCm! <= 215,
      `Out-of-range heightCm (${r.heightCm}) on ${r.name}`,
    );
  }

  const sampleState = createRiderStateFromPro(PRO_ROSTER[0], true, 1);
  assert.equal(sampleState.heightCm, PRO_ROSTER[0].heightCm);
});

test('computeRiderPhysiqueScales computes proportional height, girth, head, and frame multipliers', () => {
  const base = computeRiderPhysiqueScales({
    heightCm: BASE_HEIGHT_CM,
    weightKg: BASE_WEIGHT_KG,
  });
  assert.equal(base.heightScale, 1.0);
  assert.equal(base.headScale, 1.0);
  assert.equal(base.frameHeightScale, 1.0);
  assert.equal(base.frameReachScale, 1.0);
  assert.equal(base.shoeLengthScale, 1.0);
  assert.ok(Math.abs(base.bmi - BASE_BMI) < 0.02);
  assert.ok(Math.abs(base.girthScale - 1.0) < 0.005);

  const climber = computeRiderPhysiqueScales({
    heightCm: 162,
    weightKg: 51,
    phenotype: 'Climber',
  });
  const rouleur = computeRiderPhysiqueScales({
    heightCm: 194,
    weightKg: 84,
    phenotype: 'Sprinter',
  });

  assert.ok(climber.heightScale < 0.92 && climber.heightScale >= 0.88);
  assert.ok(rouleur.heightScale > 1.08 && rouleur.heightScale <= 1.14);
  assert.ok(climber.girthScale < 0.96, `climber should be wiry (got ${climber.girthScale})`);
  assert.ok(rouleur.girthScale > 1.03, `rouleur should be broad (got ${rouleur.girthScale})`);
  assert.ok(rouleur.frameHeightScale > climber.frameHeightScale + 0.12);
  assert.ok(rouleur.frameReachScale > climber.frameReachScale + 0.08);

  // Verify sub-linear head scaling (1 + (heightScale - 1) * 0.30)
  assert.ok(Math.abs(rouleur.headScale - (1 + (rouleur.heightScale - 1) * 0.30)) < 1e-9);
  assert.ok(Math.abs(climber.headScale - (1 + (climber.heightScale - 1) * 0.30)) < 1e-9);

  // Verify zero-allocation in-place mutation
  const reused = computeRiderPhysiqueScales({ heightCm: 185, weightKg: 76 }, base);
  assert.equal(reused, base);
  assert.equal(base.heightCm, 185);
  assert.equal(base.weightKg, 76);
});

