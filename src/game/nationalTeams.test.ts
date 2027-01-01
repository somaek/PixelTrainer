/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  getAllDatabaseCountryCodes,
  getMaxWorldChampionshipsPelotonSize,
  getNationalTeamDisplayName,
  NATIONAL_CHAMPIONSHIPS_MAX_RIDERS,
  NATIONAL_CHAMPIONSHIPS_MIN_RIDERS,
  NATIONAL_KIT_MIN_DELTA_E,
  NATIONAL_KIT_MIN_DISTANCE,
  NATIONAL_TEAM_JERSEY_PALETTES,
  resolveClashFreeNationalPalettes,
  WORLD_CHAMPIONSHIPS_MAX_PER_COUNTRY,
} from "./nationalTeams.ts";
import {
  buildDefaultWorldChampionshipsTeamSelection,
  buildWorldChampionshipsTeamSelectionForCountry,
  calculateRiderRating,
  clampWorldChampionshipsPelotonSize,
  computeColorDeltaE,
  computeKitDistance,
  createConfiguredPeloton,
  createWorldChampionshipsPeloton,
  getCountryRiderCount,
  getNationalTeamSummaries,
  getRosterForDivision,
  getTeamPalette,
  setPlayerDomestiqueMode,
} from "./roster.ts";
import { buildLockedRosterFromRiders, restoreSavedRideRiders, SavedSingleRideData } from "./savedEvents.ts";
import { PRO_ROSTER } from "./rosterData.ts";
import { WOMENS_PRO_ROSTER } from "./womensRosterData.ts";
import { getActiveRoute } from "./track.ts";
import { buildMidStageSnapshot } from "./stageRace.ts";

test("National team jersey registry covers exact 54 countries in Men's + Women's databases (no missing, no extra)", () => {
  const dbCountries = getAllDatabaseCountryCodes();
  const paletteCountries = Object.keys(NATIONAL_TEAM_JERSEY_PALETTES).sort();

  assert.equal(dbCountries.length, 54, "Expected 54 unique country codes across rosters");
  assert.deepEqual(
    paletteCountries,
    dbCountries,
    "NATIONAL_TEAM_JERSEY_PALETTES must strictly match database country codes"
  );

  // Verify iconic colors requested by user: NED = Orange, BEL = Sky Blue
  assert.equal(NATIONAL_TEAM_JERSEY_PALETTES.NED.primary.jersey, "#F97316");
  assert.equal(NATIONAL_TEAM_JERSEY_PALETTES.BEL.primary.jersey, "#38BDF8");
});

test("World Championships fills requested peloton size by top global quality, caps every country at 5, varies team sizes, and has zero jersey clashes", () => {
  for (const division of ["mens", "womens"] as const) {
    const roster = getRosterForDivision(division);
    const defaultPlayer = roster[0];
    const maxSize = getMaxWorldChampionshipsPelotonSize(division);

    for (const reqSize of [25, 50, 100, maxSize]) {
      const targetSize = clampWorldChampionshipsPelotonSize(reqSize, division);
      const sel = buildDefaultWorldChampionshipsTeamSelection(
        defaultPlayer.id,
        division,
        targetSize
      );
      const peloton = createWorldChampionshipsPeloton(sel, targetSize, division);

      assert.equal(
        peloton.length,
        targetSize,
        `${division} World Champs size ${targetSize} should match exact peloton length`
      );

      // Every rider races in team mode under their national team name
      assert.ok(peloton.every((r) => r.raceMode === "team"));
      assert.equal(peloton.filter((r) => r.isPlayer).length, 1);

      // Count riders per country and collect assigned kits per country
      const counts = new Map<string, number>();
      const kitsByCountry = new Map<string, { jersey: string; accent: string; helmet: string }>();
      for (const r of peloton) {
        const code = (r.nationality || "").toUpperCase();
        counts.set(code, (counts.get(code) || 0) + 1);
        assert.equal(r.team, getNationalTeamDisplayName(code));

        const existingKit = kitsByCountry.get(code);
        if (existingKit) {
          assert.equal(r.jerseyColor, existingKit.jersey);
          assert.equal(r.accentColor, existingKit.accent);
          assert.equal(r.helmetColor, existingKit.helmet);
        } else {
          kitsByCountry.set(code, {
            jersey: r.jerseyColor,
            accent: r.accentColor,
            helmet: r.helmetColor,
          });
        }
      }

      // Strict cap of 5 riders per country
      for (const [code, cnt] of counts.entries()) {
        assert.ok(
          cnt <= WORLD_CHAMPIONSHIPS_MAX_PER_COUNTRY,
          `${division} country ${code} exceeded cap of 5 (${cnt})`
        );
      }

      // Varying team sizes should appear in 50+ peloton
      if (targetSize >= 50) {
        const distinctSizes = new Set(counts.values());
        assert.ok(
          distinctSizes.size >= 2,
          `${division} World Champs (${targetSize}) should have varying national team sizes`
        );
      }

      // Pairwise perceptual clash check across ALL competing countries on the start line
      const activeCodes = Array.from(kitsByCountry.keys());
      for (let i = 0; i < activeCodes.length; i++) {
        for (let j = i + 1; j < activeCodes.length; j++) {
          const kitA = kitsByCountry.get(activeCodes[i])!;
          const kitB = kitsByCountry.get(activeCodes[j])!;
          const deltaE = computeColorDeltaE(kitA.jersey, kitB.jersey);
          const kitDist = computeKitDistance(kitA, kitB);
          assert.ok(
            deltaE >= NATIONAL_KIT_MIN_DELTA_E,
            `${division} (${targetSize}) jersey clash between ${activeCodes[i]} (${kitA.jersey}) and ${activeCodes[j]} (${kitB.jersey}): DeltaE=${deltaE.toFixed(1)}`
          );
          assert.ok(
            kitDist >= NATIONAL_KIT_MIN_DISTANCE,
            `${division} (${targetSize}) kit clash between ${activeCodes[i]} and ${activeCodes[j]}: dist=${kitDist.toFixed(1)}`
          );
        }
      }
    }
  }
});

test("World Championships supports custom small-nation squads (<5 riders), NED orange / BEL sky blue, and Domestique Mode", () => {
  // Small country: Eritrea (ERI) in Men's has 4 riders
  const eriCount = getCountryRiderCount("ERI", "mens");
  assert.ok(eriCount >= 2 && eriCount < 5, `Expected ERI Men's count between 2 and 4, got ${eriCount}`);

  const eriSel = buildWorldChampionshipsTeamSelectionForCountry("ERI", "mens", undefined, 40);
  assert.equal(eriSel.riderIds.length, eriCount);
  const eriDomSel = setPlayerDomestiqueMode(eriSel, true);
  const eriPeloton = createWorldChampionshipsPeloton(eriDomSel, 40, "mens");
  assert.equal(eriPeloton.length, 40);
  const eriTeam = eriPeloton.filter((r) => r.nationality === "ERI");
  assert.equal(eriTeam.length, eriCount);
  assert.ok(eriTeam.every((r) => r.isUserTeam === true && r.team === "Eritrea"));
  const player = eriPeloton.find((r) => r.isPlayer)!;
  assert.equal(player.teamRole, "domestique");

  // Netherlands & Belgium keep their iconic Orange and Sky Blue primaries
  const nedBelPalettes = resolveClashFreeNationalPalettes(["NED", "BEL", "FRA", "ITA", "ESP", "SLO"]);
  assert.equal(nedBelPalettes.NED.jersey, "#F97316");
  assert.equal(nedBelPalettes.BEL.jersey, "#38BDF8");

  // Summaries include all active division countries
  const mensSummaries = getNationalTeamSummaries("mens");
  assert.equal(mensSummaries.length, new Set(PRO_ROSTER.map((r) => r.nationality)).size);
  const womensSummaries = getNationalTeamSummaries("womens");
  assert.equal(womensSummaries.length, new Set(WOMENS_PRO_ROSTER.map((r) => r.nationality)).size);
});

test("National Championships pulls up to top 50 from player's country, races independently, keeps trade-team jerseys, and does not pad small countries", () => {
  // Large country: France in Men's (84 pros -> capped at 50)
  const frenchPro = PRO_ROSTER.find((r) => r.nationality === "FRA")!;
  const fraPeloton = createConfiguredPeloton({
    playerRiderId: frenchPro.id,
    pelotonSize: 25, // Ignored in favor of top 50 nationals rule
    makeup: "national-championships",
    division: "mens",
  });

  assert.equal(fraPeloton.length, NATIONAL_CHAMPIONSHIPS_MAX_RIDERS);
  assert.ok(fraPeloton.every((r) => r.nationality === "FRA"));
  assert.ok(fraPeloton.every((r) => r.raceMode === "national-championships"));
  assert.equal(fraPeloton.filter((r) => r.isPlayer).length, 1);
  assert.equal(fraPeloton.filter((r) => r.isUserTeam).length, 1, "Independent racing: only player isUserTeam");

  // Verify regular trade-team jerseys are preserved
  for (const r of fraPeloton) {
    const expectedPalette = getTeamPalette(r.team || "", "mens");
    assert.equal(r.jerseyColor, expectedPalette.jersey);
  }

  // Verify opponents are the highest-rated compatriots
  const allFrenchOppRatings = PRO_ROSTER.filter(
    (p) => p.nationality === "FRA" && p.id !== frenchPro.id
  )
    .map((p) => calculateRiderRating(p).rating)
    .sort((a, b) => b - a);
  const cutoffRating = allFrenchOppRatings[48]; // 49th opponent
  const pickedOpps = fraPeloton.filter((r) => !r.isPlayer);
  assert.ok(
    pickedOpps.every((r) => (r.rating ?? 0) >= cutoffRating - 0.01),
    "All selected National Championships opponents must be from the top 49 compatriots"
  );

  // Small country: Slovenia in Men's (9 real pros + 3 deterministic domestic SLO riders = 12)
  const sloCount = getCountryRiderCount("SLO", "mens");
  assert.ok(sloCount > 1 && sloCount < NATIONAL_CHAMPIONSHIPS_MIN_RIDERS);
  const sloPro = PRO_ROSTER.find((r) => r.nationality === "SLO")!;
  const sloPeloton = createConfiguredPeloton({
    playerRiderId: sloPro.id,
    makeup: "national-championships",
    division: "mens",
  });
  assert.equal(sloPeloton.length, NATIONAL_CHAMPIONSHIPS_MIN_RIDERS);
  assert.ok(sloPeloton.every((r) => r.nationality === "SLO"));
  assert.equal(
    sloPeloton.filter((r) => r.id.startsWith("nat-dom-slo-mens-")).length,
    NATIONAL_CHAMPIONSHIPS_MIN_RIDERS - sloCount
  );

  // 1-rider nation (SWE Men's): 1 real pro + 11 domestic Swedish club riders, deterministic
  const swePro = PRO_ROSTER.find((r) => r.nationality === "SWE")!;
  const sweA = createConfiguredPeloton({
    playerRiderId: swePro.id,
    makeup: "national-championships",
    division: "mens",
  });
  const sweB = createConfiguredPeloton({
    playerRiderId: swePro.id,
    makeup: "national-championships",
    division: "mens",
  });
  assert.equal(sweA.length, NATIONAL_CHAMPIONSHIPS_MIN_RIDERS);
  assert.ok(sweA.every((r) => r.nationality === "SWE"));
  assert.equal(sweA.filter((r) => r.id.startsWith("nat-dom-swe-mens-")).length, 11);
  assert.deepEqual(
    sweA.filter((r) => r.id.startsWith("nat-dom-")).map((r) => `${r.id}:${r.name}`).sort(),
    sweB.filter((r) => r.id.startsWith("nat-dom-")).map((r) => `${r.id}:${r.name}`).sort()
  );

  // 2-rider nation (MEX Men's): both real pros + 10 domestic Mexican club riders
  const mexPros = PRO_ROSTER.filter((r) => r.nationality === "MEX");
  assert.equal(mexPros.length, 2);
  const mexPeloton = createConfiguredPeloton({
    playerRiderId: mexPros[0].id,
    makeup: "national-championships",
    division: "mens",
  });
  assert.equal(mexPeloton.length, NATIONAL_CHAMPIONSHIPS_MIN_RIDERS);
  assert.ok(mexPeloton.every((r) => r.nationality === "MEX"));
  assert.ok(mexPeloton.some((r) => r.id === mexPros[1].id));
  assert.equal(mexPeloton.filter((r) => r.id.startsWith("nat-dom-mex-mens-")).length, 10);

  // 1-rider nation (SLO Women's): 1 real pro + 11 domestic Slovenian club riders
  const sloWoman = WOMENS_PRO_ROSTER.find((r) => r.nationality === "SLO")!;
  const sloWomensNat = createConfiguredPeloton({
    playerRiderId: sloWoman.id,
    makeup: "national-championships",
    division: "womens",
  });
  assert.equal(sloWomensNat.length, NATIONAL_CHAMPIONSHIPS_MIN_RIDERS);
  assert.ok(sloWomensNat.every((r) => r.nationality === "SLO"));
  assert.equal(sloWomensNat.filter((r) => r.id.startsWith("nat-dom-slo-womens-")).length, 11);

  // Women's large country: Netherlands (68 pros -> capped at 50)
  const nedWoman = WOMENS_PRO_ROSTER.find((r) => r.nationality === "NED")!;
  const nedWomensNat = createConfiguredPeloton({
    playerRiderId: nedWoman.id,
    makeup: "national-championships",
    division: "womens",
  });
  assert.equal(nedWomensNat.length, NATIONAL_CHAMPIONSHIPS_MAX_RIDERS);
  assert.ok(nedWomensNat.every((r) => r.nationality === "NED"));
});

test("Saved single rides restore world-championships as team mode and national-championships as independent mode", () => {
  const belSel = buildWorldChampionshipsTeamSelectionForCountry("BEL", "mens", undefined, 30);
  const wcPeloton = createWorldChampionshipsPeloton(belSel, 30, "mens");
  const route = getActiveRoute();
  const snapshot = buildMidStageSnapshot({
    stageNumber: 1,
    elapsedSeconds: 120,
    winnerFinishTime: null,
    lastKomAnnounced: false,
    lastFinishAnnounced: false,
    allFinishedAnnounced: false,
    activeSectorId: route.sectors[0].id,
    tacticalStatusText: "In Peloton",
    feedStationsMeters: [],
    announcedFeedStations: new Set<number>(),
    playerTeamOrder: "sit-in",
    finishers: [],
    bannerCrossings: [],
    commentary: [],
    riders: wcPeloton,
  });

  const savedWc: SavedSingleRideData = {
    version: 1,
    id: "wc-test",
    kind: "single-race",
    division: "mens",
    makeup: "world-championships",
    difficulty: "normal",
    playerRiderId: wcPeloton.find((r) => r.isPlayer)!.id,
    playerName: wcPeloton.find((r) => r.isPlayer)!.name,
    teamName: "Belgium",
    route,
    lockedRoster: buildLockedRosterFromRiders(wcPeloton),
    snapshot,
    customTeamSelection: belSel,
    updatedAt: Date.now(),
  };

  const restoredWc = restoreSavedRideRiders(savedWc);
  assert.equal(restoredWc.length, 30);
  assert.ok(restoredWc.every((r) => r.raceMode === "team"));

  const natPeloton = createConfiguredPeloton({
    playerRiderId: PRO_ROSTER.find((r) => r.nationality === "SLO")!.id,
    makeup: "national-championships",
    division: "mens",
  });
  const natSnap = buildMidStageSnapshot({
    stageNumber: 1,
    elapsedSeconds: 90,
    winnerFinishTime: null,
    lastKomAnnounced: false,
    lastFinishAnnounced: false,
    allFinishedAnnounced: false,
    activeSectorId: route.sectors[0].id,
    tacticalStatusText: "In Peloton",
    feedStationsMeters: [],
    announcedFeedStations: new Set<number>(),
    playerTeamOrder: "sit-in",
    finishers: [],
    bannerCrossings: [],
    commentary: [],
    riders: natPeloton,
  });
  const savedNat: SavedSingleRideData = {
    version: 1,
    id: "nat-test",
    kind: "single-race",
    division: "mens",
    makeup: "national-championships",
    difficulty: "normal",
    playerRiderId: natPeloton.find((r) => r.isPlayer)!.id,
    playerName: natPeloton.find((r) => r.isPlayer)!.name,
    teamName: natPeloton.find((r) => r.isPlayer)!.team,
    route,
    lockedRoster: buildLockedRosterFromRiders(natPeloton),
    snapshot: natSnap,
    updatedAt: Date.now(),
  };
  const restoredNat = restoreSavedRideRiders(savedNat);
  assert.ok(restoredNat.every((r) => r.raceMode === "national-championships"));
});
