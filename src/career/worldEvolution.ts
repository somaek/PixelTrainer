/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  createSeededRng,
  materializeWorldRoster,
  seedUniformRosterAgesIfNeeded,
  type RiderRosterDelta,
  type WorldRosterOverlay,
} from './careerState.ts';
import { calculateCompoundScore } from '../game/roster.ts';
import type { ProRiderDefinition } from '../game/rosterData.ts';
import type { TourDivision } from '../game/types.ts';

export { createSeededRng };

export interface RetiredRiderNews {
  id: string;
  name: string;
  team: string;
  age: number;
}

export interface RegenRiderNews {
  id: string;
  name: string;
  team: string;
  phenotype: string;
  rating: number;
}

export interface TransferNews {
  id: string;
  name: string;
  fromTeam: string;
  toTeam: string;
}

export interface OffSeasonWorldNews {
  retired: RetiredRiderNews[];
  regens: RegenRiderNews[];
  transfers: TransferNews[];
}

export interface OffSeasonWorldTickResult {
  nextOverlay: WorldRosterOverlay;
  news: OffSeasonWorldNews;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

const REGEN_PHENOTYPES: readonly ProRiderDefinition['phenotype'][] = [
  'All-Rounder',
  'Climber',
  'Puncheur',
  'Rouleur',
  'Sprinter',
  'Domestique',
];

const FIRST_NAMES_MENS: readonly string[] = [
  'Luca', 'Matteo', 'Thibaut', 'Bram', 'Koen', 'Mikel', 'Diego', 'Jules',
  'Soren', 'Kasper', 'Noah', 'Liam', 'Tobias', 'Florian', 'Emil', 'Hugo',
  'Clement', 'Daan', 'Filippo', 'Alvaro', 'Jakob', 'Nils', 'Sander', 'Owen',
];

const FIRST_NAMES_WOMENS: readonly string[] = [
  'Clara', 'Sofia', 'Maud', 'Anouk', 'Elena', 'Chiara', 'Amelie', 'Freja',
  'Maja', 'Nora', 'Tessa', 'Lotte', 'Celine', 'Lucia', 'Camille', 'Hanna',
  'Astrid', 'Nina', 'Isabelle', 'Eva', 'Margaux', 'Silke', 'Klara', 'Zoe',
];

const LAST_NAMES: readonly string[] = [
  'Vermeulen', 'Moretti', 'Delacroix', 'Peeters', 'Lindqvist', 'Serrano',
  'Bakker', 'Rousseau', 'Conti', 'De Vries', 'Vandenberghe', 'Navarro',
  'Bianchi', 'Keller', 'Sorensen', 'Mercier', 'Janssen', 'Almeida',
  'Holm', 'Ferraro', 'Aerts', 'Gauthier', 'Costa', 'Bauer',
  'Madsen', 'Lombardi', 'Willems', 'Vidal', 'Pohl', 'Koster',
];

function inferDivisionFromRoster(
  baseRoster: ReadonlyArray<ProRiderDefinition>
): TourDivision {
  const first = baseRoster[0];
  if (first && first.id.startsWith('wpro-')) return 'womens';
  return 'mens';
}

function getRetirementChance(nextAge: number): number {
  if (nextAge < 35) return 0;
  if (nextAge === 35) return 0.25;
  if (nextAge === 36) return 0.55;
  return 1.0; // 37+ always retires
}

function sampleAgingScale(nextAge: number, rng: () => number): number {
  if (nextAge <= 23) {
    return 1 + 0.015 + rng() * 0.013; // +1.5% to +2.8%
  }
  if (nextAge <= 26) {
    return 1 + 0.002 + rng() * 0.008; // +0.2% to +1.0%
  }
  if (nextAge <= 31) {
    return 1 - 0.005 + rng() * 0.01; // -0.5% to +0.5%
  }
  if (nextAge <= 34) {
    return 1 - (0.01 + rng() * 0.01); // -1.0% to -2.0%
  }
  return 1 - (0.02 + rng() * 0.015); // -2.0% to -3.5%
}

function clampRiderPhysics(
  criticalPower: number,
  wPrimeJoules: number,
  weightKg: number,
  division: TourDivision
): { criticalPower: number; wPrimeJoules: number } {
  const safeWeight = Math.max(42, weightKg);
  if (division === 'womens') {
    const minCp = Math.max(185, Math.round(safeWeight * 3.8));
    const maxCp = Math.min(370, Math.round(safeWeight * 5.95));
    const clampedCp = Math.round(clamp(criticalPower, minCp, maxCp));
    const clampedWp =
      Math.round(clamp(wPrimeJoules, Math.round(safeWeight * 200), Math.round(safeWeight * 390)) / 250) *
      250;
    return { criticalPower: clampedCp, wPrimeJoules: clampedWp };
  }

  const minCp = Math.max(270, Math.round(safeWeight * 4.5));
  const maxCp = Math.min(470, Math.round(safeWeight * 6.65));
  const clampedCp = Math.round(clamp(criticalPower, minCp, maxCp));
  const clampedWp =
    Math.round(clamp(wPrimeJoules, Math.round(safeWeight * 230), Math.round(safeWeight * 455)) / 250) *
    250;
  return { criticalPower: clampedCp, wPrimeJoules: clampedWp };
}

function generateNeoProRegen(params: {
  nextSeasonYear: number;
  index: number;
  team: string;
  teamNationalities: string[];
  division: TourDivision;
  rng: () => number;
}): ProRiderDefinition {
  const { nextSeasonYear, index, team, teamNationalities, division, rng } = params;
  const isWomen = division === 'womens';

  const firstNames = isWomen ? FIRST_NAMES_WOMENS : FIRST_NAMES_MENS;
  const firstName = firstNames[Math.floor(rng() * firstNames.length)];
  const lastName = LAST_NAMES[Math.floor(rng() * LAST_NAMES.length)];
  const nationality =
    teamNationalities.length > 0
      ? teamNationalities[Math.floor(rng() * teamNationalities.length)]
      : 'BEL';

  const age = 19 + Math.floor(rng() * 3); // 19..21
  const birthYear = nextSeasonYear - age;
  const phenotype = REGEN_PHENOTYPES[Math.floor(rng() * REGEN_PHENOTYPES.length)];

  // ~15% blue-chip prospects (72-76 Men / 68-73 Women); rest standard neo-pros (65-72 / 63-70)
  const isBlueChip = rng() < 0.15;
  const targetRating = isWomen
    ? isBlueChip
      ? 68 + rng() * 5
      : 63 + rng() * 7
    : isBlueChip
      ? 72 + rng() * 4
      : 65 + rng() * 7;
  const weightKg = Number(
    (
      (isWomen ? 52 : 61) +
      (phenotype === 'Climber' ? 0 : phenotype === 'Sprinter' ? 8 : 4) +
      rng() * 7
    ).toFixed(1)
  );
  const heightCm = Math.round(
    (isWomen ? 161 : 172) + (weightKg - (isWomen ? 55 : 66)) * 0.7 + (rng() * 6 - 3)
  );
  const cda = Number(
    clamp(
      (isWomen ? 0.258 : 0.278) + (rng() * 0.016 - 0.004),
      0.248,
      0.296
    ).toFixed(3)
  );

  const divisor = isWomen ? 32 : 42;
  const aeroBonusRating = (0.285 - cda) * 100;
  const targetCompound = Math.max(850, (targetRating - aeroBonusRating) * divisor);
  const targetFiveMin = Math.sqrt(targetCompound * weightKg);

  const wPrimePerKg =
    (isWomen ? 245 : 270) +
    (phenotype === 'Sprinter' || phenotype === 'Puncheur' ? 30 : 0) +
    rng() * 35;
  const rawWp = Math.round((wPrimePerKg * weightKg) / 250) * 250;
  const rawCp = Math.round(targetFiveMin - rawWp / 300);

  const { criticalPower, wPrimeJoules } = clampRiderPhysics(
    rawCp,
    rawWp,
    weightKg,
    division
  );

  const sprintPerKg =
    (isWomen ? 12.5 : 14.5) +
    (phenotype === 'Sprinter' ? 3.2 : phenotype === 'Puncheur' ? 1.5 : 0) +
    rng() * 1.4;
  const maxSprintPower = Math.round((sprintPerKg * weightKg) / 5) * 5;

  const derived = calculateCompoundScore(
    criticalPower,
    wPrimeJoules,
    weightKg,
    division,
    cda
  );

  return {
    id: `regen_${nextSeasonYear}_${index}`,
    name: `${firstName} ${lastName}`,
    team,
    nationality,
    dob: `${birthYear}-05-15`,
    age,
    phenotype,
    criticalPower,
    weightKg,
    heightCm,
    wPrimeJoules,
    maxSprintPower,
    cda,
    rating: derived.rating,
    compoundScore: derived.compoundScore,
    fiveMinutePower: derived.fiveMinutePower,
  };
}

function buildCompactBaseDelta(
  base: ProRiderDefinition,
  updated: {
    age: number;
    criticalPower: number;
    wPrimeJoules: number;
    team: string;
  }
): RiderRosterDelta | null {
  const delta: RiderRosterDelta = {};
  if (updated.age !== base.age) delta.age = updated.age;
  if (updated.criticalPower !== base.criticalPower) {
    delta.criticalPower = updated.criticalPower;
  }
  if (updated.wPrimeJoules !== (base.wPrimeJoules ?? 18500)) {
    delta.wPrimeJoules = updated.wPrimeJoules;
  }
  if (updated.team !== base.team) delta.team = updated.team;
  return Object.keys(delta).length > 0 ? delta : null;
}

export function runOffSeasonWorldTick(
  baseRoster: ReadonlyArray<ProRiderDefinition>,
  overlay: WorldRosterOverlay,
  playerRiderId: string,
  nextSeasonYear: number,
  seed: number
): OffSeasonWorldTickResult {
  const rng = createSeededRng(seed);
  const division = inferDivisionFromRoster(baseRoster);

  // Guard against direct calls with an empty overlay on a uniform-age base roster
  const effectiveOverlay: WorldRosterOverlay =
    Object.keys(overlay.deltas).length === 0 && overlay.regens.length === 0
      ? (() => {
          const seeded = seedUniformRosterAgesIfNeeded(baseRoster, seed ^ 0x9e3779b9);
          delete seeded[playerRiderId];
          return {
            ...overlay,
            deltas: seeded,
          };
        })()
      : overlay;

  // Materialize current active world without injecting the player
  const currentRoster = materializeWorldRoster(baseRoster, effectiveOverlay);
  const baseById = new Map<string, ProRiderDefinition>();
  for (const r of baseRoster) {
    baseById.set(r.id, r);
  }

  // Team nationality pools sampled from existing roster
  const nationalitiesByTeam = new Map<string, string[]>();
  for (const rider of currentRoster) {
    const list = nationalitiesByTeam.get(rider.team);
    if (list) list.push(rider.nationality);
    else nationalitiesByTeam.set(rider.team, [rider.nationality]);
  }

  // Preserve already-retired base rider markers cleanly
  const nextDeltas: Record<string, RiderRosterDelta> = {};
  for (const [id, delta] of Object.entries(effectiveOverlay.deltas)) {
    if (delta.retired && baseById.has(id)) {
      nextDeltas[id] = { retired: true };
    }
  }

  const retiredNews: RetiredRiderNews[] = [];
  const regenNews: RegenRiderNews[] = [];
  const transferNews: TransferNews[] = [];

  // Track active riders after aging & retirement for balanced transfers
  interface WorkingRider {
    id: string;
    isBase: boolean;
    name: string;
    team: string;
    age: number;
    criticalPower: number;
    wPrimeJoules: number;
    weightKg: number;
    cda: number;
    regenRecord?: ProRiderDefinition;
  }

  const activeRiders: WorkingRider[] = [];
  let regenCounter = 0;

  for (const rider of currentRoster) {
    if (rider.id === playerRiderId) {
      continue;
    }

    const isBase = baseById.has(rider.id);
    const nextAge = rider.age + 1;
    const retireProb = getRetirementChance(nextAge);

    if (retireProb > 0 && (retireProb >= 1 || rng() < retireProb)) {
      // Retire AI rider
      if (isBase) {
        nextDeltas[rider.id] = { retired: true };
      }
      retiredNews.push({
        id: rider.id,
        name: rider.name,
        team: rider.team,
        age: nextAge,
      });

      // 1-for-1 neo-pro regen replacement on the same team
      const regen = generateNeoProRegen({
        nextSeasonYear,
        index: regenCounter++,
        team: rider.team,
        teamNationalities: nationalitiesByTeam.get(rider.team) ?? [rider.nationality],
        division,
        rng,
      });
      regenNews.push({
        id: regen.id,
        name: regen.name,
        team: regen.team,
        phenotype: regen.phenotype,
        rating: regen.rating ?? 66,
      });

      activeRiders.push({
        id: regen.id,
        isBase: false,
        name: regen.name,
        team: regen.team,
        age: regen.age,
        criticalPower: regen.criticalPower,
        wPrimeJoules: regen.wPrimeJoules ?? 17500,
        weightKg: regen.weightKg,
        cda: regen.cda ?? 0.285,
        regenRecord: regen,
      });
      continue;
    }

    // Age & scale CP and W'
    const cpScale = sampleAgingScale(nextAge, rng);
    const wpScale = sampleAgingScale(nextAge, rng);
    const { criticalPower, wPrimeJoules } = clampRiderPhysics(
      rider.criticalPower * cpScale,
      (rider.wPrimeJoules ?? 18500) * wpScale,
      rider.weightKg,
      division
    );

    let regenRecord: ProRiderDefinition | undefined;
    if (!isBase) {
      const derived = calculateCompoundScore(
        criticalPower,
        wPrimeJoules,
        rider.weightKg,
        division,
        rider.cda ?? 0.285
      );
      regenRecord = {
        ...rider,
        age: nextAge,
        criticalPower,
        wPrimeJoules,
        rating: derived.rating,
        compoundScore: derived.compoundScore,
        fiveMinutePower: derived.fiveMinutePower,
      };
    }

    activeRiders.push({
      id: rider.id,
      isBase,
      name: rider.name,
      team: rider.team,
      age: nextAge,
      criticalPower,
      wPrimeJoules,
      weightKg: rider.weightKg,
      cda: rider.cda ?? 0.285,
      regenRecord,
    });
  }

  // --- AI Off-Season Transfers (10-15 balanced transfers) ---
  const ridersByTeam = new Map<string, WorkingRider[]>();
  for (const r of activeRiders) {
    const list = ridersByTeam.get(r.team);
    if (list) list.push(r);
    else ridersByTeam.set(r.team, [r]);
  }

  const eligibleTeams = Array.from(ridersByTeam.entries())
    .filter(([, list]) => list.length >= 2)
    .map(([team]) => team)
    .sort();

  const targetTransfers = 10 + Math.floor(rng() * 6); // 10..15 inclusive
  const movedRiderIds = new Set<string>();

  // Execute balanced pair swaps first (keeps every team headcount strictly unchanged)
  const pairCount = Math.floor(targetTransfers / 2);
  for (let p = 0; p < pairCount && eligibleTeams.length >= 2; p++) {
    const idxA = Math.floor(rng() * eligibleTeams.length);
    let idxB = Math.floor(rng() * (eligibleTeams.length - 1));
    if (idxB >= idxA) idxB += 1;

    const teamA = eligibleTeams[idxA];
    const teamB = eligibleTeams[idxB];
    const poolA = (ridersByTeam.get(teamA) ?? []).filter((r) => !movedRiderIds.has(r.id));
    const poolB = (ridersByTeam.get(teamB) ?? []).filter((r) => !movedRiderIds.has(r.id));
    if (poolA.length === 0 || poolB.length === 0) continue;

    const riderA = poolA[Math.floor(rng() * poolA.length)];
    const riderB = poolB[Math.floor(rng() * poolB.length)];

    riderA.team = teamB;
    riderB.team = teamA;
    if (riderA.regenRecord) riderA.regenRecord = { ...riderA.regenRecord, team: teamB };
    if (riderB.regenRecord) riderB.regenRecord = { ...riderB.regenRecord, team: teamA };

    movedRiderIds.add(riderA.id);
    movedRiderIds.add(riderB.id);

    // Update team arrays
    const listA = ridersByTeam.get(teamA)!;
    const listB = ridersByTeam.get(teamB)!;
    listA.splice(listA.indexOf(riderA), 1, riderB);
    listB.splice(listB.indexOf(riderB), 1, riderA);

    transferNews.push(
      { id: riderA.id, name: riderA.name, fromTeam: teamA, toTeam: teamB },
      { id: riderB.id, name: riderB.name, fromTeam: teamB, toTeam: teamA }
    );
  }

  // If odd target count, move 1 rider from largest surplus team to smallest deficit team
  if (transferNews.length < targetTransfers && eligibleTeams.length >= 2) {
    const sortedBySize = Array.from(ridersByTeam.entries()).sort(
      (a, b) => b[1].length - a[1].length
    );
    const [surplusTeam, surplusPool] = sortedBySize[0];
    const [deficitTeam, deficitPool] = sortedBySize[sortedBySize.length - 1];
    const candidatePool = surplusPool.filter((r) => !movedRiderIds.has(r.id));

    if (surplusTeam !== deficitTeam && candidatePool.length > 0 && surplusPool.length >= 3) {
      const mover = candidatePool[Math.floor(rng() * candidatePool.length)];
      mover.team = deficitTeam;
      if (mover.regenRecord) mover.regenRecord = { ...mover.regenRecord, team: deficitTeam };
      movedRiderIds.add(mover.id);
      surplusPool.splice(surplusPool.indexOf(mover), 1);
      deficitPool.push(mover);

      transferNews.push({
        id: mover.id,
        name: mover.name,
        fromTeam: surplusTeam,
        toTeam: deficitTeam,
      });
    }
  }

  // Commit compact deltas for base riders and updated records for active regens
  const nextRegens: ProRiderDefinition[] = [];
  for (const r of activeRiders) {
    if (r.isBase) {
      const base = baseById.get(r.id)!;
      const compactDelta = buildCompactBaseDelta(base, {
        age: r.age,
        criticalPower: r.criticalPower,
        wPrimeJoules: r.wPrimeJoules,
        team: r.team,
      });
      if (compactDelta) {
        nextDeltas[r.id] = compactDelta;
      }
    } else if (r.regenRecord) {
      nextRegens.push(r.regenRecord);
    }
  }

  return {
    nextOverlay: {
      seasonYear: nextSeasonYear,
      deltas: nextDeltas,
      regens: nextRegens,
    },
    news: {
      retired: retiredNews,
      regens: regenNews,
      transfers: transferNews,
    },
  };
}
