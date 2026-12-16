/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculatePhenotypeBonuses,
  calculateSprintPower,
  calculateCompoundScore,
  calculateRiderRating,
  createRiderStateFromPro,
  createPeloton,
  createConfiguredPeloton,
  getProRiderSprintPower,
  resolveRiderCda,
  resolveRiderWPrimeJoules,
  selectRivalsForPlayer,
  extractPhenotypeTokens,
  sharesPhenotypeWith,
  searchProRiders,
  hasPhenotype,
  getWorldTourTeamSummaries,
  getTeamPalette,
  computeColorDeltaE,
  computeKitDistance,
  OFFICIAL_PHENOTYPES,
} from './roster.ts';
import { PRO_ROSTER, PHENOTYPE_RULES, TEAM_COLOR_PALETTES } from './rosterData.ts';
import { updateMetabolism } from './physiology.ts';
import { updateAiRiderDecisions } from './ai.ts';

test('Phenotype Rules: Strictly 6 official phenotypes with zero physiological/aero/rating bonuses', () => {
  const expectedPhenotypes = [
    'sprinter',
    'puncheur',
    'rouleur',
    'all-rounder',
    'domestique',
    'climber',
  ];

  assert.equal(Object.keys(PHENOTYPE_RULES).length, 6);
  assert.deepEqual(
    [...OFFICIAL_PHENOTYPES],
    ['Sprinter', 'Puncheur', 'Rouleur', 'All-Rounder', 'Domestique', 'Climber']
  );

  for (const id of expectedPhenotypes) {
    const rule = PHENOTYPE_RULES[id];
    assert.ok(rule, `Missing phenotype rule: ${id}`);
    assert.equal(rule.glycogenBonus, 0);
    assert.equal(rule.sprintBonus, 0);
    assert.equal(rule.wPrimeBonus, 0);
    assert.equal(rule.cdaReduction, 0);
    assert.equal(rule.ratingBonus, 0);
  }
});

test('Zero Phenotype Bonuses: calculatePhenotypeBonuses returns neutral multipliers and riders use hardcoded base stats', () => {
  for (const pheno of OFFICIAL_PHENOTYPES) {
    const evalRes = calculatePhenotypeBonuses(pheno);
    assert.equal(evalRes.glycogenMultiplier, 1.0);
    assert.equal(evalRes.glycogenBonusPercent, 0);
    assert.equal(evalRes.sprintBonusPercent, 0);
    assert.equal(evalRes.wPrimeBonusPercent, 0);
    assert.equal(evalRes.wPrimeMax, 20000);
    assert.equal(evalRes.cdaReductionPercent, 0);
    assert.equal(evalRes.cdaMultiplier, 1.0);
    assert.equal(evalRes.ratingBonus, 0);
    assert.ok(evalRes.tendencies.length > 0, `${pheno} should keep AI tactical tendency`);
  }

  // Raw CP fallback uses neutral 2.5x CP regardless of phenotype, while rider objects use hardcoded maxSprintPower
  assert.equal(calculateSprintPower(350, 'Climber'), 875);
  assert.equal(calculateSprintPower(350, 'Sprinter'), 875);
  assert.equal(
    getProRiderSprintPower({ criticalPower: 434, maxSprintPower: 1194, phenotype: 'All-Rounder' }),
    1194
  );
  assert.equal(
    calculateSprintPower({ criticalPower: 406, maxSprintPower: 1092, phenotype: 'All-Rounder' }),
    1092
  );
});

test('PRO_ROSTER hardcoded base stats: single phenotypes, height, W\', maxSprintPower, and custom CdA (Remco, Tadej, MVDP, Milan, Ganna)', () => {
  const byId = new Map(PRO_ROSTER.map((r) => [r.id, r]));
  const officialSet = new Set<string>(OFFICIAL_PHENOTYPES);

  for (const pro of PRO_ROSTER) {
    assert.ok(
      officialSet.has(pro.phenotype),
      `Rider ${pro.name} has invalid or multi-tag phenotype "${pro.phenotype}"`
    );
    assert.ok(
      typeof pro.heightCm === 'number' && pro.heightCm >= 155 && pro.heightCm <= 210,
      `Missing valid heightCm for ${pro.name}`
    );
    assert.ok(
      typeof pro.wPrimeJoules === 'number' && pro.wPrimeJoules >= 14000 && pro.wPrimeJoules <= 40000,
      `Missing valid wPrimeJoules for ${pro.name}`
    );
    assert.ok(
      typeof pro.maxSprintPower === 'number' && pro.maxSprintPower > pro.criticalPower,
      `Missing valid maxSprintPower for ${pro.name}`
    );
    assert.ok(
      typeof pro.cda === 'number' && pro.cda >= 0.22 && pro.cda <= 0.36,
      `Missing valid cda for ${pro.name}`
    );
  }

  const pogacar = byId.get('pro-tadej-poga-ar')!;
  assert.equal(pogacar.phenotype, 'All-Rounder');
  assert.equal(pogacar.criticalPower, 434);
  assert.equal(pogacar.weightKg, 65);
  assert.equal(pogacar.heightCm, 176);
  assert.equal(pogacar.wPrimeJoules, 22500);
  assert.equal(pogacar.maxSprintPower, 1194);
  assert.equal(pogacar.cda, 0.267);

  const remco = byId.get('pro-remco-evenepoel')!;
  assert.equal(remco.phenotype, 'All-Rounder');
  assert.equal(remco.criticalPower, 406);
  assert.equal(remco.weightKg, 61);
  assert.equal(remco.heightCm, 171);
  assert.equal(remco.wPrimeJoules, 21000);
  assert.equal(remco.maxSprintPower, 1092);
  assert.equal(remco.cda, 0.257);

  const mvdp = byId.get('pro-mathieu-van-der-poel')!;
  assert.equal(mvdp.phenotype, 'Puncheur');
  assert.equal(mvdp.criticalPower, 460);
  assert.equal(mvdp.wPrimeJoules, 28000);
  assert.equal(mvdp.maxSprintPower, 1575);
  assert.equal(mvdp.cda, 0.293);

  const milan = byId.get('pro-jonathan-milan')!;
  assert.equal(milan.phenotype, 'Sprinter');
  assert.equal(milan.maxSprintPower, 1900);
  assert.equal(milan.wPrimeJoules, 32250);

  const ganna = byId.get('pro-filippo-ganna')!;
  assert.equal(ganna.phenotype, 'Rouleur');
  assert.equal(ganna.criticalPower, 480);
  assert.equal(ganna.cda, 0.3);

  // createRiderStateFromPro maps base stats verbatim with zero phenotype modifiers
  const remcoState = createRiderStateFromPro(remco, false, 11, 0, false);
  assert.equal(remcoState.cdaBase, 0.257);
  assert.equal(remcoState.wPrimeMax, 21000);
  assert.equal(remcoState.maxSprintPower, 1092);
  assert.equal(remcoState.glycogenMultiplier, 1.0);
  assert.equal(remcoState.cdaReductionPercent, 0);
  assert.equal(remcoState.ratingBonus, 0);
});

test('createPeloton creates exactly 20 riders with 1 player and 19 unique AI opponents', () => {
  const peloton = createPeloton('pro-tadej-pogacar');

  // Verify total count
  assert.equal(peloton.length, 20);

  // Verify player rider
  const player = peloton.find((r) => r.isPlayer);
  assert.ok(player, 'Player rider must exist');
  assert.equal(player.id, 'player');
  assert.equal(player.bib, 11);
  assert.ok(player.name.includes('Pogačar'));
  assert.equal(player.team, 'UAE Team Emirates - XRG');

  // Verify 19 unique AI opponents
  const aiRiders = peloton.filter((r) => !r.isPlayer);
  assert.equal(aiRiders.length, 19);

  const uniqueBibs = new Set(peloton.map((r) => r.bib));
  assert.equal(uniqueBibs.size, 20, 'All 20 riders must have distinct UCI bib numbers');
  for (const r of peloton) {
    assert.ok(r.bib >= 11 && r.bib % 10 !== 0, `Rider ${r.name} must have valid UCI bib (${r.bib})`);
  }

  const uniqueNames = new Set(peloton.map((r) => r.name));
  assert.equal(uniqueNames.size, 20, 'All 20 riders must be unique competitors');

  // Check that opponents have authentic jersey colors and attributes
  for (const ai of aiRiders) {
    assert.ok(ai.criticalPower > 250 && ai.criticalPower < 500, 'Realistic CP');
    assert.ok(ai.weightKg > 50 && ai.weightKg < 90, 'Realistic weight');
    assert.ok(ai.jerseyColor && ai.jerseyColor.startsWith('#'), 'Valid hex jersey color');
    assert.ok(ai.maxSprintPower > ai.criticalPower, 'Sprint power exceeds CP');
  }
});

test('searchProRiders correctly filters by text and phenotype category', () => {
  // Search by name
  const pogacars = searchProRiders('Pogačar');
  assert.ok(pogacars.length >= 1);
  assert.equal(pogacars[0].nationality, 'SLO');

  // Search by team
  const visma = searchProRiders('Visma');
  assert.ok(visma.length > 5);

  // Filter by category: Sprinter
  const sprinters = searchProRiders('', 'sprinter');
  assert.ok(sprinters.length > 20);
  for (const s of sprinters) {
    assert.ok(s.phenotype.toLowerCase().includes('sprinter'));
  }
});

test('Glycogen multiplier scales depletion rate in updateMetabolism', () => {
  // 300W for 60s
  const standard = updateMetabolism({
    powerWatts: 300,
    dtSeconds: 60,
    currentGlycogenPercent: 100,
    weightKg: 70,
    glycogenMultiplier: 1.0,
  });

  const boosted = updateMetabolism({
    powerWatts: 300,
    dtSeconds: 60,
    currentGlycogenPercent: 100,
    weightKg: 70,
    glycogenMultiplier: 1.25, // +25% tank (e.g. Rouleur or Classics)
  });

  // Rider with larger tank drops fewer percentage points
  const dropStandard = 100 - standard.nextGlycogenPercent;
  const dropBoosted = 100 - boosted.nextGlycogenPercent;

  assert.ok(
    dropBoosted < dropStandard,
    `Boosted drop (${dropBoosted}%) should be less than standard (${dropStandard}%)`
  );
  assert.ok(
    Math.abs(dropBoosted - dropStandard / 1.25) < 0.05,
    'Drop scales inversely with glycogenMultiplier'
  );
});

test('Rouleur phenotype keeps pulling even when harmony drops low (< 25)', () => {
  const peloton = createPeloton();
  const rouleurDef = PRO_ROSTER.find((r) => hasPhenotype(r, 'rouleur'))!;
  assert.ok(rouleurDef, 'PRO_ROSTER must include at least one Rouleur');
  const rouleurRider =
    peloton.find((r) => hasPhenotype(r, 'rouleur') && !r.isPlayer) ||
    createRiderStateFromPro(rouleurDef, false, 99, 500);
  if (!peloton.includes(rouleurRider)) {
    peloton.push(rouleurRider);
  }
  rouleurRider.harmony = 20; // Critical harmony strain
  rouleurRider.wPrimeBal = rouleurRider.wPrimeMax; // Fresh W'

  const dummyGroup = {
    id: 'g1',
    name: 'Peloton',
    riderIds: peloton.map((r) => r.id),
    leaderId: peloton[0].id,
    avgSpeed: 10,
    leadDistance: 1000,
    gapToNextAheadMeters: 0,
    gapToNextAheadSeconds: 0,
    harmony: 20,
  };

  const decision = updateAiRiderDecisions(rouleurRider, peloton, [dummyGroup], 0.1);
  // Rouleurs have a high tendency to pull even when unhappy
  assert.equal(decision.role, 'pull');
});

test('getRiderLastName correctly extracts standard and compound cycling surnames', async () => {
  const { getRiderLastName } = await import('./riderNames.ts');

  assert.equal(getRiderLastName('Tadej Pogačar'), 'Pogačar');
  assert.equal(getRiderLastName('Jonas Vingegaard'), 'Vingegaard');
  assert.equal(getRiderLastName('Wout van Aert'), 'van Aert');
  assert.equal(getRiderLastName('Mathieu van der Poel'), 'van der Poel');
  assert.equal(getRiderLastName('Ilan Van Wilder'), 'Van Wilder');
  assert.equal(getRiderLastName('Timo de Jong'), 'de Jong');
  assert.equal(getRiderLastName('Aurélien Paret-Peintre'), 'Paret-Peintre');
  assert.equal(getRiderLastName('Remco Evenepoel'), 'Evenepoel');
  assert.equal(getRiderLastName('Kevin Vermaerke'), 'Vermaerke');
});

test('Power Zone percentages reflect exact CP scale with Z4 spot on CP', () => {
  const cp = 400;
  const z1 = Math.round(cp * 0.55);
  const z2 = Math.round(cp * 0.75);
  const z3 = Math.round(cp * 0.90);
  const z4 = Math.round(cp * 1.00);
  const z5 = Math.round(cp * 1.20);

  assert.equal(z1, 220, 'Z1 is 55% of CP');
  assert.equal(z2, 300, 'Z2 is 75% of CP');
  assert.equal(z3, 360, 'Z3 is 90% of CP');
  assert.equal(z4, 400, 'Z4 is spot on CP (100%)');
  assert.equal(z5, 480, 'Z5 is 120% of CP');
});

test('5-Minute Compound Score & Rider Rating: Uses (compound / 42) + (0.285 - cda) * 100 for Mens and /32 for Womens', () => {
  // 75kg, CP 300W, W' 21000J, CdA 0.285 (neutral aero bonus = 0):
  // 5-min power = 300 + (21000 / 300) = 370W
  // Compound = 370^2 / 75 = 1825.3
  // Men's rating = 1825.333 / 42 + 0 = 43.5
  const mensNeutral = calculateCompoundScore(300, 21000, 75, 'mens', 0.285);
  assert.equal(mensNeutral.fiveMinutePower, 370);
  assert.equal(mensNeutral.compoundScore, 1825.3);
  assert.equal(mensNeutral.rating, 43.5);

  // Women's divisor (/ 32) on same physiological stats -> 1825.333 / 32 = 57.0
  const womensNeutral = calculateCompoundScore(300, 21000, 75, 'womens', 0.285);
  assert.equal(womensNeutral.rating, 57.0);

  // Tadej Pogačar (65kg, 434W CP, 22500J W', 0.267 CdA):
  // 5m = 509.0W, Compound = 3985.9, Rating = (3985.86/42) + (0.285 - 0.267)*100 = 94.9 + 1.8 = 96.7
  const pogacar = PRO_ROSTER.find((r) => r.name.includes('Pogačar'))!;
  const pogacarRating = calculateRiderRating(pogacar, 'mens');
  assert.equal(pogacarRating.fiveMinutePower, 509);
  assert.equal(pogacarRating.compoundScore, 3985.9);
  assert.equal(pogacarRating.aeroBonus, 1.8);
  assert.equal(pogacarRating.ratingBonus, 0);
  assert.equal(pogacarRating.rating, 96.7);

  // Remco Evenepoel (61kg, 406W CP, 21000J W', 0.257 CdA):
  // 5m = 476.0W, Compound = 3714.4, Rating = (3714.36/42) + (0.285 - 0.257)*100 = 88.4 + 2.8 = 91.2
  const remco = PRO_ROSTER.find((r) => r.name.includes('Evenepoel'))!;
  const remcoRating = calculateRiderRating(remco, 'mens');
  assert.equal(remcoRating.fiveMinutePower, 476);
  assert.equal(remcoRating.compoundScore, 3714.4);
  assert.equal(remcoRating.aeroBonus, 2.8);
  assert.equal(remcoRating.rating, 91.2);
});

test('createPeloton selects 10 close-ability rivals and 9 wildcards in competitive peloton', () => {
  const peloton = createPeloton('pro-tadej-pogacar');

  // Exactly 20 riders
  assert.equal(peloton.length, 20);

  // Player wears Team 1 leader bib 11
  const player = peloton[0];
  assert.equal(player.bib, 11);
  assert.equal(player.isPlayer, true);
  assert.ok(player.rating && player.rating > 90);

  // Slots 1..10 are the 10 matched rivals with valid UCI team-prefix bibs
  const rivals = peloton.slice(1, 11);
  assert.equal(rivals.length, 10);
  for (const rival of rivals) {
    assert.equal(rival.isRival, true, 'Rival must have isRival=true');
    assert.ok(rival.bib >= 12 && rival.bib % 10 !== 0);
  }

  // Slots 11..19 are the 9 wildcards with valid UCI team-prefix bibs
  const wildcards = peloton.slice(11, 20);
  assert.equal(wildcards.length, 9);
  for (const wildcard of wildcards) {
    assert.equal(wildcard.isRival, false, 'Wildcard must have isRival=false');
    assert.ok(wildcard.bib >= 12 && wildcard.bib % 10 !== 0);
  }

  // All 20 riders have unique IDs and distinct names
  const allIds = new Set(peloton.map((r) => r.id));
  const allNames = new Set(peloton.map((r) => r.name));
  assert.equal(allIds.size, 20);
  assert.equal(allNames.size, 20);
});

test('Phenotype matching: extractPhenotypeTokens and sharesPhenotypeWith work accurately', () => {
  assert.deepEqual(extractPhenotypeTokens('GC / Puncheur / Time Trialist'), ['gc', 'puncheur', 'time trialist']);
  assert.deepEqual(extractPhenotypeTokens('Climber, Breakaway'), ['climber', 'breakaway']);

  assert.equal(sharesPhenotypeWith('GC / Puncheur', 'Puncheur / Classics'), true);
  assert.equal(sharesPhenotypeWith('GC / Climber', 'Sprinter / Track'), false);
  assert.equal(sharesPhenotypeWith('Rouleur', 'Rouleur'), true);
});

test('createConfiguredPeloton: Grand Tour Stage selects top-rated racers for requested size', () => {
  const peloton = createConfiguredPeloton({
    playerRiderId: 'pro-tadej-pogacar',
    pelotonSize: 25,
    makeup: 'grand-tour',
  });

  assert.equal(peloton.length, 25);
  assert.equal(peloton[0].isPlayer, true);
  assert.equal(peloton[0].bib, 11);

  // In grand-tour mode, opponents are strictly sorted descending by rating
  const opponents = peloton.slice(1);
  assert.equal(opponents.length, 24);

  // Top 10 are rivals
  for (let i = 0; i < 10; i++) {
    assert.equal(opponents[i].isRival, true, `Top opponent ${i} must be a rival in grand-tour`);
  }
  // The rest are regular pack competitors
  for (let i = 10; i < opponents.length; i++) {
    assert.equal(opponents[i].isRival, false, `Opponent ${i} should be a non-rival pack member`);
  }

  // Verify descending rating order among opponents
  for (let i = 0; i < opponents.length - 1; i++) {
    assert.ok(
      (opponents[i].rating ?? 0) >= (opponents[i + 1].rating ?? 0) - 0.01,
      `Opponent ${i} rating (${opponents[i].rating}) should be >= opponent ${i + 1} (${opponents[i + 1].rating})`
    );
  }
});

test('createConfiguredPeloton: Rivals Race selects close-rated rivals and supporting riders rated <= player', () => {
  // Test mid-tier rider: Florian Stork (~74.8 Climber/Breakaway)
  const midRider = PRO_ROSTER.find((r) => r.name.includes('Stork'))!;
  assert.ok(midRider);
  const dockxRating = calculateRiderRating(midRider).rating;

  const pelotonMid = createConfiguredPeloton({
    playerRiderId: midRider.id,
    pelotonSize: 25,
    makeup: 'rivals',
  });

  assert.equal(pelotonMid.length, 25);
  const playerMid = pelotonMid[0];
  assert.equal(playerMid.isPlayer, true);

  // 10 Rivals for mid-tier player: all share phenotype and are within +/- 4.0 points (in fact <= 1.0 points)
  const rivalsMid = pelotonMid.slice(1, 11);
  assert.equal(rivalsMid.length, 10);
  for (const rival of rivalsMid) {
    assert.equal(rival.isRival, true);
    assert.ok(
      sharesPhenotypeWith(playerMid.phenotype || '', rival.phenotype || ''),
      `Rival ${rival.name} must share phenotype with player`
    );
    const diff = Math.abs((rival.rating ?? 0) - dockxRating);
    assert.ok(
      diff <= 4.0,
      `Mid-tier rival ${rival.name} rating ${rival.rating} should be within +/- 4.0 of ${dockxRating} (diff: ${diff})`
    );
  }

  // Supporting riders (bibs 12 to 25) must be rated <= player rating
  const supportingMid = pelotonMid.slice(11);
  assert.equal(supportingMid.length, 14);
  for (const sup of supportingMid) {
    assert.equal(sup.isRival, false);
    assert.ok(
      (sup.rating ?? 0) <= dockxRating + 0.1,
      `Supporting rider ${sup.name} rating ${sup.rating} must be <= player rating ${dockxRating}`
    );
  }

  // Test high-rated rider: Tadej Pogačar (91.8, GC/Puncheur/Climber)
  const pelotonPogacar = createConfiguredPeloton({
    playerRiderId: 'pro-tadej-pogacar',
    pelotonSize: 30,
    makeup: 'rivals',
  });

  assert.equal(pelotonPogacar.length, 30);
  const playerPog = pelotonPogacar[0];
  assert.equal(playerPog.isPlayer, true);

  const rivalsPog = pelotonPogacar.slice(1, 11);
  assert.equal(rivalsPog.length, 10);
  for (const rival of rivalsPog) {
    assert.equal(rival.isRival, true);
  }

  // Supporting riders for Pogačar must also be rated <= player rating
  const supportingPog = pelotonPogacar.slice(11);
  assert.equal(supportingPog.length, 19);
  for (const sup of supportingPog) {
    assert.equal(sup.isRival, false);
    assert.ok(
      (sup.rating ?? 0) <= (playerPog.rating ?? 0) + 0.1,
      `Supporting rider ${sup.name} rating ${sup.rating} must be <= player rating ${playerPog.rating}`
    );
  }
});

test('selectRivalsForPlayer: Evaluates Bracket 1 (+/- 4), Bracket 2 (+/- 10), shortfall fallback, and randomized tie-breaking', () => {
  const dummyPlayer = {
    id: 'player-test',
    name: 'Test Pro',
    nationality: 'BEL',
    team: 'Test Team',
    age: 26,
    criticalPower: 350,
    weightKg: 70,
    wPrimeJoules: 20000,
    cda: 0.285,
    phenotype: 'Puncheur',
  };

  // Player rating at 350W, 70kg, 20000J, 0.285 CdA:
  // 5m = 416.67W -> Compound = 2480.16 -> / 42 = 59.1
  const playerRating = calculateRiderRating(dummyPlayer, 'mens').rating;

  // Case A: 15 phenotype-matching opponents all within +/- 4.0 of playerRating
  const poolA = Array.from({ length: 15 }, (_, i) => ({
    id: `opp-a-${i}`,
    name: `Opponent A ${i}`,
    nationality: 'BEL',
    team: 'Team A',
    age: 25,
    criticalPower: 342 + i,
    weightKg: 70,
    wPrimeJoules: 20000,
    cda: 0.285,
    phenotype: 'Puncheur',
  }));

  const rivalsA = selectRivalsForPlayer(dummyPlayer as any, poolA as any, playerRating, 10, Math.random, 'mens');
  assert.equal(rivalsA.length, 10);
  for (const r of rivalsA) {
    assert.ok(r.sharesPhenotype);
    assert.ok(r.ratingDiff <= 4.0);
  }

  // Case B: Only 4 phenotype-matching opponents within +/- 4.0, but 12 within +/- 10.0
  const poolB = [
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `tight-${i}`,
      name: `Tight ${i}`,
      nationality: 'FRA',
      team: 'Team B',
      age: 25,
      criticalPower: 348 + i,
      weightKg: 70,
      wPrimeJoules: 20000,
      cda: 0.285,
      phenotype: 'Puncheur',
    })),
    ...Array.from({ length: 8 }, (_, i) => ({
      id: `wide-${i}`,
      name: `Wide ${i}`,
      nationality: 'FRA',
      team: 'Team B',
      age: 25,
      criticalPower: 315 + i,
      weightKg: 70,
      wPrimeJoules: 20000,
      cda: 0.285,
      phenotype: 'Puncheur',
    })),
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `sprinter-${i}`,
      name: `Sprinter ${i}`,
      nationality: 'ITA',
      team: 'Team C',
      age: 25,
      criticalPower: 350,
      weightKg: 70,
      wPrimeJoules: 20000,
      cda: 0.285,
      phenotype: 'Sprinter',
    })),
  ];

  const rivalsB = selectRivalsForPlayer(dummyPlayer as any, poolB as any, playerRating, 10, Math.random, 'mens');
  assert.equal(rivalsB.length, 10);
  for (const r of rivalsB) {
    assert.ok(r.sharesPhenotype, 'All 10 should share phenotype from Bracket 2');
    assert.ok(r.ratingDiff <= 10.0, 'All 10 should be within +/- 10.0');
  }

  // Case C: Shortfall fallback when < 10 riders share phenotype even within +/- 10.0
  const poolC = [
    { id: 'r1', name: 'Rouleur 1', nationality: 'USA', team: 'T', age: 25, criticalPower: 300, weightKg: 70, wPrimeJoules: 20000, cda: 0.285, phenotype: 'Rouleur' },
    { id: 'r2', name: 'Rouleur 2', nationality: 'USA', team: 'T', age: 25, criticalPower: 305, weightKg: 70, wPrimeJoules: 20000, cda: 0.285, phenotype: 'Rouleur' },
    { id: 'r3', name: 'Rouleur 3', nationality: 'USA', team: 'T', age: 25, criticalPower: 310, weightKg: 70, wPrimeJoules: 20000, cda: 0.285, phenotype: 'Rouleur' },
    ...Array.from({ length: 15 }, (_, i) => ({
      id: `climber-${i}`,
      name: `Climber ${i}`,
      nationality: 'ESP',
      team: 'T',
      age: 25,
      criticalPower: 300 + i * 2,
      weightKg: 70,
      wPrimeJoules: 20000,
      cda: 0.285,
      phenotype: 'Climber',
    })),
  ];

  const dummyRouleurPlayer = { ...dummyPlayer, phenotype: 'Rouleur' };
  const rivalsC = selectRivalsForPlayer(dummyRouleurPlayer as any, poolC as any, 46.0, 10, Math.random, 'mens');
  assert.equal(rivalsC.length, 10);
  const rouleurSelected = rivalsC.filter((r) => r.sharesPhenotype);
  assert.equal(rouleurSelected.length, 3);
  const nonRouleurSelected = rivalsC.filter((r) => !r.sharesPhenotype);
  assert.equal(nonRouleurSelected.length, 7);

  // Case D: Tie-breaker randomization
  let tieBreakerVal = 0.2;
  const rider1 = { id: 'r1', name: 'R1', nationality: 'NED', team: 'T', age: 25, criticalPower: 350, weightKg: 70, wPrimeJoules: 20000, cda: 0.285, phenotype: 'Puncheur' };
  const rider2 = { id: 'r2', name: 'R2', nationality: 'NED', team: 'T', age: 25, criticalPower: 350, weightKg: 70, wPrimeJoules: 20000, cda: 0.285, phenotype: 'Puncheur' };

  const deterministicRivals1 = selectRivalsForPlayer(dummyPlayer as any, [rider1, rider2] as any, playerRating, 1, () => {
    tieBreakerVal += 0.3;
    return tieBreakerVal;
  }, 'mens');
  assert.equal(deterministicRivals1.length, 1);
});


test('createConfiguredPeloton: Scales up to 150 riders with unique bibs and no duplicates', () => {
  const peloton = createConfiguredPeloton({
    playerRiderId: 'pro-remco-evenepoel',
    pelotonSize: 150,
    makeup: 'random',
  });

  assert.equal(peloton.length, 150);

  // All 150 riders have distinct valid UCI team-prefix bibs (never ending in 0)
  const uniqueBibs = new Set(peloton.map((r) => r.bib));
  assert.equal(uniqueBibs.size, 150);
  for (let i = 0; i < peloton.length; i++) {
    assert.ok(
      peloton[i].bib >= 11 && peloton[i].bib % 10 !== 0,
      `Rider ${i} must have valid UCI bib (got ${peloton[i].bib})`
    );
  }

  // All 150 riders are completely unique
  const allIds = new Set(peloton.map((r) => r.id));
  assert.equal(allIds.size, 150);
});

test('createConfiguredPeloton: Team Race builds 6 teams of 4 riders from each leader actual team', () => {
  const peloton = createConfiguredPeloton({
    playerRiderId: 'pro-tadej-pogacar',
    makeup: 'team',
  });

  assert.equal(peloton.length, 24, 'Team Race must have 6 teams x 4 riders = 24 riders');

  const leaders = peloton.filter((r) => r.teamRole === 'leader');
  const domestiques = peloton.filter((r) => r.teamRole === 'domestique');
  assert.equal(leaders.length, 6, 'Must have 6 team leaders');
  assert.equal(domestiques.length, 18, 'Must have 18 domestiques');

  const teamCounts = new Map<string, number>();
  for (const r of peloton) {
    const teamName = r.team || '';
    teamCounts.set(teamName, (teamCounts.get(teamName) || 0) + 1);
    const proDef = PRO_ROSTER.find((p) => p.name === r.name);
    assert.ok(proDef, `Rider ${r.name} must exist in PRO_ROSTER`);
    assert.equal(r.team, proDef.team, `Rider ${r.name} must keep their authentic team (${proDef.team})`);
  }

  assert.equal(teamCounts.size, 6, 'Must have 6 distinct teams');
  for (const [team, count] of teamCounts.entries()) {
    assert.equal(count, 4, `Team ${team} must have exactly 4 riders`);
  }
});

test('createConfiguredPeloton: Randomizes starting grid positions so higher-rated riders are not stuck at the back', () => {
  // Check across several runs that starting distance is not anti-correlated with rating
  let sawPlayerNotLast = false;
  let sawRivalAheadOfSupporting = false;

  for (let run = 0; run < 10; run++) {
    const peloton = createConfiguredPeloton({
      playerRiderId: 'pro-tadej-pogacar',
      pelotonSize: 25,
      makeup: 'grand-tour',
    });

    const distances = peloton.map((r) => r.distance);
    const uniqueDistances = new Set(distances);
    assert.equal(uniqueDistances.size, 25, 'Every rider must occupy a distinct starting grid slot');

    if (peloton[0].distance > 0) {
      sawPlayerNotLast = true;
    }

    const sortedByDist = [...peloton].sort((a, b) => b.distance - a.distance);
    const topHalfAvgRating =
      sortedByDist.slice(0, 12).reduce((sum, r) => sum + (r.rating ?? 0), 0) / 12;
    const bottomHalfAvgRating =
      sortedByDist.slice(12).reduce((sum, r) => sum + (r.rating ?? 0), 0) / 13;

    if (topHalfAvgRating >= bottomHalfAvgRating) {
      sawRivalAheadOfSupporting = true;
    }
  }

  assert.ok(sawPlayerNotLast, 'Player starting position should vary randomly rather than always being 0m');
  assert.ok(
    sawRivalAheadOfSupporting,
    'Higher-rated riders should randomly start in the front half as well as the back half'
  );
});

test('Updated Mens roster has 595 riders, 34 teams, ranked top teams keep authentic colors, and all pairs stay visually differentiated', () => {
  assert.equal(PRO_ROSTER.length, 595);

  const uniqueIds = new Set(PRO_ROSTER.map((r) => r.id));
  assert.equal(uniqueIds.size, 595, 'All 595 Men riders must have unique IDs');

  const teams = Array.from(new Set(PRO_ROSTER.map((r) => r.team)));
  assert.equal(teams.length, 34, 'Must have all 34 teams from the updated CSV');

  for (const teamName of teams) {
    assert.ok(
      TEAM_COLOR_PALETTES[teamName],
      `Missing palette for men's team: ${teamName}`
    );
  }

  const summaries = getWorldTourTeamSummaries(5, 'mens');
  assert.equal(summaries.length, 34);
  assert.equal(summaries[0].teamName, 'UAE Team Emirates - XRG');

  for (let i = 0; i < summaries.length; i++) {
    for (let j = i + 1; j < summaries.length; j++) {
      const p1 = getTeamPalette(summaries[i].teamName, 'mens');
      const p2 = getTeamPalette(summaries[j].teamName, 'mens');
      const jerseyDeltaE = computeColorDeltaE(p1.jersey, p2.jersey);
      const kitDist = computeKitDistance(p1, p2);
      assert.ok(
        jerseyDeltaE >= 15.0,
        `Mens teams "${summaries[i].teamName}" (${p1.jersey}) and "${summaries[j].teamName}" (${p2.jersey}) jersey DeltaE too close: ${jerseyDeltaE.toFixed(1)}`
      );
      assert.ok(
        kitDist >= 15.0,
        `Mens teams "${summaries[i].teamName}" and "${summaries[j].teamName}" kit distance too close: ${kitDist}`
      );
    }
  }
});

test('searchProRiders: wkg sort orders riders descending by Threshold CP W/kg', () => {
  for (const division of ['mens', 'womens'] as const) {
    const sorted = searchProRiders('', 'all', 'wkg', division);
    assert.ok(sorted.length > 10, `expected populated ${division} roster`);
    for (let i = 0; i < sorted.length - 1; i++) {
      const wkgA = sorted[i].criticalPower / Math.max(30, sorted[i].weightKg);
      const wkgB = sorted[i + 1].criticalPower / Math.max(30, sorted[i + 1].weightKg);
      assert.ok(
        wkgA >= wkgB - 1e-6,
        `${division}: ${sorted[i].name} (${wkgA.toFixed(3)} W/kg) must sort before ${sorted[i + 1].name} (${wkgB.toFixed(3)} W/kg)`
      );
    }
  }
});


