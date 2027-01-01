/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCareerSlotSwap,
  applyCareerTrackSwitch,
  buildCareerParallelCalendarBlocks,
  buildCareerSeasonSchedule,
  CAREER_NATIONALS_EVENT_ID,
  CAREER_WORLDS_EVENT_ID,
  deduplicateCareerSchedule,
  evaluateScheduleAction,
  fastSimEvent,
  getCareerSlotSwapOptions,
  partitionDisjointBlockStarters,
  previewFutureCalendarUpdate,
  refreshWorldsEligibility,
  settleCareerBlockSiblings,
} from './careerCalendarAndFastSim.ts';
import {
  createNewCareer,
  materializeWorldRoster,
} from './careerState.ts';
import { normalizeCareerSaveState } from './careerStorage.ts';
import { buildDefaultSeasonCalendar } from '../game/season.ts';
import { SHIPPED_COURSE_ROUTES, SHIPPED_STAGE_RACE_PRESETS } from '../game/shippedCourses.ts';
import {
  isMonumentCourse,
  normalizeRaceEventName,
  resolveUciRaceCategory,
} from '../game/uciCategories.ts';
import type { CourseRoute, StageRaceDefinition } from '../game/types.ts';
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
  const gtIdx = schedule.findIndex(
    (s) =>
      s.kind === 'season' &&
      (s.stageCount >= 8 || s.parallelEvents?.some((p) => p.stageCount >= 8))
  );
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
          uciCategory: 'worldtour' as const,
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

  // Verify skip fatigue recovery across all three event lengths (-50 Classic, -80 5-stage, -100 Grand Tour)
  const classicItem = schedule.find((s) => s.kind === 'season' && s.stageCount === 1);
  const fiveStageItem = schedule.find(
    (s) => s.kind === 'season' && s.stageCount >= 3 && s.stageCount < 8
  );
  const grandTourSchedule = schedule.map((s) =>
    s.kind === 'season' &&
    s.stageCount < 8 &&
    s.parallelEvents?.some((p) => p.stageCount >= 8)
      ? { ...s, stageCount: 10, tier: 1 as const, uciCategory: 'worldtour' as const }
      : s
  );
  const grandTourItem = grandTourSchedule.find((s) => s.kind === 'season' && s.stageCount >= 8);
  assert.ok(classicItem && fiveStageItem && grandTourItem);

  const classicSkip = evaluateScheduleAction(
    { ...career, schedule, playerFatigue: 85 },
    classicItem.eventId,
    'skip'
  );
  assert.equal(classicSkip.allowed, true);
  assert.equal(classicSkip.fatigueDelta, -50);

  const fiveStageSkip = evaluateScheduleAction(
    { ...career, schedule, playerFatigue: 85 },
    fiveStageItem.eventId,
    'skip'
  );
  assert.equal(fiveStageSkip.allowed, true);
  assert.equal(fiveStageSkip.fatigueDelta, -80);

  const grandTourSkip = evaluateScheduleAction(
    { ...career, schedule: grandTourSchedule, playerFatigue: 95 },
    grandTourItem.eventId,
    'skip'
  );
  assert.equal(grandTourSkip.allowed, true);
  assert.equal(grandTourSkip.fatigueDelta, -100);

  // Non-selected events also grant the full event-length recovery
  const notSelectedFiveStage = schedule.map((s) =>
    s.eventId === fiveStageItem.eventId
      ? { ...s, nominated: false, mandatoryByDs: false, playerDecision: 'not-selected' as const }
      : s
  );
  const nonSelectedSkip = evaluateScheduleAction(
    { ...career, schedule: notSelectedFiveStage, playerFatigue: 85 },
    fiveStageItem.eventId,
    'skip'
  );
  assert.equal(nonSelectedSkip.allowed, true);
  assert.equal(nonSelectedSkip.dsTrustDelta, 0);
  assert.equal(nonSelectedSkip.fatigueDelta, -80);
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

test('parallel-block calendar collapses gracefully on shipped-only pool and unlocks custom-first concurrent tracks', () => {
  const calendar = buildDefaultSeasonCalendar('mens');

  // 1. Shipped-only pool: zero duplicate routes/tours/names across all 9 blocks + concurrent siblings
  const shippedBlocks = buildCareerParallelCalendarBlocks('mens', calendar, [], []);
  assert.equal(shippedBlocks.length, 9);
  const usedRoutes = new Set<string>();
  const usedTours = new Set<string>();
  const usedNames = new Set<string>();
  for (const b of shippedBlocks) {
    for (const track of [b.primary, ...b.concurrentTracks]) {
      const normName = track.eventName.trim().toLowerCase().replace(/\s+/g, ' ');
      assert.ok(!usedNames.has(normName), `duplicate event name ${track.eventName}`);
      usedNames.add(normName);
      if (track.routeId) {
        assert.ok(!usedRoutes.has(track.routeId), `duplicate routeId ${track.routeId}`);
        usedRoutes.add(track.routeId);
      }
      if (track.tourId) {
        assert.ok(!usedTours.has(track.tourId), `duplicate tourId ${track.tourId}`);
        usedTours.add(track.tourId);
      }
    }
  }
  // Stage Race Block 1 fills all 3 tiers (WT + ProSeries + Class 1) with Renewi/Alps in 2.Pro
  assert.equal(shippedBlocks[0].concurrentTracks.length, 2, 'Block 1 should have both 2.Pro and 2.1 concurrent stage races');
  // Classic blocks populate concurrent tracks cleanly; Monuments (blocks 4 and 8) must receive true Monument courses
  // and only allow a ProSeries concurrent track (never Class 1)
  assert.ok(shippedBlocks[1].concurrentTracks.length >= 1, 'Block 2 should have concurrent classic(s)');
  assert.ok(shippedBlocks[2].concurrentTracks.length >= 1, 'Block 3 should have concurrent classic(s)');
  assert.ok(shippedBlocks[5].concurrentTracks.length >= 1, 'Block 6 should have concurrent classic(s)');
  assert.equal(isMonumentCourse(shippedBlocks[3].primary.routeId, shippedBlocks[3].primary.eventName), true, 'Block 4 must be a Monument');
  assert.equal(isMonumentCourse(shippedBlocks[7].primary.routeId, shippedBlocks[7].primary.eventName), true, 'Block 8 must be a Monument');
  for (const monBlock of [shippedBlocks[3], shippedBlocks[7]]) {
    for (const ct of monBlock.concurrentTracks) {
      assert.equal(ct.uciCategory, 'proseries', `Monument block ${monBlock.blockIndex} concurrent track must be ProSeries`);
    }
  }
  // Non-Monument classic blocks (2, 3, 6, 7) should stay free of Monument courses when non-Monuments exist
  for (const idx of [1, 2, 5, 6]) {
    assert.equal(
      isMonumentCourse(shippedBlocks[idx].primary.routeId, shippedBlocks[idx].primary.eventName),
      false,
      `Block ${idx + 1} classic slot should not consume a Monument`
    );
  }

  // 2. Custom .1 / .Pro routes & tours unlock concurrent tracks with custom-first priority
  const baseClassic = SHIPPED_COURSE_ROUTES[0];
  const makeCustomRoute = (id: string, name: string, cat: 'class1' | 'proseries'): CourseRoute => ({
    ...baseClassic,
    id,
    name,
    isCustom: true,
    raceClassification: 'classic',
    uciCategory: cat,
  });
  const makeCustomTour = (id: string, name: string, cat: 'class1' | 'proseries'): StageRaceDefinition => ({
    id,
    name,
    description: `Custom ${cat} stage race`,
    isCustom: true,
    uciCategory: cat,
    stages: [
      { id: `${id}-s1`, stageNumber: 1, name: 'Stage 1', route: baseClassic },
      { id: `${id}-s2`, stageNumber: 2, name: 'Stage 2', route: baseClassic },
      { id: `${id}-s3`, stageNumber: 3, name: 'Stage 3', route: baseClassic },
    ],
  });

  const customRoutes = [
    makeCustomRoute('custom-11-a', 'Custom Tour of Maine', 'class1'),
    makeCustomRoute('custom-11-b', 'Custom GP Ardennes', 'class1'),
    makeCustomRoute('custom-1pro-a', 'Custom Classic Veneto', 'proseries'),
    makeCustomRoute('custom-1pro-b', 'Custom GP Wallonie', 'proseries'),
  ];
  const customTours = [
    makeCustomTour('custom-21-a', 'Custom 2.1 Spring Tour', 'class1'),
    makeCustomTour('custom-2pro-a', 'Custom 2.Pro Alpine Tour', 'proseries'),
    makeCustomTour('custom-2pro-b', 'Custom 2.Pro Summer Tour', 'proseries'),
  ];

  const customBlocks = buildCareerParallelCalendarBlocks('mens', calendar, customRoutes, customTours);
  assert.ok(customBlocks[0].concurrentTracks.some((t) => t.tourId === 'custom-21-a'), 'Block 1 should include custom 2.1 stage race');
  assert.ok(customBlocks[0].concurrentTracks.some((t) => t.tourId === 'custom-2pro-a'), 'Block 1 should include custom 2.Pro stage race');
  assert.ok(
    customBlocks[1].concurrentTracks.some(
      (t) => t.routeId === 'custom-1pro-a' || t.routeId === 'custom-1pro-b'
    ),
    'Block 2 should include a custom 1.Pro classic'
  );
  const allCustomRouteIds = new Set(
    customBlocks.flatMap((b) => [b.primary, ...b.concurrentTracks].map((t) => t.routeId).filter(Boolean))
  );
  assert.ok(allCustomRouteIds.has('custom-1pro-a') && allCustomRouteIds.has('custom-1pro-b'), 'Both custom 1.Pro classics should be placed');
  assert.ok(customBlocks[1].concurrentTracks.some((t) => t.uciCategory === 'class1'), 'Block 2 should include 1.1 classic');
  // Custom 1.Pro routes unlock ProSeries tracks alongside BOTH Monuments (Blocks 4 and 8)
  assert.equal(customBlocks[3].concurrentTracks.length, 1, 'Block 4 Monument should get concurrent 1.Pro');
  assert.equal(customBlocks[3].concurrentTracks[0].uciCategory, 'proseries');
  assert.equal(customBlocks[7].concurrentTracks.length, 1, 'Block 8 Monument should get concurrent 1.Pro');
  assert.equal(customBlocks[7].concurrentTracks[0].uciCategory, 'proseries');
});

test('partitionDisjointBlockStarters produces 0 overlap and settleCareerBlockSiblings settles concurrent races disjointly', () => {
  const { primaryStarters, siblingStarters, overlapIds } = partitionDisjointBlockStarters({
    liveRoster: PRO_ROSTER,
    primaryCategory: 'worldtour',
    siblingCategory: 'class1',
    division: 'mens',
  });
  assert.ok(primaryStarters.length > 0 && siblingStarters.length > 0);
  assert.equal(overlapIds.length, 0, `expected 0 overlapping riders, got ${overlapIds.join(', ')}`);

  // Create career with custom parallel events
  const baseClassic = SHIPPED_COURSE_ROUTES[0];
  const customRoutes: CourseRoute[] = [
    { ...baseClassic, id: 'c-11-1', name: 'Class 1 Test A', isCustom: true, raceClassification: 'classic', uciCategory: 'class1' },
    { ...baseClassic, id: 'c-11-2', name: 'Class 1 Test B', isCustom: true, raceClassification: 'classic', uciCategory: 'class1' },
    { ...baseClassic, id: 'c-1pro-1', name: 'ProSeries Test A', isCustom: true, raceClassification: 'classic', uciCategory: 'proseries' },
  ];
  const customTours: StageRaceDefinition[] = [
    {
      id: 'c-21-1',
      name: 'Class 1 Tour A',
      description: 'Test',
      isCustom: true,
      uciCategory: 'class1',
      stages: [{ id: 's1', stageNumber: 1, name: 'S1', route: baseClassic }, { id: 's2', stageNumber: 2, name: 'S2', route: baseClassic }],
    },
  ];
  const calendar = buildDefaultSeasonCalendar('mens', customRoutes, customTours);
  const career = createNewCareer({
    slotId: 'parallel-settle',
    division: 'men',
    playerName: 'Parallel Tester',
    nationality: 'USA',
    phenotype: 'All-Rounder',
    originTier: 'worldtour_prospect',
    heightCm: 178,
    weightKg: 68,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });
  const liveRoster = materializeWorldRoster(PRO_ROSTER, career.worldRosterOverlay, career);
  const schedule = buildCareerSeasonSchedule(career, liveRoster, calendar, undefined, {
    savedRoutes: customRoutes,
    savedCustomTours: customTours,
  });

  const blockWithSibling = schedule.find((s) => s.parallelEvents && s.parallelEvents.length > 0)!;
  assert.ok(blockWithSibling, 'should have at least one block with parallelEvents');
  const sibling = blockWithSibling.parallelEvents![0];

  // Track switch: low trust & fresh blocks dropping down from a mandatory race
  const mandatoryBlock = { ...blockWithSibling, mandatoryByDs: true, tier: 1 as const, uciCategory: 'worldtour' as const };
  const freshSwitch = evaluateScheduleAction(
    { ...career, schedule: [mandatoryBlock], playerFatigue: 20, dsTrust: 30 },
    mandatoryBlock.eventId,
    'switch-track',
    liveRoster,
    calendar,
    sibling.eventId
  );
  // If sibling is lower tier, dropping while fresh & low trust is denied; fatigued or captain is approved
  if (sibling.tier > mandatoryBlock.tier) {
    assert.equal(freshSwitch.approved, false);
    const fatiguedSwitch = evaluateScheduleAction(
      { ...career, schedule: [mandatoryBlock], playerFatigue: 55, dsTrust: 30 },
      mandatoryBlock.eventId,
      'switch-track',
      liveRoster,
      calendar,
      sibling.eventId
    );
    assert.equal(fatiguedSwitch.approved, true);
    assert.equal(fatiguedSwitch.dsTrustDelta, 0);
  }

  // Applying track switch swaps active item and sibling
  const switched = applyCareerTrackSwitch(schedule, blockWithSibling.eventId, sibling.eventId, 'leader');
  const switchedItem = switched.find((s) => s.eventId === sibling.eventId)!;
  assert.ok(switchedItem);
  assert.equal(switchedItem.assignedRole, 'leader');
  assert.equal(switchedItem.parallelEvents?.[0].eventId, blockWithSibling.eventId);

  // Settle sibling excluding primary starters
  const primaryExcluded = primaryStarters.map((r) => r.id);
  const settled = settleCareerBlockSiblings({
    career: {
      schedule,
      activeSeasonState: {
        version: 1,
        slotIndex: 0,
        seasonName: 'Test',
        division: 'mens',
        userTeamName: career.currentTeam,
        difficulty: 'normal',
        status: 'in-progress',
        currentEventIndex: 0,
        calendar,
        riderStandings: {},
        teamStandings: {},
        fatiguedRiderIds: {},
        eventResultsLog: [],
        activeStageRaceSave: null,
        updatedAt: 1,
      },
      playerRiderId: career.playerRiderId,
      currentTeam: career.currentTeam,
      division: career.division,
      seasonYear: career.seasonYear,
    },
    blockEventId: blockWithSibling.eventId,
    liveRoster,
    excludedRiderIds: primaryExcluded,
    seed: 123,
  });

  const expectedSiblingCount = blockWithSibling.parallelEvents!.length;
  assert.equal(settled.settledSiblingResults.length, expectedSiblingCount);
  const settledParent = settled.schedule.find((s) => s.eventId === blockWithSibling.eventId)!;
  for (const sib of settledParent.parallelEvents!) {
    assert.equal(sib.status, 'fast-simmed');
    assert.ok(sib.winnerName);
  }
  assert.ok(Object.keys(settled.activeSeasonState!.riderStandings).length > 0);
  assert.ok(Object.keys(settled.activeSeasonState!.fatiguedRiderIds).length > 0);
  // None of the excluded primary starters appear in any sibling result
  const excludedSet = new Set(primaryExcluded);
  for (const simRes of settled.settledSiblingResults) {
    for (const rid of simRes.starterRiderIds ?? []) {
      assert.ok(!excludedSet.has(rid), `excluded rider ${rid} leaked into sibling race`);
    }
  }
});

test('Career Mode parallel calendar never picks Exhibition routes or custom stage races', () => {
  const baseClassic = SHIPPED_COURSE_ROUTES[0];
  const exhRoutes: CourseRoute[] = [
    {
      ...baseClassic,
      id: 'exh-career-classic-1',
      name: 'Exhibition Charity Crit',
      isCustom: true,
      raceClassification: 'classic',
      uciCategory: 'exhibition',
    },
    {
      ...baseClassic,
      id: 'exh-career-classic-2',
      name: 'Exhibition Hill Climb',
      isCustom: true,
      raceClassification: 'classic',
      uciCategory: 'exhibition',
    },
  ];
  const exhTours: StageRaceDefinition[] = [
    {
      id: 'exh-career-tour-1',
      name: 'Exhibition Multi-Day Camp',
      description: 'Must not appear in Career schedule',
      isCustom: true,
      uciCategory: 'exhibition',
      stages: [
        { id: 's1', stageNumber: 1, name: 'S1', route: baseClassic },
        { id: 's2', stageNumber: 2, name: 'S2', route: baseClassic },
      ],
    },
  ];

  const baseCal = buildDefaultSeasonCalendar('mens', exhRoutes, exhTours);
  const career = createNewCareer({
    slotId: 'exh-career-test',
    division: 'men',
    playerName: 'Exhibition Guard',
    nationality: 'USA',
    phenotype: 'All-Rounder',
    originTier: 'worldtour_prospect',
    heightCm: 178,
    weightKg: 68,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });
  const liveRoster = materializeWorldRoster(PRO_ROSTER, career.worldRosterOverlay, career);
  const schedule = buildCareerSeasonSchedule(career, liveRoster, baseCal, undefined, {
    savedRoutes: exhRoutes,
    savedCustomTours: exhTours,
  });

  const exhRouteIds = new Set(exhRoutes.map((r) => r.id));
  const exhTourIds = new Set(exhTours.map((t) => t.id));
  for (const item of schedule) {
    assert.ok(!item.routeId || !exhRouteIds.has(item.routeId));
    assert.ok(!item.tourId || !exhTourIds.has(item.tourId));
    assert.notEqual(item.uciCategory, 'exhibition');
    for (const par of item.parallelEvents ?? []) {
      assert.ok(!par.routeId || !exhRouteIds.has(par.routeId));
      assert.ok(!par.tourId || !exhTourIds.has(par.tourId));
      assert.notEqual(par.uciCategory, 'exhibition');
    }
  }
});

test('previewFutureCalendarUpdate locks past + next upcoming + active events, avoids duplicates, preserves player state, and syncs season calendar', () => {
  const baseCalendar = buildDefaultSeasonCalendar('mens');
  const careerBase = createNewCareer({
    slotId: 'future-cal-test',
    division: 'men',
    playerName: 'Calendar Updater',
    nationality: 'BEL',
    phenotype: 'All-Rounder',
    originTier: 'worldtour_prospect',
    heightCm: 179,
    weightKg: 69,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });
  const liveRoster = materializeWorldRoster(PRO_ROSTER, careerBase.worldRosterOverlay, careerBase);
  const initialSchedule = buildCareerSeasonSchedule(careerBase, liveRoster, baseCalendar);

  // Mark event 0 completed, leave event 1 as next upcoming (locked),
  // and customize future upcoming events to verify preservation.
  const modifiedSchedule = initialSchedule.map((item, idx) => {
    if (idx === 0) {
      return { ...item, status: 'completed' as const };
    }
    if (idx === 1) {
      return {
        ...item,
        status: 'upcoming' as const,
        playerDecision: 'enter' as const,
        trainingSessionsUsedInBlock: 2,
        reconBuffActive: true,
      };
    }
    if (idx === 2) {
      return {
        ...item,
        status: 'upcoming' as const,
        playerDecision: 'skip' as const,
        assignedRole: 'domestique' as const,
        mandatoryByDs: false,
        nominated: false,
        trainingSessionsUsedInBlock: 1,
        reconBuffActive: true,
      };
    }
    if (idx === 4) {
      return {
        ...item,
        status: 'upcoming' as const,
        playerDecision: 'enter' as const,
        assignedRole: 'leader' as const,
        mandatoryByDs: true,
        nominated: true,
      };
    }
    if (item.kind === 'nationals') {
      return {
        ...item,
        inviteEligible: true,
        nominated: true,
        playerDecision: 'enter' as const,
      };
    }
    if (item.kind === 'worlds') {
      return {
        ...item,
        inviteEligible: true,
        nominated: true,
        playerDecision: 'enter' as const,
      };
    }
    return item;
  });

  const activeSeasonState = {
    version: 1 as const,
    slotIndex: 0 as const,
    seasonName: '2026 Test Season',
    division: 'mens' as const,
    userTeamName: careerBase.currentTeam,
    difficulty: 'normal' as const,
    status: 'in-progress' as const,
    currentEventIndex: 1,
    calendar: baseCalendar.map((e) => ({ ...e })),
    riderStandings: {},
    teamStandings: {},
    fatiguedRiderIds: {},
    eventResultsLog: [],
    activeStageRaceSave: null,
    updatedAt: 1,
  };

  const careerWithState = {
    ...careerBase,
    schedule: modifiedSchedule,
    activeSeasonState,
  };

  // 1. Rebuilding against the exact same route library yields 0 changes
  const noOp = previewFutureCalendarUpdate({
    career: careerWithState,
    liveRoster,
    seasonCalendar: baseCalendar,
    options: { savedRoutes: [], savedCustomTours: [] },
  });
  assert.equal(noOp.lockedCount, 2); // idx 0 (completed) + idx 1 (next upcoming)
  assert.equal(noOp.futureCount, modifiedSchedule.length - 2);
  assert.equal(noOp.changes.length, 0);

  // 2. Add new custom routes & tours (including a duplicate routeId matching locked idx 1 if present)
  const baseClassic = SHIPPED_COURSE_ROUTES[0];
  const lockedRouteId = modifiedSchedule[1].routeId;
  const lockedTourId = modifiedSchedule[0].tourId;
  const newCustomRoutes: CourseRoute[] = [
    {
      ...baseClassic,
      id: 'upd-1pro-alpha',
      name: 'Updated ProSeries Classic Alpha',
      isCustom: true,
      raceClassification: 'classic',
      uciCategory: 'proseries',
    },
    {
      ...baseClassic,
      id: 'upd-11-beta',
      name: 'Updated Class 1 Classic Beta',
      isCustom: true,
      raceClassification: 'classic',
      uciCategory: 'class1',
    },
    {
      ...baseClassic,
      id: 'upd-11-gamma',
      name: 'Updated Class 1 Classic Gamma',
      isCustom: true,
      raceClassification: 'classic',
      uciCategory: 'class1',
    },
  ];
  const newCustomTours: StageRaceDefinition[] = [
    {
      id: 'upd-2pro-tour',
      name: 'Updated 2.Pro Stage Tour',
      description: 'New custom 2.Pro tour for mid-season calendar update',
      isCustom: true,
      uciCategory: 'proseries',
      stages: [
        { id: 'u-s1', stageNumber: 1, name: 'S1', route: baseClassic },
        { id: 'u-s2', stageNumber: 2, name: 'S2', route: baseClassic },
        { id: 'u-s3', stageNumber: 3, name: 'S3', route: baseClassic },
      ],
    },
    {
      id: 'upd-21-tour',
      name: 'Updated 2.1 Stage Tour',
      description: 'New custom 2.1 tour for mid-season calendar update',
      isCustom: true,
      uciCategory: 'class1',
      stages: [
        { id: 'u2-s1', stageNumber: 1, name: 'S1', route: baseClassic },
        { id: 'u2-s2', stageNumber: 2, name: 'S2', route: baseClassic },
      ],
    },
  ];

  const updated = previewFutureCalendarUpdate({
    career: careerWithState,
    liveRoster,
    seasonCalendar: baseCalendar,
    options: {
      savedRoutes: newCustomRoutes,
      savedCustomTours: newCustomTours,
    },
  });

  // Past (idx 0) and next upcoming (idx 1) remain byte-for-byte unchanged
  assert.deepEqual(updated.nextSchedule[0], modifiedSchedule[0]);
  assert.deepEqual(updated.nextSchedule[1], modifiedSchedule[1]);

  // At least one future block changed and changes diff matches
  assert.ok(updated.changes.length > 0, 'expected future calendar changes after adding custom routes/tours');
  const allUpdatedIds = new Set<string>();
  for (let i = 2; i < updated.nextSchedule.length; i++) {
    const item = updated.nextSchedule[i];
    if (item.routeId) {
      assert.notEqual(item.routeId, lockedRouteId, 'future slot must not reuse locked next-upcoming routeId');
      assert.ok(!allUpdatedIds.has(`r:${item.routeId}`), `duplicate future routeId ${item.routeId}`);
      allUpdatedIds.add(`r:${item.routeId}`);
    }
    if (item.tourId) {
      assert.notEqual(item.tourId, lockedTourId, 'future slot must not reuse locked completed tourId');
      assert.ok(!allUpdatedIds.has(`t:${item.tourId}`), `duplicate future tourId ${item.tourId}`);
      allUpdatedIds.add(`t:${item.tourId}`);
    }
    for (const sib of item.parallelEvents ?? []) {
      if (sib.routeId) {
        assert.notEqual(sib.routeId, lockedRouteId, 'future sibling must not reuse locked routeId');
        assert.ok(!allUpdatedIds.has(`r:${sib.routeId}`), `duplicate future sibling routeId ${sib.routeId}`);
        allUpdatedIds.add(`r:${sib.routeId}`);
      }
      if (sib.tourId) {
        assert.notEqual(sib.tourId, lockedTourId, 'future sibling must not reuse locked tourId');
        assert.ok(!allUpdatedIds.has(`t:${sib.tourId}`), `duplicate future sibling tourId ${sib.tourId}`);
        allUpdatedIds.add(`t:${sib.tourId}`);
      }
    }
  }

  // Newly added custom routes/tours actually slotted into future events (primary or concurrent sibling)
  const usedNames = new Set<string>();
  for (let i = 2; i < updated.nextSchedule.length; i++) {
    usedNames.add(updated.nextSchedule[i].eventName);
    for (const sib of updated.nextSchedule[i].parallelEvents ?? []) {
      usedNames.add(sib.eventName);
    }
  }
  assert.ok(
    usedNames.has('Updated ProSeries Classic Alpha') ||
      usedNames.has('Updated 2.Pro Stage Tour') ||
      usedNames.has('Updated Class 1 Classic Beta'),
    `expected at least one newly added custom event in future schedule, got: ${Array.from(usedNames).join(', ')}`
  );

  // Player decisions, roles, mandatory/nominated flags, training, and Nationals/Worlds eligibility preserved
  assert.equal(updated.nextSchedule[2].playerDecision, 'skip');
  assert.equal(updated.nextSchedule[2].assignedRole, 'domestique');
  assert.equal(updated.nextSchedule[2].mandatoryByDs, false);
  assert.equal(updated.nextSchedule[2].nominated, false);
  assert.equal(updated.nextSchedule[2].trainingSessionsUsedInBlock, 1);
  assert.equal(updated.nextSchedule[2].reconBuffActive, true);

  assert.equal(updated.nextSchedule[4].playerDecision, 'enter');
  assert.equal(updated.nextSchedule[4].assignedRole, 'leader');
  assert.equal(updated.nextSchedule[4].mandatoryByDs, true);
  assert.equal(updated.nextSchedule[4].nominated, true);

  const updatedNationals = updated.nextSchedule.find((s) => s.kind === 'nationals')!;
  const updatedWorlds = updated.nextSchedule.find((s) => s.kind === 'worlds')!;
  assert.equal(updatedNationals.inviteEligible, true);
  assert.equal(updatedNationals.playerDecision, 'enter');
  assert.equal(updatedWorlds.inviteEligible, true);
  assert.equal(updatedWorlds.playerDecision, 'enter');

  // Verify diff badges reflect preserved state on changed items
  for (const ch of updated.changes) {
    assert.ok(ch.slotLabel.length > 0);
    assert.ok(ch.oldEventName.length > 0 && ch.newEventName.length > 0);
  }

  // activeSeasonState.calendar leaves past & current eventIndex untouched, updates rebuilt future primary entries
  assert.deepEqual(updated.nextSeasonCalendar[0], activeSeasonState.calendar[0]);
  assert.deepEqual(updated.nextSeasonCalendar[1], activeSeasonState.calendar[1]);
  assert.equal(updated.nextSeasonCalendar.length, activeSeasonState.calendar.length);
  for (let idx = 2; idx < updated.nextSeasonCalendar.length; idx++) {
    const matchSchedule = updated.nextSchedule.find(
      (s) => s.kind === 'season' && s.blockIndex === idx + 1
    );
    if (matchSchedule) {
      const primaryRef = matchSchedule.parallelEvents?.find((p) => p.isPrimaryTrack);
      const expectedPrimaryName = primaryRef ? primaryRef.eventName : matchSchedule.eventName;
      const expectedPrimaryStages = primaryRef ? primaryRef.stageCount : matchSchedule.stageCount;
      assert.equal(updated.nextSeasonCalendar[idx].title, expectedPrimaryName);
      assert.equal(updated.nextSeasonCalendar[idx].totalDays, expectedPrimaryStages);
    }
  }
  assert.ok(
    usedNames.has('Updated ProSeries Classic Alpha'),
    'Updated ProSeries Classic Alpha should be slotted into a future ProSeries track'
  );

  // 3. Active mid-race/tour event IDs extend the locked window
  const activeEventId = modifiedSchedule[2].eventId;
  const withActiveLock = previewFutureCalendarUpdate({
    career: careerWithState,
    liveRoster,
    seasonCalendar: baseCalendar,
    options: {
      savedRoutes: newCustomRoutes,
      savedCustomTours: newCustomTours,
      activeEventIds: [activeEventId],
    },
  });
  assert.equal(withActiveLock.lockedCount, 3);
  assert.deepEqual(withActiveLock.nextSchedule[2], modifiedSchedule[2]);
});

test('UCI inference, uniform shipped tour & stage tags, unique Scheldeprijs, and nationality-aware championship slot wiring', () => {
  assert.equal(resolveUciRaceCategory({ id: 'renewi-tour', name: 'Renewi Tour', stageCount: 5 }), 'proseries');
  assert.equal(resolveUciRaceCategory({ id: 'tour-of-poland', name: 'Tour of Poland', stageCount: 6 }), 'proseries');
  assert.equal(resolveUciRaceCategory({ id: 'tour-de-pologne', name: 'Tour de Pologne', stageCount: 7 }), 'proseries');

  const scheldeprijs = SHIPPED_COURSE_ROUTES.filter((r) =>
    r.name.toLowerCase().includes('scheldeprijs') || r.id.toLowerCase().includes('scheldeprijs')
  );
  assert.equal(scheldeprijs.length, 1);

  for (const preset of SHIPPED_STAGE_RACE_PRESETS) {
    const tourCat = resolveUciRaceCategory({
      uciCategory: preset.preset.uciCategory,
      id: preset.preset.id,
      name: preset.preset.name,
      stageCount: preset.preset.stages.length,
    });
    for (const stage of preset.preset.stages) {
      assert.equal(stage.route?.uciCategory, tourCat, `${preset.preset.id} stage ${stage.stageNumber}`);
    }
  }

  // Standalone shipped stage-route files must not be mis-tagged as exhibition
  const standaloneStages = SHIPPED_COURSE_ROUTES.filter(
    (r) => r.raceClassification === 'stage-race' || /^stage\s+\d+\b|\bstage\s+\d+$/i.test(r.name.trim())
  );
  assert.ok(standaloneStages.length > 0);
  for (const st of standaloneStages) {
    assert.notEqual(st.uciCategory, 'exhibition', `standalone stage route ${st.name} must not be exhibition`);
  }

  // All shipped one-day non-exhibition classics carry raceClassification: 'classic'
  const shippedOneDay = SHIPPED_COURSE_ROUTES.filter(
    (r) =>
      r.uciCategory !== 'exhibition' &&
      r.raceClassification !== 'stage-race' &&
      !/^stage\s+\d+\b|\bstage\s+\d+$/i.test(r.name.trim())
  );
  for (const route of shippedOneDay) {
    assert.equal(route.raceClassification, 'classic', `${route.name} should declare raceClassification: classic`);
  }

  const baseClassic = SHIPPED_COURSE_ROUTES[0];
  const natRoute: CourseRoute = {
    ...baseClassic,
    id: 'custom-nat-champs-test',
    name: 'Test Nationals Circuit',
    isCustom: true,
    raceClassification: 'classic',
    uciCategory: 'national_championship',
  };
  const worldRoute: CourseRoute = {
    ...baseClassic,
    id: 'custom-world-champs-test',
    name: 'Test Worlds Circuit',
    isCustom: true,
    raceClassification: 'classic',
    uciCategory: 'world_championship',
  };

  const baseCal = buildDefaultSeasonCalendar('mens', [natRoute, worldRoute], []);
  const career = createNewCareer({
    slotId: 'champ-slot-test',
    division: 'men',
    playerName: 'Champ Tester',
    nationality: 'BEL',
    phenotype: 'All-Rounder',
    originTier: 'worldtour_prospect',
    heightCm: 178,
    weightKg: 68,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });
  const liveRoster = materializeWorldRoster(PRO_ROSTER, career.worldRosterOverlay, career);

  // Without custom routes -> picks shipped Worlds and matches Nationals by rider nationality
  const shippedScheduleBel = buildCareerSeasonSchedule(career, liveRoster, baseCal);
  const belNat = shippedScheduleBel.find((s) => s.eventId === CAREER_NATIONALS_EVENT_ID)!;
  const belWorlds = shippedScheduleBel.find((s) => s.eventId === CAREER_WORLDS_EVENT_ID)!;
  assert.equal(belNat.uciCategory, 'national_championship');
  assert.ok(belNat.routeId, 'Nationals should wire a shipped national_championship route when available');
  assert.equal(belWorlds.uciCategory, 'world_championship');
  assert.equal(belWorlds.routeId, 'shipped-2027-world-championship-3-laps');

  const usaSchedule = buildCareerSeasonSchedule({ ...career, nationality: 'USA' }, liveRoster, baseCal);
  const sweSchedule = buildCareerSeasonSchedule({ ...career, nationality: 'SWE' }, liveRoster, baseCal);
  assert.equal(
    usaSchedule.find((s) => s.eventId === CAREER_NATIONALS_EVENT_ID)?.routeId,
    'shipped-usa-national-championship'
  );
  assert.equal(
    sweSchedule.find((s) => s.eventId === CAREER_NATIONALS_EVENT_ID)?.routeId,
    'shipped-sweden-national-championship'
  );

  // With custom tagged routes -> custom overrides shipped and stays excluded from normal blocks
  const wiredSchedule = buildCareerSeasonSchedule(career, liveRoster, baseCal, undefined, {
    savedRoutes: [natRoute, worldRoute],
  });
  const wiredNat = wiredSchedule.find((s) => s.eventId === CAREER_NATIONALS_EVENT_ID)!;
  const wiredWorlds = wiredSchedule.find((s) => s.eventId === CAREER_WORLDS_EVENT_ID)!;
  assert.equal(wiredNat.routeId, natRoute.id);
  assert.equal(wiredNat.uciCategory, 'national_championship');
  assert.equal(wiredWorlds.routeId, worldRoute.id);
  assert.equal(wiredWorlds.uciCategory, 'world_championship');

  for (const item of wiredSchedule.filter((s) => s.kind === 'season')) {
    assert.notEqual(item.routeId, natRoute.id);
    assert.notEqual(item.routeId, worldRoute.id);
    assert.notEqual(item.uciCategory, 'national_championship');
    assert.notEqual(item.uciCategory, 'world_championship');
    for (const par of item.parallelEvents ?? []) {
      assert.notEqual(par.routeId, natRoute.id);
      assert.notEqual(par.routeId, worldRoute.id);
    }
  }
});

test('rider course-fit selection tailors Monuments with year-to-year variety, and on-demand swap enforces exact matching and resets recon', () => {
  const calendar = buildDefaultSeasonCalendar('mens');

  const pureClimber = {
    ...PRO_ROSTER[0],
    id: 'test-pure-climber',
    name: 'Test Climber',
    phenotype: 'Climber',
    weightKg: 58,
    criticalPower: 380,
    wPrimeJoules: 16000,
    maxSprintPower: 780,
  };
  const pureSprinter = {
    ...PRO_ROSTER[0],
    id: 'test-pure-sprinter',
    name: 'Test Sprinter',
    phenotype: 'Sprinter',
    weightKg: 78,
    criticalPower: 385,
    wPrimeJoules: 26000,
    maxSprintPower: 1450,
  };

  // Same seed is deterministic
  const blocksA = buildCareerParallelCalendarBlocks('mens', calendar, [], [], {
    playerDef: pureClimber,
    seasonYear: 2026,
  });
  const blocksB = buildCareerParallelCalendarBlocks('mens', calendar, [], [], {
    playerDef: pureClimber,
    seasonYear: 2026,
  });
  assert.equal(blocksA[3].primary.routeId, blocksB[3].primary.routeId);
  assert.equal(blocksA[7].primary.routeId, blocksB[7].primary.routeId);

  // Over multiple seasons, climbers lean toward hilly/mountain Monuments while sprinters lean toward sprint/flat/cobbles Monuments
  const climberMonuments = new Set<string>();
  const sprinterMonuments = new Set<string>();
  let climberMountainHits = 0;
  let sprinterFlatCobbleHits = 0;
  for (let yr = 2026; yr <= 2033; yr++) {
    const cBlocks = buildCareerParallelCalendarBlocks('mens', calendar, [], [], {
      playerDef: pureClimber,
      seasonYear: yr,
    });
    const sBlocks = buildCareerParallelCalendarBlocks('mens', calendar, [], [], {
      playerDef: pureSprinter,
      seasonYear: yr,
    });
    for (const m of [cBlocks[3].primary, cBlocks[7].primary]) {
      climberMonuments.add(m.eventName);
      if (/lombardia|li[eè]ge/i.test(m.eventName)) climberMountainHits += 1;
    }
    for (const m of [sBlocks[3].primary, sBlocks[7].primary]) {
      sprinterMonuments.add(m.eventName);
      if (/sanremo|roubaix|vlaanderen/i.test(m.eventName)) sprinterFlatCobbleHits += 1;
    }
  }
  assert.ok(climberMountainHits >= 12, `expected climber to favor Il Lombardia/LBL, got ${climberMountainHits}/16`);
  assert.ok(sprinterFlatCobbleHits >= 12, `expected sprinter to favor MSR/Roubaix/RVV, got ${sprinterFlatCobbleHits}/16`);
  assert.ok(sprinterMonuments.size >= 3, `expected year-to-year Monument variety for sprinter, got ${[...sprinterMonuments].join(', ')}`);

  // Swap options for a Monument return ONLY the unused Monuments (zero duplicates, sorted by fit)
  const career = createNewCareer({
    slotId: 'swap-test',
    division: 'men',
    playerName: 'Swap Tester',
    nationality: 'USA',
    phenotype: 'Climber',
    originTier: 'worldtour_prospect',
    heightCm: 175,
    weightKg: 60,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });
  const liveRoster = materializeWorldRoster(PRO_ROSTER, career.worldRosterOverlay, career);
  const schedule = buildCareerSeasonSchedule(career, liveRoster, calendar).map((s) =>
    isMonumentCourse(s.routeId, s.eventName) ? { ...s, reconBuffActive: true } : s
  );
  // Find a Monument whether it is on the active track (e.g. WT team / solo Block 8)
  // or a concurrent sibling (e.g. Tier 2 team assigned 1.Pro on Block 4)
  const activeMonItem = schedule.find((s) => isMonumentCourse(s.routeId, s.eventName));
  const siblingMonOwner = schedule.find((s) =>
    s.parallelEvents?.some((p) => isMonumentCourse(p.routeId, p.eventName))
  );
  const monBlock = activeMonItem ?? siblingMonOwner!;
  const targetParallelEventId = activeMonItem
    ? undefined
    : siblingMonOwner?.parallelEvents?.find((p) => isMonumentCourse(p.routeId, p.eventName))?.eventId;
  assert.ok(monBlock);

  const usedIds = new Set<string>();
  for (const s of schedule) {
    if (s.routeId) usedIds.add(s.routeId);
    for (const p of s.parallelEvents ?? []) {
      if (p.routeId) usedIds.add(p.routeId);
    }
  }

  const monOptions = getCareerSlotSwapOptions({
    schedule,
    itemEventId: monBlock.eventId,
    targetParallelEventId,
    division: 'mens',
    playerDef: pureClimber,
  });
  assert.equal(monOptions.length, 3, '5 shipped Monuments minus 2 scheduled = 3 swap options');
  assert.equal(monOptions[0].isBestFit, true);
  for (const opt of monOptions) {
    assert.equal(isMonumentCourse(opt.id, opt.name), true);
    assert.ok(!usedIds.has(opt.id), `swap option ${opt.id} must not duplicate an already-scheduled route`);
  }

  const swapped = applyCareerSlotSwap({
    schedule,
    activeSeasonState: null,
    itemEventId: monBlock.eventId,
    targetParallelEventId,
    option: monOptions[0],
  });
  const afterSwap = swapped.nextSchedule.find((s) => s.eventId === monBlock.eventId)!;
  if (targetParallelEventId) {
    const afterSib = afterSwap.parallelEvents!.find((p) => p.eventId === targetParallelEventId)!;
    assert.equal(afterSib.routeId, monOptions[0].id);
    assert.equal(afterSib.eventName, monOptions[0].name);
  } else {
    assert.equal(afterSwap.routeId, monOptions[0].id);
    assert.equal(afterSwap.eventName, monOptions[0].name);
    assert.equal(afterSwap.reconBuffActive, false, 'swapping course must clear reconBuffActive');
  }
});

test('prevents duplicate Renewi Tour across stage race slots even with custom copies, swaps, and future refreshes', () => {
  const shippedRenewi = SHIPPED_STAGE_RACE_PRESETS.find((p) =>
    p.preset.name.toLowerCase().includes('renewi')
  )!.preset;
  const customRenewiCopy: StageRaceDefinition = {
    ...shippedRenewi,
    id: 'custom-tour-renewi-duplicate-copy',
    name: '  Renewi   Tour ',
    isCustom: true,
    uciCategory: 'proseries',
  };

  const baseCal = buildDefaultSeasonCalendar('mens', [], [customRenewiCopy]);
  const proCareer = createNewCareer({
    slotId: 'no-repeat-proteam',
    division: 'men',
    playerName: 'No Repeat Pro',
    nationality: 'BEL',
    phenotype: 'Rouleur',
    originTier: 'worldtour_prospect',
    heightCm: 180,
    weightKg: 72,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });
  const liveRoster = materializeWorldRoster(PRO_ROSTER, proCareer.worldRosterOverlay, proCareer);

  const schedule = buildCareerSeasonSchedule(proCareer, liveRoster, baseCal, undefined, {
    savedCustomTours: [customRenewiCopy],
  });

  // Verify zero duplicate IDs and zero duplicate normalized names across primary + concurrent tracks
  const seenTourNames = new Set<string>();
  const seenTourIds = new Set<string>();
  const seenRouteNames = new Set<string>();
  const seenRouteIds = new Set<string>();
  for (const item of schedule) {
    if (item.kind !== 'season') continue;
    const isTour = Boolean(item.tourId) || item.stageCount >= 2;
    const norm = normalizeRaceEventName(item.eventName);
    if (isTour) {
      assert.ok(!seenTourNames.has(norm), `duplicate primary tour name: ${item.eventName}`);
      seenTourNames.add(norm);
      if (item.tourId) {
        assert.ok(!seenTourIds.has(item.tourId), `duplicate primary tourId: ${item.tourId}`);
        seenTourIds.add(item.tourId);
      }
    } else {
      assert.ok(!seenRouteNames.has(norm), `duplicate primary route name: ${item.eventName}`);
      seenRouteNames.add(norm);
      if (item.routeId) {
        assert.ok(!seenRouteIds.has(item.routeId), `duplicate primary routeId: ${item.routeId}`);
        seenRouteIds.add(item.routeId);
      }
    }
    for (const par of item.parallelEvents ?? []) {
      const pIsTour =
        par.slotType === 'stage-race' ||
        par.slotType === 'grand-tour' ||
        Boolean(par.tourId) ||
        par.stageCount >= 2;
      const pNorm = normalizeRaceEventName(par.eventName);
      if (pIsTour) {
        assert.ok(!seenTourNames.has(pNorm), `duplicate sibling tour name: ${par.eventName}`);
        seenTourNames.add(pNorm);
        if (par.tourId) {
          assert.ok(!seenTourIds.has(par.tourId), `duplicate sibling tourId: ${par.tourId}`);
          seenTourIds.add(par.tourId);
        }
      } else {
        assert.ok(!seenRouteNames.has(pNorm), `duplicate sibling route name: ${par.eventName}`);
        seenRouteNames.add(pNorm);
        if (par.routeId) {
          assert.ok(!seenRouteIds.has(par.routeId), `duplicate sibling routeId: ${par.routeId}`);
          seenRouteIds.add(par.routeId);
        }
      }
    }
  }
  assert.equal(
    Array.from(seenTourNames).filter((n) => n === 'renewi tour').length,
    1,
    'Renewi Tour must appear at most once across all stage race slots'
  );

  // Swap options must NOT offer the shipped Renewi Tour when custom Renewi Tour is already scheduled
  const stageItem = schedule.find(
    (s) => s.kind === 'season' && s.blockIndex === 1
  )!;
  const swapOpts = getCareerSlotSwapOptions({
    schedule,
    itemEventId: stageItem.eventId,
    division: 'mens',
    savedCustomTours: [customRenewiCopy],
  });
  for (const opt of swapOpts) {
    assert.notEqual(
      normalizeRaceEventName(opt.name),
      'renewi tour',
      'swap options must exclude same-named tours already on schedule'
    );
  }

  // Future calendar update must preserve uniqueness across locked + rebuilt blocks
  const completedFirst = schedule.map((s) =>
    s.blockIndex === 1
      ? {
          ...s,
          status: 'completed' as const,
          eventName: customRenewiCopy.name,
          tourId: customRenewiCopy.id,
        }
      : s
  );
  const futurePreview = previewFutureCalendarUpdate({
    career: { ...proCareer, schedule: completedFirst },
    liveRoster,
    seasonCalendar: baseCal,
    options: { savedCustomTours: [customRenewiCopy] },
  });
  const futureRenewiHits = futurePreview.nextSchedule.flatMap((s) => [
    s.eventName,
    ...(s.parallelEvents ?? []).map((p) => p.eventName),
  ]).filter((n) => normalizeRaceEventName(n) === 'renewi tour');
  assert.equal(futureRenewiHits.length, 1, 'future calendar refresh must not repeat locked Renewi Tour');
});

test('deduplicateCareerSchedule auto-repairs existing career saves with duplicate Renewi Tour on upcoming unplayed slots', () => {
  const shippedRenewi = SHIPPED_STAGE_RACE_PRESETS.find((p) =>
    p.preset.name.toLowerCase().includes('renewi')
  )!.preset;
  const shippedAlps = SHIPPED_STAGE_RACE_PRESETS.find((p) =>
    p.preset.name.toLowerCase().includes('alps')
  )!.preset;

  const baseCal = buildDefaultSeasonCalendar('mens');
  const career = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Repair Tester',
    nationality: 'NED',
    phenotype: 'All-Rounder',
    originTier: 'worldtour_prospect',
    heightCm: 179,
    weightKg: 70,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });
  const liveRoster = materializeWorldRoster(PRO_ROSTER, career.worldRosterOverlay, career);
  const cleanSchedule = buildCareerSeasonSchedule(career, liveRoster, baseCal);

  // Inject duplicate Renewi Tour into both Block 1 and Block 5 (first completed, second upcoming)
  const brokenSchedule = cleanSchedule.map((item) => {
    if (item.blockIndex === 1) {
      return {
        ...item,
        status: 'completed' as const,
        eventName: shippedRenewi.name,
        tourId: shippedRenewi.id,
        uciCategory: 'proseries' as const,
        tier: 2 as const,
        stageCount: shippedRenewi.stages.length,
        parallelEvents: item.parallelEvents?.filter(
          (p) => normalizeRaceEventName(p.eventName) !== 'renewi tour'
        ),
      };
    }
    if (item.blockIndex === 5) {
      return {
        ...item,
        status: 'upcoming' as const,
        eventName: shippedRenewi.name,
        tourId: 'custom-duplicate-renewi-id',
        uciCategory: 'proseries' as const,
        tier: 2 as const,
        stageCount: shippedRenewi.stages.length,
        reconBuffActive: true,
        parallelEvents: [
          {
            eventId: 'dup-sib-alps-or-renewi',
            eventName: shippedRenewi.name,
            slotType: 'stage-race' as const,
            uciCategory: 'proseries' as const,
            tier: 2 as const,
            stageCount: shippedRenewi.stages.length,
            tourId: shippedRenewi.id,
            isPrimaryTrack: false,
            status: 'upcoming' as const,
          },
        ],
      };
    }
    return item;
  });

  const brokenCareer = {
    ...career,
    schedule: brokenSchedule,
  };

  // 1. Direct deduplicateCareerSchedule keeps completed Block 1 intact and swaps upcoming Block 5 + drops duplicate sibling
  const repaired = deduplicateCareerSchedule({ career: brokenCareer, liveRoster });
  assert.equal(repaired.changed, true);

  const block1After = repaired.career.schedule.find((s) => s.blockIndex === 1)!;
  const block5After = repaired.career.schedule.find((s) => s.blockIndex === 5)!;
  assert.equal(block1After.status, 'completed');
  assert.equal(block1After.eventName, shippedRenewi.name);
  assert.notEqual(
    normalizeRaceEventName(block5After.eventName),
    normalizeRaceEventName(shippedRenewi.name),
    'upcoming duplicate Block 5 must be swapped away from Renewi Tour'
  );
  assert.equal(block5After.reconBuffActive, false);
  for (const sib of block5After.parallelEvents ?? []) {
    assert.notEqual(normalizeRaceEventName(sib.eventName), 'renewi tour');
    assert.notEqual(normalizeRaceEventName(sib.eventName), normalizeRaceEventName(block5After.eventName));
  }
  assert.ok(
    normalizeRaceEventName(block5After.eventName) === normalizeRaceEventName(shippedAlps.name) ||
      Boolean(block5After.tourId),
    'replacement should pick an unused tour such as Tour of the Alps or adjacent tier'
  );

  // Idempotent on second run
  const secondPass = deduplicateCareerSchedule({ career: repaired.career, liveRoster });
  assert.equal(secondPass.changed, false);

  // 2. normalizeCareerSaveState automatically repairs loaded saves too
  const normalized = normalizeCareerSaveState(brokenCareer);
  const renewiCountOnLoad = normalized.schedule
    .flatMap((s) => [s.eventName, ...(s.parallelEvents ?? []).map((p) => p.eventName)])
    .filter((n) => normalizeRaceEventName(n) === 'renewi tour').length;
  assert.equal(renewiCountOnLoad, 1);
});

