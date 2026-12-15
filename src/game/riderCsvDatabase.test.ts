/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRiderCsvFilename,
  PHENOTYPE_GUIDE_ENTRIES,
  serializeDivisionRosterToCsv,
  verifyAndParseRiderCsv,
} from "./riderCsvDatabase.ts";
import {
  getDefaultRosterForDivision,
  getRosterForDivision,
  getTeamPalette,
  isCustomRosterActiveForDivision,
  resetDivisionRosterToDefault,
  setCustomRosterForDivision,
  setCustomTeamPaletteForDivision,
} from "./roster.ts";

test("serializeDivisionRosterToCsv and verifyAndParseRiderCsv round-trip Men's and Women's default rosters cleanly", () => {
  for (const division of ["mens", "womens"] as const) {
    resetDivisionRosterToDefault(division);
    const defaultRoster = getDefaultRosterForDivision(division);
    const csv = serializeDivisionRosterToCsv(division);

    assert.ok(
      csv.startsWith(
        "id,name,team,nationality,dob,age,phenotype,critical_power,weight_kg,team_jersey_hex,team_accent_hex,team_helmet_hex,rating,five_min_power_w,compound_score,max_sprint_w,w_prime_j,height_cm,cda"
      )
    );
    const report = verifyAndParseRiderCsv(csv, division);

    assert.equal(report.isValid, true, `Expected ${division} default CSV to verify cleanly: ${report.errors.join("; ")}`);
    assert.equal(report.errors.length, 0);
    assert.equal(report.riders.length, defaultRoster.length);
    assert.equal(report.newTeamsCount, 0);
    assert.ok(report.fullTeamsCount > 10);
    assert.equal(report.riders[0].id, defaultRoster[0].id);
    assert.equal(report.riders[0].name, defaultRoster[0].name);
    assert.equal(report.riders[0].criticalPower, defaultRoster[0].criticalPower);
    assert.equal(report.riders[0].wPrimeJoules, defaultRoster[0].wPrimeJoules);
    assert.equal(report.riders[0].maxSprintPower, defaultRoster[0].maxSprintPower);
    assert.equal(report.riders[0].cda, defaultRoster[0].cda);
  }
});

test("verifyAndParseRiderCsv detects new custom teams, custom hex kit colors, and flags warnings for <5 rider teams & unknown phenotypes", () => {
  const sampleCsv = [
    "name,team,nationality,dob,age,phenotype,critical_power,weight_kg,team_jersey_hex,team_accent_hex,team_helmet_hex",
    "Eddy Merckx,Molteni Arcore,BEL,1945-06-17,27,GC/Climber/Sprinter/Time Trialist,465,72,#c2410c,#fde047,#1e293b",
    "Bernard Hinault,Renault Elf,FRA,1954-11-14,26,GC/Puncheur/Time Trialist,455,68,#eab308,#111827,#eab308",
    "Greg LeMond,Renault Elf,USA,1961-06-26,25,GC/Time Trialist,450,68,#eab308,#111827,#eab308",
    "Laurent Fignon,Renault Elf,FRA,1960-08-12,24,GC/Climber,446,67,#eab308,#111827,#eab308",
    "Charly Mottet,Renault Elf,FRA,1962-12-16,24,Climber/Rouleur,430,66,#eab308,#111827,#eab308",
    "Marc Madiot,Renault Elf,FRA,1959-04-16,26,Classics/Rouleur,425,71,#eab308,#111827,#eab308",
    "Mystery Rider,Molteni Arcore,ITA,1999-01-01,25,SuperAeroWizard,410,65,#c2410c,#fde047,#1e293b",
  ].join("\n");

  const report = verifyAndParseRiderCsv(sampleCsv, "mens");
  assert.equal(report.isValid, true);
  assert.equal(report.riders.length, 7);
  assert.equal(report.newTeamsCount, 2);
  assert.equal(report.fullTeamsCount, 1); // Renault Elf has 5 riders
  assert.equal(report.smallTeamsCount, 1); // Molteni Arcore has 2 riders

  assert.deepEqual(report.customPalettes["Molteni Arcore"], {
    jersey: "#c2410c",
    accent: "#fde047",
    helmet: "#1e293b",
  });
  assert.deepEqual(report.customPalettes["Renault Elf"], {
    jersey: "#eab308",
    accent: "#111827",
    helmet: "#eab308",
  });

  // Should warn about unrecognized phenotype "SuperAeroWizard" and Molteni Arcore having < 5 riders
  assert.ok(
    report.warnings.some((w) => w.includes("SuperAeroWizard")),
    "Expected warning for unknown phenotype tag"
  );
  assert.ok(
    report.warnings.some((w) => w.includes('Team "Molteni Arcore" has 2 riders')),
    "Expected warning for team with < 5 riders"
  );
});

test("verifyAndParseRiderCsv reports blocking errors for out-of-range critical_power or weight_kg", () => {
  const badCsv = [
    "name,team,nationality,phenotype,critical_power,weight_kg",
    "Valid Rider,Team Alpha,USA,GC,410,65",
    "Too High CP,Team Alpha,USA,GC,950,65",
    "Too Low Weight,Team Alpha,USA,Climber,380,22",
  ].join("\n");

  const report = verifyAndParseRiderCsv(badCsv, "mens");
  assert.equal(report.isValid, false);
  assert.equal(report.errors.length, 2);
  assert.ok(report.errors[0].includes("Invalid critical_power"));
  assert.ok(report.errors[1].includes("Invalid weight_kg"));
});

test("setCustomRosterForDivision activates custom roster and team colors, and resetDivisionRosterToDefault restores official defaults", () => {
  resetDivisionRosterToDefault("womens");
  assert.equal(isCustomRosterActiveForDivision("womens"), false);
  const originalCount = getRosterForDivision("womens").length;

  const customCsv = [
    "name,team,nationality,dob,age,phenotype,critical_power,weight_kg,team_jersey_hex,team_accent_hex,team_helmet_hex",
    "Annemiek van Vleuten,Movistar Legends,NED,1982-10-08,39,GC/Climber/Time Trialist,348,62,#0284c7,#38bdf8,#0c4a6e",
    "Anna van der Breggen,SD Worx Legends,NED,1990-04-18,34,GC/Climber/Puncheur,342,60,#9333ea,#f472b6,#581c87",
  ].join("\n");

  const report = verifyAndParseRiderCsv(customCsv, "womens");
  assert.equal(report.isValid, true);

  setCustomRosterForDivision("womens", report.riders, report.customPalettes);
  assert.equal(isCustomRosterActiveForDivision("womens"), true);
  assert.equal(getRosterForDivision("womens").length, 2);
  assert.equal(getTeamPalette("Movistar Legends", "womens").jersey, "#0284c7");

  setCustomTeamPaletteForDivision("womens", "Movistar Legends", {
    jersey: "#16a34a",
    accent: "#fef08a",
    helmet: "#14532d",
  });
  assert.equal(getTeamPalette("Movistar Legends", "womens").jersey, "#16a34a");

  resetDivisionRosterToDefault("womens");
  assert.equal(isCustomRosterActiveForDivision("womens"), false);
  assert.equal(getRosterForDivision("womens").length, originalCount);
  assert.equal(buildRiderCsvFilename("womens"), "womens-worldtour-riders.csv");
  assert.equal(PHENOTYPE_GUIDE_ENTRIES.length, 6);
});
