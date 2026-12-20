/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCareerRiderRating,
  getEffectiveCda,
  getStatUpgradeCost,
} from './careerProgression.ts';
import {
  classifyTeamTiers,
  createExistingProCareer,
  createNewCareer,
  deriveExistingProTeamStanding,
  getExistingProPreviewList,
  materializeWorldRoster,
  seedUniformRosterAgesIfNeeded,
  TEAM_TIER_AERO_BONUS,
  type CareerSaveState,
} from './careerState.ts';
import {
  CAREER_SLOTS_STORAGE_KEY,
  getCareerSlotSummary,
  loadCareerSlots,
  saveCareerSlot,
} from './careerStorage.ts';
import { runOffSeasonWorldTick } from './worldEvolution.ts';
import {
  applyCloudSaveBundleToLocalStorage,
  collectLocalCloudSaveBundle,
  extractCareerSlotsFromBundle,
  type CloudSaveBundle,
} from '../game/cloudSync.ts';
import type { StorageLike } from '../game/appStorage.ts';
import { calculateRiderRating } from '../game/roster.ts';
import { PRO_ROSTER } from '../game/rosterData.ts';
import { WOMENS_PRO_ROSTER } from '../game/womensRosterData.ts';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

test('Take Over Existing Pro materializes exact roster counts with zero duplicate riders', () => {
  const menTarget = PRO_ROSTER[0];
  const menCareer = createExistingProCareer({
    slotId: 'career-slot-0',
    division: 'men',
    riderId: menTarget.id,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });

  assert.equal(menCareer.careerOriginMode, 'existing-pro');
  assert.equal(menCareer.playerRiderId, menTarget.id);
  const menWorld = materializeWorldRoster(PRO_ROSTER, menCareer.worldRosterOverlay, menCareer);
  assert.equal(menWorld.length, PRO_ROSTER.length);
  assert.equal(menWorld.filter((r) => r.id === menTarget.id).length, 1);

  const womenTarget = WOMENS_PRO_ROSTER[0];
  const womenCareer = createExistingProCareer({
    slotId: 'career-slot-1',
    division: 'women',
    riderId: womenTarget.id,
    baseRoster: WOMENS_PRO_ROSTER,
    startYear: 2026,
  });

  assert.equal(womenCareer.careerOriginMode, 'existing-pro');
  assert.equal(womenCareer.playerRiderId, womenTarget.id);
  const womenWorld = materializeWorldRoster(
    WOMENS_PRO_ROSTER,
    womenCareer.worldRosterOverlay,
    womenCareer
  );
  assert.equal(womenWorld.length, WOMENS_PRO_ROSTER.length);
  assert.equal(womenWorld.filter((r) => r.id === womenTarget.id).length, 1);
});

test('Exact Day-1 physics, elite CdA preservation (maxed), and Tier 1↔3 aero transfer shifts', () => {
  // Sergio Higuita starts at cda: 0.250 in PRO_ROSTER (well below 0.258 personalCda floor)
  const higuita = PRO_ROSTER.find((r) => r.id === 'pro-sergio-higuita');
  assert.ok(higuita, 'Expected pro-sergio-higuita in PRO_ROSTER');
  const higuitaCareer = createExistingProCareer({
    slotId: 'career-slot-0',
    division: 'men',
    riderId: higuita.id,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });

  const expectedRating = calculateRiderRating(higuita, 'mens').rating;
  const day1Derived = computeCareerRiderRating(higuitaCareer.playerStats);
  assert.ok(
    Math.abs(getEffectiveCda(higuitaCareer.playerStats) - (higuita.cda ?? 0.285)) < 0.0005,
    'Day-1 effective CdA must match base ProRiderDefinition'
  );
  assert.ok(
    Math.abs(day1Derived.rating - expectedRating) <= 0.2,
    `Day-1 rating (${day1Derived.rating}) must match base rating (${expectedRating})`
  );

  // Elite aero rider below 0.258 stays un-clamped and evaluates as maxed in Upgrade Lab
  const lowCdaRider = PRO_ROSTER.find(
    (r) =>
      typeof r.cda === 'number' &&
      r.cda + (classifyTeamTiers(PRO_ROSTER)[r.team]?.aeroBonus ?? 0) <= 0.258
  );
  assert.ok(lowCdaRider, 'Expected at least one elite aero rider with personalCda <= 0.258');
  const lowCdaCareer = createExistingProCareer({
    slotId: 'career-slot-1',
    division: 'men',
    riderId: lowCdaRider.id,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });
  assert.ok(lowCdaCareer.playerStats.personalCda <= 0.258);
  assert.equal(getStatUpgradeCost(lowCdaCareer.playerStats, 'personalCda').maxed, true);

  // Pick a rider whose personalCda is high enough that Tier 1 & Tier 3 both stay above 0.245 floor
  const normalAeroRider = PRO_ROSTER.find((r) => (r.cda ?? 0.285) >= 0.275);
  assert.ok(normalAeroRider, 'Expected rider with normal CdA >= 0.275');
  const normalCareer = createExistingProCareer({
    slotId: 'career-slot-2',
    division: 'men',
    riderId: normalAeroRider.id,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });

  const cdaAtT1 = getEffectiveCda({
    ...normalCareer.playerStats,
    teamAeroBonus: TEAM_TIER_AERO_BONUS[1],
  });
  const cdaAtT3 = getEffectiveCda({
    ...normalCareer.playerStats,
    teamAeroBonus: TEAM_TIER_AERO_BONUS[3],
  });
  assert.ok(
    Math.abs((cdaAtT3 - cdaAtT1) - 0.008) < 0.0005,
    `Tier 3 (${cdaAtT3}) - Tier 1 (${cdaAtT1}) should equal +0.008 m²`
  );
});

test('Team-rank DS Trust calibration maps #1, #2-3, #4-6, and #7+ to documented bands', () => {
  const byTeam = new Map<string, typeof PRO_ROSTER>();
  for (const r of PRO_ROSTER) {
    const arr = byTeam.get(r.team) ?? [];
    arr.push(r);
    byTeam.set(r.team, arr);
  }
  const bigTeam = Array.from(byTeam.entries()).find(([, members]) => members.length >= 10);
  assert.ok(bigTeam, 'Expected a Men team with >= 10 riders');

  const ranked = [...bigTeam[1]].sort(
    (a, b) => calculateRiderRating(b, 'mens').rating - calculateRiderRating(a, 'mens').rating
  );

  const s1 = deriveExistingProTeamStanding(ranked[0], PRO_ROSTER, 'men');
  assert.equal(s1.teamRank, 1);
  assert.ok(s1.startingDsTrust >= 75 && s1.startingDsTrust <= 85, `Rank 1 trust ${s1.startingDsTrust}`);
  assert.equal(s1.startingRole, 'leader');

  const s2 = deriveExistingProTeamStanding(ranked[1], PRO_ROSTER, 'men');
  assert.equal(s2.teamRank, 2);
  assert.ok(s2.startingDsTrust >= 48 && s2.startingDsTrust <= 62, `Rank 2 trust ${s2.startingDsTrust}`);
  assert.equal(s2.startingRole, 'secondary-leader');

  const s3 = deriveExistingProTeamStanding(ranked[2], PRO_ROSTER, 'men');
  assert.equal(s3.teamRank, 3);
  assert.ok(s3.startingDsTrust >= 48 && s3.startingDsTrust <= 62, `Rank 3 trust ${s3.startingDsTrust}`);
  assert.equal(s3.startingRole, 'secondary-leader');

  const s5 = deriveExistingProTeamStanding(ranked[4], PRO_ROSTER, 'men');
  assert.equal(s5.teamRank, 5);
  assert.ok(s5.startingDsTrust >= 30 && s5.startingDsTrust <= 42, `Rank 5 trust ${s5.startingDsTrust}`);

  const s9 = deriveExistingProTeamStanding(ranked[8], PRO_ROSTER, 'men');
  assert.equal(s9.teamRank, 9);
  assert.ok(s9.startingDsTrust >= 18 && s9.startingDsTrust <= 28, `Rank 9 trust ${s9.startingDsTrust}`);
  assert.equal(s9.startingRole, 'domestique');
});

test('Womens seeded age sync clears player delta and survives 5 off-season world ticks intact', () => {
  const startYear = 2026;
  const target = WOMENS_PRO_ROSTER[0];
  const expectedSeeded = seedUniformRosterAgesIfNeeded(
    WOMENS_PRO_ROSTER,
    startYear * 131 + 7919
  );
  const career = createExistingProCareer({
    slotId: 'career-slot-0',
    division: 'women',
    riderId: target.id,
    baseRoster: WOMENS_PRO_ROSTER,
    startYear,
  });

  const expectedAge = expectedSeeded[target.id]?.age ?? target.age;
  assert.equal(career.age, expectedAge);
  assert.ok(career.age >= 19 && career.age <= 34);
  assert.equal(career.worldRosterOverlay.deltas[target.id], undefined);

  // Elite riders (rating >= 85) must be clamped to prime 24-31 to prevent U23 growth stacking
  const eliteWomen = WOMENS_PRO_ROSTER.filter((r) => {
    const rating =
      typeof r.rating === 'number' && Number.isFinite(r.rating) && r.rating > 0
        ? r.rating
        : calculateRiderRating(r, 'womens').rating;
    return rating >= 85;
  });
  assert.ok(
    eliteWomen.some((r) => r.id === 'wpro-demi-vollering'),
    'Expected wpro-demi-vollering among elite Women riders'
  );
  for (const r of eliteWomen) {
    const seededAge = expectedSeeded[r.id]?.age ?? r.age;
    assert.ok(
      seededAge >= 24 && seededAge <= 31,
      `Elite rider ${r.name} (${r.rating}) seeded at age ${seededAge}, expected 24-31`
    );
  }

  let overlay = career.worldRosterOverlay;
  for (let i = 1; i <= 5; i++) {
    const res = runOffSeasonWorldTick(
      WOMENS_PRO_ROSTER,
      overlay,
      career.playerRiderId,
      startYear + i,
      9000 + i * 37
    );
    overlay = res.nextOverlay;

    assert.equal(
      res.news.retired.some((r) => r.id === career.playerRiderId),
      false,
      `Player must never be retired by AI in season +${i}`
    );
    assert.equal(
      res.news.transfers.some((t) => t.id === career.playerRiderId),
      false,
      `Player must never be transferred by AI in season +${i}`
    );
    assert.equal(
      overlay.deltas[career.playerRiderId],
      undefined,
      `Player must never receive an AI delta in season +${i}`
    );

    const world = materializeWorldRoster(WOMENS_PRO_ROSTER, overlay, {
      ...career,
      age: career.age + i,
    });
    assert.equal(world.length, WOMENS_PRO_ROSTER.length);
    assert.equal(world.filter((r) => r.id === career.playerRiderId).length, 1);
  }
});

test('Existing Pro storage and cloudSync round-trip cleanly with legacy careerOriginMode fallback', () => {
  const storage = createMemoryStorage();
  const proCareer = createExistingProCareer({
    slotId: 'career-slot-0',
    division: 'men',
    riderId: PRO_ROSTER[0].id,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });

  saveCareerSlot(0, proCareer, storage);
  const loaded = loadCareerSlots(storage);
  assert.ok(loaded[0]);
  assert.equal(loaded[0].careerOriginMode, 'existing-pro');
  assert.equal(loaded[0].playerRiderId, PRO_ROSTER[0].id);
  assert.equal(getCareerSlotSummary(loaded[0], 0).careerOriginMode, 'existing-pro');

  const bundle = collectLocalCloudSaveBundle(storage);
  assert.equal(bundle.careerSlots?.[0]?.careerOriginMode, 'existing-pro');

  const restoredStorage = createMemoryStorage();
  applyCloudSaveBundleToLocalStorage(bundle, restoredStorage);
  const restored = loadCareerSlots(restoredStorage);
  assert.equal(restored[0]?.careerOriginMode, 'existing-pro');

  // Simulate legacy Step 4/5 save without careerOriginMode
  const legacyCustom = createNewCareer({
    slotId: 'career-slot-1',
    division: 'women',
    playerName: 'Legacy Rider',
    nationality: 'FRA',
    phenotype: 'Climber',
    originTier: 'continental_neopro',
    heightCm: 166,
    weightKg: 55,
    baseRoster: WOMENS_PRO_ROSTER,
    startYear: 2026,
  });
  const legacyRaw = { ...legacyCustom } as Record<string, unknown>;
  delete legacyRaw.careerOriginMode;

  const legacyStorage = createMemoryStorage();
  legacyStorage.setItem(
    CAREER_SLOTS_STORAGE_KEY,
    JSON.stringify([null, legacyRaw, null])
  );
  const legacyLoaded = loadCareerSlots(legacyStorage);
  assert.equal(legacyLoaded[1]?.careerOriginMode, 'custom');

  const legacyBundle: Partial<CloudSaveBundle> = {
    careerSlots: [null, legacyRaw as unknown as CareerSaveState, null],
  };
  const extracted = extractCareerSlotsFromBundle(
    legacyBundle as Pick<CloudSaveBundle, 'careerSlots'>
  );
  assert.equal(extracted[1]?.careerOriginMode, 'custom');
});

test('Sample Existing Pro initialization table (4 archetypes)', () => {
  const menPreviews = getExistingProPreviewList('men', PRO_ROSTER, 2026);
  const womenPreviews = getExistingProPreviewList('women', WOMENS_PRO_ROSTER, 2026);

  const t1Captain = menPreviews.find((p) => p.teamTier === 1 && p.teamRank === 1);
  const u23Prospect = menPreviews.find((p) => p.age <= 23 && p.teamTier <= 2);
  const t3Domestique = menPreviews.find((p) => p.teamTier === 3 && p.teamRank >= 7);
  const womenPro = womenPreviews.find((p) => p.teamTier === 1 && p.teamRank === 1);

  assert.ok(t1Captain && u23Prospect && t3Domestique && womenPro);

  const rows = [
    { label: "Men's Tier 1 Captain", div: 'men' as const, roster: PRO_ROSTER, item: t1Captain },
    { label: "Men's U23 Prospect", div: 'men' as const, roster: PRO_ROSTER, item: u23Prospect },
    { label: "Men's Tier 3 Domestique", div: 'men' as const, roster: PRO_ROSTER, item: t3Domestique },
    { label: "Women's Pro", div: 'women' as const, roster: WOMENS_PRO_ROSTER, item: womenPro },
  ].map(({ label, div, roster, item }) => {
    const c = createExistingProCareer({
      slotId: 'career-slot-0',
      division: div,
      riderId: item.id,
      baseRoster: roster,
      startYear: 2026,
    });
    return {
      Archetype: label,
      Name: c.playerName,
      Team: `${c.currentTeam} (T${c.currentTeamTier})`,
      Rank: `#${item.teamRank}/${item.teamSize}`,
      Age: c.age,
      Rating: item.rating.toFixed(1),
      EffectiveCdA: getEffectiveCda(c.playerStats).toFixed(3),
      StartingRole: item.startingRole,
      DsTrust: c.dsTrust,
    };
  });

  console.log('\n--- Existing Pro Sample Initialization Table ---');
  for (const row of rows) {
    console.log(
      `${row.Archetype} | ${row.Name} | ${row.Team} | ${row.Rank} | Age ${row.Age} | ${row.Rating} | CdA ${row.EffectiveCdA} | ${row.StartingRole} | Trust ${row.DsTrust}`
    );
  }
});
