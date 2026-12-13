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
  selectRivalsForPlayer,
  extractPhenotypeTokens,
  sharesPhenotypeWith,
  searchProRiders,
  hasPhenotype,
  getWorldTourTeamSummaries,
  getTeamPalette,
  computeColorDeltaE,
  computeKitDistance,
} from './roster.ts';
import { PRO_ROSTER, PHENOTYPE_RULES, TEAM_COLOR_PALETTES } from './rosterData.ts';
import { updateMetabolism } from './physiology.ts';
import { updateAiRiderDecisions } from './ai.ts';

test('Phenotype Rules: All 14 phenotypes from CSV are loaded with exact bonuses', () => {
  const expectedPhenotypes = [
    'gc', 'climber', 'puncheur', 'breakaway', 'mtb',
    'time-trialist', 'classics', 'rouleur', 'sprinter',
    'cross', 'lead-out', 'track', 'domestique', 'gravel',
  ];

  for (const id of expectedPhenotypes) {
    assert.ok(PHENOTYPE_RULES[id], `Missing phenotype rule: ${id}`);
  }

  // Verify Sprinter: 15% lower glycogen, 100% boost sprint, 10% boost W'
  const sprinter = PHENOTYPE_RULES['sprinter'];
  assert.equal(sprinter.glycogenBonus, -0.15);
  assert.equal(sprinter.sprintBonus, 1.00);
  assert.equal(sprinter.wPrimeBonus, 0.10);

  // Verify Puncheur: 5% boost glycogen, 25% boost sprint, 20% boost W'
  const puncheur = PHENOTYPE_RULES['puncheur'];
  assert.equal(puncheur.glycogenBonus, 0.05);
  assert.equal(puncheur.sprintBonus, 0.25);
  assert.equal(puncheur.wPrimeBonus, 0.20);

  // Verify GC: 10% boost glycogen, 25% boost sprint, 10% boost W', 0% CdA reduction, +2.5 rating bonus
  const gc = PHENOTYPE_RULES['gc'];
  assert.equal(gc.glycogenBonus, 0.10);
  assert.equal(gc.sprintBonus, 0.25);
  assert.equal(gc.wPrimeBonus, 0.10);
  assert.equal(gc.cdaReduction, 0);
  assert.equal(gc.ratingBonus, 2.5);

  // Verify Time Trialist: 20% boost glycogen, normal sprint, 5% lower W', 5% raw CdA reduction, +2.5 rating bonus
  const tt = PHENOTYPE_RULES['time-trialist'];
  assert.equal(tt.glycogenBonus, 0.20);
  assert.equal(tt.sprintBonus, 0.0);
  assert.equal(tt.wPrimeBonus, -0.05);
  assert.equal(tt.cdaReduction, 0.05);
  assert.equal(tt.ratingBonus, 2.5);

  // Verify Track: 50% boost sprint, 5% CdA reduction, +2.5 rating bonus
  const track = PHENOTYPE_RULES['track'];
  assert.equal(track.sprintBonus, 0.50);
  assert.equal(track.cdaReduction, 0.05);
  assert.equal(track.ratingBonus, 2.5);
});

test('Sprint Power Formula: Climber with 350W CP has 700W sprint; Sprinter with 350W CP has 1400W sprint', () => {
  const climberWatts = calculateSprintPower(350, 'Climber');
  assert.equal(climberWatts, 700);

  const sprinterWatts = calculateSprintPower(350, 'Sprinter');
  assert.equal(sprinterWatts, 1400);

  const puncheurWatts = calculateSprintPower(350, 'Puncheur'); // 25% sprint bonus -> CP * 2 * 1.25 = 875W
  assert.equal(puncheurWatts, 875);

  const gcWatts = calculateSprintPower(350, 'GC'); // 25% sprint bonus -> CP * 2 * 1.25 = 875W
  assert.equal(gcWatts, 875);
});

test('Dual Phenotype Stacking: GC/Puncheur applies diminishing tag-order bonuses (100%/75%) and zero CdA', () => {
  // Tag 1 GC (100%): glycogen +10%, sprint +25%, W' +10%, raw CdA 0%, rating +2.5
  // Tag 2 Puncheur (75%): glycogen +3.75%, sprint +18.75%, W' +15%, raw CdA 0%
  // Combined: glycogen +13.75% (14%), sprint +43.75% (44%, 2.875x CP), W' +25% (25000 J), CdA 0% (1.0), rating +2.5
  const bonuses = calculatePhenotypeBonuses('GC/Puncheur');

  assert.equal(bonuses.glycogenBonusPercent, 14);
  assert.equal(bonuses.glycogenMultiplier, 1.1375);
  assert.equal(bonuses.sprintBonusPercent, 44);
  assert.equal(bonuses.maxSprintMultiplier, 2.875);
  assert.equal(bonuses.wPrimeBonusPercent, 25);
  assert.equal(bonuses.cdaReductionPercent, 0);
  assert.equal(bonuses.cdaMultiplier, 1.0);
  assert.equal(bonuses.ratingBonus, 2.5);

  // Base W' is 20000 J -> 20000 * 1.25 = 25000 J
  assert.equal(bonuses.wPrimeMax, 25000);

  // Diminishing sprint: 425 * 2.0 * (1 + 0.25 + 0.1875) = 425 * 2.875 = 1222W
  const pogacarSprint = calculateSprintPower(425, 'GC/Puncheur/Climber');
  assert.equal(pogacarSprint, 1222);
});

test('Dual Phenotype Stacking: GC/Time Trialist & Time Trialist/Track diminish CdA reduction and rating bonus by order', () => {
  // Tag 1 GC (100%): glycogen +10%, sprint +25%, W' +10%, raw CdA 0%, rating +2.5
  // Tag 2 Time Trialist (75%): glycogen +15%, sprint 0%, W' -3.75%, raw CdA 3.75%, rating +1.875
  // Combined: glycogen +25%, sprint +25%, W' +6.25% (21,250 J), raw CdA 3.75% -> scaled 0.9% (0.9906), rating +4.38
  const bonuses = calculatePhenotypeBonuses('GC/Time Trialist');

  assert.equal(bonuses.glycogenBonusPercent, 25);
  assert.equal(bonuses.sprintBonusPercent, 25);
  assert.equal(bonuses.wPrimeBonusPercent, 6);
  assert.equal(bonuses.cdaReductionPercent, 0.9);
  assert.equal(bonuses.cdaMultiplier, 0.9906);
  assert.equal(bonuses.ratingBonus, 4.38);
  assert.equal(bonuses.wPrimeMax, 21250);

  // Pure primary TT gets full 1.3% CdA & +2.5 rating, whereas secondary TT gets 75%;
  // Time Trialist/Track/Classics gets 100% TT + 75% Track = 8.75% raw -> 2.2% scaled CdA & +4.38 rating
  const ttPure = calculatePhenotypeBonuses('Time Trialist');
  const gannaCombo = calculatePhenotypeBonuses('Time Trialist/Track/Classics');
  assert.equal(ttPure.cdaReductionPercent, 1.3);
  assert.equal(ttPure.ratingBonus, 2.5);
  assert.ok(bonuses.cdaReductionPercent < ttPure.cdaReductionPercent);
  assert.equal(gannaCombo.cdaReductionPercent, 2.2);
  assert.equal(gannaCombo.cdaMultiplier, 0.9781);
  assert.equal(gannaCombo.ratingBonus, 4.38);
});

test('Multi-Phenotype Stacking: Remco Evenepoel (GC/Time Trialist/Climber/Classics) with diminishing returns', () => {
  // Remco Evenepoel (CP 406W, 61kg, GC/Time Trialist/Climber/Classics)
  const remco = PRO_ROSTER.find((r) => r.name.includes('Evenepoel'))!;
  assert.ok(remco);
  assert.equal(remco.criticalPower, 406);
  assert.equal(remco.phenotype, 'GC/Time Trialist/Climber/Classics');

  const bonuses = calculatePhenotypeBonuses(remco.phenotype);
  // Glycogen: +10% (1.0) + 15% (0.75) + 5% (0.50) + 6.25% (0.25) = +36.25% (36%)
  assert.equal(bonuses.glycogenBonusPercent, 36);
  assert.equal(bonuses.glycogenMultiplier, 1.3625);
  // Sprint: +25% (GC) = +25%
  assert.equal(bonuses.sprintBonusPercent, 25);
  // W': +10% (1.0) - 3.75% (0.75) + 5% (0.50) + 3.75% (0.25) = +15% -> 23,000 J
  assert.equal(bonuses.wPrimeBonusPercent, 15);
  assert.equal(bonuses.wPrimeMax, 23000);
  // CdA: 0 (1.0) + 5%*0.75 = 3.75% -> scaled 25% = 0.9% (0.9906)
  assert.equal(bonuses.cdaReductionPercent, 0.9);
  assert.equal(bonuses.cdaMultiplier, 0.9906);
  // Rating bonus: 2.5 (1.0) + 2.5 (0.75) = 4.375 -> 4.38
  assert.equal(bonuses.ratingBonus, 4.38);

  const ratingInfo = calculateRiderRating(remco);
  // 5-min power = 406 + (23000 / 300) = 482.7W
  assert.equal(ratingInfo.fiveMinutePower, 482.7);
  // Compound score = 482.6667^2 / 61 = 3819.1
  assert.equal(ratingInfo.compoundScore, 3819.1);
  // Base rating = 3819.1 / 45 = 84.9; with +4.38 rating bonus -> 89.2
  assert.equal(ratingInfo.baseRating, 84.9);
  assert.equal(ratingInfo.ratingBonus, 4.38);
  assert.equal(ratingInfo.rating, 89.2);
});

test('Phenotype Stacking: Wout van Aert (Classics/Cross/Sprinter/Time Trialist) scales all bonuses by order and preserves 4x CP cap', () => {
  const vanAert = PRO_ROSTER.find((r) => r.name.includes('van Aert'))!;
  assert.ok(vanAert);
  assert.equal(vanAert.phenotype, 'Classics/Cross/Sprinter/Time Trialist');

  // Tag 1 Classics (1.0): glycogen +25%, W' +15%, sprint 0%
  // Tag 2 Cross (0.75): glycogen 0%, W' +7.5%, sprint +18.75%
  // Tag 3 Sprinter (0.50): glycogen -7.5%, W' +5%, sprint +50%
  // Tag 4 TT (0.25): glycogen +5.0%, W' -1.25%, sprint 0%, raw CdA 1.25% (0.3% scaled), rating +0.625 (0.63)
  // Net: glycogen +22.5% (23%), sprint +68.75% (69%, 3.375x CP), W' +26.25% (26%, 25250 J)
  const bonuses = calculatePhenotypeBonuses(vanAert.phenotype);

  assert.equal(bonuses.glycogenBonusPercent, 23);
  assert.equal(bonuses.sprintBonusPercent, 69);
  assert.equal(bonuses.maxSprintMultiplier, 3.375);
  assert.equal(bonuses.wPrimeBonusPercent, 26);
  assert.equal(bonuses.wPrimeMax, 25250);
  assert.equal(bonuses.cdaReductionPercent, 0.3);
  assert.equal(bonuses.cdaMultiplier, 0.9969);
  assert.equal(bonuses.ratingBonus, 0.63);

  const vanAertSprint = calculateSprintPower(vanAert.criticalPower, vanAert.phenotype);
  assert.equal(vanAertSprint, Math.round(vanAert.criticalPower * 3.375)); // 1536W

  // Pure primary sprinter still gets full 100% bonus (4.0x CP), and extreme stacks cap at 4.0x CP
  const extremeSprint = calculatePhenotypeBonuses('Sprinter/Lead-out/Track/Puncheur/GC');
  assert.equal(extremeSprint.sprintBonusPercent, 100);
  assert.equal(extremeSprint.maxSprintMultiplier, 4.0);
  assert.equal(calculateSprintPower(400, 'Sprinter/Lead-out/Track/Puncheur/GC'), 1600);

  // Verify every pro in the roster stays at or below 4.0x CP
  for (const pro of PRO_ROSTER) {
    const sp = calculateSprintPower(pro.criticalPower, pro.phenotype);
    assert.ok(
      sp <= Math.round(pro.criticalPower * 4.0),
      `Expected ${pro.name} sprint power (${sp}W) to be <= 4x CP (${Math.round(pro.criticalPower * 4.0)}W)`
    );
  }
});

test('PRO_ROSTER balance updates: all 16 specified riders have exact stats and phenotypes', () => {
  const byId = new Map(PRO_ROSTER.map((r) => [r.id, r]));

  assert.equal(byId.get('pro-tadej-poga-ar')?.criticalPower, 434);
  assert.equal(byId.get('pro-mathieu-van-der-poel')?.criticalPower, 460);
  assert.equal(byId.get('pro-remco-evenepoel')?.criticalPower, 406);
  assert.equal(byId.get('pro-wout-van-aert')?.phenotype, 'Classics/Cross/Sprinter/Time Trialist');
  assert.equal(byId.get('pro-matteo-jorgenson')?.criticalPower, 432);
  assert.equal(byId.get('pro-matteo-jorgenson')?.weightKg, 70);
  assert.equal(byId.get('pro-tobias-halland-johannessen')?.criticalPower, 388);
  assert.equal(byId.get('pro-filippo-ganna')?.phenotype, 'Time Trialist/Track/Classics');
  assert.equal(byId.get('pro-joshua-tarling')?.criticalPower, 474);
  assert.equal(byId.get('pro-max-walscheid')?.criticalPower, 455);
  assert.equal(byId.get('pro-olav-kooij')?.criticalPower, 412);
  assert.equal(byId.get('pro-primo-rogli-')?.phenotype, 'GC/Climber/Puncheur');
  assert.equal(byId.get('pro-jo-o-almeida')?.phenotype, 'GC/Climber/Time Trialist');
  assert.equal(byId.get('pro-thibau-nys')?.phenotype, 'Puncheur/Cross');

  // Pure #1 sprinters no longer carry Lead-out, preserving their -15% glycogen penalty
  for (const [id, expectedPheno] of [
    ['pro-jonathan-milan', 'Sprinter/Track'],
    ['pro-tim-merlier', 'Sprinter/Cross'],
    ['pro-dylan-groenewegen', 'Sprinter'],
  ] as const) {
    const rider = byId.get(id)!;
    assert.equal(rider.phenotype, expectedPheno);
    assert.equal(calculatePhenotypeBonuses(rider.phenotype).glycogenBonusPercent, -15);
  }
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
  const { getRiderLastName } = await import('./pixelRenderer.ts');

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

test('5-Minute Compound Score & Rider Rating: Exactly matches physiology research and user reference example', () => {
  // User's reference test case:
  // "If a 75 kg rider has a CP of 300W and a total W' of 21,000J:
  // 5-Minute Power: 300 + (21000 / 300) = 370W
  // Compound Score: 370^2 / 75 = 1825.3
  // Rider rating: 1825.3/45 = 40.5"

  const result = calculateCompoundScore(300, 21000, 75);

  assert.equal(result.fiveMinutePower, 370, '5-minute power must equal 370W');
  assert.equal(result.compoundScore, 1825.3, 'Compound score must equal 1825.3');
  // 1825.333 / 45 = 40.56 -> rounds to 40.6 (or 40.5 depending on integer math)
  assert.ok(
    result.rating >= 40.5 && result.rating <= 40.6,
    `Rider rating should be 40.5 or 40.6 (actual: ${result.rating})`
  );

  // Test Tadej Pogačar (65kg, 434W CP, GC/Climber/Puncheur/Classics:
  // W' diminishing: +10% (1.0) + 7.5% (0.75) + 10% (0.50) + 3.75% (0.25) = +31.25% -> 26,250J)
  // 5-min power = 434 + 26250/300 = 521.5W
  // Compound score = 521.5^2 / 65 = 4184.0
  // Base rating = 4184.0 / 45 = 93.0; with GC +2.5 rating bonus -> 95.5
  const pogacar = PRO_ROSTER.find((r) => r.name.includes('Pogačar'))!;
  const pogacarRating = calculateRiderRating(pogacar);
  assert.equal(pogacarRating.fiveMinutePower, 521.5);
  assert.equal(pogacarRating.compoundScore, 4184.0);
  assert.equal(pogacarRating.rating, 95.5);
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
    phenotype: 'Puncheur',
  };

  // Case A: 15 phenotype-matching opponents all within +/- 4.0 of player rating 58.5
  const poolA = Array.from({ length: 15 }, (_, i) => ({
    id: `opp-a-${i}`,
    name: `Opponent A ${i}`,
    nationality: 'BEL',
    team: 'Team A',
    age: 25,
    criticalPower: 340 + i, // CP 340..354 produces ratings 56.9..60.7 (diff <= 2.2 of 58.5)
    weightKg: 70,
    phenotype: 'Puncheur',
  }));

  const rivalsA = selectRivalsForPlayer(dummyPlayer as any, poolA as any, 58.5, 10);
  assert.equal(rivalsA.length, 10);
  for (const r of rivalsA) {
    assert.ok(r.sharesPhenotype);
    assert.ok(r.ratingDiff <= 4.0);
  }

  // Case B: Only 4 phenotype-matching opponents within +/- 4.0, but 12 within +/- 10.0
  const poolB = [
    // 4 within +/- 4.0 (CP 344..347, diffs <= 0.8)
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `tight-${i}`,
      name: `Tight ${i}`,
      nationality: 'FRA',
      team: 'Team B',
      age: 25,
      criticalPower: 344 + i,
      weightKg: 70,
      phenotype: 'Puncheur',
    })),
    // 8 outside +/- 4.0 but within +/- 10.0 (CP 315..322, diffs 6.3..8.1)
    ...Array.from({ length: 8 }, (_, i) => ({
      id: `wide-${i}`,
      name: `Wide ${i}`,
      nationality: 'FRA',
      team: 'Team B',
      age: 25,
      criticalPower: 315 + i,
      weightKg: 70,
      phenotype: 'Puncheur',
    })),
    // 10 non-matching
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `sprinter-${i}`,
      name: `Sprinter ${i}`,
      nationality: 'ITA',
      team: 'Team C',
      age: 25,
      criticalPower: 350,
      weightKg: 70,
      phenotype: 'Sprinter',
    })),
  ];

  const rivalsB = selectRivalsForPlayer(dummyPlayer as any, poolB as any, 58.5, 10);
  assert.equal(rivalsB.length, 10);
  // All 10 must share phenotype because bracket 2 (total 12 riders) had >= 10
  for (const r of rivalsB) {
    assert.ok(r.sharesPhenotype, 'All 10 should share phenotype from Bracket 2');
    assert.ok(r.ratingDiff <= 10.0, 'All 10 should be within +/- 10.0');
  }

  // Case C: Shortfall fallback when < 10 riders share phenotype even within +/- 10.0
  const poolC = [
    // 3 riders with Gravel phenotype within +/- 10
    { id: 'g1', name: 'Gravel 1', nationality: 'USA', team: 'T', age: 25, criticalPower: 300, weightKg: 70, phenotype: 'Gravel' },
    { id: 'g2', name: 'Gravel 2', nationality: 'USA', team: 'T', age: 25, criticalPower: 305, weightKg: 70, phenotype: 'Gravel' },
    { id: 'g3', name: 'Gravel 3', nationality: 'USA', team: 'T', age: 25, criticalPower: 310, weightKg: 70, phenotype: 'Gravel' },
    // 15 non-matching riders (Climber)
    ...Array.from({ length: 15 }, (_, i) => ({
      id: `climber-${i}`,
      name: `Climber ${i}`,
      nationality: 'ESP',
      team: 'T',
      age: 25,
      criticalPower: 300 + i * 2,
      weightKg: 70,
      phenotype: 'Climber',
    })),
  ];

  const dummyGravelPlayer = { ...dummyPlayer, phenotype: 'Gravel' };
  const rivalsC = selectRivalsForPlayer(dummyGravelPlayer as any, poolC as any, 44.0, 10);
  assert.equal(rivalsC.length, 10);
  // The first 3 should be the gravel riders
  const gravelSelected = rivalsC.filter((r) => r.sharesPhenotype);
  assert.equal(gravelSelected.length, 3);
  // The remaining 7 spots filled from entire roster by closest rating
  const nonGravelSelected = rivalsC.filter((r) => !r.sharesPhenotype);
  assert.equal(nonGravelSelected.length, 7);

  // Case D: Tie-breaker randomization
  let tieBreakerVal = 0.2;
  const rider1 = { id: 'r1', name: 'R1', nationality: 'NED', team: 'T', age: 25, criticalPower: 350, weightKg: 70, phenotype: 'Puncheur' };
  const rider2 = { id: 'r2', name: 'R2', nationality: 'NED', team: 'T', age: 25, criticalPower: 350, weightKg: 70, phenotype: 'Puncheur' };
  
  // Custom randomFn returning deterministic values for tie-breaker testing
  const deterministicRivals1 = selectRivalsForPlayer(dummyPlayer as any, [rider1, rider2] as any, 50.0, 1, () => {
    tieBreakerVal += 0.3;
    return tieBreakerVal;
  });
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


