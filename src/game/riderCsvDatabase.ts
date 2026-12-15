/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { TourDivision } from "./types.ts";
import { ProRiderDefinition, PHENOTYPE_RULES, PhenotypeRule } from "./rosterData.ts";
import {
  calculateRiderRating,
  generateDeterministicTeamPalette,
  getDefaultTeamPalettesForDivision,
  getProRiderSprintPower,
  getRosterForDivision,
  getTeamPalette,
  resolveRiderCda,
  resolveRiderMaxSprintPower,
  resolveRiderWPrimeJoules,
  TeamKitPalette,
} from "./roster.ts";
import {
  estimateRiderHeightCm,
  getRiderHeightCm,
} from "./riderPhysique.ts";

export const RIDER_CSV_HEADERS = [
  "id",
  "name",
  "team",
  "nationality",
  "dob",
  "age",
  "phenotype",
  "critical_power",
  "weight_kg",
  "team_jersey_hex",
  "team_accent_hex",
  "team_helmet_hex",
  "rating",
  "five_min_power_w",
  "compound_score",
  "max_sprint_w",
  "w_prime_j",
  "height_cm",
  "cda",
] as const;

export interface VerifiedTeamSummary {
  teamName: string;
  riderCount: number;
  isNewTeam: boolean;
  palette: TeamKitPalette;
}

export interface RiderDatabaseVerificationReport {
  isValid: boolean;
  division: TourDivision;
  riders: ProRiderDefinition[];
  customPalettes: Record<string, TeamKitPalette>;
  teams: VerifiedTeamSummary[];
  newTeamsCount: number;
  fullTeamsCount: number;
  smallTeamsCount: number;
  avgRating: number;
  maxRating: number;
  errors: string[];
  warnings: string[];
}

export interface PhenotypeGuideEntry {
  key: string;
  label: string;
  tendency: string;
}

export const PHENOTYPE_GUIDE_ENTRIES: PhenotypeGuideEntry[] = Object.values(PHENOTYPE_RULES).map(
  (rule: PhenotypeRule) => ({
    key: rule.id,
    label: rule.name,
    tendency: rule.tendency || "Balanced tactical role; operates strictly on hardcoded base stats",
  })
);

function escapeCsvCell(value: string | number | undefined | null): string {
  const str = value === undefined || value === null ? "" : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function normalizeHexColor(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) {
    return `#${trimmed.toLowerCase()}`;
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

export function isValidHexColor(raw: string | undefined): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  return /^#?[0-9a-fA-F]{6}$/.test(trimmed) || /^#[0-9a-fA-F]{3}$/.test(trimmed);
}

export function buildRiderIdFromName(
  name: string,
  division: TourDivision,
  usedIds: Set<string>
): string {
  const prefix = division === "womens" ? "wpro-" : "pro-";
  const slug =
    name
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "rider";
  let candidate = `${prefix}${slug}`;
  let suffix = 2;
  while (usedIds.has(candidate)) {
    candidate = `${prefix}${slug}-${suffix}`;
    suffix++;
  }
  return candidate;
}

/**
 * Serializes a division's active (or provided) rider roster and team kit colors into an RFC-4180 CSV string.
 */
export function serializeDivisionRosterToCsv(
  division: TourDivision,
  ridersOverride?: ProRiderDefinition[],
  palettesOverride?: Record<string, TeamKitPalette>
): string {
  const riders = ridersOverride ?? getRosterForDivision(division);
  const lines: string[] = [RIDER_CSV_HEADERS.join(",")];

  for (const rider of riders) {
    const palette =
      palettesOverride?.[rider.team] ?? getTeamPalette(rider.team, division);
    const ratingInfo = calculateRiderRating(rider, division);
    const wPrimeJ = resolveRiderWPrimeJoules(rider);
    const sprintWatts = getProRiderSprintPower(rider);
    const cda = resolveRiderCda(rider);

    const row = [
      rider.id,
      rider.name,
      rider.team,
      rider.nationality,
      rider.dob,
      rider.age,
      rider.phenotype,
      rider.criticalPower,
      rider.weightKg,
      palette.jersey,
      palette.accent,
      palette.helmet,
      ratingInfo.rating.toFixed(1),
      ratingInfo.fiveMinutePower.toFixed(1),
      ratingInfo.compoundScore.toFixed(1),
      sprintWatts,
      wPrimeJ,
      getRiderHeightCm(rider),
      cda.toFixed(3),
    ].map(escapeCsvCell);

    lines.push(row.join(","));
  }

  return lines.join("\n");
}

export function buildRiderCsvFilename(division: TourDivision): string {
  return division === "womens"
    ? "womens-worldtour-riders.csv"
    : "mens-worldtour-riders.csv";
}

export function triggerCsvFileDownload(csvText: string, filename: string): void {
  if (typeof document === "undefined") return;
  const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.endsWith(".csv") ? filename : `${filename}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Parses an RFC-4180 CSV text string into rows of string cells.
 */
export function parseCsvRows(csvText: string): string[][] {
  const cleaned = csvText.replace(/^\uFEFF/, ""); // Strip UTF-8 BOM if present
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = "";
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    const next = cleaned[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentCell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentCell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        currentRow.push(currentCell);
        currentCell = "";
      } else if (ch === "\r" && next === "\n") {
        currentRow.push(currentCell);
        rows.push(currentRow);
        currentRow = [];
        currentCell = "";
        i++;
      } else if (ch === "\n" || ch === "\r") {
        currentRow.push(currentCell);
        rows.push(currentRow);
        currentRow = [];
        currentCell = "";
      } else {
        currentCell += ch;
      }
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell);
    rows.push(currentRow);
  }

  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}

function normalizeHeaderKey(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function computeAgeFromDob(dob: string, fallbackAge: number = 26): number {
  const match = /^(\d{4})/.exec((dob || "").trim());
  if (!match) return fallbackAge;
  const year = parseInt(match[1], 10);
  if (!Number.isFinite(year) || year < 1950 || year > 2020) return fallbackAge;
  return Math.max(17, Math.min(55, 2025 - year));
}

/**
 * Parses and verifies an uploaded Rider Database CSV for a target division.
 * Produces a comprehensive verification report with parsed riders, custom team kit colors,
 * hard errors, and helpful tactical/team/phenotype warnings.
 */
export function verifyAndParseRiderCsv(
  csvText: string,
  division: TourDivision
): RiderDatabaseVerificationReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const rows = parseCsvRows(csvText);

  if (rows.length < 2) {
    return {
      isValid: false,
      division,
      riders: [],
      customPalettes: {},
      teams: [],
      newTeamsCount: 0,
      fullTeamsCount: 0,
      smallTeamsCount: 0,
      avgRating: 0,
      maxRating: 0,
      errors: ["CSV file must contain a header row and at least one rider row."],
      warnings: [],
    };
  }

  const rawHeaders = rows[0].map(normalizeHeaderKey);
  const findCol = (aliases: string[]): number => {
    for (const alias of aliases) {
      const idx = rawHeaders.indexOf(alias);
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const colId = findCol(["id", "rider_id"]);
  const colName = findCol(["name", "rider_name", "rider", "full_name"]);
  const colTeam = findCol(["team", "team_name", "squad"]);
  const colNat = findCol(["nationality", "country", "nat", "nation"]);
  const colDob = findCol(["dob", "date_of_birth", "birth_date", "birthdate"]);
  const colAge = findCol(["age"]);
  const colPhenotype = findCol(["phenotype", "archetype", "type", "role", "specialty"]);
  const colCp = findCol(["critical_power", "cp", "criticalpower", "ftp", "watts", "cp_w"]);
  const colWeight = findCol(["weight_kg", "weight", "weightkg", "mass_kg", "kg"]);
  const colHeight = findCol(["height_cm", "height", "heightcm", "cm"]);
  const colWPrime = findCol(["w_prime_j", "w_prime", "wprime", "w_prime_joules"]);
  const colMaxSprint = findCol(["max_sprint_w", "max_sprint_power", "sprint_w", "sprint_power", "max_sprint"]);
  const colCda = findCol(["cda", "cda_m2", "aero_cda"]);
  const colJersey = findCol(["team_jersey_hex", "jersey_hex", "jersey_color", "jersey"]);
  const colAccent = findCol(["team_accent_hex", "accent_hex", "accent_color", "accent"]);
  const colHelmet = findCol(["team_helmet_hex", "helmet_hex", "helmet_color", "helmet"]);

  const missingRequired: string[] = [];
  if (colName < 0) missingRequired.push("name");
  if (colTeam < 0) missingRequired.push("team");
  if (colPhenotype < 0) missingRequired.push("phenotype");
  if (colCp < 0) missingRequired.push("critical_power");
  if (colWeight < 0) missingRequired.push("weight_kg");

  if (missingRequired.length > 0) {
    return {
      isValid: false,
      division,
      riders: [],
      customPalettes: {},
      teams: [],
      newTeamsCount: 0,
      fullTeamsCount: 0,
      smallTeamsCount: 0,
      avgRating: 0,
      maxRating: 0,
      errors: [
        `Missing required CSV column header(s): ${missingRequired.join(", ")}. Expected columns: name, team, phenotype, critical_power, weight_kg.`,
      ],
      warnings: [],
    };
  }

  const defaultPalettes = getDefaultTeamPalettesForDivision(division);
  const customPalettes: Record<string, TeamKitPalette> = {};
  const teamRiderCounts = new Map<string, number>();
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();
  const validPhenotypeLabels = Object.values(PHENOTYPE_RULES)
    .map((r) => r.name)
    .join(", ");

  const riders: ProRiderDefinition[] = [];

  for (let rIdx = 1; rIdx < rows.length; rIdx++) {
    const row = rows[rIdx];
    const rowNum = rIdx + 1;

    const getCell = (colIdx: number): string =>
      colIdx >= 0 && colIdx < row.length ? row[colIdx].trim() : "";

    const name = getCell(colName);
    const team = getCell(colTeam);
    const rawPhenotype = getCell(colPhenotype);
    const rawCp = getCell(colCp);
    const rawWeight = getCell(colWeight);

    if (!name) {
      errors.push(`Row ${rowNum}: Missing rider name.`);
      continue;
    }
    if (!team) {
      errors.push(`Row ${rowNum} (${name}): Missing team name.`);
      continue;
    }

    const cpNum = Number(rawCp);
    if (!Number.isFinite(cpNum) || cpNum < 100 || cpNum > 650) {
      errors.push(
        `Row ${rowNum} (${name}): Invalid critical_power "${rawCp}". Must be a number between 100 and 650 W.`
      );
      continue;
    }

    const weightNum = Number(rawWeight);
    if (!Number.isFinite(weightNum) || weightNum < 35 || weightNum > 120) {
      errors.push(
        `Row ${rowNum} (${name}): Invalid weight_kg "${rawWeight}". Must be a number between 35 and 120 kg.`
      );
      continue;
    }

    const lowerName = name.toLowerCase();
    if (usedNames.has(lowerName)) {
      warnings.push(`Row ${rowNum}: Duplicate rider name "${name}" detected.`);
    }
    usedNames.add(lowerName);

    let riderId = getCell(colId);
    if (!riderId) {
      riderId = buildRiderIdFromName(name, division, usedIds);
    } else if (usedIds.has(riderId)) {
      const replacementId = buildRiderIdFromName(name, division, usedIds);
      warnings.push(
        `Row ${rowNum} (${name}): Duplicate ID "${riderId}" auto-renamed to "${replacementId}".`
      );
      riderId = replacementId;
    }
    usedIds.add(riderId);

    let nationality = getCell(colNat).toUpperCase();
    if (!/^[A-Z]{3}$/.test(nationality)) {
      if (nationality.length > 0) {
        warnings.push(
          `Row ${rowNum} (${name}): Nationality "${nationality}" is not a 3-letter ISO code (e.g. SLO, BEL, NED, USA).`
        );
      }
      nationality = (nationality.replace(/[^A-Z]/g, "").slice(0, 3) || "UNK").padEnd(3, "X");
    }

    const dob = getCell(colDob) || "1998-01-01";
    const rawAgeStr = getCell(colAge);
    const parsedAge = rawAgeStr ? Number(rawAgeStr) : NaN;
    const age =
      Number.isFinite(parsedAge) && parsedAge >= 16 && parsedAge <= 60
        ? Math.round(parsedAge)
        : computeAgeFromDob(dob, 26);

    const phenotype = rawPhenotype || "All-Rounder";
    const tokens = phenotype
      .split(/[\/,]/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (tokens.length === 0) {
      warnings.push(
        `Row ${rowNum} (${name}): Empty phenotype; defaulting to All-Rounder.`
      );
    } else {
      for (const tok of tokens) {
        const key = tok.toLowerCase().replace(/[^a-z0-9]+/g, "-");
        const matched = PHENOTYPE_RULES[key] || PHENOTYPE_RULES[tok.toLowerCase()];
        if (!matched) {
          warnings.push(
            `Row ${rowNum} (${name}): Unrecognized phenotype tag "${tok}". Valid tags: ${validPhenotypeLabels}.`
          );
        }
      }
      if (tokens.length > 1) {
        warnings.push(
          `Row ${rowNum} (${name}): Has ${tokens.length} phenotype tags ("${phenotype}"). Each rider now uses 1 phenotype (${validPhenotypeLabels}) for rival matching.`
        );
      }
    }

    const baseTeamPalette =
      customPalettes[team] ||
      defaultPalettes[team] ||
      getTeamPalette(team, division) ||
      generateDeterministicTeamPalette(team);

    const rawJersey = getCell(colJersey);
    const rawAccent = getCell(colAccent);
    const rawHelmet = getCell(colHelmet);

    if (rawJersey && !isValidHexColor(rawJersey)) {
      warnings.push(
        `Row ${rowNum} (${name}): Invalid team_jersey_hex "${rawJersey}" for team "${team}"; using ${baseTeamPalette.jersey}.`
      );
    }
    if (rawAccent && !isValidHexColor(rawAccent)) {
      warnings.push(
        `Row ${rowNum} (${name}): Invalid team_accent_hex "${rawAccent}" for team "${team}"; using ${baseTeamPalette.accent}.`
      );
    }
    if (rawHelmet && !isValidHexColor(rawHelmet)) {
      warnings.push(
        `Row ${rowNum} (${name}): Invalid team_helmet_hex "${rawHelmet}" for team "${team}"; using ${baseTeamPalette.helmet}.`
      );
    }

    const resolvedPalette: TeamKitPalette = {
      jersey: normalizeHexColor(rawJersey, baseTeamPalette.jersey),
      accent: normalizeHexColor(rawAccent, baseTeamPalette.accent),
      helmet: normalizeHexColor(rawHelmet, baseTeamPalette.helmet),
    };
    customPalettes[team] = resolvedPalette;

    const rawHeight = getCell(colHeight);
    const parsedHeightNum = rawHeight ? Number(rawHeight) : NaN;
    const heightCm =
      Number.isFinite(parsedHeightNum) && parsedHeightNum >= 140 && parsedHeightNum <= 220
        ? Math.round(parsedHeightNum)
        : estimateRiderHeightCm(weightNum, phenotype);

    const rawWPrime = getCell(colWPrime);
    const parsedWPrime = rawWPrime ? Number(rawWPrime) : NaN;
    let wPrimeJoules: number | undefined;
    if (rawWPrime) {
      if (!Number.isFinite(parsedWPrime) || parsedWPrime < 5000 || parsedWPrime > 50000) {
        warnings.push(
          `Row ${rowNum} (${name}): Out-of-range w_prime_j "${rawWPrime}" (expected 5000–50000 J); using neutral 20000 J.`
        );
      } else {
        wPrimeJoules = Math.round(parsedWPrime);
      }
    }

    const rawMaxSprint = getCell(colMaxSprint);
    const parsedMaxSprint = rawMaxSprint ? Number(rawMaxSprint) : NaN;
    let maxSprintPower: number | undefined;
    if (rawMaxSprint) {
      if (!Number.isFinite(parsedMaxSprint) || parsedMaxSprint < cpNum || parsedMaxSprint > 3000) {
        warnings.push(
          `Row ${rowNum} (${name}): Out-of-range max_sprint_w "${rawMaxSprint}" (expected ${Math.round(cpNum)}–3000 W); using neutral fallback.`
        );
      } else {
        maxSprintPower = Math.round(parsedMaxSprint);
      }
    }

    const rawCda = getCell(colCda);
    const parsedCda = rawCda ? Number(rawCda) : NaN;
    let cda: number | undefined;
    if (rawCda) {
      if (!Number.isFinite(parsedCda) || parsedCda < 0.15 || parsedCda > 0.50) {
        warnings.push(
          `Row ${rowNum} (${name}): Out-of-range cda "${rawCda}" (expected 0.150–0.500); using neutral fallback.`
        );
      } else {
        cda = Math.round(parsedCda * 1000) / 1000;
      }
    }

    const proRider: ProRiderDefinition = {
      id: riderId,
      name,
      team,
      nationality,
      dob,
      age,
      phenotype,
      criticalPower: Math.round(cpNum),
      weightKg: Math.round(weightNum * 10) / 10,
      heightCm,
      wPrimeJoules: resolveRiderWPrimeJoules({ wPrimeJoules }),
      maxSprintPower: resolveRiderMaxSprintPower({
        criticalPower: Math.round(cpNum),
        maxSprintPower,
      }),
      cda: resolveRiderCda({
        cda,
        weightKg: Math.round(weightNum * 10) / 10,
        heightCm,
        phenotype,
      }),
    };
    const ratingInfo = calculateRiderRating(proRider, division);
    proRider.rating = ratingInfo.rating;
    proRider.compoundScore = ratingInfo.compoundScore;
    proRider.fiveMinutePower = ratingInfo.fiveMinutePower;

    riders.push(proRider);
    teamRiderCounts.set(team, (teamRiderCounts.get(team) || 0) + 1);
  }

  if (riders.length === 0 && errors.length === 0) {
    errors.push("No valid rider rows were found in the CSV file.");
  }

  if (riders.length > 0 && riders.length < 8) {
    warnings.push(
      `Roster contains only ${riders.length} riders. At least 8 riders are recommended for full peloton race modes.`
    );
  }

  const teams: VerifiedTeamSummary[] = Array.from(teamRiderCounts.entries())
    .map(([teamName, riderCount]) => {
      const isNewTeam = !Boolean(defaultPalettes[teamName]);
      return {
        teamName,
        riderCount,
        isNewTeam,
        palette: customPalettes[teamName] || getTeamPalette(teamName, division),
      };
    })
    .sort((a, b) => {
      if (a.isNewTeam !== b.isNewTeam) return a.isNewTeam ? -1 : 1;
      if (b.riderCount !== a.riderCount) return b.riderCount - a.riderCount;
      return a.teamName.localeCompare(b.teamName);
    });

  const newTeamsCount = teams.filter((t) => t.isNewTeam).length;
  const fullTeamsCount = teams.filter((t) => t.riderCount >= 5).length;
  const smallTeamsCount = teams.filter((t) => t.riderCount < 5).length;

  for (const t of teams) {
    if (t.riderCount < 5) {
      warnings.push(
        `Team "${t.teamName}" has ${t.riderCount} rider${t.riderCount === 1 ? "" : "s"} (< 5). Team Race & Stage Race modes require at least 5 riders per selectable squad.`
      );
    }
  }

  if (fullTeamsCount === 0 && riders.length > 0) {
    warnings.push(
      "No teams have 5 or more riders. Team Race and Stage Race squad selection require at least one team with 5+ riders."
    );
  }

  let ratingSum = 0;
  let maxRating = 0;
  for (const r of riders) {
    const rt = r.rating ?? calculateRiderRating(r, division).rating;
    ratingSum += rt;
    if (rt > maxRating) maxRating = rt;
  }
  const avgRating = riders.length > 0 ? Math.round((ratingSum / riders.length) * 10) / 10 : 0;

  return {
    isValid: errors.length === 0 && riders.length > 0,
    division,
    riders,
    customPalettes,
    teams,
    newTeamsCount,
    fullTeamsCount,
    smallTeamsCount,
    avgRating,
    maxRating: Math.round(maxRating * 10) / 10,
    errors,
    warnings,
  };
}
