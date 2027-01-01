/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDivisionTeamDirectory,
  buildPlayerComparisonRow,
  buildTeamRosterRows,
  computeSquadArchetypeBreakdown,
  computeTeamHierarchySummary,
  evaluateDsTrustMilestones,
  extractRecentDsRaceGrades,
  filterTeamRosterRows,
  getNextDsTrustMilestone,
  sortTeamRosterRows,
} from './careerTeamAnalytics.ts';
import { createNewCareer, materializeWorldRoster, type CareerSaveState } from './careerState.ts';
import { isValidCareerSaveState, normalizeCareerSaveState } from './careerStorage.ts';
import { getDefaultRosterForDivision } from '../game/roster.ts';
import type { ProRiderDefinition } from '../game/rosterData.ts';
import type { SeasonRiderStanding, SeasonTeamStanding } from '../game/types.ts';

test('evaluateDsTrustMilestones and getNextDsTrustMilestone match engine thresholds', () => {
  const low = evaluateDsTrustMilestones(10);
  assert.equal(low.filter((m) => m.unlocked).length, 0);
  const nextLow = getNextDsTrustMilestone(10);
  assert.ok(nextLow);
  assert.equal(nextLow.milestone.threshold, 15);
  assert.equal(nextLow.pointsNeeded, 5);

  const mid = evaluateDsTrustMilestones(45);
  assert.deepEqual(
    mid.filter((m) => m.unlocked).map((m) => m.threshold),
    [15, 30, 40, 45]
  );
  const nextMid = getNextDsTrustMilestone(45);
  assert.ok(nextMid);
  assert.equal(nextMid.milestone.threshold, 55);
  assert.equal(nextMid.pointsNeeded, 10);

  const captain = evaluateDsTrustMilestones(70);
  assert.equal(captain.every((m) => m.unlocked), true);
  assert.equal(getNextDsTrustMilestone(70), null);
});

test('buildTeamRosterRows, hierarchy, archetype breakdown, sorting & filtering work without mutating CareerSaveState', () => {
  const baseRoster = getDefaultRosterForDivision('mens');
  const startingTeam = baseRoster[0].team;
  const career = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Jordan Test',
    nationality: 'USA',
    phenotype: 'Climber',
    originTier: 'worldtour_prospect',
    heightCm: 176,
    weightKg: 64,
    baseRoster,
    startingTeam,
    startYear: 2026,
  });

  const beforeSnapshot = JSON.stringify(career);
  const liveRoster = materializeWorldRoster(baseRoster, career.worldRosterOverlay, career);

  const riderStandings: SeasonRiderStanding[] = [
    {
      riderId: career.playerRiderId,
      riderName: career.playerName,
      teamName: career.currentTeam,
      nationality: career.nationality,
      jerseyColor: '#ffffff',
      rating: 80,
      phenotype: 'Climber',
      points: 240,
      stageWins: 1,
      classicWins: 1,
      monumentWins: 0,
      gcWins: 0,
      sprintJerseys: 0,
      komJerseys: 1,
      podiums: 3,
      eventsEntered: 5,
      isUserTeam: true,
    },
  ];

  const rows = buildTeamRosterRows({
    liveRoster,
    teamName: career.currentTeam,
    tourDiv: 'mens',
    playerRiderId: career.playerRiderId,
    riderStandings,
  });

  assert.ok(rows.length >= 2, 'Expected squad to contain player plus teammates');
  const playerRow = rows.find((r) => r.isPlayer);
  assert.ok(playerRow, 'Player row must be present on own team');
  assert.equal(playerRow.seasonPoints, 240);
  assert.equal(playerRow.seasonWins, 2);
  assert.equal(playerRow.podiums, 3);
  assert.ok(playerRow.wPerKg > 4 && playerRow.wPerKg < 8);
  assert.ok(playerRow.cda > 0.15 && playerRow.cda < 0.45);

  const hierarchy = computeTeamHierarchySummary(rows, career.playerRiderId);
  assert.equal(hierarchy.squadSize, rows.length);
  assert.equal(hierarchy.categories.length, 5);
  for (const cat of hierarchy.categories) {
    assert.ok(cat.playerRank >= 1 && cat.playerRank <= rows.length);
  }

  const breakdown = computeSquadArchetypeBreakdown(rows);
  assert.equal(breakdown.totalRiders, rows.length);
  assert.equal(
    breakdown.slices.reduce((sum, s) => sum + s.primaryCount, 0),
    rows.length
  );
  assert.ok(breakdown.traitLeaders.length >= 4);

  const sortedByCda = sortTeamRosterRows(rows, 'cda', 'asc');
  for (let i = 1; i < sortedByCda.length; i++) {
    assert.ok(sortedByCda[i].cda >= sortedByCda[i - 1].cda);
  }

  const climberFiltered = filterTeamRosterRows(rows, '', 'climber');
  assert.ok(climberFiltered.some((r) => r.isPlayer));
  const searchFiltered = filterTeamRosterRows(rows, 'jordan test', 'all');
  assert.equal(searchFiltered.length, 1);
  assert.equal(searchFiltered[0].id, career.playerRiderId);

  // Confirm CareerSaveState remained completely untouched & valid
  assert.equal(JSON.stringify(career), beforeSnapshot);
  assert.equal(isValidCareerSaveState(career), true);
  assert.equal(isValidCareerSaveState(normalizeCareerSaveState(career)), true);
});

test('buildDivisionTeamDirectory pins current team first and supports rival scouting', () => {
  const baseRoster = getDefaultRosterForDivision('mens');
  const teams = Array.from(new Set(baseRoster.map((r) => r.team)));
  const currentTeam = teams[teams.length - 1];
  const rivalTeam = teams[0];

  const teamStandings: SeasonTeamStanding[] = [
    {
      teamName: rivalTeam,
      jerseyColor: '#ffffff',
      accentColor: '#dc2626',
      points: 1200,
      stageWins: 3,
      classicWins: 2,
      monumentWins: 1,
      gcWins: 1,
      sprintJerseys: 0,
      komJerseys: 1,
      podiums: 10,
      isUserTeam: false,
    },
  ];

  const directory = buildDivisionTeamDirectory({
    liveRoster: baseRoster,
    teamStandings,
    tourDiv: 'mens',
    currentTeam,
  });

  assert.equal(directory[0].teamName, currentTeam);
  assert.equal(directory[0].isCurrentTeam, true);
  const rivalEntry = directory.find((d) => d.teamName === rivalTeam);
  assert.ok(rivalEntry);
  assert.equal(rivalEntry.isCurrentTeam, false);
  assert.equal(rivalEntry.seasonRank, 1);
  assert.equal(rivalEntry.seasonPoints, 1200);
  assert.equal(rivalEntry.seasonWins, 7);
});

test('extractRecentDsRaceGrades and roster builder gracefully handle legacy saves with missing optional fields', () => {
  const legacyRiders: ProRiderDefinition[] = [
    {
      id: 'legacy-1',
      name: 'Legacy Leader',
      team: 'Legacy Cycling',
      nationality: 'FRA',
      dob: '1997-01-01',
      age: 29,
      phenotype: 'Puncheur / Climber',
      criticalPower: 410,
      weightKg: 66,
      // Intentionally omit optional wPrimeJoules, maxSprintPower, cda, rating, heightCm
    },
  ];

  const rows = buildTeamRosterRows({
    liveRoster: legacyRiders,
    teamName: 'Legacy Cycling',
    tourDiv: 'mens',
    playerRiderId: 'other-player',
    riderStandings: [],
  });
  assert.equal(rows.length, 1);
  assert.ok(rows[0].rating > 0);
  assert.ok(rows[0].wPrimeKj > 0);
  assert.ok(rows[0].maxSprintPower > 0);
  assert.ok(rows[0].cda > 0.2);

  const legacyCareerLike: Pick<CareerSaveState, 'schedule' | 'activeCareerStageRace'> = {
    activeCareerStageRace: null,
    schedule: [
      {
        eventId: 'old-ev-1',
        eventName: 'Legacy Classic',
        kind: 'season',
        tier: 2,
        stageCount: 1,
        mandatoryByDs: false,
        nominated: true,
        inviteEligible: true,
        playerDecision: 'enter',
        status: 'completed',
        assignedRole: 'domestique',
        trainingSessionsUsedInBlock: 0,
        reconBuffActive: false,
        // No completedSummary on legacy save
      },
      {
        eventId: 'new-ev-2',
        eventName: 'Spring Monument',
        kind: 'season',
        tier: 1,
        stageCount: 1,
        mandatoryByDs: false,
        nominated: true,
        inviteEligible: true,
        playerDecision: 'enter',
        status: 'completed',
        assignedRole: 'secondary-leader',
        trainingSessionsUsedInBlock: 1,
        reconBuffActive: true,
        completedSummary: {
          completedAt: 1_750_000_000_000,
          playerRank: 4,
          fieldSize: 120,
          dsGrade: 'A',
          compliancePct: 91,
          xpEarned: 620,
        },
      },
    ],
  };

  const gradeSummary = extractRecentDsRaceGrades(legacyCareerLike);
  assert.equal(gradeSummary.entries.length, 2);
  assert.equal(gradeSummary.entries[0].eventName, 'Spring Monument');
  assert.equal(gradeSummary.gradedCount, 1);
  assert.equal(gradeSummary.avgCompliancePct, 91);
  assert.equal(gradeSummary.latestGrade, 'A');
  assert.equal(gradeSummary.bestGrade, 'A');
});

test('buildPlayerComparisonRow computes effective CdA, W/kg, W\', and optional standings without mutating career', () => {
  const baseRoster = getDefaultRosterForDivision('mens');
  const startingTeam = baseRoster[0].team;
  const career = createNewCareer({
    slotId: 'career-slot-1',
    division: 'men',
    playerName: 'Morgan Preview',
    nationality: 'BEL',
    phenotype: 'Puncheur / Climber',
    originTier: 'worldtour_prospect',
    heightCm: 178,
    weightKg: 66.4,
    baseRoster,
    startingTeam,
    startYear: 2026,
  });

  const beforeSnapshot = JSON.stringify(career);

  const previewRow = buildPlayerComparisonRow({
    career,
    tourDiv: 'mens',
  });

  const expectedCda = Math.max(
    0.18,
    Math.round((career.playerStats.personalCda - career.playerStats.teamAeroBonus) * 10000) / 10000
  );
  assert.equal(previewRow.isPlayer, true);
  assert.equal(previewRow.id, career.playerRiderId);
  assert.equal(previewRow.name, 'Morgan Preview');
  assert.equal(previewRow.criticalPower, Math.round(career.playerStats.criticalPower));
  assert.equal(previewRow.wPrimeKj, Math.round((Math.round(career.playerStats.wPrimeJoules) / 1000) * 10) / 10);
  assert.equal(previewRow.cda, expectedCda);
  assert.ok(previewRow.rating > 0);
  assert.equal(previewRow.squadRank, 0);
  assert.equal(previewRow.seasonPoints, 0);
  assert.equal(previewRow.seasonWins, 0);

  const withStandings = buildPlayerComparisonRow({
    career,
    tourDiv: 'mens',
    squadRank: 3,
    riderStandings: [
      {
        riderId: career.playerRiderId,
        riderName: career.playerName,
        teamName: career.currentTeam,
        nationality: career.nationality,
        jerseyColor: '#ffffff',
        rating: previewRow.rating,
        phenotype: career.phenotype,
        points: 315,
        stageWins: 2,
        classicWins: 1,
        monumentWins: 0,
        gcWins: 1,
        sprintJerseys: 1,
        komJerseys: 0,
        podiums: 5,
        eventsEntered: 8,
        isUserTeam: true,
      },
    ],
  });

  assert.equal(withStandings.squadRank, 3);
  assert.equal(withStandings.seasonPoints, 315);
  assert.equal(withStandings.seasonWins, 4);
  assert.equal(withStandings.podiums, 5);
  assert.equal(JSON.stringify(career), beforeSnapshot);
});

