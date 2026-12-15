/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildDefaultStageRaceTeamSelection,
  computeColorDeltaE,
  calculateRiderRating,
  computeKitDistance,
  createConfiguredPeloton,
  createCustomTeamPeloton,
  getDefaultPlayerRiderId,
  getRosterForDivision,
  getTeamPalette,
  getWorldTourTeamSummaries,
  OFFICIAL_PHENOTYPES,
  resolveRiderCda,
  resolveRiderWPrimeJoules,
  searchProRiders,
} from './roster.ts';
import { PRO_ROSTER } from './rosterData.ts';
import {
  WOMENS_PRO_ROSTER,
  WOMENS_TEAM_COLOR_PALETTES,
} from './womensRosterData.ts';
import {
  clearStageRace,
  createTourLockedRosterFromTeamSelection,
  getDefaultTourPresetForDivision,
  getStageRaceSaveKey,
  inferTourDivision,
  loadStageRace,
  saveStageRace,
  TOUR_DE_FRANCE_FEMMES_2026_PRESET,
} from './stageRace.ts';
import { StageRaceSaveData } from './types.ts';

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

test('Women roster CSV parity: all 332 CSV riders exist in WOMENS_PRO_ROSTER with single phenotypes, base stats, and /32 + CdA ratings', () => {
  const csvPath = path.resolve('public/assets/aistudio/Womens_tour_fa981462.csv');
  const rawCsv = fs.readFileSync(csvPath, 'utf8').trim();
  const lines = rawCsv.split(/\r?\n/).slice(1).filter((l) => l.trim().length > 0);

  assert.equal(lines.length, 332);
  assert.equal(WOMENS_PRO_ROSTER.length, 332);
  assert.equal(getRosterForDivision('womens').length, 332);
  assert.equal(getRosterForDivision('mens').length, PRO_ROSTER.length);
  const officialSet = new Set<string>(OFFICIAL_PHENOTYPES);

  for (let i = 0; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const csvName = cols[0].trim();
    const csvTeam = cols[1].trim();
    const csvCp = Number(cols[2]);
    const csvWeight = Number(cols[3]);
    const rider = WOMENS_PRO_ROSTER[i];

    assert.ok(rider, `Missing rider at row ${i}`);
    assert.ok(rider.id.startsWith('wpro-'), `ID ${rider.id} should begin with wpro-`);
    assert.ok(
      officialSet.has(rider.phenotype),
      `Women rider ${rider.name} must carry 1 official phenotype (got "${rider.phenotype}")`
    );
    assert.ok(
      typeof rider.wPrimeJoules === 'number' && rider.wPrimeJoules > 10000,
      `Missing hardcoded wPrimeJoules for ${rider.name}`
    );
    assert.ok(
      typeof rider.maxSprintPower === 'number' && rider.maxSprintPower > rider.criticalPower,
      `Missing hardcoded maxSprintPower for ${rider.name}`
    );
    assert.ok(
      typeof rider.cda === 'number' && rider.cda > 0.18 && rider.cda < 0.36,
      `Missing hardcoded cda for ${rider.name}`
    );

    // CSV stores "LASTNAME Firstname" (or "VAN DER BREGGEN Anna"); verify all name tokens match
    for (const token of csvName.toLowerCase().split(/\s+/).filter(Boolean)) {
      assert.ok(
        rider.name.toLowerCase().includes(token),
        `Expected rider.name "${rider.name}" to contain token "${token}" from "${csvName}"`
      );
    }
    assert.equal(rider.criticalPower, csvCp);
    assert.equal(rider.weightKg, csvWeight);
    assert.equal(rider.team, csvTeam);

    // Verify exact Women's formula:
    // 5m = CP + (W'/300), Compound = (5m)^2 / weightKg, Rating = (Compound / 32) + (0.285 - CdA) * 100
    const wPrime = resolveRiderWPrimeJoules(rider);
    const cda = resolveRiderCda(rider);
    const fiveMin = rider.criticalPower + wPrime / 300;
    const compound = (fiveMin * fiveMin) / rider.weightKg;
    const expectedRating = Math.round((compound / 32 + (0.285 - cda) * 100) * 10) / 10;
    const computed = calculateRiderRating(rider, 'womens');
    assert.equal(computed.compoundDivisor, 32);
    assert.equal(computed.rating, expectedRating);
  }
});

test('Team Rating (Top-4 Default Avg for Mens & Womens, plus explicit squad sizes) computes accurately and sorts teams descending', () => {
  for (const division of ['mens', 'womens'] as const) {
    const squadSize = 4;
    const roster = getRosterForDivision(division);
    const summaries = getWorldTourTeamSummaries(undefined, division);
    assert.ok(summaries.length >= 18, `Expected at least 18 teams for ${division}`);

    for (let i = 0; i < summaries.length; i++) {
      const s = summaries[i];
      const teamRiders = roster
        .filter((r) => r.team === s.teamName)
        .map((r) => calculateRiderRating(r, division).rating)
        .sort((a, b) => b - a);
      const topSquad = teamRiders.slice(0, squadSize);
      const rawSum = topSquad.reduce((acc, v) => acc + v, 0);
      const expectedSum = Math.round(rawSum * 10) / 10;
      const expectedAvg = Math.round((rawSum / topSquad.length) * 10) / 10;

      assert.equal(s.squadSize, squadSize);
      assert.equal(s.teamRating, expectedAvg, `Top ${squadSize} avg mismatch for ${division} team ${s.teamName}`);
      assert.equal(s.topSquadSumRating, expectedSum, `Top ${squadSize} sum mismatch for ${division} team ${s.teamName}`);
      assert.equal(s.top5AvgRating, expectedAvg);
      assert.equal(s.riderCount, teamRiders.length);

      if (i > 0) {
        assert.ok(
          summaries[i - 1].teamRating >= s.teamRating,
          `${division} teams not sorted desc by teamRating at index ${i}`
        );
      }
    }
  }

  // Explicit 7-rider Women's summary calculation still computes Top-7 averages accurately
  const womens7Summaries = getWorldTourTeamSummaries(7, 'womens');
  assert.ok(womens7Summaries.length >= 18);
  assert.equal(womens7Summaries[0].squadSize, 7);
  assert.ok(womens7Summaries[0].teamRating > 60);
});

test('Womens team color palettes cover all 28 CSV teams without clashing on the road', () => {
  const womensTeams = Array.from(new Set(WOMENS_PRO_ROSTER.map((r) => r.team)));
  for (const teamName of womensTeams) {
    assert.ok(
      WOMENS_TEAM_COLOR_PALETTES[teamName],
      `Missing palette for women's team: ${teamName}`
    );
    const pal = getTeamPalette(teamName, 'womens');
    assert.match(pal.jersey, /^#[0-9a-fA-F]{6}$/);
    assert.match(pal.accent, /^#[0-9a-fA-F]{6}$/);
    assert.match(pal.helmet, /^#[0-9a-fA-F]{6}$/);
  }

  // Check pairwise jersey perceptual DeltaE across all main 5+ rider squads
  const mainTeams = getWorldTourTeamSummaries(5, 'womens').map((s) => s.teamName);
  assert.equal(mainTeams.length, 26);

  for (let i = 0; i < mainTeams.length; i++) {
    for (let j = i + 1; j < mainTeams.length; j++) {
      const p1 = getTeamPalette(mainTeams[i], 'womens');
      const p2 = getTeamPalette(mainTeams[j], 'womens');
      const jerseyDeltaE = computeColorDeltaE(p1.jersey, p2.jersey);
      const kitDist = computeKitDistance(p1, p2);
      assert.ok(
        jerseyDeltaE >= 15.0,
        `Women's teams "${mainTeams[i]}" (${p1.jersey}) and "${mainTeams[j]}" (${p2.jersey}) jersey DeltaE too close: ${jerseyDeltaE.toFixed(1)}`
      );
      assert.ok(
        kitDist >= 15.0,
        `Women's teams "${mainTeams[i]}" and "${mainTeams[j]}" kit distance too close: ${kitDist}`
      );
    }
  }
});

test('Womens peloton creation and search operate strictly inside WOMENS_PRO_ROSTER', () => {
  const defaultWomensId = getDefaultPlayerRiderId('womens');
  assert.equal(defaultWomensId, 'wpro-demi-vollering');

  const searchRes = searchProRiders('Vollering', 'all', 'rating', 'womens');
  assert.equal(searchRes[0]?.id, defaultWomensId);

  const womensRosterKeys = new Set(WOMENS_PRO_ROSTER.map((r) => `${r.name}::${r.team}`));
  for (const makeup of ['grand-tour', 'rivals', 'random', 'team'] as const) {
    const peloton = createConfiguredPeloton({
      playerRiderId: defaultWomensId,
      pelotonSize: 25,
      makeup,
      division: 'womens',
    });
    assert.ok(peloton.length >= (makeup === 'team' ? 24 : 25));
    assert.ok(
      peloton.every((r) => (r.isPlayer ? r.id === 'player' : r.id.startsWith('wpro-'))),
      `Non-women AI rider in ${makeup} peloton`
    );
    assert.ok(
      peloton.every((r) => womensRosterKeys.has(`${r.name}::${r.team}`)),
      `All riders in ${makeup} peloton must belong to WOMENS_PRO_ROSTER`
    );
    const player = peloton.find((r) => r.isPlayer);
    assert.ok(player && player.name === 'Demi Vollering');
  }

  const sel = buildDefaultStageRaceTeamSelection(defaultWomensId, 'womens');
  assert.equal(sel.division, 'womens');
  assert.equal(sel.riderIds.length, 4);
  const customPeloton = createCustomTeamPeloton(sel, 'womens');
  assert.equal(customPeloton.length, 24);
  const distinctTeams = new Set(customPeloton.map((r) => r.team));
  assert.equal(distinctTeams.size, 6);
  assert.equal(customPeloton.filter((r) => r.isPlayer).length, 1);
  assert.ok(
    customPeloton.every((r) => r.id.startsWith('wpro-')),
    'Custom team peloton preserves wpro- IDs for all 24 riders'
  );
  assert.ok(
    customPeloton.every((r) => womensRosterKeys.has(`${r.name}::${r.team}`)),
    'All riders in custom team peloton must belong to WOMENS_PRO_ROSTER'
  );
});

test('Mens and Womens Stage Race saves are completely isolated in storage', () => {
  const storage = new MemoryStorage();
  assert.notEqual(getStageRaceSaveKey('mens'), getStageRaceSaveKey('womens'));

  const mensDefaultTour = getDefaultTourPresetForDivision('mens');
  const mensSel = buildDefaultStageRaceTeamSelection(getDefaultPlayerRiderId('mens'), 'mens');
  const mensLocked = createTourLockedRosterFromTeamSelection(mensSel, 'mens');
  const mensSave: StageRaceSaveData = {
    version: 1,
    division: 'mens',
    tour: mensDefaultTour,
    currentStageIndex: 1,
    phase: 'between-stages',
    playerRiderId: mensSel.riderIds[0],
    teamSelection: mensSel,
    difficulty: 'normal',
    lockedRoster: mensLocked.lockedRoster,
    riderStats: mensLocked.initialStats,
    completedStages: [],
    updatedAt: 1000,
  };

  const womensSel = buildDefaultStageRaceTeamSelection(getDefaultPlayerRiderId('womens'), 'womens');
  const womensLocked = createTourLockedRosterFromTeamSelection(womensSel, 'womens');
  const womensSave: StageRaceSaveData = {
    version: 1,
    division: 'womens',
    tour: TOUR_DE_FRANCE_FEMMES_2026_PRESET,
    currentStageIndex: 2,
    phase: 'between-stages',
    playerRiderId: womensSel.riderIds[0],
    teamSelection: womensSel,
    difficulty: 'hard',
    lockedRoster: womensLocked.lockedRoster,
    riderStats: womensLocked.initialStats,
    completedStages: [],
    updatedAt: 2000,
  };

  saveStageRace(mensSave, 'mens', storage);
  saveStageRace(womensSave, 'womens', storage);

  const loadedMens = loadStageRace('mens', storage);
  const loadedWomens = loadStageRace('womens', storage);
  assert.ok(loadedMens && loadedWomens);
  assert.equal(loadedMens.tour.id, mensDefaultTour.id);
  assert.equal(loadedMens.currentStageIndex, 1);
  assert.equal(inferTourDivision(loadedMens), 'mens');

  assert.equal(loadedWomens.tour.id, TOUR_DE_FRANCE_FEMMES_2026_PRESET.id);
  assert.equal(loadedWomens.currentStageIndex, 2);
  assert.equal(inferTourDivision(loadedWomens), 'womens');

  clearStageRace('mens', storage);
  assert.equal(loadStageRace('mens', storage), null);
  assert.ok(loadStageRace('womens', storage), 'Clearing Mens save must not clear Womens save');

  assert.ok(getDefaultTourPresetForDivision('mens').stages.length >= 1);
  assert.equal(getDefaultTourPresetForDivision('womens').id, TOUR_DE_FRANCE_FEMMES_2026_PRESET.id);
});
