/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCareerSeasonSchedule,
  CAREER_NATIONALS_EVENT_ID,
  CAREER_WORLDS_EVENT_ID,
  evaluateScheduleAction,
  fastSimEvent,
  refreshWorldsEligibility,
} from './careerCalendarAndFastSim.ts';
import {
  createNewCareer,
  materializeWorldRoster,
} from './careerState.ts';
import { buildDefaultSeasonCalendar } from '../game/season.ts';
import { PRO_ROSTER } from '../game/rosterData.ts';

test('buildCareerSeasonSchedule nominates 5-7 core events, places Nationals before Grand Tour, and gates Worlds eligibility', () => {
  const calendar = buildDefaultSeasonCalendar('mens');
  assert.equal(calendar.length, 9);

  // Neo-pro from a deep cycling nation (BEL) -> not in top 4 compatriots by rating
  const neoPro = createNewCareer({
    slotId: 'cal-neopro',
    division: 'men',
    playerName: 'Young Neo-Pro',
    nationality: 'BEL',
    phenotype: 'Rouleur',
    originTier: 'continental_neopro',
    heightCm: 180,
    weightKg: 70,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });

  const liveRoster = materializeWorldRoster(PRO_ROSTER, neoPro.worldRosterOverlay, neoPro);
  const schedule = buildCareerSeasonSchedule(neoPro, liveRoster, calendar);

  const seasonItems = schedule.filter((s) => s.kind === 'season');
  const nominatedCore = seasonItems.filter((s) => s.nominated);
  assert.equal(seasonItems.length, 9);
  assert.ok(
    nominatedCore.length >= 5 && nominatedCore.length <= 7,
    `expected 5-7 nominated core events, got ${nominatedCore.length}`
  );

  // Nationals positioned immediately before the Grand Tour (last core event)
  const natIdx = schedule.findIndex((s) => s.eventId === CAREER_NATIONALS_EVENT_ID);
  const gtIdx = schedule.findIndex((s) => s.kind === 'season' && s.stageCount >= 8);
  const worldsIdx = schedule.findIndex((s) => s.eventId === CAREER_WORLDS_EVENT_ID);

  assert.ok(natIdx >= 0 && gtIdx >= 0 && worldsIdx >= 0);
  assert.equal(natIdx, gtIdx - 1);
  assert.equal(worldsIdx, schedule.length - 1);
  assert.equal(schedule[natIdx].inviteEligible, true);

  // Worlds initially locked for a 67-rated Belgian neo-pro
  assert.equal(schedule[worldsIdx].inviteEligible, false);
  assert.equal(schedule[worldsIdx].playerDecision, 'not-selected');

  // Refresh Worlds eligibility after a huge UCI points haul -> unlocks!
  const unlocked = refreshWorldsEligibility(schedule, neoPro, liveRoster, {
    [neoPro.playerRiderId]: 950,
  });
  const unlockedWorlds = unlocked.find((s) => s.eventId === CAREER_WORLDS_EVENT_ID)!;
  assert.equal(unlockedWorlds.inviteEligible, true);
  assert.equal(unlockedWorlds.nominated, true);
  assert.equal(unlockedWorlds.playerDecision, 'pending');
});

test('evaluateScheduleAction enforces mandatory skip penalty, fatigue rest approval, captain veto, and lobby thresholds', () => {
  const calendar = buildDefaultSeasonCalendar('mens');
  const career = createNewCareer({
    slotId: 'action-test',
    division: 'men',
    playerName: 'Schedule Tester',
    nationality: 'USA',
    phenotype: 'All-Rounder',
    originTier: 'continental_neopro',
    heightCm: 178,
    weightKg: 68,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });
  const liveRoster = materializeWorldRoster(PRO_ROSTER, career.worldRosterOverlay, career);
  const schedule = buildCareerSeasonSchedule(career, liveRoster, calendar);

  const mandatory = schedule.find((s) => s.kind === 'season' && s.mandatoryByDs)!;
  assert.ok(mandatory);

  // Skip mandatory race while fresh (fatigue 30, dsTrust 25) -> -8 Trust
  const freshSkip = evaluateScheduleAction(
    { ...career, schedule, playerFatigue: 30, dsTrust: 25 },
    mandatory.eventId,
    'skip'
  );
  assert.equal(freshSkip.allowed, true);
  assert.equal(freshSkip.dsTrustDelta, -8);
  assert.ok((freshSkip.fatigueDelta ?? 0) < 0);

  // Skip mandatory race while fatigued (fatigue 80, dsTrust 25) -> 0 Trust penalty
  const tiredSkip = evaluateScheduleAction(
    { ...career, schedule, playerFatigue: 80, dsTrust: 25 },
    mandatory.eventId,
    'skip'
  );
  assert.equal(tiredSkip.dsTrustDelta, 0);

  // Team Captain veto (dsTrust 75, fatigue 10) -> 0 Trust penalty
  const captainSkip = evaluateScheduleAction(
    { ...career, schedule, playerFatigue: 10, dsTrust: 75 },
    mandatory.eventId,
    'skip'
  );
  assert.equal(captainSkip.dsTrustDelta, 0);

  // Construct a non-nominated Tier 1 Monument for lobby-enter tests
  const customSchedule = schedule.map((s, idx) =>
    idx === 0
      ? {
          ...s,
          kind: 'season' as const,
          tier: 1 as const,
          nominated: false,
          mandatoryByDs: false,
          playerDecision: 'not-selected' as const,
        }
      : s
  );
  const monumentId = customSchedule[0].eventId;

  const lobbyDenied = evaluateScheduleAction(
    { ...career, schedule: customSchedule, dsTrust: 20 },
    monumentId,
    'lobby-enter',
    liveRoster,
    calendar
  );
  assert.equal(lobbyDenied.approved, false);

  const lobbyApproved = evaluateScheduleAction(
    { ...career, schedule: customSchedule, dsTrust: 65 },
    monumentId,
    'lobby-enter',
    liveRoster,
    calendar
  );
  assert.equal(lobbyApproved.approved, true);
  assert.ok(lobbyApproved.assignedRole);
});

test('fastSimEvent on Monument and 10-stage Grand Tour is deterministic, awards valid categories, applies fatigue, and runs < 50ms', () => {
  const calendar = buildDefaultSeasonCalendar('mens');
  const monument = calendar.find((e) => e.slotType === 'monument')!;
  const grandTour = calendar.find((e) => e.slotType === 'grand-tour')!;
  assert.ok(monument && grandTour);

  const fatigueInput: Record<string, number> = {
    [PRO_ROSTER[0].id]: 25,
  };
  const fatigueSnapshot = { ...fatigueInput };

  // 1-day Monument
  const t0 = performance.now();
  const monA = fastSimEvent(monument, PRO_ROSTER, fatigueInput, 777);
  const monMs = performance.now() - t0;
  const monB = fastSimEvent(monument, PRO_ROSTER, fatigueInput, 777);

  assert.deepEqual(monA, monB, 'Monument fast-sim must be deterministic for identical seed');
  assert.equal(monA.top10.length, 10);
  assert.deepEqual(monA.categoriesAwarded, ['monument']);
  assert.ok(Object.keys(monA.riderPointsDelta).length >= 30);
  assert.ok(Object.values(monA.fatigueDeltaByRider).some((v) => v > 0));
  assert.equal(monA.jerseyWinners, undefined);
  assert.ok(monMs < 50, `Monument fast-sim took ${monMs.toFixed(1)}ms (>50ms)`);

  // 10-stage Grand Tour
  const t1 = performance.now();
  const gtA = fastSimEvent(grandTour, PRO_ROSTER, fatigueInput, 888);
  const gtMs = performance.now() - t1;
  const gtB = fastSimEvent(grandTour, PRO_ROSTER, fatigueInput, 888);

  assert.deepEqual(gtA, gtB, 'Grand Tour fast-sim must be deterministic for identical seed');
  assert.equal(gtA.top10.length, 10);
  assert.deepEqual(gtA.categoriesAwarded, ['stage', 'gc', 'sprint', 'kom']);
  assert.ok(gtA.jerseyWinners);
  assert.ok(gtA.jerseyWinners.gc && gtA.jerseyWinners.sprint && gtA.jerseyWinners.kom);
  assert.ok(Object.values(gtA.fatigueDeltaByRider).some((v) => v > 20));
  assert.ok(Object.keys(gtA.teamPointsDelta).length > 0);
  assert.ok(gtMs < 50, `Grand Tour fast-sim took ${gtMs.toFixed(1)}ms (>50ms)`);

  // Input fatigue map never mutated
  assert.deepEqual(fatigueInput, fatigueSnapshot);

  console.log(
    `\n[fastSimEvent Timing] Monument=${monMs.toFixed(2)}ms (${monA.competitionMultiplier}x, winner: ${monA.top10[0].name}) | Grand Tour=${gtMs.toFixed(2)}ms (${gtA.competitionMultiplier}x, GC: ${gtA.top10[0].name})`
  );
});
