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
import {
  classifyTeamTiers,
  createNewCareer,
  materializeWorldRoster,
  syncCareerTeamTierWithTopNRatings,
  type CareerSaveState,
} from './careerState.ts';
import { isValidCareerSaveState, normalizeCareerSaveState } from './careerStorage.ts';
import {
  classifyTeamTiersFromRatings,
  TEAM_TIER_AERO_BONUS,
} from '../game/teamTiers.ts';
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

test('classifyTeamTiersFromRatings & buildDivisionTeamDirectory score Top-N race squad primary and full-roster average secondary', () => {
  // Construct 4 synthetic teams: Team Star has elite Top-4 + 4 low bench riders; Team Balanced has lower Top-4 + deep bench
  const roster: Array<{ team: string; rating: number }> = [
    // Team Star: Top 4 avg = (90+88+86+84)/4 = 87.0, Full 8 avg = 74.5 -> Tier 1 (WT)
    { team: 'Team Star', rating: 90 },
    { team: 'Team Star', rating: 88 },
    { team: 'Team Star', rating: 86 },
    { team: 'Team Star', rating: 84 },
    { team: 'Team Star', rating: 62 },
    { team: 'Team Star', rating: 62 },
    { team: 'Team Star', rating: 62 },
    { team: 'Team Star', rating: 62 },
    // Team Tie Deep: Top 4 avg = 80.0, Full 6 avg = (80*4 + 76*2)/6 = 78.7
    { team: 'Team Tie Deep', rating: 80 },
    { team: 'Team Tie Deep', rating: 80 },
    { team: 'Team Tie Deep', rating: 80 },
    { team: 'Team Tie Deep', rating: 80 },
    { team: 'Team Tie Deep', rating: 76 },
    { team: 'Team Tie Deep', rating: 76 },
    // Team Tie Shallow: Top 4 avg = 80.0, Full 6 avg = (80*4 + 70*2)/6 = 76.7
    { team: 'Team Tie Shallow', rating: 80 },
    { team: 'Team Tie Shallow', rating: 80 },
    { team: 'Team Tie Shallow', rating: 80 },
    { team: 'Team Tie Shallow', rating: 80 },
    { team: 'Team Tie Shallow', rating: 70 },
    { team: 'Team Tie Shallow', rating: 70 },
    // Team Cont: Top 4 avg = 70.0
    { team: 'Team Cont', rating: 70 },
    { team: 'Team Cont', rating: 70 },
    { team: 'Team Cont', rating: 70 },
    { team: 'Team Cont', rating: 70 },
  ];

  const tierMap = classifyTeamTiersFromRatings(roster, undefined, { division: 'mens' });
  assert.equal(tierMap['Team Star'].tier, 1);
  assert.equal(tierMap['Team Star'].avgRating, 87.0);
  assert.equal(tierMap['Team Star'].fullRosterAvgRating, 74.5);
  assert.equal(tierMap['Team Star'].topNRidersCount, 4);

  // Team Cont is bottom 30% -> Tier 3
  assert.equal(tierMap['Team Cont'].tier, 3);
  assert.equal(tierMap['Team Cont'].avgRating, 70.0);
  assert.equal(tierMap['Team Cont'].fullRosterAvgRating, 70.0);

  // Real Men's & Women's directories compute Top-4 >= Full Roster Avg and valid topSquadSize
  for (const tourDiv of ['mens', 'womens'] as const) {
    const baseRoster = getDefaultRosterForDivision(tourDiv);
    const directory = buildDivisionTeamDirectory({
      liveRoster: baseRoster,
      teamStandings: [],
      tourDiv,
      currentTeam: baseRoster[0].team,
    });
    assert.ok(directory.length >= 10);
    for (const entry of directory) {
      assert.ok(entry.topSquadSize >= 1 && entry.topSquadSize <= 4);
      assert.ok(
        entry.avgRating >= entry.fullRosterAvgRating - 0.1,
        `${tourDiv} ${entry.teamName}: Top-${entry.topSquadSize} (${entry.avgRating}) should be >= full avg (${entry.fullRosterAvgRating})`
      );
    }
  }
});

test('existing Career saves sync idle tier & aero safely while protecting mid-race snapshots and custom teams', () => {
  const baseRoster = getDefaultRosterForDivision('mens');
  const tierMap = classifyTeamTiers(baseRoster, 'men');
  const t1Team = Object.entries(tierMap).find(([, info]) => info.tier === 1)![0];
  const t2Team = Object.entries(tierMap).find(([, info]) => info.tier === 2)![0];

  const baseCareer = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Existing Save Rider',
    nationality: 'BEL',
    phenotype: 'Rouleur',
    originTier: 'worldtour_prospect',
    heightCm: 180,
    weightKg: 71,
    baseRoster,
    startingTeam: t1Team,
    startYear: 2026,
  });

  // 1. Simulate a pre-update idle save whose team moved from Tier 2 -> Tier 1 under Top-4 rating
  const legacyPreUpdateSave: CareerSaveState = {
    ...baseCareer,
    currentTeamTier: 2,
    xpBank: 550,
    playerStats: {
      ...baseCareer.playerStats,
      personalCda: 0.275,
      teamAeroBonus: TEAM_TIER_AERO_BONUS[2],
    },
    pendingContractOffers: [
      {
        id: 'offer-t1',
        team: t1Team,
        teamTier: 2,
        aeroBonus: TEAM_TIER_AERO_BONUS[2],
        offerType: 'resign',
        promisedRole: 'leader',
        startingDsTrust: 75,
        years: 2,
        pitch: 'Legacy offer tier',
      },
      {
        id: 'offer-t2',
        team: t2Team,
        teamTier: 3,
        aeroBonus: TEAM_TIER_AERO_BONUS[3],
        offerType: 'lateral',
        promisedRole: 'secondary-leader',
        startingDsTrust: 50,
        years: 1,
        pitch: 'Legacy rival tier',
      },
    ],
  };

  const syncedIdle = normalizeCareerSaveState(legacyPreUpdateSave);
  assert.equal(syncedIdle.currentTeamTier, 1);
  assert.equal(syncedIdle.playerStats.teamAeroBonus, TEAM_TIER_AERO_BONUS[1]);
  assert.equal(syncedIdle.playerStats.personalCda, 0.275, 'personalCda must remain untouched');
  assert.equal(syncedIdle.xpBank, 550);
  assert.equal(syncedIdle.pendingContractOffers?.[0].teamTier, 1);
  assert.equal(syncedIdle.pendingContractOffers?.[0].aeroBonus, TEAM_TIER_AERO_BONUS[1]);
  assert.equal(syncedIdle.pendingContractOffers?.[1].teamTier, 2);
  assert.equal(syncedIdle.pendingContractOffers?.[1].aeroBonus, TEAM_TIER_AERO_BONUS[2]);

  // 2. Active mid-race save MUST keep frozen tier & teamAeroBonus until the race finishes
  const midRaceSave: CareerSaveState = {
    ...legacyPreUpdateSave,
    activeCareerMidRace: {
      eventId: 'ev-mid',
      eventName: 'Mid Race',
      assignedRole: 'domestique',
      reconBuffActive: false,
      competitionMultiplier: 1,
      preRaceRatingRank: 12,
      fieldSize: 72,
      expectedRank: 15,
      savedAt: Date.now(),
      raceSnapshot: {} as never,
      dsTrackerState: null,
    },
  };
  const syncedMidRace = syncCareerTeamTierWithTopNRatings(midRaceSave, baseRoster);
  assert.equal(syncedMidRace.currentTeamTier, 2);
  assert.equal(syncedMidRace.playerStats.teamAeroBonus, TEAM_TIER_AERO_BONUS[2]);

  // 3. Custom / synthetic team not in base roster keeps its saved tier & aero unchanged
  const customTeamSave: CareerSaveState = {
    ...legacyPreUpdateSave,
    currentTeam: 'Custom Synthetic Squad',
    currentTeamTier: 3,
    playerStats: {
      ...legacyPreUpdateSave.playerStats,
      teamAeroBonus: TEAM_TIER_AERO_BONUS[3],
    },
  };
  const syncedCustom = normalizeCareerSaveState(customTeamSave);
  assert.equal(syncedCustom.currentTeamTier, 3);
  assert.equal(syncedCustom.playerStats.teamAeroBonus, TEAM_TIER_AERO_BONUS[3]);
});


